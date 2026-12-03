import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DROPBOX_CODE_PREFIX,
  downloadFromDropbox,
  fetchLatestDropbox,
  formatDropboxTransferCode,
  parseDropboxTransferCode,
  uploadToDropbox,
} from '../DropboxClient';

const SAMPLE_ID = '0123456789abcdef0123456789abcdef';
const SAMPLE_TOKEN = 'a'.repeat(64);

void test('formats and parses full transfer codes and id:token shorthand', () => {
  const code = formatDropboxTransferCode('http://192.168.1.50:3000/', SAMPLE_ID, SAMPLE_TOKEN);
  assert.equal(code, `${DROPBOX_CODE_PREFIX}|http://192.168.1.50:3000|${SAMPLE_ID}|${SAMPLE_TOKEN}`);

  const parsed = parseDropboxTransferCode(`  ${code}  `);
  assert.deepEqual(parsed, {
    endpoint: 'http://192.168.1.50:3000',
    id: SAMPLE_ID,
    token: SAMPLE_TOKEN,
  });

  const shorthand = parseDropboxTransferCode(`${SAMPLE_ID}:${SAMPLE_TOKEN}`, 'http://192.168.1.50:3000');
  assert.deepEqual(shorthand, parsed);

  assert.throws(() => parseDropboxTransferCode(`${SAMPLE_ID}:${SAMPLE_TOKEN}`, ''), /Configure an external/);
  assert.throws(() => parseDropboxTransferCode('bad-code'), /Unrecognized/);
  assert.throws(
    () => parseDropboxTransferCode(`${DROPBOX_CODE_PREFIX}|ftp://bad|${SAMPLE_ID}|${SAMPLE_TOKEN}`),
    /invalid server URL/i,
  );
});

void test('uploads, checks latest, and downloads with claim token or server bearer auth', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakePayload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    if (url.endsWith('/api/dropbox') && init?.method === 'POST') {
      return new Response(
        JSON.stringify({
          id: SAMPLE_ID,
          token: SAMPLE_TOKEN,
          filename: 'benchy.3mf',
          bytes: fakePayload.byteLength,
          expiresAt: 1_900_000_000_000,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/api/dropbox/latest')) {
      return new Response(
        JSON.stringify({
          pending: {
            id: SAMPLE_ID,
            filename: 'benchy.3mf',
            bytes: fakePayload.byteLength,
            expiresAt: 1_900_000_000_000,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith(`/api/dropbox/${SAMPLE_ID}`)) {
      return new Response(fakePayload, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.ms-package.3dmanufacturing-3dpackaging',
          'Content-Disposition': 'attachment; filename="benchy.3mf"',
        },
      });
    }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const uploaded = await uploadToDropbox('http://127.0.0.1:3000', fakePayload, 'benchy.3mf', {
    authHeaders: { Authorization: 'Bearer server-tok' },
    fetcher,
  });
  assert.equal(uploaded.id, SAMPLE_ID);
  assert.equal(uploaded.filename, 'benchy.3mf');
  assert.equal(uploaded.transferCode, `${DROPBOX_CODE_PREFIX}|http://127.0.0.1:3000|${SAMPLE_ID}|${SAMPLE_TOKEN}`);
  assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, 'Bearer server-tok');

  const latest = await fetchLatestDropbox('http://127.0.0.1:3000', {
    authHeaders: { Authorization: 'Bearer server-tok' },
    fetcher,
  });
  assert.equal(latest?.id, SAMPLE_ID);
  assert.equal(latest?.filename, 'benchy.3mf');

  const downloadedClaim = await downloadFromDropbox('http://127.0.0.1:3000', SAMPLE_ID, {
    claimToken: SAMPLE_TOKEN,
    fetcher,
  });
  assert.equal(downloadedClaim.filename, 'benchy.3mf');
  assert.deepEqual(downloadedClaim.bytes, fakePayload);
  assert.equal((calls[2].init?.headers as Record<string, string>)['X-OrcaXR-Dropbox-Token'], SAMPLE_TOKEN);

  // Disabled dropbox gives actionable message
  const disabledFetcher = (async () =>
    new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  await assert.rejects(
    () => fetchLatestDropbox('http://127.0.0.1:3000', { fetcher: disabledFetcher }),
    /ORCAXR_DROPBOX=1/,
  );
});
