import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import { assertModuleWritable } from '../platform/discipline-integration.js';
import './plant-materials.integration.js';
import type {
  InVitroCultureItem,
  InVitroCultureStatus,
  InVitroCultureType,
  MaterialStorageMovementItem,
  MaterialStorageRecordItem,
  MaterialStorageStatus,
  MaterialStorageType,
  PlantExplantItem,
  PlantMaterialActor,
  PlantMaterialDatasetLinkItem,
  PlantMaterialDetailItem,
  PlantMaterialEquipmentLinkItem,
  PlantMaterialExperimentLinkItem,
  PlantMaterialRelationshipItem,
  PlantMaterialRelationshipType,
  PlantMaterialSampleLinkItem,
  PlantMaterialStatus,
  PlantMaterialSummaryItem,
  PlantPloidyVerificationItem,
  PlantRegenerationItem,
  PloidyTestType,
  PloidyVerificationStatus,
  SeedLotItem,
  SeedLotMovementItem,
  SeedLotMovementType,
  SeedLotViabilityStatus,
  StorageAlertItem,
  SubcultureEventItem,
  SyntheticSeedBatchItem,
  SyntheticSeedTestItem,
} from './plant-materials.types.js';

const WRITE_ROLES: ReadonlySet<LabRole> = new Set([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
]);

function assertCanWritePlantMaterial(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'FORBIDDEN_PLANT_MATERIAL_WRITE',
      'Bitkisel genetik materyal oluşturma, düzenleme veya işlem yapma yetkiniz bulunmamaktadır.'
    );
  }
}

function withPlantMaterialWriteDb<T>(
  pool: DbPool,
  actor: PlantMaterialActor,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  assertCanWritePlantMaterial(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'plant_materials');
      return fn(client);
    }
  );
}

function mapPgError(err: unknown): never {
  if (err && typeof err === 'object' && 'code' in err) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    const msg = pgErr.message ?? '';
    if (msg.includes('MATERIAL_PEDIGREE_CYCLE')) {
      throw new AppError(
        409,
        'MATERIAL_PEDIGREE_CYCLE',
        'Döngüsel soy ilişkisi oluşturulamaz: Bir materyal kendisinin atası hâline gelemez.'
      );
    }
    if (msg.includes('IMMUTABLE_PLANT_HISTORY_RECORD')) {
      throw new AppError(
        409,
        'IMMUTABLE_PLANT_HISTORY_RECORD',
        'Geçmiş hareket, test ve doğrulama kayıtları değiştirilemez veya silinemez.'
      );
    }
    if (pgErr.code === '23505') {
      throw new AppError(409, 'PLANT_MATERIAL_CONFLICT', 'Bu laboratuvarda aynı kod veya ilişki kaydı zaten mevcut.');
    }
    if (pgErr.code === '23503') {
      throw new AppError(400, 'INVALID_REFERENCE', 'İlişkilendirilen kayıt bu laboratuvarda bulunamadı.');
    }
    if (pgErr.code === '23514') {
      throw new AppError(400, 'CONSTRAINT_VIOLATION', 'Girilen değerler veritabanı kısıtlamalarını sağlamıyor.');
    }
  }
  throw err;
}

async function verifyProjectWriteAccess(
  client: PoolClient,
  projectId: string | null | undefined,
  labId: string
): Promise<void> {
  if (!projectId) return;
  const res = await client.query<{ can_write: boolean }>(
    `SELECT public.app_can_write_project_in_current_lab($1::uuid, $2::uuid) AS can_write`,
    [projectId, labId]
  );
  if (!res.rows[0]?.can_write) {
    throw new AppError(
      403,
      'PROJECT_ACCESS_DENIED',
      'Seçilen araştırma projesine erişim veya bu projeye materyal bağlama yetkiniz bulunmuyor.'
    );
  }
}

async function verifyLabMember(client: PoolClient, userId: string, labId: string): Promise<void> {
  const res = await client.query<{ is_member: boolean }>(
    `SELECT public.app_is_active_member_of_lab($1::uuid, $2::uuid) AS is_member`,
    [userId, labId]
  );
  if (!res.rows[0]?.is_member) {
    throw new AppError(400, 'INVALID_RESPONSIBLE_USER', 'Seçilen sorumlu kullanıcı bu laboratuvarın aktif üyesi değil.');
  }
}

async function assertMaterialExists(client: PoolClient, labId: string, materialId: string): Promise<{ id: string; material_code: string; project_id: string | null }> {
  const res = await client.query<{ id: string; material_code: string; project_id: string | null }>(
    `SELECT id, material_code, project_id FROM public.plant_materials WHERE id = $1 AND lab_id = $2`,
    [materialId, labId]
  );
  if (!res.rows[0]) {
    throw new AppError(404, 'PLANT_MATERIAL_NOT_FOUND', 'Bitkisel genetik materyal bulunamadı.');
  }
  return res.rows[0]!;
}

const MATERIAL_SELECT_FIELDS = `
  pm.id,
  pm.lab_id AS "labId",
  pm.material_code AS "materialCode",
  pm.name,
  pm.material_type AS "materialType",
  pm.scientific_name AS "scientificName",
  pm.genus,
  pm.species,
  pm.subspecies,
  pm.cultivar_or_line AS "cultivarOrLine",
  pm.genotype,
  pm.ploidy,
  pm.genetic_source AS "geneticSource",
  pm.provider_institution_or_person AS "providerInstitutionOrPerson",
  pm.acquisition_date::text AS "acquisitionDate",
  pm.lab_entry_date::text AS "labEntryDate",
  pm.responsible_researcher_id AS "responsibleResearcherId",
  resp.full_name AS "responsibleResearcherName",
  pm.project_id AS "projectId",
  p.code AS "projectCode",
  p.title AS "projectTitle",
  pm.primary_sample_id AS "primarySampleId",
  s.sample_code AS "primarySampleCode",
  pm.description,
  pm.metadata,
  pm.status,
  pm.archived_at::text AS "archivedAt",
  pm.created_by_user_id AS "createdByUserId",
  creator.full_name AS "createdByName",
  pm.created_at::text AS "createdAt",
  pm.updated_at::text AS "updatedAt",
  (SELECT count(*)::int FROM public.seed_lots sl WHERE sl.material_id = pm.id AND sl.lab_id = pm.lab_id) AS "seedLotCount",
  (SELECT count(*)::int FROM public.plant_explants pe WHERE pe.material_id = pm.id AND pe.lab_id = pm.lab_id) AS "explantCount",
  (SELECT count(*)::int FROM public.in_vitro_cultures ivc WHERE ivc.material_id = pm.id AND ivc.lab_id = pm.lab_id) AS "cultureCount",
  (SELECT count(*)::int FROM public.plant_regenerations pr WHERE pr.material_id = pm.id AND pr.lab_id = pm.lab_id) AS "regenerationCount",
  (SELECT count(*)::int FROM public.synthetic_seed_batches ssb WHERE ssb.material_id = pm.id AND ssb.lab_id = pm.lab_id) AS "syntheticSeedCount",
  (SELECT count(*)::int FROM public.material_storage_records msr WHERE msr.material_id = pm.id AND msr.lab_id = pm.lab_id AND msr.status = 'active') AS "storageCount"
`;

export async function listAuthorizedPlantMaterials(
  pool: DbPool,
  actor: PlantMaterialActor,
  filters: {
    search?: string;
    materialType?: string;
    genotype?: string;
    projectId?: string;
    status?: PlantMaterialStatus;
    storageType?: MaterialStorageType;
    sortBy?: 'createdAt' | 'materialCode' | 'name' | 'updatedAt';
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }
): Promise<{ items: PlantMaterialSummaryItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const sortColMap: Record<string, string> = {
    createdAt: 'pm.created_at',
    updatedAt: 'pm.updated_at',
    materialCode: 'pm.material_code',
    name: 'pm.name',
  };
  const sortCol = sortColMap[filters.sortBy ?? 'createdAt'] ?? 'pm.created_at';
  const sortDir = filters.sortDir === 'asc' ? 'ASC' : 'DESC';

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conditions: string[] = ['pm.lab_id = $1'];
      const params: unknown[] = [actor.labId];

      if (filters.search) {
        params.push(`%${filters.search}%`);
        const idx = params.length;
        conditions.push(
          `(pm.material_code ILIKE $${idx} OR pm.name ILIKE $${idx} OR COALESCE(pm.scientific_name, '') ILIKE $${idx} OR COALESCE(pm.genotype, '') ILIKE $${idx} OR COALESCE(pm.cultivar_or_line, '') ILIKE $${idx})`
        );
      }
      if (filters.materialType) {
        params.push(filters.materialType);
        conditions.push(`pm.material_type = $${params.length}`);
      }
      if (filters.genotype) {
        params.push(`%${filters.genotype}%`);
        conditions.push(`pm.genotype ILIKE $${params.length}`);
      }
      if (filters.projectId) {
        params.push(filters.projectId);
        conditions.push(`pm.project_id = $${params.length}`);
      }
      if (filters.status) {
        params.push(filters.status);
        conditions.push(`pm.status = $${params.length}`);
      } else {
        conditions.push(`pm.status <> 'archived'`);
      }
      if (filters.storageType) {
        params.push(filters.storageType);
        conditions.push(
          `EXISTS (SELECT 1 FROM public.material_storage_records msr2 WHERE msr2.material_id = pm.id AND msr2.lab_id = pm.lab_id AND msr2.storage_type = $${params.length} AND msr2.status = 'active')`
        );
      }

      const whereClause = conditions.join(' AND ');

      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.plant_materials pm WHERE ${whereClause}`,
        params
      );
      const total = countRes.rows[0]?.total ?? 0;

      params.push(pageSize, offset);
      const listRes = await client.query<PlantMaterialSummaryItem>(
        `SELECT ${MATERIAL_SELECT_FIELDS}
         FROM public.plant_materials pm
         JOIN public.users resp ON resp.id = pm.responsible_researcher_id
         JOIN public.users creator ON creator.id = pm.created_by_user_id
         LEFT JOIN public.projects p ON p.id = pm.project_id
         LEFT JOIN public.samples s ON s.id = pm.primary_sample_id
         WHERE ${whereClause}
         ORDER BY ${sortCol} ${sortDir}
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      return { items: listRes.rows, total, page, pageSize };
    }
  );
}

