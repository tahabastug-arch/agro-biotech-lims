import type pg from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { enforceComplianceSignatureIfRequiredInTx } from '../compliance/compliance.service.js';
import type {
  BulkAddWorklistItemsRequest,
  BulkResultUpdateItemInput,
  CommitWorklistToDatasetInput,
  CommitWorklistToRunInput,
  CreateWorklistInput,
  UpdateWorklistInput,
  WorklistActor,
  WorklistDetailResponse,
  WorklistItemRecord,
  WorklistStatus,
  WorklistSummaryItem,
  WorklistType,
} from './worklists.types.js';

function assertCanWrite(actor: WorklistActor): void {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_WORKLIST_MUTATION', 'İzleyici rolü çalışma listelerini değiştiremez.');
  }
}

function assertCanAdminManageWorklist(actor: WorklistActor, code: string, message: string): void {
  if (actor.role !== 'lab_admin') {
    throw new AppError(403, code, message);
  }
}

export function rowIndexToAlpha(rowIndex: number): string {
  let n = rowIndex;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

export function formatPlateLabel(plateRow: number, plateCol: number): string {
  return `${rowIndexToAlpha(plateRow)}${plateCol}`;
}

export function parsePlateLabel(rawLabel: string): { plateRow: number; plateCol: number; plateLabel: string } | null {
  const cleaned = rawLabel.trim().toUpperCase();
  const match = /^([A-Z]{1,2})0*(\d{1,2})$/.exec(cleaned);
  if (!match) {
    return null;
  }
  const letters = match[1]!;
  const col = Number.parseInt(match[2]!, 10);
  if (!Number.isInteger(col) || col < 1 || col > 32) {
    return null;
  }
  let row = 0;
  for (let i = 0; i < letters.length; i += 1) {
    row = row * 26 + (letters.charCodeAt(i) - 64);
  }
  if (row < 1 || row > 32) {
    return null;
  }
  return {
    plateRow: row,
    plateCol: col,
    plateLabel: formatPlateLabel(row, col),
  };
}

function defaultPlateDimensions(worklistType: WorklistType): { rows: number | null; cols: number | null } {
  if (worklistType === 'plate_96') return { rows: 8, cols: 12 };
  if (worklistType === 'plate_384') return { rows: 16, cols: 24 };
  return { rows: null, cols: null };
}

function sanitizeVariableCode(label: string, fallbackIdx: number): string {
  const normalized = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
  return normalized.length >= 2 ? normalized : `wl_var_${fallbackIdx}`;
}

function handlePgError(err: unknown, context: string): never {
  if (err instanceof AppError) {
    throw err;
  }
  const pgErr = err as { code?: string; constraint?: string; message?: string };
  if (pgErr?.code === '23505') {
    if (pgErr.constraint?.includes('plate_position')) {
      throw new AppError(
        409,
        'WORKLIST_WELL_COLLISION',
        'Seçilen plaka kuyu pozisyonu bu çalışma listesinde zaten dolu.'
      );
    }
    if (pgErr.constraint?.includes('lab_code') || pgErr.constraint?.includes('upper_code')) {
      throw new AppError(
        409,
        'WORKLIST_CODE_CONFLICT',
        'Bu çalışma listesi kodu laboratuvarda zaten kullanılıyor.'
      );
    }
    throw new AppError(409, 'WORKLIST_CONFLICT', `${context}: Benzersizlik kuralı ihlal edildi.`);
  }
  if (pgErr?.code === '23503') {
    throw new AppError(
      400,
      'WORKLIST_REFERENCE_INVALID',
      `${context}: İlişkili kayıt (numune, proje, cihaz, metot veya birim) bu laboratuvarda bulunamadı.`
    );
  }
  if (pgErr?.code === '22003') {
    throw new AppError(
      400,
      'WORKLIST_PLATE_OUT_OF_BOUNDS',
      'Kuyu satır veya sütun koordinatı plaka sınırları dışında.'
    );
  }
  if (pgErr?.code === '42501') {
    throw new AppError(
      403,
      'WORKLIST_PERMISSION_DENIED',
      pgErr.message || 'Bu işlem için veritabanı güvenlik politikası yetki vermedi.'
    );
  }
  throw err;
}

const WORKLIST_SELECT_SQL = `
  SELECT w.id,
         w.lab_id AS "labId",
         w.project_id AS "projectId",
         p.code AS "projectCode",
         p.title AS "projectName",
         w.activity_id AS "activityId",
         w.code,
         w.title,
         w.worklist_type AS "worklistType",
         w.status,
         w.equipment_id AS "equipmentId",
         eq.equipment_code AS "equipmentCode",
         eq.name AS "equipmentName",
         w.analytical_method_id AS "analyticalMethodId",
         am.method_code AS "analyticalMethodCode",
         am.name AS "analyticalMethodName",
         w.analytical_run_id AS "analyticalRunId",
         w.plate_rows AS "plateRows",
         w.plate_cols AS "plateCols",
         w.assigned_to AS "assignedTo",
         au.full_name AS "assignedToName",
         w.notes,
         w.created_by AS "createdBy",
         cu.full_name AS "createdByName",
         w.created_at::text AS "createdAt",
         w.updated_at::text AS "updatedAt",
         COALESCE(stats.total_items, 0)::int AS "totalItems",
         COALESCE(stats.measured_count, 0)::int AS "measuredCount",
         COALESCE(stats.verified_count, 0)::int AS "verifiedCount",
         COALESCE(stats.failed_qc_count, 0)::int AS "failedQcCount"
  FROM public.worklists w
  JOIN public.users cu ON cu.id = w.created_by
  LEFT JOIN public.users au ON au.id = w.assigned_to
  LEFT JOIN public.projects p ON p.id = w.project_id AND p.lab_id = w.lab_id
  LEFT JOIN public.equipment eq ON eq.id = w.equipment_id AND eq.lab_id = w.lab_id
  LEFT JOIN public.analytical_methods am ON am.id = w.analytical_method_id AND am.lab_id = w.lab_id
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS total_items,
           COUNT(*) FILTER (WHERE wi.measured_value IS NOT NULL OR wi.status IN ('measured', 'verified'))::int AS measured_count,
           COUNT(*) FILTER (WHERE wi.status = 'verified')::int AS verified_count,
           COUNT(*) FILTER (WHERE wi.qc_flag = 'fail')::int AS failed_qc_count
    FROM public.worklist_items wi
    WHERE wi.worklist_id = w.id AND wi.lab_id = w.lab_id
  ) stats ON true
`;

async function fetchWorklistSummaryInTx(
  client: pg.PoolClient,
  labId: string,
  worklistId: string
): Promise<WorklistSummaryItem> {
  const res = await client.query<WorklistSummaryItem>(
    `${WORKLIST_SELECT_SQL}
     WHERE w.id = $1 AND w.lab_id = $2`,
    [worklistId, labId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
  }
  return row;
}

async function fetchWorklistItemsInTx(
  client: pg.PoolClient,
  labId: string,
  worklistId: string
): Promise<WorklistItemRecord[]> {
  const res = await client.query<WorklistItemRecord>(
    `SELECT wi.id,
            wi.lab_id AS "labId",
            wi.worklist_id AS "worklistId",
            wi.sequence_no AS "sequenceNo",
            wi.plate_row AS "plateRow",
            wi.plate_col AS "plateCol",
            wi.plate_label AS "plateLabel",
            wi.well_role AS "wellRole",
            wi.sample_id AS "sampleId",
            s.sample_code AS "sampleCode",
            s.name AS "sampleName",
            wi.analyte_name AS "analyteName",
            wi.expected_value::float8 AS "expectedValue",
            wi.measured_value::float8 AS "measuredValue",
            wi.unit_id AS "unitId",
            u.symbol AS "unitSymbol",
            wi.unit_text AS "unitText",
            wi.status,
            wi.qc_flag AS "qcFlag",
            wi.analytical_result_id AS "analyticalResultId",
            wi.notes,
            wi.updated_by AS "updatedBy",
            wi.updated_at::text AS "updatedAt"
     FROM public.worklist_items wi
     LEFT JOIN public.samples s ON s.id = wi.sample_id AND s.lab_id = wi.lab_id
     LEFT JOIN public.unit_definitions u ON u.id = wi.unit_id
     WHERE wi.worklist_id = $1 AND wi.lab_id = $2
     ORDER BY wi.sequence_no ASC, wi.plate_row ASC NULLS LAST, wi.plate_col ASC NULLS LAST, wi.id ASC`,
    [worklistId, labId]
  );
  return res.rows;
}

export async function listWorklists(
  pool: DbPool,
  actor: WorklistActor,
  filters?: {
    status?: WorklistStatus;
    worklistType?: WorklistType;
    projectId?: string;
    search?: string;
  }
): Promise<WorklistSummaryItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const conditions: string[] = ['w.lab_id = $1'];
      const values: unknown[] = [actor.labId];

      if (filters?.status) {
        values.push(filters.status);
        conditions.push(`w.status = $${values.length}`);
      }
      if (filters?.worklistType) {
        values.push(filters.worklistType);
        conditions.push(`w.worklist_type = $${values.length}`);
      }
      if (filters?.projectId) {
        values.push(filters.projectId);
        conditions.push(`w.project_id = $${values.length}`);
      }
      if (filters?.search?.trim()) {
        values.push(`%${filters.search.trim().toLowerCase()}%`);
        conditions.push(
          `(LOWER(w.code) LIKE $${values.length} OR LOWER(w.title) LIKE $${values.length})`
        );
      }

      const res = await client.query<WorklistSummaryItem>(
        `${WORKLIST_SELECT_SQL}
         WHERE ${conditions.join(' AND ')}
         ORDER BY w.updated_at DESC, w.created_at DESC
         LIMIT 200`,
        values
      );
      return res.rows;
    }
  );
}

