import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import { assertModuleWritable } from '../platform/discipline-integration.js';
import type { PlantMaterialActor } from './plant-materials.types.js';
import type {
  ContaminationAgent,
  ContaminationAnalyticsReport,
  MediaAddTiming,
  MediaBaseFormula,
  MediaBatchItem,
  MediaBatchStatus,
  MediaBatchStockDeductionInput,
  MediaBatchStockUsageItem,
  MediaIngredientRole,
  MediaRecipeIngredientInput,
  MediaRecipeIngredientItem,
  MediaRecipeItem,
  MediaRecipePreset,
  MediaRecipeScalePreview,
  ScaledMediaIngredient,
} from './media-recipes.types.js';

const WRITE_ROLES = new Set<LabRole>([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
  'quality_manager',
]);

function assertCanWriteMedia(role: LabRole): void {
  if (!WRITE_ROLES.has(role)) {
    throw new AppError(
      403,
      'FORBIDDEN_MEDIA_RECIPE_WRITE',
      'Besi ortamı reçetesi veya hazırlama lotu oluşturma/düzenleme yetkiniz bulunmamaktadır.'
    );
  }
}

function withMediaReadDb<T>(
  pool: DbPool,
  actor: PlantMaterialActor,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    fn
  );
}

function withMediaWriteDb<T>(
  pool: DbPool,
  actor: PlantMaterialActor,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  assertCanWriteMedia(actor.role);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertModuleWritable(client, actor.labId, 'plant_materials');
      return fn(client);
    }
  );
}

function mapMediaPgError(err: unknown): never {
  if (err instanceof AppError) {
    throw err;
  }
  if (err && typeof err === 'object' && 'code' in err) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    const msg = pgErr.message ?? '';
    if (msg.includes('INSUFFICIENT_STOCK')) {
      throw new AppError(409, 'INSUFFICIENT_STOCK', 'Lot stoğu yetersiz; besi ortamı hazırlama işlemi geri alındı.');
    }
    if (msg.includes('LOT_NOT_AVAILABLE_FOR_ISSUE')) {
      throw new AppError(409, 'LOT_NOT_AVAILABLE', 'Karantinada veya süresi dolmuş lottan stok düşümü yapılamaz.');
    }
    if (msg.includes('LOT_ARCHIVED')) {
      throw new AppError(409, 'LOT_ARCHIVED', 'Arşivlenmiş lot üzerinden stok düşümü yapılamaz.');
    }
    if (msg.includes('MOVEMENT_UNIT_MISMATCH')) {
      throw new AppError(400, 'MOVEMENT_UNIT_MISMATCH', 'Düşüm birimi envanter lotu ölçü birimiyle eşleşmiyor.');
    }
    if (pgErr.code === '23505') {
      throw new AppError(409, 'MEDIA_CONFLICT', 'Bu laboratuvarda aynı reçete veya besi lotu kodu zaten mevcut.');
    }
    if (pgErr.code === '23503') {
      throw new AppError(400, 'INVALID_REFERENCE', 'İlişkilendirilen envanter, birim, cihaz veya reçete bu laboratuvarda bulunamadı.');
    }
    if (pgErr.code === '23514') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Girilen besi ortamı veya lot değerleri kural sınırları dışında.');
    }
  }
  throw err;
}

export const MEDIA_RECIPE_PRESETS: readonly MediaRecipePreset[] = [
  {
    key: 'MS',
    suggestedCode: 'MS-STD-01',
    name: 'Murashige & Skoog (MS) Standart Besi Ortamı',
    baseFormula: 'MS',
    referenceVolumeMl: 1000,
    targetPh: 5.8,
    autoclaveTempC: 121,
    autoclaveDurationMin: 20,
    gellingAgent: 'Bitki Doku Kültürü Agarı (8 g/L)',
    notes: 'Standart tam kuvvette Murashige & Skoog (1962) bazal tuzu, %3 sükroz ve 8 g/L agar; pH 5.80.',
    ingredients: [
      {
        ingredientName: 'MS Bazal Tuz Karışımı (Vitaminli)',
        role: 'basal_salt',
        amountPerLiter: 4.43,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 1,
      },
      {
        ingredientName: 'Sükroz (Doku Kültürü Kalitesi)',
        role: 'sugar',
        amountPerLiter: 30,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 2,
      },
      {
        ingredientName: 'Myo-İnositol',
        role: 'vitamin',
        amountPerLiter: 0.1,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 3,
      },
      {
        ingredientName: 'Bitki Doku Kültürü Agarı',
        role: 'gelling_agent',
        amountPerLiter: 8,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 4,
      },
    ],
  },
  {
    key: 'WPM',
    suggestedCode: 'WPM-STD-01',
    name: 'Lloyd & McCown Odunsu Bitki Ortamı (WPM)',
    baseFormula: 'WPM',
    referenceVolumeMl: 1000,
    targetPh: 5.6,
    autoclaveTempC: 121,
    autoclaveDurationMin: 20,
    gellingAgent: 'Bitki Doku Kültürü Agarı (7 g/L)',
    notes: 'Odunsu türler ve meyve anaçları için düşük tuzlu Lloyd & McCown WPM bazal ortamı; pH 5.60.',
    ingredients: [
      {
        ingredientName: 'WPM Bazal Tuz Karışımı (McCown)',
        role: 'basal_salt',
        amountPerLiter: 2.41,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 1,
      },
      {
        ingredientName: 'Sükroz',
        role: 'sugar',
        amountPerLiter: 20,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 2,
      },
      {
        ingredientName: 'Myo-İnositol',
        role: 'vitamin',
        amountPerLiter: 0.1,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 3,
      },
      {
        ingredientName: 'Bitki Doku Kültürü Agarı',
        role: 'gelling_agent',
        amountPerLiter: 7,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 4,
      },
    ],
  },
  {
    key: 'B5',
    suggestedCode: 'B5-GAMBORG-01',
    name: 'Gamborg B5 Besi Ortamı',
    baseFormula: 'B5',
    referenceVolumeMl: 1000,
    targetPh: 5.5,
    autoclaveTempC: 121,
    autoclaveDurationMin: 20,
    gellingAgent: 'Bitki Doku Kültürü Agarı (8 g/L)',
    notes: 'Kallus indüksiyonu ve hücre süspansiyon kültürleri için yüksek tiaminli Gamborg B5 ortamı; pH 5.50.',
    ingredients: [
      {
        ingredientName: 'Gamborg B5 Bazal Tuz + Vitamin Karışımı',
        role: 'basal_salt',
        amountPerLiter: 3.21,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 1,
      },
      {
        ingredientName: 'Sükroz',
        role: 'sugar',
        amountPerLiter: 20,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 2,
      },
      {
        ingredientName: 'Bitki Doku Kültürü Agarı',
        role: 'gelling_agent',
        amountPerLiter: 8,
        unitText: 'g',
        addTiming: 'pre_autoclave',
        sortOrder: 3,
      },
    ],
  },
];