export async function getAuthorizedPlantMaterialById(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string
): Promise<PlantMaterialDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const matRes = await client.query<PlantMaterialSummaryItem>(
        `SELECT ${MATERIAL_SELECT_FIELDS}
         FROM public.plant_materials pm
         JOIN public.users resp ON resp.id = pm.responsible_researcher_id
         JOIN public.users creator ON creator.id = pm.created_by_user_id
         LEFT JOIN public.projects p ON p.id = pm.project_id
         LEFT JOIN public.samples s ON s.id = pm.primary_sample_id
         WHERE pm.id = $1 AND pm.lab_id = $2`,
        [materialId, actor.labId]
      );
      const base = matRes.rows[0];
      if (!base) {
        throw new AppError(404, 'PLANT_MATERIAL_NOT_FOUND', 'Bitkisel genetik materyal bulunamadı.');
      }

      const [
        linkedSamplesRes,
        ancestorsRes,
        descendantsRes,
        seedLotsRes,
        explantsRes,
        culturesRes,
        subculturesRes,
        regenerationsRes,
        synSeedsRes,
        storageRes,
        ploidyRes,
        expLinksRes,
        dsLinksRes,
        eqLinksRes,
      ] = await Promise.all([
        client.query<PlantMaterialSampleLinkItem>(
          `SELECT pms.id, pms.material_id AS "materialId", pms.sample_id AS "sampleId",
                  s.sample_code AS "sampleCode", s.name AS "sampleName", s.status AS "sampleStatus",
                  pms.relationship_note AS "relationshipNote",
                  pms.linked_by_user_id AS "linkedByUserId", u.full_name AS "linkedByName",
                  pms.linked_at::text AS "linkedAt"
           FROM public.plant_material_samples pms
           JOIN public.samples s ON s.id = pms.sample_id
           JOIN public.users u ON u.id = pms.linked_by_user_id
           WHERE pms.lab_id = $1 AND pms.material_id = $2
           ORDER BY pms.linked_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantMaterialRelationshipItem>(
          `SELECT r.id, r.source_material_id AS "sourceMaterialId", sm.material_code AS "sourceMaterialCode",
                  sm.name AS "sourceMaterialName", r.derived_material_id AS "derivedMaterialId",
                  dm.material_code AS "derivedMaterialCode", dm.name AS "derivedMaterialName",
                  r.relationship_type AS "relationshipType", r.operation_date::text AS "operationDate",
                  r.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  r.description, r.created_at::text AS "createdAt"
           FROM public.plant_material_relationships r
           JOIN public.plant_materials sm ON sm.id = r.source_material_id
           JOIN public.plant_materials dm ON dm.id = r.derived_material_id
           JOIN public.users u ON u.id = r.performed_by_user_id
           LEFT JOIN public.experiments e ON e.id = r.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
           WHERE r.lab_id = $1 AND r.derived_material_id = $2
           ORDER BY r.operation_date DESC, r.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantMaterialRelationshipItem>(
          `SELECT r.id, r.source_material_id AS "sourceMaterialId", sm.material_code AS "sourceMaterialCode",
                  sm.name AS "sourceMaterialName", r.derived_material_id AS "derivedMaterialId",
                  dm.material_code AS "derivedMaterialCode", dm.name AS "derivedMaterialName",
                  r.relationship_type AS "relationshipType", r.operation_date::text AS "operationDate",
                  r.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  r.description, r.created_at::text AS "createdAt"
           FROM public.plant_material_relationships r
           JOIN public.plant_materials sm ON sm.id = r.source_material_id
           JOIN public.plant_materials dm ON dm.id = r.derived_material_id
           JOIN public.users u ON u.id = r.performed_by_user_id
           LEFT JOIN public.experiments e ON e.id = r.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
           WHERE r.lab_id = $1 AND r.source_material_id = $2
           ORDER BY r.operation_date DESC, r.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<SeedLotItem>(
          `SELECT sl.id, sl.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  sl.lot_code AS "lotCode", sl.harvest_date::text AS "harvestDate", sl.production_year AS "productionYear",
                  sl.quantity::float8 AS quantity, sl.unit, sl.storage_location_id AS "storageLocationId",
                  loc.location_code AS "storageLocationCode", sl.storage_location_text AS "storageLocationText",
                  sl.storage_temperature AS "storageTemperature", sl.humidity_percent::float8 AS "humidityPercent",
                  sl.germination_rate::float8 AS "germinationRate", sl.germination_test_date::text AS "germinationTestDate",
                  sl.viability_status AS "viabilityStatus", sl.responsible_user_id AS "responsibleUserId",
                  u.full_name AS "responsibleUserName", sl.description,
                  sl.created_at::text AS "createdAt", sl.updated_at::text AS "updatedAt"
           FROM public.seed_lots sl
           JOIN public.plant_materials pm ON pm.id = sl.material_id
           JOIN public.users u ON u.id = sl.responsible_user_id
           LEFT JOIN public.storage_locations loc ON loc.id = sl.storage_location_id
           WHERE sl.lab_id = $1 AND sl.material_id = $2
           ORDER BY sl.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantExplantItem>(
          `SELECT pe.id, pe.explant_code AS "explantCode", pe.material_id AS "materialId",
                  pm.material_code AS "materialCode", pm.name AS "materialName",
                  pe.seed_lot_id AS "seedLotId", sl.lot_code AS "seedLotCode",
                  pe.sample_id AS "sampleId", s.sample_code AS "sampleCode",
                  pe.explant_type AS "explantType", pe.collection_date::text AS "collectionDate",
                  pe.donor_plant_stage AS "donorPlantStage", pe.explant_age_or_stage AS "explantAgeOrStage",
                  pe.sterilization_method AS "sterilizationMethod", pe.sterilization_date::text AS "sterilizationDate",
                  pe.sterilization_materials AS "sterilizationMaterials",
                  pe.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  pe.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  pe.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  pe.description, pe.created_at::text AS "createdAt"
           FROM public.plant_explants pe
           JOIN public.plant_materials pm ON pm.id = pe.material_id
           JOIN public.users u ON u.id = pe.performed_by_user_id
           LEFT JOIN public.seed_lots sl ON sl.id = pe.seed_lot_id
           LEFT JOIN public.samples s ON s.id = pe.sample_id
           LEFT JOIN public.experiments e ON e.id = pe.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = pe.eln_entry_id
           WHERE pe.lab_id = $1 AND pe.material_id = $2
           ORDER BY pe.collection_date DESC, pe.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<InVitroCultureItem>(
          `SELECT c.id, c.culture_code AS "cultureCode", c.explant_id AS "explantId", pe.explant_code AS "explantCode",
                  c.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  c.parent_culture_id AS "parentCultureId", pc.culture_code AS "parentCultureCode",
                  c.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  c.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  c.media_name AS "mediaName", c.media_code AS "mediaCode",
                  c.media_batch_id AS "mediaBatchId", mb.batch_code AS "mediaBatchCode",
                  c.plant_growth_regulators AS "plantGrowthRegulators", c.pgr_concentrations AS "pgrConcentrations",
                  c.initiation_date::text AS "initiationDate", c.culture_type AS "cultureType",
                  c.culture_conditions AS "cultureConditions", c.temperature_c::float8 AS "temperatureC",
                  c.light_conditions AS "lightConditions", c.photoperiod,
                  c.subculture_count AS "subcultureCount", c.status, c.contamination_status AS "contaminationStatus",
                  c.contamination_agent AS "contaminationAgent",
                  c.contamination_detected_at::text AS "contaminationDetectedAt",
                  c.contamination_notes AS "contaminationNotes",
                  c.observation_notes AS "observationNotes",
                  c.inventory_item_id AS "inventoryItemId", ii.item_code AS "inventoryItemCode",
                  c.inventory_stock_movement_id AS "inventoryStockMovementId",
                  c.equipment_id AS "equipmentId", eq.equipment_code AS "equipmentCode",
                  c.equipment_usage_log_id AS "equipmentUsageLogId",
                  c.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
                  c.created_at::text AS "createdAt"
           FROM public.in_vitro_cultures c
           JOIN public.plant_materials pm ON pm.id = c.material_id
           JOIN public.users u ON u.id = c.created_by_user_id
           LEFT JOIN public.plant_explants pe ON pe.id = c.explant_id
           LEFT JOIN public.in_vitro_cultures pc ON pc.id = c.parent_culture_id
           LEFT JOIN public.experiments e ON e.id = c.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = c.eln_entry_id
           LEFT JOIN public.media_batches mb ON mb.id = c.media_batch_id
           LEFT JOIN public.inventory_items ii ON ii.id = c.inventory_item_id
           LEFT JOIN public.equipment eq ON eq.id = c.equipment_id
           WHERE c.lab_id = $1 AND c.material_id = $2
           ORDER BY c.initiation_date DESC, c.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<SubcultureEventItem>(
          `SELECT se.id, se.previous_culture_id AS "previousCultureId", prevc.culture_code AS "previousCultureCode",
                  se.new_culture_id AS "newCultureId", newc.culture_code AS "newCultureCode",
                  se.subculture_date::text AS "subcultureDate", se.transferred_amount AS "transferredAmount",
                  se.new_media_name AS "newMediaName", se.new_media_code AS "newMediaCode",
                  se.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  se.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  se.inventory_stock_movement_id AS "inventoryStockMovementId",
                  se.notes, se.created_at::text AS "createdAt"
           FROM public.subculture_events se
           JOIN public.in_vitro_cultures prevc ON prevc.id = se.previous_culture_id
           JOIN public.in_vitro_cultures newc ON newc.id = se.new_culture_id
           JOIN public.users u ON u.id = se.performed_by_user_id
           LEFT JOIN public.eln_entries eln ON eln.id = se.eln_entry_id
           WHERE se.lab_id = $1 AND (prevc.material_id = $2 OR newc.material_id = $2)
           ORDER BY se.subculture_date DESC, se.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantRegenerationItem>(
          `SELECT r.id, r.regenerant_code AS "regenerantCode",
                  r.source_culture_id AS "sourceCultureId", c.culture_code AS "sourceCultureCode",
                  r.source_explant_id AS "sourceExplantId", pe.explant_code AS "sourceExplantCode",
                  r.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  r.regenerant_material_id AS "regenerantMaterialId", rm.material_code AS "regenerantMaterialCode",
                  r.regeneration_date::text AS "regenerationDate", r.regeneration_method AS "regenerationMethod",
                  r.shoot_count AS "shootCount", r.rooting_status AS "rootingStatus",
                  r.acclimatization_status AS "acclimatizationStatus", r.survival_status AS "survivalStatus",
                  r.ploidy, r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  r.description, r.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
                  r.created_at::text AS "createdAt"
           FROM public.plant_regenerations r
           JOIN public.in_vitro_cultures c ON c.id = r.source_culture_id
           JOIN public.plant_materials pm ON pm.id = r.material_id
           JOIN public.users u ON u.id = r.created_by_user_id
           LEFT JOIN public.plant_explants pe ON pe.id = r.source_explant_id
           LEFT JOIN public.plant_materials rm ON rm.id = r.regenerant_material_id
           LEFT JOIN public.experiments e ON e.id = r.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
           WHERE r.lab_id = $1 AND (r.material_id = $2 OR r.regenerant_material_id = $2)
           ORDER BY r.regeneration_date DESC, r.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<SyntheticSeedBatchItem>(
          `SELECT ssb.id, ssb.batch_code AS "batchCode",
                  ssb.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  ssb.source_explant_id AS "sourceExplantId", pe.explant_code AS "sourceExplantCode",
                  ssb.source_culture_id AS "sourceCultureId", c.culture_code AS "sourceCultureCode",
                  ssb.encapsulation_date::text AS "encapsulationDate", ssb.encapsulation_method AS "encapsulationMethod",
                  ssb.capsule_matrix AS "capsuleMatrix", ssb.sodium_alginate_concentration AS "sodiumAlginateConcentration",
                  ssb.calcium_chloride_concentration AS "calciumChlorideConcentration",
                  ssb.hardening_duration AS "hardeningDuration", ssb.additives,
                  ssb.storage_conditions AS "storageConditions", ssb.storage_temperature AS "storageTemperature",
                  ssb.storage_duration AS "storageDuration", ssb.batch_quantity AS "batchQuantity",
                  ssb.capsule_integrity AS "capsuleIntegrity", ssb.viability_status AS "viabilityStatus",
                  ssb.conversion_status AS "conversionStatus",
                  ssb.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  ssb.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  ssb.inventory_stock_movement_id AS "inventoryStockMovementId",
                  ssb.equipment_usage_log_id AS "equipmentUsageLogId",
                  ssb.description, ssb.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
                  ssb.created_at::text AS "createdAt"
           FROM public.synthetic_seed_batches ssb
           JOIN public.plant_materials pm ON pm.id = ssb.material_id
           JOIN public.users u ON u.id = ssb.created_by_user_id
           LEFT JOIN public.plant_explants pe ON pe.id = ssb.source_explant_id
           LEFT JOIN public.in_vitro_cultures c ON c.id = ssb.source_culture_id
           LEFT JOIN public.experiments e ON e.id = ssb.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = ssb.eln_entry_id
           WHERE ssb.lab_id = $1 AND ssb.material_id = $2
           ORDER BY ssb.encapsulation_date DESC, ssb.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<MaterialStorageRecordItem>(
          `SELECT msr.id, msr.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  msr.storage_type AS "storageType", msr.storage_location_id AS "storageLocationId",
                  loc.location_code AS "storageLocationCode", msr.storage_location_text AS "storageLocationText",
                  msr.cryo_tank AS "cryoTank", msr.cryo_rack AS "cryoRack",
                  msr.cryo_box AS "cryoBox", msr.cryo_tube AS "cryoTube",
                  msr.temperature_c::float8 AS "temperatureC", msr.start_date::text AS "startDate",
                  msr.next_check_date::text AS "nextCheckDate", msr.last_checked_at::text AS "lastCheckedAt",
                  msr.responsible_user_id AS "responsibleUserId", u.full_name AS "responsibleUserName",
                  msr.container_or_tube_code AS "containerOrTubeCode", msr.quantity::float8 AS quantity, msr.unit,
                  msr.status, msr.description, msr.created_at::text AS "createdAt", msr.updated_at::text AS "updatedAt"
           FROM public.material_storage_records msr
           JOIN public.plant_materials pm ON pm.id = msr.material_id
           JOIN public.users u ON u.id = msr.responsible_user_id
           LEFT JOIN public.storage_locations loc ON loc.id = msr.storage_location_id
           WHERE msr.lab_id = $1 AND msr.material_id = $2
           ORDER BY msr.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantPloidyVerificationItem>(
          `SELECT pv.id, pv.material_id AS "materialId", pv.test_type AS "testType",
                  pv.test_date::text AS "testDate", pv.method_used AS "methodUsed",
                  pv.result_summary AS "resultSummary", pv.ploidy_result AS "ploidyResult",
                  pv.verification_status AS "verificationStatus",
                  pv.dataset_id AS "datasetId", d.dataset_code AS "datasetCode",
                  pv.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  pv.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  pv.document_name AS "documentName", pv.document_url_or_path AS "documentUrlOrPath",
                  pv.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  pv.created_at::text AS "createdAt"
           FROM public.plant_ploidy_verifications pv
           JOIN public.users u ON u.id = pv.performed_by_user_id
           LEFT JOIN public.scientific_datasets d ON d.id = pv.dataset_id
           LEFT JOIN public.experiments e ON e.id = pv.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = pv.eln_entry_id
           WHERE pv.lab_id = $1 AND pv.material_id = $2
           ORDER BY pv.test_date DESC, pv.created_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantMaterialExperimentLinkItem>(
          `SELECT pme.id, pme.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  pme.experiment_id AS "experimentId", e.experiment_code AS "experimentCode", e.title AS "experimentTitle",
                  e.status AS "experimentStatus",
                  pme.seed_lot_id AS "seedLotId", sl.lot_code AS "seedLotCode",
                  pme.explant_id AS "explantId", pe.explant_code AS "explantCode",
                  pme.culture_id AS "cultureId", c.culture_code AS "cultureCode",
                  pme.role_in_experiment AS "roleInExperiment", pme.notes, pme.linked_at::text AS "linkedAt"
           FROM public.plant_material_experiments pme
           JOIN public.plant_materials pm ON pm.id = pme.material_id
           JOIN public.experiments e ON e.id = pme.experiment_id
           LEFT JOIN public.seed_lots sl ON sl.id = pme.seed_lot_id
           LEFT JOIN public.plant_explants pe ON pe.id = pme.explant_id
           LEFT JOIN public.in_vitro_cultures c ON c.id = pme.culture_id
           WHERE pme.lab_id = $1 AND pme.material_id = $2
           ORDER BY pme.linked_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantMaterialDatasetLinkItem>(
          `SELECT pmd.id, pmd.material_id AS "materialId", pmd.dataset_id AS "datasetId",
                  d.dataset_code AS "datasetCode", d.title AS "datasetTitle", d.status AS "datasetStatus",
                  pmd.culture_stage AS "cultureStage", pmd.treatment_note AS "treatmentNote",
                  pmd.linked_at::text AS "linkedAt"
           FROM public.plant_material_dataset_links pmd
           JOIN public.scientific_datasets d ON d.id = pmd.dataset_id
           WHERE pmd.lab_id = $1 AND pmd.material_id = $2
           ORDER BY pmd.linked_at DESC`,
          [actor.labId, materialId]
        ),
        client.query<PlantMaterialEquipmentLinkItem>(
          `SELECT pmel.id, pmel.material_id AS "materialId", pmel.equipment_id AS "equipmentId",
                  eq.equipment_code AS "equipmentCode", eq.name AS "equipmentName",
                  pmel.equipment_usage_log_id AS "equipmentUsageLogId",
                  pmel.process_stage AS "processStage", pmel.notes, pmel.linked_at::text AS "linkedAt"
           FROM public.plant_material_equipment_links pmel
           JOIN public.equipment eq ON eq.id = pmel.equipment_id
           WHERE pmel.lab_id = $1 AND pmel.material_id = $2
           ORDER BY pmel.linked_at DESC`,
          [actor.labId, materialId]
        ),
      ]);

      return {
        ...base,
        linkedSamples: linkedSamplesRes.rows,
        ancestors: ancestorsRes.rows,
        descendants: descendantsRes.rows,
        seedLots: seedLotsRes.rows,
        explants: explantsRes.rows,
        cultures: culturesRes.rows,
        subcultureEvents: subculturesRes.rows,
        regenerations: regenerationsRes.rows,
        syntheticSeedBatches: synSeedsRes.rows,
        storageRecords: storageRes.rows,
        ploidyVerifications: ploidyRes.rows,
        experimentLinks: expLinksRes.rows,
        datasetLinks: dsLinksRes.rows,
        equipmentLinks: eqLinksRes.rows,
      };
    }
  );
}

export async function createAuthorizedPlantMaterial(
  pool: DbPool,
  actor: PlantMaterialActor,
  input: {
    materialCode: string;
    name: string;
    materialType: string;
    scientificName?: string | null;
    genus?: string | null;
    species?: string | null;
    subspecies?: string | null;
    cultivarOrLine?: string | null;
    genotype?: string | null;
    ploidy?: string | null;
    geneticSource?: string | null;
    providerInstitutionOrPerson?: string | null;
    acquisitionDate?: string | null;
    labEntryDate?: string | null;
    responsibleResearcherId?: string | null;
    projectId?: string | null;
    primarySampleId?: string | null;
    description?: string | null;
    metadata?: Record<string, unknown>;
    status?: PlantMaterialStatus;
  }
): Promise<PlantMaterialDetailItem> {
  const responsibleId = input.responsibleResearcherId ?? actor.userId;

  const createdId = await withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await verifyProjectWriteAccess(client, input.projectId, actor.labId);
        await verifyLabMember(client, responsibleId, actor.labId);

        const pmScopeType = input.projectId ? 'project' : 'lab_unassigned';
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.plant_materials (
             lab_id, material_code, name, material_type, scientific_name, genus, species, subspecies,
             cultivar_or_line, genotype, ploidy, genetic_source, provider_institution_or_person,
             acquisition_date, lab_entry_date, responsible_researcher_id, project_id, scope_type, primary_sample_id,
             description, metadata, status, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8,
             $9, $10, $11, $12, $13,
             $14, $15, $16, $17, $18, $19,
             $20, $21::jsonb, $22, $23
           ) RETURNING id`,
          [
            actor.labId,
            input.materialCode.trim(),
            input.name.trim(),
            input.materialType.trim().toLowerCase(),
            input.scientificName?.trim() || null,
            input.genus?.trim() || null,
            input.species?.trim() || null,
            input.subspecies?.trim() || null,
            input.cultivarOrLine?.trim() || null,
            input.genotype?.trim() || null,
            input.ploidy?.trim() || null,
            input.geneticSource?.trim() || null,
            input.providerInstitutionOrPerson?.trim() || null,
            input.acquisitionDate || null,
            input.labEntryDate || null,
            responsibleId,
            input.projectId || null,
            pmScopeType,
            input.primarySampleId || null,
            input.description?.trim() || null,
            JSON.stringify(input.metadata ?? {}),
            input.status ?? 'active',
            actor.userId,
          ]
        );
        const newId = res.rows[0]!.id;

        if (input.primarySampleId) {
          await client.query(
            `INSERT INTO public.plant_material_samples (lab_id, material_id, sample_id, relationship_note, linked_by_user_id)
             VALUES ($1, $2, $3, 'Birincil numune bağlantısı', $4)
             ON CONFLICT (material_id, sample_id) DO NOTHING`,
            [actor.labId, newId, input.primarySampleId, actor.userId]
          );
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_material.created',
          entityType: 'plant_material',
          entityId: newId,
          ipAddress: actor.ipAddress,
          metadata: { materialCode: input.materialCode.trim(), materialType: input.materialType },
        });

        return newId;
      } catch (err) {
        mapPgError(err);
      }
    }
  );

  return getAuthorizedPlantMaterialById(pool, actor, createdId);
}

export async function updateAuthorizedPlantMaterial(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: Partial<{
    name: string;
    materialType: string;
    scientificName: string | null;
    genus: string | null;
    species: string | null;
    subspecies: string | null;
    cultivarOrLine: string | null;
    genotype: string | null;
    ploidy: string | null;
    geneticSource: string | null;
    providerInstitutionOrPerson: string | null;
    acquisitionDate: string | null;
    labEntryDate: string | null;
    responsibleResearcherId: string;
    projectId: string | null;
    primarySampleId: string | null;
    description: string | null;
    metadata: Record<string, unknown>;
    status: PlantMaterialStatus;
  }>
): Promise<PlantMaterialDetailItem> {
  await withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        const existing = await assertMaterialExists(client, actor.labId, materialId);
        await verifyProjectWriteAccess(client, input.projectId ?? existing.project_id, actor.labId);
        if (input.responsibleResearcherId) {
          await verifyLabMember(client, input.responsibleResearcherId, actor.labId);
        }

        const sets: string[] = ['updated_at = now()'];
        const params: unknown[] = [materialId, actor.labId];

        const addField = (col: string, val: unknown, cast = '') => {
          params.push(val);
          sets.push(`${col} = $${params.length}${cast}`);
        };

        if (input.name !== undefined) addField('name', input.name.trim());
        if (input.materialType !== undefined) addField('material_type', input.materialType.trim().toLowerCase());
        if (input.scientificName !== undefined) addField('scientific_name', input.scientificName);
        if (input.genus !== undefined) addField('genus', input.genus);
        if (input.species !== undefined) addField('species', input.species);
        if (input.subspecies !== undefined) addField('subspecies', input.subspecies);
        if (input.cultivarOrLine !== undefined) addField('cultivar_or_line', input.cultivarOrLine);
        if (input.genotype !== undefined) addField('genotype', input.genotype);
        if (input.ploidy !== undefined) addField('ploidy', input.ploidy);
        if (input.geneticSource !== undefined) addField('genetic_source', input.geneticSource);
        if (input.providerInstitutionOrPerson !== undefined) addField('provider_institution_or_person', input.providerInstitutionOrPerson);
        if (input.acquisitionDate !== undefined) addField('acquisition_date', input.acquisitionDate);
        if (input.labEntryDate !== undefined) addField('lab_entry_date', input.labEntryDate);
        if (input.responsibleResearcherId !== undefined) addField('responsible_researcher_id', input.responsibleResearcherId);
        if (input.projectId !== undefined) addField('project_id', input.projectId);
        if (input.primarySampleId !== undefined) addField('primary_sample_id', input.primarySampleId);
        if (input.description !== undefined) addField('description', input.description);
        if (input.metadata !== undefined) addField('metadata', JSON.stringify(input.metadata), '::jsonb');
        if (input.status !== undefined) {
          addField('status', input.status);
          if (input.status === 'archived') {
            sets.push('archived_at = now()');
          } else {
            sets.push('archived_at = NULL');
          }
        }

        await client.query(
          `UPDATE public.plant_materials SET ${sets.join(', ')} WHERE id = $1 AND lab_id = $2`,
          params
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_material.updated',
          entityType: 'plant_material',
          entityId: materialId,
          ipAddress: actor.ipAddress,
          metadata: { updatedFields: Object.keys(input) },
        });
      } catch (err) {
        mapPgError(err);
      }
    }
  );

  return getAuthorizedPlantMaterialById(pool, actor, materialId);
}

export async function archiveAuthorizedPlantMaterial(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string
): Promise<PlantMaterialDetailItem> {
  return updateAuthorizedPlantMaterial(pool, actor, materialId, { status: 'archived' });
}

export async function linkAuthorizedSampleToMaterial(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: { sampleId: string; relationshipNote?: string | null }
): Promise<PlantMaterialSampleLinkItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const res = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_samples (lab_id, material_id, sample_id, relationship_note, linked_by_user_id)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [actor.labId, materialId, input.sampleId, input.relationshipNote?.trim() || null, actor.userId]
        );
        const rowRes = await client.query<PlantMaterialSampleLinkItem>(
          `SELECT pms.id, pms.material_id AS "materialId", pms.sample_id AS "sampleId",
                  s.sample_code AS "sampleCode", s.name AS "sampleName", s.status AS "sampleStatus",
                  pms.relationship_note AS "relationshipNote",
                  pms.linked_by_user_id AS "linkedByUserId", u.full_name AS "linkedByName",
                  pms.linked_at::text AS "linkedAt"
           FROM public.plant_material_samples pms
           JOIN public.samples s ON s.id = pms.sample_id
           JOIN public.users u ON u.id = pms.linked_by_user_id
           WHERE pms.id = $1`,
          [res.rows[0]!.id]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_material.sample_linked',
          entityType: 'plant_material',
          entityId: materialId,
          ipAddress: actor.ipAddress,
          metadata: { sampleId: input.sampleId },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function createAuthorizedMaterialRelationship(
  pool: DbPool,
  actor: PlantMaterialActor,
  derivedMaterialId: string,
  input: {
    sourceMaterialId: string;
    relationshipType: PlantMaterialRelationshipType;
    operationDate?: string;
    experimentId?: string | null;
    elnEntryId?: string | null;
    description?: string | null;
  }
): Promise<PlantMaterialRelationshipItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, derivedMaterialId);
        await assertMaterialExists(client, actor.labId, input.sourceMaterialId);

        const insRes = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_relationships (
             lab_id, source_material_id, derived_material_id, relationship_type,
             operation_date, performed_by_user_id, experiment_id, eln_entry_id, description
           ) VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6, $7, $8, $9)
           RETURNING id`,
          [
            actor.labId,
            input.sourceMaterialId,
            derivedMaterialId,
            input.relationshipType,
            input.operationDate || null,
            actor.userId,
            input.experimentId || null,
            input.elnEntryId || null,
            input.description?.trim() || null,
          ]
        );

        const rowRes = await client.query<PlantMaterialRelationshipItem>(
          `SELECT r.id, r.source_material_id AS "sourceMaterialId", sm.material_code AS "sourceMaterialCode",
                  sm.name AS "sourceMaterialName", r.derived_material_id AS "derivedMaterialId",
                  dm.material_code AS "derivedMaterialCode", dm.name AS "derivedMaterialName",
                  r.relationship_type AS "relationshipType", r.operation_date::text AS "operationDate",
                  r.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  r.description, r.created_at::text AS "createdAt"
           FROM public.plant_material_relationships r
           JOIN public.plant_materials sm ON sm.id = r.source_material_id
           JOIN public.plant_materials dm ON dm.id = r.derived_material_id
           JOIN public.users u ON u.id = r.performed_by_user_id
           LEFT JOIN public.experiments e ON e.id = r.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
           WHERE r.id = $1`,
          [insRes.rows[0]!.id]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_material.relationship_created',
          entityType: 'plant_material',
          entityId: derivedMaterialId,
          ipAddress: actor.ipAddress,
          metadata: {
            sourceMaterialId: input.sourceMaterialId,
            relationshipType: input.relationshipType,
          },
        });

        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function getAuthorizedMaterialPedigreeTree(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  maxDepth = 4
): Promise<{
  rootMaterialId: string;
  maxDepth: number;
  nodes: Array<{ id: string; materialCode: string; name: string; materialType: string; genotype: string | null; ploidy: string | null; direction: 'root' | 'ancestor' | 'descendant'; depth: number }>;
  edges: PlantMaterialRelationshipItem[];
}> {
  const boundedDepth = Math.min(10, Math.max(1, maxDepth));
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertMaterialExists(client, actor.labId, materialId);

      const nodesRes = await client.query<{
        id: string;
        materialCode: string;
        name: string;
        materialType: string;
        genotype: string | null;
        ploidy: string | null;
        direction: 'root' | 'ancestor' | 'descendant';
        depth: number;
      }>(
        `WITH RECURSIVE anc AS (
           SELECT r.source_material_id AS mat_id, 1 AS depth
           FROM public.plant_material_relationships r
           WHERE r.lab_id = $1 AND r.derived_material_id = $2
           UNION
           SELECT r.source_material_id, a.depth + 1
           FROM public.plant_material_relationships r
           JOIN anc a ON a.mat_id = r.derived_material_id
           WHERE r.lab_id = $1 AND a.depth < $3
         ),
         des AS (
           SELECT r.derived_material_id AS mat_id, 1 AS depth
           FROM public.plant_material_relationships r
           WHERE r.lab_id = $1 AND r.source_material_id = $2
           UNION
           SELECT r.derived_material_id, d.depth + 1
           FROM public.plant_material_relationships r
           JOIN des d ON d.mat_id = r.source_material_id
           WHERE r.lab_id = $1 AND d.depth < $3
         ),
         all_nodes AS (
           SELECT $2::uuid AS mat_id, 'root'::text AS direction, 0 AS depth
           UNION ALL
           SELECT mat_id, 'ancestor'::text, MIN(depth) FROM anc GROUP BY mat_id
           UNION ALL
           SELECT mat_id, 'descendant'::text, MIN(depth) FROM des GROUP BY mat_id
         )
         SELECT DISTINCT ON (pm.id)
                pm.id, pm.material_code AS "materialCode", pm.name, pm.material_type AS "materialType",
                pm.genotype, pm.ploidy, an.direction, an.depth
         FROM all_nodes an
         JOIN public.plant_materials pm ON pm.id = an.mat_id AND pm.lab_id = $1
         ORDER BY pm.id, an.depth ASC`,
        [actor.labId, materialId, boundedDepth]
      );

      const nodeIds = nodesRes.rows.map((n) => n.id);
      const edgesRes =
        nodeIds.length > 0
          ? await client.query<PlantMaterialRelationshipItem>(
              `SELECT r.id, r.source_material_id AS "sourceMaterialId", sm.material_code AS "sourceMaterialCode",
                      sm.name AS "sourceMaterialName", r.derived_material_id AS "derivedMaterialId",
                      dm.material_code AS "derivedMaterialCode", dm.name AS "derivedMaterialName",
                      r.relationship_type AS "relationshipType", r.operation_date::text AS "operationDate",
                      r.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                      r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                      r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                      r.description, r.created_at::text AS "createdAt"
               FROM public.plant_material_relationships r
               JOIN public.plant_materials sm ON sm.id = r.source_material_id
               JOIN public.plant_materials dm ON dm.id = r.derived_material_id
               JOIN public.users u ON u.id = r.performed_by_user_id
               LEFT JOIN public.experiments e ON e.id = r.experiment_id
               LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
               WHERE r.lab_id = $1
                 AND r.source_material_id = ANY($2::uuid[])
                 AND r.derived_material_id = ANY($2::uuid[])
               ORDER BY r.operation_date ASC, r.created_at ASC`,
              [actor.labId, nodeIds]
            )
          : { rows: [] };

      return {
        rootMaterialId: materialId,
        maxDepth: boundedDepth,
        nodes: nodesRes.rows,
        edges: edgesRes.rows,
      };
    }
  );
}

