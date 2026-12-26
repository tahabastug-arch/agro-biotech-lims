import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbClient, DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import {
  assignTargetsToNextAvailableSlotsWithClient,
  formatSlotLabel,
} from '../inventory/storage-containers.service.js';
import type {
  StorageLabelScheme,
  StorageSlotAssignmentItem,
} from '../inventory/storage-containers.types.js';
import type { LabRole } from '../labs/labs.types.js';
import {
  assertWriteRoleAllowed,
  fetchSampleDetailByIdWithClient,
  isPgUniqueViolation,
  verifyProjectWriteAccess,
  verifyResponsibleResearcherInLab,
} from './samples.service.js';
import type {
  AliquotSampleInput,
  AliquotSampleResult,
  CreateSampleRelationshipInput,
  PoolSamplesInput,
  PoolSamplesResult,
  SampleItem,
  SampleLineageEdge,
  SampleLineageNode,
  SampleLineageResponse,
  SampleRelationshipItem,
  SampleRelationshipType,
  SampleStatus,
  SampleStoragePlacementItem,
} from './samples.types.js';

const RELATIONSHIP_CODE_SUFFIX: Record<
  Exclude<SampleRelationshipType, 'pool_input'>,
  string
> = {
  aliquot: 'ALQ',
  dilution: 'DIL',
  extract: 'EXT',
  split: 'SPL',
};

const RELATIONSHIP_NAME_SUFFIX: Record<
  Exclude<SampleRelationshipType, 'pool_input'>,
  string
> = {
  aliquot: 'Alikot',
  dilution: 'Seyreltme',
  extract: 'Ekstre',
  split: 'Bölünmüş',
};

interface SampleRelationshipRow {
  id: string;
  lab_id: string;
  parent_sample_id: string;
  parent_sample_code: string;
  parent_sample_name: string;
  child_sample_id: string;
  child_sample_code: string;
  child_sample_name: string;
  relationship_type: SampleRelationshipType;
  ratio_or_volume: string | null;
  notes: string | null;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapRelationshipRow(row: SampleRelationshipRow): SampleRelationshipItem {
  return {
    id: row.id,
    labId: row.lab_id,
    parentSampleId: row.parent_sample_id,
    parentSampleCode: row.parent_sample_code,
    parentSampleName: row.parent_sample_name,
    childSampleId: row.child_sample_id,
    childSampleCode: row.child_sample_code,
    childSampleName: row.child_sample_name,
    relationshipType: row.relationship_type,
    ratioOrVolume: row.ratio_or_volume,
    notes: row.notes,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
  };
}

function mapLineagePgError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  const pgErr = error as { code?: string; constraint?: string; message?: string };
  const msg = pgErr?.message ?? '';

  if (msg.includes('SAMPLE_LINEAGE_CYCLE')) {
    throw new AppError(
      409,
      'SAMPLE_LINEAGE_CYCLE',
      'Döngüsel numune soy ağacı ilişkisi oluşturulamaz.'
    );
  }
  if (msg.includes('INVALID_SAMPLE_UNIT_SCOPE')) {
    throw new AppError(
      400,
      'INVALID_SAMPLE_UNIT',
      'Seçilen ölçü birimi aktif laboratuvar için geçerli değil.'
    );
  }
  if (pgErr?.code === '23505') {
    if (pgErr.constraint === 'uq_sample_rel_unique_edge') {
      throw new AppError(
        409,
        'SAMPLE_RELATIONSHIP_EXISTS',
        'Bu iki numune arasında aynı türde soy ağacı ilişkisi zaten mevcut.'
      );
    }
    throw new AppError(
      409,
      'SAMPLE_CODE_CONFLICT',
      'Oluşturulmak istenen numune kodu aktif laboratuvarda zaten kayıtlı.'
    );
  }
  if (pgErr?.code === '23503') {
    throw new AppError(
      400,
      'INVALID_SAMPLE_REFERENCE',
      'Geçersiz numune, birim, proje veya konteyner referansı.'
    );
  }

  throw error;
}

