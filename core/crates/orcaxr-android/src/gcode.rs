use jni::{
    JNIEnv,
    objects::{JByteArray, JByteBuffer, JCharArray, JClass, JFloatArray, JObject, JString, JValue},
    sys::{jcharArray, jdouble, jint, jlong, jstring},
};
use orcaxr_gcode::{Cancellation, Session, SessionError, artifact::SliceTally, layout};
use orcaxr_project::slicing::thumbnails::{Anchor, Insertion};
use std::{
    collections::HashMap,
    io,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicI64, AtomicUsize, Ordering},
    },
};

struct Owner {
    work: Mutex<Work>,
    cancellation: Cancellation,
    // Fields drop in declaration order: release admission only after the
    // source, index and packet owned by Work have actually been dropped.
    _permit: Permit,
}
struct Permit;
impl Drop for Permit {
    fn drop(&mut self) {
        LIVE_OWNERS.fetch_sub(1, Ordering::Relaxed);
    }
}
struct Work {
    session: Session,
    packet: Option<Vec<u8>>,
}
static OWNERS: OnceLock<Mutex<HashMap<i64, Arc<Owner>>>> = OnceLock::new();
static NEXT: AtomicI64 = AtomicI64::new(1);
static LIVE_OWNERS: AtomicUsize = AtomicUsize::new(0);
fn owners() -> &'static Mutex<HashMap<i64, Arc<Owner>>> {
    OWNERS.get_or_init(Default::default)
}
fn owner(handle: i64) -> Result<Arc<Owner>, &'static str> {
    owners()
        .lock()
        .map_err(|_| "invalid_state")?
        .get(&handle)
        .cloned()
        .ok_or("closed")
}
fn code(error: SessionError) -> &'static str {
    error.code()
}
fn boundary<T: Default>(
    env: &mut JNIEnv<'_>,
    call: impl FnOnce(&mut JNIEnv<'_>) -> Result<T, &'static str>,
) -> T {
    match catch_unwind(AssertUnwindSafe(|| call(env))) {
        Ok(Ok(value)) => value,
        result => {
            let code = match result {
                Ok(Err(code)) => code,
                _ => "core_failure",
            };
            let _ = env.throw_new("java/lang/IllegalStateException", code);
            T::default()
        }
    }
}
fn integer(value: jint) -> Result<usize, &'static str> {
    usize::try_from(value).map_err(|_| "invalid_range")
}
fn string(env: &mut JNIEnv<'_>, value: String) -> Result<jstring, &'static str> {
    env.new_string(value)
        .map(|v| v.into_raw())
        .map_err(|_| "allocation_failed")
}

fn register(units: usize, options: &str) -> Result<i64, &'static str> {
    let mut owners = owners().lock().map_err(|_| "invalid_state")?;
    if LIVE_OWNERS.load(Ordering::Relaxed) >= 4 {
        return Err("resource_limit");
    }
    let cancellation = Cancellation::default();
    let session = Session::new(units, options, cancellation.clone()).map_err(code)?;
    // Never reuse a handle, including after close. Overflow refuses new owners.
    let handle = NEXT
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
        .map_err(|_| "resource_limit")?;
    LIVE_OWNERS.fetch_add(1, Ordering::Relaxed);
    owners.insert(
        handle,
        Arc::new(Owner {
            work: Mutex::new(Work {
                session,
                packet: None,
            }),
            cancellation,
            _permit: Permit,
        }),
    );
    Ok(handle)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_open(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    version: jint,
    units: jint,
    options: JString<'_>,
) -> jlong {
    boundary(&mut env, |env| {
        if version as usize != layout::VERSION {
            return Err("unsupported_protocol");
        }
        let length = env
            .call_method(&options, "length", "()I", &[])
            .and_then(|v| v.i())
            .map_err(|_| "invalid_options")?;
        if !(0..=65536).contains(&length) {
            return Err("resource_limit");
        }
        let options: String = env
            .get_string(&options)
            .map_err(|_| "invalid_options")?
            .into();
        register(integer(units)?, &options)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_append(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    offset: jint,
    units: JCharArray<'_>,
) {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let length = env.get_array_length(&units).map_err(|_| "invalid_source")?;
        if length < 0 || length as usize > layout::MAX_CHUNK_UNITS {
            return Err("source_length");
        }
        let mut copy = vec![0u16; length as usize];
        env.get_char_array_region(&units, 0, &mut copy)
            .map_err(|_| "invalid_source")?;
        owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .append(integer(offset)?, &copy)
            .map_err(code)
    });
}
/// The parser's whole input budget, in bytes of source.
const MAX_DECODE_BYTES: usize = 256 * 1024 * 1024;
/// G-code file bytes decoded as the browser decodes a G-code file.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_decodeUtf8(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    bytes: JByteArray<'_>,
) -> jcharArray {
    boundary(&mut env, |env| {
        let length = env.get_array_length(&bytes).map_err(|_| "invalid_source")?;
        if length < 0 || length as usize > MAX_DECODE_BYTES {
            return Err("source_length");
        }
        let input = env
            .convert_byte_array(&bytes)
            .map_err(|_| "invalid_source")?;
        let units = orcaxr_gcode::decode_utf8(&input);
        let array = env
            .new_char_array(units.len() as i32)
            .map_err(|_| "allocation_failed")?;
        env.set_char_array_region(&array, 0, &units)
            .map_err(|_| "allocation_failed")?;
        Ok(array.into_raw())
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_seal(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let value = owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .seal()
            .map_err(code)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_page(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    start: jint,
    count: jint,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let value = owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .page(integer(start)?, integer(count)?)
            .map_err(code)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_summary(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let value = owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .summary()
            .map_err(code)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_waveScan(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let value = owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .wave_scan()
            .map_err(code)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_textWindow(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    from: jdouble,
    count: jdouble,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let value = owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .text_window(from, count)
            .map_err(code)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_textSearch(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    query: JCharArray<'_>,
    limit: jint,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        // Bound the Java array before copying it into Rust.
        let length = env
            .get_array_length(&query)
            .map_err(|_| "invalid_request")?;
        if length < 0 || length as usize > layout::MAX_QUERY_UNITS {
            return Err("resource_limit");
        }
        let mut copy = vec![0u16; length as usize];
        env.get_char_array_region(&query, 0, &mut copy)
            .map_err(|_| "invalid_request")?;
        let value = owner
            .work
            .lock()
            .map_err(|_| "invalid_state")?
            .session
            .text_search(&copy, integer(limit)?)
            .map_err(code)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_prepare(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    first: jint,
    last: jint,
) -> jint {
    boundary(&mut env, |_| {
        let owner = owner(handle)?;
        let mut work = owner.work.lock().map_err(|_| "invalid_state")?;
        work.packet = None;
        let packet = if first == -1 && last == -1 {
            work.session.whole()
        } else {
            work.session.window(integer(first)?, integer(last)?)
        }
        .map_err(code)?;
        let length = packet.len() as jint;
        work.packet = Some(packet);
        Ok(length)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_prepareView(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    request: JString<'_>,
) -> jint {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let mut work = owner.work.lock().map_err(|_| "invalid_state")?;
        // Every prepare supersedes the pending transfer, even when rejected.
        work.packet = None;
        let length = env
            .call_method(&request, "length", "()I", &[])
            .and_then(|v| v.i())
            .map_err(|_| "invalid_request")?;
        if length < 0 || length as usize > orcaxr_gcode::view_layout::MAX_REQUEST_BYTES {
            return Err("resource_limit");
        }
        let request: String = env
            .get_string(&request)
            .map_err(|_| "invalid_request")?
            .into();
        let packet = work.session.view(&request).map_err(code)?;
        let length = packet.len() as jint;
        work.packet = Some(packet);
        Ok(length)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_copy(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    target: JByteBuffer<'_>,
) {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        let mut work = owner.work.lock().map_err(|_| "invalid_state")?;
        if owner.cancellation.is_cancelled() {
            return Err("cancelled");
        }
        let packet = work.packet.as_ref().ok_or("invalid_state")?;
        let capacity = env
            .get_direct_buffer_capacity(&target)
            .map_err(|_| "invalid_buffer")?;
        if capacity != packet.len() {
            return Err("invalid_buffer");
        }
        let read_only = env
            .call_method(&target, "isReadOnly", "()Z", &[])
            .and_then(|v| v.z())
            .map_err(|_| "invalid_buffer")?;
        if read_only {
            return Err("invalid_buffer");
        }
        let address = env
            .get_direct_buffer_address(&target)
            .map_err(|_| "invalid_buffer")?;
        // SAFETY: JNI keeps this Java-owned direct buffer alive for the call.
        // Its checked writable capacity exactly equals the packet length. The
        // Kotlin owner serializes prepare/copy; no Rust pointer escapes the call.
        unsafe {
            ptr::copy_nonoverlapping(packet.as_ptr(), address, packet.len());
        }
        work.packet = None;
        if owner.cancellation.is_cancelled() {
            return Err("cancelled");
        }
        Ok(())
    });
}
/// Chunks of a toolpath OBJ to a `ProjectJsonSink`, stopping once the session closes.
struct ObjSink<'env, 'local, 'target> {
    env: &'env mut JNIEnv<'local>,
    target: JObject<'target>,
    cancellation: Cancellation,
    bytes: Vec<u8>,
    failure: Option<&'static str>,
}
const OBJ_CHUNK_BYTES: usize = 64 * 1024;
impl ObjSink<'_, '_, '_> {
    fn fail(&mut self, code: &'static str) -> io::Error {
        self.failure = Some(code);
        io::Error::other(code)
    }
    fn send(&mut self) -> io::Result<()> {
        if self.cancellation.is_cancelled() {
            return Err(self.fail("cancelled"));
        }
        if self.bytes.is_empty() {
            return Ok(());
        }
        let sent = (|| -> jni::errors::Result<()> {
            let bytes = self.env.byte_array_from_slice(&self.bytes)?;
            let bytes = self.env.auto_local(bytes);
            self.env.call_method(
                &self.target,
                "write",
                "([B)V",
                &[JValue::Object(bytes.as_ref())],
            )?;
            Ok(())
        })();
        if sent.is_err() {
            // The destination's own failure text never crosses back.
            let _ = self.env.exception_clear();
            return Err(self.fail("export_service"));
        }
        self.bytes.clear();
        Ok(())
    }
}
impl io::Write for ObjSink<'_, '_, '_> {
    fn write(&mut self, value: &[u8]) -> io::Result<usize> {
        let mut rest = value;
        while !rest.is_empty() {
            let count = rest.len().min(OBJ_CHUNK_BYTES - self.bytes.len());
            self.bytes.extend_from_slice(&rest[..count]);
            rest = &rest[count..];
            if self.bytes.len() == OBJ_CHUNK_BYTES {
                self.send()?;
            }
        }
        Ok(value.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        self.send()
    }
}
/// File → Export Toolpaths as OBJ… of the sealed source, the browser's file,
/// streamed to `sink` (a `ProjectJsonSink`) in chunks of at most 64 KiB;
/// answers its length in bytes.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_toolpathObj(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    sink: JObject<'_>,
) -> jlong {
    boundary(&mut env, |env| {
        let owner = owner(handle)?;
        if sink.is_null()
            || !env
                .is_instance_of(&sink, "dev/orcaxr/core/ProjectJsonSink")
                .map_err(|_| "export_service")?
        {
            return Err("export_service");
        }
        let work = owner.work.lock().map_err(|_| "invalid_state")?;
        let mut out = ObjSink {
            env,
            target: sink,
            cancellation: owner.cancellation.clone(),
            bytes: Vec::with_capacity(OBJ_CHUNK_BYTES),
            failure: None,
        };
        let written = work.session.toolpath_obj(&mut out);
        let flushed = written.is_ok() && io::Write::flush(&mut out).is_ok();
        if let Some(code) = out.failure {
            return Err(code);
        }
        let written = written.map_err(code)?;
        if !flushed {
            return Err("export_service");
        }
        Ok(written.bytes as jlong)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_close(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| close(handle));
}

fn close(handle: i64) -> Result<(), &'static str> {
    if let Some(owner) = owners()
        .lock()
        .map_err(|_| "invalid_state")?
        .remove(&handle)
    {
        // Does not wait on the work mutex. In-flight work owns Arc<Owner>
        // and cooperatively exits before its resources can be released.
        owner.cancellation.cancel();
    }
    Ok(())
}

// --- Slice status tallies -------------------------------------------------------------------
// What the status line says of a finished slice and the totals the engine
// wrote into it (`SliceTally`), streamed by the host as it writes or reads
// the artifact. Each tally keeps at most two trailer windows (~400 KiB) and,
// while a colour or material statement passes, that line up to the metadata
// bound; a few may live at once, handles never reused.

const MAX_TALLIES: usize = 8;
const MAX_TALLY_CHUNK: usize = 1 << 20;
static TALLIES: OnceLock<Mutex<HashMap<i64, SliceTally>>> = OnceLock::new();
static NEXT_TALLY: AtomicI64 = AtomicI64::new(1);
fn tallies() -> &'static Mutex<HashMap<i64, SliceTally>> {
    TALLIES.get_or_init(Default::default)
}
fn tally_open() -> Result<i64, &'static str> {
    let mut tallies = tallies().lock().map_err(|_| "invalid_state")?;
    if tallies.len() >= MAX_TALLIES {
        return Err("resource_limit");
    }
    let handle = NEXT_TALLY
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
        .map_err(|_| "resource_limit")?;
    tallies.insert(handle, SliceTally::new());
    Ok(handle)
}
fn tally_push(handle: i64, chunk: &[u8]) -> Result<(), &'static str> {
    tallies()
        .lock()
        .map_err(|_| "invalid_state")?
        .get_mut(&handle)
        .ok_or("closed")?
        .push(chunk);
    Ok(())
}
fn tally_figures(handle: i64) -> Result<String, &'static str> {
    Ok(tallies()
        .lock()
        .map_err(|_| "invalid_state")?
        .get(&handle)
        .ok_or("closed")?
        .finish()
        .json())
}
/// The artifact's summary as JSON, or `null` when a statement was past the metadata bound.
fn tally_summary(handle: i64) -> Result<String, &'static str> {
    Ok(tallies()
        .lock()
        .map_err(|_| "invalid_state")?
        .get(&handle)
        .ok_or("closed")?
        .summary()
        .map_or_else(|| "null".into(), |summary| summary.json()))
}
fn tally_close(handle: i64) -> Result<(), &'static str> {
    tallies()
        .lock()
        .map_err(|_| "invalid_state")?
        .remove(&handle);
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_tallyOpen(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
) -> jlong {
    boundary(&mut env, |_| tally_open())
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_tallyPush(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    bytes: JByteArray<'_>,
    length: jint,
) {
    boundary(&mut env, |env| {
        let capacity = env.get_array_length(&bytes).map_err(|_| "invalid_source")?;
        let length = integer(length)?;
        if length > MAX_TALLY_CHUNK || length > integer(capacity)? {
            return Err("source_length");
        }
        let mut chunk = vec![0i8; length];
        env.get_byte_array_region(&bytes, 0, &mut chunk)
            .map_err(|_| "invalid_source")?;
        let chunk: Vec<u8> = chunk.into_iter().map(|byte| byte as u8).collect();
        tally_push(handle, &chunk)
    });
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_tallyFigures(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let value = tally_figures(handle)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_tallySummary(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let value = tally_summary(handle)?;
        string(env, value)
    })
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_tallyClose(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| tally_close(handle));
}

// --- Thumbnail anchors ----------------------------------------------------------------------
// Where a G-code's thumbnail blocks go (`orcaxr_project::slicing::thumbnails::Anchor`,
// the browser's `injectGcodeThumbnails`), found as the host streams the file once.
// Each anchor keeps a few counters; a few may live at once, handles never reused.

const MAX_ANCHORS: usize = 8;
static ANCHORS: OnceLock<Mutex<HashMap<i64, Anchor>>> = OnceLock::new();
static NEXT_ANCHOR: AtomicI64 = AtomicI64::new(1);
fn anchors() -> &'static Mutex<HashMap<i64, Anchor>> {
    ANCHORS.get_or_init(Default::default)
}
fn anchor_open() -> Result<i64, &'static str> {
    let mut anchors = anchors().lock().map_err(|_| "invalid_state")?;
    if anchors.len() >= MAX_ANCHORS {
        return Err("resource_limit");
    }
    let handle = NEXT_ANCHOR
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
        .map_err(|_| "resource_limit")?;
    anchors.insert(handle, Anchor::new());
    Ok(handle)
}
fn anchor_push(handle: i64, chunk: &[u8]) -> Result<(), &'static str> {
    anchors()
        .lock()
        .map_err(|_| "invalid_state")?
        .get_mut(&handle)
        .ok_or("closed")?
        .push(chunk);
    Ok(())
}
/// The offset `blocks` blocks go before, or -1 for a file that stays as it is.
fn anchor_finish(handle: i64, blocks: usize) -> Result<i64, &'static str> {
    let insertion = anchors()
        .lock()
        .map_err(|_| "invalid_state")?
        .get(&handle)
        .ok_or("closed")?
        .finish(blocks);
    Ok(match insertion {
        Insertion::Unchanged => -1,
        Insertion::At(offset) => i64::try_from(offset).map_err(|_| "source_length")?,
    })
}
fn anchor_close(handle: i64) -> Result<(), &'static str> {
    anchors()
        .lock()
        .map_err(|_| "invalid_state")?
        .remove(&handle);
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_anchorOpen(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
) -> jlong {
    boundary(&mut env, |_| anchor_open())
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_anchorPush(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    bytes: JByteArray<'_>,
    length: jint,
) {
    boundary(&mut env, |env| {
        let capacity = env.get_array_length(&bytes).map_err(|_| "invalid_source")?;
        let length = integer(length)?;
        if length > MAX_TALLY_CHUNK || length > integer(capacity)? {
            return Err("source_length");
        }
        let mut chunk = vec![0i8; length];
        env.get_byte_array_region(&bytes, 0, &mut chunk)
            .map_err(|_| "invalid_source")?;
        let chunk: Vec<u8> = chunk.into_iter().map(|byte| byte as u8).collect();
        anchor_push(handle, &chunk)
    });
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_anchorFinish(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    blocks: jint,
) -> jlong {
    boundary(&mut env, |_| anchor_finish(handle, integer(blocks)?))
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_anchorClose(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| anchor_close(handle));
}

// --- Streaming ShortTowerVerifier JNI bridge --------------------------------------------------
struct ShortTowerOwner {
    verifier: Mutex<Option<orcaxr_gcode::short_tower_verify::ShortTowerVerifier>>,
    cancellation: Cancellation,
}
const MAX_SHORT_TOWER_VERIFIERS: usize = 4;
static SHORT_TOWER_OWNERS: OnceLock<Mutex<HashMap<i64, Arc<ShortTowerOwner>>>> = OnceLock::new();
fn short_tower_owners() -> &'static Mutex<HashMap<i64, Arc<ShortTowerOwner>>> {
    SHORT_TOWER_OWNERS.get_or_init(Default::default)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_shortTowerVerifyOpen(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    envelope_json: JString<'_>,
) -> jlong {
    boundary(&mut env, |env| {
        let text: String = env
            .get_string(&envelope_json)
            .map_err(|_| "invalid_options")?
            .into();
        let mut map = short_tower_owners().lock().map_err(|_| "invalid_state")?;
        if map.len() >= MAX_SHORT_TOWER_VERIFIERS {
            return Err("resource_limit");
        }
        let cancellation = Cancellation::default();
        let verifier = orcaxr_gcode::short_tower_verify::ShortTowerVerifier::from_json(
            &text,
            None,
            cancellation.clone(),
        )
        .map_err(|_| "invalid_options")?;
        let handle = NEXT
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
            .map_err(|_| "resource_limit")?;
        map.insert(
            handle,
            Arc::new(ShortTowerOwner {
                verifier: Mutex::new(Some(verifier)),
                cancellation,
            }),
        );
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_shortTowerVerifyPush(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    bytes: JByteArray<'_>,
    length: jint,
) {
    boundary(&mut env, |env| {
        let len = integer(length)?;
        let owner = short_tower_owners()
            .lock()
            .map_err(|_| "invalid_state")?
            .get(&handle)
            .cloned()
            .ok_or("closed")?;
        let mut buf = vec![0i8; len];
        if len > 0 {
            env.get_byte_array_region(&bytes, 0, &mut buf)
                .map_err(|_| "invalid_range")?;
        }
        // SAFETY: `buf` is a live `Vec<i8>` of length `len`, and `i8` and `u8` have identical
        // size and alignment with all bit patterns valid for `u8`.
        let slice = unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const u8, len) };
        let mut guard = owner.verifier.lock().map_err(|_| "invalid_state")?;
        let Some(verifier) = guard.as_mut() else {
            return Err("closed");
        };
        verifier.push_utf8(slice);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_shortTowerVerifyFinish(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let owner = short_tower_owners()
            .lock()
            .map_err(|_| "invalid_state")?
            .remove(&handle)
            .ok_or("closed")?;
        let verifier = owner
            .verifier
            .lock()
            .map_err(|_| "invalid_state")?
            .take()
            .ok_or("closed")?;
        string(env, verifier.finish_json())
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_shortTowerVerifyCancel(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| {
        if let Some(owner) = short_tower_owners()
            .lock()
            .map_err(|_| "invalid_state")?
            .get(&handle)
            .cloned()
        {
            owner.cancellation.cancel();
        }
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_shortTowerVerifyClose(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| {
        if let Some(owner) = short_tower_owners()
            .lock()
            .map_err(|_| "invalid_state")?
            .remove(&handle)
        {
            owner.cancellation.cancel();
            if let Ok(mut guard) = owner.verifier.lock() {
                guard.take();
            }
        }
        Ok(())
    });
}

// --- Unified TWIN_OWNERS pool (Wave 2 LivePrintPlan, Wave 4 TwinSession, Wave 5 Export) ---

const MAX_TWIN_PLANS: usize = 4;
const MAX_TWIN_SESSIONS: usize = 2;
const MAX_TWIN_EXPORTS: usize = 1;

enum TwinOwnerKind {
    PlanBuilder(Box<orcaxr_gcode::plan::LivePrintPlanBuilder>),
    Plan(Arc<orcaxr_gcode::plan::LivePrintPlan>),
    Session(Box<orcaxr_gcode::twin::TwinSession>),
    Exporter(Box<orcaxr_gcode::plan::TwinExporter>),
}

struct TwinSlot {
    owner: TwinOwnerKind,
    staged_packet: Option<Vec<u8>>,
}

static TWIN_OWNERS: OnceLock<Mutex<HashMap<i64, TwinSlot>>> = OnceLock::new();
static NEXT_TWIN: AtomicI64 = AtomicI64::new(1);

fn twin_owners() -> &'static Mutex<HashMap<i64, TwinSlot>> {
    TWIN_OWNERS.get_or_init(Default::default)
}

fn twin_plan_open(file_size: u64) -> Result<i64, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let plan_count = map
        .values()
        .filter(|s| {
            matches!(
                s.owner,
                TwinOwnerKind::PlanBuilder(_) | TwinOwnerKind::Plan(_)
            )
        })
        .count();
    if plan_count >= MAX_TWIN_PLANS {
        return Err("resource_limit");
    }
    let handle = NEXT_TWIN
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
        .map_err(|_| "resource_limit")?;
    map.insert(
        handle,
        TwinSlot {
            owner: TwinOwnerKind::PlanBuilder(Box::new(
                orcaxr_gcode::plan::LivePrintPlanBuilder::new(file_size),
            )),
            staged_packet: None,
        },
    );
    Ok(handle)
}

fn twin_plan_push(handle: i64, bytes: &[u8]) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    match &mut slot.owner {
        TwinOwnerKind::PlanBuilder(builder) => {
            builder.push(bytes);
            Ok(())
        }
        TwinOwnerKind::Plan(_) | TwinOwnerKind::Session(_) | TwinOwnerKind::Exporter(_) => {
            Err("invalid_state")
        }
    }
}

fn twin_plan_finish(handle: i64) -> Result<String, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.remove(&handle).ok_or("closed")?;
    match slot.owner {
        TwinOwnerKind::PlanBuilder(builder) => {
            let plan = Arc::new(builder.finish());
            let json = plan.summary_json();
            map.insert(
                handle,
                TwinSlot {
                    owner: TwinOwnerKind::Plan(plan),
                    staged_packet: None,
                },
            );
            Ok(json)
        }
        TwinOwnerKind::Plan(plan) => {
            let json = plan.summary_json();
            map.insert(
                handle,
                TwinSlot {
                    owner: TwinOwnerKind::Plan(plan),
                    staged_packet: None,
                },
            );
            Ok(json)
        }
        TwinOwnerKind::Session(session) => {
            map.insert(
                handle,
                TwinSlot {
                    owner: TwinOwnerKind::Session(session),
                    staged_packet: slot.staged_packet,
                },
            );
            Err("invalid_state")
        }
        TwinOwnerKind::Exporter(exporter) => {
            map.insert(
                handle,
                TwinSlot {
                    owner: TwinOwnerKind::Exporter(exporter),
                    staged_packet: slot.staged_packet,
                },
            );
            Err("invalid_state")
        }
    }
}

fn twin_plan_query_live(
    handle: i64,
    file_position: u64,
    print_duration_s: f64,
    progress: f64,
    speed_factor: f64,
    active_tool_map_json: &str,
) -> Result<String, &'static str> {
    let plan = {
        let map = twin_owners().lock().map_err(|_| "invalid_state")?;
        let slot = map.get(&handle).ok_or("closed")?;
        match &slot.owner {
            TwinOwnerKind::Plan(plan) => Arc::clone(plan),
            TwinOwnerKind::PlanBuilder(_)
            | TwinOwnerKind::Session(_)
            | TwinOwnerKind::Exporter(_) => {
                return Err("invalid_state");
            }
        }
    };
    plan.query_live(
        file_position,
        print_duration_s,
        progress,
        speed_factor,
        active_tool_map_json,
    )
}

fn twin_plan_layer_at_filament(handle: i64, filament_used_mm: f64) -> Result<i32, &'static str> {
    let plan = {
        let map = twin_owners().lock().map_err(|_| "invalid_state")?;
        let slot = map.get(&handle).ok_or("closed")?;
        match &slot.owner {
            TwinOwnerKind::Plan(plan) => Arc::clone(plan),
            TwinOwnerKind::PlanBuilder(_)
            | TwinOwnerKind::Session(_)
            | TwinOwnerKind::Exporter(_) => {
                return Err("invalid_state");
            }
        }
    };
    Ok(plan.layer_at_filament_mm(filament_used_mm))
}

fn twin_plan_close(handle: i64) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    map.remove(&handle);
    Ok(())
}

fn twin_session_open(plan_handle: i64, palette_json: &str) -> Result<i64, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let session_count = map
        .values()
        .filter(|s| matches!(s.owner, TwinOwnerKind::Session(_)))
        .count();
    if session_count >= MAX_TWIN_SESSIONS {
        return Err("resource_limit");
    }
    let plan = {
        let slot = map.get(&plan_handle).ok_or("closed")?;
        match &slot.owner {
            TwinOwnerKind::Plan(plan) => Arc::clone(plan),
            _ => return Err("invalid_state"),
        }
    };
    let session = orcaxr_gcode::twin::TwinSession::from_plan(plan, palette_json)?;
    let handle = NEXT_TWIN
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
        .map_err(|_| "resource_limit")?;
    map.insert(
        handle,
        TwinSlot {
            owner: TwinOwnerKind::Session(Box::new(session)),
            staged_packet: None,
        },
    );
    Ok(handle)
}

fn twin_session_set_palette(handle: i64, palette_json: &str) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    match &mut slot.owner {
        TwinOwnerKind::Session(session) => session.set_palette(palette_json),
        _ => Err("invalid_state"),
    }
}

fn twin_prepare_ghost(handle: i64, max_verts: u32) -> Result<i32, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    let packet = match &slot.owner {
        TwinOwnerKind::Plan(plan) => plan.prepare_ghost_packet(max_verts),
        TwinOwnerKind::Session(session) => session.plan().prepare_ghost_packet(max_verts),
        TwinOwnerKind::PlanBuilder(_) | TwinOwnerKind::Exporter(_) => return Err("invalid_state"),
    };
    let len = i32::try_from(packet.len()).map_err(|_| "resource_limit")?;
    slot.staged_packet = Some(packet);
    Ok(len)
}

