import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { assertEffectivePermission } from '../auth/permissions.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { AdminActor } from '../admin/admin.types.js';
import { assertNotInRestoreRecoveryMode } from './backup.service.js';
import type {
  RetentionPolicy,
  StoredFileEntityType,
  StoredFileItem,
  StoredFileStatus,
  StoredFileVersionItem,
} from './ops.types.js';
import {
  acquireCrossProcessStorageMutationSharedLock,
  getStorageAdapter,
  validateFileContentAndMime,
} from './storage.adapter.js';

export async function listAuthorizedFiles(
  pool: DbPool,
  actor: AdminActor,
  filters?: { entityType?: StoredFileEntityType; entityId?: string; status?: StoredFileStatus }
): Promise<StoredFileItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conditions: string[] = [];
      const values: unknown[] = [];

      if (filters?.entityType) {
        values.push(filters.entityType);
        conditions.push(`sf.entity_type = $${values.length}`);
      }
      if (filters?.entityId) {
        values.push(filters.entityId);
        conditions.push(`sf.entity_id = $${values.length}`);
      }
      if (filters?.status) {
        values.push(filters.status);
        conditions.push(`sf.status = $${values.length}`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await client.query<StoredFileItem>(
        `SELECT sf.id, sf.lab_id AS "labId", sf.owner_user_id AS "ownerUserId",
                ou.full_name AS "ownerName", sf.uploaded_by_user_id AS "uploadedByUserId",
                uu.full_name AS "uploadedByName", sf.entity_type AS "entityType",
                sf.entity_id AS "entityId", sf.original_filename AS "originalFilename",
                sf.mime_type AS "mimeType", sf.detected_mime_type AS "detectedMimeType",
                sf.size_bytes::int AS "sizeBytes", sf.sha256_checksum AS "sha256Checksum",
                sf.storage_provider AS "storageProvider", sf.current_version AS "currentVersion",
                sf.retention_policy AS "retentionPolicy", sf.retention_until::text AS "retentionUntil",
                sf.status, sf.archived_at::text AS "archivedAt",
                sf.created_at::text AS "createdAt", sf.updated_at::text AS "updatedAt"
         FROM public.stored_files sf
         JOIN public.users ou ON ou.id = sf.owner_user_id
         JOIN public.users uu ON uu.id = sf.uploaded_by_user_id
         ${whereClause}
         ORDER BY sf.created_at DESC
         LIMIT 200`,
        values
      );
      return res.rows;
    }
  );
}

