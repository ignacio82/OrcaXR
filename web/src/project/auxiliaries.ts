import { contentDigest, type AssetPayload, type AssetRepository } from './assets';
import { compareCanonicalText, fnv1a64 } from './domain/canonical';
import { entityId, isStableEntityId, type AssetId, type ExtensionBlobId } from './domain/ids';
import type { ExtensionBlob, JsonValue, ProjectState, SourceAssetDescriptor } from './domain/model';
import { opcLowercase } from './serialization/opcLowercase';

/** Canonical 3MF extension namespace used by preserved ZIP package members. */
export const AUXILIARY_NAMESPACE = 'urn:orcaxr:preserved-3mf-entry';

/** Canonical relationship tag attached to auxiliary `ExtensionBlob` entries. */
export const AUXILIARY_RELATIONSHIP = 'orcaxr:preserve-package-entry';

/** `ProjectState.extensionData` field persisting empty `Auxiliaries/` folders. */
export const AUXILIARY_FOLDERS_KEY = 'https://orcaxr.martinez.fyi/3mf/project/1/auxiliary-folders';

/** Maximum combined auxiliary files and folders permitted per project. */
export const MAX_AUXILIARY_ENTRIES = 256;

/** Maximum combined byte length across all `Auxiliaries/` files per project (64 MiB). */
export const MAX_AUXILIARY_TOTAL_BYTES = 64 * 1024 * 1024;

export interface AuxiliaryEntryView {
  readonly kind: 'folder' | 'file';
  readonly path: string;
  readonly name: string;
  readonly mediaType?: string;
  readonly assetId?: AssetId;
  readonly byteLength: number;
  readonly digest?: string;
}

export interface AuxiliariesListReply {
  readonly entries: readonly AuxiliaryEntryView[];
  readonly totalBytes: number;
  readonly fileCount: number;
}

export interface AuxiliaryStageOptions {
  readonly mediaType?: string;
  readonly assetId?: AssetId;
  readonly label?: string;
}

export interface StagedAuxiliaryPayload {
  readonly path: string;
  readonly label: string;
  readonly blobId?: ExtensionBlobId;
  readonly payload: AssetPayload;
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function isUnderAuxiliaries(path: string): boolean {
  return path.length > 'Auxiliaries/'.length && path.startsWith('Auxiliaries/');
}

export function auxiliaryPathSameOrDescendant(candidate: string, prefix: string): boolean {
  return (
    candidate === prefix ||
    (candidate.length > prefix.length && candidate.startsWith(prefix) && candidate.charCodeAt(prefix.length) === 0x2f)
  );
}

export function replaceAuxiliaryPrefix(full: string, oldPrefix: string, newPrefix: string): string | undefined {
  if (full === oldPrefix) return newPrefix;
  if (full.length > oldPrefix.length && full.startsWith(oldPrefix) && full.charCodeAt(oldPrefix.length) === 0x2f) {
    return `${newPrefix}${full.slice(oldPrefix.length)}`;
  }
  return undefined;
}

export function auxiliaryBasename(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

/**
 * Validates and normalizes an auxiliary path relative to `Auxiliaries/`.
 *
 * Rejects leading `/`, trailing `/`, `.` or `..` traversal, empty segments,
 * backslashes, NUL or control characters, and lone UTF-16 surrogates.
 */
export function normalizeAuxiliaryPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new Error('Auxiliary path must not be empty');
  if (trimmed.startsWith('/')) throw new Error('Auxiliary path must be relative without a leading slash');
  if (trimmed.endsWith('/')) throw new Error('Auxiliary path must not end with a slash');
  for (let index = 0; index < trimmed.length; index += 1) {
    const unit = trimmed.charCodeAt(index);
    if (unit === 0 || unit < 0x20 || unit === 0x7f) {
      throw new Error('Auxiliary path contains forbidden control characters');
    }
    if (unit === 0x5c) {
      throw new Error("Auxiliary path must use '/' separators");
    }
  }
  if (!isWellFormedUtf16(trimmed)) {
    throw new Error('Auxiliary path contains unpaired UTF-16 surrogates');
  }
  const segments = trimmed.split('/');
  if (segments.length < 2) throw new Error('Auxiliary path must be inside Auxiliaries/');
  if (segments[0] !== 'Auxiliaries') throw new Error('Auxiliary path must begin with Auxiliaries/');
  for (const segment of segments) {
    if (segment.length === 0) throw new Error('Auxiliary path must not contain empty segments');
    if (segment === '.' || segment === '..') {
      throw new Error("Auxiliary path must not contain '.' or '..' segments");
    }
  }
  return trimmed;
}

/** Immediate parent folders inside `Auxiliaries/` (excluding `"Auxiliaries"` itself), nearest-root first. */
export function auxiliaryAncestorFolders(path: string): string[] {
  const out: string[] = [];
  const rootLen = 'Auxiliaries'.length;
  for (let index = rootLen + 1; index < path.length; index += 1) {
    if (path.charCodeAt(index) === 0x2f) {
      out.push(path.slice(0, index));
    }
  }
  return out;
}

/** Reads explicit empty/tracked `Auxiliaries/` folders from `state.extensionData`. */
export function readAuxiliaryFolders(state: ProjectState): string[] {
  const raw = state.extensionData?.[AUXILIARY_FOLDERS_KEY];
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    try {
      unique.add(normalizeAuxiliaryPath(item));
    } catch {
      // Ignore malformed foreign entries when reading.
    }
  }
  return [...unique].sort(compareCanonicalText);
}

