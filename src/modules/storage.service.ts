import { signSigV4 } from '../core/sigv4.ts';
import { MemoryMediaStorage, type MediaStorage } from './media.service.ts';
import type { AppConfig } from '../config.ts';

/**
 * Slice 3 media storage adapters behind the MediaStorage interface.
 * Default: in-memory (mock/dev, lost on restart). S3-compatible adapter
 * (AWS S3 / R2 / MinIO via S3_ENDPOINT) is selected by STORAGE_PROVIDER=s3
 * and only talks to the network when configured; fetch is injectable so
 * tests stay mock-safe with zero real calls.
 */
export type StorageFetchLike = (url: string, init: {
  method: string; headers: Record<string, string>; body?: Uint8Array;
}) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;

export interface S3StorageOptions {
  bucket: string; region: string; endpoint?: string | null;
  accessKeyId: string; secretAccessKey: string;
  fetchFn?: StorageFetchLike;
}

export class S3MediaStorage implements MediaStorage {
  opts: S3StorageOptions;
  fetchFn: StorageFetchLike;
  constructor(opts: S3StorageOptions) {
    this.opts = opts;
    this.fetchFn = opts.fetchFn || (globalThis.fetch as unknown as StorageFetchLike);
  }

  private urlFor(key: string): string {
    const encoded = key.split('/').map(encodeURIComponent).join('/');
    const base = this.opts.endpoint
      ? `${this.opts.endpoint.replace(/\/$/, '')}/${this.opts.bucket}`
      : `https://${this.opts.bucket}.s3.${this.opts.region}.amazonaws.com`;
    return `${base}/${encoded}`;
  }

  async put(key: string, bytes: Uint8Array, mimeType: string): Promise<void> {
    const url = this.urlFor(key);
    const headers = signSigV4({
      method: 'PUT', url, region: this.opts.region, service: 's3',
      accessKeyId: this.opts.accessKeyId, secretAccessKey: this.opts.secretAccessKey,
      headers: { 'content-type': mimeType }, body: bytes,
    });
    const res = await this.fetchFn(url, { method: 'PUT', headers, body: bytes });
    if (!res.ok) throw new Error(`S3 PUT ${key} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const url = this.urlFor(key);
    const headers = signSigV4({
      method: 'GET', url, region: this.opts.region, service: 's3',
      accessKeyId: this.opts.accessKeyId, secretAccessKey: this.opts.secretAccessKey,
    });
    const res = await this.fetchFn(url, { method: 'GET', headers });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`S3 GET ${key} failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

export function createMediaStorage(config: AppConfig, fetchFn?: StorageFetchLike): MediaStorage {
  if (config.storageProvider === 'memory') return new MemoryMediaStorage();
  if (config.storageProvider === 's3') {
    if (!config.s3Bucket || !config.s3AccessKeyId || !config.s3SecretAccessKey) {
      throw new Error('STORAGE_PROVIDER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
    }
    return new S3MediaStorage({
      bucket: config.s3Bucket, region: config.s3Region, endpoint: config.s3Endpoint,
      accessKeyId: config.s3AccessKeyId, secretAccessKey: config.s3SecretAccessKey, fetchFn,
    });
  }
  throw new Error(`STORAGE_PROVIDER=${config.storageProvider} is not supported (use memory|s3)`);
}