export function listMediaRecipePresets(): MediaRecipePreset[] {
  return MEDIA_RECIPE_PRESETS.map((p) => ({
    ...p,
    ingredients: p.ingredients.map((i) => ({ ...i })),
  }));
}

function roundTo(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function scaleMediaIngredients(
  ingredients: Array<{
    ingredientName: string;
    role: MediaIngredientRole;
    inventoryItemId: string | null;
    amountPerLiter: number;
    unitId: string | null;
    unitText: string;
    stockConcentration: string | null;
    addTiming: MediaAddTiming;
    sortOrder: number;
  }>,
  targetVolumeMl: number
): { scaleFactor: number; scaledIngredients: ScaledMediaIngredient[] } {
  if (!Number.isFinite(targetVolumeMl) || targetVolumeMl <= 0) {
    throw new AppError(400, 'INVALID_VOLUME', 'Hedef hacim 0 mL değerinden büyük olmalıdır.');
  }
  const scaleFactor = roundTo(targetVolumeMl / 1000, 6);
  const scaledIngredients: ScaledMediaIngredient[] = ingredients.map((ing) => ({
    ingredientName: ing.ingredientName,
    role: ing.role,
    inventoryItemId: ing.inventoryItemId,
    amountPerLiter: Number(ing.amountPerLiter),
    scaledAmount: roundTo(Number(ing.amountPerLiter) * scaleFactor, 4),
    unitId: ing.unitId,
    unitText: ing.unitText,
    stockConcentration: ing.stockConcentration,
    addTiming: ing.addTiming,
    sortOrder: ing.sortOrder,
  }));
  return { scaleFactor, scaledIngredients };
}

async function fetchRecipeIngredientsMap(
  client: PoolClient,
  labId: string,
  recipeIds: string[]
): Promise<Map<string, MediaRecipeIngredientItem[]>> {
  const map = new Map<string, MediaRecipeIngredientItem[]>();
  if (recipeIds.length === 0) return map;

  const res = await client.query<MediaRecipeIngredientItem>(
    `SELECT i.id, i.recipe_id AS "recipeId",
            i.inventory_item_id AS "inventoryItemId",
            ii.item_code AS "inventoryItemCode",
            ii.name AS "inventoryItemName",
            i.ingredient_name AS "ingredientName",
            i.role,
            i.amount_per_liter::float8 AS "amountPerLiter",
            i.unit_id AS "unitId",
            i.unit_text AS "unitText",
            i.stock_concentration AS "stockConcentration",
            i.add_timing AS "addTiming",
            i.sort_order AS "sortOrder"
     FROM public.media_recipe_ingredients i
     LEFT JOIN public.inventory_items ii ON ii.id = i.inventory_item_id
     WHERE i.lab_id = $1 AND i.recipe_id = ANY($2::uuid[])
     ORDER BY i.sort_order ASC, i.ingredient_name ASC`,
    [labId, recipeIds]
  );

  for (const row of res.rows) {
    const list = map.get(row.recipeId) ?? [];
    list.push(row);
    map.set(row.recipeId, list);
  }
  return map;
}

async function fetchMediaRecipeByIdWithClient(
  client: PoolClient,
  labId: string,
  recipeId: string
): Promise<MediaRecipeItem | null> {
  const res = await client.query<Omit<MediaRecipeItem, 'ingredients'>>(
    `SELECT r.id, r.code, r.name, r.base_formula AS "baseFormula",
            r.reference_volume_ml::float8 AS "referenceVolumeMl",
            r.target_ph::float8 AS "targetPh",
            r.autoclave_temp_c::float8 AS "autoclaveTempC",
            r.autoclave_duration_min AS "autoclaveDurationMin",
            r.gelling_agent AS "gellingAgent",
            r.notes,
            r.is_active AS "isActive",
            r.created_by AS "createdBy",
            u.full_name AS "createdByName",
            r.created_at::text AS "createdAt",
            r.updated_at::text AS "updatedAt",
            (SELECT COUNT(*)::int FROM public.media_batches b WHERE b.recipe_id = r.id AND b.lab_id = r.lab_id) AS "batchCount"
     FROM public.media_recipes r
     JOIN public.users u ON u.id = r.created_by
     WHERE r.id = $1 AND r.lab_id = $2`,
    [recipeId, labId]
  );
  const row = res.rows[0];
  if (!row) return null;
  const ingMap = await fetchRecipeIngredientsMap(client, labId, [row.id]);
  return {
    ...row,
    ingredients: ingMap.get(row.id) ?? [],
  };
}

export async function listAuthorizedMediaRecipes(
  pool: DbPool,
  actor: PlantMaterialActor,
  filters?: {
    search?: string;
    baseFormula?: MediaBaseFormula;
    isActive?: boolean;
  }
): Promise<{ items: MediaRecipeItem[] }> {
  return withMediaReadDb(pool, actor, async (client) => {
    const where: string[] = ['r.lab_id = $1'];
    const params: unknown[] = [actor.labId];

    if (filters?.search?.trim()) {
      params.push(`%${filters.search.trim()}%`);
      where.push(`(r.code ILIKE $${params.length} OR r.name ILIKE $${params.length} OR COALESCE(r.notes, '') ILIKE $${params.length})`);
    }
    if (filters?.baseFormula) {
      params.push(filters.baseFormula);
      where.push(`r.base_formula = $${params.length}`);
    }
    if (filters?.isActive !== undefined) {
      params.push(filters.isActive);
      where.push(`r.is_active = $${params.length}`);
    }

    const res = await client.query<Omit<MediaRecipeItem, 'ingredients'>>(
      `SELECT r.id, r.code, r.name, r.base_formula AS "baseFormula",
              r.reference_volume_ml::float8 AS "referenceVolumeMl",
              r.target_ph::float8 AS "targetPh",
              r.autoclave_temp_c::float8 AS "autoclaveTempC",
              r.autoclave_duration_min AS "autoclaveDurationMin",
              r.gelling_agent AS "gellingAgent",
              r.notes,
              r.is_active AS "isActive",
              r.created_by AS "createdBy",
              u.full_name AS "createdByName",
              r.created_at::text AS "createdAt",
              r.updated_at::text AS "updatedAt",
              (SELECT COUNT(*)::int FROM public.media_batches b WHERE b.recipe_id = r.id AND b.lab_id = r.lab_id) AS "batchCount"
       FROM public.media_recipes r
       JOIN public.users u ON u.id = r.created_by
       WHERE ${where.join(' AND ')}
       ORDER BY r.is_active DESC, r.created_at DESC`,
      params
    );

    const recipeIds = res.rows.map((r) => r.id);
    const ingMap = await fetchRecipeIngredientsMap(client, actor.labId, recipeIds);

    return {
      items: res.rows.map((row) => ({
        ...row,
        ingredients: ingMap.get(row.id) ?? [],
      })),
    };
  });
}

export async function getAuthorizedMediaRecipeById(
  pool: DbPool,
  actor: PlantMaterialActor,
  recipeId: string
): Promise<MediaRecipeItem> {
  return withMediaReadDb(pool, actor, async (client) => {
    const recipe = await fetchMediaRecipeByIdWithClient(client, actor.labId, recipeId);
    if (!recipe) {
      throw new AppError(404, 'MEDIA_RECIPE_NOT_FOUND', 'Besi ortamı reçetesi bulunamadı.');
    }
    return recipe;
  });
}

export async function createAuthorizedMediaRecipe(
  pool: DbPool,
  actor: PlantMaterialActor,
  input: {
    code: string;
    name: string;
    baseFormula?: MediaBaseFormula;
    referenceVolumeMl?: number;
    targetPh?: number | null;
    autoclaveTempC?: number;
    autoclaveDurationMin?: number;
    gellingAgent?: string | null;
    notes?: string | null;
    isActive?: boolean;
    ingredients?: MediaRecipeIngredientInput[];
  }
): Promise<MediaRecipeItem> {
  return withMediaWriteDb(pool, actor, async (client) => {
    try {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.media_recipes (
           lab_id, code, name, base_formula, reference_volume_ml,
           target_ph, autoclave_temp_c, autoclave_duration_min,
           gelling_agent, notes, is_active, created_by
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9, $10, $11, $12
         )
         RETURNING id`,
        [
          actor.labId,
          input.code.trim(),
          input.name.trim(),
          input.baseFormula ?? 'MS',
          input.referenceVolumeMl ?? 1000,
          input.targetPh ?? null,
          input.autoclaveTempC ?? 121,
          input.autoclaveDurationMin ?? 20,
          input.gellingAgent?.trim() || null,
          input.notes?.trim() || null,
          input.isActive ?? true,
          actor.userId,
        ]
      );
      const recipeId = ins.rows[0]!.id;

      const ingredients = input.ingredients ?? [];
      for (let idx = 0; idx < ingredients.length; idx++) {
        const ing = ingredients[idx]!;
        await client.query(
          `INSERT INTO public.media_recipe_ingredients (
             lab_id, recipe_id, inventory_item_id, ingredient_name, role,
             amount_per_liter, unit_id, unit_text, stock_concentration, add_timing, sort_order
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            actor.labId,
            recipeId,
            ing.inventoryItemId || null,
            ing.ingredientName.trim(),
            ing.role,
            ing.amountPerLiter,
            ing.unitId || null,
            ing.unitText.trim(),
            ing.stockConcentration?.trim() || null,
            ing.addTiming ?? 'pre_autoclave',
            ing.sortOrder ?? idx + 1,
          ]
        );
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'media_recipe.created',
        entityType: 'media_recipe',
        entityId: recipeId,
        ipAddress: actor.ipAddress,
        metadata: {
          code: input.code.trim(),
          baseFormula: input.baseFormula ?? 'MS',
          ingredientCount: ingredients.length,
        },
      });

      return (await fetchMediaRecipeByIdWithClient(client, actor.labId, recipeId))!;
    } catch (err) {
      mapMediaPgError(err);
    }
  });
}

