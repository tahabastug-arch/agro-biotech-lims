import { pathToFileURL } from 'node:url';
import { loadConfig } from '../config/env.js';
import { hashPassword } from '../security/password.js';
import { withTransaction } from './context.js';
import { createDbPool, type DbPool } from './pool.js';

export interface BootstrapAdminInput {
  email: string;
  fullName: string;
  password: string;
  title?: string;
  labCode?: string;
  labName?: string;
  labDepartment?: string;
}

export interface BootstrapAdminResult {
  userId: string;
  email: string;
  labId: string | null;
  labCode: string | null;
  createdUser: boolean;
}

const MIN_BOOTSTRAP_PASSWORD_LENGTH = 12;
const DISALLOWED_PASSWORDS = new Set([
  'biotechlab!2026',
  'password1234',
  'admin1234567',
  'changeme1234',
  '123456789012',
]);

export function validateBootstrapInput(input: BootstrapAdminInput): BootstrapAdminInput {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const password = input.password;
  const title = (input.title ?? 'Platform Yöneticisi').trim();
  const labCode = input.labCode?.trim();
  const labName = input.labName?.trim();
  const labDepartment = input.labDepartment?.trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Geçerli bir ADMIN_EMAIL adresi belirtilmelidir.');
  }
  if (fullName.length < 2) {
    throw new Error('ADMIN_FULL_NAME en az 2 karakter olmalıdır.');
  }
  if (password.length < MIN_BOOTSTRAP_PASSWORD_LENGTH) {
    throw new Error(
      `ADMIN_PASSWORD en az ${MIN_BOOTSTRAP_PASSWORD_LENGTH} karakter uzunluğunda olmalıdır.`
    );
  }
  if (DISALLOWED_PASSWORDS.has(password.toLowerCase())) {
    throw new Error('ADMIN_PASSWORD olarak bilinen veya zayıf bir parola kullanılamaz.');
  }
  if ((labCode && !labName) || (!labCode && labName)) {
    throw new Error('Başlangıç laboratuvarı için LAB_CODE ve LAB_NAME birlikte verilmelidir.');
  }

  return {
    email,
    fullName,
    password,
    title,
    labCode: labCode || undefined,
    labName: labName || undefined,
    labDepartment: labDepartment || undefined,
  };
}

/**
 * Production-safe bootstrap for creating or updating the initial platform_admin
 * account (and optional initial lab) without hardcoded demo credentials.
 */
export async function bootstrapPlatformAdmin(
  migratePool: DbPool,
  rawInput: BootstrapAdminInput
): Promise<BootstrapAdminResult> {
  const input = validateBootstrapInput(rawInput);
  const passwordHash = await hashPassword(input.password);

  return withTransaction(migratePool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('agro_lims_initial_setup'))`);

    const existingRes = await client.query<{ id: string }>(
      `SELECT id FROM public.users WHERE lower(email) = lower($1) LIMIT 1`,
      [input.email]
    );
    const createdUser = existingRes.rowCount === 0;

    const userRes = await client.query<{ id: string; email: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
       VALUES ($1, $2, $3, $4, true, true)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash,
             is_active = true,
             is_platform_admin = true
       RETURNING id, email`,
      [input.email, input.fullName, input.title ?? 'Platform Yöneticisi', passwordHash]
    );

    const userId = userRes.rows[0]!.id;
    let labId: string | null = null;
    let labCode: string | null = null;

    if (input.labCode && input.labName) {
      const labRes = await client.query<{ id: string; code: string }>(
        `INSERT INTO public.labs (code, name, department, is_active)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (code) DO UPDATE
           SET name = EXCLUDED.name,
               department = COALESCE(EXCLUDED.department, public.labs.department),
               is_active = true
         RETURNING id, code`,
        [input.labCode, input.labName, input.labDepartment ?? 'Tarımsal Biyoteknoloji']
      );
      labId = labRes.rows[0]!.id;
      labCode = labRes.rows[0]!.code;

      await client.query(
        `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
         VALUES ($1, $2, 'lab_admin', true, true)
         ON CONFLICT (lab_id, user_id) DO UPDATE
           SET role = 'lab_admin',
               is_active = true`,
        [labId, userId]
      );
    }

    return {
      userId,
      email: userRes.rows[0]!.email,
      labId,
      labCode,
      createdUser,
    };
  });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const email = process.env.ADMIN_EMAIL ?? '';
  const fullName = process.env.ADMIN_FULL_NAME ?? '';
  const password = process.env.ADMIN_PASSWORD ?? '';
  const title = process.env.ADMIN_TITLE;
  const labCode = process.env.LAB_CODE;
  const labName = process.env.LAB_NAME;
  const labDepartment = process.env.LAB_DEPARTMENT;

  const migratePool = createDbPool(config.DATABASE_MIGRATE_URL, 2);
  try {
    const result = await bootstrapPlatformAdmin(migratePool, {
      email,
      fullName,
      password,
      title,
      labCode,
      labName,
      labDepartment,
    });
    console.log(
      `[bootstrap-admin] Platform yöneticisi hazır: ${result.email} (${result.createdUser ? 'yeni oluşturuldu' : 'güncellendi'})${result.labCode ? ` | Lab: ${result.labCode}` : ''}`
    );
  } finally {
    await migratePool.end();
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((err) => {
    console.error('[bootstrap-admin] Hata:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