export async function uploadAuthorizedFile(
  pool: DbPool,
  actor: AdminActor,
  input: {
    filename: string;
    mimeType: string;
    bytes: Buffer;
    entityType: StoredFileEntityType;
    entityId?: string | null;
    retentionPolicy?: RetentionPolicy;
    retentionUntil?: string | null;
    notes?: string | null;
  }
): Promise<StoredFileItem> {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_FILE_UPLOAD', 'İzleyici rolü dosya yükleyemez.');
  }
  assertNotInRestoreRecoveryMode();

  const validated = validateFileContentAndMime({
    filename: input.filename,
    declaredMimeType: input.mimeType,
    bytes: input.bytes,
  });

  const adapter = getStorageAdapter();

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await acquireCrossProcessStorageMutationSharedLock(client);
      let resolvedProjectId: string | null = null;
      let resolvedActivityId: string | null = null;
      let resolvedScopeType: 'project' | 'activity' | 'lab_unassigned' = 'lab_unassigned';

      if (input.entityId) {
        if (input.entityType === 'project') {
          resolvedProjectId = input.entityId;
          resolvedScopeType = 'project';
        } else if (input.entityType === 'laboratory_activity') {
          const actRes = await client.query<{ project_id: string | null }>(
            `SELECT project_id FROM public.laboratory_activities WHERE id = $1 AND lab_id = $2`,
            [input.entityId, actor.labId]
          );
          if (actRes.rowCount === 0) {
            throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Hedef laboratuvar faaliyeti bulunamadı.');
          }
          resolvedProjectId = actRes.rows[0]!.project_id;
          resolvedActivityId = input.entityId;
          resolvedScopeType = 'activity';
        } else if (
          input.entityType === 'experiment' ||
          input.entityType === 'sample' ||
          input.entityType === 'plant_material' ||
          input.entityType === 'analysis'
        ) {
          const tableMap: Record<string, string> = {
            experiment: 'experiments',
            sample: 'samples',
            plant_material: 'plant_materials',
            analysis: 'statistical_analyses',
          };
          const tbl = tableMap[input.entityType]!;
          const ctxRes = await client.query<{
            project_id: string | null;
            activity_id: string | null;
            scope_type: string;
          }>(`SELECT project_id, activity_id, scope_type FROM public.${tbl} WHERE id = $1 AND lab_id = $2`, [
            input.entityId,
            actor.labId,
          ]);
          if (ctxRes.rowCount === 0) {
            throw new AppError(404, 'TARGET_ENTITY_NOT_FOUND', 'Hedef kayıt bulunamadı veya erişim yetkiniz yok.');
          }
          const ctx = ctxRes.rows[0]!;
          resolvedProjectId = ctx.project_id;
          resolvedActivityId = ctx.activity_id;
          resolvedScopeType =
            ctx.scope_type === 'legacy_unassigned'
              ? 'lab_unassigned'
              : (ctx.scope_type as 'project' | 'activity' | 'lab_unassigned');
        } else if (input.entityType === 'eln_entry') {
          const elnRes = await client.query<{
            project_id: string | null;
            activity_id: string | null;
            scope_type: string;
          }>(
            `SELECT e.project_id, e.activity_id, e.scope_type
             FROM public.eln_entries en
             JOIN public.experiments e ON e.id = en.experiment_id AND e.lab_id = en.lab_id
             WHERE en.id = $1 AND en.lab_id = $2`,
            [input.entityId, actor.labId]
          );
          if (elnRes.rowCount === 0) {
            throw new AppError(404, 'TARGET_ENTITY_NOT_FOUND', 'Hedef ELN kaydı bulunamadı veya erişim yetkiniz yok.');
          }
          const ctx = elnRes.rows[0]!;
          resolvedProjectId = ctx.project_id;
          resolvedActivityId = ctx.activity_id;
          resolvedScopeType =
            ctx.scope_type === 'legacy_unassigned'
              ? 'lab_unassigned'
              : (ctx.scope_type as 'project' | 'activity' | 'lab_unassigned');
        }
      }

      await assertEffectivePermission(client, {
        labId: actor.labId,
        permissionKey: 'file.upload',
        projectId: resolvedProjectId,
        activityId: resolvedActivityId,
      });

      const putRes = await adapter.putObject({ labId: actor.labId, bytes: input.bytes });
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO public.stored_files (
             lab_id, owner_user_id, uploaded_by_user_id, entity_type, entity_id,
             project_id, activity_id, scope_type,
             original_filename, mime_type, detected_mime_type, size_bytes, sha256_checksum,
             storage_provider, storage_key, current_version, retention_policy, retention_until
           ) VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 1, $15, $16)
           RETURNING id`,
          [
            actor.labId,
            actor.userId,
            input.entityType,
            input.entityId ?? null,
            resolvedProjectId,
            resolvedActivityId,
            resolvedScopeType,
            validated.safeFilename,
            input.mimeType.split(';')[0]?.trim().toLowerCase() ?? validated.detectedMimeType,
            validated.detectedMimeType,
            putRes.sizeBytes,
            putRes.sha256Checksum,
            putRes.provider,
            putRes.storageKey,
            input.retentionPolicy ?? 'standard',
            input.retentionUntil ?? null,
          ]
        );
        const fileId = insertRes.rows[0]!.id;

        await client.query(
          `INSERT INTO public.stored_file_versions (
             file_id, lab_id, version_number, original_filename, mime_type, detected_mime_type,
             size_bytes, sha256_checksum, storage_provider, storage_key, uploaded_by_user_id, notes
           ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            fileId,
            actor.labId,
            validated.safeFilename,
            input.mimeType.split(';')[0]?.trim().toLowerCase() ?? validated.detectedMimeType,
            validated.detectedMimeType,
            putRes.sizeBytes,
            putRes.sha256Checksum,
            putRes.provider,
            putRes.storageKey,
            actor.userId,
            input.notes?.trim() || 'İlk sürüm yüklendi',
          ]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'ops.file_uploaded',
          entityType: 'stored_file',
          entityId: fileId,
          ipAddress: actor.ipAddress,
          metadata: {
            filename: validated.safeFilename,
            sizeBytes: putRes.sizeBytes,
            sha256Checksum: putRes.sha256Checksum,
            linkedEntityType: input.entityType,
            linkedEntityId: input.entityId ?? null,
          },
        });

        const list = await client.query<StoredFileItem>(
          `SELECT sf.id, sf.lab_id AS "labId", sf.owner_user_id AS "ownerUserId",
                  ou.full_name AS "ownerName", sf.uploaded_by_user_id AS "uploadedByUserId",
                  uu.full_name AS "uploadedByName", sf.entity_type AS "entityType",
                  sf.entity_id AS "entityId", sf.original_filename AS "originalFilename",
                  sf.mime_type AS "mimeType", sf.detected_mime_type AS "detectedMimeType",
                  sf.size_bytes::int AS "sizeBytes", sf.sha256_checksum AS "sha256Checksum",
                  sf.storage_provider AS "storageProvider", sf.current_version AS "currentVersion",
                  sf.retention_policy AS "retentionPolicy", sf.retention_until::text AS "retentionUntil",
                  sf.status, sf.archived_at::text AS "archivedAt",
                  sf.created_at::text AS "createdAt", sf.updated_at::text AS "updatedAt"
           FROM public.stored_files sf
           JOIN public.users ou ON ou.id = sf.owner_user_id
           JOIN public.users uu ON uu.id = sf.uploaded_by_user_id
           WHERE sf.id = $1`,
          [fileId]
        );
        return list.rows[0]!;
      } catch (err) {
        await adapter.deleteObject?.(putRes.storageKey).catch(() => undefined);
        throw err;
      }
    }
  );
}