fn twin_prepare_exclude_prisms(handle: i64) -> Result<i32, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    let packet = match &slot.owner {
        TwinOwnerKind::Plan(plan) => plan.prepare_exclude_prisms_packet(),
        TwinOwnerKind::Session(session) => session.plan().prepare_exclude_prisms_packet(),
        TwinOwnerKind::PlanBuilder(_) | TwinOwnerKind::Exporter(_) => return Err("invalid_state"),
    };
    let len = i32::try_from(packet.len()).map_err(|_| "resource_limit")?;
    slot.staged_packet = Some(packet);
    Ok(len)
}

fn twin_session_advance(handle: i64, cursor_json: &str) -> Result<String, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    match &mut slot.owner {
        TwinOwnerKind::Session(session) => session.advance(cursor_json),
        _ => Err("invalid_state"),
    }
}

fn twin_session_push_window(
    handle: i64,
    start_byte: u64,
    bytes: &[u8],
) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    match &mut slot.owner {
        TwinOwnerKind::Session(session) => session.push_window(start_byte, bytes),
        _ => Err("invalid_state"),
    }
}

fn twin_session_layer_cutoff(handle: i64, target_layer: u32) -> Result<String, &'static str> {
    let map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get(&handle).ok_or("closed")?;
    match &slot.owner {
        TwinOwnerKind::Session(session) => Ok(session.layer_cutoff(target_layer)),
        _ => Err("invalid_state"),
    }
}

