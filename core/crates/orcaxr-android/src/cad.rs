use jni::{
    JNIEnv,
    objects::{JClass, JString},
    sys::{jbyteArray, jdouble, jlong},
};
use orcaxr_cad::{EvalOptions, budget::CancelHandle, evaluate_recipe_json};
use serde_json::json;
use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_CadEngineBridge_nativeCreateCancelHandle(
    _env: JNIEnv<'_>,
    _class: JClass<'_>,
) -> jlong {
    let boxed = Box::new(CancelHandle::new());
    Box::into_raw(boxed) as jlong
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_CadEngineBridge_nativeCancel(
    _env: JNIEnv<'_>,
    _class: JClass<'_>,
    handle: jlong,
) {
    if handle == 0 {
        return;
    }
    // SAFETY: Caller passes a live handle created by `nativeCreateCancelHandle`
    // and guarantees it is not destroyed until after `nativeCancel` returns.
    let cancel = unsafe { &*(handle as *const CancelHandle) };
    cancel.cancel();
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_CadEngineBridge_nativeDestroyCancelHandle(
    _env: JNIEnv<'_>,
    _class: JClass<'_>,
    handle: jlong,
) {
    if handle == 0 {
        return;
    }
    // SAFETY: Handle was created by `Box::into_raw` in `nativeCreateCancelHandle`
    // and is destroyed exactly once after all evaluations referencing it finish.
    unsafe {
        drop(Box::from_raw(handle as *mut CancelHandle));
    }
}

/// Evaluates a schema-1 parametric recipe JSON and returns a single packed little-endian frame:
/// `[u32 meta_json_len][meta_json_utf8]` followed by, for each output body:
/// `[u32 pos_f32_count][pos f32 LE bytes][u32 idx_u32_count][idx u32 LE bytes][u32 node_u32_count][node u32 LE bytes]`.
/// On structured CAD failure, throws `java/lang/IllegalArgumentException` with the JSON `CadError`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_orcaxr_core_CadEngineBridge_nativeEvaluate(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    recipe_json: JString<'_>,
    params_json: JString<'_>,
    section_z_mm: jdouble,
    cancel_handle: jlong,
) -> jbyteArray {
    let recipe_str = match env.get_string(&recipe_json) {
        Ok(s) => String::from(s),
        Err(_) => {
            let _ = env.throw_new(
                "java/lang/IllegalArgumentException",
                "Invalid recipe JSON string",
            );
            return ptr::null_mut();
        }
    };
    let params_str = match env.get_string(&params_json) {
        Ok(s) => String::from(s),
        Err(_) => {
            let _ = env.throw_new(
                "java/lang/IllegalArgumentException",
                "Invalid params JSON string",
            );
            return ptr::null_mut();
        }
    };

    let cancel = if cancel_handle != 0 {
        // SAFETY: Caller keeps cancel_handle alive for the full duration of `nativeEvaluate`.
        Some(unsafe { (*(cancel_handle as *const CancelHandle)).clone() })
    } else {
        None
    };

    let result = catch_unwind(AssertUnwindSafe(move || {
        let overrides = if params_str.trim().is_empty()
            || params_str.trim() == "{}"
            || params_str.trim() == "null"
        {
            None
        } else {
            let parsed: BTreeMap<String, f64> = serde_json::from_str(&params_str).map_err(|e| {
                json!({ "code": "invalid_recipe", "message": format!("Invalid params JSON: {e}") }).to_string()
            })?;
            Some(parsed)
        };
        let options = EvalOptions {
            param_overrides: overrides,
            cancel,
            section_z_mm: section_z_mm.is_finite().then_some(section_z_mm),
            ..EvalOptions::default()
        };
        let model = evaluate_recipe_json(&recipe_str, &options)
            .map_err(|err| serde_json::to_string(&err).unwrap_or_else(|_| err.message.clone()))?;

        let meta_json = json!({
            "recipeHash": model.recipe_hash,
            "resolvedParams": model.resolved_params,
            "nodeIdTable": model.node_id_table,
            "inspection": model.inspection,
            "evalStepsUsed": model.eval_steps_used,
            "sectionSvg": model.section_svg,
        })
        .to_string();
        let meta_bytes = meta_json.as_bytes();

        let body_bytes: usize = model
            .bodies
            .iter()
            .map(|b| {
                12 + b.mesh.positions.len() * 4
                    + b.mesh.indices.len() * 4
                    + b.mesh.face_node_ids.len() * 4
            })
            .sum();
        let mut out = Vec::with_capacity(4 + meta_bytes.len() + body_bytes);
        out.extend_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(meta_bytes);
        for body in &model.bodies {
            out.extend_from_slice(&(body.mesh.positions.len() as u32).to_le_bytes());
            for &p in &body.mesh.positions {
                out.extend_from_slice(&p.to_le_bytes());
            }
            out.extend_from_slice(&(body.mesh.indices.len() as u32).to_le_bytes());
            for &i in &body.mesh.indices {
                out.extend_from_slice(&i.to_le_bytes());
            }
            out.extend_from_slice(&(body.mesh.face_node_ids.len() as u32).to_le_bytes());
            for &n in &body.mesh.face_node_ids {
                out.extend_from_slice(&n.to_le_bytes());
            }
        }
        Ok::<Vec<u8>, String>(out)
    }));

    match result {
        Ok(Ok(bytes)) => match env.byte_array_from_slice(&bytes) {
            Ok(arr) => arr.into_raw(),
            Err(_) => {
                let _ = env.throw_new(
                    "java/lang/OutOfMemoryError",
                    "Failed to allocate CAD output buffer",
                );
                ptr::null_mut()
            }
        },
        Ok(Err(err_json)) => {
            let _ = env.throw_new("java/lang/IllegalArgumentException", err_json);
            ptr::null_mut()
        }
        Err(_) => {
            let _ = env.throw_new(
                "java/lang/IllegalStateException",
                "{\"code\":\"non_manifold_output\",\"message\":\"Internal panic caught inside CAD kernel\"}",
            );
            ptr::null_mut()
        }
    }
}
