import { fetchLocalNetwork, normalizeHttpEndpoint } from './LocalNetworkAccess';

export const DROPBOX_CODE_PREFIX = 'orcaxr-dropbox:v1';
const DROPBOX_ID_RE = /^[0-9a-f]{32}$/i;
const DROPBOX_TOKEN_RE = /^[0-9a-f]{64}$/i;

export interface DropboxUploadResult {
  readonly id: string;
  readonly token: string;
  readonly filename: string;
  readonly bytes: number;
  readonly expiresAt: number;
  readonly transferCode: string;
}

export interface DropboxPendingItem {
  readonly id: string;
  readonly filename: string;
  readonly bytes: number;
  readonly expiresAt: number;
}

export interface DropboxDownloadResult {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
}

export interface ParsedDropboxTransferCode {
  readonly endpoint: string;
  readonly id: string;
  readonly token: string;
}

export interface DropboxRequestOptions {
  readonly authHeaders?: Readonly<Record<string, string>>;
  readonly ttlMs?: number;
  readonly signal?: AbortSignal;
  readonly fetcher?: typeof fetchLocalNetwork;
}

export interface DropboxDownloadOptions {
  readonly claimToken?: string;
  readonly authHeaders?: Readonly<Record<string, string>>;
  readonly fallbackFilename?: string;
  readonly signal?: AbortSignal;
  readonly fetcher?: typeof fetchLocalNetwork;
}

export function formatDropboxTransferCode(endpoint: string, id: string, token: string): string {
  const normalized = normalizeHttpEndpoint(endpoint);
  if (!normalized) throw new Error('A valid http(s) server URL is required.');
  if (!DROPBOX_ID_RE.test(id) || !DROPBOX_TOKEN_RE.test(token)) {
    throw new Error('Invalid dropbox transfer identifier or claim token.');
  }
  return `${DROPBOX_CODE_PREFIX}|${normalized}|${id.toLowerCase()}|${token.toLowerCase()}`;
}

export function parseDropboxTransferCode(raw: string, fallbackEndpoint = ''): ParsedDropboxTransferCode {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Enter a transfer code.');

  if (trimmed.startsWith(`${DROPBOX_CODE_PREFIX}|`)) {
    const parts = trimmed.split('|');
    if (parts.length !== 4) {
      throw new Error('Transfer code is malformed.');
    }
    const endpoint = normalizeHttpEndpoint(parts[1]);
    const id = parts[2].trim().toLowerCase();
    const token = parts[3].trim().toLowerCase();
    if (!endpoint) throw new Error('Transfer code contains an invalid server URL.');
    if (!DROPBOX_ID_RE.test(id) || !DROPBOX_TOKEN_RE.test(token)) {
      throw new Error('Transfer code contains an invalid transfer ID or claim token.');
    }
    return { endpoint, id, token };
  }

  // Shorthand `<id>:<token>` for devices already configured with the same server URL.
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0) {
    const id = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const token = trimmed
      .slice(colonIdx + 1)
      .trim()
      .toLowerCase();
    if (DROPBOX_ID_RE.test(id) && DROPBOX_TOKEN_RE.test(token)) {
      const endpoint = normalizeHttpEndpoint(fallbackEndpoint);
      if (!endpoint) {
        throw new Error('Configure an external slicer server URL first, or paste the full transfer code.');
      }
      return { endpoint, id, token };
    }
  }

  throw new Error('Unrecognized transfer code format.');
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const json = (await response.json()) as { error?: { code?: string; message?: string } };
    const code = json?.error?.code;
    if (response.status === 404 && code === 'NOT_FOUND') {
      return 'Server dropbox is disabled. Start the OrcaXR server with ORCAXR_DROPBOX=1 to enable device handoff.';
    }
    if (response.status === 404 && code === 'DROPBOX_NOT_FOUND') {
      return 'Transfer not found, already claimed, or expired.';
    }
    if (json?.error?.message) return json.error.message;
  } catch {
    // Non-JSON error body
  }
  if (response.status === 401) return 'Server authentication failed. Check the external slicer bearer token.';
  if (response.status === 413) return 'Project file exceeds the server upload limit.';
  return `${fallback} (HTTP ${response.status}).`;
}

function parseContentDispositionFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const quoted = /filename="([^"]+)"/i.exec(header);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const bare = /filename=([^;\s]+)/i.exec(header);
  if (bare?.[1]?.trim()) return bare[1].trim();
  return fallback;
}

