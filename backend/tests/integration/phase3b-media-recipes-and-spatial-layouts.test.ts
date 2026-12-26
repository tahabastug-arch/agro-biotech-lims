import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!setCookieHeader) return cookies;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const firstPair = item.split(';')[0];
    if (!firstPair) continue;
    const eqIdx = firstPair.indexOf('=');
    if (eqIdx > 0) {
      cookies[firstPair.slice(0, eqIdx).trim()] = firstPair.slice(eqIdx + 1).trim();
    }
  }
  return cookies;
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

describe('Phase 3B — Media Recipes, Contamination Analytics (037) & Experiment Spatial Layouts (038)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({ config: env.config, pool: env.appPool });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (env) await env.teardown();
  });

  beforeEach(async () => {
    await env.resetData();
  });

  async function loginAs(email: string, password: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const cookies = parseCookies(res.headers['set-cookie']);
    const body = res.json() as {
      csrfToken?: string;
      session?: { csrfToken?: string };
      user?: { id: string };
      activeLab?: { id: string };
    };
    const csrfToken = body.csrfToken ?? body.session?.csrfToken ?? '';
    return {
      userId: body.user?.id ?? '',
      labId: body.activeLab?.id ?? '',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      readHeaders: {
        cookie: cookieHeader(cookies),
      },
    };
  }

  it('1. supports media presets, recipe CRUD, scaling, atomic stock-deducting batches with rollback on insufficient stock, culture linkage, contamination analytics, and cross-lab RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const lab1User = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const lab2User = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // 1. Built-in presets (MS, WPM, B5)
    const presetsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/plant-materials/media-presets',
      headers: lab1User.readHeaders,
    });
    expect(presetsRes.statusCode).toBe(200);
    const presetsBody = presetsRes.json() as { presets: Array<{ key: string; ingredients: unknown[] }> };
    expect(presetsBody.presets.map((p) => p.key)).toEqual(['MS', 'WPM', 'B5']);

    // 2. Create inventory item + active lot (10 g MS basal salt)
    const invItemRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/items',
      headers: lab1User.headers,
      payload: {
        itemCode: 'CHEM-MS-01',
        name: 'MS Bazal Tuz',
        category: 'Besi Ortamı',
        materialType: 'media_component',
        baseUnit: 'g',
        criticalStockLevel: 2,
      },
    });
    expect(invItemRes.statusCode).toBe(201);
    const invItemId = (invItemRes.json() as { item: { id: string } }).item.id;

    const invLotRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/lots',
      headers: lab1User.headers,
      payload: {
        inventoryItemId: invItemId,
        lotNumber: 'LOT-MS-2026A',
        initialQuantity: 10,
        unit: 'g',
      },
    });
    expect(invLotRes.statusCode).toBe(201);
    const invLotId = (invLotRes.json() as { lot: { id: string; currentQuantity: number } }).lot.id;

    // 3. Create MS media recipe linked to inventory item
    const createRecipeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials/media-recipes',
      headers: lab1User.headers,
      payload: {
        code: 'MS-STD-100',
        name: 'Murashige & Skoog Standart',
        baseFormula: 'MS',
        referenceVolumeMl: 1000,
        targetPh: 5.8,
        autoclaveTempC: 121,
        autoclaveDurationMin: 20,
        gellingAgent: 'Agar 8 g/L',
        ingredients: [
          {
            inventoryItemId: invItemId,
            ingredientName: 'MS Bazal Tuz',
            role: 'basal_salt',
            amountPerLiter: 4.43,
            unitText: 'g',
            addTiming: 'pre_autoclave',
            sortOrder: 1,
          },
          {
            ingredientName: 'Sükroz',
            role: 'sugar',
            amountPerLiter: 30,
            unitText: 'g',
            addTiming: 'pre_autoclave',
            sortOrder: 2,
          },
        ],
      },
    });
    expect(createRecipeRes.statusCode).toBe(201);
    const recipe = (createRecipeRes.json() as { recipe: { id: string; ingredients: unknown[] } }).recipe;
    expect(recipe.ingredients).toHaveLength(2);

    // 4. Patch recipe and verify scaling preview at 500 mL
    const patchRecipeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/plant-materials/media-recipes/${recipe.id}`,
      headers: lab1User.headers,
      payload: { targetPh: 5.75 },
    });
    expect(patchRecipeRes.statusCode).toBe(200);
    expect((patchRecipeRes.json() as { recipe: { targetPh: number } }).recipe.targetPh).toBe(5.75);

    const scaleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/media-recipes/${recipe.id}/scale?volumeMl=500`,
      headers: lab1User.headers,
    });
    expect(scaleRes.statusCode).toBe(200);
    const scalePreview = (
      scaleRes.json() as {
        preview: { scaleFactor: number; scaledIngredients: Array<{ ingredientName: string; scaledAmount: number }> };
      }
    ).preview;
    expect(scalePreview.scaleFactor).toBe(0.5);
    expect(scalePreview.scaledIngredients.find((i) => i.ingredientName === 'MS Bazal Tuz')?.scaledAmount).toBe(2.215);
    expect(scalePreview.scaledIngredients.find((i) => i.ingredientName === 'Sükroz')?.scaledAmount).toBe(15);

    // 5. Prepare media batch with atomic inventory stock deduction (3 g from 10 g -> 7 g)
    const createBatchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials/media-batches',
      headers: lab1User.headers,
      payload: {
        batchCode: 'MB-MS-2026-01',
        recipeId: recipe.id,
        preparedVolumeMl: 500,
        measuredPh: 5.78,
        autoclaveCycleCode: 'AC-CYCLE-07',
        stockDeductions: [
          {
            inventoryLotId: invLotId,
            quantity: 3,
            unitText: 'g',
          },
        ],
      },
    });
    expect(createBatchRes.statusCode).toBe(201);
    const batch = (
      createBatchRes.json() as {
        batch: {
          id: string;
          batchCode: string;
          scaledIngredients: Array<{ scaledAmount: number }>;
          stockUsages: Array<{ deductedQuantity: number; stockMovementId: string }>;
        };
      }
    ).batch;
    expect(batch.scaledIngredients).toHaveLength(2);
    expect(batch.stockUsages).toHaveLength(1);
    expect(batch.stockUsages[0]?.deductedQuantity).toBe(3);

    const lotAfterSuccess = await env.ownerPool.query<{ current_quantity: string }>(
      `SELECT current_quantity::text FROM public.inventory_lots WHERE id = $1`,
      [invLotId]
    );
    expect(Number(lotAfterSuccess.rows[0]?.current_quantity)).toBe(7);

    // 6. Atomic rollback test: deducting 20 g (> 7 g remaining) must fail with 409 and NOT persist the media batch
    const rollbackRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials/media-batches',
      headers: lab1User.headers,
      payload: {
        batchCode: 'MB-ROLLBACK-FAIL',
        recipeId: recipe.id,
        preparedVolumeMl: 1000,
        stockDeductions: [
          {
            inventoryLotId: invLotId,
            quantity: 20,
            unitText: 'g',
          },
        ],
      },
    });
    expect(rollbackRes.statusCode).toBe(409);
    expect((rollbackRes.json() as { error?: { code?: string }; code?: string }).error?.code ?? (rollbackRes.json() as { code?: string }).code).toBe('INSUFFICIENT_STOCK');

    const rolledBackBatchCheck = await env.ownerPool.query(
      `SELECT id FROM public.media_batches WHERE batch_code = 'MB-ROLLBACK-FAIL'`
    );
    expect(rolledBackBatchCheck.rowCount).toBe(0);

    const lotAfterRollback = await env.ownerPool.query<{ current_quantity: string }>(
      `SELECT current_quantity::text FROM public.inventory_lots WHERE id = $1`,
      [invLotId]
    );
    expect(Number(lotAfterRollback.rows[0]?.current_quantity)).toBe(7);

    // 7. Create plant material & link in_vitro_cultures to media batch + subculture + contamination agents
    const pmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: lab1User.headers,
      payload: {
        materialCode: 'PM-CONTAM-01',
        name: 'Domates Hattı A1',
        materialType: 'tissue_culture_line',
      },
    });
    expect(pmRes.statusCode).toBe(201);
    const materialId = (pmRes.json() as { material: { id: string } }).material.id;

    // Clean culture (pasaj 0)
    const c1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${materialId}/cultures`,
      headers: lab1User.headers,
      payload: {
        cultureCode: 'IVC-001',
        mediaName: 'MS Standart',
        mediaBatchId: batch.id,
        cultureType: 'shoot',
        contaminationAgent: 'none',
      },
    });
    expect(c1Res.statusCode).toBe(201);
    const c1Id = (c1Res.json() as { culture: { id: string; mediaBatchCode: string } }).culture.id;
    expect((c1Res.json() as { culture: { mediaBatchCode: string } }).culture.mediaBatchCode).toBe('MB-MS-2026-01');

    // Contaminated culture (pasaj 0, bacterial)
    const c2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/${materialId}/cultures`,
      headers: lab1User.headers,
      payload: {
        cultureCode: 'IVC-002',
        mediaName: 'MS Standart',
        mediaBatchId: batch.id,
        cultureType: 'callus',
        contaminationAgent: 'bacterial',
        contaminationNotes: 'Sütlü koloni gözlendi',
      },
    });
    expect(c2Res.statusCode).toBe(201);

    // Subculture (pasaj 1) then mark as fungal contaminated
    const subRes = await app.inject({
      method: 'POST',
      url: `/api/v1/plant-materials/cultures/${c1Id}/subcultures`,
      headers: lab1User.headers,
      payload: {
        newCultureCode: 'IVC-001-P1',
        newMediaName: 'MS Standart',
        mediaBatchId: batch.id,
      },
    });
    expect(subRes.statusCode).toBe(201);
    const subCultureId = (subRes.json() as { newCulture: { id: string } }).newCulture.id;

    const patchSubRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/plant-materials/cultures/${subCultureId}`,
      headers: lab1User.headers,
      payload: {
        status: 'contaminated',
        contaminationAgent: 'fungal',
      },
    });
    expect(patchSubRes.statusCode).toBe(200);

    // 8. Query contamination analytics
    const analyticsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/plant-materials/contamination-analytics',
      headers: lab1User.readHeaders,
    });
    expect(analyticsRes.statusCode).toBe(200);
    const analytics = (
      analyticsRes.json() as {
        analytics: {
          summary: { totalCultures: number; contaminatedCultures: number; cleanCultures: number; contaminationRatePct: number };
          byAgent: Array<{ agent: string; count: number }>;
          byRecipe: Array<{ recipeCode: string; contaminatedCultures: number; totalCultures: number }>;
          byBatch: Array<{ batchCode: string; contaminatedCultures: number; totalCultures: number }>;
          byAutoclaveCycle: Array<{ cycleCode: string; contaminatedCultures: number; totalCultures: number }>;
          byOperator: Array<{ operatorName: string; contaminatedCultures: number; totalCultures: number }>;
          bySubcultureCount: Array<{ subcultureCount: number; contaminatedCultures: number; totalCultures: number }>;
        };
      }
    ).analytics;

    expect(analytics.summary.totalCultures).toBe(3);
    expect(analytics.summary.contaminatedCultures).toBe(2);
    expect(analytics.summary.cleanCultures).toBe(1);
    expect(analytics.summary.contaminationRatePct).toBeCloseTo(66.67, 1);
    expect(analytics.byAgent.map((a) => a.agent).sort()).toEqual(['bacterial', 'fungal']);
    expect(analytics.byRecipe.find((r) => r.recipeCode === 'MS-STD-100')?.contaminatedCultures).toBe(2);
    expect(analytics.byBatch.find((b) => b.batchCode === 'MB-MS-2026-01')?.totalCultures).toBe(3);
    expect(analytics.byAutoclaveCycle.find((c) => c.cycleCode === 'AC-CYCLE-07')?.contaminatedCultures).toBe(2);
    expect(analytics.byOperator.length).toBe(1);
    expect(analytics.bySubcultureCount.find((s) => s.subcultureCount === 0)?.totalCultures).toBe(2);
    expect(analytics.bySubcultureCount.find((s) => s.subcultureCount === 1)?.contaminatedCultures).toBe(1);

    // 9. Cross-lab RLS isolation check (Lab 2 cannot see Lab 1's recipes, batches, or analytics)
    const lab2RecipesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/plant-materials/media-recipes',
      headers: lab2User.readHeaders,
    });
    expect(lab2RecipesRes.statusCode).toBe(200);
    expect((lab2RecipesRes.json() as { items: unknown[] }).items).toHaveLength(0);

    const lab2DirectRecipeRes = await app.inject({
      method: 'GET',
      url: `/api/v1/plant-materials/media-recipes/${recipe.id}`,
      headers: lab2User.readHeaders,
    });
    expect(lab2DirectRecipeRes.statusCode).toBe(404);

    const lab2AnalyticsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/plant-materials/contamination-analytics',
      headers: lab2User.readHeaders,
    });
    expect(lab2AnalyticsRes.statusCode).toBe(200);
    expect((lab2AnalyticsRes.json() as { analytics: { summary: { totalCultures: number } } }).analytics.summary.totalCultures).toBe(0);
  });

  it('2. supports spatial layout CRUD, bounds/collision guards, deterministic RCBD/CRD randomization, direct cell observations into experiment_observations, and cross-lab RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const lab1User = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const lab2User = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Fetch a writable Lab 1 project
    const projRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: lab1User.readHeaders,
    });
    expect(projRes.statusCode).toBe(200);
    const projectId = (projRes.json() as { projects: Array<{ id: string }> }).projects[0]!.id;

    // Create experiment under Lab 1 project
    const expRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: lab1User.headers,
      payload: {
        experimentCode: 'EXP-SPATIAL-01',
        title: 'Sera Tuz Stresi Deneyi',
        projectId,
        experimentType: 'stress_tolerance',
        designType: 'randomized_complete_block',
      },
    });
    expect(expRes.statusCode).toBe(201);
    const experimentId = (expRes.json() as { experiment: { id: string } }).experiment.id;

    // Create 3 experiment groups (Control, 50mM NaCl, 100mM NaCl)
    const groupIds: string[] = [];
    for (const [code, name, type, treatment] of [
      ['CTRL', 'Kontrol', 'control', '0 mM NaCl'],
      ['T1', 'Orta Tuz', 'treatment', '50 mM NaCl'],
      ['T2', 'Yüksek Tuz', 'treatment', '100 mM NaCl'],
    ] as const) {
      const gRes = await app.inject({
        method: 'POST',
        url: `/api/v1/experiments/${experimentId}/groups`,
        headers: lab1User.headers,
        payload: {
          groupCode: code,
          name,
          groupType: type,
          treatmentName: treatment,
          replicateCount: 3,
        },
      });
      expect(gRes.statusCode).toBe(201);
      const expDetail = gRes.json() as { experiment: { groups: Array<{ id: string; groupCode: string }> } };
      const createdGroup = expDetail.experiment.groups.find((g) => g.groupCode === code);
      expect(createdGroup).toBeDefined();
      groupIds.push(createdGroup!.id);
    }

    // Create a sample and plant material for cell assignment
    const sampleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: lab1User.headers,
      payload: {
        sampleCode: 'SMP-PLOT-A1',
        name: 'Parsel A1 Yaprak Numunesi',
        sampleType: 'plant_tissue',
      },
    });
    expect(sampleRes.statusCode).toBe(201);
    const sampleId = (sampleRes.json() as { sample: { id: string } }).sample.id;

    const pmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/plant-materials',
      headers: lab1User.headers,
      payload: {
        materialCode: 'PM-PLOT-01',
        name: 'Buğday Çeşidi X',
        materialType: 'cultivar',
      },
    });
    expect(pmRes.statusCode).toBe(201);
    const plantMaterialId = (pmRes.json() as { material: { id: string } }).material.id;

    // 1. Create 3x6 greenhouse bench RCBD layout (18 cells)
    const createLayoutRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts`,
      headers: lab1User.headers,
      payload: {
        code: 'GH-BENCH-01',
        name: 'Sera 1 Tezgâh A',
        environmentType: 'greenhouse_bench',
        designType: 'rcbd',
        rows: 3,
        cols: 6,
        blockCount: 3,
      },
    });
    expect(createLayoutRes.statusCode).toBe(201);
    const layout = (
      createLayoutRes.json() as {
        layout: { id: string; rows: number; cols: number; cells: Array<{ id: string; cellLabel: string; rowIndex: number; colIndex: number }> };
      }
    ).layout;
    expect(layout.cells).toHaveLength(18);
    expect(layout.cells.find((c) => c.rowIndex === 1 && c.colIndex === 1)?.cellLabel).toBe('A1');
    expect(layout.cells.find((c) => c.rowIndex === 3 && c.colIndex === 6)?.cellLabel).toBe('C6');

    // 2. Bounds guard: row 4 on a 3x6 layout must fail with 400 SPATIAL_CELL_OUT_OF_BOUNDS
    const oobRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}/cells`,
      headers: lab1User.headers,
      payload: {
        cells: [{ rowIndex: 4, colIndex: 1, status: 'planted' }],
      },
    });
    expect(oobRes.statusCode).toBe(400);

    // Collision guard at DB level: inserting duplicate (layout_id, 1, 1) must fail with unique constraint 23505
    await expect(
      env.ownerPool.query(
        `INSERT INTO public.experiment_spatial_cells (lab_id, layout_id, row_index, col_index, cell_label, status)
         VALUES ($1, $2, 1, 1, 'A1-DUP', 'empty')`,
        [seeded.labs.genomicsLabId, layout.id]
      )
    ).rejects.toThrow(/duplicate key|uq_experiment_spatial_cells_position/i);

    // 3. Deterministic RCBD randomization
    const rand1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}/randomize`,
      headers: lab1User.headers,
      payload: {
        designType: 'rcbd',
        seed: 'RCBD-SEED-42',
      },
    });
    expect(rand1Res.statusCode).toBe(200);
    const rand1Cells = (
      rand1Res.json() as {
        layout: {
          randomizationSeed: string;
          cells: Array<{ id: string; cellLabel: string; blockNumber: number; experimentGroupId: string | null }>;
        };
      }
    ).layout.cells;

    // Verify each of the 3 blocks has exactly 2 cells per group (3 groups * 2 = 6 cols)
    for (const blockNo of [1, 2, 3]) {
      const inBlock = rand1Cells.filter((c) => c.blockNumber === blockNo);
      expect(inBlock).toHaveLength(6);
      for (const gid of groupIds) {
        expect(inBlock.filter((c) => c.experimentGroupId === gid)).toHaveLength(2);
      }
    }

    // Re-running with the same seed produces the exact same placement
    const rand2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}/randomize`,
      headers: lab1User.headers,
      payload: {
        designType: 'rcbd',
        seed: 'RCBD-SEED-42',
      },
    });
    expect(rand2Res.statusCode).toBe(200);
    const rand2Cells = (
      rand2Res.json() as {
        layout: { cells: Array<{ cellLabel: string; experimentGroupId: string | null }> };
      }
    ).layout.cells;
    expect(rand2Cells.map((c) => `${c.cellLabel}:${c.experimentGroupId}`)).toEqual(
      rand1Cells.map((c) => `${c.cellLabel}:${c.experimentGroupId}`)
    );

    // CRD randomization
    const crdRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}/randomize`,
      headers: lab1User.headers,
      payload: {
        designType: 'crd',
        seed: 'CRD-SEED-99',
      },
    });
    expect(crdRes.statusCode).toBe(200);
    const crdCells = (
      crdRes.json() as {
        layout: { designType: string; cells: Array<{ id: string; cellLabel: string; experimentGroupId: string | null }> };
      }
    ).layout.cells;
    for (const gid of groupIds) {
      expect(crdCells.filter((c) => c.experimentGroupId === gid)).toHaveLength(6);
    }

    // 4. Assign sample & plant material to A1, then record phenotypic observation directly from A1
    const assignRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}/cells`,
      headers: lab1User.headers,
      payload: {
        cells: [
          {
            rowIndex: 1,
            colIndex: 1,
            sampleId,
            plantMaterialId,
            status: 'active',
            notes: 'İlk ölçüm bitkisi',
          },
        ],
      },
    });
    expect(assignRes.statusCode).toBe(200);
    const cellA1 = (
      assignRes.json() as {
        layout: { cells: Array<{ id: string; cellLabel: string; sampleId: string | null; plantMaterialId: string | null; experimentGroupId: string | null }> };
      }
    ).layout.cells.find((c) => c.cellLabel === 'A1')!;
    expect(cellA1.sampleId).toBe(sampleId);
    expect(cellA1.plantMaterialId).toBe(plantMaterialId);

    const obsRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}/cells/${cellA1.id}/observations`,
      headers: lab1User.headers,
      payload: {
        variableKey: 'plant_height_cm',
        variableName: 'Bitki Boyu',
        unit: 'cm',
        dataType: 'numeric',
        valueNumeric: 42.5,
        notes: '14. gün ölçümü',
      },
    });
    expect(obsRes.statusCode).toBe(201);
    const obsBody = obsRes.json() as {
      observation: {
        id: string;
        experimentId: string;
        sampleId: string | null;
        plantMaterialId: string | null;
        experimentGroupId: string | null;
        valueNumeric: number;
      };
      cellLabel: string;
    };
    expect(obsBody.cellLabel).toBe('A1');
    expect(obsBody.observation.valueNumeric).toBe(42.5);
    expect(obsBody.observation.sampleId).toBe(sampleId);
    expect(obsBody.observation.plantMaterialId).toBe(plantMaterialId);
    expect(obsBody.observation.experimentGroupId).toBe(cellA1.experimentGroupId);

    // Verify observation surfaces on GET spatial layout detail
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}`,
      headers: lab1User.readHeaders,
    });
    expect(detailRes.statusCode).toBe(200);
    const fetchedA1 = (
      detailRes.json() as {
        layout: { cells: Array<{ cellLabel: string; observationCount: number; latestObservation: { valueNumeric: number } | null }> };
      }
    ).layout.cells.find((c) => c.cellLabel === 'A1')!;
    expect(fetchedA1.observationCount).toBe(1);
    expect(fetchedA1.latestObservation?.valueNumeric).toBe(42.5);

    // 5. Cross-lab RLS isolation
    const lab2LayoutListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts`,
      headers: lab2User.readHeaders,
    });
    expect(lab2LayoutListRes.statusCode).toBe(404);

    const lab2LayoutGetRes = await app.inject({
      method: 'GET',
      url: `/api/v1/experiments/${experimentId}/spatial-layouts/${layout.id}`,
      headers: lab2User.readHeaders,
    });
    expect(lab2LayoutGetRes.statusCode).toBe(404);
  });
});