fn twin_prepare_ribbon_chunk(handle: i64, chunk_id: u32) -> Result<i32, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    let packet = match &slot.owner {
        TwinOwnerKind::Session(session) => session.prepare_ribbon_chunk(chunk_id)?,
        _ => return Err("invalid_state"),
    };
    let len = i32::try_from(packet.len()).map_err(|_| "resource_limit")?;
    slot.staged_packet = Some(packet);
    Ok(len)
}

fn twin_pick_prism(
    handle: i64,
    ray_origin: [f32; 3],
    ray_dir: [f32; 3],
) -> Result<i32, &'static str> {
    let map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get(&handle).ok_or("closed")?;
    match &slot.owner {
        TwinOwnerKind::Session(session) => Ok(session.pick_prism(ray_origin, ray_dir)),
        _ => Err("invalid_state"),
    }
}

fn twin_session_close(handle: i64) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    map.remove(&handle);
    Ok(())
}

fn twin_export_open(palette_json: &str, max_segments: u32) -> Result<i64, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let export_count = map
        .values()
        .filter(|s| matches!(s.owner, TwinOwnerKind::Exporter(_)))
        .count();
    if export_count >= MAX_TWIN_EXPORTS {
        return Err("resource_limit");
    }
    let exporter = orcaxr_gcode::plan::TwinExporter::new(palette_json, max_segments)?;
    let handle = NEXT_TWIN
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
        .map_err(|_| "resource_limit")?;
    map.insert(
        handle,
        TwinSlot {
            owner: TwinOwnerKind::Exporter(Box::new(exporter)),
            staged_packet: None,
        },
    );
    Ok(handle)
}

