import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { collectProvenanceContributions, type ModuleLifecycleStatus } from './discipline-integration.js';

export type ManagedModuleLifecycleStatus = Exclude<ModuleLifecycleStatus, 'uninitialized'>;

export interface LabDisciplineItem {
  disciplineKey: string;
  displayName: string;
  category: string;
  description: string;
  isSystem: boolean;
  isActiveInLab: boolean;
  activatedAt: string | null;
}

export interface LabModuleDependencyItem {
  dependsOnModuleKey: string;
  isRequired: boolean;
  isSatisfied: boolean;
}

export interface LabModuleCompatibleDisciplineItem {
  disciplineKey: string;
  displayName: string;
  isRecommended: boolean;
  isActiveInLab: boolean;
}

export interface LabModuleRegistryItem {
  moduleKey: string;
  displayName: string;
  description: string;
  currentVersion: string;
  minimumPlatformVersion: string;
  isCore: boolean;
  lifecycleStatus: ModuleLifecycleStatus;
  installedVersion: string | null;
  enabledAt: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  dependencies: LabModuleDependencyItem[];
  compatibleDisciplines: LabModuleCompatibleDisciplineItem[];
  activeDependents: string[];
  canEnable: boolean;
  canDisable: boolean;
  enableBlockers: string[];
  disableBlockers: string[];
}

export interface LabRegistryResponse {
  labId: string;
  canManageModules: boolean;
  disciplines: LabDisciplineItem[];
  modules: LabModuleRegistryItem[];
}

function mapRegistryPgError(err: unknown): never {
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: string }).message ?? '');
    if (msg.includes('FORBIDDEN_CROSS_LAB')) {
      throw new AppError(403, 'FORBIDDEN_CROSS_LAB', 'Başka laboratuvarın modül veya disiplin ayarları değiştirilemez.');
    }
    if (msg.includes('FORBIDDEN_LAB_ADMIN')) {
      throw new AppError(403, 'FORBIDDEN_LAB_ADMIN', 'Laboratuvar modül ve disiplin yönetimi için lab_admin yetkisi gereklidir.');
    }
    if (msg.includes('DISCIPLINE_NOT_FOUND')) {
      throw new AppError(404, 'DISCIPLINE_NOT_FOUND', 'Belirtilen bilimsel disiplin bulunamadı.');
    }
    if (msg.includes('MODULE_NOT_FOUND')) {
      throw new AppError(404, 'MODULE_NOT_FOUND', 'Belirtilen modül bulunamadı.');
    }
    if (msg.includes('MISSING_MODULE_DEPENDENCY')) {
      throw new AppError(
        409,
        'MISSING_MODULE_DEPENDENCY',
        'Bu modülün zorunlu bağımlı olduğu modüller etkinleştirilmeden modül etkinleştirilemez.'
      );
    }
    if (msg.includes('MODULE_DISCIPLINE_INCOMPATIBLE')) {
      throw new AppError(
        409,
        'MODULE_DISCIPLINE_INCOMPATIBLE',
        'Bu modülü etkinleştirmek için laboratuvarda uyumlu en az bir bilimsel disiplin etkin olmalıdır.'
      );
    }
    if (msg.includes('MODULE_HAS_ACTIVE_DEPENDENTS')) {
      throw new AppError(
        409,
        'MODULE_HAS_ACTIVE_DEPENDENTS',
        'Bu modüle bağımlı etkin modüller bulunduğu için devre dışı bırakılamaz.'
      );
    }
    if (msg.includes('CORE_MODULE_CANNOT_BE_DISABLED')) {
      throw new AppError(
        409,
        'CORE_MODULE_CANNOT_BE_DISABLED',
        'Çekirdek (core) platform modülleri devre dışı bırakılamaz.'
      );
    }
    if (msg.includes('FORBIDDEN_PROJECT_DISCIPLINE_MANAGE')) {
      throw new AppError(403, 'FORBIDDEN_PROJECT_DISCIPLINE_MANAGE', 'Proje disiplinlerini yönetme yetkiniz yok.');
    }
    if (msg.includes('FORBIDDEN_ACTIVITY_DISCIPLINE_MANAGE')) {
      throw new AppError(403, 'FORBIDDEN_ACTIVITY_DISCIPLINE_MANAGE', 'Aktivite disiplinlerini yönetme yetkiniz yok.');
    }
    if (msg.includes('PROJECT_NOT_FOUND')) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proje bu laboratuvarda bulunamadı.');
    }
    if (msg.includes('ACTIVITY_NOT_FOUND')) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Laboratuvar aktivitesi bu laboratuvarda bulunamadı.');
    }
    if (msg.includes('DISCIPLINE_NOT_ACTIVE_IN_LAB')) {
      throw new AppError(409, 'DISCIPLINE_NOT_ACTIVE_IN_LAB', 'Seçilen disiplin bu laboratuvarda etkin değil.');
    }
    if (msg.includes('PROJECT_DISCIPLINE_NOT_FOUND')) {
      throw new AppError(404, 'PROJECT_DISCIPLINE_NOT_FOUND', 'Proje disiplini bulunamadı.');
    }
    if (msg.includes('ACTIVITY_DISCIPLINE_NOT_FOUND')) {
      throw new AppError(404, 'ACTIVITY_DISCIPLINE_NOT_FOUND', 'Aktivite disiplini bulunamadı.');
    }
    if (msg.includes('PRIMARY_DISCIPLINE_CANNOT_BE_DELETED_WHILE_OTHERS_EXIST')) {
      throw new AppError(
        409,
        'PRIMARY_DISCIPLINE_CANNOT_BE_DELETED_WHILE_OTHERS_EXIST',
        'Diğer disiplinler varken ana disiplin silinemez.'
      );
    }
  }
  throw err;
}

