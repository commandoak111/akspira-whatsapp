import { createHash } from 'node:crypto';
import type { Store } from '../store/store.ts';
import type { MediaAsset } from '../store/types.ts';
import { AppError, badRequest, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';

/**
 * Media upload/download (Stage 4).
 * Outbound: bytes -> WhatsApp media id via MetaClient.uploadWhatsAppMedia
 * (multipart), or resumable Graph upload for a file handle. Mock mode
 * returns a clearly-labelled mock id and stores bytes locally.
 * Inbound: Meta media id -> info -> download bytes -> storage abstraction
 * with size/type limits. Default storage is in-memory (MVP); swap with an
 * S3/filesystem adapter implementing MediaStorage before high volume.
 */

export interface MediaStorage {
  put(key: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  /** Optional: remove stored bytes (data-deletion / retention). */
  delete?(key: string): Promise<void>;
}

/** Default in-memory media ceiling; oldest blobs evict first (Wave3 BUG-7c). */
export const MEMORY_STORAGE_MAX_BYTES = 64 * 1024 * 1024;

export class MemoryMediaStorage implements MediaStorage {
  private blobs = new Map<string, { bytes: Uint8Array; mimeType: string }>();
  private totalBytes = 0;
  private maxBytes: number;
  constructor(maxBytes: number = MEMORY_STORAGE_MAX_BYTES) { this.maxBytes = maxBytes; }
  async put(key: string, bytes: Uint8Array, mimeType: string): Promise<void> {
    const prev = this.blobs.get(key);
    if (prev) this.totalBytes -= prev.bytes.length;
    this.blobs.delete(key); // re-insert at the end (newest)
    this.blobs.set(key, { bytes, mimeType });
    this.totalBytes += bytes.length;
    // Bounded memory: evict oldest first. The just-written blob is newest,
    // so it survives unless it alone exceeds the ceiling.
    while (this.totalBytes > this.maxBytes && this.blobs.size > 1) {
      const oldestKey = this.blobs.keys().next().value as string;
      const oldest = this.blobs.get(oldestKey)!;
      this.blobs.delete(oldestKey);
      this.totalBytes -= oldest.bytes.length;
    }
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.blobs.get(key)?.bytes ?? null;
  }
  async delete(key: string): Promise<void> {
    const prev = this.blobs.get(key);
    if (prev) { this.totalBytes -= prev.bytes.length; this.blobs.delete(key); }
  }
  get size(): number { return this.blobs.size; }
  get bytesStored(): number { return this.totalBytes; }
}

/** WhatsApp media limits (bytes) by kind. */
export const MEDIA_LIMITS: Record<string, number> = {
  image: 5 * 1024 * 1024,
  sticker: 500 * 1024,
  audio: 16 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
};
export const MEDIA_MIME_KIND: Record<string, string> = {
  'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'sticker',
  'audio/aac': 'audio', 'audio/mp4': 'audio', 'audio/mpeg': 'audio',
  'audio/amr': 'audio', 'audio/ogg': 'audio',
  'video/mp4': 'video', 'video/3gpp': 'video',
  'application/pdf': 'document', 'text/plain': 'document',
  'application/msword': 'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
  'application/vnd.ms-excel': 'document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'document',
};

/** Strip path separators/traversal/control chars from a client filename. */
export function sanitizeFilename(raw: string): string {
  const base = String(raw || '').split(/[\\/]/).pop() || '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '').trim().slice(0, 120);
  return cleaned || 'file';
}

export function mediaKindForMime(mimeType: string): string | null {
  return MEDIA_MIME_KIND[(mimeType || '').toLowerCase().split(';')[0].trim()] || null;
}

export function assertMediaAllowed(mimeType: string, sizeBytes: number): string {
  const kind = mediaKindForMime(mimeType);
  if (!kind) throw badRequest(`Unsupported media type: ${mimeType || '(none)'}`);
  const limit = MEDIA_LIMITS[kind];
  if (sizeBytes <= 0) throw badRequest('Media file is empty');
  if (sizeBytes > limit) {
    throw new AppError(413, 'media_too_large',
      `${kind} media is ${sizeBytes} bytes; WhatsApp limit is ${limit} bytes`);
  }
  return kind;
}

/**
 * Magic-byte sniffing (Wave3 BUG-7a): the declared mime type is
 * client-supplied, so verify the actual bytes match before anything is
 * stored or forwarded to Meta. Returns a canonical sniffed type or null.
 */
export function sniffMediaMime(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  const ascii = (from: number, text: string) =>
    [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (bytes.length >= 12 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(0, '%PDF-')) return 'application/pdf';
  if (ascii(0, 'OggS')) return 'audio/ogg';
  if (ascii(0, '#!AMR')) return 'audio/amr';
  if (ascii(0, 'ID3') || starts(0xff, 0xfb) || starts(0xff, 0xf3) || starts(0xff, 0xf2)) return 'audio/mpeg';
  // ADTS AAC sync (0xFFF, layer bits 00) — after MP3 frame sync checks above.
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (bytes.length >= 12 && ascii(4, 'ftyp')) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand.startsWith('3gp')) return 'video/3gpp';
    if (brand.startsWith('M4A') || brand.startsWith('M4B')) return 'audio/mp4';
    return 'video/mp4'; // isom/iso2/mp41/mp42/avc1/... family
  }
  if (starts(0x50, 0x4b, 0x03, 0x04)) return 'application/zip'; // docx/xlsx containers
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) return 'application/x-ole-storage'; // legacy doc/xls
  // Plain text: no NUL/control bytes (tab/newline/CR allowed), valid UTF-8.
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  if (sample.length && sample.every((b) => b === 0x09 || b === 0x0a || b === 0x0d || b >= 0x20)) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(sample); return 'text/plain'; }
    catch { return null; }
  }
  return null;
}