export async function updateAuthorizedMediaRecipe(
  pool: DbPool,
  actor: PlantMaterialActor,
  recipeId: string,
  input: Partial<{
    code: string;
    name: string;
    baseFormula: MediaBaseFormula;
    referenceVolumeMl: number;
    targetPh: number | null;
    autoclaveTempC: number;
    autoclaveDurationMin: number;
    gellingAgent: string | null;
    notes: string | null;
    isActive: boolean;
    ingredients: MediaRecipeIngredientInput[];
  }>
): Promise<MediaRecipeItem> {
  return withMediaWriteDb(pool, actor, async (client) => {
    try {
      const sets: string[] = ['updated_at = pg_catalog.clock_timestamp()'];
      const params: unknown[] = [recipeId, actor.labId];

      if (input.code !== undefined) { params.push(input.code.trim()); sets.push(`code = $${params.length}`); }
      if (input.name !== undefined) { params.push(input.name.trim()); sets.push(`name = $${params.length}`); }
      if (input.baseFormula !== undefined) { params.push(input.baseFormula); sets.push(`base_formula = $${params.length}`); }
      if (input.referenceVolumeMl !== undefined) { params.push(input.referenceVolumeMl); sets.push(`reference_volume_ml = $${params.length}`); }
      if (input.targetPh !== undefined) { params.push(input.targetPh); sets.push(`target_ph = $${params.length}`); }
      if (input.autoclaveTempC !== undefined) { params.push(input.autoclaveTempC); sets.push(`autoclave_temp_c = $${params.length}`); }
      if (input.autoclaveDurationMin !== undefined) { params.push(input.autoclaveDurationMin); sets.push(`autoclave_duration_min = $${params.length}`); }
      if (input.gellingAgent !== undefined) { params.push(input.gellingAgent?.trim() || null); sets.push(`gelling_agent = $${params.length}`); }
      if (input.notes !== undefined) { params.push(input.notes?.trim() || null); sets.push(`notes = $${params.length}`); }
      if (input.isActive !== undefined) { params.push(input.isActive); sets.push(`is_active = $${params.length}`); }

      const upd = await client.query<{ id: string }>(
        `UPDATE public.media_recipes SET ${sets.join(', ')} WHERE id = $1 AND lab_id = $2 RETURNING id`,
        params
      );
      if (!upd.rows[0]) {
        throw new AppError(404, 'MEDIA_RECIPE_NOT_FOUND', 'Besi ortamı reçetesi bulunamadı.');
      }

      if (input.ingredients !== undefined) {
        await client.query(
          `DELETE FROM public.media_recipe_ingredients WHERE recipe_id = $1 AND lab_id = $2`,
          [recipeId, actor.labId]
        );
        for (let idx = 0; idx < input.ingredients.length; idx++) {
          const ing = input.ingredients[idx]!;
          await client.query(
            `INSERT INTO public.media_recipe_ingredients (
               lab_id, recipe_id, inventory_item_id, ingredient_name, role,
               amount_per_liter, unit_id, unit_text, stock_concentration, add_timing, sort_order
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              actor.labId,
              recipeId,
              ing.inventoryItemId || null,
              ing.ingredientName.trim(),
              ing.role,
              ing.amountPerLiter,
              ing.unitId || null,
              ing.unitText.trim(),
              ing.stockConcentration?.trim() || null,
              ing.addTiming ?? 'pre_autoclave',
              ing.sortOrder ?? idx + 1,
            ]
          );
        }
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'media_recipe.updated',
        entityType: 'media_recipe',
        entityId: recipeId,
        ipAddress: actor.ipAddress,
        metadata: { updatedFields: Object.keys(input) },
      });

      return (await fetchMediaRecipeByIdWithClient(client, actor.labId, recipeId))!;
    } catch (err) {
      mapMediaPgError(err);
    }
  });
}

export async function scaleAuthorizedMediaRecipe(
  pool: DbPool,
  actor: PlantMaterialActor,
  recipeId: string,
  volumeMl: number
): Promise<MediaRecipeScalePreview> {
  return withMediaReadDb(pool, actor, async (client) => {
    const recipe = await fetchMediaRecipeByIdWithClient(client, actor.labId, recipeId);
    if (!recipe) {
      throw new AppError(404, 'MEDIA_RECIPE_NOT_FOUND', 'Besi ortamı reçetesi bulunamadı.');
    }
    const { scaleFactor, scaledIngredients } = scaleMediaIngredients(recipe.ingredients, volumeMl);
    return {
      recipeId: recipe.id,
      recipeCode: recipe.code,
      recipeName: recipe.name,
      baseFormula: recipe.baseFormula,
      referenceVolumeMl: recipe.referenceVolumeMl,
      targetVolumeMl: volumeMl,
      scaleFactor,
      targetPh: recipe.targetPh,
      autoclaveTempC: recipe.autoclaveTempC,
      autoclaveDurationMin: recipe.autoclaveDurationMin,
      scaledIngredients,
    };
  });
}

async function fetchBatchStockUsagesMap(
  client: PoolClient,
  labId: string,
  batchIds: string[]
): Promise<Map<string, MediaBatchStockUsageItem[]>> {
  const map = new Map<string, MediaBatchStockUsageItem[]>();
  if (batchIds.length === 0) return map;

  const res = await client.query<MediaBatchStockUsageItem>(
    `SELECT u.id, u.media_batch_id AS "mediaBatchId",
            u.inventory_lot_id AS "inventoryLotId",
            il.lot_number AS "lotNumber",
            il.inventory_item_id AS "inventoryItemId",
            ii.item_code AS "inventoryItemCode",
            ii.name AS "inventoryItemName",
            u.stock_movement_id AS "stockMovementId",
            u.deducted_quantity::float8 AS "deductedQuantity",
            u.unit_text AS "unitText",
            u.created_at::text AS "createdAt"
     FROM public.media_batch_stock_usages u
     JOIN public.inventory_lots il ON il.id = u.inventory_lot_id
     JOIN public.inventory_items ii ON ii.id = il.inventory_item_id
     WHERE u.lab_id = $1 AND u.media_batch_id = ANY($2::uuid[])
     ORDER BY u.created_at ASC`,
    [labId, batchIds]
  );

  for (const row of res.rows) {
    const list = map.get(row.mediaBatchId) ?? [];
    list.push(row);
    map.set(row.mediaBatchId, list);
  }
  return map;
}

async function fetchMediaBatchByIdWithClient(
  client: PoolClient,
  labId: string,
  batchId: string
): Promise<MediaBatchItem | null> {
  const res = await client.query<Omit<MediaBatchItem, 'stockUsages'>>(
    `SELECT b.id, b.batch_code AS "batchCode",
            b.recipe_id AS "recipeId",
            r.code AS "recipeCode",
            r.name AS "recipeName",
            r.base_formula AS "baseFormula",
            b.prepared_volume_ml::float8 AS "preparedVolumeMl",
            b.scaled_ingredients AS "scaledIngredients",
            b.measured_ph::float8 AS "measuredPh",
            b.autoclave_temp_c::float8 AS "autoclaveTempC",
            b.autoclave_duration_min AS "autoclaveDurationMin",
            b.autoclave_cycle_code AS "autoclaveCycleCode",
            b.equipment_id AS "equipmentId",
            eq.equipment_code AS "equipmentCode",
            eq.name AS "equipmentName",
            b.prepared_by AS "preparedBy",
            u.full_name AS "preparedByName",
            b.prepared_at::text AS "preparedAt",
            b.expires_at::text AS "expiresAt",
            b.status,
            b.notes,
            b.updated_at::text AS "updatedAt",
            (SELECT COUNT(*)::int FROM public.in_vitro_cultures c WHERE c.media_batch_id = b.id AND c.lab_id = b.lab_id) AS "cultureCount",
            (SELECT COUNT(*)::int FROM public.in_vitro_cultures c
              WHERE c.media_batch_id = b.id AND c.lab_id = b.lab_id
                AND (c.status = 'contaminated' OR c.contamination_agent <> 'none'
                     OR (c.contamination_status IS NOT NULL AND lower(c.contamination_status) <> 'clean' AND btrim(c.contamination_status) <> ''))
            ) AS "contaminatedCultureCount"
     FROM public.media_batches b
     JOIN public.media_recipes r ON r.id = b.recipe_id
     JOIN public.users u ON u.id = b.prepared_by
     LEFT JOIN public.equipment eq ON eq.id = b.equipment_id
     WHERE b.id = $1 AND b.lab_id = $2`,
    [batchId, labId]
  );
  const row = res.rows[0];
  if (!row) return null;
  const usageMap = await fetchBatchStockUsagesMap(client, labId, [row.id]);
  return {
    ...row,
    scaledIngredients: Array.isArray(row.scaledIngredients) ? row.scaledIngredients : [],
    stockUsages: usageMap.get(row.id) ?? [],
  };
}

export async function listAuthorizedMediaBatches(
  pool: DbPool,
  actor: PlantMaterialActor,
  filters?: {
    recipeId?: string;
    status?: MediaBatchStatus;
    search?: string;
  }
): Promise<{ items: MediaBatchItem[] }> {
  return withMediaReadDb(pool, actor, async (client) => {
    const where: string[] = ['b.lab_id = $1'];
    const params: unknown[] = [actor.labId];

    if (filters?.recipeId) {
      params.push(filters.recipeId);
      where.push(`b.recipe_id = $${params.length}`);
    }
    if (filters?.status) {
      params.push(filters.status);
      where.push(`b.status = $${params.length}`);
    }
    if (filters?.search?.trim()) {
      params.push(`%${filters.search.trim()}%`);
      where.push(`(b.batch_code ILIKE $${params.length} OR r.name ILIKE $${params.length} OR COALESCE(b.autoclave_cycle_code, '') ILIKE $${params.length})`);
    }

    const res = await client.query<Omit<MediaBatchItem, 'stockUsages'>>(
      `SELECT b.id, b.batch_code AS "batchCode",
              b.recipe_id AS "recipeId",
              r.code AS "recipeCode",
              r.name AS "recipeName",
              r.base_formula AS "baseFormula",
              b.prepared_volume_ml::float8 AS "preparedVolumeMl",
              b.scaled_ingredients AS "scaledIngredients",
              b.measured_ph::float8 AS "measuredPh",
              b.autoclave_temp_c::float8 AS "autoclaveTempC",
              b.autoclave_duration_min AS "autoclaveDurationMin",
              b.autoclave_cycle_code AS "autoclaveCycleCode",
              b.equipment_id AS "equipmentId",
              eq.equipment_code AS "equipmentCode",
              eq.name AS "equipmentName",
              b.prepared_by AS "preparedBy",
              u.full_name AS "preparedByName",
              b.prepared_at::text AS "preparedAt",
              b.expires_at::text AS "expiresAt",
              b.status,
              b.notes,
              b.updated_at::text AS "updatedAt",
              (SELECT COUNT(*)::int FROM public.in_vitro_cultures c WHERE c.media_batch_id = b.id AND c.lab_id = b.lab_id) AS "cultureCount",
              (SELECT COUNT(*)::int FROM public.in_vitro_cultures c
                WHERE c.media_batch_id = b.id AND c.lab_id = b.lab_id
                  AND (c.status = 'contaminated' OR c.contamination_agent <> 'none'
                       OR (c.contamination_status IS NOT NULL AND lower(c.contamination_status) <> 'clean' AND btrim(c.contamination_status) <> ''))
              ) AS "contaminatedCultureCount"
       FROM public.media_batches b
       JOIN public.media_recipes r ON r.id = b.recipe_id
       JOIN public.users u ON u.id = b.prepared_by
       LEFT JOIN public.equipment eq ON eq.id = b.equipment_id
       WHERE ${where.join(' AND ')}
       ORDER BY b.prepared_at DESC`,
      params
    );

    const batchIds = res.rows.map((r) => r.id);
    const usageMap = await fetchBatchStockUsagesMap(client, actor.labId, batchIds);

    return {
      items: res.rows.map((row) => ({
        ...row,
        scaledIngredients: Array.isArray(row.scaledIngredients) ? row.scaledIngredients : [],
        stockUsages: usageMap.get(row.id) ?? [],
      })),
    };
  });
}

export async function createAuthorizedMediaBatch(
  pool: DbPool,
  actor: PlantMaterialActor,
  input: {
    batchCode: string;
    recipeId: string;
    preparedVolumeMl: number;
    measuredPh?: number | null;
    autoclaveTempC?: number | null;
    autoclaveDurationMin?: number | null;
    autoclaveCycleCode?: string | null;
    equipmentId?: string | null;
    preparedAt?: string | null;
    expiresAt?: string | null;
    status?: MediaBatchStatus;
    notes?: string | null;
    stockDeductions?: MediaBatchStockDeductionInput[];
  }
): Promise<MediaBatchItem> {
  return withMediaWriteDb(pool, actor, async (client) => {
    try {
      const recipe = await fetchMediaRecipeByIdWithClient(client, actor.labId, input.recipeId);
      if (!recipe) {
        throw new AppError(404, 'MEDIA_RECIPE_NOT_FOUND', 'Seçilen besi ortamı reçetesi bulunamadı.');
      }

      const { scaledIngredients } = scaleMediaIngredients(recipe.ingredients, input.preparedVolumeMl);

      const insBatch = await client.query<{ id: string }>(
        `INSERT INTO public.media_batches (
           lab_id, batch_code, recipe_id, prepared_volume_ml, scaled_ingredients,
           measured_ph, autoclave_temp_c, autoclave_duration_min, autoclave_cycle_code,
           equipment_id, prepared_by, prepared_at, expires_at, status, notes
         ) VALUES (
           $1, $2, $3, $4, $5::jsonb,
           $6, $7, $8, $9,
           $10, $11, COALESCE($12::timestamptz, pg_catalog.clock_timestamp()), $13::timestamptz, $14, $15
         )
         RETURNING id`,
        [
          actor.labId,
          input.batchCode.trim(),
          input.recipeId,
          input.preparedVolumeMl,
          JSON.stringify(scaledIngredients),
          input.measuredPh ?? null,
          input.autoclaveTempC ?? recipe.autoclaveTempC,
          input.autoclaveDurationMin ?? recipe.autoclaveDurationMin,
          input.autoclaveCycleCode?.trim() || null,
          input.equipmentId || null,
          actor.userId,
          input.preparedAt || null,
          input.expiresAt || null,
          input.status ?? 'prepared',
          input.notes?.trim() || null,
        ]
      );
      const batchId = insBatch.rows[0]!.id;

      const deductions = input.stockDeductions ?? [];
      for (const ded of deductions) {
        const lotRes = await client.query<{
          id: string;
          inventory_item_id: string;
          unit: string;
          lot_number: string;
        }>(
          `SELECT id, inventory_item_id, unit, lot_number
           FROM public.inventory_lots
           WHERE id = $1 AND lab_id = $2`,
          [ded.inventoryLotId, actor.labId]
        );
        const lot = lotRes.rows[0];
        if (!lot) {
          throw new AppError(404, 'INVENTORY_LOT_NOT_FOUND', 'Stok düşümü yapılacak envanter lotu bu laboratuvarda bulunamadı.');
        }

        const effectiveUnit = (ded.unitText?.trim() || lot.unit).trim();
        const movNote = ded.notes?.trim()
          ? `Besi lotu ${input.batchCode.trim()}: ${ded.notes.trim()}`
          : `Besi lotu hazırlama (${input.batchCode.trim()} / ${recipe.code})`;

        // Atomic ledger write inside the same DB transaction — trg_inventory_stock_movements_apply_atomic
        // verifies balance, updates inventory_lots.current_quantity, and rolls back entire batch on INSUFFICIENT_STOCK.
        const movRes = await client.query<{
          id: string;
          quantity_before: string;
          quantity_after: string;
        }>(
          `INSERT INTO public.inventory_stock_movements (
             lab_id, inventory_item_id, lot_id, movement_type, direction,
             quantity, unit, occurred_at, performed_by_user_id, notes
           ) VALUES (
             $1, $2, $3, 'lab_use', -1,
             $4, $5, pg_catalog.clock_timestamp(), $6, $7
           )
           RETURNING id, quantity_before::text, quantity_after::text`,
          [
            actor.labId,
            lot.inventory_item_id,
            lot.id,
            ded.quantity,
            effectiveUnit,
            actor.userId,
            movNote,
          ]
        );
        const movement = movRes.rows[0]!;

        await client.query(
          `INSERT INTO public.media_batch_stock_usages (
             lab_id, media_batch_id, inventory_lot_id, stock_movement_id,
             deducted_quantity, unit_text
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            actor.labId,
            batchId,
            lot.id,
            movement.id,
            ded.quantity,
            effectiveUnit,
          ]
        );

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'inventory.movement.recorded',
          entityType: 'inventory_stock_movement',
          entityId: movement.id,
          ipAddress: actor.ipAddress,
          metadata: {
            source: 'media_batch_preparation',
            mediaBatchId: batchId,
            batchCode: input.batchCode.trim(),
            inventoryLotId: lot.id,
            lotNumber: lot.lot_number,
            quantity: ded.quantity,
            unit: effectiveUnit,
            quantityBefore: Number(movement.quantity_before),
            quantityAfter: Number(movement.quantity_after),
          },
        });
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'media_batch.created',
        entityType: 'media_batch',
        entityId: batchId,
        ipAddress: actor.ipAddress,
        metadata: {
          batchCode: input.batchCode.trim(),
          recipeId: recipe.id,
          recipeCode: recipe.code,
          preparedVolumeMl: input.preparedVolumeMl,
          autoclaveCycleCode: input.autoclaveCycleCode?.trim() || null,
          stockDeductionCount: deductions.length,
        },
      });

      return (await fetchMediaBatchByIdWithClient(client, actor.labId, batchId))!;
    } catch (err) {
      mapMediaPgError(err);
    }
  });
}