async function getLabRegistryInTx(
  client: PoolClient,
  actor: AdminActor
): Promise<LabRegistryResponse> {
  const manageRes = await client.query<{ can_manage: boolean }>(
    `SELECT (public.app_is_platform_admin() OR $1::text = 'lab_admin') AS can_manage`,
    [actor.role]
  );
  const canManageModules = manageRes.rows[0]?.can_manage === true;

  const discRes = await client.query<{
    disciplineKey: string;
    displayName: string;
    category: string;
    description: string;
    isSystem: boolean;
    isActiveInLab: boolean;
    activatedAt: string | null;
  }>(
    `SELECT dd.discipline_key AS "disciplineKey",
            dd.display_name AS "displayName",
            dd.category,
            dd.description,
            dd.is_system AS "isSystem",
            COALESCE(ld.is_active, false) AS "isActiveInLab",
            ld.activated_at::text AS "activatedAt"
     FROM public.discipline_definitions dd
     LEFT JOIN public.lab_disciplines ld
       ON ld.discipline_key = dd.discipline_key
      AND ld.lab_id = $1
     WHERE dd.is_active = true
     ORDER BY dd.is_system DESC, dd.display_name ASC`,
    [actor.labId]
  );

  const activeDisciplineSet = new Set(
    discRes.rows.filter((d) => d.isActiveInLab).map((d) => d.disciplineKey)
  );

  const modRes = await client.query<{
    moduleKey: string;
    displayName: string;
    description: string;
    currentVersion: string;
    minimumPlatformVersion: string;
    isCore: boolean;
    lifecycleStatus: ModuleLifecycleStatus;
    installedVersion: string | null;
    enabledAt: string | null;
    disabledAt: string | null;
    disabledReason: string | null;
  }>(
    `SELECT md.module_key AS "moduleKey",
            md.display_name AS "displayName",
            md.description,
            md.current_version AS "currentVersion",
            md.minimum_platform_version AS "minimumPlatformVersion",
            md.is_core AS "isCore",
            COALESCE(lem.lifecycle_status, 'uninitialized') AS "lifecycleStatus",
            lem.installed_version AS "installedVersion",
            lem.enabled_at::text AS "enabledAt",
            lem.disabled_at::text AS "disabledAt",
            lem.disabled_reason AS "disabledReason"
     FROM public.module_definitions md
     LEFT JOIN public.lab_enabled_modules lem
       ON lem.module_key = md.module_key
      AND lem.lab_id = $1
     WHERE md.lifecycle_status <> 'retired'
     ORDER BY md.is_core DESC, md.display_name ASC`,
    [actor.labId]
  );

  const depRes = await client.query<{
    moduleKey: string;
    dependsOnModuleKey: string;
    isRequired: boolean;
  }>(
    `SELECT module_key AS "moduleKey",
            depends_on_module_key AS "dependsOnModuleKey",
            is_required AS "isRequired"
     FROM public.module_dependencies`
  );

  const compatRes = await client.query<{
    moduleKey: string;
    disciplineKey: string;
    displayName: string;
    isRecommended: boolean;
  }>(
    `SELECT mdc.module_key AS "moduleKey",
            mdc.discipline_key AS "disciplineKey",
            dd.display_name AS "displayName",
            mdc.is_recommended AS "isRecommended"
     FROM public.module_discipline_compatibility mdc
     JOIN public.discipline_definitions dd ON dd.discipline_key = mdc.discipline_key
     WHERE dd.is_active = true
     ORDER BY mdc.is_recommended DESC, dd.display_name ASC`
  );

  const statusByModule = new Map(modRes.rows.map((m) => [m.moduleKey, m.lifecycleStatus]));

  const modules: LabModuleRegistryItem[] = modRes.rows.map((m) => {
    const deps: LabModuleDependencyItem[] = depRes.rows
      .filter((d) => d.moduleKey === m.moduleKey)
      .map((d) => ({
        dependsOnModuleKey: d.dependsOnModuleKey,
        isRequired: d.isRequired,
        isSatisfied: statusByModule.get(d.dependsOnModuleKey) === 'enabled',
      }));

    const compatibleDisciplines: LabModuleCompatibleDisciplineItem[] = compatRes.rows
      .filter((c) => c.moduleKey === m.moduleKey)
      .map((c) => ({
        disciplineKey: c.disciplineKey,
        displayName: c.displayName,
        isRecommended: c.isRecommended,
        isActiveInLab: activeDisciplineSet.has(c.disciplineKey),
      }));

    const activeDependents = depRes.rows
      .filter(
        (d) =>
          d.dependsOnModuleKey === m.moduleKey &&
          d.isRequired &&
          statusByModule.get(d.moduleKey) === 'enabled'
      )
      .map((d) => d.moduleKey);

    const enableBlockers: string[] = [];
    const unsatisfiedDeps = deps.filter((d) => d.isRequired && !d.isSatisfied);
    if (unsatisfiedDeps.length > 0) {
      enableBlockers.push(
        `Zorunlu bağımlılıklar eksik: ${unsatisfiedDeps.map((d) => d.dependsOnModuleKey).join(', ')}`
      );
    }
    if (
      !m.isCore &&
      compatibleDisciplines.length > 0 &&
      !compatibleDisciplines.some((c) => c.isActiveInLab)
    ) {
      enableBlockers.push(
        `Uyumlu en az bir disiplin etkin olmalı: ${compatibleDisciplines.map((c) => c.displayName).join(', ')}`
      );
    }

    const disableBlockers: string[] = [];
    if (m.isCore) {
      disableBlockers.push('Çekirdek (core) platform modülleri devre dışı bırakılamaz.');
    }
    if (activeDependents.length > 0) {
      disableBlockers.push(`Bağımlı etkin modüller mevcut: ${activeDependents.join(', ')}`);
    }

    return {
      ...m,
      dependencies: deps,
      compatibleDisciplines,
      activeDependents,
      canEnable: enableBlockers.length === 0,
      canDisable: disableBlockers.length === 0,
      enableBlockers,
      disableBlockers,
    };
  });

  return {
    labId: actor.labId,
    canManageModules,
    disciplines: discRes.rows,
    modules,
  };
}

