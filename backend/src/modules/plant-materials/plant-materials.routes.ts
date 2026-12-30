import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import {
  archiveAuthorizedPlantMaterial,
  createAuthorizedExplant,
  createAuthorizedInVitroCulture,
  createAuthorizedMaterialRelationship,
  createAuthorizedPlantMaterial,
  createAuthorizedPloidyVerification,
  createAuthorizedRegeneration,
  createAuthorizedSeedLot,
  createAuthorizedStorageRecord,
  createAuthorizedSubculture,
  createAuthorizedSyntheticSeedBatch,
  createAuthorizedSyntheticSeedTest,
  deleteAuthorizedPlantMaterial,
  getAuthorizedMaterialPedigreeTree,
  getAuthorizedPlantMaterialById,
  linkAuthorizedMaterialToDataset,
  linkAuthorizedMaterialToEquipment,
  linkAuthorizedMaterialToExperiment,
  linkAuthorizedSampleToMaterial,
  listAuthorizedMaterialHistory,
  listAuthorizedMaterialsByDatasetId,
  listAuthorizedMaterialsByExperimentId,
  listAuthorizedMaterialsBySampleId,
  listAuthorizedPlantMaterials,
  listAuthorizedSeedLotMovements,
  listAuthorizedStorageAlerts,
  listAuthorizedStorageMovements,
  listAuthorizedSyntheticSeedTests,
  recordAuthorizedSeedLotMovement,
  transferOrUpdateAuthorizedStorageRecord,
  unarchiveAuthorizedPlantMaterial,
  updateAuthorizedInVitroCulture,
  updateAuthorizedPlantMaterial,
  updateAuthorizedRegeneration,
} from './plant-materials.service.js';
import {
  createAuthorizedMediaBatch,
  createAuthorizedMediaRecipe,
  deleteAuthorizedMediaBatch,
  deleteAuthorizedMediaRecipe,
  getAuthorizedContaminationAnalytics,
  getAuthorizedMediaRecipeById,
  listAuthorizedMediaBatches,
  listAuthorizedMediaRecipes,
  listMediaRecipePresets,
  scaleAuthorizedMediaRecipe,
  updateAuthorizedMediaBatch,
  updateAuthorizedMediaRecipe,
} from './media-recipes.service.js';
import type { PlantMaterialActor } from './plant-materials.types.js';

const UuidParamSchema = z.object({ id: z.string().uuid() });
const LotParamSchema = z.object({ lotId: z.string().uuid() });
const CultureParamSchema = z.object({ cultureId: z.string().uuid() });
const RegenParamSchema = z.object({ regenerationId: z.string().uuid() });
const BatchParamSchema = z.object({ batchId: z.string().uuid() });
const StorageParamSchema = z.object({ storageId: z.string().uuid() });

const MaterialStatusEnum = z.enum(['active', 'in_culture', 'regenerating', 'stored', 'depleted', 'archived']);
const StorageTypeEnum = z.enum([
  'room_temperature',
  'cold_storage',
  'controlled_temperature',
  'deep_freezer',
  'cryogenic',
  'in_vitro_slow_growth',
  'other',
]);

const ListMaterialsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  materialType: z.string().trim().max(64).optional(),
  genotype: z.string().trim().max(160).optional(),
  projectId: z.string().uuid().optional(),
  status: MaterialStatusEnum.optional(),
  storageType: StorageTypeEnum.optional(),
  sortBy: z.enum(['createdAt', 'materialCode', 'name', 'updatedAt']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const CreateMaterialSchema = z.object({
  materialCode: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(240),
  materialType: z.string().trim().regex(/^[a-z0-9_]{2,64}$/),
  scientificName: z.string().trim().max(200).nullable().optional(),
  genus: z.string().trim().max(120).nullable().optional(),
  species: z.string().trim().max(120).nullable().optional(),
  subspecies: z.string().trim().max(120).nullable().optional(),
  cultivarOrLine: z.string().trim().max(160).nullable().optional(),
  genotype: z.string().trim().max(160).nullable().optional(),
  ploidy: z.string().trim().max(64).nullable().optional(),
  geneticSource: z.string().trim().max(2000).nullable().optional(),
  providerInstitutionOrPerson: z.string().trim().max(240).nullable().optional(),
  acquisitionDate: z.string().trim().nullable().optional(),
  labEntryDate: z.string().trim().nullable().optional(),
  responsibleResearcherId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  primarySampleId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  status: MaterialStatusEnum.optional(),
});

const UpdateMaterialSchema = CreateMaterialSchema.partial()
  .omit({ materialCode: true })
  .extend({ responsibleResearcherId: z.string().uuid().optional() });

const RelationshipSchema = z.object({
  sourceMaterialId: z.string().uuid(),
  relationshipType: z.enum([
    'maternal_parent',
    'paternal_parent',
    'cross_progeny',
    'selfing_progeny',
    'selection',
    'mutation_or_transformation',
    'tissue_culture_derived',
    'regeneration_derived',
    'subculture_or_propagation',
  ]),
  operationDate: z.string().trim().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const CreateSeedLotSchema = z.object({
  lotCode: z.string().trim().min(2).max(64),
  harvestDate: z.string().trim().nullable().optional(),
  productionYear: z.coerce.number().int().min(1900).max(2200).nullable().optional(),
  initialQuantity: z.coerce.number().min(0),
  unit: z.string().trim().min(1).max(32).optional(),
  storageLocationId: z.string().uuid().nullable().optional(),
  storageLocationText: z.string().trim().max(200).nullable().optional(),
  storageTemperature: z.string().trim().max(64).nullable().optional(),
  humidityPercent: z.coerce.number().min(0).max(100).nullable().optional(),
  germinationRate: z.coerce.number().min(0).max(100).nullable().optional(),
  germinationTestDate: z.string().trim().nullable().optional(),
  viabilityStatus: z.enum(['viable', 'low_viability', 'non_viable', 'untested', 'archived']).optional(),
  responsibleUserId: z.string().uuid().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const SeedLotMovementSchema = z.object({
  movementType: z.enum([
    'initial_stock',
    'addition',
    'usage',
    'sowing',
    'transfer',
    'disposal',
    'loss',
    'germination_test',
  ]),
  quantityChange: z.coerce.number().min(0).optional(),
  germinationRate: z.coerce.number().min(0).max(100).nullable().optional(),
  germinationTestDate: z.string().trim().nullable().optional(),
  viabilityStatus: z.enum(['viable', 'low_viability', 'non_viable', 'untested', 'archived']).nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  sampleId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const CreateExplantSchema = z.object({
  explantCode: z.string().trim().min(2).max(64),
  seedLotId: z.string().uuid().nullable().optional(),
  sampleId: z.string().uuid().nullable().optional(),
  explantType: z.string().trim().regex(/^[a-z0-9_]{2,64}$/),
  collectionDate: z.string().trim().optional(),
  donorPlantStage: z.string().trim().max(160).nullable().optional(),
  explantAgeOrStage: z.string().trim().max(160).nullable().optional(),
  sterilizationMethod: z.string().trim().max(200).nullable().optional(),
  sterilizationDate: z.string().trim().nullable().optional(),
  sterilizationMaterials: z.string().trim().max(1000).nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const ContaminationAgentEnum = z.enum([
  'none',
  'bacterial',
  'fungal',
  'endophytic',
  'yeast',
  'mixed',
  'unknown',
]);

const MediaBaseFormulaEnum = z.enum(['MS', 'WPM', 'B5', 'DKW', 'N6', 'custom']);
const MediaIngredientRoleEnum = z.enum([
  'basal_salt',
  'sugar',
  'gelling_agent',
  'pgr',
  'vitamin',
  'antibiotic',
  'antioxidant',
  'other',
]);
const MediaAddTimingEnum = z.enum(['pre_autoclave', 'post_autoclave_filter_sterile']);
const MediaBatchStatusEnum = z.enum([
  'prepared',
  'in_use',
  'exhausted',
  'contaminated',
  'discarded',
]);

const MediaRecipeIngredientSchema = z.object({
  inventoryItemId: z.string().uuid().nullable().optional(),
  ingredientName: z.string().trim().min(1).max(200),
  role: MediaIngredientRoleEnum.default('other'),
  amountPerLiter: z.coerce.number().positive(),
  unitId: z.string().uuid().nullable().optional(),
  unitText: z.string().trim().min(1).max(64),
  stockConcentration: z.string().trim().max(120).nullable().optional(),
  addTiming: MediaAddTimingEnum.optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
});

const CreateMediaRecipeSchema = z.object({
  code: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(240),
  baseFormula: MediaBaseFormulaEnum.optional(),
  referenceVolumeMl: z.coerce.number().positive().max(1_000_000).optional(),
  targetPh: z.coerce.number().min(0).max(14).nullable().optional(),
  autoclaveTempC: z.coerce.number().positive().max(200).optional(),
  autoclaveDurationMin: z.coerce.number().int().min(0).max(600).optional(),
  gellingAgent: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  isActive: z.boolean().optional(),
  ingredients: z.array(MediaRecipeIngredientSchema).max(100).optional(),
});

const UpdateMediaRecipeSchema = CreateMediaRecipeSchema.partial();

const CreateMediaBatchSchema = z.object({
  batchCode: z.string().trim().min(2).max(64),
  recipeId: z.string().uuid(),
  preparedVolumeMl: z.coerce.number().positive().max(1_000_000),
  measuredPh: z.coerce.number().min(0).max(14).nullable().optional(),
  autoclaveTempC: z.coerce.number().positive().max(200).nullable().optional(),
  autoclaveDurationMin: z.coerce.number().int().min(0).max(600).nullable().optional(),
  autoclaveCycleCode: z.string().trim().max(80).nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
  preparedAt: z.string().trim().nullable().optional(),
  expiresAt: z.string().trim().nullable().optional(),
  status: MediaBatchStatusEnum.optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  stockDeductions: z
    .array(
      z.object({
        inventoryLotId: z.string().uuid(),
        quantity: z.coerce.number().positive(),
        unitText: z.string().trim().max(64).nullable().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
      })
    )
    .max(50)
    .optional(),
});

const UpdateMediaBatchSchema = z.object({
  measuredPh: z.coerce.number().min(0).max(14).nullable().optional(),
  autoclaveTempC: z.coerce.number().positive().max(200).nullable().optional(),
  autoclaveDurationMin: z.coerce.number().int().min(0).max(600).nullable().optional(),
  autoclaveCycleCode: z.string().trim().max(80).nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().trim().nullable().optional(),
  status: MediaBatchStatusEnum.optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const CreateCultureSchema = z.object({
  cultureCode: z.string().trim().min(2).max(64),
  explantId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  mediaName: z.string().trim().min(1).max(200),
  mediaCode: z.string().trim().max(64).nullable().optional(),
  mediaBatchId: z.string().uuid().nullable().optional(),
  plantGrowthRegulators: z.string().trim().max(500).nullable().optional(),
  pgrConcentrations: z.string().trim().max(500).nullable().optional(),
  initiationDate: z.string().trim().optional(),
  cultureType: z.enum(['callus', 'shoot', 'root', 'embryo', 'somatic_embryogenesis', 'organogenesis', 'other']),
  cultureConditions: z.string().trim().max(1000).nullable().optional(),
  temperatureC: z.coerce.number().min(-20).max(60).nullable().optional(),
  lightConditions: z.string().trim().max(120).nullable().optional(),
  photoperiod: z.string().trim().max(64).nullable().optional(),
  status: z.enum(['active', 'developing', 'contaminated', 'necrotic', 'ready_for_regeneration', 'terminated', 'archived']).optional(),
  contaminationStatus: z.string().trim().max(64).optional(),
  contaminationAgent: ContaminationAgentEnum.optional(),
  contaminationDetectedAt: z.string().trim().nullable().optional(),
  contaminationNotes: z.string().trim().max(2000).nullable().optional(),
  observationNotes: z.string().trim().max(4000).nullable().optional(),
  inventoryItemId: z.string().uuid().nullable().optional(),
  inventoryStockMovementId: z.string().uuid().nullable().optional(),
  equipmentId: z.string().uuid().nullable().optional(),
  equipmentUsageLogId: z.string().uuid().nullable().optional(),
});

const UpdateCultureSchema = z.object({
  status: z.enum(['active', 'developing', 'contaminated', 'necrotic', 'ready_for_regeneration', 'terminated', 'archived']).optional(),
  mediaBatchId: z.string().uuid().nullable().optional(),
  contaminationStatus: z.string().trim().max(64).optional(),
  contaminationAgent: ContaminationAgentEnum.optional(),
  contaminationDetectedAt: z.string().trim().nullable().optional(),
  contaminationNotes: z.string().trim().max(2000).nullable().optional(),
  observationNotes: z.string().trim().max(4000).nullable().optional(),
  temperatureC: z.coerce.number().min(-20).max(60).nullable().optional(),
  lightConditions: z.string().trim().max(120).nullable().optional(),
  photoperiod: z.string().trim().max(64).nullable().optional(),
});

const CreateSubcultureSchema = z.object({
  newCultureCode: z.string().trim().min(2).max(64),
  subcultureDate: z.string().trim().optional(),
  transferredAmount: z.string().trim().max(120).nullable().optional(),
  newMediaName: z.string().trim().min(1).max(200),
  newMediaCode: z.string().trim().max(64).nullable().optional(),
  mediaBatchId: z.string().uuid().nullable().optional(),
  plantGrowthRegulators: z.string().trim().max(500).nullable().optional(),
  pgrConcentrations: z.string().trim().max(500).nullable().optional(),
  cultureConditions: z.string().trim().max(1000).nullable().optional(),
  temperatureC: z.coerce.number().min(-20).max(60).nullable().optional(),
  lightConditions: z.string().trim().max(120).nullable().optional(),
  photoperiod: z.string().trim().max(64).nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  inventoryItemId: z.string().uuid().nullable().optional(),
  inventoryStockMovementId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const CreateRegenerationSchema = z.object({
  regenerantCode: z.string().trim().min(2).max(64),
  sourceCultureId: z.string().uuid(),
  sourceExplantId: z.string().uuid().nullable().optional(),
  regenerationDate: z.string().trim().optional(),
  regenerationMethod: z.string().trim().max(160).nullable().optional(),
  shootCount: z.coerce.number().int().min(0).nullable().optional(),
  rootingStatus: z.string().trim().max(64).nullable().optional(),
  acclimatizationStatus: z.string().trim().max(64).nullable().optional(),
  survivalStatus: z.string().trim().max(64).nullable().optional(),
  ploidy: z.string().trim().max(64).nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  createIndependentMaterial: z.boolean().optional(),
  regenerantMaterialName: z.string().trim().max(240).nullable().optional(),
});

const UpdateRegenerationSchema = z.object({
  rootingStatus: z.string().trim().max(64).nullable().optional(),
  acclimatizationStatus: z.string().trim().max(64).nullable().optional(),
  survivalStatus: z.string().trim().max(64).nullable().optional(),
  ploidy: z.string().trim().max(64).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const CreateSyntheticSeedBatchSchema = z.object({
  batchCode: z.string().trim().min(2).max(64),
  sourceExplantId: z.string().uuid().nullable().optional(),
  sourceCultureId: z.string().uuid().nullable().optional(),
  encapsulationDate: z.string().trim().optional(),
  encapsulationMethod: z.string().trim().max(160).nullable().optional(),
  capsuleMatrix: z.string().trim().min(1).max(160),
  sodiumAlginateConcentration: z.string().trim().max(64).nullable().optional(),
  calciumChlorideConcentration: z.string().trim().max(64).nullable().optional(),
  hardeningDuration: z.string().trim().max(64).nullable().optional(),
  additives: z.string().trim().max(500).nullable().optional(),
  storageConditions: z.string().trim().max(500).nullable().optional(),
  storageTemperature: z.string().trim().max(64).nullable().optional(),
  storageDuration: z.string().trim().max(64).nullable().optional(),
  batchQuantity: z.coerce.number().int().min(0),
  capsuleIntegrity: z.string().trim().max(64).nullable().optional(),
  viabilityStatus: z.string().trim().max(64).nullable().optional(),
  conversionStatus: z.string().trim().max(64).nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  inventoryStockMovementId: z.string().uuid().nullable().optional(),
  equipmentUsageLogId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const CreateSyntheticSeedTestSchema = z.object({
  testDate: z.string().trim().optional(),
  sampleSize: z.coerce.number().int().min(1).nullable().optional(),
  viabilityPercent: z.coerce.number().min(0).max(100).nullable().optional(),
  conversionPercent: z.coerce.number().min(0).max(100).nullable().optional(),
  capsuleIntegrity: z.string().trim().max(64).nullable().optional(),
  convertedRegenerationId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const CreateStorageSchema = z.object({
  storageType: StorageTypeEnum,
  storageLocationId: z.string().uuid().nullable().optional(),
  storageLocationText: z.string().trim().max(240).nullable().optional(),
  cryoTank: z.string().trim().max(80).nullable().optional(),
  cryoRack: z.string().trim().max(80).nullable().optional(),
  cryoBox: z.string().trim().max(80).nullable().optional(),
  cryoTube: z.string().trim().max(80).nullable().optional(),
  temperatureC: z.coerce.number().min(-220).max(60).nullable().optional(),
  startDate: z.string().trim().optional(),
  nextCheckDate: z.string().trim().nullable().optional(),
  responsibleUserId: z.string().uuid().optional(),
  containerOrTubeCode: z.string().trim().max(80).nullable().optional(),
  quantity: z.coerce.number().min(0).optional(),
  unit: z.string().trim().max(32).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});

const TransferStorageSchema = z.object({
  movementType: z.enum(['transfer', 'check', 'quantity_adjustment', 'status_change']),
  storageLocationId: z.string().uuid().nullable().optional(),
  storageLocationText: z.string().trim().max(240).nullable().optional(),
  cryoTank: z.string().trim().max(80).nullable().optional(),
  cryoRack: z.string().trim().max(80).nullable().optional(),
  cryoBox: z.string().trim().max(80).nullable().optional(),
  cryoTube: z.string().trim().max(80).nullable().optional(),
  nextCheckDate: z.string().trim().nullable().optional(),
  quantityDelta: z.coerce.number().optional(),
  status: z.enum(['active', 'transferred', 'depleted', 'discarded', 'archived']).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const CreatePloidyVerificationSchema = z.object({
  testType: z.enum(['chromosome_count', 'flow_cytometry', 'molecular_marker', 'pcr_verification', 'phenotypic', 'other']),
  testDate: z.string().trim().optional(),
  methodUsed: z.string().trim().max(200).nullable().optional(),
  resultSummary: z.string().trim().min(1).max(4000),
  ploidyResult: z.string().trim().max(64).nullable().optional(),
  verificationStatus: z.enum(['verified', 'inconclusive', 'failed', 'pending']).optional(),
  datasetId: z.string().uuid().nullable().optional(),
  experimentId: z.string().uuid().nullable().optional(),
  elnEntryId: z.string().uuid().nullable().optional(),
  documentName: z.string().trim().max(240).nullable().optional(),
  documentUrlOrPath: z.string().trim().max(1000).nullable().optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', result.error.issues[0]?.message ?? 'Geçersiz istek verisi.');
  }
  return result.data;
}

function extractActor(request: FastifyRequest): PlantMaterialActor {
  const auth = request.sessionContext!;
  return {
    userId: auth.user.id,
    labId: auth.activeLab.id,
    sessionTokenHash: auth.tokenHash,
    role: auth.activeLab.role,
    ipAddress: request.ip,
  };
}

export async function registerPlantMaterialRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  // Main Material CRUD & List
  app.get('/plant-materials', { preHandler: [requireAuth] }, async (request) => {
    const query = parseOrThrow(ListMaterialsQuerySchema, request.query);
    return listAuthorizedPlantMaterials(deps.pool, extractActor(request), query);
  });

  // Media Recipes, Preparation Batches & Contamination Analytics (Phase 3B)
  app.get('/plant-materials/media-presets', { preHandler: [requireAuth] }, async () => {
    return { presets: listMediaRecipePresets() };
  });

  app.get('/plant-materials/media-recipes', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        search: z.string().trim().max(200).optional(),
        baseFormula: MediaBaseFormulaEnum.optional(),
        isActive: z
          .union([z.boolean(), z.enum(['true', 'false'])])
          .transform((v) => (typeof v === 'boolean' ? v : v === 'true'))
          .optional(),
      }),
      request.query
    );
    return listAuthorizedMediaRecipes(deps.pool, extractActor(request), q);
  });

  app.post('/plant-materials/media-recipes', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateMediaRecipeSchema, request.body);
    const recipe = await createAuthorizedMediaRecipe(deps.pool, extractActor(request), body);
    return reply.code(201).send({ recipe });
  });

  app.get('/plant-materials/media-recipes/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const recipe = await getAuthorizedMediaRecipeById(deps.pool, extractActor(request), id);
    return { recipe };
  });

  app.patch('/plant-materials/media-recipes/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateMediaRecipeSchema, request.body);
    const recipe = await updateAuthorizedMediaRecipe(deps.pool, extractActor(request), id, body);
    return { recipe };
  });

  app.delete('/plant-materials/media-recipes/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedMediaRecipe(deps.pool, extractActor(request), id, { force });
  });

  app.post('/plant-materials/media-recipes/:id/scale', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const q = z.object({ volumeMl: z.coerce.number().positive().max(1_000_000).optional() }).safeParse(request.query);
    const b = z.object({ volumeMl: z.coerce.number().positive().max(1_000_000).optional() }).safeParse(request.body ?? {});
    const volumeMl = (q.success ? q.data.volumeMl : undefined) ?? (b.success ? b.data.volumeMl : undefined);
    if (!volumeMl) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Ölçekleme için geçerli bir volumeMl (> 0) değeri belirtilmelidir.');
    }
    const preview = await scaleAuthorizedMediaRecipe(deps.pool, extractActor(request), id, volumeMl);
    return { preview };
  });

  app.get('/plant-materials/media-batches', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        recipeId: z.string().uuid().optional(),
        status: MediaBatchStatusEnum.optional(),
        search: z.string().trim().max(200).optional(),
      }),
      request.query
    );
    return listAuthorizedMediaBatches(deps.pool, extractActor(request), q);
  });

  app.post('/plant-materials/media-batches', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateMediaBatchSchema, request.body);
    const batch = await createAuthorizedMediaBatch(deps.pool, extractActor(request), body);
    return reply.code(201).send({ batch });
  });

  app.patch('/plant-materials/media-batches/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateMediaBatchSchema, request.body);
    const batch = await updateAuthorizedMediaBatch(deps.pool, extractActor(request), id, body);
    return { batch };
  });

  app.delete('/plant-materials/media-batches/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedMediaBatch(deps.pool, extractActor(request), id, { force });
  });

  app.get('/plant-materials/contamination-analytics', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        dateFrom: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        dateTo: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        recipeId: z.string().uuid().optional(),
        mediaBatchId: z.string().uuid().optional(),
        contaminationAgent: ContaminationAgentEnum.optional(),
        materialId: z.string().uuid().optional(),
      }),
      request.query
    );
    const analytics = await getAuthorizedContaminationAnalytics(deps.pool, extractActor(request), q);
    return { analytics };
  });

  app.get('/plant-materials/storage-alerts', { preHandler: [requireAuth] }, async (request) => {
    const q = z.object({ withinDays: z.coerce.number().int().min(0).max(365).optional() }).safeParse(request.query);
    const withinDays = q.success ? q.data.withinDays ?? 14 : 14;
    const alerts = await listAuthorizedStorageAlerts(deps.pool, extractActor(request), withinDays);
    return { alerts };
  });

  app.get('/plant-materials/by-sample/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const items = await listAuthorizedMaterialsBySampleId(deps.pool, extractActor(request), id);
    return { items };
  });

  app.get('/plant-materials/by-experiment/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const items = await listAuthorizedMaterialsByExperimentId(deps.pool, extractActor(request), id);
    return { items };
  });

  app.get('/plant-materials/by-dataset/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const items = await listAuthorizedMaterialsByDatasetId(deps.pool, extractActor(request), id);
    return { items };
  });

  app.post('/plant-materials', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateMaterialSchema, request.body);
    const material = await createAuthorizedPlantMaterial(deps.pool, extractActor(request), body);
    return reply.code(201).send({ material });
  });

  app.get('/plant-materials/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const material = await getAuthorizedPlantMaterialById(deps.pool, extractActor(request), id);
    return { material };
  });

  app.patch('/plant-materials/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(UpdateMaterialSchema, request.body);
    const material = await updateAuthorizedPlantMaterial(deps.pool, extractActor(request), id, body);
    return { material };
  });

  app.post('/plant-materials/:id/archive', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const material = await archiveAuthorizedPlantMaterial(deps.pool, extractActor(request), id);
    return { material };
  });

  app.post('/plant-materials/:id/unarchive', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const material = await unarchiveAuthorizedPlantMaterial(deps.pool, extractActor(request), id);
    return { material };
  });

  app.delete('/plant-materials/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteAuthorizedPlantMaterial(deps.pool, extractActor(request), id, { force });
  });

  app.get('/plant-materials/:id/history', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const history = await listAuthorizedMaterialHistory(deps.pool, extractActor(request), id);
    return { history };
  });

  // Samples link
  app.post('/plant-materials/:id/samples', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(
      z.object({ sampleId: z.string().uuid(), relationshipNote: z.string().trim().max(500).nullable().optional() }),
      request.body
    );
    const link = await linkAuthorizedSampleToMaterial(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ link });
  });

  // Pedigree / Lineage
  app.get('/plant-materials/:id/pedigree', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const q = z.object({ maxDepth: z.coerce.number().int().min(1).max(10).optional() }).safeParse(request.query);
    return getAuthorizedMaterialPedigreeTree(deps.pool, extractActor(request), id, q.success ? q.data.maxDepth ?? 4 : 4);
  });

  app.post('/plant-materials/:id/relationships', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(RelationshipSchema, request.body);
    const relationship = await createAuthorizedMaterialRelationship(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ relationship });
  });

  // Seed Lots & Movements
  app.post('/plant-materials/:id/seed-lots', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateSeedLotSchema, request.body);
    const seedLot = await createAuthorizedSeedLot(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ seedLot });
  });

  app.post('/plant-materials/seed-lots/:lotId/movements', { preHandler: [requireAuth] }, async (request, reply) => {
    const { lotId } = parseOrThrow(LotParamSchema, request.params);
    const body = parseOrThrow(SeedLotMovementSchema, request.body);
    const result = await recordAuthorizedSeedLotMovement(deps.pool, extractActor(request), lotId, body);
    return reply.code(201).send(result);
  });

  app.get('/plant-materials/seed-lots/:lotId/movements', { preHandler: [requireAuth] }, async (request) => {
    const { lotId } = parseOrThrow(LotParamSchema, request.params);
    const movements = await listAuthorizedSeedLotMovements(deps.pool, extractActor(request), lotId);
    return { movements };
  });

  // Explants
  app.post('/plant-materials/:id/explants', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateExplantSchema, request.body);
    const explant = await createAuthorizedExplant(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ explant });
  });

  // In Vitro Cultures & Subcultures
  app.post('/plant-materials/:id/cultures', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateCultureSchema, request.body);
    const culture = await createAuthorizedInVitroCulture(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ culture });
  });

  app.patch('/plant-materials/cultures/:cultureId', { preHandler: [requireAuth] }, async (request) => {
    const { cultureId } = parseOrThrow(CultureParamSchema, request.params);
    const body = parseOrThrow(UpdateCultureSchema, request.body);
    const culture = await updateAuthorizedInVitroCulture(deps.pool, extractActor(request), cultureId, body);
    return { culture };
  });

  app.post('/plant-materials/cultures/:cultureId/subcultures', { preHandler: [requireAuth] }, async (request, reply) => {
    const { cultureId } = parseOrThrow(CultureParamSchema, request.params);
    const body = parseOrThrow(CreateSubcultureSchema, request.body);
    const result = await createAuthorizedSubculture(deps.pool, extractActor(request), cultureId, body);
    return reply.code(201).send(result);
  });

  // Regenerations
  app.post('/plant-materials/:id/regenerations', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateRegenerationSchema, request.body);
    const regeneration = await createAuthorizedRegeneration(deps.pool, extractActor(request), { ...body, materialId: id });
    return reply.code(201).send({ regeneration });
  });

  app.patch('/plant-materials/regenerations/:regenerationId', { preHandler: [requireAuth] }, async (request) => {
    const { regenerationId } = parseOrThrow(RegenParamSchema, request.params);
    const body = parseOrThrow(UpdateRegenerationSchema, request.body);
    const regeneration = await updateAuthorizedRegeneration(deps.pool, extractActor(request), regenerationId, body);
    return { regeneration };
  });

  // Synthetic Seeds & Tests
  app.post('/plant-materials/:id/synthetic-seeds', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateSyntheticSeedBatchSchema, request.body);
    const batch = await createAuthorizedSyntheticSeedBatch(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ batch });
  });

  app.post('/plant-materials/synthetic-seeds/:batchId/tests', { preHandler: [requireAuth] }, async (request, reply) => {
    const { batchId } = parseOrThrow(BatchParamSchema, request.params);
    const body = parseOrThrow(CreateSyntheticSeedTestSchema, request.body);
    const test = await createAuthorizedSyntheticSeedTest(deps.pool, extractActor(request), batchId, body);
    return reply.code(201).send({ test });
  });

  app.get('/plant-materials/synthetic-seeds/:batchId/tests', { preHandler: [requireAuth] }, async (request) => {
    const { batchId } = parseOrThrow(BatchParamSchema, request.params);
    const tests = await listAuthorizedSyntheticSeedTests(deps.pool, extractActor(request), batchId);
    return { tests };
  });

  // Storage & Conservation
  app.post('/plant-materials/:id/storage', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreateStorageSchema, request.body);
    const storageRecord = await createAuthorizedStorageRecord(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ storageRecord });
  });

  app.post('/plant-materials/storage/:storageId/movements', { preHandler: [requireAuth] }, async (request, reply) => {
    const { storageId } = parseOrThrow(StorageParamSchema, request.params);
    const body = parseOrThrow(TransferStorageSchema, request.body);
    const storageRecord = await transferOrUpdateAuthorizedStorageRecord(deps.pool, extractActor(request), storageId, body);
    return reply.code(201).send({ storageRecord });
  });

  app.get('/plant-materials/storage/:storageId/movements', { preHandler: [requireAuth] }, async (request) => {
    const { storageId } = parseOrThrow(StorageParamSchema, request.params);
    const movements = await listAuthorizedStorageMovements(deps.pool, extractActor(request), storageId);
    return { movements };
  });

  // Ploidy & Genetic Verification
  app.post('/plant-materials/:id/ploidy-verifications', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(CreatePloidyVerificationSchema, request.body);
    const verification = await createAuthorizedPloidyVerification(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ verification });
  });

  // Cross-module links
  app.post('/plant-materials/:id/experiments', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(
      z.object({
        experimentId: z.string().uuid(),
        seedLotId: z.string().uuid().nullable().optional(),
        explantId: z.string().uuid().nullable().optional(),
        cultureId: z.string().uuid().nullable().optional(),
        roleInExperiment: z.string().trim().max(64).optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
      }),
      request.body
    );
    const link = await linkAuthorizedMaterialToExperiment(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ link });
  });

  app.post('/plant-materials/:id/datasets', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(
      z.object({
        datasetId: z.string().uuid(),
        cultureStage: z.string().trim().max(80).nullable().optional(),
        treatmentNote: z.string().trim().max(500).nullable().optional(),
      }),
      request.body
    );
    const link = await linkAuthorizedMaterialToDataset(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ link });
  });

  app.post('/plant-materials/:id/equipment', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(UuidParamSchema, request.params);
    const body = parseOrThrow(
      z.object({
        equipmentId: z.string().uuid(),
        equipmentUsageLogId: z.string().uuid().nullable().optional(),
        processStage: z.string().trim().max(80).nullable().optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
      }),
      request.body
    );
    const link = await linkAuthorizedMaterialToEquipment(deps.pool, extractActor(request), id, body);
    return reply.code(201).send({ link });
  });
}