export async function loadStoragePlacementsForSamples(
  client: DbClient,
  sampleIds: string[],
  labId: string
): Promise<Map<string, SampleStoragePlacementItem[]>> {
  const map = new Map<string, SampleStoragePlacementItem[]>();
  if (sampleIds.length === 0) {
    return map;
  }

  const res = await client.query<{
    assignment_id: string;
    sample_id: string;
    container_id: string;
    container_code: string;
    container_name: string;
    container_type: string;
    cols: number;
    label_scheme: StorageLabelScheme;
    location_name: string | null;
    row_index: number;
    col_index: number;
    assigned_at: Date | string;
  }>(
    `SELECT
       ssa.id AS assignment_id,
       ssa.target_id AS sample_id,
       sc.id AS container_id,
       sc.code AS container_code,
       sc.name AS container_name,
       sc.container_type,
       sc.cols,
       sc.label_scheme,
       sl.name AS location_name,
       ssa.row_index,
       ssa.col_index,
       ssa.assigned_at
     FROM public.storage_slot_assignments ssa
     JOIN public.storage_containers sc
       ON sc.id = ssa.container_id
      AND sc.lab_id = ssa.lab_id
     LEFT JOIN public.storage_locations sl
       ON sl.id = sc.location_id
      AND sl.lab_id = sc.lab_id
     WHERE ssa.lab_id = $1
       AND ssa.target_type = 'sample'
       AND ssa.target_id = ANY($2::uuid[])
       AND ssa.removed_at IS NULL
     ORDER BY ssa.assigned_at DESC`,
    [labId, sampleIds]
  );

  for (const row of res.rows) {
    const item: SampleStoragePlacementItem = {
      assignmentId: row.assignment_id,
      containerId: row.container_id,
      containerCode: row.container_code,
      containerName: row.container_name,
      containerType: row.container_type,
      locationName: row.location_name,
      rowIndex: row.row_index,
      colIndex: row.col_index,
      slotLabel: formatSlotLabel(
        row.row_index,
        row.col_index,
        row.cols,
        row.label_scheme
      ),
      assignedAt: toIso(row.assigned_at),
    };
    const list = map.get(row.sample_id);
    if (list) {
      list.push(item);
    } else {
      map.set(row.sample_id, [item]);
    }
  }

  return map;
}

const RELATIONSHIP_SELECT_SQL = `
  SELECT
    r.id,
    r.lab_id,
    r.parent_sample_id,
    p.sample_code AS parent_sample_code,
    p.name AS parent_sample_name,
    r.child_sample_id,
    c.sample_code AS child_sample_code,
    c.name AS child_sample_name,
    r.relationship_type,
    r.ratio_or_volume,
    r.notes,
    r.created_by_user_id,
    u.full_name AS created_by_name,
    r.created_at
  FROM public.sample_relationships r
  JOIN public.samples p
    ON p.id = r.parent_sample_id
   AND p.lab_id = r.lab_id
  JOIN public.samples c
    ON c.id = r.child_sample_id
   AND c.lab_id = r.lab_id
  JOIN public.users u
    ON u.id = r.created_by_user_id
`;

