import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import type {
  CreateSpatialCellObservationInput,
  CreateSpatialLayoutInput,
  RandomizeSpatialLayoutInput,
  SpatialCellItem,
  SpatialCellLatestObservation,
  SpatialDesignType,
  SpatialLayoutDetail,
  SpatialLayoutSummary,
  UpdateSpatialLayoutInput,
  UpsertSpatialCellInput,
} from './spatial-layouts.types.js';

export interface SpatialLayoutActor {
  userId: string;
  labId: string;
  sessionTokenHash: string;
  role: LabRole;
  ipAddress?: string | null;
}

const WRITE_ROLES = new Set<LabRole>([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
  'quality_manager',
]);

function assertSpatialWriteAllowed(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'EXPERIMENT_WRITE_FORBIDDEN',
      'Parsel/tezgâh haritası düzenleme veya gözlem ekleme yetkiniz bulunmamaktadır.'
    );
  }
}

function mapSpatialPgError(err: unknown): never {
  if (err instanceof AppError) {
    throw err;
  }
  if (err && typeof err === 'object' && 'code' in err) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    const msg = pgErr.message ?? '';
    if (msg.includes('SPATIAL_CELL_ROW_OUT_OF_BOUNDS') || msg.includes('SPATIAL_CELL_COL_OUT_OF_BOUNDS')) {
      throw new AppError(400, 'SPATIAL_CELL_OUT_OF_BOUNDS', 'Hücre satır veya sütun koordinatı harita boyutlarını aşıyor.');
    }
    if (msg.includes('SPATIAL_LAYOUT_SHRINK_OCCUPIED_CELLS')) {
      throw new AppError(409, 'SPATIAL_LAYOUT_SHRINK_CONFLICT', 'Mevcut hücrelerin bulunduğu satır/sütundan daha küçük boyuta daraltılamaz.');
    }
    if (msg.includes('SPATIAL_CELL_GROUP_EXPERIMENT_MISMATCH') || msg.includes('SPATIAL_CELL_REPLICATE_EXPERIMENT_MISMATCH')) {
      throw new AppError(400, 'SPATIAL_EXPERIMENT_MISMATCH', 'Seçilen deney grubu veya tekerrür bu deneye ait değil.');
    }
    if (msg.includes('SPATIAL_CELL_REPLICATE_GROUP_MISMATCH')) {
      throw new AppError(400, 'SPATIAL_REPLICATE_GROUP_MISMATCH', 'Seçilen tekerrür belirtilen deney grubuna ait değil.');
    }
    if (pgErr.code === '23505') {
      throw new AppError(409, 'SPATIAL_LAYOUT_CONFLICT', 'Bu laboratuvarda aynı harita kodu veya hücre pozisyonu zaten mevcut.');
    }
    if (pgErr.code === '23503') {
      throw new AppError(400, 'INVALID_SPATIAL_REFERENCE', 'İlişkilendirilen deney, konum, grup, numune veya bitki materyali bulunamadı.');
    }
    if (pgErr.code === '23514') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Girilen harita veya hücre değerleri geçersiz.');
    }
  }
  throw err;
}

/**
 * Deterministic 32-bit FNV-1a string hash -> Mulberry32 PRNG.
 * Zero external dependencies, reproducible across all JS runtimes.
 */