export async function updateAuthorizedMediaBatch(
  pool: DbPool,
  actor: PlantMaterialActor,
  batchId: string,
  input: Partial<{
    measuredPh: number | null;
    autoclaveTempC: number | null;
    autoclaveDurationMin: number | null;
    autoclaveCycleCode: string | null;
    equipmentId: string | null;
    expiresAt: string | null;
    status: MediaBatchStatus;
    notes: string | null;
  }>
): Promise<MediaBatchItem> {
  return withMediaWriteDb(pool, actor, async (client) => {
    try {
      const sets: string[] = ['updated_at = pg_catalog.clock_timestamp()'];
      const params: unknown[] = [batchId, actor.labId];

      if (input.measuredPh !== undefined) { params.push(input.measuredPh); sets.push(`measured_ph = $${params.length}`); }
      if (input.autoclaveTempC !== undefined) { params.push(input.autoclaveTempC); sets.push(`autoclave_temp_c = $${params.length}`); }
      if (input.autoclaveDurationMin !== undefined) { params.push(input.autoclaveDurationMin); sets.push(`autoclave_duration_min = $${params.length}`); }
      if (input.autoclaveCycleCode !== undefined) { params.push(input.autoclaveCycleCode?.trim() || null); sets.push(`autoclave_cycle_code = $${params.length}`); }
      if (input.equipmentId !== undefined) { params.push(input.equipmentId || null); sets.push(`equipment_id = $${params.length}`); }
      if (input.expiresAt !== undefined) { params.push(input.expiresAt || null); sets.push(`expires_at = $${params.length}::timestamptz`); }
      if (input.status !== undefined) { params.push(input.status); sets.push(`status = $${params.length}`); }
      if (input.notes !== undefined) { params.push(input.notes?.trim() || null); sets.push(`notes = $${params.length}`); }

      const upd = await client.query<{ id: string }>(
        `UPDATE public.media_batches SET ${sets.join(', ')} WHERE id = $1 AND lab_id = $2 RETURNING id`,
        params
      );
      if (!upd.rows[0]) {
        throw new AppError(404, 'MEDIA_BATCH_NOT_FOUND', 'Besi ortamı hazırlama lotu bulunamadı.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'media_batch.updated',
        entityType: 'media_batch',
        entityId: batchId,
        ipAddress: actor.ipAddress,
        metadata: { updatedFields: Object.keys(input) },
      });

      return (await fetchMediaBatchByIdWithClient(client, actor.labId, batchId))!;
    } catch (err) {
      mapMediaPgError(err);
    }
  });
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return roundTo((part / total) * 100, 2);
}