async function findNextCodeSequenceStart(
  client: DbClient,
  labId: string,
  basePrefix: string
): Promise<number> {
  const escaped = basePrefix.replace(/[%_\\]/g, '\\$&');
  const res = await client.query<{ sample_code: string }>(
    `SELECT sample_code
     FROM public.samples
     WHERE lab_id = $1
       AND pg_catalog.upper(sample_code) LIKE $2 ESCAPE '\\'`,
    [labId, `${escaped.toUpperCase()}-%`]
  );
  let maxSeq = 0;
  const regex = new RegExp(`^${basePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`, 'i');
  for (const row of res.rows) {
    const m = regex.exec(row.sample_code);
    if (m && m[1]) {
      const parsed = Number.parseInt(m[1], 10);
      if (Number.isFinite(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
  }
  return maxSeq + 1;
}

export async function aliquotAuthorizedSample(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    sampleId: string;
    ipAddress?: string | null | undefined;
    input: AliquotSampleInput;
  }
): Promise<AliquotSampleResult> {
  assertWriteRoleAllowed(params.userRole);

  const count = params.input.count;
  const relationshipType = params.input.relationshipType ?? 'aliquot';

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: params.sessionTokenHash,
        userId: params.userId,
        labId: params.labId,
      },
      async (client) => {
        const parentRes = await client.query<{
          id: string;
          sample_code: string;
          name: string;
          sample_type: string;
          project_id: string | null;
          activity_id: string | null;
          scope_type: string;
          source: string | null;
          organism_species: string | null;
          genotype_cultivar: string | null;
          material_type: string | null;
          collection_date: string | null;
          responsible_researcher_id: string;
          status: SampleStatus;
          storage_condition: string | null;
          storage_location: string | null;
          quantity: string | null;
          unit_id: string | null;
        }>(
          `SELECT
             id,
             sample_code,
             name,
             sample_type,
             project_id,
             activity_id,
             scope_type,
             source,
             organism_species,
             genotype_cultivar,
             material_type,
             collection_date::text AS collection_date,
             responsible_researcher_id,
             status,
             storage_condition,
             storage_location,
             quantity::text AS quantity,
             unit_id
           FROM public.samples
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [params.sampleId, params.labId]
        );

        const parent = parentRes.rows[0];
        if (!parent) {
          throw new AppError(
            404,
            'SAMPLE_NOT_FOUND',
            'Ana numune bulunamadı veya bu numune üzerinde işlem yetkiniz yok.'
          );
        }
        if (parent.status === 'archived') {
          throw new AppError(
            409,
            'SAMPLE_ARCHIVED_READONLY',
            'Arşivlenmiş numuneden alikot üretilemez.'
          );
        }

        if (parent.project_id) {
          await verifyProjectWriteAccess(client, parent.project_id, params.labId);
        }

        const responsibleResearcherId =
          params.input.responsibleResearcherId ?? parent.responsible_researcher_id;
        if (responsibleResearcherId !== parent.responsible_researcher_id) {
          await verifyResponsibleResearcherInLab(
            client,
            responsibleResearcherId,
            params.labId
          );
        }

        const quantityPerAliquot =
          params.input.quantityPerAliquot !== undefined
            ? params.input.quantityPerAliquot
            : null;
        const unitId =
          params.input.unitId !== undefined ? params.input.unitId : parent.unit_id;

        if (
          params.input.deductFromParent &&
          quantityPerAliquot !== null &&
          quantityPerAliquot > 0 &&
          parent.quantity !== null
        ) {
          const parentQty = Number(parent.quantity);
          const totalNeeded = quantityPerAliquot * count;
          if (parentQty < totalNeeded) {
            throw new AppError(
              409,
              'INSUFFICIENT_SAMPLE_QUANTITY',
              `Ana numune miktarı (${parentQty}) talep edilen toplam alikot miktarından (${totalNeeded}) az.`
            );
          }
          const remaining = Math.max(0, Number((parentQty - totalNeeded).toFixed(6)));
          const nextParentStatus: SampleStatus =
            remaining === 0 ? 'depleted' : parent.status;
          await client.query(
            `UPDATE public.samples
             SET quantity = $1, status = $2
             WHERE id = $3 AND lab_id = $4`,
            [remaining, nextParentStatus, parent.id, params.labId]
          );
        }

        const rawCodePrefix = (
          params.input.codePrefix?.trim() ||
          `${parent.sample_code}-${RELATIONSHIP_CODE_SUFFIX[relationshipType]}`
        )
          .toUpperCase()
          .slice(0, 56);

        const nextSeqStart = await findNextCodeSequenceStart(
          client,
          params.labId,
          rawCodePrefix
        );

        const childSampleType = (
          params.input.sampleType?.trim().toLowerCase() || parent.sample_type
        );
        const childNamePrefix =
          params.input.namePrefix?.trim() ||
          `${parent.name} (${RELATIONSHIP_NAME_SUFFIX[relationshipType]})`;
        const childStorageCondition =
          params.input.storageCondition !== undefined
            ? params.input.storageCondition?.trim() || null
            : parent.storage_condition;
        const defaultChildStatus: Exclude<SampleStatus, 'archived'> =
          params.input.status ??
          (params.input.autoPlaceContainerId ? 'stored' : 'registered');
        const childScopeType =
          parent.scope_type === 'legacy_unassigned'
            ? 'lab_unassigned'
            : parent.scope_type;

        const createdIds: string[] = [];
        const createdRelIds: string[] = [];

        for (let i = 0; i < count; i++) {
          const seqNum = nextSeqStart + i;
          const padded = String(seqNum).padStart(2, '0');
          const childCode = `${rawCodePrefix}-${padded}`.slice(0, 64);
          const childName = `${childNamePrefix} #${padded}`.slice(0, 200);

          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.samples (
               lab_id,
               project_id,
               activity_id,
               scope_type,
               sample_code,
               name,
               sample_type,
               source,
               organism_species,
               genotype_cultivar,
               material_type,
               collection_date,
               responsible_researcher_id,
               status,
               storage_condition,
               storage_location,
               description,
               notes,
               metadata,
               quantity,
               unit_id,
               parent_sample_id,
               created_by_user_id
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::date,
               $13, $14, $15, $16, $17, $18, $19::jsonb, $20, $21, $22, $23
             )
             RETURNING id`,
            [
              params.labId,
              parent.project_id,
              parent.activity_id,
              childScopeType,
              childCode,
              childName,
              childSampleType,
              parent.source,
              parent.organism_species,
              parent.genotype_cultivar,
              parent.material_type,
              parent.collection_date,
              responsibleResearcherId,
              defaultChildStatus,
              childStorageCondition,
              params.input.storageLocation?.trim() || parent.storage_location,
              null,
              params.input.notes?.trim() || null,
              JSON.stringify({
                derivedFromSampleCode: parent.sample_code,
                derivationType: relationshipType,
                ...(params.input.ratioOrVolume
                  ? { ratioOrVolume: params.input.ratioOrVolume }
                  : {}),
              }),
              quantityPerAliquot,
              unitId,
              parent.id,
              params.userId,
            ]
          );

          const childId = ins.rows[0]!.id;
          createdIds.push(childId);

          const relIns = await client.query<{ id: string }>(
            `INSERT INTO public.sample_relationships (
               lab_id,
               parent_sample_id,
               child_sample_id,
               relationship_type,
               ratio_or_volume,
               notes,
               created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [
              params.labId,
              parent.id,
              childId,
              relationshipType,
              params.input.ratioOrVolume?.trim() || null,
              params.input.notes?.trim() || null,
              params.userId,
            ]
          );
          createdRelIds.push(relIns.rows[0]!.id);
        }

        let placements: StorageSlotAssignmentItem[] = [];
        if (params.input.autoPlaceContainerId) {
          const placed = await assignTargetsToNextAvailableSlotsWithClient(client, {
            labId: params.labId,
            userId: params.userId,
            containerId: params.input.autoPlaceContainerId,
            targets: createdIds.map((sampleId) => ({
              targetType: 'sample',
              targetId: sampleId,
              notes: params.input.notes?.trim() || null,
            })),
            startRowIndex: params.input.startRowIndex,
            startColIndex: params.input.startColIndex,
            fillOrder: params.input.fillOrder,
          });
          placements = placed.placements;

          for (const p of placements) {
            await client.query(
              `UPDATE public.samples
               SET storage_location = $1
               WHERE id = $2 AND lab_id = $3`,
              [`${p.containerCode} · ${p.slotLabel}`, p.targetId, params.labId]
            );
          }
        }

        const relRes = await client.query<SampleRelationshipRow>(
          `${RELATIONSHIP_SELECT_SQL}
           WHERE r.id = ANY($1::uuid[]) AND r.lab_id = $2
           ORDER BY r.created_at ASC`,
          [createdRelIds, params.labId]
        );
        const relationships = relRes.rows.map(mapRelationshipRow);

        const parentSample = await fetchSampleDetailByIdWithClient(
          client,
          parent.id,
          params.labId
        );
        const aliquots: SampleItem[] = [];
        for (const childId of createdIds) {
          aliquots.push(
            await fetchSampleDetailByIdWithClient(client, childId, params.labId)
          );
        }

        await recordAuditEvent(client, {
          labId: params.labId,
          actorUserId: params.userId,
          eventType: 'sample.aliquoted',
          entityType: 'sample',
          entityId: parent.id,
          ipAddress: params.ipAddress ?? null,
          metadata: {
            parentSampleId: parent.id,
            parentSampleCode: parent.sample_code,
            relationshipType,
            count,
            childSampleIds: createdIds,
            childSampleCodes: aliquots.map((a) => a.sampleCode),
            quantityPerAliquot,
            unitId,
            ratioOrVolume: params.input.ratioOrVolume ?? null,
            autoPlaceContainerId: params.input.autoPlaceContainerId ?? null,
            placedSlots: placements.map((p) => `${p.containerCode}:${p.slotLabel}`),
          },
        });

        return {
          parentSample,
          aliquots,
          relationships,
          placements,
        };
      }
    );
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      mapLineagePgError(err);
    }
    mapLineagePgError(err);
  }
}