export async function getWorklistDetail(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string
): Promise<WorklistDetailResponse> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const worklist = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      const items = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      return { worklist, items };
    }
  );
}

export async function createWorklist(
  pool: DbPool,
  actor: WorklistActor,
  input: CreateWorklistInput
): Promise<WorklistSummaryItem> {
  assertCanWrite(actor);
  const worklistType: WorklistType = input.worklistType ?? 'analytical_batch';
  const defaults = defaultPlateDimensions(worklistType);
  const plateRows = input.plateRows ?? defaults.rows;
  const plateCols = input.plateCols ?? defaults.cols;

  if ((plateRows === null) !== (plateCols === null)) {
    throw new AppError(
      400,
      'INVALID_PLATE_DIMENSIONS',
      'Plaka satır ve sütun sayıları birlikte belirtilmelidir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      try {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.worklists (
             lab_id, project_id, activity_id, code, title, worklist_type, status,
             equipment_id, analytical_method_id, analytical_run_id,
             plate_rows, plate_cols, assigned_to, notes, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING id`,
          [
            actor.labId,
            input.projectId ?? null,
            input.activityId ?? null,
            input.code.trim(),
            input.title.trim(),
            worklistType,
            input.equipmentId ?? null,
            input.analyticalMethodId ?? null,
            input.analyticalRunId ?? null,
            plateRows,
            plateCols,
            input.assignedTo ?? null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );
        const worklistId = ins.rows[0]!.id;

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'worklist.created',
          entityType: 'worklist',
          entityId: worklistId,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: input.code.trim(),
            worklistType,
            plateRows,
            plateCols,
          },
        });

        return fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      } catch (err) {
        handlePgError(err, 'Çalışma listesi oluşturma');
      }
    }
  );
}

export async function updateWorklist(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  input: UpdateWorklistInput
): Promise<WorklistSummaryItem> {
  assertCanWrite(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const existing = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      let signatureId: string | null = null;

      const isReopeningLocked =
        (existing.status === 'approved' || existing.status === 'cancelled') &&
        input.status !== undefined &&
        input.status !== existing.status;

      if (isReopeningLocked) {
        assertCanAdminManageWorklist(
          actor,
          'FORBIDDEN_WORKLIST_REOPEN',
          'Onaylanmış veya iptal edilmiş çalışma listesinin kilidini yalnızca laboratuvar yöneticisi (lab_admin) açabilir.'
        );
      }

      if (input.status === 'approved' && existing.status !== 'approved') {
        const sig = await enforceComplianceSignatureIfRequiredInTx(client, actor, {
          entityType: 'worklist',
          entityId: worklistId,
          defaultMeaning: 'approved',
          inlineSignature: input.signature ?? null,
        });
        signatureId = sig?.id ?? null;
      }

      const sets: string[] = [];
      const values: unknown[] = [];

      const pushField = (col: string, val: unknown) => {
        values.push(val);
        sets.push(`${col} = $${values.length}`);
      };

      if (input.title !== undefined) pushField('title', input.title.trim());
      if (input.status !== undefined) pushField('status', input.status);
      if (input.projectId !== undefined) pushField('project_id', input.projectId);
      if (input.activityId !== undefined) pushField('activity_id', input.activityId);
      if (input.equipmentId !== undefined) pushField('equipment_id', input.equipmentId);
      if (input.analyticalMethodId !== undefined) pushField('analytical_method_id', input.analyticalMethodId);
      if (input.analyticalRunId !== undefined) pushField('analytical_run_id', input.analyticalRunId);
      if (input.assignedTo !== undefined) pushField('assigned_to', input.assignedTo);
      if (input.notes !== undefined) pushField('notes', input.notes?.trim() || null);

      if (sets.length > 0) {
        values.push(worklistId, actor.labId);
        try {
          await client.query(
            `UPDATE public.worklists
             SET ${sets.join(', ')}
             WHERE id = $${values.length - 1} AND lab_id = $${values.length}`,
            values
          );
        } catch (err) {
          handlePgError(err, 'Çalışma listesi güncelleme');
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: isReopeningLocked ? 'worklist.reopened' : 'worklist.updated',
          entityType: 'worklist',
          entityId: worklistId,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            previousStatus: existing.status,
            newStatus: input.status ?? existing.status,
            signatureId,
          },
        });
      }

      return fetchWorklistSummaryInTx(client, actor.labId, worklistId);
    }
  );
}

export async function bulkAddWorklistItems(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  input: BulkAddWorklistItemsRequest
): Promise<{ worklist: WorklistSummaryItem; addedItems: WorklistItemRecord[]; items: WorklistItemRecord[] }> {
  assertCanWrite(actor);
  if (!input.items || input.items.length === 0) {
    throw new AppError(400, 'EMPTY_WORKLIST_ITEMS', 'En az bir çalışma listesi kalemi belirtilmelidir.');
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const wlRes = await client.query<{
        id: string;
        status: WorklistStatus;
        plate_rows: number | null;
        plate_cols: number | null;
        analytical_method_id: string | null;
      }>(
        `SELECT id, status, plate_rows, plate_cols, analytical_method_id
         FROM public.worklists
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [worklistId, actor.labId]
      );
      const wl = wlRes.rows[0];
      if (!wl) {
        throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
      }
      if (wl.status === 'approved' || wl.status === 'cancelled') {
        throw new AppError(
          409,
          'WORKLIST_LOCKED',
          'Onaylanmış veya iptal edilmiş çalışma listesine yeni kuyu eklenemez.'
        );
      }

      let defaultAnalyte: string | null = null;
      let defaultUnitId: string | null = null;
      if (wl.analytical_method_id) {
        const mRes = await client.query<{ analyte_name: string; default_unit_id: string | null }>(
          `SELECT analyte_name, default_unit_id FROM public.analytical_methods WHERE id = $1 AND lab_id = $2`,
          [wl.analytical_method_id, actor.labId]
        );
        defaultAnalyte = mRes.rows[0]?.analyte_name ?? null;
        defaultUnitId = mRes.rows[0]?.default_unit_id ?? null;
      }

      const existingRes = await client.query<{
        max_seq: number;
        plate_row: number | null;
        plate_col: number | null;
      }>(
        `SELECT COALESCE(MAX(sequence_no) OVER (), 0)::int AS max_seq, plate_row, plate_col
         FROM public.worklist_items
         WHERE worklist_id = $1 AND lab_id = $2`,
        [worklistId, actor.labId]
      );

      let nextSeq = existingRes.rows[0]?.max_seq ?? 0;
      const occupied = new Set<string>();
      for (const row of existingRes.rows) {
        if (row.plate_row !== null && row.plate_col !== null) {
          occupied.add(`${row.plate_row}:${row.plate_col}`);
        }
      }

      const plateRows = wl.plate_rows ?? (input.autoAssignPlate ? 8 : null);
      const plateCols = wl.plate_cols ?? (input.autoAssignPlate ? 12 : null);

      const findNextAvailableWell = (): { plateRow: number; plateCol: number; plateLabel: string } => {
        if (plateRows === null || plateCols === null) {
          throw new AppError(
            400,
            'WORKLIST_NOT_PLATE',
            'Otomatik plaka ataması için plaka boyutları (satır/sütun) tanımlı olmalıdır.'
          );
        }
        for (let r = 1; r <= plateRows; r += 1) {
          for (let c = 1; c <= plateCols; c += 1) {
            const key = `${r}:${c}`;
            if (!occupied.has(key)) {
              return { plateRow: r, plateCol: c, plateLabel: formatPlateLabel(r, c) };
            }
          }
        }
        throw new AppError(
          409,
          'WORKLIST_PLATE_FULL',
          `Plaka tamamen dolu (${plateRows}×${plateCols}). Yeni kuyu atanamadı.`
        );
      };

      const addedIds: string[] = [];
      try {
        for (const item of input.items) {
          nextSeq += 1;
          let plateRow: number | null = item.plateRow ?? null;
          let plateCol: number | null = item.plateCol ?? null;
          let plateLabel: string | null = item.plateLabel?.trim() || null;

          if ((plateRow === null || plateCol === null) && plateLabel) {
            const parsed = parsePlateLabel(plateLabel);
            if (!parsed) {
              throw new AppError(
                400,
                'INVALID_PLATE_LABEL',
                `Geçersiz kuyu etiketi: "${plateLabel}". Örn. A1, H12 biçiminde olmalıdır.`
              );
            }
            plateRow = parsed.plateRow;
            plateCol = parsed.plateCol;
            plateLabel = parsed.plateLabel;
          } else if (plateRow !== null && plateCol !== null) {
            plateLabel = plateLabel || formatPlateLabel(plateRow, plateCol);
          } else if (input.autoAssignPlate && plateRows !== null && plateCols !== null) {
            const assigned = findNextAvailableWell();
            plateRow = assigned.plateRow;
            plateCol = assigned.plateCol;
            plateLabel = assigned.plateLabel;
          }

          if (plateRow !== null && plateCol !== null) {
            if (plateRows !== null && (plateRow < 1 || plateRow > plateRows)) {
              throw new AppError(
                400,
                'WORKLIST_PLATE_OUT_OF_BOUNDS',
                `Kuyu satırı (${plateRow}) plaka sınırları (1..${plateRows}) dışında.`
              );
            }
            if (plateCols !== null && (plateCol < 1 || plateCol > plateCols)) {
              throw new AppError(
                400,
                'WORKLIST_PLATE_OUT_OF_BOUNDS',
                `Kuyu sütunu (${plateCol}) plaka sınırları (1..${plateCols}) dışında.`
              );
            }
            const key = `${plateRow}:${plateCol}`;
            if (occupied.has(key)) {
              throw new AppError(
                409,
                'WORKLIST_WELL_COLLISION',
                `Kuyu pozisyonu ${plateLabel ?? formatPlateLabel(plateRow, plateCol)} zaten dolu.`
              );
            }
            occupied.add(key);
          }

          const hasMeasured = item.measuredValue !== undefined && item.measuredValue !== null;
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.worklist_items (
               lab_id, worklist_id, sequence_no, plate_row, plate_col, plate_label,
               well_role, sample_id, analyte_name, expected_value, measured_value,
               unit_id, unit_text, status, qc_flag, notes, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'not_evaluated', $15, $16)
             RETURNING id`,
            [
              actor.labId,
              worklistId,
              nextSeq,
              plateRow,
              plateCol,
              plateLabel,
              item.wellRole ?? 'sample',
              item.sampleId ?? null,
              item.analyteName?.trim() || defaultAnalyte,
              item.expectedValue ?? null,
              item.measuredValue ?? null,
              item.unitId ?? defaultUnitId,
              item.unitText?.trim() || null,
              hasMeasured ? 'measured' : 'pending',
              item.notes?.trim() || null,
              actor.userId,
            ]
          );
          addedIds.push(ins.rows[0]!.id);
        }
      } catch (err) {
        handlePgError(err, 'Toplu kuyu ekleme');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'worklist.items.bulk_added',
        entityType: 'worklist',
        entityId: worklistId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          addedCount: addedIds.length,
          autoAssignPlate: Boolean(input.autoAssignPlate),
        },
      });

      const worklist = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      const allItems = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      const addedSet = new Set(addedIds);
      const addedItems = allItems.filter((it) => addedSet.has(it.id));
      return { worklist, addedItems, items: allItems };
    }
  );
}

export async function bulkUpdateWorklistItemResults(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  updates: BulkResultUpdateItemInput[]
): Promise<{ worklist: WorklistSummaryItem; updatedCount: number; items: WorklistItemRecord[] }> {
  assertCanWrite(actor);
  if (!updates || updates.length === 0) {
    throw new AppError(400, 'EMPTY_BULK_RESULTS', 'Güncellenecek en az bir kuyu sonucu gönderilmelidir.');
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const wlRes = await client.query<{ id: string; status: WorklistStatus }>(
        `SELECT id, status FROM public.worklists WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [worklistId, actor.labId]
      );
      const wl = wlRes.rows[0];
      if (!wl) {
        throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
      }
      if (wl.status === 'approved' || wl.status === 'cancelled') {
        throw new AppError(
          409,
          'WORKLIST_LOCKED',
          'Onaylanmış veya iptal edilmiş çalışma listesindeki sonuçlar değiştirilemez.'
        );
      }

      const existingItems = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      const byId = new Map(existingItems.map((it) => [it.id, it]));
      const byLabel = new Map<string, WorklistItemRecord>();
      const byCoord = new Map<string, WorklistItemRecord>();
      for (const it of existingItems) {
        if (it.plateLabel) byLabel.set(it.plateLabel.toUpperCase(), it);
        if (it.plateRow !== null && it.plateCol !== null) {
          byCoord.set(`${it.plateRow}:${it.plateCol}`, it);
        }
      }

      let updatedCount = 0;
      try {
        for (const upd of updates) {
          let target: WorklistItemRecord | undefined;
          if (upd.itemId) {
            target = byId.get(upd.itemId);
          } else if (upd.plateRow !== undefined && upd.plateCol !== undefined) {
            target = byCoord.get(`${upd.plateRow}:${upd.plateCol}`);
          } else if (upd.plateLabel) {
            const parsed = parsePlateLabel(upd.plateLabel);
            target =
              (parsed ? byCoord.get(`${parsed.plateRow}:${parsed.plateCol}`) : undefined) ??
              byLabel.get(upd.plateLabel.trim().toUpperCase());
          }

          if (!target) {
            throw new AppError(
              404,
              'WORKLIST_ITEM_NOT_FOUND',
              `Çalışma listesi kalemi bulunamadı (${upd.itemId ?? upd.plateLabel ?? `${upd.plateRow}:${upd.plateCol}`}).`
            );
          }

          const sets: string[] = ['updated_by = $1'];
          const vals: unknown[] = [actor.userId];
          const push = (col: string, val: unknown) => {
            vals.push(val);
            sets.push(`${col} = $${vals.length}`);
          };

          if (upd.measuredValue !== undefined) push('measured_value', upd.measuredValue);
          if (upd.expectedValue !== undefined) push('expected_value', upd.expectedValue);
          if (upd.analyteName !== undefined) push('analyte_name', upd.analyteName?.trim() || null);
          if (upd.unitId !== undefined) push('unit_id', upd.unitId);
          if (upd.unitText !== undefined) push('unit_text', upd.unitText?.trim() || null);
          if (upd.qcFlag !== undefined) push('qc_flag', upd.qcFlag);
          if (upd.wellRole !== undefined) push('well_role', upd.wellRole);
          if (upd.sampleId !== undefined) push('sample_id', upd.sampleId);
          if (upd.notes !== undefined) push('notes', upd.notes?.trim() || null);

          if (upd.status !== undefined) {
            push('status', upd.status);
          } else if (
            upd.measuredValue !== undefined &&
            upd.measuredValue !== null &&
            target.status === 'pending'
          ) {
            push('status', 'measured');
          }

          vals.push(target.id, worklistId, actor.labId);
          await client.query(
            `UPDATE public.worklist_items
             SET ${sets.join(', ')}
             WHERE id = $${vals.length - 2} AND worklist_id = $${vals.length - 1} AND lab_id = $${vals.length}`,
            vals
          );
          updatedCount += 1;
        }
      } catch (err) {
        handlePgError(err, 'Toplu sonuç güncelleme');
      }

      if (wl.status === 'draft' && updatedCount > 0) {
        await client.query(
          `UPDATE public.worklists SET status = 'in_progress' WHERE id = $1 AND lab_id = $2`,
          [worklistId, actor.labId]
        );
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'worklist.items.bulk_results_updated',
        entityType: 'worklist',
        entityId: worklistId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          updatedCount,
        },
      });

      const worklist = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      const items = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      return { worklist, updatedCount, items };
    }
  );
}