export async function getAuthorizedContaminationAnalytics(
  pool: DbPool,
  actor: PlantMaterialActor,
  filters?: {
    dateFrom?: string;
    dateTo?: string;
    recipeId?: string;
    mediaBatchId?: string;
    contaminationAgent?: ContaminationAgent;
    materialId?: string;
  }
): Promise<ContaminationAnalyticsReport> {
  return withMediaReadDb(pool, actor, async (client) => {
    const where: string[] = ['c.lab_id = $1'];
    const params: unknown[] = [actor.labId];

    if (filters?.dateFrom) {
      params.push(filters.dateFrom);
      where.push(`c.initiation_date >= $${params.length}::date`);
    }
    if (filters?.dateTo) {
      params.push(filters.dateTo);
      where.push(`c.initiation_date <= $${params.length}::date`);
    }
    if (filters?.recipeId) {
      params.push(filters.recipeId);
      where.push(`b.recipe_id = $${params.length}`);
    }
    if (filters?.mediaBatchId) {
      params.push(filters.mediaBatchId);
      where.push(`c.media_batch_id = $${params.length}`);
    }
    if (filters?.contaminationAgent) {
      params.push(filters.contaminationAgent);
      where.push(`c.contamination_agent = $${params.length}`);
    }
    if (filters?.materialId) {
      params.push(filters.materialId);
      where.push(`c.material_id = $${params.length}`);
    }

    const res = await client.query<{
      id: string;
      status: string;
      contaminationStatus: string;
      contaminationAgent: ContaminationAgent;
      subcultureCount: number;
      mediaName: string;
      mediaBatchId: string | null;
      batchCode: string | null;
      autoclaveCycleCode: string | null;
      recipeId: string | null;
      recipeCode: string | null;
      recipeName: string | null;
      baseFormula: string | null;
      operatorId: string;
      operatorName: string;
    }>(
      `SELECT c.id,
              c.status,
              c.contamination_status AS "contaminationStatus",
              c.contamination_agent AS "contaminationAgent",
              c.subculture_count AS "subcultureCount",
              c.media_name AS "mediaName",
              c.media_batch_id AS "mediaBatchId",
              b.batch_code AS "batchCode",
              b.autoclave_cycle_code AS "autoclaveCycleCode",
              r.id AS "recipeId",
              r.code AS "recipeCode",
              r.name AS "recipeName",
              r.base_formula AS "baseFormula",
              c.created_by_user_id AS "operatorId",
              u.full_name AS "operatorName"
       FROM public.in_vitro_cultures c
       JOIN public.users u ON u.id = c.created_by_user_id
       LEFT JOIN public.media_batches b ON b.id = c.media_batch_id
       LEFT JOIN public.media_recipes r ON r.id = b.recipe_id
       WHERE ${where.join(' AND ')}`,
      params
    );

    const rows = res.rows;
    const isContaminatedRow = (r: (typeof rows)[number]): boolean =>
      r.status === 'contaminated' ||
      r.contaminationAgent !== 'none' ||
      (typeof r.contaminationStatus === 'string' &&
        r.contaminationStatus.trim() !== '' &&
        r.contaminationStatus.trim().toLowerCase() !== 'clean');

    const totalCultures = rows.length;
    let contaminatedCultures = 0;

    const agentCounts = new Map<ContaminationAgent, number>();
    const recipeAgg = new Map<string, { recipeId: string | null; recipeCode: string; recipeName: string; baseFormula: string; total: number; contaminated: number }>();
    const batchAgg = new Map<string, { batchId: string | null; batchCode: string; recipeName: string; autoclaveCycleCode: string | null; total: number; contaminated: number }>();
    const cycleAgg = new Map<string, { cycleCode: string; batchIds: Set<string>; total: number; contaminated: number }>();
    const operatorAgg = new Map<string, { userId: string; operatorName: string; total: number; contaminated: number }>();
    const subcultureAgg = new Map<number, { subcultureCount: number; total: number; contaminated: number }>();

    for (const r of rows) {
      const contaminated = isContaminatedRow(r);
      if (contaminated) {
        contaminatedCultures++;
        const effectiveAgent: ContaminationAgent =
          r.contaminationAgent && r.contaminationAgent !== 'none' ? r.contaminationAgent : 'unknown';
        agentCounts.set(effectiveAgent, (agentCounts.get(effectiveAgent) ?? 0) + 1);
      }

      // By recipe
      const recipeKey = r.recipeId ?? `unlinked:${r.mediaName}`;
      const recEntry = recipeAgg.get(recipeKey) ?? {
        recipeId: r.recipeId,
        recipeCode: r.recipeCode ?? 'REÇETESİZ',
        recipeName: r.recipeName ?? r.mediaName,
        baseFormula: r.baseFormula ?? 'custom',
        total: 0,
        contaminated: 0,
      };
      recEntry.total++;
      if (contaminated) recEntry.contaminated++;
      recipeAgg.set(recipeKey, recEntry);

      // By batch
      const batchKey = r.mediaBatchId ?? 'unlinked';
      const batchEntry = batchAgg.get(batchKey) ?? {
        batchId: r.mediaBatchId,
        batchCode: r.batchCode ?? 'Lot Bağlantısız',
        recipeName: r.recipeName ?? r.mediaName,
        autoclaveCycleCode: r.autoclaveCycleCode ?? null,
        total: 0,
        contaminated: 0,
      };
      batchEntry.total++;
      if (contaminated) batchEntry.contaminated++;
      batchAgg.set(batchKey, batchEntry);

      // By autoclave cycle
      const cycleKey = r.autoclaveCycleCode?.trim() || 'Belirtilmemiş';
      const cycleEntry = cycleAgg.get(cycleKey) ?? {
        cycleCode: cycleKey,
        batchIds: new Set<string>(),
        total: 0,
        contaminated: 0,
      };
      if (r.mediaBatchId) cycleEntry.batchIds.add(r.mediaBatchId);
      cycleEntry.total++;
      if (contaminated) cycleEntry.contaminated++;
      cycleAgg.set(cycleKey, cycleEntry);

      // By operator
      const opEntry = operatorAgg.get(r.operatorId) ?? {
        userId: r.operatorId,
        operatorName: r.operatorName,
        total: 0,
        contaminated: 0,
      };
      opEntry.total++;
      if (contaminated) opEntry.contaminated++;
      operatorAgg.set(r.operatorId, opEntry);

      // By subculture count
      const subEntry = subcultureAgg.get(r.subcultureCount) ?? {
        subcultureCount: r.subcultureCount,
        total: 0,
        contaminated: 0,
      };
      subEntry.total++;
      if (contaminated) subEntry.contaminated++;
      subcultureAgg.set(r.subcultureCount, subEntry);
    }

    const cleanCultures = totalCultures - contaminatedCultures;

    return {
      summary: {
        totalCultures,
        contaminatedCultures,
        cleanCultures,
        contaminationRatePct: pct(contaminatedCultures, totalCultures),
      },
      byAgent: [...agentCounts.entries()]
        .map(([agent, count]) => ({
          agent,
          count,
          shareOfContaminatedPct: pct(count, contaminatedCultures),
          rateOfTotalPct: pct(count, totalCultures),
        }))
        .sort((a, b) => b.count - a.count),
      byRecipe: [...recipeAgg.values()]
        .map((e) => ({
          recipeId: e.recipeId,
          recipeCode: e.recipeCode,
          recipeName: e.recipeName,
          baseFormula: e.baseFormula,
          totalCultures: e.total,
          contaminatedCultures: e.contaminated,
          contaminationRatePct: pct(e.contaminated, e.total),
        }))
        .sort((a, b) => b.contaminationRatePct - a.contaminationRatePct || b.contaminatedCultures - a.contaminatedCultures),
      byBatch: [...batchAgg.values()]
        .map((e) => ({
          batchId: e.batchId,
          batchCode: e.batchCode,
          recipeName: e.recipeName,
          autoclaveCycleCode: e.autoclaveCycleCode,
          totalCultures: e.total,
          contaminatedCultures: e.contaminated,
          contaminationRatePct: pct(e.contaminated, e.total),
        }))
        .sort((a, b) => b.contaminationRatePct - a.contaminationRatePct || b.contaminatedCultures - a.contaminatedCultures),
      byAutoclaveCycle: [...cycleAgg.values()]
        .map((e) => ({
          cycleCode: e.cycleCode,
          batchCount: e.batchIds.size,
          totalCultures: e.total,
          contaminatedCultures: e.contaminated,
          contaminationRatePct: pct(e.contaminated, e.total),
        }))
        .sort((a, b) => b.contaminationRatePct - a.contaminationRatePct || b.contaminatedCultures - a.contaminatedCultures),
      byOperator: [...operatorAgg.values()]
        .map((e) => ({
          userId: e.userId,
          operatorName: e.operatorName,
          totalCultures: e.total,
          contaminatedCultures: e.contaminated,
          contaminationRatePct: pct(e.contaminated, e.total),
        }))
        .sort((a, b) => b.contaminationRatePct - a.contaminationRatePct || b.contaminatedCultures - a.contaminatedCultures),
      bySubcultureCount: [...subcultureAgg.values()]
        .map((e) => ({
          subcultureCount: e.subcultureCount,
          label: e.subcultureCount === 0 ? 'Pasaj 0 (Başlangıç)' : `Pasaj ${e.subcultureCount}`,
          totalCultures: e.total,
          contaminatedCultures: e.contaminated,
          contaminationRatePct: pct(e.contaminated, e.total),
        }))
        .sort((a, b) => a.subcultureCount - b.subcultureCount),
    };
  });
}