export async function uploadNewFileVersion(
  pool: DbPool,
  actor: AdminActor,
  fileId: string,
  input: { filename: string; mimeType: string; bytes: Buffer; notes?: string | null }
): Promise<StoredFileItem> {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_FILE_UPLOAD', 'İzleyici rolü dosya sürümü yükleyemez.');
  }
  assertNotInRestoreRecoveryMode();

  const validated = validateFileContentAndMime({
    filename: input.filename,
    declaredMimeType: input.mimeType,
    bytes: input.bytes,
  });

  const adapter = getStorageAdapter();

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await acquireCrossProcessStorageMutationSharedLock(client);
      const curRes = await client.query<{
        id: string;
        lab_id: string;
        project_id: string | null;
        activity_id: string | null;
        current_version: number;
        status: string;
      }>(
        `SELECT id, lab_id, project_id, activity_id, current_version, status
         FROM public.stored_files WHERE id = $1 FOR UPDATE`,
        [fileId]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new AppError(404, 'FILE_NOT_FOUND', 'Dosya bulunamadı.');
      if (cur.status === 'archived') {
        throw new AppError(409, 'FILE_ARCHIVED', 'Arşivlenmiş dosyaya yeni sürüm yüklenemez.');
      }

      await assertEffectivePermission(client, {
        labId: actor.labId,
        permissionKey: 'file.upload',
        projectId: cur.project_id,
        activityId: cur.activity_id,
        recordStatus: cur.status,
      });

      const putRes = await adapter.putObject({ labId: actor.labId, bytes: input.bytes });
      const nextVer = cur.current_version + 1;
      try {
        await client.query(
          `UPDATE public.stored_files
           SET original_filename = $2,
               mime_type = $3,
               detected_mime_type = $4,
               size_bytes = $5,
               sha256_checksum = $6,
               storage_provider = $7,
               storage_key = $8,
               current_version = $9,
               uploaded_by_user_id = $10,
               updated_at = now()
           WHERE id = $1`,
          [
            fileId,
            validated.safeFilename,
            input.mimeType.split(';')[0]?.trim().toLowerCase() ?? validated.detectedMimeType,
            validated.detectedMimeType,
            putRes.sizeBytes,
            putRes.sha256Checksum,
            putRes.provider,
            putRes.storageKey,
            nextVer,
            actor.userId,
          ]
        );

        await client.query(
          `INSERT INTO public.stored_file_versions (
             file_id, lab_id, version_number, original_filename, mime_type, detected_mime_type,
             size_bytes, sha256_checksum, storage_provider, storage_key, uploaded_by_user_id, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            fileId,
            cur.lab_id,
            nextVer,
            validated.safeFilename,
            input.mimeType.split(';')[0]?.trim().toLowerCase() ?? validated.detectedMimeType,
            validated.detectedMimeType,
            putRes.sizeBytes,
            putRes.sha256Checksum,
            putRes.provider,
            putRes.storageKey,
            actor.userId,
            input.notes?.trim() || `Sürüm ${nextVer} yüklendi`,
          ]
        );

        await recordAuditEvent(client, {
          labId: cur.lab_id,
          actorUserId: actor.userId,
          eventType: 'ops.file_version_uploaded',
          entityType: 'stored_file',
          entityId: fileId,
          ipAddress: actor.ipAddress,
          metadata: { versionNumber: nextVer, sha256Checksum: putRes.sha256Checksum },
        });

        const updated = await client.query<StoredFileItem>(
          `SELECT sf.id, sf.lab_id AS "labId", sf.owner_user_id AS "ownerUserId",
                  ou.full_name AS "ownerName", sf.uploaded_by_user_id AS "uploadedByUserId",
                  uu.full_name AS "uploadedByName", sf.entity_type AS "entityType",
                  sf.entity_id AS "entityId", sf.original_filename AS "originalFilename",
                  sf.mime_type AS "mimeType", sf.detected_mime_type AS "detectedMimeType",
                  sf.size_bytes::int AS "sizeBytes", sf.sha256_checksum AS "sha256Checksum",
                  sf.storage_provider AS "storageProvider", sf.current_version AS "currentVersion",
                  sf.retention_policy AS "retentionPolicy", sf.retention_until::text AS "retentionUntil",
                  sf.status, sf.archived_at::text AS "archivedAt",
                  sf.created_at::text AS "createdAt", sf.updated_at::text AS "updatedAt"
           FROM public.stored_files sf
           JOIN public.users ou ON ou.id = sf.owner_user_id
           JOIN public.users uu ON uu.id = sf.uploaded_by_user_id
           WHERE sf.id = $1`,
          [fileId]
        );
        return updated.rows[0]!;
      } catch (err) {
        await adapter.deleteObject?.(putRes.storageKey).catch(() => undefined);
        throw err;
      }
    }
  );
}

export async function getAuthorizedFileVersions(
  pool: DbPool,
  actor: AdminActor,
  fileId: string
): Promise<StoredFileVersionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<StoredFileVersionItem>(
        `SELECT v.id, v.file_id AS "fileId", v.version_number AS "versionNumber",
                v.original_filename AS "originalFilename", v.mime_type AS "mimeType",
                v.detected_mime_type AS "detectedMimeType", v.size_bytes::int AS "sizeBytes",
                v.sha256_checksum AS "sha256Checksum", v.uploaded_by_user_id AS "uploadedByUserId",
                u.full_name AS "uploadedByName", v.notes, v.created_at::text AS "createdAt"
         FROM public.stored_file_versions v
         JOIN public.users u ON u.id = v.uploaded_by_user_id
         WHERE v.file_id = $1
         ORDER BY v.version_number DESC`,
        [fileId]
      );
      return res.rows;
    }
  );
}

export async function downloadAuthorizedFile(
  pool: DbPool,
  actor: AdminActor,
  fileId: string
): Promise<{ filename: string; mimeType: string; sha256Checksum: string; bytes: Buffer }> {
  const meta = await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<{
        id: string;
        lab_id: string;
        project_id: string | null;
        activity_id: string | null;
        status: string;
        original_filename: string;
        detected_mime_type: string;
        sha256_checksum: string;
        storage_key: string;
      }>(
        `SELECT id, lab_id, project_id, activity_id, status, original_filename, detected_mime_type, sha256_checksum, storage_key
         FROM public.stored_files WHERE id = $1`,
        [fileId]
      );
      const row = res.rows[0];
      if (!row) throw new AppError(404, 'FILE_NOT_FOUND', 'Dosya bulunamadı veya erişim yetkiniz yok.');
      await assertEffectivePermission(client, {
        labId: actor.labId,
        permissionKey: 'file.download',
        projectId: row.project_id,
        activityId: row.activity_id,
        recordStatus: row.status,
      });
      return row;
    }
  );

  const adapter = getStorageAdapter();
  const check = await adapter.verifyChecksum(meta.storage_key, meta.sha256_checksum);
  if (!check.ok) {
    throw new AppError(500, 'FILE_INTEGRITY_FAILED', 'Dosya bütünlük doğrulaması (SHA-256) başarısız oldu.');
  }
  const bytes = await adapter.getObject(meta.storage_key);
  return {
    filename: meta.original_filename,
    mimeType: meta.detected_mime_type,
    sha256Checksum: meta.sha256_checksum,
    bytes,
  };
}

export async function archiveAuthorizedFile(
  pool: DbPool,
  actor: AdminActor,
  fileId: string
): Promise<void> {
  assertNotInRestoreRecoveryMode();
  await withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await acquireCrossProcessStorageMutationSharedLock(client);
      const existingRes = await client.query<{
        id: string;
        lab_id: string;
        project_id: string | null;
        activity_id: string | null;
        status: string;
      }>(
        `SELECT id, lab_id, project_id, activity_id, status
         FROM public.stored_files
         WHERE id = $1 FOR UPDATE`,
        [fileId]
      );
      const existing = existingRes.rows[0];
      if (!existing || existing.status === 'archived') {
        throw new AppError(404, 'FILE_NOT_FOUND_OR_ARCHIVED', 'Dosya bulunamadı veya zaten arşivlenmiş.');
      }

      await assertEffectivePermission(client, {
        labId: actor.labId,
        permissionKey: 'file.archive',
        projectId: existing.project_id,
        activityId: existing.activity_id,
        recordStatus: existing.status,
      });

      await client.query(
        `UPDATE public.stored_files
         SET status = 'archived', archived_at = now(), archived_by_user_id = $2, updated_at = now()
         WHERE id = $1`,
        [fileId, actor.userId]
      );

      await recordAuditEvent(client, {
        labId: existing.lab_id,
        actorUserId: actor.userId,
        eventType: 'ops.file_archived',
        entityType: 'stored_file',
        entityId: fileId,
        ipAddress: actor.ipAddress,
        metadata: {},
      });
    }
  );
}