export async function deleteWorklist(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; removedItemsCount: number }> {
  assertCanAdminManageWorklist(
    actor,
    'FORBIDDEN_WORKLIST_DELETE',
    'Çalışma listesini yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
  );
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const wlRes = await client.query<{
        id: string;
        code: string;
        title: string;
        status: WorklistStatus;
      }>(
        `SELECT id, code, title, status
         FROM public.worklists
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [worklistId, actor.labId]
      );
      const wl = wlRes.rows[0];
      if (!wl) {
        throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
      }

      const countsRes = await client.query<{
        total_items: number;
        linked_results: number;
      }>(
        `SELECT COUNT(*)::int AS total_items,
                COUNT(*) FILTER (WHERE analytical_result_id IS NOT NULL)::int AS linked_results
         FROM public.worklist_items
         WHERE worklist_id = $1 AND lab_id = $2`,
        [worklistId, actor.labId]
      );
      const totalItems = countsRes.rows[0]?.total_items ?? 0;
      const linkedResults = countsRes.rows[0]?.linked_results ?? 0;

      if (wl.status === 'approved' && !options?.force) {
        throw new AppError(
          409,
          'WORKLIST_APPROVED_DELETE_REQUIRES_FORCE',
          'Onaylanmış çalışma listesini silmek için önce taslağa geri alın veya yönetici onaylı silmeyi doğrulayın.'
        );
      }

      if (linkedResults > 0 && !options?.force) {
        throw new AppError(
          409,
          'WORKLIST_HAS_LINKED_RESULTS',
          `Bu çalışma listesinde analiz sonuçlarına aktarılmış ${linkedResults} kuyu var. Silmeyi onaylarsanız çalışma listesi kaldırılır, aktarılmış analiz sonuçları korunur.`
        );
      }

      try {
        await client.query(
          `DELETE FROM public.worklists WHERE id = $1 AND lab_id = $2`,
          [worklistId, actor.labId]
        );
      } catch (err) {
        handlePgError(err, 'Çalışma listesi silme');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'worklist.deleted',
        entityType: 'worklist',
        entityId: worklistId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          code: wl.code,
          title: wl.title,
          previousStatus: wl.status,
          removedItemsCount: totalItems,
          linkedResultsCount: linkedResults,
          force: Boolean(options?.force),
        },
      });

      return {
        deletedId: worklistId,
        code: wl.code,
        removedItemsCount: totalItems,
      };
    }
  );
}

export async function deleteWorklistItem(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  itemId: string
): Promise<{ worklist: WorklistSummaryItem; items: WorklistItemRecord[] }> {
  assertCanWrite(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const wlRes = await client.query<{ status: WorklistStatus }>(
        `SELECT status FROM public.worklists WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [worklistId, actor.labId]
      );
      const wl = wlRes.rows[0];
      if (!wl) {
        throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
      }
      if (wl.status === 'approved' || wl.status === 'cancelled') {
        throw new AppError(409, 'WORKLIST_LOCKED', 'Onaylanmış veya iptal edilmiş çalışma listesinden kuyu silinemez.');
      }

      const del = await client.query(
        `DELETE FROM public.worklist_items WHERE id = $1 AND worklist_id = $2 AND lab_id = $3 RETURNING id`,
        [itemId, worklistId, actor.labId]
      );
      if (del.rowCount === 0) {
        throw new AppError(404, 'WORKLIST_ITEM_NOT_FOUND', 'Çalışma listesi kalemi bulunamadı.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'worklist.item.deleted',
        entityType: 'worklist',
        entityId: worklistId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { itemId },
      });

      const worklist = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      const items = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      return { worklist, items };
    }
  );
}