// ============================================================================
// Seed Lots & Atomic Movements
// ============================================================================

export async function createAuthorizedSeedLot(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    lotCode: string;
    harvestDate?: string | null;
    productionYear?: number | null;
    initialQuantity: number;
    unit?: string;
    storageLocationId?: string | null;
    storageLocationText?: string | null;
    storageTemperature?: string | null;
    humidityPercent?: number | null;
    germinationRate?: number | null;
    germinationTestDate?: string | null;
    viabilityStatus?: SeedLotViabilityStatus;
    responsibleUserId?: string;
    description?: string | null;
  }
): Promise<SeedLotItem> {
  assertCanWritePlantMaterial(actor.role);
  if (input.initialQuantity < 0) {
    throw new AppError(400, 'NEGATIVE_SEED_QUANTITY', 'Başlangıç tohum miktarı negatif olamaz.');
  }
  const responsibleId = input.responsibleUserId ?? actor.userId;

  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        await verifyLabMember(client, responsibleId, actor.labId);

        const insRes = await client.query<{ id: string }>(
          `INSERT INTO public.seed_lots (
             lab_id, material_id, lot_code, harvest_date, production_year, quantity, unit,
             storage_location_id, storage_location_text, storage_temperature, humidity_percent,
             germination_rate, germination_test_date, viability_status, responsible_user_id,
             description, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11,
             $12, $13, $14, $15,
             $16, $17
           ) RETURNING id`,
          [
            actor.labId,
            materialId,
            input.lotCode.trim(),
            input.harvestDate || null,
            input.productionYear ?? null,
            input.initialQuantity,
            input.unit?.trim() || 'seeds',
            input.storageLocationId || null,
            input.storageLocationText?.trim() || null,
            input.storageTemperature?.trim() || null,
            input.humidityPercent ?? null,
            input.germinationRate ?? null,
            input.germinationTestDate || null,
            input.viabilityStatus ?? 'untested',
            responsibleId,
            input.description?.trim() || null,
            actor.userId,
          ]
        );
        const lotId = insRes.rows[0]!.id;

        if (input.initialQuantity > 0 || input.germinationRate !== undefined) {
          await client.query(
            `INSERT INTO public.seed_lot_movements (
               lab_id, seed_lot_id, movement_type, quantity_delta, quantity_before, quantity_after,
               germination_rate_recorded, germination_test_date, viability_status_recorded,
               performed_by_user_id, notes
             ) VALUES ($1, $2, 'initial_stock', $3, 0, $3, $4, $5, $6, $7, 'Başlangıç tohum partisi kaydı')`,
            [
              actor.labId,
              lotId,
              input.initialQuantity,
              input.germinationRate ?? null,
              input.germinationTestDate || null,
              input.viabilityStatus ?? 'untested',
              actor.userId,
            ]
          );
        }

        const lotRes = await client.query<SeedLotItem>(
          `SELECT sl.id, sl.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  sl.lot_code AS "lotCode", sl.harvest_date::text AS "harvestDate", sl.production_year AS "productionYear",
                  sl.quantity::float8 AS quantity, sl.unit, sl.storage_location_id AS "storageLocationId",
                  loc.location_code AS "storageLocationCode", sl.storage_location_text AS "storageLocationText",
                  sl.storage_temperature AS "storageTemperature", sl.humidity_percent::float8 AS "humidityPercent",
                  sl.germination_rate::float8 AS "germinationRate", sl.germination_test_date::text AS "germinationTestDate",
                  sl.viability_status AS "viabilityStatus", sl.responsible_user_id AS "responsibleUserId",
                  u.full_name AS "responsibleUserName", sl.description,
                  sl.created_at::text AS "createdAt", sl.updated_at::text AS "updatedAt"
           FROM public.seed_lots sl
           JOIN public.plant_materials pm ON pm.id = sl.material_id
           JOIN public.users u ON u.id = sl.responsible_user_id
           LEFT JOIN public.storage_locations loc ON loc.id = sl.storage_location_id
           WHERE sl.id = $1`,
          [lotId]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'seed_lot.created',
          entityType: 'seed_lot',
          entityId: lotId,
          ipAddress: actor.ipAddress,
          metadata: { materialId, lotCode: input.lotCode.trim(), initialQuantity: input.initialQuantity },
        });

        return lotRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