export async function uploadToDropbox(
  endpoint: string,
  bytes: Uint8Array,
  filename: string,
  options: DropboxRequestOptions = {},
): Promise<DropboxUploadResult> {
  const base = normalizeHttpEndpoint(endpoint);
  if (!base) {
    throw new Error('Configure an OrcaXR external server URL first.');
  }
  const fetcher = options.fetcher ?? fetchLocalNetwork;
  const form = new FormData();
  const safeName = filename.trim() || 'project.3mf';
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  form.set(
    'file',
    new Blob([copy], {
      type: safeName.toLowerCase().endsWith('.3mf')
        ? 'application/vnd.ms-package.3dmanufacturing-3dpackaging'
        : 'application/octet-stream',
    }),
    safeName,
  );
  if (options.ttlMs !== undefined) {
    form.set('ttlMs', String(Math.max(1000, Math.min(120_000, Math.round(options.ttlMs)))));
  }
  const response = await fetcher(`${base}/api/dropbox`, {
    method: 'POST',
    headers: { ...(options.authHeaders ?? {}) },
    body: form,
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Dropbox upload failed'));
  }
  const payload = (await response.json()) as {
    id?: string;
    token?: string;
    filename?: string;
    bytes?: number;
    expiresAt?: number;
  };
  if (
    typeof payload.id !== 'string' ||
    typeof payload.token !== 'string' ||
    !DROPBOX_ID_RE.test(payload.id) ||
    !DROPBOX_TOKEN_RE.test(payload.token)
  ) {
    throw new Error('Server returned an invalid dropbox transfer receipt.');
  }
  const outName = typeof payload.filename === 'string' && payload.filename.trim() ? payload.filename : safeName;
  const outBytes = typeof payload.bytes === 'number' ? payload.bytes : bytes.byteLength;
  const expiresAt = typeof payload.expiresAt === 'number' ? payload.expiresAt : Date.now() + 120_000;
  return {
    id: payload.id,
    token: payload.token,
    filename: outName,
    bytes: outBytes,
    expiresAt,
    transferCode: formatDropboxTransferCode(base, payload.id, payload.token),
  };
}

export async function fetchLatestDropbox(
  endpoint: string,
  options: DropboxRequestOptions = {},
): Promise<DropboxPendingItem | null> {
  const base = normalizeHttpEndpoint(endpoint);
  if (!base) {
    throw new Error('Configure an OrcaXR external server URL first.');
  }
  const fetcher = options.fetcher ?? fetchLocalNetwork;
  const response = await fetcher(`${base}/api/dropbox/latest`, {
    method: 'GET',
    headers: { ...(options.authHeaders ?? {}) },
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to check server dropbox'));
  }
  const payload = (await response.json()) as { pending?: Partial<DropboxPendingItem> | null };
  const pending = payload?.pending;
  if (!pending || typeof pending.id !== 'string' || !DROPBOX_ID_RE.test(pending.id)) {
    return null;
  }
  return {
    id: pending.id,
    filename: typeof pending.filename === 'string' && pending.filename.trim() ? pending.filename : 'project.3mf',
    bytes: typeof pending.bytes === 'number' ? pending.bytes : 0,
    expiresAt: typeof pending.expiresAt === 'number' ? pending.expiresAt : Date.now(),
  };
}

export async function downloadFromDropbox(
  endpoint: string,
  id: string,
  options: DropboxDownloadOptions = {},
): Promise<DropboxDownloadResult> {
  const base = normalizeHttpEndpoint(endpoint);
  if (!base) {
    throw new Error('Configure an OrcaXR external server URL first.');
  }
  if (!DROPBOX_ID_RE.test(id)) {
    throw new Error('Invalid transfer ID.');
  }
  const fetcher = options.fetcher ?? fetchLocalNetwork;
  const headers: Record<string, string> = {};
  if (options.claimToken) {
    headers['X-OrcaXR-Dropbox-Token'] = options.claimToken;
  } else if (options.authHeaders) {
    Object.assign(headers, options.authHeaders);
  }
  const response = await fetcher(`${base}/api/dropbox/${id.toLowerCase()}`, {
    method: 'GET',
    headers,
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Dropbox download failed'));
  }
  const buffer = await response.arrayBuffer();
  const filename = parseContentDispositionFilename(
    response.headers.get('content-disposition'),
    options.fallbackFilename?.trim() || 'project.3mf',
  );
  const contentType = response.headers.get('content-type') || 'application/vnd.ms-package.3dmanufacturing-3dpackaging';
  return {
    bytes: new Uint8Array(buffer),
    filename,
    contentType,
  };
}
