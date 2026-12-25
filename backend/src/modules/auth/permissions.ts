import type { DbClient } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';

export type FineGrainedPermissionKey =
  | 'activity.create'
  | 'analysis.view'
  | 'analysis.run.standard'
  | 'analysis.run.custom_script'
  | 'analysis.cancel'
  | 'report.create'
  | 'report.edit'
  | 'report.approve'
  | 'report.publish'
  | 'activity.members.manage'
  | 'activity.access.manage'
  | 'data.create'
  | 'data.edit'
  | 'data.revise'
  | 'data.delete'
  | 'file.upload'
  | 'file.download'
  | 'file.archive'
  | 'quality.create'
  | 'quality.review'
  | 'quality.close';

export interface EffectivePermissionCheckParams {
  labId: string;
  permissionKey: FineGrainedPermissionKey | string;
  projectId?: string | null | undefined;
  activityId?: string | null | undefined;
  recordOwnerUserId?: string | null | undefined;
  recordStatus?: string | null | undefined;
  errorMessage?: string | undefined;
}

export async function hasEffectivePermission(
  client: DbClient,
  params: EffectivePermissionCheckParams
): Promise<boolean> {
  const res = await client.query<{ allowed: boolean }>(
    `SELECT public.app_has_effective_permission($1, $2, $3, $4, $5, $6) AS allowed`,
    [
      params.labId,
      params.permissionKey,
      params.projectId ?? null,
      params.activityId ?? null,
      params.recordOwnerUserId ?? null,
      params.recordStatus ?? null,
    ]
  );
  return res.rows[0]?.allowed === true;
}

export async function assertEffectivePermission(
  client: DbClient,
  params: EffectivePermissionCheckParams
): Promise<void> {
  const allowed = await hasEffectivePermission(client, params);
  if (!allowed) {
    throw new AppError(
      403,
      'FORBIDDEN_PERMISSION',
      params.errorMessage ?? `Bu işlem için '${params.permissionKey}' yetkisi bulunmamaktadır.`
    );
  }
}