async function assertCanManageLabRegistry(client: PoolClient, actor: AdminActor): Promise<void> {
  const manageRes = await client.query<{ can_manage: boolean }>(
    `SELECT (public.app_is_platform_admin() OR $1::text = 'lab_admin') AS can_manage`,
    [actor.role]
  );
  if (manageRes.rows[0]?.can_manage !== true) {
    throw new AppError(
      403,
      'FORBIDDEN_LAB_ADMIN',
      'Laboratuvar modül ve disiplin yönetimi için lab_admin yetkisi gereklidir.'
    );
  }
}

export async function getAuthorizedLabRegistry(
  pool: DbPool,
  actor: AdminActor
): Promise<LabRegistryResponse> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => getLabRegistryInTx(client, actor)
  );
}

export async function setAuthorizedLabDiscipline(
  pool: DbPool,
  actor: AdminActor,
  disciplineKey: string,
  isActive: boolean
): Promise<LabRegistryResponse> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertCanManageLabRegistry(client, actor);
      try {
        await client.query(
          `SELECT public.admin_set_lab_discipline($1::uuid, $2::text, $3::boolean)`,
          [actor.labId, disciplineKey, isActive]
        );
      } catch (err) {
        mapRegistryPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'lab_discipline',
        entityId: actor.labId,
        eventType: 'lab_discipline.updated',
        metadata: { disciplineKey, isActive },
      });

      return getLabRegistryInTx(client, actor);
    }
  );
}