/** Persists explicit `Auxiliaries/` folders into `state.extensionData`. */
export function writeAuxiliaryFolders(state: ProjectState, folders: readonly string[]): void {
  const existing: Record<string, JsonValue> = { ...(state.extensionData ?? {}) };
  if (folders.length === 0) {
    delete existing[AUXILIARY_FOLDERS_KEY];
  } else {
    const unique = [...new Set(folders)].sort(compareCanonicalText);
    existing[AUXILIARY_FOLDERS_KEY] = unique;
  }
  if (Object.keys(existing).length === 0) {
    delete state.extensionData;
  } else {
    state.extensionData = existing;
  }
}

/** Infers an OPC/MIME media type from optional explicit override or file extension. */
export function inferAuxiliaryMediaType(path: string, explicit?: string): string {
  if (explicit !== undefined) {
    const trimmed = explicit.trim();
    if (trimmed.length > 0) {
      if (!isWellFormedUtf16(trimmed)) {
        throw new Error('Auxiliary mediaType contains invalid UTF-16');
      }
      return trimmed;
    }
  }
  const name = auxiliaryBasename(path);
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 && dot + 1 < name.length ? opcLowercase(name.slice(dot + 1)) : '';
  switch (ext) {
    case 'pdf':
      return 'application/pdf';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'txt':
    case 'md':
    case 'csv':
    case 'log':
      return 'text/plain';
    case 'json':
      return 'application/json';
    case 'step':
    case 'stp':
      return 'application/step';
    case 'stl':
      return 'model/stl';
    case '3mf':
      return 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml';
    default:
      return 'application/octet-stream';
  }
}

function descriptorFor(state: ProjectState, assetId: AssetId): SourceAssetDescriptor | undefined {
  return state.sourceAssets.find((entry) => entry.id === assetId);
}

function assetByteLength(state: ProjectState, assets: AssetRepository, assetId: AssetId): number {
  const payload = assets.peek(assetId);
  if (payload) return payload.bytes.byteLength;
  const descriptor = descriptorFor(state, assetId);
  return descriptor ? Math.max(0, descriptor.byteLength) : 0;
}

/** Lists all auxiliary files and folders (explicit + implicit parents) sorted in canonical UTF-16 order. */
export function listAuxiliaries(state: ProjectState, assets: AssetRepository): AuxiliariesListReply {
  const folderPaths = new Set<string>();
  for (const folder of readAuxiliaryFolders(state)) {
    for (const ancestor of auxiliaryAncestorFolders(folder)) {
      folderPaths.add(ancestor);
    }
    folderPaths.add(folder);
  }
  const entries: AuxiliaryEntryView[] = [];
  let totalBytes = 0;
  let fileCount = 0;
  for (const blob of state.extensionBlobs) {
    if (!isUnderAuxiliaries(blob.path)) continue;
    for (const ancestor of auxiliaryAncestorFolders(blob.path)) {
      folderPaths.add(ancestor);
    }
    const descriptor = descriptorFor(state, blob.assetId);
    const byteLength = assetByteLength(state, assets, blob.assetId);
    totalBytes += byteLength;
    fileCount += 1;
    entries.push({
      kind: 'file',
      path: blob.path,
      name: auxiliaryBasename(blob.path),
      ...(descriptor ? { mediaType: descriptor.mediaType, digest: descriptor.digest } : {}),
      assetId: blob.assetId,
      byteLength,
    });
  }
  for (const folder of folderPaths) {
    entries.push({
      kind: 'folder',
      path: folder,
      name: auxiliaryBasename(folder),
      byteLength: 0,
    });
  }
  entries.sort((left, right) => {
    const byPath = compareCanonicalText(left.path, right.path);
    if (byPath !== 0) return byPath;
    if (left.kind === right.kind) return 0;
    return left.kind === 'folder' ? -1 : 1;
  });
  return { entries, totalBytes, fileCount };
}