/** Declared mime -> sniffed types that legitimately match it. */
const SNIFF_COMPATIBLE: Record<string, string[]> = {
  'image/jpeg': ['image/jpeg'],
  'image/png': ['image/png'],
  'image/webp': ['image/webp'],
  'audio/aac': ['audio/aac'],
  'audio/mp4': ['audio/mp4', 'video/mp4'],
  'audio/mpeg': ['audio/mpeg'],
  'audio/amr': ['audio/amr'],
  'audio/ogg': ['audio/ogg'],
  'video/mp4': ['video/mp4', 'audio/mp4'],
  'video/3gpp': ['video/3gpp', 'video/mp4'],
  'application/pdf': ['application/pdf'],
  'text/plain': ['text/plain'],
  'application/msword': ['application/x-ole-storage'],
  'application/vnd.ms-excel': ['application/x-ole-storage'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['application/zip'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['application/zip'],
};

/** Reject bytes whose magic signature does not match the declared type. */
export function assertMediaBytesMatchMime(mimeType: string, bytes: Uint8Array): void {
  const declared = (mimeType || '').toLowerCase().split(';')[0].trim();
  const sniffed = sniffMediaMime(bytes);
  const allowed = SNIFF_COMPATIBLE[declared];
  if (!allowed) return; // unsupported declared type is assertMediaAllowed's job
  if (!sniffed || !allowed.includes(sniffed)) {
    throw badRequest(
      `File content does not match declared type ${declared}`
      + (sniffed ? ` (looks like ${sniffed})` : ' (unrecognised file signature)')
      + '. Upload the original file without renaming its extension.');
  }
}

/**
 * Decode base64 media with pre-decode size guard: reject oversized or
 * malformed payloads before allocating the decoded buffer.
 */
export function decodeMediaBase64(base64: string, mimeType: string): Uint8Array {
  const kind = mediaKindForMime(mimeType);
  if (!kind) throw badRequest(`Unsupported media type: ${mimeType || '(none)'}`);
  const cleaned = base64.replace(/\s/g, '');
  const maxBase64Chars = Math.ceil(MEDIA_LIMITS[kind] / 3) * 4 + 4;
  if (cleaned.length > maxBase64Chars) {
    throw new AppError(413, 'media_too_large',
      `${kind} media exceeds the WhatsApp limit of ${MEDIA_LIMITS[kind]} bytes`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    throw badRequest('base64 file content is malformed');
  }
  return new Uint8Array(Buffer.from(cleaned, 'base64'));
}

/** Absolute inbound-download ceiling (documents above this stay on Meta). */
export const MEDIA_DOWNLOAD_MAX_BYTES = 32 * 1024 * 1024;

export class MediaService {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  storage: MediaStorage;
  appId: string | null;
  constructor(store: Store, contacts: ContactsService, sender: MetaSendService,
    opts: { storage?: MediaStorage; appId?: string | null } = {}) {
    this.store = store; this.contacts = contacts; this.sender = sender;
    this.storage = opts.storage || new MemoryMediaStorage();
    this.appId = opts.appId ?? null;
  }

  private async recordAsset(input: Omit<MediaAsset, 'id' | 'createdAt' | 'sha256' | 'storageKey'>,
    bytes: Uint8Array): Promise<MediaAsset> {
    const asset: MediaAsset = {
      ...input, id: this.store.id(), createdAt: this.store.now(),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      storageKey: `${input.tenantId}/${input.projectId}/${this.store.id()}`,
    };
    await this.storage.put(asset.storageKey, bytes, input.mimeType);
    this.store.mediaAssets.set(asset.id, asset);
    return asset;
  }

  /**
   * Upload outbound media bytes; returns a WhatsApp media id for sendMedia.
   * Live project -> Meta multipart upload. Mock project -> mock id (labelled).
   */
  async uploadOutbound(tenantId: string, projectId: string,
    input: { filename: string; mimeType: string; base64: string }, actor: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    if (typeof input.filename !== 'string' || !input.filename.trim()) throw badRequest('filename is required');
    if (typeof input.base64 !== 'string' || !input.base64) throw badRequest('base64 file content is required');
    const filename = sanitizeFilename(input.filename);
    const bytes = decodeMediaBase64(input.base64, input.mimeType);
    const kind = assertMediaAllowed(input.mimeType, bytes.length);
    assertMediaBytesMatchMime(input.mimeType, bytes);
    const client = this.sender.clientFor(project);
    let mediaId: string; let mock = false;
    if (client) {
      mediaId = (await client.uploadWhatsAppMedia(bytes, input.mimeType, filename)).mediaId;
    } else {
      mock = true;
      mediaId = `mock_media_${this.store.id()}`;
    }
    const asset = await this.recordAsset({
      tenantId, projectId, metaMediaId: mediaId, direction: 'out',
      mimeType: input.mimeType, filename, sizeBytes: bytes.length,
    }, bytes);
    this.store.auditLog(tenantId, actor, 'media.uploaded', `${kind} ${filename} ${bytes.length}B mock=${mock}`);
    return { mediaId, kind, mock, assetId: asset.id, sizeBytes: bytes.length };
  }

  /** Resumable Graph upload -> file handle (templates/catalog). Needs META_APP_ID + live client. */
  async uploadResumable(tenantId: string, projectId: string,
    input: { filename: string; mimeType: string; base64: string }, actor: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    if (!this.appId) throw new AppError(503, 'not_configured', 'META_APP_ID env is required for resumable upload');
    if (typeof input.base64 !== 'string' || !input.base64) throw badRequest('base64 file content is required');
    const bytes = decodeMediaBase64(input.base64, input.mimeType);
    assertMediaAllowed(input.mimeType, bytes.length);
    assertMediaBytesMatchMime(input.mimeType, bytes);
    const client = this.sender.clientFor(project);
    if (!client) throw new AppError(422, 'meta_not_connected', 'Meta is not connected for this project (mock mode)');
    const filename = sanitizeFilename(input.filename);
    const r = await client.uploadResumable(this.appId, bytes, input.mimeType, filename);
    this.store.auditLog(tenantId, actor, 'media.resumable_uploaded', `${filename} chunks=${r.chunks}`);
    return { handle: r.handle, chunks: r.chunks, sizeBytes: bytes.length };
  }

  /**
   * Download an inbound Meta media id into storage. Enforces the same
   * type/size limits before storing; returns asset metadata (not bytes).
   */
  async downloadInbound(tenantId: string, projectId: string, metaMediaId: string, actor: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    if (!metaMediaId?.trim()) throw badRequest('mediaId is required');
    const existing = [...this.store.mediaAssets.values()]
      .find((a) => a.tenantId === tenantId && a.projectId === projectId
        && a.metaMediaId === metaMediaId && a.direction === 'in');
    if (existing) return { asset: existing, deduped: true };
    const client = this.sender.clientFor(project);
    if (!client) throw new AppError(422, 'meta_not_connected', 'Meta is not connected for this project (mock mode)');
    const info = await client.getMediaInfo(metaMediaId);
    if (info.fileSize !== null) assertMediaAllowed(info.mimeType, info.fileSize);
    const kindLimit = MEDIA_LIMITS[mediaKindForMime(info.mimeType) || 'document'];
    const { bytes, contentType } = await client.downloadMedia(info.url,
      { maxBytes: Math.min(kindLimit, MEDIA_DOWNLOAD_MAX_BYTES) });
    const mimeType = info.mimeType || contentType || 'application/octet-stream';
    assertMediaAllowed(mimeType, bytes.length);
    assertMediaBytesMatchMime(mimeType, bytes);
    const asset = await this.recordAsset({
      tenantId, projectId, metaMediaId, direction: 'in',
      mimeType, filename: null, sizeBytes: bytes.length,
    }, bytes);
    this.store.auditLog(tenantId, actor, 'media.downloaded', `${metaMediaId} ${bytes.length}B`);
    return { asset, deduped: false };
  }

  listAssets(tenantId: string, projectId?: string): MediaAsset[] {
    return [...this.store.mediaAssets.values()]
      .filter((a) => a.tenantId === tenantId && (!projectId || a.projectId === projectId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getAssetBytes(tenantId: string, assetId: string): Promise<{ asset: MediaAsset; bytes: Uint8Array }> {
    const asset = this.store.mediaAssets.get(assetId);
    if (!asset || asset.tenantId !== tenantId) throw notFound('Media asset not found');
    const bytes = await this.storage.get(asset.storageKey);
    if (!bytes) throw notFound('Media bytes no longer in storage (in-memory storage clears on restart; check STORAGE_PROVIDER)');
    return { asset, bytes };
  }
}