const OUTBOUND_SEED_MOVEMENTS: ReadonlySet<SeedLotMovementType> = new Set([
  'usage',
  'sowing',
  'transfer',
  'disposal',
  'loss',
]);

export async function recordAuthorizedSeedLotMovement(
  pool: DbPool,
  actor: PlantMaterialActor,
  seedLotId: string,
  input: {
    movementType: SeedLotMovementType;
    quantityChange?: number;
    germinationRate?: number | null;
    germinationTestDate?: string | null;
    viabilityStatus?: SeedLotViabilityStatus | null;
    experimentId?: string | null;
    sampleId?: string | null;
    notes?: string | null;
  }
): Promise<{ seedLot: SeedLotItem; movement: SeedLotMovementItem }> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        // Lock the seed_lot row atomically to prevent concurrent negative stock races
        const lockRes = await client.query<{ id: string; quantity: string; material_id: string }>(
          `SELECT id, quantity::text, material_id FROM public.seed_lots WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
          [seedLotId, actor.labId]
        );
        const lot = lockRes.rows[0];
        if (!lot) {
          throw new AppError(404, 'SEED_LOT_NOT_FOUND', 'Tohum partisi bulunamadı.');
        }

        const beforeQty = Number(lot.quantity);
        const rawQty = input.quantityChange ?? 0;
        if (rawQty < 0) {
          throw new AppError(400, 'INVALID_QUANTITY', 'Hareket miktarı negatif girilemez.');
        }

        let delta = 0;
        if (input.movementType === 'addition' || input.movementType === 'initial_stock') {
          delta = rawQty;
        } else if (OUTBOUND_SEED_MOVEMENTS.has(input.movementType)) {
          delta = -rawQty;
        } else if (input.movementType === 'germination_test') {
          delta = -rawQty; // optional destructive sample size tested
        }

        const afterQty = beforeQty + delta;
        if (afterQty < 0) {
          throw new AppError(
            409,
            'INSUFFICIENT_SEED_LOT_STOCK',
            `Yetersiz tohum partisi stoğu (mevcut: ${beforeQty}, istenen çıkış: ${rawQty}).`
          );
        }

        const movRes = await client.query<{ id: string }>(
          `INSERT INTO public.seed_lot_movements (
             lab_id, seed_lot_id, movement_type, quantity_delta, quantity_before, quantity_after,
             germination_rate_recorded, germination_test_date, viability_status_recorded,
             experiment_id, sample_id, performed_by_user_id, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING id`,
          [
            actor.labId,
            seedLotId,
            input.movementType,
            delta,
            beforeQty,
            afterQty,
            input.germinationRate ?? null,
            input.germinationTestDate || null,
            input.viabilityStatus ?? null,
            input.experimentId || null,
            input.sampleId || null,
            actor.userId,
            input.notes?.trim() || null,
          ]
        );

        await client.query(
          `UPDATE public.seed_lots
           SET quantity = $3,
               germination_rate = COALESCE($4, germination_rate),
               germination_test_date = COALESCE($5::date, germination_test_date),
               viability_status = COALESCE($6, viability_status),
               updated_at = now()
           WHERE id = $1 AND lab_id = $2`,
          [
            seedLotId,
            actor.labId,
            afterQty,
            input.germinationRate ?? null,
            input.germinationTestDate || null,
            input.viabilityStatus ?? null,
          ]
        );

        const [lotOut, movOut] = await Promise.all([
          client.query<SeedLotItem>(
            `SELECT sl.id, sl.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                    sl.lot_code AS "lotCode", sl.harvest_date::text AS "harvestDate", sl.production_year AS "productionYear",
                    sl.quantity::float8 AS quantity, sl.unit, sl.storage_location_id AS "storageLocationId",
                    loc.location_code AS "storageLocationCode", sl.storage_location_text AS "storageLocationText",
                    sl.storage_temperature AS "storageTemperature", sl.humidity_percent::float8 AS "humidityPercent",
                    sl.germination_rate::float8 AS "germinationRate", sl.germination_test_date::text AS "germinationTestDate",
                    sl.viability_status AS "viabilityStatus", sl.responsible_user_id AS "responsibleUserId",
                    u.full_name AS "responsibleUserName", sl.description,
                    sl.created_at::text AS "createdAt", sl.updated_at::text AS "updatedAt"
             FROM public.seed_lots sl
             JOIN public.plant_materials pm ON pm.id = sl.material_id
             JOIN public.users u ON u.id = sl.responsible_user_id
             LEFT JOIN public.storage_locations loc ON loc.id = sl.storage_location_id
             WHERE sl.id = $1`,
            [seedLotId]
          ),
          client.query<SeedLotMovementItem>(
            `SELECT m.id, m.seed_lot_id AS "seedLotId", m.movement_type AS "movementType",
                    m.quantity_delta::float8 AS "quantityDelta", m.quantity_before::float8 AS "quantityBefore",
                    m.quantity_after::float8 AS "quantityAfter",
                    m.germination_rate_recorded::float8 AS "germinationRateRecorded",
                    m.germination_test_date::text AS "germinationTestDate",
                    m.viability_status_recorded AS "viabilityStatusRecorded",
                    m.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                    m.sample_id AS "sampleId", s.sample_code AS "sampleCode",
                    m.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                    m.notes, m.occurred_at::text AS "occurredAt"
             FROM public.seed_lot_movements m
             JOIN public.users u ON u.id = m.performed_by_user_id
             LEFT JOIN public.experiments e ON e.id = m.experiment_id
             LEFT JOIN public.samples s ON s.id = m.sample_id
             WHERE m.id = $1`,
            [movRes.rows[0]!.id]
          ),
        ]);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: `seed_lot.${input.movementType}`,
          entityType: 'seed_lot',
          entityId: seedLotId,
          ipAddress: actor.ipAddress,
          metadata: { delta, beforeQty, afterQty, germinationRate: input.germinationRate ?? null },
        });

        return { seedLot: lotOut.rows[0]!, movement: movOut.rows[0]! };
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function listAuthorizedSeedLotMovements(
  pool: DbPool,
  actor: PlantMaterialActor,
  seedLotId: string
): Promise<SeedLotMovementItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<SeedLotMovementItem>(
        `SELECT m.id, m.seed_lot_id AS "seedLotId", m.movement_type AS "movementType",
                m.quantity_delta::float8 AS "quantityDelta", m.quantity_before::float8 AS "quantityBefore",
                m.quantity_after::float8 AS "quantityAfter",
                m.germination_rate_recorded::float8 AS "germinationRateRecorded",
                m.germination_test_date::text AS "germinationTestDate",
                m.viability_status_recorded AS "viabilityStatusRecorded",
                m.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                m.sample_id AS "sampleId", s.sample_code AS "sampleCode",
                m.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                m.notes, m.occurred_at::text AS "occurredAt"
         FROM public.seed_lot_movements m
         JOIN public.users u ON u.id = m.performed_by_user_id
         LEFT JOIN public.experiments e ON e.id = m.experiment_id
         LEFT JOIN public.samples s ON s.id = m.sample_id
         WHERE m.lab_id = $1 AND m.seed_lot_id = $2
         ORDER BY m.occurred_at DESC`,
        [actor.labId, seedLotId]
      );
      return res.rows;
    }
  );
}

// ============================================================================
// Explants
// ============================================================================

export async function createAuthorizedExplant(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    explantCode: string;
    seedLotId?: string | null;
    sampleId?: string | null;
    explantType: string;
    collectionDate?: string;
    donorPlantStage?: string | null;
    explantAgeOrStage?: string | null;
    sterilizationMethod?: string | null;
    sterilizationDate?: string | null;
    sterilizationMaterials?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    description?: string | null;
  }
): Promise<PlantExplantItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.plant_explants (
             lab_id, explant_code, material_id, seed_lot_id, sample_id, explant_type,
             collection_date, donor_plant_stage, explant_age_or_stage,
             sterilization_method, sterilization_date, sterilization_materials,
             performed_by_user_id, experiment_id, eln_entry_id, description
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             COALESCE($7::date, CURRENT_DATE), $8, $9,
             $10, $11, $12,
             $13, $14, $15, $16
           ) RETURNING id`,
          [
            actor.labId,
            input.explantCode.trim(),
            materialId,
            input.seedLotId || null,
            input.sampleId || null,
            input.explantType.trim().toLowerCase(),
            input.collectionDate || null,
            input.donorPlantStage?.trim() || null,
            input.explantAgeOrStage?.trim() || null,
            input.sterilizationMethod?.trim() || null,
            input.sterilizationDate || null,
            input.sterilizationMaterials?.trim() || null,
            actor.userId,
            input.experimentId || null,
            input.elnEntryId || null,
            input.description?.trim() || null,
          ]
        );
        const rowRes = await client.query<PlantExplantItem>(
          `SELECT pe.id, pe.explant_code AS "explantCode", pe.material_id AS "materialId",
                  pm.material_code AS "materialCode", pm.name AS "materialName",
                  pe.seed_lot_id AS "seedLotId", sl.lot_code AS "seedLotCode",
                  pe.sample_id AS "sampleId", s.sample_code AS "sampleCode",
                  pe.explant_type AS "explantType", pe.collection_date::text AS "collectionDate",
                  pe.donor_plant_stage AS "donorPlantStage", pe.explant_age_or_stage AS "explantAgeOrStage",
                  pe.sterilization_method AS "sterilizationMethod", pe.sterilization_date::text AS "sterilizationDate",
                  pe.sterilization_materials AS "sterilizationMaterials",
                  pe.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  pe.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  pe.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  pe.description, pe.created_at::text AS "createdAt"
           FROM public.plant_explants pe
           JOIN public.plant_materials pm ON pm.id = pe.material_id
           JOIN public.users u ON u.id = pe.performed_by_user_id
           LEFT JOIN public.seed_lots sl ON sl.id = pe.seed_lot_id
           LEFT JOIN public.samples s ON s.id = pe.sample_id
           LEFT JOIN public.experiments e ON e.id = pe.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = pe.eln_entry_id
           WHERE pe.id = $1`,
          [ins.rows[0]!.id]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_explant.created',
          entityType: 'plant_explant',
          entityId: ins.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: { materialId, explantCode: input.explantCode.trim() },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// In Vitro Cultures & Subculture Chain
// ============================================================================

async function fetchCultureById(client: PoolClient, cultureId: string): Promise<InVitroCultureItem> {
  const res = await client.query<InVitroCultureItem>(
    `SELECT c.id, c.culture_code AS "cultureCode", c.explant_id AS "explantId", pe.explant_code AS "explantCode",
            c.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
            c.parent_culture_id AS "parentCultureId", pc.culture_code AS "parentCultureCode",
            c.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
            c.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
            c.media_name AS "mediaName", c.media_code AS "mediaCode",
            c.media_batch_id AS "mediaBatchId", mb.batch_code AS "mediaBatchCode",
            c.plant_growth_regulators AS "plantGrowthRegulators", c.pgr_concentrations AS "pgrConcentrations",
            c.initiation_date::text AS "initiationDate", c.culture_type AS "cultureType",
            c.culture_conditions AS "cultureConditions", c.temperature_c::float8 AS "temperatureC",
            c.light_conditions AS "lightConditions", c.photoperiod,
            c.subculture_count AS "subcultureCount", c.status, c.contamination_status AS "contaminationStatus",
            c.contamination_agent AS "contaminationAgent",
            c.contamination_detected_at::text AS "contaminationDetectedAt",
            c.contamination_notes AS "contaminationNotes",
            c.observation_notes AS "observationNotes",
            c.inventory_item_id AS "inventoryItemId", ii.item_code AS "inventoryItemCode",
            c.inventory_stock_movement_id AS "inventoryStockMovementId",
            c.equipment_id AS "equipmentId", eq.equipment_code AS "equipmentCode",
            c.equipment_usage_log_id AS "equipmentUsageLogId",
            c.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
            c.created_at::text AS "createdAt"
     FROM public.in_vitro_cultures c
     JOIN public.plant_materials pm ON pm.id = c.material_id
     JOIN public.users u ON u.id = c.created_by_user_id
     LEFT JOIN public.plant_explants pe ON pe.id = c.explant_id
     LEFT JOIN public.in_vitro_cultures pc ON pc.id = c.parent_culture_id
     LEFT JOIN public.experiments e ON e.id = c.experiment_id
     LEFT JOIN public.eln_entries eln ON eln.id = c.eln_entry_id
     LEFT JOIN public.media_batches mb ON mb.id = c.media_batch_id
     LEFT JOIN public.inventory_items ii ON ii.id = c.inventory_item_id
     LEFT JOIN public.equipment eq ON eq.id = c.equipment_id
     WHERE c.id = $1`,
    [cultureId]
  );
  return res.rows[0]!;
}

export async function createAuthorizedInVitroCulture(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    cultureCode: string;
    explantId?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    mediaName: string;
    mediaCode?: string | null;
    mediaBatchId?: string | null;
    plantGrowthRegulators?: string | null;
    pgrConcentrations?: string | null;
    initiationDate?: string;
    cultureType: InVitroCultureType;
    cultureConditions?: string | null;
    temperatureC?: number | null;
    lightConditions?: string | null;
    photoperiod?: string | null;
    status?: InVitroCultureStatus;
    contaminationStatus?: string;
    contaminationAgent?: 'none' | 'bacterial' | 'fungal' | 'endophytic' | 'yeast' | 'mixed' | 'unknown';
    contaminationDetectedAt?: string | null;
    contaminationNotes?: string | null;
    observationNotes?: string | null;
    inventoryItemId?: string | null;
    inventoryStockMovementId?: string | null;
    equipmentId?: string | null;
    equipmentUsageLogId?: string | null;
  }
): Promise<InVitroCultureItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const effectiveAgent = input.contaminationAgent ?? 'none';
        const effectiveStatus: InVitroCultureStatus =
          input.status ?? (effectiveAgent !== 'none' ? 'contaminated' : 'active');
        const effectiveContaminationStatus =
          input.contaminationStatus?.trim() || (effectiveAgent !== 'none' ? effectiveAgent : 'clean');
        const effectiveDetectedAt =
          input.contaminationDetectedAt ?? (effectiveAgent !== 'none' ? new Date().toISOString() : null);

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (
             lab_id, culture_code, explant_id, material_id, experiment_id, eln_entry_id,
             media_name, media_code, media_batch_id, plant_growth_regulators, pgr_concentrations,
             initiation_date, culture_type, culture_conditions, temperature_c,
             light_conditions, photoperiod, status, contamination_status,
             contamination_agent, contamination_detected_at, contamination_notes, observation_notes,
             inventory_item_id, inventory_stock_movement_id, equipment_id, equipment_usage_log_id,
             created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             COALESCE($12::date, CURRENT_DATE), $13, $14, $15,
             $16, $17, $18, $19,
             $20, $21::timestamptz, $22, $23,
             $24, $25, $26, $27,
             $28
           ) RETURNING id`,
          [
            actor.labId,
            input.cultureCode.trim(),
            input.explantId || null,
            materialId,
            input.experimentId || null,
            input.elnEntryId || null,
            input.mediaName.trim(),
            input.mediaCode?.trim() || null,
            input.mediaBatchId || null,
            input.plantGrowthRegulators?.trim() || null,
            input.pgrConcentrations?.trim() || null,
            input.initiationDate || null,
            input.cultureType,
            input.cultureConditions?.trim() || null,
            input.temperatureC ?? null,
            input.lightConditions?.trim() || null,
            input.photoperiod?.trim() || null,
            effectiveStatus,
            effectiveContaminationStatus,
            effectiveAgent,
            effectiveDetectedAt,
            input.contaminationNotes?.trim() || null,
            input.observationNotes?.trim() || null,
            input.inventoryItemId || null,
            input.inventoryStockMovementId || null,
            input.equipmentId || null,
            input.equipmentUsageLogId || null,
            actor.userId,
          ]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'in_vitro_culture.created',
          entityType: 'in_vitro_culture',
          entityId: ins.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: {
            materialId,
            cultureCode: input.cultureCode.trim(),
            cultureType: input.cultureType,
            mediaBatchId: input.mediaBatchId || null,
            contaminationAgent: effectiveAgent,
          },
        });
        return fetchCultureById(client, ins.rows[0]!.id);
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function updateAuthorizedInVitroCulture(
  pool: DbPool,
  actor: PlantMaterialActor,
  cultureId: string,
  input: Partial<{
    status: InVitroCultureStatus;
    mediaBatchId: string | null;
    contaminationStatus: string;
    contaminationAgent: 'none' | 'bacterial' | 'fungal' | 'endophytic' | 'yeast' | 'mixed' | 'unknown';
    contaminationDetectedAt: string | null;
    contaminationNotes: string | null;
    observationNotes: string | null;
    temperatureC: number | null;
    lightConditions: string | null;
    photoperiod: string | null;
  }>
): Promise<InVitroCultureItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        const sets: string[] = ['updated_at = now()'];
        const params: unknown[] = [cultureId, actor.labId];
        if (input.status !== undefined) { params.push(input.status); sets.push(`status = $${params.length}`); }
        if (input.mediaBatchId !== undefined) { params.push(input.mediaBatchId || null); sets.push(`media_batch_id = $${params.length}`); }
        if (input.contaminationStatus !== undefined) { params.push(input.contaminationStatus); sets.push(`contamination_status = $${params.length}`); }
        if (input.contaminationAgent !== undefined) {
          params.push(input.contaminationAgent);
          sets.push(`contamination_agent = $${params.length}`);
          if (input.contaminationAgent !== 'none' && input.contaminationDetectedAt === undefined) {
            sets.push(`contamination_detected_at = COALESCE(contamination_detected_at, now())`);
          }
          if (input.contaminationAgent !== 'none' && input.contaminationStatus === undefined) {
            params.push(input.contaminationAgent);
            sets.push(`contamination_status = $${params.length}`);
          }
        }
        if (input.contaminationDetectedAt !== undefined) { params.push(input.contaminationDetectedAt || null); sets.push(`contamination_detected_at = $${params.length}::timestamptz`); }
        if (input.contaminationNotes !== undefined) { params.push(input.contaminationNotes?.trim() || null); sets.push(`contamination_notes = $${params.length}`); }
        if (input.observationNotes !== undefined) { params.push(input.observationNotes); sets.push(`observation_notes = $${params.length}`); }
        if (input.temperatureC !== undefined) { params.push(input.temperatureC); sets.push(`temperature_c = $${params.length}`); }
        if (input.lightConditions !== undefined) { params.push(input.lightConditions); sets.push(`light_conditions = $${params.length}`); }
        if (input.photoperiod !== undefined) { params.push(input.photoperiod); sets.push(`photoperiod = $${params.length}`); }

        const upd = await client.query(
          `UPDATE public.in_vitro_cultures SET ${sets.join(', ')} WHERE id = $1 AND lab_id = $2 RETURNING id`,
          params
        );
        if (!upd.rows[0]) {
          throw new AppError(404, 'CULTURE_NOT_FOUND', 'In vitro kültür kaydı bulunamadı.');
        }
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'in_vitro_culture.updated',
          entityType: 'in_vitro_culture',
          entityId: cultureId,
          ipAddress: actor.ipAddress,
          metadata: { updatedFields: Object.keys(input) },
        });
        return fetchCultureById(client, cultureId);
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function createAuthorizedSubculture(
  pool: DbPool,
  actor: PlantMaterialActor,
  previousCultureId: string,
  input: {
    newCultureCode: string;
    subcultureDate?: string;
    transferredAmount?: string | null;
    newMediaName: string;
    newMediaCode?: string | null;
    mediaBatchId?: string | null;
    plantGrowthRegulators?: string | null;
    pgrConcentrations?: string | null;
    cultureConditions?: string | null;
    temperatureC?: number | null;
    lightConditions?: string | null;
    photoperiod?: string | null;
    elnEntryId?: string | null;
    inventoryItemId?: string | null;
    inventoryStockMovementId?: string | null;
    notes?: string | null;
  }
): Promise<{ newCulture: InVitroCultureItem; subcultureEvent: SubcultureEventItem }> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        const prevRes = await client.query<{
          id: string;
          material_id: string;
          explant_id: string | null;
          experiment_id: string | null;
          culture_type: InVitroCultureType;
          subculture_count: number;
          culture_conditions: string | null;
          temperature_c: string | null;
          light_conditions: string | null;
          photoperiod: string | null;
        }>(
          `SELECT id, material_id, explant_id, experiment_id, culture_type, subculture_count,
                  culture_conditions, temperature_c::text, light_conditions, photoperiod
           FROM public.in_vitro_cultures
           WHERE id = $1 AND lab_id = $2
           FOR UPDATE`,
          [previousCultureId, actor.labId]
        );
        const prev = prevRes.rows[0];
        if (!prev) {
          throw new AppError(404, 'CULTURE_NOT_FOUND', 'Önceki kültür kaydı bulunamadı.');
        }

        const nextCount = prev.subculture_count + 1;
        const newCultureRes = await client.query<{ id: string }>(
          `INSERT INTO public.in_vitro_cultures (
             lab_id, culture_code, explant_id, material_id, parent_culture_id, experiment_id, eln_entry_id,
             media_name, media_code, media_batch_id, plant_growth_regulators, pgr_concentrations,
             initiation_date, culture_type, culture_conditions, temperature_c,
             light_conditions, photoperiod, subculture_count, status, contamination_status,
             observation_notes, inventory_item_id, inventory_stock_movement_id, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12,
             COALESCE($13::date, CURRENT_DATE), $14, $15, $16,
             $17, $18, $19, 'active', 'clean',
             $20, $21, $22, $23
           ) RETURNING id`,
          [
            actor.labId,
            input.newCultureCode.trim(),
            prev.explant_id,
            prev.material_id,
            prev.id,
            prev.experiment_id,
            input.elnEntryId || null,
            input.newMediaName.trim(),
            input.newMediaCode?.trim() || null,
            input.mediaBatchId || null,
            input.plantGrowthRegulators?.trim() || null,
            input.pgrConcentrations?.trim() || null,
            input.subcultureDate || null,
            prev.culture_type,
            input.cultureConditions ?? prev.culture_conditions,
            input.temperatureC ?? (prev.temperature_c ? Number(prev.temperature_c) : null),
            input.lightConditions ?? prev.light_conditions,
            input.photoperiod ?? prev.photoperiod,
            nextCount,
            input.notes?.trim() || null,
            input.inventoryItemId || null,
            input.inventoryStockMovementId || null,
            actor.userId,
          ]
        );
        const newCultureId = newCultureRes.rows[0]!.id;

        const evtRes = await client.query<{ id: string }>(
          `INSERT INTO public.subculture_events (
             lab_id, previous_culture_id, new_culture_id, subculture_date,
             transferred_amount, new_media_name, new_media_code, performed_by_user_id,
             eln_entry_id, inventory_stock_movement_id, notes
           ) VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5, $6, $7, $8, $9, $10, $11)
           RETURNING id`,
          [
            actor.labId,
            prev.id,
            newCultureId,
            input.subcultureDate || null,
            input.transferredAmount?.trim() || null,
            input.newMediaName.trim(),
            input.newMediaCode?.trim() || null,
            actor.userId,
            input.elnEntryId || null,
            input.inventoryStockMovementId || null,
            input.notes?.trim() || null,
          ]
        );

        const [newCulture, subEventRes] = await Promise.all([
          fetchCultureById(client, newCultureId),
          client.query<SubcultureEventItem>(
            `SELECT se.id, se.previous_culture_id AS "previousCultureId", prevc.culture_code AS "previousCultureCode",
                    se.new_culture_id AS "newCultureId", newc.culture_code AS "newCultureCode",
                    se.subculture_date::text AS "subcultureDate", se.transferred_amount AS "transferredAmount",
                    se.new_media_name AS "newMediaName", se.new_media_code AS "newMediaCode",
                    se.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                    se.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                    se.inventory_stock_movement_id AS "inventoryStockMovementId",
                    se.notes, se.created_at::text AS "createdAt"
             FROM public.subculture_events se
             JOIN public.in_vitro_cultures prevc ON prevc.id = se.previous_culture_id
             JOIN public.in_vitro_cultures newc ON newc.id = se.new_culture_id
             JOIN public.users u ON u.id = se.performed_by_user_id
             LEFT JOIN public.eln_entries eln ON eln.id = se.eln_entry_id
             WHERE se.id = $1`,
            [evtRes.rows[0]!.id]
          ),
        ]);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'in_vitro_culture.subcultured',
          entityType: 'in_vitro_culture',
          entityId: newCultureId,
          ipAddress: actor.ipAddress,
          metadata: { previousCultureId, newCultureCode: input.newCultureCode.trim(), subcultureCount: nextCount },
        });

        return { newCulture, subcultureEvent: subEventRes.rows[0]! };
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// Regenerations (creates independent regenerant_plant identity + pedigree link)
// ============================================================================

export async function createAuthorizedRegeneration(
  pool: DbPool,
  actor: PlantMaterialActor,
  input: {
    regenerantCode: string;
    sourceCultureId: string;
    sourceExplantId?: string | null;
    materialId: string;
    regenerationDate?: string;
    regenerationMethod?: string | null;
    shootCount?: number | null;
    rootingStatus?: string | null;
    acclimatizationStatus?: string | null;
    survivalStatus?: string | null;
    ploidy?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    description?: string | null;
    createIndependentMaterial?: boolean;
    regenerantMaterialName?: string | null;
  }
): Promise<PlantRegenerationItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        const srcMat = await client.query<{
          id: string;
          name: string;
          scientific_name: string | null;
          genus: string | null;
          species: string | null;
          subspecies: string | null;
          genotype: string | null;
          project_id: string | null;
          activity_id: string | null;
          scope_type: string;
        }>(
          `SELECT id, name, scientific_name, genus, species, subspecies, genotype, project_id, activity_id, scope_type
           FROM public.plant_materials WHERE id = $1 AND lab_id = $2`,
          [input.materialId, actor.labId]
        );
        if (!srcMat.rows[0]) {
          throw new AppError(404, 'PLANT_MATERIAL_NOT_FOUND', 'Kaynak bitkisel materyal bulunamadı.');
        }

        const regScopeType =
          srcMat.rows[0].scope_type === 'legacy_unassigned'
            ? 'lab_unassigned'
            : srcMat.rows[0].scope_type;

        let regenerantMaterialId: string | null = null;
        if (input.createIndependentMaterial !== false) {
          const matIns = await client.query<{ id: string }>(
            `INSERT INTO public.plant_materials (
               lab_id, material_code, name, material_type, scientific_name, genus, species, subspecies,
               genotype, ploidy, genetic_source, lab_entry_date, responsible_researcher_id,
               project_id, activity_id, scope_type, description, status, created_by_user_id
             ) VALUES (
               $1, $2, $3, 'regenerant_plant', $4, $5, $6, $7,
               $8, $9, 'In vitro rejenerasyon', COALESCE($10::date, CURRENT_DATE), $11,
               $12, $13, $14, $15, 'active', $11
             ) RETURNING id`,
            [
              actor.labId,
              input.regenerantCode.trim(),
              input.regenerantMaterialName?.trim() || `${srcMat.rows[0].name} Rejenerant (${input.regenerantCode.trim()})`,
              srcMat.rows[0].scientific_name,
              srcMat.rows[0].genus,
              srcMat.rows[0].species,
              srcMat.rows[0].subspecies,
              srcMat.rows[0].genotype,
              input.ploidy?.trim() || null,
              input.regenerationDate || null,
              actor.userId,
              srcMat.rows[0].project_id,
              srcMat.rows[0].activity_id,
              regScopeType,
              input.description?.trim() || null,
            ]
          );
          regenerantMaterialId = matIns.rows[0]!.id;

          await client.query(
            `INSERT INTO public.plant_material_relationships (
               lab_id, source_material_id, derived_material_id, relationship_type,
               operation_date, performed_by_user_id, experiment_id, eln_entry_id, description
             ) VALUES ($1, $2, $3, 'regeneration_derived', COALESCE($4::date, CURRENT_DATE), $5, $6, $7, 'Rejenerasyon ile elde edilen bitki')`,
            [
              actor.labId,
              input.materialId,
              regenerantMaterialId,
              input.regenerationDate || null,
              actor.userId,
              input.experimentId || null,
              input.elnEntryId || null,
            ]
          );
        }

        const regIns = await client.query<{ id: string }>(
          `INSERT INTO public.plant_regenerations (
             lab_id, regenerant_code, source_culture_id, source_explant_id, material_id,
             regenerant_material_id, regeneration_date, regeneration_method, shoot_count,
             rooting_status, acclimatization_status, survival_status, ploidy,
             experiment_id, eln_entry_id, description, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, COALESCE($7::date, CURRENT_DATE), $8, $9,
             $10, $11, $12, $13,
             $14, $15, $16, $17
           ) RETURNING id`,
          [
            actor.labId,
            input.regenerantCode.trim(),
            input.sourceCultureId,
            input.sourceExplantId || null,
            input.materialId,
            regenerantMaterialId,
            input.regenerationDate || null,
            input.regenerationMethod?.trim() || null,
            input.shootCount ?? null,
            input.rootingStatus?.trim() || null,
            input.acclimatizationStatus?.trim() || null,
            input.survivalStatus?.trim() || null,
            input.ploidy?.trim() || null,
            input.experimentId || null,
            input.elnEntryId || null,
            input.description?.trim() || null,
            actor.userId,
          ]
        );

        const rowRes = await client.query<PlantRegenerationItem>(
          `SELECT r.id, r.regenerant_code AS "regenerantCode",
                  r.source_culture_id AS "sourceCultureId", c.culture_code AS "sourceCultureCode",
                  r.source_explant_id AS "sourceExplantId", pe.explant_code AS "sourceExplantCode",
                  r.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  r.regenerant_material_id AS "regenerantMaterialId", rm.material_code AS "regenerantMaterialCode",
                  r.regeneration_date::text AS "regenerationDate", r.regeneration_method AS "regenerationMethod",
                  r.shoot_count AS "shootCount", r.rooting_status AS "rootingStatus",
                  r.acclimatization_status AS "acclimatizationStatus", r.survival_status AS "survivalStatus",
                  r.ploidy, r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  r.description, r.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
                  r.created_at::text AS "createdAt"
           FROM public.plant_regenerations r
           JOIN public.in_vitro_cultures c ON c.id = r.source_culture_id
           JOIN public.plant_materials pm ON pm.id = r.material_id
           JOIN public.users u ON u.id = r.created_by_user_id
           LEFT JOIN public.plant_explants pe ON pe.id = r.source_explant_id
           LEFT JOIN public.plant_materials rm ON rm.id = r.regenerant_material_id
           LEFT JOIN public.experiments e ON e.id = r.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
           WHERE r.id = $1`,
          [regIns.rows[0]!.id]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_regeneration.created',
          entityType: 'plant_regeneration',
          entityId: regIns.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: {
            materialId: input.materialId,
            regenerantCode: input.regenerantCode.trim(),
            regenerantMaterialId,
          },
        });

        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function updateAuthorizedRegeneration(
  pool: DbPool,
  actor: PlantMaterialActor,
  regenerationId: string,
  input: Partial<{
    rootingStatus: string | null;
    acclimatizationStatus: string | null;
    survivalStatus: string | null;
    ploidy: string | null;
    description: string | null;
  }>
): Promise<PlantRegenerationItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      const sets: string[] = ['updated_at = now()'];
      const params: unknown[] = [regenerationId, actor.labId];
      if (input.rootingStatus !== undefined) { params.push(input.rootingStatus); sets.push(`rooting_status = $${params.length}`); }
      if (input.acclimatizationStatus !== undefined) { params.push(input.acclimatizationStatus); sets.push(`acclimatization_status = $${params.length}`); }
      if (input.survivalStatus !== undefined) { params.push(input.survivalStatus); sets.push(`survival_status = $${params.length}`); }
      if (input.ploidy !== undefined) { params.push(input.ploidy); sets.push(`ploidy = $${params.length}`); }
      if (input.description !== undefined) { params.push(input.description); sets.push(`description = $${params.length}`); }

      const upd = await client.query(
        `UPDATE public.plant_regenerations SET ${sets.join(', ')} WHERE id = $1 AND lab_id = $2 RETURNING id`,
        params
      );
      if (!upd.rows[0]) {
        throw new AppError(404, 'REGENERATION_NOT_FOUND', 'Rejenerasyon kaydı bulunamadı.');
      }
      const rowRes = await client.query<PlantRegenerationItem>(
        `SELECT r.id, r.regenerant_code AS "regenerantCode",
                r.source_culture_id AS "sourceCultureId", c.culture_code AS "sourceCultureCode",
                r.source_explant_id AS "sourceExplantId", pe.explant_code AS "sourceExplantCode",
                r.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                r.regenerant_material_id AS "regenerantMaterialId", rm.material_code AS "regenerantMaterialCode",
                r.regeneration_date::text AS "regenerationDate", r.regeneration_method AS "regenerationMethod",
                r.shoot_count AS "shootCount", r.rooting_status AS "rootingStatus",
                r.acclimatization_status AS "acclimatizationStatus", r.survival_status AS "survivalStatus",
                r.ploidy, r.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                r.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                r.description, r.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
                r.created_at::text AS "createdAt"
         FROM public.plant_regenerations r
         JOIN public.in_vitro_cultures c ON c.id = r.source_culture_id
         JOIN public.plant_materials pm ON pm.id = r.material_id
         JOIN public.users u ON u.id = r.created_by_user_id
         LEFT JOIN public.plant_explants pe ON pe.id = r.source_explant_id
         LEFT JOIN public.plant_materials rm ON rm.id = r.regenerant_material_id
         LEFT JOIN public.experiments e ON e.id = r.experiment_id
         LEFT JOIN public.eln_entries eln ON eln.id = r.eln_entry_id
         WHERE r.id = $1`,
        [regenerationId]
      );
      return rowRes.rows[0]!;
    }
  );
}

// ============================================================================
// Synthetic Seeds & Conversion/Viability Tests
// ============================================================================

export async function createAuthorizedSyntheticSeedBatch(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    batchCode: string;
    sourceExplantId?: string | null;
    sourceCultureId?: string | null;
    encapsulationDate?: string;
    encapsulationMethod?: string | null;
    capsuleMatrix: string;
    sodiumAlginateConcentration?: string | null;
    calciumChlorideConcentration?: string | null;
    hardeningDuration?: string | null;
    additives?: string | null;
    storageConditions?: string | null;
    storageTemperature?: string | null;
    storageDuration?: string | null;
    batchQuantity: number;
    capsuleIntegrity?: string | null;
    viabilityStatus?: string | null;
    conversionStatus?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    inventoryStockMovementId?: string | null;
    equipmentUsageLogId?: string | null;
    description?: string | null;
  }
): Promise<SyntheticSeedBatchItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.synthetic_seed_batches (
             lab_id, batch_code, material_id, source_explant_id, source_culture_id,
             encapsulation_date, encapsulation_method, capsule_matrix,
             sodium_alginate_concentration, calcium_chloride_concentration, hardening_duration,
             additives, storage_conditions, storage_temperature, storage_duration,
             batch_quantity, capsule_integrity, viability_status, conversion_status,
             experiment_id, eln_entry_id, inventory_stock_movement_id, equipment_usage_log_id,
             description, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             COALESCE($6::date, CURRENT_DATE), $7, $8,
             $9, $10, $11,
             $12, $13, $14, $15,
             $16, $17, $18, $19,
             $20, $21, $22, $23,
             $24, $25
           ) RETURNING id`,
          [
            actor.labId,
            input.batchCode.trim(),
            materialId,
            input.sourceExplantId || null,
            input.sourceCultureId || null,
            input.encapsulationDate || null,
            input.encapsulationMethod?.trim() || null,
            input.capsuleMatrix.trim(),
            input.sodiumAlginateConcentration?.trim() || null,
            input.calciumChlorideConcentration?.trim() || null,
            input.hardeningDuration?.trim() || null,
            input.additives?.trim() || null,
            input.storageConditions?.trim() || null,
            input.storageTemperature?.trim() || null,
            input.storageDuration?.trim() || null,
            input.batchQuantity,
            input.capsuleIntegrity?.trim() || null,
            input.viabilityStatus?.trim() || null,
            input.conversionStatus?.trim() || null,
            input.experimentId || null,
            input.elnEntryId || null,
            input.inventoryStockMovementId || null,
            input.equipmentUsageLogId || null,
            input.description?.trim() || null,
            actor.userId,
          ]
        );
        const rowRes = await client.query<SyntheticSeedBatchItem>(
          `SELECT ssb.id, ssb.batch_code AS "batchCode",
                  ssb.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  ssb.source_explant_id AS "sourceExplantId", pe.explant_code AS "sourceExplantCode",
                  ssb.source_culture_id AS "sourceCultureId", c.culture_code AS "sourceCultureCode",
                  ssb.encapsulation_date::text AS "encapsulationDate", ssb.encapsulation_method AS "encapsulationMethod",
                  ssb.capsule_matrix AS "capsuleMatrix", ssb.sodium_alginate_concentration AS "sodiumAlginateConcentration",
                  ssb.calcium_chloride_concentration AS "calciumChlorideConcentration",
                  ssb.hardening_duration AS "hardeningDuration", ssb.additives,
                  ssb.storage_conditions AS "storageConditions", ssb.storage_temperature AS "storageTemperature",
                  ssb.storage_duration AS "storageDuration", ssb.batch_quantity AS "batchQuantity",
                  ssb.capsule_integrity AS "capsuleIntegrity", ssb.viability_status AS "viabilityStatus",
                  ssb.conversion_status AS "conversionStatus",
                  ssb.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  ssb.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  ssb.inventory_stock_movement_id AS "inventoryStockMovementId",
                  ssb.equipment_usage_log_id AS "equipmentUsageLogId",
                  ssb.description, ssb.created_by_user_id AS "createdByUserId", u.full_name AS "createdByName",
                  ssb.created_at::text AS "createdAt"
           FROM public.synthetic_seed_batches ssb
           JOIN public.plant_materials pm ON pm.id = ssb.material_id
           JOIN public.users u ON u.id = ssb.created_by_user_id
           LEFT JOIN public.plant_explants pe ON pe.id = ssb.source_explant_id
           LEFT JOIN public.in_vitro_cultures c ON c.id = ssb.source_culture_id
           LEFT JOIN public.experiments e ON e.id = ssb.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = ssb.eln_entry_id
           WHERE ssb.id = $1`,
          [ins.rows[0]!.id]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'synthetic_seed_batch.created',
          entityType: 'synthetic_seed_batch',
          entityId: ins.rows[0]!.id,
          ipAddress: actor.ipAddress,
          metadata: { materialId, batchCode: input.batchCode.trim(), capsuleMatrix: input.capsuleMatrix },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function createAuthorizedSyntheticSeedTest(
  pool: DbPool,
  actor: PlantMaterialActor,
  batchId: string,
  input: {
    testDate?: string;
    sampleSize?: number | null;
    viabilityPercent?: number | null;
    conversionPercent?: number | null;
    capsuleIntegrity?: string | null;
    convertedRegenerationId?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    notes?: string | null;
  }
): Promise<SyntheticSeedTestItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.synthetic_seed_tests (
             lab_id, batch_id, test_date, sample_size, viability_percent, conversion_percent,
             capsule_integrity, converted_regeneration_id, experiment_id, eln_entry_id,
             notes, performed_by_user_id
           ) VALUES ($1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id`,
          [
            actor.labId,
            batchId,
            input.testDate || null,
            input.sampleSize ?? null,
            input.viabilityPercent ?? null,
            input.conversionPercent ?? null,
            input.capsuleIntegrity?.trim() || null,
            input.convertedRegenerationId || null,
            input.experimentId || null,
            input.elnEntryId || null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );

        await client.query(
          `UPDATE public.synthetic_seed_batches
           SET capsule_integrity = COALESCE($3, capsule_integrity),
               viability_status = CASE WHEN $4::numeric IS NOT NULL THEN ($4::numeric::text || '%') ELSE viability_status END,
               conversion_status = CASE WHEN $5::numeric IS NOT NULL THEN ($5::numeric::text || '%') ELSE conversion_status END,
               updated_at = now()
           WHERE id = $1 AND lab_id = $2`,
          [
            batchId,
            actor.labId,
            input.capsuleIntegrity?.trim() || null,
            input.viabilityPercent ?? null,
            input.conversionPercent ?? null,
          ]
        );

        const rowRes = await client.query<SyntheticSeedTestItem>(
          `SELECT t.id, t.batch_id AS "batchId", t.test_date::text AS "testDate",
                  t.sample_size AS "sampleSize", t.viability_percent::float8 AS "viabilityPercent",
                  t.conversion_percent::float8 AS "conversionPercent", t.capsule_integrity AS "capsuleIntegrity",
                  t.converted_regeneration_id AS "convertedRegenerationId", r.regenerant_code AS "convertedRegenerantCode",
                  t.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  t.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  t.notes, t.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  t.created_at::text AS "createdAt"
           FROM public.synthetic_seed_tests t
           JOIN public.users u ON u.id = t.performed_by_user_id
           LEFT JOIN public.plant_regenerations r ON r.id = t.converted_regeneration_id
           LEFT JOIN public.experiments e ON e.id = t.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = t.eln_entry_id
           WHERE t.id = $1`,
          [ins.rows[0]!.id]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'synthetic_seed_test.created',
          entityType: 'synthetic_seed_batch',
          entityId: batchId,
          ipAddress: actor.ipAddress,
          metadata: { viabilityPercent: input.viabilityPercent ?? null, conversionPercent: input.conversionPercent ?? null },
        });

        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function listAuthorizedSyntheticSeedTests(
  pool: DbPool,
  actor: PlantMaterialActor,
  batchId: string
): Promise<SyntheticSeedTestItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<SyntheticSeedTestItem>(
        `SELECT t.id, t.batch_id AS "batchId", t.test_date::text AS "testDate",
                t.sample_size AS "sampleSize", t.viability_percent::float8 AS "viabilityPercent",
                t.conversion_percent::float8 AS "conversionPercent", t.capsule_integrity AS "capsuleIntegrity",
                t.converted_regeneration_id AS "convertedRegenerationId", r.regenerant_code AS "convertedRegenerantCode",
                t.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                t.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                t.notes, t.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                t.created_at::text AS "createdAt"
         FROM public.synthetic_seed_tests t
         JOIN public.users u ON u.id = t.performed_by_user_id
         LEFT JOIN public.plant_regenerations r ON r.id = t.converted_regeneration_id
         LEFT JOIN public.experiments e ON e.id = t.experiment_id
         LEFT JOIN public.eln_entries eln ON eln.id = t.eln_entry_id
         WHERE t.lab_id = $1 AND t.batch_id = $2
         ORDER BY t.test_date DESC, t.created_at DESC`,
        [actor.labId, batchId]
      );
      return res.rows;
    }
  );
}

// ============================================================================
// Storage & Conservation + Cryogenic Hierarchy + Check Alerts
// ============================================================================

export async function createAuthorizedStorageRecord(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    storageType: MaterialStorageType;
    storageLocationId?: string | null;
    storageLocationText?: string | null;
    cryoTank?: string | null;
    cryoRack?: string | null;
    cryoBox?: string | null;
    cryoTube?: string | null;
    temperatureC?: number | null;
    startDate?: string;
    nextCheckDate?: string | null;
    responsibleUserId?: string;
    containerOrTubeCode?: string | null;
    quantity?: number;
    unit?: string | null;
    description?: string | null;
  }
): Promise<MaterialStorageRecordItem> {
  const responsibleId = input.responsibleUserId ?? actor.userId;
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        await verifyLabMember(client, responsibleId, actor.labId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.material_storage_records (
             lab_id, material_id, storage_type, storage_location_id, storage_location_text,
             cryo_tank, cryo_rack, cryo_box, cryo_tube, temperature_c,
             start_date, next_check_date, responsible_user_id, container_or_tube_code,
             quantity, unit, status, description, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10,
             COALESCE($11::date, CURRENT_DATE), $12, $13, $14,
             $15, $16, 'active', $17, $18
           ) RETURNING id`,
          [
            actor.labId,
            materialId,
            input.storageType,
            input.storageLocationId || null,
            input.storageLocationText?.trim() || null,
            input.cryoTank?.trim() || null,
            input.cryoRack?.trim() || null,
            input.cryoBox?.trim() || null,
            input.cryoTube?.trim() || null,
            input.temperatureC ?? null,
            input.startDate || null,
            input.nextCheckDate || null,
            responsibleId,
            input.containerOrTubeCode?.trim() || null,
            input.quantity ?? 0,
            input.unit?.trim() || null,
            input.description?.trim() || null,
            actor.userId,
          ]
        );
        const recId = ins.rows[0]!.id;

        const locSummary = [
          input.storageLocationText,
          input.cryoTank ? `Tank:${input.cryoTank}` : null,
          input.cryoRack ? `Raf:${input.cryoRack}` : null,
          input.cryoBox ? `Kutu:${input.cryoBox}` : null,
          input.cryoTube ? `Tüp:${input.cryoTube}` : null,
        ].filter(Boolean).join(' / ') || input.storageType;

        await client.query(
          `INSERT INTO public.material_storage_movements (
             lab_id, storage_record_id, movement_type, to_location_text, quantity_delta,
             performed_by_user_id, notes
           ) VALUES ($1, $2, 'initial_placement', $3, $4, $5, 'İlk muhafaza yerleşimi')`,
          [actor.labId, recId, locSummary, input.quantity ?? 0, actor.userId]
        );

        const rowRes = await client.query<MaterialStorageRecordItem>(
          `SELECT msr.id, msr.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  msr.storage_type AS "storageType", msr.storage_location_id AS "storageLocationId",
                  loc.location_code AS "storageLocationCode", msr.storage_location_text AS "storageLocationText",
                  msr.cryo_tank AS "cryoTank", msr.cryo_rack AS "cryoRack",
                  msr.cryo_box AS "cryoBox", msr.cryo_tube AS "cryoTube",
                  msr.temperature_c::float8 AS "temperatureC", msr.start_date::text AS "startDate",
                  msr.next_check_date::text AS "nextCheckDate", msr.last_checked_at::text AS "lastCheckedAt",
                  msr.responsible_user_id AS "responsibleUserId", u.full_name AS "responsibleUserName",
                  msr.container_or_tube_code AS "containerOrTubeCode", msr.quantity::float8 AS quantity, msr.unit,
                  msr.status, msr.description, msr.created_at::text AS "createdAt", msr.updated_at::text AS "updatedAt"
           FROM public.material_storage_records msr
           JOIN public.plant_materials pm ON pm.id = msr.material_id
           JOIN public.users u ON u.id = msr.responsible_user_id
           LEFT JOIN public.storage_locations loc ON loc.id = msr.storage_location_id
           WHERE msr.id = $1`,
          [recId]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'material_storage.created',
          entityType: 'material_storage',
          entityId: recId,
          ipAddress: actor.ipAddress,
          metadata: { materialId, storageType: input.storageType },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function transferOrUpdateAuthorizedStorageRecord(
  pool: DbPool,
  actor: PlantMaterialActor,
  storageRecordId: string,
  input: {
    movementType: 'transfer' | 'check' | 'quantity_adjustment' | 'status_change';
    storageLocationId?: string | null;
    storageLocationText?: string | null;
    cryoTank?: string | null;
    cryoRack?: string | null;
    cryoBox?: string | null;
    cryoTube?: string | null;
    nextCheckDate?: string | null;
    quantityDelta?: number;
    status?: MaterialStorageStatus;
    notes?: string | null;
  }
): Promise<MaterialStorageRecordItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        const curRes = await client.query<{
          id: string;
          quantity: string;
          storage_location_text: string | null;
          cryo_tank: string | null;
          cryo_rack: string | null;
          cryo_box: string | null;
          cryo_tube: string | null;
        }>(
          `SELECT id, quantity::text, storage_location_text, cryo_tank, cryo_rack, cryo_box, cryo_tube
           FROM public.material_storage_records WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
          [storageRecordId, actor.labId]
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new AppError(404, 'STORAGE_RECORD_NOT_FOUND', 'Saklama kaydı bulunamadı.');
        }

        const nextQty = Number(cur.quantity) + (input.quantityDelta ?? 0);
        if (nextQty < 0) {
          throw new AppError(409, 'NEGATIVE_STORAGE_QUANTITY', 'Saklama miktarı sıfırın altına düşemez.');
        }

        const fromLoc = [cur.storage_location_text, cur.cryo_tank, cur.cryo_rack, cur.cryo_box, cur.cryo_tube].filter(Boolean).join(' / ') || null;
        const toLoc = [
          input.storageLocationText ?? cur.storage_location_text,
          input.cryoTank ?? cur.cryo_tank,
          input.cryoRack ?? cur.cryo_rack,
          input.cryoBox ?? cur.cryo_box,
          input.cryoTube ?? cur.cryo_tube,
        ].filter(Boolean).join(' / ') || null;

        await client.query(
          `INSERT INTO public.material_storage_movements (
             lab_id, storage_record_id, movement_type, from_location_text, to_location_text,
             quantity_delta, performed_by_user_id, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            actor.labId,
            storageRecordId,
            input.movementType,
            fromLoc,
            toLoc,
            input.quantityDelta ?? 0,
            actor.userId,
            input.notes?.trim() || null,
          ]
        );

        await client.query(
          `UPDATE public.material_storage_records
           SET storage_location_id = COALESCE($3, storage_location_id),
               storage_location_text = COALESCE($4, storage_location_text),
               cryo_tank = COALESCE($5, cryo_tank),
               cryo_rack = COALESCE($6, cryo_rack),
               cryo_box = COALESCE($7, cryo_box),
               cryo_tube = COALESCE($8, cryo_tube),
               next_check_date = COALESCE($9::date, next_check_date),
               last_checked_at = CASE WHEN $10 = 'check' THEN now() ELSE last_checked_at END,
               quantity = $11,
               status = COALESCE($12, status),
               updated_at = now()
           WHERE id = $1 AND lab_id = $2`,
          [
            storageRecordId,
            actor.labId,
            input.storageLocationId ?? null,
            input.storageLocationText ?? null,
            input.cryoTank ?? null,
            input.cryoRack ?? null,
            input.cryoBox ?? null,
            input.cryoTube ?? null,
            input.nextCheckDate ?? null,
            input.movementType,
            nextQty,
            input.status ?? null,
          ]
        );

        const rowRes = await client.query<MaterialStorageRecordItem>(
          `SELECT msr.id, msr.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  msr.storage_type AS "storageType", msr.storage_location_id AS "storageLocationId",
                  loc.location_code AS "storageLocationCode", msr.storage_location_text AS "storageLocationText",
                  msr.cryo_tank AS "cryoTank", msr.cryo_rack AS "cryoRack",
                  msr.cryo_box AS "cryoBox", msr.cryo_tube AS "cryoTube",
                  msr.temperature_c::float8 AS "temperatureC", msr.start_date::text AS "startDate",
                  msr.next_check_date::text AS "nextCheckDate", msr.last_checked_at::text AS "lastCheckedAt",
                  msr.responsible_user_id AS "responsibleUserId", u.full_name AS "responsibleUserName",
                  msr.container_or_tube_code AS "containerOrTubeCode", msr.quantity::float8 AS quantity, msr.unit,
                  msr.status, msr.description, msr.created_at::text AS "createdAt", msr.updated_at::text AS "updatedAt"
           FROM public.material_storage_records msr
           JOIN public.plant_materials pm ON pm.id = msr.material_id
           JOIN public.users u ON u.id = msr.responsible_user_id
           LEFT JOIN public.storage_locations loc ON loc.id = msr.storage_location_id
           WHERE msr.id = $1`,
          [storageRecordId]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: `material_storage.${input.movementType}`,
          entityType: 'material_storage',
          entityId: storageRecordId,
          ipAddress: actor.ipAddress,
          metadata: { fromLoc, toLoc, quantityDelta: input.quantityDelta ?? 0 },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function listAuthorizedStorageMovements(
  pool: DbPool,
  actor: PlantMaterialActor,
  storageRecordId: string
): Promise<MaterialStorageMovementItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<MaterialStorageMovementItem>(
        `SELECT m.id, m.storage_record_id AS "storageRecordId", m.movement_type AS "movementType",
                m.from_location_text AS "fromLocationText", m.to_location_text AS "toLocationText",
                m.quantity_delta::float8 AS "quantityDelta",
                m.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                m.notes, m.occurred_at::text AS "occurredAt"
         FROM public.material_storage_movements m
         JOIN public.users u ON u.id = m.performed_by_user_id
         WHERE m.lab_id = $1 AND m.storage_record_id = $2
         ORDER BY m.occurred_at DESC`,
        [actor.labId, storageRecordId]
      );
      return res.rows;
    }
  );
}