export async function deleteAuthorizedMediaRecipe(
  pool: DbPool,
  actor: PlantMaterialActor,
  recipeId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_MEDIA_RECIPE_DELETE',
      'Besi ortamı reçetesini kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withMediaWriteDb(pool, actor, async (client) => {
    const existingRes = await client.query<{ id: string; code: string; name: string; is_active: boolean }>(
      `SELECT id, code, name, is_active FROM public.media_recipes WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
      [recipeId, actor.labId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'MEDIA_RECIPE_NOT_FOUND', 'Silinecek besi ortamı reçetesi bulunamadı.');
    }

    const depRes = await client.query<{ batches: number }>(
      `SELECT COUNT(*)::int AS batches FROM public.media_batches WHERE recipe_id = $1 AND lab_id = $2`,
      [recipeId, actor.labId]
    );
    const batches = depRes.rows[0]?.batches ?? 0;
    const dependencies: Record<string, number> = {};
    if (batches > 0) dependencies.mediaBatches = batches;

    if (batches > 0 && !options?.force) {
      throw new AppError(
        409,
        'MEDIA_RECIPE_HAS_BATCHES',
        `Bu reçeteye bağlı ${batches} hazırlama lotu bulunuyor. Kalıcı silmek için zorunlu silmeyi (force=true) doğrulayın veya reçeteyi pasife alın.`,
        {
          totalDependencies: batches,
          dependencies,
          canForceDelete: true,
          canArchive: existing.is_active,
        }
      );
    }

    if (batches > 0) {
      await client.query(
        `UPDATE public.in_vitro_cultures SET media_batch_id = NULL
         WHERE lab_id = $2 AND media_batch_id IN (SELECT id FROM public.media_batches WHERE recipe_id = $1 AND lab_id = $2)`,
        [recipeId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.media_batch_stock_usages
         WHERE lab_id = $2 AND media_batch_id IN (SELECT id FROM public.media_batches WHERE recipe_id = $1 AND lab_id = $2)`,
        [recipeId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.media_batches WHERE recipe_id = $1 AND lab_id = $2`,
        [recipeId, actor.labId]
      );
    }

    await client.query(
      `DELETE FROM public.media_recipe_ingredients WHERE recipe_id = $1 AND lab_id = $2`,
      [recipeId, actor.labId]
    );
    await client.query(
      `DELETE FROM public.media_recipes WHERE id = $1 AND lab_id = $2`,
      [recipeId, actor.labId]
    );

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      eventType: 'plant_materials.media_recipe.deleted',
      entityType: 'media_recipe',
      entityId: existing.id,
      ipAddress: actor.ipAddress ?? null,
      metadata: { code: existing.code, name: existing.name, force: Boolean(options?.force), cleanedDependencies: dependencies },
    });

    return { deletedId: existing.id, code: existing.code, cleanedDependencies: dependencies };
  });
}

export async function deleteAuthorizedMediaBatch(
  pool: DbPool,
  actor: PlantMaterialActor,
  batchId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; batchCode: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_MEDIA_BATCH_DELETE',
      'Besi ortamı hazırlama lotunu kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withMediaWriteDb(pool, actor, async (client) => {
    const existingRes = await client.query<{ id: string; batch_code: string; status: string }>(
      `SELECT id, batch_code, status FROM public.media_batches WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
      [batchId, actor.labId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'MEDIA_BATCH_NOT_FOUND', 'Silinecek besi ortamı lotu bulunamadı.');
    }

    const depRes = await client.query<{ cultures: number; stock_usages: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM public.in_vitro_cultures WHERE media_batch_id = $1 AND lab_id = $2) AS cultures,
         (SELECT COUNT(*)::int FROM public.media_batch_stock_usages WHERE media_batch_id = $1 AND lab_id = $2) AS stock_usages`,
      [batchId, actor.labId]
    );
    const c = depRes.rows[0] ?? { cultures: 0, stock_usages: 0 };
    const dependencies: Record<string, number> = {};
    if (c.cultures > 0) dependencies.cultures = c.cultures;
    if (c.stock_usages > 0) dependencies.stockUsages = c.stock_usages;
    const totalDependencies = Object.values(dependencies).reduce((sum, n) => sum + n, 0);

    if (totalDependencies > 0 && !options?.force) {
      throw new AppError(
        409,
        'MEDIA_BATCH_HAS_DEPENDENCIES',
        `Bu besi ortamı lotuna bağlı ${totalDependencies} kayıt bulunuyor (${Object.entries(dependencies)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ')}). Kalıcı silmek için zorunlu silmeyi (force=true) doğrulayın veya lotu imha/tükendi durumuna alın.`,
        {
          totalDependencies,
          dependencies,
          canForceDelete: true,
          canArchive: existing.status !== 'discarded',
        }
      );
    }

    await client.query(
      `UPDATE public.in_vitro_cultures SET media_batch_id = NULL WHERE media_batch_id = $1 AND lab_id = $2`,
      [batchId, actor.labId]
    );
    await client.query(
      `DELETE FROM public.media_batch_stock_usages WHERE media_batch_id = $1 AND lab_id = $2`,
      [batchId, actor.labId]
    );
    await client.query(
      `DELETE FROM public.media_batches WHERE id = $1 AND lab_id = $2`,
      [batchId, actor.labId]
    );

    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      eventType: 'plant_materials.media_batch.deleted',
      entityType: 'media_batch',
      entityId: existing.id,
      ipAddress: actor.ipAddress ?? null,
      metadata: { batchCode: existing.batch_code, force: Boolean(options?.force), cleanedDependencies: dependencies },
    });

    return { deletedId: existing.id, batchCode: existing.batch_code, cleanedDependencies: dependencies };
  });
}
