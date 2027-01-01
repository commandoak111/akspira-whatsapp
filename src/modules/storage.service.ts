import { signSigV4 } from '../core/sigv4.ts';
import { MemoryMediaStorage, type MediaStorage } from './media.service.ts';
import type { AppConfig } from '../config.ts';

/**
 * Media storage adapters behind the MediaStorage interface.
 * Default: in-memory (mock/dev/staging, lost on restart — safe fallback,
 * no network, no keys). STORAGE_PROVIDER=s3 selects the SDK-free
 * SigV4-signed S3-compatible adapter (AWS S3 virtual-hosted style, or
 * path-style when S3_ENDPOINT is set: Cloudflare R2 / MinIO).
 * STORAGE_PROVIDER=r2 is an explicit alias that additionally requires
 * S3_ENDPOINT (R2 signs with region 'auto' — loadConfig defaults it).
 * Fetch is injectable so tests stay mock-safe with zero real calls.
 */
export type StorageFetchLike = (url: string, init: {
  method: string; headers: Record<string, string>; body?: Uint8Array; signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;

/** WA-A17: every external storage fetch is time-bounded (30s; media bodies). */
export const STORAGE_FETCH_TIMEOUT_MS = 30_000;

export interface S3StorageOptions {
  bucket: string; region: string; endpoint?: string | null;
  accessKeyId: string; secretAccessKey: string;
  /** Temporary-credential session token (STS/R2 temporary tokens). */
  sessionToken?: string | null;
  fetchFn?: StorageFetchLike;
}

export class S3MediaStorage implements MediaStorage {
  opts: S3StorageOptions;
  fetchFn: StorageFetchLike;
  constructor(opts: S3StorageOptions) {
    if (!opts.bucket || !opts.accessKeyId || !opts.secretAccessKey) {
      throw new Error('S3 storage requires bucket, accessKeyId and secretAccessKey');
    }
    this.opts = opts;
    const rawFetch = opts.fetchFn || (globalThis.fetch as unknown as StorageFetchLike);
    this.fetchFn = (url, init) => rawFetch(url,
      { ...init, signal: AbortSignal.timeout(STORAGE_FETCH_TIMEOUT_MS) });
  }

  /** 'r2' when the endpoint is Cloudflare R2, 'custom' for other endpoints, else 'aws'. */
  get endpointKind(): 'aws' | 'r2' | 'custom' {
    if (!this.opts.endpoint) return 'aws';
    return this.opts.endpoint.includes('r2.cloudflarestorage.com') ? 'r2' : 'custom';
  }

  private urlFor(key: string): string {
    const encoded = key.split('/').map(encodeURIComponent).join('/');
    const base = this.opts.endpoint
      ? `${this.opts.endpoint.replace(/\/$/, '')}/${this.opts.bucket}`
      : `https://${this.opts.bucket}.s3.${this.opts.region}.amazonaws.com`;
    return `${base}/${encoded}`;
  }

  private async request(method: 'PUT' | 'GET' | 'DELETE', key: string,
    body?: Uint8Array, mimeType?: string) {
    const url = this.urlFor(key);
    const headers = signSigV4({
      method, url, region: this.opts.region, service: 's3',
      accessKeyId: this.opts.accessKeyId, secretAccessKey: this.opts.secretAccessKey,
      headers: {
        ...(mimeType ? { 'content-type': mimeType } : {}),
        ...(this.opts.sessionToken ? { 'x-amz-security-token': this.opts.sessionToken } : {}),
      },
      body,
    });
    const res = await this.fetchFn(url, { method, headers, ...(body ? { body } : {}) });
    return res;
  }

  async put(key: string, bytes: Uint8Array, mimeType: string): Promise<void> {
    const res = await this.request('PUT', key, bytes, mimeType);
    if (!res.ok) throw new Error(`S3 PUT ${key} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await this.request('GET', key);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`S3 GET ${key} failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Idempotent: S3/R2 DELETE of a missing key succeeds (204). */
  async delete(key: string): Promise<void> {
    const res = await this.request('DELETE', key);
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 DELETE ${key} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
  }
}

export function createMediaStorage(config: AppConfig, fetchFn?: StorageFetchLike): MediaStorage {
  if (config.storageProvider === 'memory') return new MemoryMediaStorage();
  if (config.storageProvider === 's3' || config.storageProvider === 'r2') {
    if (!config.s3Bucket || !config.s3AccessKeyId || !config.s3SecretAccessKey) {
      throw new Error('STORAGE_PROVIDER=s3|r2 requires S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
    }
    if (config.storageProvider === 'r2' && !config.s3Endpoint) {
      throw new Error('STORAGE_PROVIDER=r2 requires S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com');
    }
    return new S3MediaStorage({
      bucket: config.s3Bucket, region: config.s3Region, endpoint: config.s3Endpoint,
      accessKeyId: config.s3AccessKeyId, secretAccessKey: config.s3SecretAccessKey,
      sessionToken: config.s3SessionToken, fetchFn,
    });
  }
  throw new Error(`STORAGE_PROVIDER=${config.storageProvider} is not supported (use memory|s3|r2)`);
}

/** Secret-free storage status for ops/UI data (never includes keys). */
export function storageStatus(config: AppConfig) {
  const kind = config.storageProvider;
  const durable = kind === 's3' || kind === 'r2';
  return {
    provider: kind,
    durable,
    configured: kind === 'memory'
      || Boolean(config.s3Bucket && config.s3AccessKeyId && config.s3SecretAccessKey
        && (kind !== 'r2' || config.s3Endpoint)),
    endpointKind: kind === 'memory' ? 'memory'
      : !config.s3Endpoint ? 'aws'
      : config.s3Endpoint.includes('r2.cloudflarestorage.com') ? 'r2' : 'custom',
    region: durable ? config.s3Region : null,
    bucketConfigured: Boolean(config.s3Bucket),
    ...(durable ? {} : { warning: 'In-memory media storage: uploaded/downloaded media bytes are lost on restart/sleep. Set STORAGE_PROVIDER=s3|r2 with bucket + keys for durable media.' }),
  };
}