fn twin_export_push(handle: i64, bytes: &[u8]) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    match &mut slot.owner {
        TwinOwnerKind::Exporter(exporter) => exporter.push(bytes),
        _ => Err("invalid_state"),
    }
}

fn twin_export_finish(handle: i64) -> Result<i32, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    match &mut slot.owner {
        TwinOwnerKind::Exporter(exporter) => {
            let count = exporter.finish()?;
            i32::try_from(count).map_err(|_| "resource_limit")
        }
        _ => Err("invalid_state"),
    }
}

fn twin_export_prepare_chunk(handle: i64, chunk_index: u32) -> Result<i32, &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    let slot = map.get_mut(&handle).ok_or("closed")?;
    let maybe_packet = match &slot.owner {
        TwinOwnerKind::Exporter(exporter) => exporter.prepare_chunk(chunk_index),
        _ => return Err("invalid_state"),
    };
    let Some(packet) = maybe_packet else {
        slot.staged_packet = None;
        return Ok(0);
    };
    let len = i32::try_from(packet.len()).map_err(|_| "resource_limit")?;
    slot.staged_packet = Some(packet);
    Ok(len)
}

fn twin_export_close(handle: i64) -> Result<(), &'static str> {
    let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
    map.remove(&handle);
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPlanOpen(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    file_size: jlong,
) -> jlong {
    boundary(&mut env, |_| {
        let size = u64::try_from(file_size).unwrap_or(0);
        twin_plan_open(size)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPlanPush(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    bytes: JByteArray<'_>,
    length: jint,
) {
    boundary(&mut env, |env| {
        let len = integer(length)?;
        let array_len = env.get_array_length(&bytes).map_err(|_| "invalid_source")?;
        if len > array_len as usize || len > MAX_DECODE_BYTES {
            return Err("invalid_range");
        }
        if len == 0 {
            return Ok(());
        }
        let mut buf = vec![0i8; len];
        env.get_byte_array_region(&bytes, 0, &mut buf)
            .map_err(|_| "invalid_source")?;
        // SAFETY: `i8` and `u8` have identical size and alignment (1 byte), and
        // `buf` is fully initialized with `len` elements for the duration of `raw`.
        let raw: &[u8] =
            unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const u8, buf.len()) };
        twin_plan_push(handle, raw)
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPlanFinish(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jstring {
    boundary(&mut env, |env| {
        let json = twin_plan_finish(handle)?;
        string(env, json)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPlanQueryLive(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    file_position: jlong,
    print_duration_s: jdouble,
    progress: jdouble,
    speed_factor: jdouble,
    active_tool_map_json: JString<'_>,
) -> jstring {
    boundary(&mut env, |env| {
        let map_json: String = env
            .get_string(&active_tool_map_json)
            .map_err(|_| "invalid_request")?
            .into();
        let pos = u64::try_from(file_position).unwrap_or(0);
        let json = twin_plan_query_live(
            handle,
            pos,
            print_duration_s,
            progress,
            speed_factor,
            &map_json,
        )?;
        string(env, json)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPlanLayerAtFilament(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    filament_used_mm: jdouble,
) -> jint {
    boundary(&mut env, |_| {
        twin_plan_layer_at_filament(handle, filament_used_mm)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPlanClose(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| twin_plan_close(handle));
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinSessionOpen(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    plan_handle: jlong,
    palette_json: JString<'_>,
) -> jlong {
    boundary(&mut env, |env| {
        let palette: String = env
            .get_string(&palette_json)
            .map_err(|_| "invalid_request")?
            .into();
        twin_session_open(plan_handle, &palette)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinSessionSetPalette(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    palette_json: JString<'_>,
) {
    boundary(&mut env, |env| {
        let palette: String = env
            .get_string(&palette_json)
            .map_err(|_| "invalid_request")?
            .into();
        twin_session_set_palette(handle, &palette)
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPrepareGhost(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    max_verts: jint,
) -> jint {
    boundary(&mut env, |_| {
        let cap = u32::try_from(max_verts).map_err(|_| "invalid_request")?;
        twin_prepare_ghost(handle, cap)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPrepareExcludePrisms(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jint {
    boundary(&mut env, |_| twin_prepare_exclude_prisms(handle))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinSessionAdvance(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    cursor_json: JString<'_>,
) -> jstring {
    boundary(&mut env, |env| {
        let cursor: String = env
            .get_string(&cursor_json)
            .map_err(|_| "invalid_request")?
            .into();
        let json = twin_session_advance(handle, &cursor)?;
        string(env, json)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinSessionPushWindow(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    start_byte: jlong,
    bytes: JByteArray<'_>,
    length: jint,
) {
    boundary(&mut env, |env| {
        let start = u64::try_from(start_byte).map_err(|_| "invalid_request")?;
        let len = integer(length)?;
        let array_len = env.get_array_length(&bytes).map_err(|_| "invalid_source")?;
        if len > array_len as usize || len > MAX_DECODE_BYTES {
            return Err("invalid_range");
        }
        let mut buf = vec![0i8; len];
        if len > 0 {
            env.get_byte_array_region(&bytes, 0, &mut buf)
                .map_err(|_| "invalid_source")?;
        }
        // SAFETY: `i8` and `u8` have identical layout and `buf` is initialized for `len`.
        let raw: &[u8] =
            unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const u8, buf.len()) };
        twin_session_push_window(handle, start, raw)
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinSessionLayerCutoff(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    target_layer: jint,
) -> jstring {
    boundary(&mut env, |env| {
        let layer = u32::try_from(target_layer).map_err(|_| "invalid_request")?;
        let json = twin_session_layer_cutoff(handle, layer)?;
        string(env, json)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPrepareRibbonChunk(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    chunk_id: jint,
) -> jint {
    boundary(&mut env, |_| {
        let id = u32::try_from(chunk_id).map_err(|_| "invalid_request")?;
        twin_prepare_ribbon_chunk(handle, id)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinCopyPacket(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    target: JByteBuffer<'_>,
) -> jint {
    boundary(&mut env, |env| {
        let mut map = twin_owners().lock().map_err(|_| "invalid_state")?;
        let slot = map.get_mut(&handle).ok_or("closed")?;
        let packet = slot.staged_packet.as_ref().ok_or("invalid_state")?;
        let capacity = env
            .get_direct_buffer_capacity(&target)
            .map_err(|_| "invalid_buffer")?;
        if capacity < packet.len() {
            // Preserve staged_packet when outBuf lacks capacity so caller can reallocate and retry.
            return Err("invalid_buffer");
        }
        let read_only = env
            .call_method(&target, "isReadOnly", "()Z", &[])
            .and_then(|v| v.z())
            .map_err(|_| "invalid_buffer")?;
        if read_only {
            return Err("invalid_buffer");
        }
        let address = env
            .get_direct_buffer_address(&target)
            .map_err(|_| "invalid_buffer")?;
        let len = i32::try_from(packet.len()).map_err(|_| "resource_limit")?;
        // SAFETY: JNI guarantees `target` is a writable direct ByteBuffer with capacity >= packet.len().
        unsafe {
            ptr::copy_nonoverlapping(packet.as_ptr(), address, packet.len());
        }
        slot.staged_packet = None;
        Ok(len)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinPickPrism(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    ray_origin: JFloatArray<'_>,
    ray_dir: JFloatArray<'_>,
) -> jint {
    boundary(&mut env, |env| {
        let origin_len = env
            .get_array_length(&ray_origin)
            .map_err(|_| "invalid_request")?;
        let dir_len = env
            .get_array_length(&ray_dir)
            .map_err(|_| "invalid_request")?;
        if origin_len != 3 || dir_len != 3 {
            return Err("invalid_request");
        }
        let mut origin = [0.0f32; 3];
        let mut dir = [0.0f32; 3];
        env.get_float_array_region(&ray_origin, 0, &mut origin)
            .map_err(|_| "invalid_request")?;
        env.get_float_array_region(&ray_dir, 0, &mut dir)
            .map_err(|_| "invalid_request")?;
        twin_pick_prism(handle, origin, dir)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinSessionClose(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| twin_session_close(handle));
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinExportOpen(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    palette_json: JString<'_>,
    max_segments: jint,
) -> jlong {
    boundary(&mut env, |env| {
        let palette: String = env
            .get_string(&palette_json)
            .map_err(|_| "invalid_request")?
            .into();
        let max_seg = u32::try_from(max_segments).map_err(|_| "invalid_request")?;
        twin_export_open(&palette, max_seg)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinExportPush(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    bytes: JByteArray<'_>,
    length: jint,
) {
    boundary(&mut env, |env| {
        let capacity = env.get_array_length(&bytes).map_err(|_| "invalid_source")?;
        let len = integer(length)?;
        if len > MAX_TALLY_CHUNK || len > integer(capacity)? {
            return Err("source_length");
        }
        let mut buf = vec![0i8; len];
        if len > 0 {
            env.get_byte_array_region(&bytes, 0, &mut buf)
                .map_err(|_| "invalid_source")?;
        }
        // SAFETY: `buf` is a live `Vec<i8>` of length `len`, and `i8`/`u8` share layout and alignment.
        let slice = unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const u8, len) };
        twin_export_push(handle, slice)
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinExportFinish(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) -> jint {
    boundary(&mut env, |_| twin_export_finish(handle))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinExportPrepareChunk(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
    chunk_index: jint,
) -> jint {
    boundary(&mut env, |_| {
        let idx = u32::try_from(chunk_index).map_err(|_| "invalid_request")?;
        twin_export_prepare_chunk(handle, idx)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_NativeGcode_twinExportClose(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    handle: jlong,
) {
    boundary(&mut env, |_| twin_export_close(handle));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thumbnail_anchors_are_bounded_and_never_reused() {
        let handles: Vec<_> = (0..MAX_ANCHORS).map(|_| anchor_open().unwrap()).collect();
        assert_eq!(anchor_open(), Err("resource_limit"));
        anchor_push(handles[0], b"; HEADER_BLOCK_END\n\nG28\n").unwrap();
        assert_eq!(anchor_finish(handles[0], 1), Ok(20));
        assert_eq!(anchor_finish(handles[0], 0), Ok(-1));
        for handle in &handles {
            anchor_close(*handle).unwrap();
        }
        assert_eq!(anchor_push(handles[0], b"x"), Err("closed"));
        let next = anchor_open().unwrap();
        assert!(next > *handles.last().unwrap());
        anchor_close(next).unwrap();
    }
    #[test]
    fn slice_tallies_are_bounded_and_never_reused() {
        let handles: Vec<_> = (0..MAX_TALLIES).map(|_| tally_open().unwrap()).collect();
        assert_eq!(tally_open(), Err("resource_limit"));
        tally_push(handles[0], b";LAYER_CHANGE\nG1 Z0.2\n").unwrap();
        let figures = tally_figures(handles[0]).unwrap();
        assert!(
            figures.contains("\"layers\":\"1\"") && figures.contains("\"lines\":3"),
            "{figures}"
        );
        tally_push(handles[0], b"; filament used [g] = 1.5\n").unwrap();
        assert_eq!(
            tally_summary(handles[0]).unwrap(),
            r#"{"perTool":[{"toolIndex":0,"weightG":1.5}],"empty":false}"#
        );
        for handle in &handles {
            tally_close(*handle).unwrap();
        }
        assert_eq!(tally_push(handles[0], b"x"), Err("closed"));
        assert_eq!(tally_figures(handles[0]), Err("closed"));
        assert_eq!(tally_summary(handles[0]), Err("closed"));
        let next = tally_open().unwrap();
        assert!(next > *handles.last().unwrap());
        tally_close(next).unwrap();
    }
    #[test]
    fn cancelled_work_keeps_its_admission_slot_until_the_last_owner_drops() {
        let first = register(0, "{}").unwrap();
        let active = owner(first).unwrap();
        close(first).unwrap();
        assert!(owner(first).is_err());
        assert!(active.cancellation.is_cancelled());
        let mut replacements = Vec::new();
        for _ in 0..3 {
            replacements.push(register(0, "{}").unwrap());
        }
        assert_eq!(register(0, "{}"), Err("resource_limit"));
        drop(active);
        replacements.push(register(0, "{}").unwrap());
        for handle in replacements {
            assert!(handle > first);
            close(handle).unwrap();
        }
        assert_eq!(LIVE_OWNERS.load(Ordering::Relaxed), 0);
    }
    #[test]
    fn twin_session_close_preserves_plan_arc() {
        let gcode = b"G90\nM83\n;LAYER_CHANGE\nG0 X40 Y40 Z0.2\nG1 X60 Y40 E1.0\n";
        let plan = twin_plan_open(gcode.len() as u64).unwrap();
        twin_plan_push(plan, gcode).unwrap();
        let summary = twin_plan_finish(plan).unwrap();
        assert!(summary.contains("\"totalLayers\":1"));
        let session = twin_session_open(plan, "{}").unwrap();
        assert!(twin_prepare_ghost(session, 0).unwrap() >= 40);
        twin_session_close(session).unwrap();
        // Plan Arc remains alive and queryable after session closes.
        assert!(twin_prepare_ghost(plan, 0).unwrap() >= 40);
        assert!(twin_plan_query_live(plan, gcode.len() as u64, 1.0, 0.5, 1.0, "[]").is_ok());
        twin_plan_close(plan).unwrap();
    }
    #[test]
    fn twin_export_slot_cap_and_eof() {
        let gcode =
            b"G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG0 X20 Y20 Z0.2\nG1 X50 Y20 E1.0\n";
        let h1 = twin_export_open("{}", 1000).unwrap();
        assert_eq!(twin_export_open("{}", 1000), Err("resource_limit"));
        twin_export_push(h1, gcode).unwrap();
        assert_eq!(twin_export_finish(h1), Ok(1));
        assert!(twin_export_prepare_chunk(h1, 0).unwrap() > 40);
        assert_eq!(twin_export_prepare_chunk(h1, 1), Ok(0));
        twin_export_close(h1).unwrap();
        let h2 = twin_export_open("{}", 1000).unwrap();
        assert!(h2 > h1);
        twin_export_close(h2).unwrap();
    }
}
