import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

/**
 * AES-256-GCM encryption for Meta access tokens at rest.
 * Key material comes from TOKEN_ENCRYPTION_KEY env (any string >= 16 chars;
 * derived to 32 bytes via scrypt with a fixed app salt — rotate by re-encrypting).
 * Format: v1.<iv b64url>.<tag b64url>.<ciphertext b64url>
 * Never log plaintext or key. Tampering fails GCM auth and throws.
 */
// WA-A21: scrypt is deliberately slow; deriving per send added that cost
// to every message. Cache the derived key per secret value (process
// lifetime, bounded) — same key material, same ciphertext format.
const derivedKeyCache = new Map<string, Buffer>();
function deriveKey(secret: string): Buffer {
  if (!secret || secret.length < 16) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be set (>= 16 chars) to encrypt/decrypt Meta tokens');
  }
  let key = derivedKeyCache.get(secret);
  if (!key) {
    if (derivedKeyCache.size >= 4) derivedKeyCache.clear();
    key = scryptSync(secret, 'akspira-token-encryption-v1', 32);
    derivedKeyCache.set(secret, key);
  }
  return key;
}

export function encryptSecret(plaintext: string, keyMaterial: string): string {
  const key = deriveKey(keyMaterial);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

export function decryptSecret(payload: string, keyMaterial: string): string {
  const parts = (payload || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Invalid encrypted secret format');
  const key = deriveKey(keyMaterial);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  // Throws on tamper / wrong key (GCM auth failure) — caller must not fall back to plaintext.
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
}

export function isEncryptedSecret(payload: string | null | undefined): boolean {
  return typeof payload === 'string' && payload.startsWith('v1.') && payload.split('.').length === 4;
}