/** Exports a defensive copy of one auxiliary file's bytes by relative `"Auxiliaries/..."` path. */
export function exportAuxiliaryBytes(state: ProjectState, assets: AssetRepository, rawPath: string): Uint8Array {
  const path = normalizeAuxiliaryPath(rawPath);
  const blob = state.extensionBlobs.find((entry) => entry.path === path);
  if (!blob) throw new Error('Auxiliary file does not exist');
  const payload = assets.peek(blob.assetId);
  if (!payload) throw new Error('Auxiliary asset bytes are unavailable');
  return payload.bytes.slice();
}

export function checkAuxiliaryPathCollision(
  state: ProjectState,
  candidate: string,
  candidateIsFolder: boolean,
  ignoring?: { readonly path: string; readonly isFolder: boolean },
): void {
  const candLower = opcLowercase(candidate);
  const candAncestors = auxiliaryAncestorFolders(candidate).map((folder) => opcLowercase(folder));
  const isIgnored = (path: string, existingIsFolder: boolean): boolean => {
    if (!ignoring) return false;
    return ignoring.isFolder
      ? auxiliaryPathSameOrDescendant(path, ignoring.path)
      : !existingIsFolder && path === ignoring.path;
  };

  for (const blob of state.extensionBlobs) {
    if (isIgnored(blob.path, false)) continue;
    const lowerBlob = opcLowercase(blob.path);
    if (lowerBlob === candLower) {
      throw new Error('An auxiliary or package file already exists at that path (case-insensitive OPC conflict)');
    }
    if (candidateIsFolder && auxiliaryPathSameOrDescendant(lowerBlob, candLower)) {
      throw new Error('A file already conflicts with that folder path');
    }
    if (candAncestors.includes(lowerBlob)) {
      throw new Error('An existing file blocks a parent folder of that path');
    }
  }

  const allFolders = new Set<string>();
  for (const folder of readAuxiliaryFolders(state)) {
    if (!isIgnored(folder, true)) allFolders.add(folder);
  }
  for (const blob of state.extensionBlobs) {
    if (!isUnderAuxiliaries(blob.path) || isIgnored(blob.path, false)) continue;
    for (const ancestor of auxiliaryAncestorFolders(blob.path)) {
      allFolders.add(ancestor);
    }
  }

  for (const folder of allFolders) {
    const lowerFolder = opcLowercase(folder);
    if (!candidateIsFolder && lowerFolder === candLower) {
      throw new Error('A folder already exists at that path');
    }
    if (candidateIsFolder && lowerFolder === candLower) {
      throw new Error('That folder already exists');
    }
    if (!candidateIsFolder && auxiliaryPathSameOrDescendant(lowerFolder, candLower)) {
      throw new Error('A folder already uses that prefix');
    }
  }
}

export function countDistinctAuxiliaryEntries(state: ProjectState): {
  readonly entries: number;
  readonly bytes: number;
} {
  const folders = new Set<string>();
  for (const folder of readAuxiliaryFolders(state)) {
    for (const ancestor of auxiliaryAncestorFolders(folder)) folders.add(ancestor);
    folders.add(folder);
  }
  let files = 0;
  let bytes = 0;
  for (const blob of state.extensionBlobs) {
    if (!isUnderAuxiliaries(blob.path)) continue;
    files += 1;
    for (const ancestor of auxiliaryAncestorFolders(blob.path)) folders.add(ancestor);
    const descriptor = descriptorFor(state, blob.assetId);
    if (descriptor) bytes += Math.max(0, descriptor.byteLength);
  }
  return { entries: files + folders.size, bytes };
}

export function countNewAuxiliaryAncestors(state: ProjectState, path: string): number {
  const existingFolders = readAuxiliaryFolders(state);
  return auxiliaryAncestorFolders(path).filter(
    (ancestor) =>
      !existingFolders.includes(ancestor) &&
      !state.extensionBlobs.some(
        (blob) => isUnderAuxiliaries(blob.path) && auxiliaryAncestorFolders(blob.path).includes(ancestor),
      ),
  ).length;
}

export function checkAuxiliaryBudgets(
  state: ProjectState,
  replacingFilePath: string | undefined,
  newFileBytes: number,
  additionalEntries: number,
): void {
  if (newFileBytes > MAX_AUXILIARY_TOTAL_BYTES) {
    throw new Error('Auxiliary file exceeds 64 MiB limit');
  }
  const existing = countDistinctAuxiliaryEntries(state);
  let existingBytes = existing.bytes;
  if (replacingFilePath !== undefined) {
    const blob = state.extensionBlobs.find((entry) => entry.path === replacingFilePath);
    const descriptor = blob ? descriptorFor(state, blob.assetId) : undefined;
    if (descriptor) existingBytes = Math.max(0, existingBytes - Math.max(0, descriptor.byteLength));
  }
  if (existing.entries + additionalEntries > MAX_AUXILIARY_ENTRIES) {
    throw new Error('Project exceeds 256 auxiliary entry limit');
  }
  if (existingBytes + newFileBytes > MAX_AUXILIARY_TOTAL_BYTES) {
    throw new Error('Project exceeds 64 MiB auxiliary payload budget');
  }
}

