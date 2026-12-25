import type { AppConfig } from '../../config/env.js';
import { validateBootstrapInput } from '../../db/bootstrap-admin.js';
import { withTransaction } from '../../db/context.js';
import { createDbPool, type DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { hashPassword } from '../../security/password.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { loginWithPassword } from '../auth/auth.service.js';
import { checkPgDumpTools } from '../ops/backup.service.js';
import { getStorageAdapter } from '../ops/storage.adapter.js';

export interface SetupDisciplineOption {
  disciplineKey: string;
  displayName: string;
  category: string;
  description: string;
}

export interface SetupStatusResponse {
  setupRequired: boolean;
  desktopLocalMode: boolean;
  systemReady: {
    databaseConnected: boolean;
    migrationsAppliedCount: number;
    latestMigrationVersion: string | null;
    storageWritable: boolean;
    backupToolsAvailable: boolean;
  };
  availableDisciplines: SetupDisciplineOption[];
}

export interface InitialSetupInput {
  labName: string;
  labCode: string;
  labDepartment: string;
  labDescription?: string | null;
  disciplineKeys?: string[];
  adminFullName: string;
  adminEmail: string;
  adminTitle?: string | null;
  adminPassword: string;
  ipAddress: string;
  userAgent: string;
}

export interface InitialSetupResult {
  setupCompleted: true;
  lab: {
    id: string;
    code: string;
    name: string;
    department: string;
  };
  enabledDisciplines: string[];
  enabledModules: string[];
  loginResult: Awaited<ReturnType<typeof loginWithPassword>>;
}

async function withEphemeralMigratePool<T>(
  migrateUrl: string,
  fn: (migratePool: DbPool) => Promise<T>
): Promise<T> {
  const migratePool = createDbPool(migrateUrl, 1);
  try {
    return await fn(migratePool);
  } finally {
    await migratePool.end().catch(() => undefined);
  }
}

/**
 * Inspects whether initial laboratory & administrator setup is required,
 * along with sanitized system readiness indicators (never exposes secrets or URLs).
 */
export async function getSetupStatus(config: AppConfig): Promise<SetupStatusResponse> {
  return withEphemeralMigratePool(config.DATABASE_MIGRATE_URL, async (migratePool) => {
    let databaseConnected = false;
    let migrationsAppliedCount = 0;
    let latestMigrationVersion: string | null = null;
    let userCount = 0;
    let availableDisciplines: SetupDisciplineOption[] = [];

    try {
      const userRes = await migratePool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.users`
      );
      databaseConnected = true;
      userCount = userRes.rows[0]?.cnt ?? 0;

      if (userCount === 0) {
        const migRes = await migratePool.query<{ cnt: number; latest: string | null }>(
          `SELECT count(*)::int AS cnt, max(version) AS latest FROM public.schema_migrations`
        );
        migrationsAppliedCount = migRes.rows[0]?.cnt ?? 0;
        latestMigrationVersion = migRes.rows[0]?.latest ?? null;

        const discRes = await migratePool.query<SetupDisciplineOption>(
          `SELECT discipline_key AS "disciplineKey",
                  display_name AS "displayName",
                  category,
                  description
           FROM public.discipline_definitions
           WHERE is_active = true
           ORDER BY is_system DESC, display_name ASC`
        );
        availableDisciplines = discRes.rows;
      }
    } catch {
      databaseConnected = false;
    }

    if (!databaseConnected || userCount > 0) {
      return {
        setupRequired: false,
        desktopLocalMode: config.DESKTOP_LOCAL_MODE,
        systemReady: {
          databaseConnected,
          migrationsAppliedCount: 0,
          latestMigrationVersion: null,
          storageWritable: false,
          backupToolsAvailable: false,
        },
        availableDisciplines: [],
      };
    }

    const [storageHealth, pgTools] = await Promise.all([
      getStorageAdapter().getHealth(),
      checkPgDumpTools(),
    ]);

    return {
      setupRequired: true,
      desktopLocalMode: config.DESKTOP_LOCAL_MODE,
      systemReady: {
        databaseConnected: true,
        migrationsAppliedCount,
        latestMigrationVersion,
        storageWritable: storageHealth.writable,
        backupToolsAvailable: pgTools.pgDumpAvailable && pgTools.pgRestoreAvailable,
      },
      availableDisciplines,
    };
  });
}

/**
 * Atomically initializes the first laboratory, enables chosen scientific disciplines
 * and compatible domain modules, creates the initial platform_admin + lab_admin user,
 * and logs the administrator in.
 *
 * Permanently rejects with 409 SETUP_ALREADY_COMPLETED once any user exists in the database.
 */
export async function initializeInitialSetup(
  appPool: DbPool,
  config: AppConfig,
  rawInput: InitialSetupInput
): Promise<InitialSetupResult> {
  const normalizedCode = rawInput.labCode.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,32}$/.test(normalizedCode)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Laboratuvar kodu 2-32 karakter olmalı ve yalnızca büyük harf, rakam, tire (-) veya alt çizgi (_) içermelidir.'
    );
  }

  let validatedBootstrap;
  try {
    validatedBootstrap = validateBootstrapInput({
      email: rawInput.adminEmail,
      fullName: rawInput.adminFullName,
      password: rawInput.adminPassword,
      title: rawInput.adminTitle ?? 'Laboratuvar ve Platform Yöneticisi',
      labCode: normalizedCode,
      labName: rawInput.labName,
      labDepartment: rawInput.labDepartment,
    });
  } catch (err) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      err instanceof Error ? err.message : 'Geçersiz kurulum bilgisi.'
    );
  }

  const requestedDisciplines = Array.from(
    new Set(
      (rawInput.disciplineKeys && rawInput.disciplineKeys.length > 0
        ? rawInput.disciplineKeys
        : ['plant_biotech']
      )
        .map((k) => k.trim())
        .filter((k) => k.length > 0)
    )
  );

  const txResult = await withEphemeralMigratePool(
    config.DATABASE_MIGRATE_URL,
    async (migratePool) => {
      return withTransaction(migratePool, async (client) => {
        // Serialize concurrent setup attempts
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('agro_lims_initial_setup'))`);

        const migCheckRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM public.schema_migrations`
        );
        if ((migCheckRes.rows[0]?.cnt ?? 0) === 0) {
          throw new AppError(
            503,
            'MIGRATIONS_NOT_READY',
            'Veritabanı şema kurulumu henüz tamamlanmadı. Lütfen sistem hazırlığını bekleyin.'
          );
        }

        const countRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM public.users`
        );
        if ((countRes.rows[0]?.cnt ?? 0) > 0) {
          throw new AppError(
            409,
            'SETUP_ALREADY_COMPLETED',
            'İlk kurulum zaten tamamlanmış. Kurulum sihirbazı tekrar çalıştırılamaz.'
          );
        }

        // Validate all requested disciplines BEFORE inserting lab or user
        const validDiscRes = await client.query<{ discipline_key: string }>(
          `SELECT discipline_key
           FROM public.discipline_definitions
           WHERE is_active = true AND discipline_key = ANY($1::text[])`,
          [requestedDisciplines]
        );
        const validSet = new Set(validDiscRes.rows.map((r) => r.discipline_key));
        const unknownDisciplines = requestedDisciplines.filter((k) => !validSet.has(k));
        if (unknownDisciplines.length > 0) {
          throw new AppError(
            400,
            'INVALID_DISCIPLINE_KEY',
            `Geçersiz veya devre dışı bilimsel disiplin anahtarı: ${unknownDisciplines.join(', ')}`
          );
        }
        const validDisciplines = requestedDisciplines;

        const passwordHash = await hashPassword(validatedBootstrap.password);

        const labRes = await client.query<{
          id: string;
          code: string;
          name: string;
          department: string;
        }>(
          `INSERT INTO public.labs (code, name, department, description, is_active)
           VALUES ($1, $2, $3, $4, true)
           ON CONFLICT (code) DO UPDATE
             SET name = EXCLUDED.name,
                 department = EXCLUDED.department,
                 description = EXCLUDED.description,
                 is_active = true
           RETURNING id, code, name, department`,
          [
            normalizedCode,
            validatedBootstrap.labName!,
            validatedBootstrap.labDepartment ?? 'Araştırma ve Analiz Birimi',
            rawInput.labDescription?.trim() || null,
          ]
        );
        const lab = labRes.rows[0]!;

        const userRes = await client.query<{ id: string; email: string }>(
          `INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
           VALUES ($1, $2, $3, $4, true, true)
           RETURNING id, email`,
          [
            validatedBootstrap.email,
            validatedBootstrap.fullName,
            validatedBootstrap.title ?? 'Laboratuvar ve Platform Yöneticisi',
            passwordHash,
          ]
        );
        const userId = userRes.rows[0]!.id;

        await client.query(
          `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
           VALUES ($1, $2, 'lab_admin', true, true)
           ON CONFLICT (lab_id, user_id) DO UPDATE
             SET role = 'lab_admin',
                 is_primary = true,
                 is_active = true`,
          [lab.id, userId]
        );

        for (const discKey of validDisciplines) {
          await client.query(
            `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active, activated_by_user_id, activated_at)
             VALUES ($1, $2, true, $3, now())
             ON CONFLICT (lab_id, discipline_key) DO UPDATE
               SET is_active = true,
                   activated_by_user_id = $3,
                   activated_at = now(),
                   deactivated_at = null`,
            [lab.id, discKey, userId]
          );
        }

        // Enable compatible non-core modules transitively across required module dependencies
        // within this same setup transaction.
        let modulePass = 0;
        let newlyEnabled = 0;
        do {
          const modInsRes = await client.query(
            `INSERT INTO public.lab_enabled_modules (
               lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id, enabled_at
             )
             SELECT DISTINCT
               $1::uuid,
               md.module_key,
               'enabled',
               md.current_version,
               $2::uuid,
               now()
             FROM public.module_definitions md
             JOIN public.module_discipline_compatibility mdc
               ON mdc.module_key = md.module_key
             WHERE md.is_core = false
               AND md.lifecycle_status = 'active'
               AND mdc.discipline_key = ANY($3::text[])
               AND NOT EXISTS (
                 SELECT 1
                 FROM public.lab_enabled_modules lem_cur
                 WHERE lem_cur.lab_id = $1::uuid
                   AND lem_cur.module_key = md.module_key
                   AND lem_cur.lifecycle_status = 'enabled'
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM public.module_dependencies dep
                 WHERE dep.module_key = md.module_key
                   AND dep.is_required = true
                   AND NOT EXISTS (
                     SELECT 1
                     FROM public.lab_enabled_modules lem
                     WHERE lem.lab_id = $1::uuid
                       AND lem.module_key = dep.depends_on_module_key
                       AND lem.lifecycle_status = 'enabled'
                   )
               )
             ON CONFLICT (lab_id, module_key) DO UPDATE
               SET lifecycle_status = 'enabled',
                   installed_version = EXCLUDED.installed_version,
                   enabled_by_user_id = EXCLUDED.enabled_by_user_id,
                   enabled_at = now()`,
            [lab.id, userId, validDisciplines]
          );
          newlyEnabled = modInsRes.rowCount ?? 0;
          modulePass += 1;
        } while (newlyEnabled > 0 && modulePass < 5);

        const modRes = await client.query<{ module_key: string }>(
          `SELECT module_key
           FROM public.lab_enabled_modules
           WHERE lab_id = $1 AND lifecycle_status = 'enabled'
           ORDER BY module_key ASC`,
          [lab.id]
        );

        await recordAuditEvent(client, {
          labId: lab.id,
          actorUserId: userId,
          eventType: 'system.initial_setup_completed',
          entityType: 'lab',
          entityId: lab.id,
          ipAddress: rawInput.ipAddress,
          metadata: {
            labCode: lab.code,
            labName: lab.name,
            adminEmail: validatedBootstrap.email,
            enabledDisciplines: validDisciplines,
            enabledModules: modRes.rows.map((r) => r.module_key),
          },
        });

        return {
          lab,
          enabledDisciplines: validDisciplines,
          enabledModules: modRes.rows.map((r) => r.module_key),
        };
      });
    }
  );

  let loginResult: Awaited<ReturnType<typeof loginWithPassword>>;
  try {
    loginResult = await loginWithPassword(appPool, {
      email: validatedBootstrap.email,
      password: validatedBootstrap.password,
      requestedLabId: txResult.lab.id,
      ipAddress: rawInput.ipAddress,
      userAgent: rawInput.userAgent,
      sessionTtlHours: config.SESSION_TTL_HOURS,
    });
  } catch (err) {
    throw new AppError(
      500,
      'SETUP_COMPLETED_LOGIN_FAILED',
      'İlk kurulum veritabanında tamamlandı ancak otomatik oturum açılamadı. Lütfen oluşturduğunuz yönetici hesabı ile giriş yapın.'
    );
  }

  return {
    setupCompleted: true,
    lab: txResult.lab,
    enabledDisciplines: txResult.enabledDisciplines,
    enabledModules: txResult.enabledModules,
    loginResult,
  };
}
