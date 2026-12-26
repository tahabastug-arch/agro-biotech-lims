import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const CIPHER_PREFIX = 'enc:v1:';

function deriveEncryptionKey(): Buffer {
  const seed =
    process.env.INTEGRATIONS_ENCRYPTION_KEY?.trim() ||
    process.env.DATABASE_APP_URL?.trim() ||
    'agro-biotech-lims-local-offline-keystore-v1';
  return createHash('sha256').update(`agro-lims-smtp-key:${seed}`, 'utf8').digest();
}

export function encryptSecretValue(plaintext: string): string {
  const key = deriveEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecretValue(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith(CIPHER_PREFIX)) {
    return stored;
  }
  const rest = stored.slice(CIPHER_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Şifrelenmiş parola biçimi geçersiz.');
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = deriveEncryptionKey();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