export function allocateExtensionBlobId(state: ProjectState, path: string): ExtensionBlobId {
  const occupied = new Set(state.extensionBlobs.map((blob) => blob.id as string));
  const raw = new Uint8Array(path.length * 2);
  for (let index = 0; index < path.length; index += 1) {
    const unit = path.charCodeAt(index);
    raw[index * 2] = unit & 0xff;
    raw[index * 2 + 1] = unit >>> 8;
  }
  const hash = fnv1a64(raw);
  for (let suffix = 0; suffix < 1024; suffix += 1) {
    const candidate = suffix === 0 ? `import:auxblob:${hash}` : `import:auxblob:${hash}-${suffix}`;
    if (!occupied.has(candidate)) {
      return entityId<'extension-blob'>(candidate);
    }
  }
  throw new Error('Exhausted auxiliary blob ID space');
}

export function makeAuxiliaryExtensionBlob(id: ExtensionBlobId, path: string, assetId: AssetId): ExtensionBlob {
  return {
    id,
    namespace: AUXILIARY_NAMESPACE,
    path,
    assetId,
    relationships: [AUXILIARY_RELATIONSHIP],
  };
}

export function buildStagedAuxiliaryPayload(
  state: ProjectState,
  assets: AssetRepository,
  rawPath: string,
  bytes: Uint8Array,
  options: AuxiliaryStageOptions = {},
): StagedAuxiliaryPayload {
  if (bytes.byteLength > MAX_AUXILIARY_TOTAL_BYTES) {
    throw new Error('Auxiliary file exceeds 64 MiB limit');
  }
  const path = normalizeAuxiliaryPath(rawPath);
  const existingBlob = state.extensionBlobs.find((blob) => blob.path === path);
  const replacing = existingBlob?.path;
  checkAuxiliaryPathCollision(
    state,
    path,
    false,
    replacing !== undefined ? { path: replacing, isFolder: false } : undefined,
  );
  const additionalEntries = (existingBlob ? 0 : 1) + countNewAuxiliaryAncestors(state, path);
  checkAuxiliaryBudgets(state, replacing, bytes.byteLength, additionalEntries);

  const mediaType = inferAuxiliaryMediaType(path, options.mediaType);
  const digest = contentDigest(bytes);
  const trimmedLabel = options.label?.trim();
  const label = trimmedLabel && trimmedLabel.length > 0 ? trimmedLabel : `Import auxiliary ${auxiliaryBasename(path)}`;

  let assetId: AssetId;
  if (options.assetId !== undefined) {
    if (!isStableEntityId(options.assetId)) {
      throw new Error('Auxiliary asset ID must be a stable entity ID');
    }
    assetId = options.assetId;
  } else {
    const existingByDigest = assets.findByDigest(digest) ?? undefined;
    if (existingByDigest) {
      assetId = existingByDigest.descriptor.id;
    } else {
      const stateMatch = state.sourceAssets.find((entry) => entry.digest === digest);
      if (stateMatch) {
        assetId = stateMatch.id;
      } else {
        const occupied = new Set(state.sourceAssets.map((entry) => entry.id as string));
        const digestHex = digest.startsWith('fnv1a64:') ? digest.slice('fnv1a64:'.length) : '0000000000000000';
        let chosen: AssetId | undefined;
        for (let suffix = 0; suffix < 1024; suffix += 1) {
          const candidate = entityId<'asset'>(
            suffix === 0 ? `import:aux:${digestHex}` : `import:aux:${digestHex}-${suffix}`,
          );
          if (!occupied.has(candidate) && !assets.has(candidate)) {
            chosen = candidate;
            break;
          }
        }
        if (!chosen) throw new Error('Exhausted auxiliary asset ID space');
        assetId = chosen;
      }
    }
  }

  const descriptor: SourceAssetDescriptor = {
    id: assetId,
    kind: 'extension',
    digest,
    byteLength: bytes.byteLength,
    mediaType,
    sourceFilename: auxiliaryBasename(path),
    provenance: { source: 'import' },
  };
  return {
    path,
    label,
    ...(existingBlob ? { blobId: existingBlob.id } : {}),
    payload: { descriptor, bytes: bytes.slice() },
  };
}