function hashSeedToUint32(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createMulberry32(seedInt: number): () => number {
  let state = seedInt >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

export interface RandomizedCellAssignment {
  rowIndex: number;
  colIndex: number;
  blockNumber: number;
  experimentGroupId: string;
}

export function generateDeterministicSpatialAssignments(params: {
  rows: number;
  cols: number;
  blockCount: number;
  designType: SpatialDesignType;
  groupIds: string[];
  seed: string;
}): RandomizedCellAssignment[] {
  const { rows, cols, designType, groupIds, seed } = params;
  if (groupIds.length === 0) {
    throw new AppError(400, 'NO_EXPERIMENT_GROUPS', 'Rastgeleleştirme için deneyde en az bir aktif deney grubu tanımlı olmalıdır.');
  }

  const rng = createMulberry32(hashSeedToUint32(seed));
  const assignments: RandomizedCellAssignment[] = [];

  if (designType === 'crd') {
    const total = rows * cols;
    const pool: string[] = [];
    for (let i = 0; i < total; i++) {
      pool.push(groupIds[i % groupIds.length]!);
    }
    shuffleInPlace(pool, rng);
    let idx = 0;
    for (let r = 1; r <= rows; r++) {
      for (let c = 1; c <= cols; c++) {
        assignments.push({
          rowIndex: r,
          colIndex: c,
          blockNumber: 1,
          experimentGroupId: pool[idx++]!,
        });
      }
    }
    return assignments;
  }

  if (designType === 'latin_square') {
    const k = groupIds.length;
    const rowOrder = shuffleInPlace(Array.from({ length: rows }, (_, i) => i), rng);
    const colOrder = shuffleInPlace(Array.from({ length: cols }, (_, i) => i), rng);
    const symOrder = shuffleInPlace([...groupIds], rng);
    for (let r = 1; r <= rows; r++) {
      for (let c = 1; c <= cols; c++) {
        const symIdx = (rowOrder[r - 1]! + colOrder[c - 1]!) % k;
        assignments.push({
          rowIndex: r,
          colIndex: c,
          blockNumber: r,
          experimentGroupId: symOrder[symIdx]!,
        });
      }
    }
    return assignments;
  }

  // RCBD (default) / split_plot / custom: balanced randomization inside each block.
  // Partition rows evenly into effectiveBlockCount blocks (defaults to rows when blockCount >= rows).
  const effectiveBlocks = Math.max(1, Math.min(params.blockCount || rows, rows));
  const coordsByBlock = new Map<number, Array<{ rowIndex: number; colIndex: number }>>();
  for (let r = 1; r <= rows; r++) {
    const blockNum = Math.min(effectiveBlocks, Math.floor(((r - 1) * effectiveBlocks) / rows) + 1);
    const list = coordsByBlock.get(blockNum) ?? [];
    for (let c = 1; c <= cols; c++) {
      list.push({ rowIndex: r, colIndex: c });
    }
    coordsByBlock.set(blockNum, list);
  }

  for (let b = 1; b <= effectiveBlocks; b++) {
    const blockCoords = coordsByBlock.get(b) ?? [];
    const blockPool: string[] = [];
    for (let i = 0; i < blockCoords.length; i++) {
      blockPool.push(groupIds[i % groupIds.length]!);
    }
    shuffleInPlace(blockPool, rng);
    for (let i = 0; i < blockCoords.length; i++) {
      const coord = blockCoords[i]!;
      assignments.push({
        rowIndex: coord.rowIndex,
        colIndex: coord.colIndex,
        blockNumber: b,
        experimentGroupId: blockPool[i]!,
      });
    }
  }

  return assignments;
}

async function assertExperimentExistsInLab(
  client: DbClient,
  experimentId: string,
  labId: string
): Promise<{ id: string; projectId: string; experimentCode: string }> {
  const res = await client.query<{ id: string; project_id: string; experiment_code: string }>(
    `SELECT id, project_id, experiment_code
     FROM public.experiments
     WHERE id = $1 AND lab_id = $2`,
    [experimentId, labId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'EXPERIMENT_NOT_FOUND', 'Deney bu laboratuvarda bulunamadı.');
  }
  return { id: row.id, projectId: row.project_id, experimentCode: row.experiment_code };
}

async function fetchLayoutSummaryByIdWithClient(
  client: DbClient,
  labId: string,
  experimentId: string,
  layoutId: string
): Promise<SpatialLayoutSummary | null> {
  const res = await client.query<SpatialLayoutSummary>(
    `SELECT l.id,
            l.experiment_id AS "experimentId",
            l.code,
            l.name,
            l.environment_type AS "environmentType",
            l.design_type AS "designType",
            l.rows,
            l.cols,
            l.block_count AS "blockCount",
            l.location_id AS "locationId",
            sl.location_code AS "locationCode",
            sl.name AS "locationName",
            l.randomization_seed AS "randomizationSeed",
            l.metadata,
            l.created_by AS "createdBy",
            u.full_name AS "createdByName",
            l.created_at::text AS "createdAt",
            l.updated_at::text AS "updatedAt",
            (l.rows * l.cols)::int AS "totalSlots",
            (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
              WHERE c.layout_id = l.id AND c.lab_id = l.lab_id
                AND (c.experiment_group_id IS NOT NULL OR c.sample_id IS NOT NULL OR c.plant_material_id IS NOT NULL OR c.status <> 'empty')) AS "assignedCellCount",
            (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
              WHERE c.layout_id = l.id AND c.lab_id = l.lab_id AND c.status = 'active') AS "activeCellCount",
            (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
              WHERE c.layout_id = l.id AND c.lab_id = l.lab_id AND c.status = 'harvested') AS "harvestedCellCount",
            (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
              WHERE c.layout_id = l.id AND c.lab_id = l.lab_id AND c.status = 'lost') AS "lostCellCount"
     FROM public.experiment_spatial_layouts l
     JOIN public.users u ON u.id = l.created_by
     LEFT JOIN public.storage_locations sl ON sl.id = l.location_id
     WHERE l.id = $1 AND l.experiment_id = $2 AND l.lab_id = $3`,
    [layoutId, experimentId, labId]
  );
  return res.rows[0] ?? null;
}

async function fetchLayoutDetailWithClient(
  client: DbClient,
  labId: string,
  experimentId: string,
  layoutId: string
): Promise<SpatialLayoutDetail | null> {
  const summary = await fetchLayoutSummaryByIdWithClient(client, labId, experimentId, layoutId);
  if (!summary) return null;

  const cellsRes = await client.query<Omit<SpatialCellItem, 'observationCount' | 'latestObservation'>>(
    `SELECT c.id,
            c.layout_id AS "layoutId",
            c.row_index AS "rowIndex",
            c.col_index AS "colIndex",
            c.cell_label AS "cellLabel",
            c.block_number AS "blockNumber",
            c.experiment_group_id AS "experimentGroupId",
            g.group_code AS "groupCode",
            g.name AS "groupName",
            g.group_type AS "groupType",
            g.treatment_name AS "treatmentName",
            c.experiment_replicate_id AS "experimentReplicateId",
            r.replicate_code AS "replicateCode",
            r.replicate_number AS "replicateNumber",
            c.sample_id AS "sampleId",
            s.sample_code AS "sampleCode",
            s.name AS "sampleName",
            c.plant_material_id AS "plantMaterialId",
            pm.material_code AS "plantMaterialCode",
            pm.name AS "plantMaterialName",
            c.status,
            c.notes,
            c.updated_by AS "updatedBy",
            u.full_name AS "updatedByName",
            c.updated_at::text AS "updatedAt"
     FROM public.experiment_spatial_cells c
     LEFT JOIN public.experiment_groups g ON g.id = c.experiment_group_id
     LEFT JOIN public.experiment_replicates r ON r.id = c.experiment_replicate_id
     LEFT JOIN public.samples s ON s.id = c.sample_id
     LEFT JOIN public.plant_materials pm ON pm.id = c.plant_material_id
     LEFT JOIN public.users u ON u.id = c.updated_by
     WHERE c.layout_id = $1 AND c.lab_id = $2
     ORDER BY c.row_index ASC, c.col_index ASC`,
    [layoutId, labId]
  );

  // Fetch experiment observations to attach per-cell observation count & latest observation summary
  const obsRes = await client.query<{
    id: string;
    experimentGroupId: string | null;
    experimentReplicateId: string | null;
    sampleId: string | null;
    plantMaterialId: string | null;
    variableKey: string;
    variableName: string;
    unit: string | null;
    dataType: SpatialCellLatestObservation['dataType'];
    isMissing: boolean;
    valueNumeric: number | null;
    valueInteger: number | null;
    valueText: string | null;
    valueBoolean: boolean | null;
    valueCategorical: string | null;
    observedAt: string;
    observedByName: string;
    notes: string | null;
  }>(
    `SELECT eo.id,
            eo.experiment_group_id AS "experimentGroupId",
            eo.experiment_replicate_id AS "experimentReplicateId",
            eo.sample_id AS "sampleId",
            eo.plant_material_id AS "plantMaterialId",
            eo.variable_key AS "variableKey",
            eo.variable_name AS "variableName",
            eo.unit,
            eo.data_type AS "dataType",
            eo.is_missing AS "isMissing",
            eo.value_numeric AS "valueNumeric",
            eo.value_integer AS "valueInteger",
            eo.value_text AS "valueText",
            eo.value_boolean AS "valueBoolean",
            eo.value_categorical AS "valueCategorical",
            eo.observed_at::text AS "observedAt",
            u.full_name AS "observedByName",
            eo.notes
     FROM public.experiment_observations eo
     JOIN public.users u ON u.id = eo.observed_by_user_id
     WHERE eo.lab_id = $1 AND eo.experiment_id = $2
     ORDER BY eo.observed_at DESC, eo.created_at DESC`,
    [labId, experimentId]
  );

  const cells: SpatialCellItem[] = cellsRes.rows.map((cell) => {
    const tag = `[cell:${cell.id}]`;
    const matching = obsRes.rows.filter((o) => {
      if (o.notes && o.notes.includes(tag)) return true;
      if (cell.experimentReplicateId && o.experimentReplicateId === cell.experimentReplicateId) return true;
      if (cell.sampleId && o.sampleId === cell.sampleId) return true;
      return false;
    });
    const latest = matching[0]
      ? {
          id: matching[0].id,
          variableKey: matching[0].variableKey,
          variableName: matching[0].variableName,
          unit: matching[0].unit,
          dataType: matching[0].dataType,
          isMissing: matching[0].isMissing,
          valueNumeric: matching[0].valueNumeric,
          valueInteger: matching[0].valueInteger,
          valueText: matching[0].valueText,
          valueBoolean: matching[0].valueBoolean,
          valueCategorical: matching[0].valueCategorical,
          observedAt: matching[0].observedAt,
          observedByName: matching[0].observedByName,
        }
      : null;

    return {
      ...cell,
      observationCount: matching.length,
      latestObservation: latest,
    };
  });

  return {
    ...summary,
    cells,
  };
}

export async function listAuthorizedSpatialLayouts(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string
): Promise<{ items: SpatialLayoutSummary[] }> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertExperimentExistsInLab(client, experimentId, actor.labId);
      const res = await client.query<SpatialLayoutSummary>(
        `SELECT l.id,
                l.experiment_id AS "experimentId",
                l.code,
                l.name,
                l.environment_type AS "environmentType",
                l.design_type AS "designType",
                l.rows,
                l.cols,
                l.block_count AS "blockCount",
                l.location_id AS "locationId",
                sl.location_code AS "locationCode",
                sl.name AS "locationName",
                l.randomization_seed AS "randomizationSeed",
                l.metadata,
                l.created_by AS "createdBy",
                u.full_name AS "createdByName",
                l.created_at::text AS "createdAt",
                l.updated_at::text AS "updatedAt",
                (l.rows * l.cols)::int AS "totalSlots",
                (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
                  WHERE c.layout_id = l.id AND c.lab_id = l.lab_id
                    AND (c.experiment_group_id IS NOT NULL OR c.sample_id IS NOT NULL OR c.plant_material_id IS NOT NULL OR c.status <> 'empty')) AS "assignedCellCount",
                (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
                  WHERE c.layout_id = l.id AND c.lab_id = l.lab_id AND c.status = 'active') AS "activeCellCount",
                (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
                  WHERE c.layout_id = l.id AND c.lab_id = l.lab_id AND c.status = 'harvested') AS "harvestedCellCount",
                (SELECT COUNT(*)::int FROM public.experiment_spatial_cells c
                  WHERE c.layout_id = l.id AND c.lab_id = l.lab_id AND c.status = 'lost') AS "lostCellCount"
         FROM public.experiment_spatial_layouts l
         JOIN public.users u ON u.id = l.created_by
         LEFT JOIN public.storage_locations sl ON sl.id = l.location_id
         WHERE l.lab_id = $1 AND l.experiment_id = $2
         ORDER BY l.created_at DESC`,
        [actor.labId, experimentId]
      );
      return { items: res.rows };
    }
  );
}