export async function setAuthorizedLabModuleLifecycle(
  pool: DbPool,
  actor: AdminActor,
  moduleKey: string,
  lifecycleStatus: ManagedModuleLifecycleStatus,
  reason?: string | null
): Promise<LabRegistryResponse> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertCanManageLabRegistry(client, actor);
      try {
        await client.query(
          `SELECT public.admin_set_lab_module_lifecycle($1::uuid, $2::text, $3::text, $4::text)`,
          [actor.labId, moduleKey, lifecycleStatus, reason ?? null]
        );
      } catch (err) {
        mapRegistryPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'lab_enabled_module',
        entityId: actor.labId,
        eventType: 'lab_module.lifecycle_updated',
        metadata: { moduleKey, lifecycleStatus, reason: reason ?? null },
      });

      return getLabRegistryInTx(client, actor);
    }
  );
}

export type DisciplineManageAction = 'add' | 'remove' | 'set_primary';

export async function listAuthorizedProjectDisciplines(
  pool: DbPool,
  actor: AdminActor,
  projectId: string
): Promise<{
  projectId: string;
  disciplines: Array<{
    disciplineKey: string;
    displayName: string;
    isPrimary: boolean;
    assignedAt: string;
  }>;
}> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const projCheck = await client.query(
        `SELECT id FROM public.projects WHERE id = $1 AND lab_id = $2`,
        [projectId, actor.labId]
      );
      if (projCheck.rows.length === 0) {
        throw new AppError(404, 'PROJECT_NOT_FOUND', 'Proje bu laboratuvarda bulunamadı.');
      }
      const res = await client.query<{
        disciplineKey: string;
        displayName: string;
        isPrimary: boolean;
        assignedAt: string;
      }>(
        `SELECT pd.discipline_key AS "disciplineKey",
                dd.display_name AS "displayName",
                pd.is_primary AS "isPrimary",
                pd.created_at::text AS "assignedAt"
         FROM public.project_disciplines pd
         JOIN public.discipline_definitions dd ON dd.discipline_key = pd.discipline_key
         WHERE pd.project_id = $1 AND pd.lab_id = $2
         ORDER BY pd.is_primary DESC, dd.display_name ASC`,
        [projectId, actor.labId]
      );
      return { projectId, disciplines: res.rows };
    }
  );
}

export async function manageAuthorizedProjectDiscipline(
  pool: DbPool,
  actor: AdminActor,
  projectId: string,
  input: { action: DisciplineManageAction; disciplineKey: string; isPrimary?: boolean | undefined }
) {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(
          `SELECT public.manage_project_disciplines($1::uuid, $2::uuid, $3::text, $4::text, $5::boolean)`,
          [actor.labId, projectId, input.action, input.disciplineKey, input.isPrimary ?? false]
        );
      } catch (err) {
        mapRegistryPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'project_discipline',
        entityId: projectId,
        eventType: `project_discipline.${input.action}`,
        metadata: { disciplineKey: input.disciplineKey, isPrimary: input.isPrimary ?? false },
      });

      const res = await client.query<{
        disciplineKey: string;
        displayName: string;
        isPrimary: boolean;
        assignedAt: string;
      }>(
        `SELECT pd.discipline_key AS "disciplineKey",
                dd.display_name AS "displayName",
                pd.is_primary AS "isPrimary",
                pd.created_at::text AS "assignedAt"
         FROM public.project_disciplines pd
         JOIN public.discipline_definitions dd ON dd.discipline_key = pd.discipline_key
         WHERE pd.project_id = $1 AND pd.lab_id = $2
         ORDER BY pd.is_primary DESC, dd.display_name ASC`,
        [projectId, actor.labId]
      );
      return { projectId, disciplines: res.rows };
    }
  );
}