export async function poolAuthorizedSamples(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    ipAddress?: string | null | undefined;
    input: PoolSamplesInput;
  }
): Promise<PoolSamplesResult> {
  assertWriteRoleAllowed(params.userRole);

  const uniqueSourceIds = Array.from(new Set(params.input.sourceSampleIds));
  if (uniqueSourceIds.length < 2) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Havuzlama (pool) için en az 2 farklı kaynak numune seçilmelidir.'
    );
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: params.sessionTokenHash,
        userId: params.userId,
        labId: params.labId,
      },
      async (client) => {
        const sourcesRes = await client.query<{
          id: string;
          sample_code: string;
          name: string;
          sample_type: string;
          project_id: string | null;
          organism_species: string | null;
          storage_condition: string | null;
          unit_id: string | null;
          status: SampleStatus;
        }>(
          `SELECT id, sample_code, name, sample_type, project_id, organism_species, storage_condition, unit_id, status
           FROM public.samples
           WHERE id = ANY($1::uuid[]) AND lab_id = $2`,
          [uniqueSourceIds, params.labId]
        );

        if (sourcesRes.rows.length !== uniqueSourceIds.length) {
          throw new AppError(
            404,
            'SAMPLE_NOT_FOUND',
            'Havuzlama için seçilen kaynak numunelerden biri veya birkaçı bulunamadı ya da erişim yetkiniz yok.'
          );
        }

        const firstSource = sourcesRes.rows[0]!;
        const distinctProjectIds = new Set(
          sourcesRes.rows.map((s) => s.project_id).filter(Boolean)
        );
        const resolvedProjectId =
          params.input.projectId !== undefined
            ? params.input.projectId
            : distinctProjectIds.size === 1
              ? (Array.from(distinctProjectIds)[0] ?? null)
              : null;

        await verifyProjectWriteAccess(client, resolvedProjectId, params.labId);

        const responsibleResearcherId =
          params.input.responsibleResearcherId ?? params.userId;
        await verifyResponsibleResearcherInLab(
          client,
          responsibleResearcherId,
          params.labId
        );

        const normalizedCode = params.input.sampleCode.trim().toUpperCase();
        const normalizedName = params.input.name.trim();
        const sampleType =
          params.input.sampleType?.trim().toLowerCase() || firstSource.sample_type;
        const scopeType = resolvedProjectId ? 'project' : 'lab_unassigned';
        const status: Exclude<SampleStatus, 'archived'> =
          params.input.status ??
          (params.input.autoPlaceContainerId ? 'stored' : 'registered');

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.samples (
             lab_id,
             project_id,
             scope_type,
             sample_code,
             name,
             sample_type,
             organism_species,
             responsible_researcher_id,
             status,
             storage_condition,
             storage_location,
             notes,
             metadata,
             quantity,
             unit_id,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16
           )
           RETURNING id`,
          [
            params.labId,
            resolvedProjectId,
            scopeType,
            normalizedCode,
            normalizedName,
            sampleType,
            firstSource.organism_species,
            responsibleResearcherId,
            status,
            params.input.storageCondition?.trim() || firstSource.storage_condition,
            params.input.storageLocation?.trim() || null,
            params.input.notes?.trim() || null,
            JSON.stringify({
              isPool: true,
              poolSourceCount: uniqueSourceIds.length,
              poolSourceCodes: sourcesRes.rows.map((s) => s.sample_code).join(', '),
            }),
            params.input.quantity ?? null,
            params.input.unitId !== undefined
              ? params.input.unitId
              : firstSource.unit_id,
            params.userId,
          ]
        );

        const pooledSampleId = ins.rows[0]!.id;
        const relIds: string[] = [];

        for (const sourceId of uniqueSourceIds) {
          const perSourceRatio =
            params.input.sourceContributions?.[sourceId]?.trim() ||
            params.input.ratioOrVolume?.trim() ||
            null;
          const relIns = await client.query<{ id: string }>(
            `INSERT INTO public.sample_relationships (
               lab_id,
               parent_sample_id,
               child_sample_id,
               relationship_type,
               ratio_or_volume,
               notes,
               created_by_user_id
             ) VALUES ($1, $2, $3, 'pool_input', $4, $5, $6)
             RETURNING id`,
            [
              params.labId,
              sourceId,
              pooledSampleId,
              perSourceRatio,
              params.input.notes?.trim() || null,
              params.userId,
            ]
          );
          relIds.push(relIns.rows[0]!.id);
        }

        let placement: StorageSlotAssignmentItem | null = null;
        if (params.input.autoPlaceContainerId) {
          const placed = await assignTargetsToNextAvailableSlotsWithClient(client, {
            labId: params.labId,
            userId: params.userId,
            containerId: params.input.autoPlaceContainerId,
            targets: [
              {
                targetType: 'sample',
                targetId: pooledSampleId,
                notes: params.input.notes?.trim() || null,
              },
            ],
            startRowIndex: params.input.rowIndex,
            startColIndex: params.input.colIndex,
          });
          placement = placed.placements[0] ?? null;
          if (placement) {
            await client.query(
              `UPDATE public.samples
               SET storage_location = $1
               WHERE id = $2 AND lab_id = $3`,
              [`${placement.containerCode} · ${placement.slotLabel}`, pooledSampleId, params.labId]
            );
          }
        }

        const relRes = await client.query<SampleRelationshipRow>(
          `${RELATIONSHIP_SELECT_SQL}
           WHERE r.id = ANY($1::uuid[]) AND r.lab_id = $2
           ORDER BY r.created_at ASC`,
          [relIds, params.labId]
        );
        const relationships = relRes.rows.map(mapRelationshipRow);
        const sample = await fetchSampleDetailByIdWithClient(
          client,
          pooledSampleId,
          params.labId
        );

        await recordAuditEvent(client, {
          labId: params.labId,
          actorUserId: params.userId,
          eventType: 'sample.pooled',
          entityType: 'sample',
          entityId: sample.id,
          ipAddress: params.ipAddress ?? null,
          metadata: {
            pooledSampleId: sample.id,
            pooledSampleCode: sample.sampleCode,
            sourceSampleIds: uniqueSourceIds,
            sourceSampleCodes: sourcesRes.rows.map((s) => s.sample_code),
            quantity: sample.quantity,
            unitId: sample.unitId,
            placedSlot: placement
              ? `${placement.containerCode}:${placement.slotLabel}`
              : null,
          },
        });

        return {
          sample,
          relationships,
          placement,
        };
      }
    );
  } catch (err) {
    mapLineagePgError(err);
  }
}

export async function createAuthorizedSampleRelationship(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    userRole: LabRole;
    parentSampleId: string;
    ipAddress?: string | null | undefined;
    input: CreateSampleRelationshipInput;
  }
): Promise<SampleRelationshipItem> {
  assertWriteRoleAllowed(params.userRole);

  try {
    return await withAuthenticatedDbContext(
      pool,
      {
        sessionTokenHash: params.sessionTokenHash,
        userId: params.userId,
        labId: params.labId,
      },
      async (client) => {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.sample_relationships (
             lab_id,
             parent_sample_id,
             child_sample_id,
             relationship_type,
             ratio_or_volume,
             notes,
             created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            params.labId,
            params.parentSampleId,
            params.input.childSampleId,
            params.input.relationshipType,
            params.input.ratioOrVolume?.trim() || null,
            params.input.notes?.trim() || null,
            params.userId,
          ]
        );

        const relRes = await client.query<SampleRelationshipRow>(
          `${RELATIONSHIP_SELECT_SQL}
           WHERE r.id = $1 AND r.lab_id = $2
           LIMIT 1`,
          [ins.rows[0]!.id, params.labId]
        );
        const relationship = mapRelationshipRow(relRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: params.labId,
          actorUserId: params.userId,
          eventType: 'sample.relationship_created',
          entityType: 'sample_relationship',
          entityId: relationship.id,
          ipAddress: params.ipAddress ?? null,
          metadata: {
            parentSampleId: relationship.parentSampleId,
            childSampleId: relationship.childSampleId,
            relationshipType: relationship.relationshipType,
            ratioOrVolume: relationship.ratioOrVolume,
          },
        });

        return relationship;
      }
    );
  } catch (err) {
    mapLineagePgError(err);
  }
}

export async function getAuthorizedSampleLineage(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    sampleId: string;
    maxDepth?: number | undefined;
  }
): Promise<SampleLineageResponse> {
  const maxDepth = Math.min(Math.max(params.maxDepth ?? 6, 1), 10);

  return withAuthenticatedDbContext(
    pool,
    {
      sessionTokenHash: params.sessionTokenHash,
      userId: params.userId,
      labId: params.labId,
    },
    async (client) => {
      const rootCheck = await client.query<{ id: string }>(
        `SELECT id FROM public.samples WHERE id = $1 AND lab_id = $2 LIMIT 1`,
        [params.sampleId, params.labId]
      );
      if (!rootCheck.rows[0]) {
        throw new AppError(
          404,
          'SAMPLE_NOT_FOUND',
          'Numune bulunamadı veya bu numunenin soy ağacını görüntüleme yetkiniz yok.'
        );
      }

      const nodesRes = await client.query<{
        id: string;
        sample_code: string;
        name: string;
        sample_type: string;
        status: SampleStatus;
        quantity: string | null;
        unit_symbol: string | null;
        storage_location: string | null;
        depth: number;
      }>(
        `WITH RECURSIVE
         ancestors(sample_id, depth, path) AS (
           SELECT $1::uuid, 0::integer, ARRAY[$1::uuid]
           UNION ALL
           SELECT r.parent_sample_id, a.depth - 1, a.path || r.parent_sample_id
           FROM public.sample_relationships r
           JOIN ancestors a ON a.sample_id = r.child_sample_id
           WHERE r.lab_id = $2::uuid
             AND a.depth > -($3::integer)
             AND NOT (r.parent_sample_id = ANY(a.path))
         ),
         descendants(sample_id, depth, path) AS (
           SELECT $1::uuid, 0::integer, ARRAY[$1::uuid]
           UNION ALL
           SELECT r.child_sample_id, d.depth + 1, d.path || r.child_sample_id
           FROM public.sample_relationships r
           JOIN descendants d ON d.sample_id = r.parent_sample_id
           WHERE r.lab_id = $2::uuid
             AND d.depth < $3::integer
             AND NOT (r.child_sample_id = ANY(d.path))
         ),
         all_depths AS (
           SELECT sample_id, depth FROM ancestors
           UNION ALL
           SELECT sample_id, depth FROM descendants
         ),
         ranked_nodes AS (
           SELECT
             sample_id,
             CASE
               WHEN bool_or(depth = 0) THEN 0
               WHEN MIN(depth) < 0 THEN MAX(CASE WHEN depth < 0 THEN depth END)
               ELSE MIN(depth)
             END AS depth
           FROM all_depths
           GROUP BY sample_id
         )
         SELECT
           s.id,
           s.sample_code,
           s.name,
           s.sample_type,
           s.status,
           s.quantity::text AS quantity,
           ud.symbol AS unit_symbol,
           s.storage_location,
           rn.depth
         FROM ranked_nodes rn
         JOIN public.samples s
           ON s.id = rn.sample_id
          AND s.lab_id = $2
         LEFT JOIN public.unit_definitions ud
           ON ud.id = s.unit_id
         ORDER BY rn.depth ASC, s.sample_code ASC`,
        [params.sampleId, params.labId, maxDepth]
      );

      const nodes: SampleLineageNode[] = nodesRes.rows.map((r) => ({
        id: r.id,
        sampleCode: r.sample_code,
        name: r.name,
        sampleType: r.sample_type,
        status: r.status,
        quantity: r.quantity !== null ? Number(r.quantity) : null,
        unitSymbol: r.unit_symbol,
        storageLocation: r.storage_location,
        depth: r.depth,
        isRoot: r.id === params.sampleId,
      }));

      const nodeIds = nodes.map((n) => n.id);
      let edges: SampleLineageEdge[] = [];
      if (nodeIds.length > 1) {
        const edgesRes = await client.query<SampleRelationshipRow>(
          `${RELATIONSHIP_SELECT_SQL}
           WHERE r.lab_id = $1
             AND r.parent_sample_id = ANY($2::uuid[])
             AND r.child_sample_id = ANY($2::uuid[])
           ORDER BY r.created_at ASC`,
          [params.labId, nodeIds]
        );
        edges = edgesRes.rows.map((r) => ({
          id: r.id,
          parentSampleId: r.parent_sample_id,
          parentSampleCode: r.parent_sample_code,
          childSampleId: r.child_sample_id,
          childSampleCode: r.child_sample_code,
          relationshipType: r.relationship_type,
          ratioOrVolume: r.ratio_or_volume,
          notes: r.notes,
          createdByName: r.created_by_name,
          createdAt: toIso(r.created_at),
        }));
      }

      return {
        rootSampleId: params.sampleId,
        maxDepth,
        nodes,
        edges,
      };
    }
  );
}