export async function getAuthorizedSpatialLayoutById(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  layoutId: string
): Promise<SpatialLayoutDetail> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const detail = await fetchLayoutDetailWithClient(client, actor.labId, experimentId, layoutId);
      if (!detail) {
        throw new AppError(404, 'SPATIAL_LAYOUT_NOT_FOUND', 'Parsel/tezgâh haritası bulunamadı.');
      }
      return detail;
    }
  );
}

export async function createAuthorizedSpatialLayout(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  input: CreateSpatialLayoutInput
): Promise<SpatialLayoutDetail> {
  assertSpatialWriteAllowed(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        await assertExperimentExistsInLab(client, experimentId, actor.labId);
        const designType = input.designType ?? 'rcbd';
        const blockCount = input.blockCount ?? (designType === 'rcbd' ? input.rows : 1);

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.experiment_spatial_layouts (
             lab_id, experiment_id, code, name, environment_type, design_type,
             rows, cols, block_count, location_id, randomization_seed, metadata, created_by
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12::jsonb, $13
           )
           RETURNING id`,
          [
            actor.labId,
            experimentId,
            input.code.trim(),
            input.name.trim(),
            input.environmentType ?? 'greenhouse_bench',
            designType,
            input.rows,
            input.cols,
            blockCount,
            input.locationId || null,
            input.randomizationSeed?.trim() || null,
            JSON.stringify(input.metadata ?? {}),
            actor.userId,
          ]
        );
        const layoutId = ins.rows[0]!.id;

        if (input.initializeCells !== false) {
          const effectiveBlocks = Math.max(1, Math.min(blockCount, input.rows));
          for (let r = 1; r <= input.rows; r++) {
            const blockNum =
              designType === 'crd'
                ? 1
                : Math.min(effectiveBlocks, Math.floor(((r - 1) * effectiveBlocks) / input.rows) + 1);
            for (let c = 1; c <= input.cols; c++) {
              await client.query(
                `INSERT INTO public.experiment_spatial_cells (
                   lab_id, layout_id, row_index, col_index, cell_label, block_number, status, updated_by
                 ) VALUES ($1, $2, $3, $4, '', $5, 'empty', $6)`,
                [actor.labId, layoutId, r, c, blockNum, actor.userId]
              );
            }
          }
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'experiment_spatial_layout.created',
          entityType: 'experiment_spatial_layout',
          entityId: layoutId,
          ipAddress: actor.ipAddress,
          metadata: {
            experimentId,
            code: input.code.trim(),
            environmentType: input.environmentType ?? 'greenhouse_bench',
            designType,
            rows: input.rows,
            cols: input.cols,
          },
        });

        return (await fetchLayoutDetailWithClient(client, actor.labId, experimentId, layoutId))!;
      } catch (err) {
        mapSpatialPgError(err);
      }
    }
  );
}

export async function updateAuthorizedSpatialLayout(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  layoutId: string,
  input: UpdateSpatialLayoutInput
): Promise<SpatialLayoutDetail> {
  assertSpatialWriteAllowed(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const sets: string[] = ['updated_at = pg_catalog.clock_timestamp()'];
        const params: unknown[] = [layoutId, experimentId, actor.labId];

        if (input.code !== undefined) { params.push(input.code.trim()); sets.push(`code = $${params.length}`); }
        if (input.name !== undefined) { params.push(input.name.trim()); sets.push(`name = $${params.length}`); }
        if (input.environmentType !== undefined) { params.push(input.environmentType); sets.push(`environment_type = $${params.length}`); }
        if (input.designType !== undefined) { params.push(input.designType); sets.push(`design_type = $${params.length}`); }
        if (input.rows !== undefined) { params.push(input.rows); sets.push(`rows = $${params.length}`); }
        if (input.cols !== undefined) { params.push(input.cols); sets.push(`cols = $${params.length}`); }
        if (input.blockCount !== undefined) { params.push(input.blockCount); sets.push(`block_count = $${params.length}`); }
        if (input.locationId !== undefined) { params.push(input.locationId || null); sets.push(`location_id = $${params.length}`); }
        if (input.randomizationSeed !== undefined) { params.push(input.randomizationSeed?.trim() || null); sets.push(`randomization_seed = $${params.length}`); }
        if (input.metadata !== undefined) { params.push(JSON.stringify(input.metadata)); sets.push(`metadata = $${params.length}::jsonb`); }

        const upd = await client.query<{ id: string }>(
          `UPDATE public.experiment_spatial_layouts
           SET ${sets.join(', ')}
           WHERE id = $1 AND experiment_id = $2 AND lab_id = $3
           RETURNING id`,
          params
        );
        if (!upd.rows[0]) {
          throw new AppError(404, 'SPATIAL_LAYOUT_NOT_FOUND', 'Parsel/tezgâh haritası bulunamadı.');
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'experiment_spatial_layout.updated',
          entityType: 'experiment_spatial_layout',
          entityId: layoutId,
          ipAddress: actor.ipAddress,
          metadata: { experimentId, updatedFields: Object.keys(input) },
        });

        return (await fetchLayoutDetailWithClient(client, actor.labId, experimentId, layoutId))!;
      } catch (err) {
        mapSpatialPgError(err);
      }
    }
  );
}

export async function deleteAuthorizedSpatialLayout(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  layoutId: string
): Promise<{ deletedId: string; code: string }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_SPATIAL_LAYOUT_DELETE',
      'Parsel/tezgâh haritasını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const layout = await fetchLayoutSummaryByIdWithClient(client, actor.labId, experimentId, layoutId);
        if (!layout) {
          throw new AppError(404, 'SPATIAL_LAYOUT_NOT_FOUND', 'Parsel/tezgâh haritası bulunamadı.');
        }

        await client.query(
          `DELETE FROM public.experiment_spatial_cells WHERE layout_id = $1 AND lab_id = $2`,
          [layoutId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.experiment_spatial_layouts WHERE id = $1 AND experiment_id = $2 AND lab_id = $3`,
          [layoutId, experimentId, actor.labId]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'experiment_spatial_layout.deleted',
          entityType: 'experiment_spatial_layout',
          entityId: layoutId,
          ipAddress: actor.ipAddress,
          metadata: { experimentId, code: layout.code, name: layout.name },
        });

        return { deletedId: layoutId, code: layout.code };
      } catch (err) {
        mapSpatialPgError(err);
      }
    }
  );
}