export async function listAuthorizedStorageAlerts(
  pool: DbPool,
  actor: PlantMaterialActor,
  withinDays = 14
): Promise<StorageAlertItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<StorageAlertItem>(
        `SELECT msr.id AS "storageRecordId", msr.material_id AS "materialId",
                pm.material_code AS "materialCode", pm.name AS "materialName",
                msr.storage_type AS "storageType", msr.storage_location_text AS "storageLocationText",
                msr.next_check_date::text AS "nextCheckDate",
                (msr.next_check_date - CURRENT_DATE)::int AS "daysUntilDue",
                CASE WHEN msr.next_check_date < CURRENT_DATE THEN 'overdue' ELSE 'due_soon' END AS "alertSeverity"
         FROM public.material_storage_records msr
         JOIN public.plant_materials pm ON pm.id = msr.material_id
         WHERE msr.lab_id = $1
           AND msr.status = 'active'
           AND msr.next_check_date IS NOT NULL
           AND msr.next_check_date <= (CURRENT_DATE + ($2::int * INTERVAL '1 day'))
         ORDER BY msr.next_check_date ASC`,
        [actor.labId, withinDays]
      );
      return res.rows;
    }
  );
}

// ============================================================================
// Ploidy & Genetic Verification
// ============================================================================

export async function createAuthorizedPloidyVerification(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    testType: PloidyTestType;
    testDate?: string;
    methodUsed?: string | null;
    resultSummary: string;
    ploidyResult?: string | null;
    verificationStatus?: PloidyVerificationStatus;
    datasetId?: string | null;
    experimentId?: string | null;
    elnEntryId?: string | null;
    documentName?: string | null;
    documentUrlOrPath?: string | null;
  }
): Promise<PlantPloidyVerificationItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const status = input.verificationStatus ?? 'verified';
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.plant_ploidy_verifications (
             lab_id, material_id, test_type, test_date, method_used, result_summary,
             ploidy_result, verification_status, dataset_id, experiment_id, eln_entry_id,
             document_name, document_url_or_path, performed_by_user_id
           ) VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING id`,
          [
            actor.labId,
            materialId,
            input.testType,
            input.testDate || null,
            input.methodUsed?.trim() || null,
            input.resultSummary.trim(),
            input.ploidyResult?.trim() || null,
            status,
            input.datasetId || null,
            input.experimentId || null,
            input.elnEntryId || null,
            input.documentName?.trim() || null,
            input.documentUrlOrPath?.trim() || null,
            actor.userId,
          ]
        );

        // Update latest known ploidy on the main record without deleting history
        if (status === 'verified' && input.ploidyResult?.trim()) {
          await client.query(
            `UPDATE public.plant_materials SET ploidy = $3, updated_at = now() WHERE id = $1 AND lab_id = $2`,
            [materialId, actor.labId, input.ploidyResult.trim()]
          );
        }

        const rowRes = await client.query<PlantPloidyVerificationItem>(
          `SELECT pv.id, pv.material_id AS "materialId", pv.test_type AS "testType",
                  pv.test_date::text AS "testDate", pv.method_used AS "methodUsed",
                  pv.result_summary AS "resultSummary", pv.ploidy_result AS "ploidyResult",
                  pv.verification_status AS "verificationStatus",
                  pv.dataset_id AS "datasetId", d.dataset_code AS "datasetCode",
                  pv.experiment_id AS "experimentId", e.experiment_code AS "experimentCode",
                  pv.eln_entry_id AS "elnEntryId", eln.entry_code AS "elnEntryCode",
                  pv.document_name AS "documentName", pv.document_url_or_path AS "documentUrlOrPath",
                  pv.performed_by_user_id AS "performedByUserId", u.full_name AS "performedByName",
                  pv.created_at::text AS "createdAt"
           FROM public.plant_ploidy_verifications pv
           JOIN public.users u ON u.id = pv.performed_by_user_id
           LEFT JOIN public.scientific_datasets d ON d.id = pv.dataset_id
           LEFT JOIN public.experiments e ON e.id = pv.experiment_id
           LEFT JOIN public.eln_entries eln ON eln.id = pv.eln_entry_id
           WHERE pv.id = $1`,
          [ins.rows[0]!.id]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_ploidy_verification.created',
          entityType: 'plant_material',
          entityId: materialId,
          ipAddress: actor.ipAddress,
          metadata: { testType: input.testType, ploidyResult: input.ploidyResult ?? null, status },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

// ============================================================================
// Cross-Module Links & History
// ============================================================================

export async function linkAuthorizedMaterialToExperiment(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: {
    experimentId: string;
    seedLotId?: string | null;
    explantId?: string | null;
    cultureId?: string | null;
    roleInExperiment?: string;
    notes?: string | null;
  }
): Promise<PlantMaterialExperimentLinkItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_experiments (
             lab_id, material_id, experiment_id, seed_lot_id, explant_id, culture_id,
             role_in_experiment, notes, linked_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          [
            actor.labId,
            materialId,
            input.experimentId,
            input.seedLotId || null,
            input.explantId || null,
            input.cultureId || null,
            input.roleInExperiment?.trim() || 'tested_material',
            input.notes?.trim() || null,
            actor.userId,
          ]
        );
        const rowRes = await client.query<PlantMaterialExperimentLinkItem>(
          `SELECT pme.id, pme.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                  pme.experiment_id AS "experimentId", e.experiment_code AS "experimentCode", e.title AS "experimentTitle",
                  e.status AS "experimentStatus",
                  pme.seed_lot_id AS "seedLotId", sl.lot_code AS "seedLotCode",
                  pme.explant_id AS "explantId", pe.explant_code AS "explantCode",
                  pme.culture_id AS "cultureId", c.culture_code AS "cultureCode",
                  pme.role_in_experiment AS "roleInExperiment", pme.notes, pme.linked_at::text AS "linkedAt"
           FROM public.plant_material_experiments pme
           JOIN public.plant_materials pm ON pm.id = pme.material_id
           JOIN public.experiments e ON e.id = pme.experiment_id
           LEFT JOIN public.seed_lots sl ON sl.id = pme.seed_lot_id
           LEFT JOIN public.plant_explants pe ON pe.id = pme.explant_id
           LEFT JOIN public.in_vitro_cultures c ON c.id = pme.culture_id
           WHERE pme.id = $1`,
          [ins.rows[0]!.id]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_material.experiment_linked',
          entityType: 'plant_material',
          entityId: materialId,
          ipAddress: actor.ipAddress,
          metadata: { experimentId: input.experimentId },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function linkAuthorizedMaterialToDataset(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: { datasetId: string; cultureStage?: string | null; treatmentNote?: string | null }
): Promise<PlantMaterialDatasetLinkItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_dataset_links (
             lab_id, material_id, dataset_id, culture_stage, treatment_note, linked_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [
            actor.labId,
            materialId,
            input.datasetId,
            input.cultureStage?.trim() || null,
            input.treatmentNote?.trim() || null,
            actor.userId,
          ]
        );
        const rowRes = await client.query<PlantMaterialDatasetLinkItem>(
          `SELECT pmd.id, pmd.material_id AS "materialId", pmd.dataset_id AS "datasetId",
                  d.dataset_code AS "datasetCode", d.title AS "datasetTitle", d.status AS "datasetStatus",
                  pmd.culture_stage AS "cultureStage", pmd.treatment_note AS "treatmentNote",
                  pmd.linked_at::text AS "linkedAt"
           FROM public.plant_material_dataset_links pmd
           JOIN public.scientific_datasets d ON d.id = pmd.dataset_id
           WHERE pmd.id = $1`,
          [ins.rows[0]!.id]
        );
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'plant_material.dataset_linked',
          entityType: 'plant_material',
          entityId: materialId,
          ipAddress: actor.ipAddress,
          metadata: { datasetId: input.datasetId },
        });
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function linkAuthorizedMaterialToEquipment(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  input: { equipmentId: string; equipmentUsageLogId?: string | null; processStage?: string | null; notes?: string | null }
): Promise<PlantMaterialEquipmentLinkItem> {
  return withPlantMaterialWriteDb(pool, actor, async (client) => {
      try {
        await assertMaterialExists(client, actor.labId, materialId);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.plant_material_equipment_links (
             lab_id, material_id, equipment_id, equipment_usage_log_id, process_stage, notes, linked_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            actor.labId,
            materialId,
            input.equipmentId,
            input.equipmentUsageLogId || null,
            input.processStage?.trim() || null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );
        const rowRes = await client.query<PlantMaterialEquipmentLinkItem>(
          `SELECT pmel.id, pmel.material_id AS "materialId", pmel.equipment_id AS "equipmentId",
                  eq.equipment_code AS "equipmentCode", eq.name AS "equipmentName",
                  pmel.equipment_usage_log_id AS "equipmentUsageLogId",
                  pmel.process_stage AS "processStage", pmel.notes, pmel.linked_at::text AS "linkedAt"
           FROM public.plant_material_equipment_links pmel
           JOIN public.equipment eq ON eq.id = pmel.equipment_id
           WHERE pmel.id = $1`,
          [ins.rows[0]!.id]
        );
        return rowRes.rows[0]!;
      } catch (err) {
        mapPgError(err);
      }
    }
  );
}

export async function listAuthorizedMaterialHistory(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string
): Promise<Array<{ id: string; eventType: string; actorName: string; metadata: Record<string, unknown>; createdAt: string }>> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertMaterialExists(client, actor.labId, materialId);
      const res = await client.query<{
        id: string;
        eventType: string;
        actorName: string;
        metadata: Record<string, unknown>;
        createdAt: string;
      }>(
        `SELECT al.id, al.event_type AS "eventType", u.full_name AS "actorName",
                al.metadata, al.created_at::text AS "createdAt"
         FROM public.audit_logs al
         JOIN public.users u ON u.id = al.actor_user_id
         WHERE al.lab_id = $1 AND al.entity_id = $2
         ORDER BY al.created_at DESC
         LIMIT 100`,
        [actor.labId, materialId]
      );
      return res.rows;
    }
  );
}

export async function listAuthorizedMaterialsBySampleId(
  pool: DbPool,
  actor: PlantMaterialActor,
  sampleId: string
): Promise<Array<{ materialId: string; materialCode: string; name: string; materialType: string; genotype: string | null; ploidy: string | null; relationshipNote: string | null }>> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<{
        materialId: string;
        materialCode: string;
        name: string;
        materialType: string;
        genotype: string | null;
        ploidy: string | null;
        relationshipNote: string | null;
      }>(
        `SELECT pm.id AS "materialId", pm.material_code AS "materialCode", pm.name,
                pm.material_type AS "materialType", pm.genotype, pm.ploidy,
                pms.relationship_note AS "relationshipNote"
         FROM public.plant_material_samples pms
         JOIN public.plant_materials pm ON pm.id = pms.material_id
         WHERE pms.lab_id = $1 AND pms.sample_id = $2
         ORDER BY pms.linked_at DESC`,
        [actor.labId, sampleId]
      );
      return res.rows;
    }
  );
}

export async function listAuthorizedMaterialsByExperimentId(
  pool: DbPool,
  actor: PlantMaterialActor,
  experimentId: string
): Promise<PlantMaterialExperimentLinkItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<PlantMaterialExperimentLinkItem>(
        `SELECT pme.id, pme.material_id AS "materialId", pm.material_code AS "materialCode", pm.name AS "materialName",
                pme.experiment_id AS "experimentId", e.experiment_code AS "experimentCode", e.title AS "experimentTitle",
                e.status AS "experimentStatus",
                pme.seed_lot_id AS "seedLotId", sl.lot_code AS "seedLotCode",
                pme.explant_id AS "explantId", pe.explant_code AS "explantCode",
                pme.culture_id AS "cultureId", c.culture_code AS "cultureCode",
                pme.role_in_experiment AS "roleInExperiment", pme.notes, pme.linked_at::text AS "linkedAt"
         FROM public.plant_material_experiments pme
         JOIN public.plant_materials pm ON pm.id = pme.material_id
         JOIN public.experiments e ON e.id = pme.experiment_id
         LEFT JOIN public.seed_lots sl ON sl.id = pme.seed_lot_id
         LEFT JOIN public.plant_explants pe ON pe.id = pme.explant_id
         LEFT JOIN public.in_vitro_cultures c ON c.id = pme.culture_id
         WHERE pme.lab_id = $1 AND pme.experiment_id = $2
         ORDER BY pme.linked_at DESC`,
        [actor.labId, experimentId]
      );
      return res.rows;
    }
  );
}

export async function listAuthorizedMaterialsByDatasetId(
  pool: DbPool,
  actor: PlantMaterialActor,
  datasetId: string
): Promise<Array<{ materialId: string; materialCode: string; name: string; genotype: string | null; ploidy: string | null; cultureStage: string | null; treatmentNote: string | null }>> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<{
        materialId: string;
        materialCode: string;
        name: string;
        genotype: string | null;
        ploidy: string | null;
        cultureStage: string | null;
        treatmentNote: string | null;
      }>(
        `SELECT pm.id AS "materialId", pm.material_code AS "materialCode", pm.name,
                pm.genotype, pm.ploidy, pmd.culture_stage AS "cultureStage", pmd.treatment_note AS "treatmentNote"
         FROM public.plant_material_dataset_links pmd
         JOIN public.plant_materials pm ON pm.id = pmd.material_id
         WHERE pmd.lab_id = $1 AND pmd.dataset_id = $2
         ORDER BY pmd.linked_at DESC`,
        [actor.labId, datasetId]
      );
      return res.rows;
    }
  );
}

export async function unarchiveAuthorizedPlantMaterial(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string
): Promise<PlantMaterialSummaryItem> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_PLANT_MATERIAL_UNARCHIVE',
      'Arşivlenmiş bitkisel materyali yalnızca laboratuvar yöneticisi (lab_admin) arşivden çıkarabilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<{ id: string; material_code: string }>(
        `UPDATE public.plant_materials
         SET status = 'active', archived_at = NULL, updated_at = now()
         WHERE id = $1 AND lab_id = $2
         RETURNING id, material_code`,
        [materialId, actor.labId]
      );
      if (res.rowCount === 0) {
        throw new AppError(404, 'PLANT_MATERIAL_NOT_FOUND', 'Bitkisel materyal bulunamadı.');
      }
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'plant_material.unarchived',
        entityType: 'plant_material',
        entityId: materialId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { materialCode: res.rows[0]!.material_code },
      });
      const detail = await getAuthorizedPlantMaterialById(pool, actor, materialId);
      return detail;
    }
  );
}

export async function deleteAuthorizedPlantMaterial(
  pool: DbPool,
  actor: PlantMaterialActor,
  materialId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; materialCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_PLANT_MATERIAL_DELETE',
      'Bitkisel materyal kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existingRes = await client.query<{ id: string; material_code: string; name: string; status: string }>(
        `SELECT id, material_code, name, status
         FROM public.plant_materials
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [materialId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'PLANT_MATERIAL_NOT_FOUND', 'Silinecek bitkisel materyal bulunamadı.');
      }

      const depRes = await client.query<{
        seed_lots: number;
        explants: number;
        cultures: number;
        regenerations: number;
        synthetic_seeds: number;
        storage_records: number;
        ploidy: number;
        sample_links: number;
        experiment_links: number;
        dataset_links: number;
        equipment_links: number;
        relationships: number;
        quality_events: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.seed_lots WHERE material_id = $1 AND lab_id = $2) AS seed_lots,
           (SELECT COUNT(*)::int FROM public.plant_explants WHERE material_id = $1 AND lab_id = $2) AS explants,
           (SELECT COUNT(*)::int FROM public.in_vitro_cultures WHERE material_id = $1 AND lab_id = $2) AS cultures,
           (SELECT COUNT(*)::int FROM public.plant_regenerations WHERE (material_id = $1 OR generated_material_id = $1) AND lab_id = $2) AS regenerations,
           (SELECT COUNT(*)::int FROM public.synthetic_seed_batches WHERE material_id = $1 AND lab_id = $2) AS synthetic_seeds,
           (SELECT COUNT(*)::int FROM public.material_storage_records WHERE material_id = $1 AND lab_id = $2) AS storage_records,
           (SELECT COUNT(*)::int FROM public.plant_ploidy_verifications WHERE material_id = $1 AND lab_id = $2) AS ploidy,
           (SELECT COUNT(*)::int FROM public.plant_material_samples WHERE material_id = $1 AND lab_id = $2) AS sample_links,
           (SELECT COUNT(*)::int FROM public.plant_material_experiments WHERE material_id = $1 AND lab_id = $2) AS experiment_links,
           (SELECT COUNT(*)::int FROM public.plant_material_dataset_links WHERE material_id = $1 AND lab_id = $2) AS dataset_links,
           (SELECT COUNT(*)::int FROM public.plant_material_equipment_links WHERE material_id = $1 AND lab_id = $2) AS equipment_links,
           (SELECT COUNT(*)::int FROM public.plant_material_relationships WHERE (parent_material_id = $1 OR child_material_id = $1) AND lab_id = $2) AS relationships,
           (SELECT COUNT(*)::int FROM public.quality_events WHERE plant_material_id = $1 AND lab_id = $2) AS quality_events`,
        [materialId, actor.labId]
      );
      const c = depRes.rows[0] ?? {
        seed_lots: 0,
        explants: 0,
        cultures: 0,
        regenerations: 0,
        synthetic_seeds: 0,
        storage_records: 0,
        ploidy: 0,
        sample_links: 0,
        experiment_links: 0,
        dataset_links: 0,
        equipment_links: 0,
        relationships: 0,
        quality_events: 0,
      };
      const dependencies: Record<string, number> = {};
      if (c.seed_lots > 0) dependencies.seedLots = c.seed_lots;
      if (c.explants > 0) dependencies.explants = c.explants;
      if (c.cultures > 0) dependencies.cultures = c.cultures;
      if (c.regenerations > 0) dependencies.regenerations = c.regenerations;
      if (c.synthetic_seeds > 0) dependencies.syntheticSeedBatches = c.synthetic_seeds;
      if (c.storage_records > 0) dependencies.storageRecords = c.storage_records;
      if (c.ploidy > 0) dependencies.ploidyVerifications = c.ploidy;
      if (c.sample_links > 0) dependencies.sampleLinks = c.sample_links;
      if (c.experiment_links > 0) dependencies.experimentLinks = c.experiment_links;
      if (c.dataset_links > 0) dependencies.datasetLinks = c.dataset_links;
      if (c.equipment_links > 0) dependencies.equipmentLinks = c.equipment_links;
      if (c.relationships > 0) dependencies.pedigreeLinks = c.relationships;
      if (c.quality_events > 0) dependencies.qualityEvents = c.quality_events;

      const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);
      if (totalDependencies > 0 && !options?.force) {
        throw new AppError(
          409,
          'PLANT_MATERIAL_HAS_DEPENDENCIES',
          `Bu bitkisel materyale bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}). Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayın veya materyali arşivleyin.`,
          {
            totalDependencies,
            dependencies,
            canForceDelete: true,
            canArchive: existing.status !== 'archived',
          }
        );
      }

      if (options?.force) {
        await client.query(
          `UPDATE public.quality_events
           SET plant_material_id = CASE WHEN plant_material_id = $1 THEN NULL ELSE plant_material_id END,
               culture_id = CASE WHEN culture_id IN (SELECT id FROM public.in_vitro_cultures WHERE material_id = $1 AND lab_id = $2) THEN NULL ELSE culture_id END
           WHERE lab_id = $2 AND (plant_material_id = $1 OR culture_id IN (SELECT id FROM public.in_vitro_cultures WHERE material_id = $1 AND lab_id = $2))`,
          [materialId, actor.labId]
        );
        await client.query(
          `DELETE FROM public.storage_slot_assignments
           WHERE lab_id = $2 AND target_type = 'plant_material_storage'
             AND target_id IN (SELECT id FROM public.material_storage_records WHERE material_id = $1 AND lab_id = $2)`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.plant_material_equipment_links WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(`DELETE FROM public.plant_material_dataset_links WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(`DELETE FROM public.plant_material_experiments WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(`DELETE FROM public.plant_ploidy_verifications WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(
          `DELETE FROM public.material_storage_movements
           WHERE lab_id = $2 AND storage_record_id IN (SELECT id FROM public.material_storage_records WHERE material_id = $1 AND lab_id = $2)`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.material_storage_records WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(
          `DELETE FROM public.synthetic_seed_tests
           WHERE lab_id = $2 AND synthetic_seed_batch_id IN (SELECT id FROM public.synthetic_seed_batches WHERE material_id = $1 AND lab_id = $2)`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.synthetic_seed_batches WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(
          `UPDATE public.plant_regenerations SET generated_material_id = NULL WHERE generated_material_id = $1 AND lab_id = $2`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.plant_regenerations WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(
          `DELETE FROM public.subculture_events
           WHERE lab_id = $2 AND (
             parent_culture_id IN (SELECT id FROM public.in_vitro_cultures WHERE material_id = $1 AND lab_id = $2)
             OR child_culture_id IN (SELECT id FROM public.in_vitro_cultures WHERE material_id = $1 AND lab_id = $2)
           )`,
          [materialId, actor.labId]
        );
        await client.query(
          `UPDATE public.in_vitro_cultures SET parent_culture_id = NULL WHERE material_id = $1 AND lab_id = $2`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.in_vitro_cultures WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(`DELETE FROM public.plant_explants WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(
          `DELETE FROM public.seed_lot_movements
           WHERE lab_id = $2 AND seed_lot_id IN (SELECT id FROM public.seed_lots WHERE material_id = $1 AND lab_id = $2)`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.seed_lots WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
        await client.query(
          `DELETE FROM public.plant_material_relationships WHERE (parent_material_id = $1 OR child_material_id = $1) AND lab_id = $2`,
          [materialId, actor.labId]
        );
        await client.query(`DELETE FROM public.plant_material_samples WHERE material_id = $1 AND lab_id = $2`, [materialId, actor.labId]);
      }

      await client.query(`DELETE FROM public.plant_materials WHERE id = $1 AND lab_id = $2`, [materialId, actor.labId]);

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'plant_material.deleted',
        entityType: 'plant_material',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          materialCode: existing.material_code,
          name: existing.name,
          force: Boolean(options?.force),
          cleanedDependencies: dependencies,
        },
      });

      return {
        deletedId: existing.id,
        materialCode: existing.material_code,
        cleanedDependencies: dependencies,
      };
    }
  );
}