export async function commitWorklistToRun(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  input: CommitWorklistToRunInput
): Promise<{
  worklist: WorklistSummaryItem;
  committedCount: number;
  skippedCount: number;
  createdRunIds: string[];
  createdResultIds: string[];
  signatureId: string | null;
}> {
  assertCanWrite(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const wlRes = await client.query<{
        id: string;
        code: string;
        status: WorklistStatus;
        equipment_id: string | null;
        activity_id: string | null;
        analytical_method_id: string | null;
        analytical_run_id: string | null;
      }>(
        `SELECT id, code, status, equipment_id, activity_id, analytical_method_id, analytical_run_id
         FROM public.worklists
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [worklistId, actor.labId]
      );
      const wl = wlRes.rows[0];
      if (!wl) {
        throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
      }
      if (wl.status === 'cancelled') {
        throw new AppError(409, 'WORKLIST_CANCELLED', 'İptal edilmiş çalışma listesi aktarılamaz.');
      }

      // Enforce optional ISO/IEC 17025 Clause 7.11 e-signature policy on batch approval/commit
      const sig = await enforceComplianceSignatureIfRequiredInTx(client, actor, {
        entityType: 'worklist',
        entityId: worklistId,
        defaultMeaning: 'approved',
        inlineSignature: input.signature ?? null,
      });

      const targetRunId = input.analyticalRunId ?? wl.analytical_run_id ?? null;
      const targetMethodId = input.analyticalMethodId ?? wl.analytical_method_id ?? null;

      if (!targetRunId && !targetMethodId) {
        throw new AppError(
          400,
          'MISSING_ANALYTICAL_TARGET',
          'Analiz koşusuna aktarım için bir analitik koşu (analyticalRunId) veya analitik metot (analyticalMethodId) belirtilmelidir.'
        );
      }

      // Verify analytical_chemistry module is enabled for this lab
      const modRes = await client.query<{ lifecycle_status: string }>(
        `SELECT lifecycle_status FROM public.lab_enabled_modules
         WHERE lab_id = $1 AND module_key = 'analytical_chemistry'`,
        [actor.labId]
      );
      if (modRes.rows[0]?.lifecycle_status !== 'enabled') {
        throw new AppError(
          409,
          'ANALYTICAL_CHEMISTRY_MODULE_DISABLED',
          'Analiz koşusuna aktarım için Analitik Kimya modülünün bu laboratuvarda etkin olması gerekir.'
        );
      }

      let defaultUnitId: string | null = input.unitId ?? null;
      let defaultAnalyteName = 'Analit';
      let methodVersion = 1;
      let resolvedMethodId = targetMethodId;

      if (targetRunId) {
        const runCheck = await client.query<{
          id: string;
          analytical_method_id: string;
          method_version: number;
          analyte_name: string;
          default_unit_id: string | null;
        }>(
          `SELECT r.id, r.analytical_method_id, r.method_version, m.analyte_name, m.default_unit_id
           FROM public.analytical_runs r
           JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = r.lab_id
           WHERE r.id = $1 AND r.lab_id = $2`,
          [targetRunId, actor.labId]
        );
        const runInfo = runCheck.rows[0];
        if (!runInfo) {
          throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Hedef analitik koşu bulunamadı.');
        }
        resolvedMethodId = runInfo.analytical_method_id;
        methodVersion = runInfo.method_version;
        defaultAnalyteName = runInfo.analyte_name;
        defaultUnitId = defaultUnitId ?? runInfo.default_unit_id;
      } else if (resolvedMethodId) {
        const mCheck = await client.query<{
          id: string;
          version: number;
          analyte_name: string;
          default_unit_id: string | null;
        }>(
          `SELECT id, version, analyte_name, default_unit_id
           FROM public.analytical_methods
           WHERE id = $1 AND lab_id = $2`,
          [resolvedMethodId, actor.labId]
        );
        const mInfo = mCheck.rows[0];
        if (!mInfo) {
          throw new AppError(404, 'ANALYTICAL_METHOD_NOT_FOUND', 'Seçilen analitik metot bulunamadı.');
        }
        methodVersion = mInfo.version;
        defaultAnalyteName = mInfo.analyte_name;
        defaultUnitId = defaultUnitId ?? mInfo.default_unit_id;
      }

      if (!defaultUnitId) {
        const unitRes = await client.query<{ id: string }>(
          `SELECT id FROM public.unit_definitions WHERE is_active = true ORDER BY unit_key ASC LIMIT 1`
        );
        defaultUnitId = unitRes.rows[0]?.id ?? null;
      }

      const includeStatuses = new Set(
        input.includeStatuses && input.includeStatuses.length > 0
          ? input.includeStatuses
          : (['verified', 'measured'] as const)
      );

      const items = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      const createdRunIds: string[] = [];
      const createdResultIds: string[] = [];
      let skippedCount = 0;

      const qcMap: Record<string, 'pending' | 'passed' | 'warning' | 'failed'> = {
        pass: 'passed',
        warn: 'warning',
        fail: 'failed',
        not_evaluated: 'pending',
      };

      try {
        for (const item of items) {
          if (
            item.measuredValue === null ||
            !includeStatuses.has(item.status) ||
            item.analyticalResultId !== null
          ) {
            skippedCount += 1;
            continue;
          }

          let runIdForItem = targetRunId;
          if (!runIdForItem) {
            if (!item.sampleId || !resolvedMethodId) {
              skippedCount += 1;
              continue;
            }
            const suffix = item.plateLabel ?? `S${item.sequenceNo}`;
            const runCode = `${wl.code}-${suffix}-${Date.now().toString(36).slice(-4)}`.slice(0, 64);
            const runIns = await client.query<{ id: string }>(
              `INSERT INTO public.analytical_runs (
                 lab_id, run_code, sample_id, analytical_method_id, method_version,
                 equipment_id, activity_id, raw_signal_value, raw_payload, operator_user_id
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
               RETURNING id`,
              [
                actor.labId,
                runCode,
                item.sampleId,
                resolvedMethodId,
                methodVersion,
                wl.equipment_id,
                wl.activity_id,
                item.measuredValue,
                JSON.stringify({
                  source: 'worklist',
                  worklistId,
                  worklistCode: wl.code,
                  worklistItemId: item.id,
                  plateLabel: item.plateLabel,
                  wellRole: item.wellRole,
                }),
                actor.userId,
              ]
            );
            runIdForItem = runIns.rows[0]!.id;
            createdRunIds.push(runIdForItem);
          }

          const resolvedUnitId = item.unitId ?? defaultUnitId;
          if (!resolvedUnitId) {
            throw new AppError(
              400,
              'MISSING_UNIT_ID',
              'Analitik sonuç kaydı için geçerli bir ölçüm birimi (unitId) gereklidir.'
            );
          }

          const verRes = await client.query<{ next_ver: number }>(
            `SELECT (COALESCE(MAX(result_version), 0) + 1)::int AS next_ver
             FROM public.analytical_results
             WHERE run_id = $1 AND lab_id = $2`,
            [runIdForItem, actor.labId]
          );
          const nextVer = verRes.rows[0]?.next_ver ?? 1;
          const qcStatus = qcMap[item.qcFlag] ?? 'pending';
          const approvalStatus = input.approveResults ? 'approved' : 'draft';

          const resIns = await client.query<{ id: string }>(
            `INSERT INTO public.analytical_results (
               lab_id, run_id, result_version, analyte_name,
               measured_concentration, dilution_corrected_concentration,
               unit_id, qc_status, approval_status,
               approved_by_user_id, approved_at, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11)
             RETURNING id`,
            [
              actor.labId,
              runIdForItem,
              nextVer,
              item.analyteName?.trim() || defaultAnalyteName,
              item.measuredValue,
              resolvedUnitId,
              qcStatus,
              approvalStatus,
              input.approveResults ? actor.userId : null,
              input.approveResults ? new Date().toISOString() : null,
              actor.userId,
            ]
          );
          const resultId = resIns.rows[0]!.id;
          createdResultIds.push(resultId);

          await client.query(
            `UPDATE public.worklist_items
             SET analytical_result_id = $1,
                 status = CASE WHEN $2::boolean THEN 'verified' ELSE status END,
                 updated_by = $3
             WHERE id = $4 AND lab_id = $5`,
            [resultId, Boolean(input.approveResults), actor.userId, item.id, actor.labId]
          );
        }
      } catch (err) {
        handlePgError(err, 'Analiz koşusuna aktarım');
      }

      const nextStatus: WorklistStatus =
        input.approveResults || sig ? 'approved' : createdResultIds.length > 0 ? 'completed' : wl.status;

      await client.query(
        `UPDATE public.worklists
         SET status = $1,
             analytical_run_id = COALESCE(analytical_run_id, $2)
         WHERE id = $3 AND lab_id = $4`,
        [nextStatus, targetRunId ?? createdRunIds[0] ?? null, worklistId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'worklist.committed_to_run',
        entityType: 'worklist',
        entityId: worklistId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          committedCount: createdResultIds.length,
          skippedCount,
          createdRunIds,
          createdResultIds,
          signatureId: sig?.id ?? null,
        },
      });

      const worklist = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      return {
        worklist,
        committedCount: createdResultIds.length,
        skippedCount,
        createdRunIds,
        createdResultIds,
        signatureId: sig?.id ?? null,
      };
    }
  );
}

export async function commitWorklistToDataset(
  pool: DbPool,
  actor: WorklistActor,
  worklistId: string,
  input: CommitWorklistToDatasetInput
): Promise<{
  worklist: WorklistSummaryItem;
  datasetId: string;
  committedCount: number;
  skippedCount: number;
  createdObservationIds: string[];
  createdMeasurementIds: string[];
  createdVariableIds: string[];
  signatureId: string | null;
}> {
  assertCanWrite(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const wlRes = await client.query<{ id: string; code: string; status: WorklistStatus }>(
        `SELECT id, code, status FROM public.worklists WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [worklistId, actor.labId]
      );
      const wl = wlRes.rows[0];
      if (!wl) {
        throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Çalışma listesi bulunamadı.');
      }
      if (wl.status === 'cancelled') {
        throw new AppError(409, 'WORKLIST_CANCELLED', 'İptal edilmiş çalışma listesi veri setine aktarılamaz.');
      }

      // Enforce optional ISO/IEC 17025 Clause 7.11 e-signature policy
      const sig = await enforceComplianceSignatureIfRequiredInTx(client, actor, {
        entityType: 'worklist',
        entityId: worklistId,
        defaultMeaning: 'approved',
        inlineSignature: input.signature ?? null,
      });

      const dsRes = await client.query<{ id: string; status: string; experiment_id: string | null; eln_entry_id: string | null }>(
        `SELECT id, status, experiment_id, eln_entry_id
         FROM public.scientific_datasets
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [input.datasetId, actor.labId]
      );
      const ds = dsRes.rows[0];
      if (!ds) {
        throw new AppError(404, 'DATASET_NOT_FOUND', 'Hedef bilimsel veri seti bulunamadı.');
      }
      if (ds.status === 'finalized' || ds.status === 'archived') {
        throw new AppError(
          409,
          'DATASET_IMMUTABLE',
          'Kesinleştirilmiş veya arşivlenmiş veri setine çalışma listesi sonucu aktarılamaz.'
        );
      }

      const varsRes = await client.query<{
        id: string;
        variable_code: string;
        name: string;
        data_type: string;
      }>(
        `SELECT id, variable_code, name, data_type
         FROM public.dataset_variables
         WHERE dataset_id = $1 AND lab_id = $2
         ORDER BY sort_order ASC, created_at ASC`,
        [ds.id, actor.labId]
      );

      const varById = new Map(varsRes.rows.map((v) => [v.id, v]));
      const varByKey = new Map<string, { id: string; data_type: string }>();
      for (const v of varsRes.rows) {
        varByKey.set(v.variable_code.toLowerCase(), { id: v.id, data_type: v.data_type });
        varByKey.set(v.name.toLowerCase(), { id: v.id, data_type: v.data_type });
      }

      if (input.variableId && !varById.has(input.variableId)) {
        throw new AppError(404, 'VARIABLE_NOT_FOUND', 'Seçilen veri seti değişkeni bulunamadı.');
      }

      const includeStatuses = new Set(
        input.includeStatuses && input.includeStatuses.length > 0
          ? input.includeStatuses
          : (['verified', 'measured'] as const)
      );

      const items = await fetchWorklistItemsInTx(client, actor.labId, worklistId);
      const createdObservationIds: string[] = [];
      const createdMeasurementIds: string[] = [];
      const createdVariableIds: string[] = [];
      let skippedCount = 0;
      let sortOrder = varsRes.rows.length;

      const batchStamp = Date.now().toString(36).slice(-5);

      try {
        for (const item of items) {
          if (item.measuredValue === null || !includeStatuses.has(item.status)) {
            skippedCount += 1;
            continue;
          }

          let targetVar: { id: string; data_type: string } | undefined;
          if (input.variableId) {
            const explicit = varById.get(input.variableId)!;
            targetVar = { id: explicit.id, data_type: explicit.data_type };
          } else {
            const analyteLabel = item.analyteName?.trim() || 'Ölçüm Değeri';
            targetVar =
              varByKey.get(analyteLabel.toLowerCase()) ??
              varByKey.get(sanitizeVariableCode(analyteLabel, sortOrder + 1));

            if (!targetVar) {
              if (input.autoCreateVariable === false) {
                skippedCount += 1;
                continue;
              }
              sortOrder += 1;
              const varCode = sanitizeVariableCode(analyteLabel, sortOrder);
              const vIns = await client.query<{ id: string }>(
                `INSERT INTO public.dataset_variables (
                   lab_id, dataset_id, variable_code, name, data_type, unit, sort_order, created_by_user_id
                 ) VALUES ($1, $2, $3, $4, 'decimal', $5, $6, $7)
                 RETURNING id`,
                [
                  actor.labId,
                  ds.id,
                  varCode,
                  analyteLabel.slice(0, 180),
                  (item.unitSymbol ?? item.unitText ?? null)?.slice(0, 48) ?? null,
                  sortOrder,
                  actor.userId,
                ]
              );
              const newVarId = vIns.rows[0]!.id;
              targetVar = { id: newVarId, data_type: 'decimal' };
              varByKey.set(varCode, targetVar);
              varByKey.set(analyteLabel.toLowerCase(), targetVar);
              createdVariableIds.push(newVarId);
            }
          }

          const obsCode = `${wl.code}-${item.plateLabel ?? item.sequenceNo}-${batchStamp}`.slice(0, 64);
          const obsNoteParts = [
            `Çalışma Listesi: ${wl.code}`,
            item.plateLabel ? `Kuyu: ${item.plateLabel}` : null,
            `Rol: ${item.wellRole}`,
            `QC: ${item.qcFlag}`,
            item.notes,
          ].filter(Boolean);

          const obsIns = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_observations (
               lab_id, dataset_id, observation_code, experiment_id, sample_id,
               eln_entry_id, observed_at, observed_by_user_id, notes
             ) VALUES ($1, $2, $3, $4, $5, $6, now(), $7, $8)
             RETURNING id`,
            [
              actor.labId,
              ds.id,
              obsCode,
              ds.experiment_id,
              item.sampleId,
              ds.eln_entry_id,
              actor.userId,
              obsNoteParts.join(' | '),
            ]
          );
          const obsId = obsIns.rows[0]!.id;
          createdObservationIds.push(obsId);

          const isInt = targetVar.data_type === 'integer';
          const isText = targetVar.data_type === 'text' || targetVar.data_type === 'categorical';
          const measIns = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_measurements (
               lab_id, dataset_id, observation_id, variable_id, is_missing,
               value_integer, value_numeric, value_text, value_categorical,
               measured_by_user_id, notes, data_origin
             ) VALUES ($1, $2, $3, $4, false, $5, $6, $7, $8, $9, $10, 'system')
             RETURNING id`,
            [
              actor.labId,
              ds.id,
              obsId,
              targetVar.id,
              isInt ? Math.round(item.measuredValue) : null,
              !isInt && !isText ? item.measuredValue : null,
              targetVar.data_type === 'text' ? String(item.measuredValue) : null,
              targetVar.data_type === 'categorical' ? String(item.measuredValue) : null,
              actor.userId,
              `Çalışma listesi (${wl.code}) aktarımı`,
            ]
          );
          createdMeasurementIds.push(measIns.rows[0]!.id);
        }
      } catch (err) {
        handlePgError(err, 'Veri setine aktarım');
      }

      const nextStatus: WorklistStatus =
        input.approveWorklist || sig
          ? 'approved'
          : createdMeasurementIds.length > 0
            ? 'completed'
            : wl.status;

      await client.query(
        `UPDATE public.worklists SET status = $1 WHERE id = $2 AND lab_id = $3`,
        [nextStatus, worklistId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'worklist.committed_to_dataset',
        entityType: 'worklist',
        entityId: worklistId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          datasetId: ds.id,
          committedCount: createdMeasurementIds.length,
          skippedCount,
          createdVariableIds,
          signatureId: sig?.id ?? null,
        },
      });

      const worklist = await fetchWorklistSummaryInTx(client, actor.labId, worklistId);
      return {
        worklist,
        datasetId: ds.id,
        committedCount: createdMeasurementIds.length,
        skippedCount,
        createdObservationIds,
        createdMeasurementIds,
        createdVariableIds,
        signatureId: sig?.id ?? null,
      };
    }
  );
}