export async function upsertAuthorizedSpatialCells(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  layoutId: string,
  cells: UpsertSpatialCellInput[]
): Promise<SpatialLayoutDetail> {
  assertSpatialWriteAllowed(actor.role);
  if (cells.length === 0) {
    throw new AppError(400, 'EMPTY_CELLS_BATCH', 'Güncellenecek en az bir hücre gönderilmelidir.');
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const layout = await fetchLayoutSummaryByIdWithClient(client, actor.labId, experimentId, layoutId);
        if (!layout) {
          throw new AppError(404, 'SPATIAL_LAYOUT_NOT_FOUND', 'Parsel/tezgâh haritası bulunamadı.');
        }

        for (const cell of cells) {
          await client.query(
            `INSERT INTO public.experiment_spatial_cells (
               lab_id, layout_id, row_index, col_index, cell_label, block_number,
               experiment_group_id, experiment_replicate_id, sample_id, plant_material_id,
               status, notes, updated_by
             ) VALUES (
               $1, $2, $3, $4, COALESCE($5, ''), $6,
               $7, $8, $9, $10,
               COALESCE($11, 'empty'), $12, $13
             )
             ON CONFLICT (layout_id, row_index, col_index)
             DO UPDATE SET
               cell_label = CASE WHEN $5 IS NOT NULL AND pg_catalog.btrim($5) <> '' THEN pg_catalog.btrim($5) ELSE public.experiment_spatial_cells.cell_label END,
               block_number = CASE WHEN $14::boolean THEN $6 ELSE public.experiment_spatial_cells.block_number END,
               experiment_group_id = CASE WHEN $15::boolean THEN $7 ELSE public.experiment_spatial_cells.experiment_group_id END,
               experiment_replicate_id = CASE WHEN $16::boolean THEN $8 ELSE public.experiment_spatial_cells.experiment_replicate_id END,
               sample_id = CASE WHEN $17::boolean THEN $9 ELSE public.experiment_spatial_cells.sample_id END,
               plant_material_id = CASE WHEN $18::boolean THEN $10 ELSE public.experiment_spatial_cells.plant_material_id END,
               status = CASE WHEN $19::boolean THEN $11 ELSE public.experiment_spatial_cells.status END,
               notes = CASE WHEN $20::boolean THEN $12 ELSE public.experiment_spatial_cells.notes END,
               updated_by = $13,
               updated_at = pg_catalog.clock_timestamp()`,
            [
              actor.labId,
              layoutId,
              cell.rowIndex,
              cell.colIndex,
              cell.cellLabel ?? null,
              cell.blockNumber ?? null,
              cell.experimentGroupId ?? null,
              cell.experimentReplicateId ?? null,
              cell.sampleId ?? null,
              cell.plantMaterialId ?? null,
              cell.status ?? null,
              cell.notes ?? null,
              actor.userId,
              cell.blockNumber !== undefined,
              cell.experimentGroupId !== undefined,
              cell.experimentReplicateId !== undefined,
              cell.sampleId !== undefined,
              cell.plantMaterialId !== undefined,
              cell.status !== undefined,
              cell.notes !== undefined,
            ]
          );
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'experiment_spatial_cells.updated',
          entityType: 'experiment_spatial_layout',
          entityId: layoutId,
          ipAddress: actor.ipAddress,
          metadata: {
            experimentId,
            updatedCellCount: cells.length,
            coordinates: cells.slice(0, 20).map((c) => `${c.rowIndex}:${c.colIndex}`),
          },
        });

        return (await fetchLayoutDetailWithClient(client, actor.labId, experimentId, layoutId))!;
      } catch (err) {
        mapSpatialPgError(err);
      }
    }
  );
}

