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
}

export class MemoryMediaStorage implements MediaStorage {
  private blobs = new Map<string, { bytes: Uint8Array; mimeType: string }>();
  async put(key: string, bytes: Uint8Array, mimeType: string): Promise<void> {
    this.blobs.set(key, { bytes, mimeType });
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.blobs.get(key)?.bytes ?? null;
  }
  get size(): number { return this.blobs.size; }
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
    const bytes = new Uint8Array(Buffer.from(input.base64, 'base64'));
    const kind = assertMediaAllowed(input.mimeType, bytes.length);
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
    const bytes = new Uint8Array(Buffer.from(input.base64 || '', 'base64'));
    assertMediaAllowed(input.mimeType, bytes.length);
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
    const { bytes, contentType } = await client.downloadMedia(info.url);
    const mimeType = info.mimeType || contentType || 'application/octet-stream';
    assertMediaAllowed(mimeType, bytes.length);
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
    if (!bytes) throw notFound('Media bytes no longer in storage (in-memory storage clears on restart)');
    return { asset, bytes };
  }
}
