import { execFile, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function assertSafeKeychainIdentifier(value: string, label: string): string {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(value)) {
    throw new Error(`INVALID_KEYCHAIN_${label}`);
  }
  return value;
}

export async function runSecurityInteractiveCommand(commandLine: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn('/usr/bin/security', ['-i'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.once('error', reject);
    proc.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`SECURITY_CLI_FAILED: exit=${code ?? 'null'} ${stderr.trim()}`));
    });
    proc.stdin.write(`${commandLine}\n`);
    proc.stdin.end();
  });
}

export interface DesktopSecrets {
  postgresSuperuserPassword: string;
  limsOwnerPassword: string;
  limsAppPassword: string;
  sessionHmacSecret: string;
}

export interface SecretProtector {
  isEncryptionAvailable(): Promise<boolean> | boolean;
  encryptString(plainText: string): Promise<Buffer> | Buffer;
  decryptString(encrypted: Buffer): Promise<string> | string;
}

/**
 * macOS Keychain-backed master key protector for standalone Node/Electron execution
 * when Electron safeStorage is not passed directly, or wraps Electron safeStorage.
 * Never falls back to plaintext storage.
 */
export function createMacOsKeychainProtector(serviceName = 'org.agrobiotech.lims.desktop.masterkey'): SecretProtector {
  const safeService = assertSafeKeychainIdentifier(serviceName, 'SERVICE');
  const safeAccount = assertSafeKeychainIdentifier('desktop-runtime-master-key', 'ACCOUNT');

  async function getOrCreateKeychainMasterKey(): Promise<Buffer> {
    try {
      const { stdout } = await execFileAsync('/usr/bin/security', [
        'find-generic-password',
        '-a',
        safeAccount,
        '-s',
        safeService,
        '-w',
      ]);
      const hex = stdout.trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    } catch {
      // Key does not exist yet; create it in user login Keychain without passing secret in argv
    }

    const newKeyHex = randomBytes(32).toString('hex');
    await runSecurityInteractiveCommand(
      `add-generic-password -U -a "${safeAccount}" -s "${safeService}" -w "${newKeyHex}"`
    );
    return Buffer.from(newKeyHex, 'hex');
  }

  return {
    async isEncryptionAvailable() {
      try {
        await fs.access('/usr/bin/security', fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    async encryptString(plainText: string): Promise<Buffer> {
      const key = await getOrCreateKeychainMasterKey();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]);
    },
    async decryptString(payload: Buffer): Promise<string> {
      if (payload.length < 28) {
        throw new Error('CORRUPTED_ENCRYPTED_SECRET_PAYLOAD');
      }
      const key = await getOrCreateKeychainMasterKey();
      const iv = payload.subarray(0, 12);
      const tag = payload.subarray(12, 28);
      const enc = payload.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    },
  };
}

function generateStrongSecret(): string {
  // 24 random bytes base64url + prefix guarantees >32 chars and passes all production secret checks
  return `AgLims_${randomBytes(24).toString('base64url')}!9`;
}

export async function loadOrInitializeSecrets(
  secretsDir: string,
  protector: SecretProtector
): Promise<DesktopSecrets> {
  const available = await protector.isEncryptionAvailable();
  if (!available) {
    throw new Error(
      'SECRET_STORAGE_UNAVAILABLE: Güvenli anahtar deposu (safeStorage / macOS Keychain) kullanılamıyor; düz metin parola saklama reddedildi.'
    );
  }

  await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
  const secretFilePath = path.join(secretsDir, 'credentials.enc');

  try {
    const encryptedBytes = await fs.readFile(secretFilePath);
    const decryptedJson = await protector.decryptString(encryptedBytes);
    const parsed = JSON.parse(decryptedJson) as Partial<DesktopSecrets>;
    if (
      typeof parsed.postgresSuperuserPassword === 'string' &&
      parsed.postgresSuperuserPassword.length >= 16 &&
      typeof parsed.limsOwnerPassword === 'string' &&
      parsed.limsOwnerPassword.length >= 16 &&
      typeof parsed.limsAppPassword === 'string' &&
      parsed.limsAppPassword.length >= 16 &&
      typeof parsed.sessionHmacSecret === 'string' &&
      parsed.sessionHmacSecret.length >= 16
    ) {
      return parsed as DesktopSecrets;
    }
    throw new Error('INVALID_SECRET_SCHEMA');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      throw new Error('SECRET_DECRYPTION_FAILED: Mevcut şifreli kimlik bilgileri çözülemedi veya bozulmuş.');
    }
  }

  const freshSecrets: DesktopSecrets = {
    postgresSuperuserPassword: generateStrongSecret(),
    limsOwnerPassword: generateStrongSecret(),
    limsAppPassword: generateStrongSecret(),
    sessionHmacSecret: generateStrongSecret(),
  };

  const encrypted = await protector.encryptString(JSON.stringify(freshSecrets));
  const tmpPath = `${secretFilePath}.tmp-${randomBytes(6).toString('hex')}`;
  await fs.writeFile(tmpPath, encrypted, { mode: 0o600 });
  await fs.rename(tmpPath, secretFilePath);

  return freshSecrets;
}

export function redactSecrets(input: string, secrets?: Partial<DesktopSecrets> | null): string {
  let out = input
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgres://[REDACTED]')
    .replace(/(password|secret|token)\s*=\s*[^\s"']+/gi, '$1=[REDACTED]');
  if (secrets) {
    for (const val of Object.values(secrets)) {
      if (typeof val === 'string' && val.length >= 6) {
        out = out.split(val).join('[REDACTED]');
      }
    }
  }
  return out;
}