export async function listAuthorizedActivityDisciplines(
  pool: DbPool,
  actor: AdminActor,
  activityId: string
): Promise<{
  activityId: string;
  primaryDisciplineKey: string | null;
  disciplines: Array<{
    disciplineKey: string;
    displayName: string;
    isPrimary: boolean;
    assignedAt: string;
  }>;
}> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const actCheck = await client.query<{ id: string; discipline_key: string | null }>(
        `SELECT id, discipline_key FROM public.laboratory_activities WHERE id = $1 AND lab_id = $2`,
        [activityId, actor.labId]
      );
      if (actCheck.rows.length === 0) {
        throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Laboratuvar aktivitesi bu laboratuvarda bulunamadı.');
      }
      const res = await client.query<{
        disciplineKey: string;
        displayName: string;
        isPrimary: boolean;
        assignedAt: string;
      }>(
        `SELECT ad.discipline_key AS "disciplineKey",
                dd.display_name AS "displayName",
                ad.is_primary AS "isPrimary",
                ad.created_at::text AS "assignedAt"
         FROM public.activity_disciplines ad
         JOIN public.discipline_definitions dd ON dd.discipline_key = ad.discipline_key
         WHERE ad.activity_id = $1 AND ad.lab_id = $2
         ORDER BY ad.is_primary DESC, dd.display_name ASC`,
        [activityId, actor.labId]
      );
      return {
        activityId,
        primaryDisciplineKey: actCheck.rows[0]!.discipline_key,
        disciplines: res.rows,
      };
    }
  );
}

export async function manageAuthorizedActivityDiscipline(
  pool: DbPool,
  actor: AdminActor,
  activityId: string,
  input: { action: DisciplineManageAction; disciplineKey: string; isPrimary?: boolean | undefined }
) {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await client.query(
          `SELECT public.manage_activity_disciplines($1::uuid, $2::uuid, $3::text, $4::text, $5::boolean)`,
          [actor.labId, activityId, input.action, input.disciplineKey, input.isPrimary ?? false]
        );
      } catch (err) {
        mapRegistryPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'activity_discipline',
        entityId: activityId,
        eventType: `activity_discipline.${input.action}`,
        metadata: { disciplineKey: input.disciplineKey, isPrimary: input.isPrimary ?? false },
      });

      const actRes = await client.query<{ discipline_key: string | null }>(
        `SELECT discipline_key FROM public.laboratory_activities WHERE id = $1 AND lab_id = $2`,
        [activityId, actor.labId]
      );
      const res = await client.query<{
        disciplineKey: string;
        displayName: string;
        isPrimary: boolean;
        assignedAt: string;
      }>(
        `SELECT ad.discipline_key AS "disciplineKey",
                dd.display_name AS "displayName",
                ad.is_primary AS "isPrimary",
                ad.created_at::text AS "assignedAt"
         FROM public.activity_disciplines ad
         JOIN public.discipline_definitions dd ON dd.discipline_key = ad.discipline_key
         WHERE ad.activity_id = $1 AND ad.lab_id = $2
         ORDER BY ad.is_primary DESC, dd.display_name ASC`,
        [activityId, actor.labId]
      );
      return {
        activityId,
        primaryDisciplineKey: actRes.rows[0]?.discipline_key ?? null,
        disciplines: res.rows,
      };
    }
  );
}

export async function getAuthorizedSampleCrossModuleProvenance(
  pool: DbPool,
  actor: AdminActor,
  sampleId: string
) {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const sampleRes = await client.query<{
        id: string;
        sampleCode: string;
        name: string;
        projectId: string | null;
        scopeType: string;
      }>(
        `SELECT id, sample_code AS "sampleCode", name, project_id AS "projectId", scope_type AS "scopeType"
         FROM public.samples
         WHERE id = $1 AND lab_id = $2`,
        [sampleId, actor.labId]
      );
      const sample = sampleRes.rows[0];
      if (!sample) {
        throw new AppError(404, 'SAMPLE_NOT_FOUND', 'Numune bu laboratuvarda bulunamadı.');
      }
      const prov = await collectProvenanceContributions({
        client,
        labId: actor.labId,
        analysisId: '',
        sampleIds: [sampleId],
        experimentIds: [],
      });
      return {
        sample,
        moduleProvenance: prov.moduleContributions,
      };
    }
  );
}
