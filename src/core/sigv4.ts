import { createHash, createHmac } from 'node:crypto';

/** Minimal AWS Signature V4 signer (S3 + SES adapters). Pure + unit-tested. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();

export interface SigV4Input {
  method: string; url: string; region: string; service: string;
  accessKeyId: string; secretAccessKey: string;
  headers?: Record<string, string>; body?: string | Uint8Array;
  now?: Date;
}

export function signSigV4(input: SigV4Input): Record<string, string> {
  const url = new URL(input.url);
  const now = input.now || new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(input.body ?? '');
  const headers: Record<string, string> = {
    host: url.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    ...(input.headers || {}),
  };
  const signedNames = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = signedNames
    .map((n) => `${n}:${String(headers[Object.keys(headers).find((k) => k.toLowerCase() === n)!]).trim()}\n`)
    .join('');
  const canonicalRequest = [
    input.method.toUpperCase(),
    url.pathname.split('/').map((seg) => encodeURIComponent(decodeURIComponent(seg))).join('/'),
    url.searchParams.toString(),
    canonicalHeaders,
    signedNames.join(';'),
    payloadHash,
  ].join('\n');
  const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  let key: Buffer = hmac(`AWS4${input.secretAccessKey}`, dateStamp);
  key = hmac(key, input.region); key = hmac(key, input.service); key = hmac(key, 'aws4_request');
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, `
      + `SignedHeaders=${signedNames.join(';')}, Signature=${signature}`,
  };
}