export async function randomizeAuthorizedSpatialLayout(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  layoutId: string,
  input?: RandomizeSpatialLayoutInput
): Promise<SpatialLayoutDetail> {
  assertSpatialWriteAllowed(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const layout = await fetchLayoutSummaryByIdWithClient(client, actor.labId, experimentId, layoutId);
        if (!layout) {
          throw new AppError(404, 'SPATIAL_LAYOUT_NOT_FOUND', 'Parsel/tezgâh haritası bulunamadı.');
        }

        const groupsRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.experiment_groups
           WHERE experiment_id = $1 AND lab_id = $2 AND is_active = true
           ORDER BY display_order ASC, group_code ASC`,
          [experimentId, actor.labId]
        );
        const availableGroupIds = groupsRes.rows.map((r) => r.id);
        const targetGroupIds =
          input?.groupIds && input.groupIds.length > 0
            ? input.groupIds.filter((gid) => availableGroupIds.includes(gid))
            : availableGroupIds;

        if (targetGroupIds.length === 0) {
          throw new AppError(
            400,
            'NO_EXPERIMENT_GROUPS',
            'Rastgeleleştirme için bu deneyde en az bir aktif deney grubu bulunmalıdır.'
          );
        }

        const designType: SpatialDesignType = input?.designType ?? layout.designType;
        const effectiveBlockCount =
          input?.blockCount ?? (designType === 'crd' ? 1 : layout.blockCount || layout.rows);
        const effectiveSeed =
          input?.seed?.trim() || `${layout.code}-${designType}-${Date.now()}`;

        const assignments = generateDeterministicSpatialAssignments({
          rows: layout.rows,
          cols: layout.cols,
          blockCount: effectiveBlockCount,
          designType,
          groupIds: targetGroupIds,
          seed: effectiveSeed,
        });

        await client.query(
          `UPDATE public.experiment_spatial_layouts
           SET design_type = $4,
               block_count = $5,
               randomization_seed = $6,
               updated_at = pg_catalog.clock_timestamp()
           WHERE id = $1 AND experiment_id = $2 AND lab_id = $3`,
          [layoutId, experimentId, actor.labId, designType, effectiveBlockCount, effectiveSeed]
        );

        const preserveStatus = input?.preserveNonEmptyStatus !== false;
        for (const a of assignments) {
          await client.query(
            `INSERT INTO public.experiment_spatial_cells (
               lab_id, layout_id, row_index, col_index, cell_label, block_number,
               experiment_group_id, status, updated_by
             ) VALUES ($1, $2, $3, $4, '', $5, $6, 'planted', $7)
             ON CONFLICT (layout_id, row_index, col_index)
             DO UPDATE SET
               block_number = $5,
               experiment_group_id = $6,
               experiment_replicate_id = NULL,
               status = CASE
                 WHEN $8::boolean AND public.experiment_spatial_cells.status <> 'empty'
                   THEN public.experiment_spatial_cells.status
                 ELSE 'planted'
               END,
               updated_by = $7,
               updated_at = pg_catalog.clock_timestamp()`,
            [
              actor.labId,
              layoutId,
              a.rowIndex,
              a.colIndex,
              a.blockNumber,
              a.experimentGroupId,
              actor.userId,
              preserveStatus,
            ]
          );
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'experiment_spatial_layout.randomized',
          entityType: 'experiment_spatial_layout',
          entityId: layoutId,
          ipAddress: actor.ipAddress,
          metadata: {
            experimentId,
            designType,
            blockCount: effectiveBlockCount,
            seed: effectiveSeed,
            groupCount: targetGroupIds.length,
            assignedCells: assignments.length,
          },
        });

        return (await fetchLayoutDetailWithClient(client, actor.labId, experimentId, layoutId))!;
      } catch (err) {
        mapSpatialPgError(err);
      }
    }
  );
}

export async function recordAuthorizedSpatialCellObservation(
  pool: DbPool,
  actor: SpatialLayoutActor,
  experimentId: string,
  layoutId: string,
  cellId: string,
  input: CreateSpatialCellObservationInput
): Promise<{
  observation: SpatialCellLatestObservation & {
    experimentId: string;
    experimentGroupId: string | null;
    experimentReplicateId: string | null;
    sampleId: string | null;
    plantMaterialId: string | null;
    validityStatus: string;
    notes: string | null;
  };
  cellId: string;
  cellLabel: string;
}> {
  assertSpatialWriteAllowed(actor.role);

  const isMissing = Boolean(input.isMissing);
  if (isMissing) {
    if (
      input.valueNumeric != null ||
      input.valueInteger != null ||
      input.valueText != null ||
      input.valueBoolean != null ||
      input.valueCategorical != null
    ) {
      throw new AppError(
        400,
        'INVALID_MISSING_OBSERVATION',
        'Eksik veri işaretlenen gözlemde değer alanı boş olmalıdır.'
      );
    }
  } else {
    if (input.dataType === 'numeric' && (input.valueNumeric === null || input.valueNumeric === undefined)) {
      throw new AppError(400, 'MISSING_NUMERIC_VALUE', 'Sayısal gözlem için değer zorunludur.');
    }
    if (input.dataType === 'integer' && (input.valueInteger === null || input.valueInteger === undefined)) {
      throw new AppError(400, 'MISSING_INTEGER_VALUE', 'Tamsayı gözlem için değer zorunludur.');
    }
    if (input.dataType === 'text' && (!input.valueText || !input.valueText.trim())) {
      throw new AppError(400, 'MISSING_TEXT_VALUE', 'Metin gözlem için değer zorunludur.');
    }
    if (input.dataType === 'categorical' && (!input.valueCategorical || !input.valueCategorical.trim())) {
      throw new AppError(400, 'MISSING_CATEGORICAL_VALUE', 'Kategorik gözlem için değer zorunludur.');
    }
    if (input.dataType === 'boolean' && typeof input.valueBoolean !== 'boolean') {
      throw new AppError(400, 'MISSING_BOOLEAN_VALUE', 'Mantıksal gözlem için değer zorunludur.');
    }
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const cellRes = await client.query<{
          id: string;
          cell_label: string;
          layout_code: string;
          experiment_group_id: string | null;
          experiment_replicate_id: string | null;
          sample_id: string | null;
          plant_material_id: string | null;
        }>(
          `SELECT c.id, c.cell_label, l.code AS layout_code,
                  c.experiment_group_id, c.experiment_replicate_id,
                  c.sample_id, c.plant_material_id
           FROM public.experiment_spatial_cells c
           JOIN public.experiment_spatial_layouts l ON l.id = c.layout_id
           WHERE c.id = $1 AND c.layout_id = $2 AND l.experiment_id = $3 AND c.lab_id = $4`,
          [cellId, layoutId, experimentId, actor.labId]
        );
        const cell = cellRes.rows[0];
        if (!cell) {
          throw new AppError(404, 'SPATIAL_CELL_NOT_FOUND', 'Seçilen harita hücresi bulunamadı.');
        }

        const cellTag = `[cell:${cell.id}]`;
        const baseNotes = input.notes?.trim()
          ? `${input.notes.trim()} (${cell.layout_code}/${cell.cell_label}) ${cellTag}`
          : `Parsel ${cell.layout_code}/${cell.cell_label} ${cellTag}`;

        const insRes = await client.query<{ id: string }>(
          `INSERT INTO public.experiment_observations (
             lab_id, experiment_id, experiment_group_id, experiment_replicate_id,
             sample_id, plant_material_id, observed_at, observed_by_user_id,
             variable_key, variable_name, unit, data_type, is_missing,
             value_numeric, value_integer, value_text, value_boolean, value_categorical,
             validity_status, notes
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, COALESCE($7::timestamptz, now()), $8,
             $9, $10, $11, $12, $13,
             $14, $15, $16, $17, $18,
             $19, $20
           )
           RETURNING id`,
          [
            actor.labId,
            experimentId,
            cell.experiment_group_id,
            cell.experiment_replicate_id,
            cell.sample_id,
            cell.plant_material_id,
            input.observedAt ?? null,
            actor.userId,
            input.variableKey.trim(),
            input.variableName.trim(),
            input.unit?.trim() || null,
            input.dataType,
            isMissing,
            isMissing ? null : input.valueNumeric ?? null,
            isMissing ? null : input.valueInteger ?? null,
            isMissing ? null : input.valueText?.trim() ?? null,
            isMissing ? null : input.valueBoolean ?? null,
            isMissing ? null : input.valueCategorical?.trim() ?? null,
            input.validityStatus ?? 'valid',
            baseNotes,
          ]
        );

        const obsId = insRes.rows[0]!.id;

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'experiment_observation.created',
          entityType: 'experiment_observation',
          entityId: obsId,
          ipAddress: actor.ipAddress,
          metadata: {
            source: 'spatial_layout_cell',
            experimentId,
            layoutId,
            cellId: cell.id,
            cellLabel: cell.cell_label,
            variableKey: input.variableKey.trim(),
            isMissing,
            valueNumeric: input.valueNumeric ?? null,
          },
        });

        const obsFetch = await client.query<{
          id: string;
          experimentId: string;
          experimentGroupId: string | null;
          experimentReplicateId: string | null;
          sampleId: string | null;
          plantMaterialId: string | null;
          variableKey: string;
          variableName: string;
          unit: string | null;
          dataType: SpatialCellLatestObservation['dataType'];
          isMissing: boolean;
          valueNumeric: number | null;
          valueInteger: number | null;
          valueText: string | null;
          valueBoolean: boolean | null;
          valueCategorical: string | null;
          validityStatus: string;
          notes: string | null;
          observedAt: string;
          observedByName: string;
        }>(
          `SELECT eo.id,
                  eo.experiment_id AS "experimentId",
                  eo.experiment_group_id AS "experimentGroupId",
                  eo.experiment_replicate_id AS "experimentReplicateId",
                  eo.sample_id AS "sampleId",
                  eo.plant_material_id AS "plantMaterialId",
                  eo.variable_key AS "variableKey",
                  eo.variable_name AS "variableName",
                  eo.unit,
                  eo.data_type AS "dataType",
                  eo.is_missing AS "isMissing",
                  eo.value_numeric AS "valueNumeric",
                  eo.value_integer AS "valueInteger",
                  eo.value_text AS "valueText",
                  eo.value_boolean AS "valueBoolean",
                  eo.value_categorical AS "valueCategorical",
                  eo.validity_status AS "validityStatus",
                  eo.notes,
                  eo.observed_at::text AS "observedAt",
                  u.full_name AS "observedByName"
           FROM public.experiment_observations eo
           JOIN public.users u ON u.id = eo.observed_by_user_id
           WHERE eo.id = $1`,
          [obsId]
        );

        return {
          observation: obsFetch.rows[0]!,
          cellId: cell.id,
          cellLabel: cell.cell_label,
        };
      } catch (err) {
        mapSpatialPgError(err);
      }
    }
  );
}
