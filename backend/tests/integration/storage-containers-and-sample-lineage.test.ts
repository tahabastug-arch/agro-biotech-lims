import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { hashPassword } from '../../src/security/password.js';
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

describe('Phase 1 — Visual Storage Containers / 96-Well Plate Maps & Sample Lineage / Aliquots', () => {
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
      activeLab?: { id: string };
    };
    const csrfToken = body.csrfToken ?? body.session?.csrfToken ?? '';
    expect(csrfToken).toBeTruthy();
    return {
      cookies,
      csrfToken,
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

  it('enforces container CRUD, active slot collision lock, atomic move/remove, occupancy summary, and audit logging', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);

    // 1. Create a storage location
    const locRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/locations',
      headers: admin.headers,
      payload: {
        locationCode: 'FRZ-80-A',
        name: '-80°C Ultra Dondurucu A',
        locationType: 'freezer',
        temperatureCondition: '-80°C',
      },
    });
    expect(locRes.statusCode).toBe(201);
    const locationId = locRes.json().location.id as string;

    // 2. Create a 96-well plate (defaults 8x12) and a cryo box 81 (defaults 9x9)
    const plateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: admin.headers,
      payload: {
        locationId,
        code: 'PLT-96-DNA-01',
        name: 'Buğday DNA Ekstrakt Plakası 1',
        containerType: 'plate_96',
        labelScheme: 'alpha_numeric',
      },
    });
    expect(plateRes.statusCode).toBe(201);
    const plate = plateRes.json().container;
    expect(plate.rows).toBe(8);
    expect(plate.cols).toBe(12);
    expect(plate.totalSlots).toBe(96);
    expect(plate.occupiedSlots).toBe(0);

    const cryoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: admin.headers,
      payload: {
        locationId,
        code: 'CRYO-81-01',
        name: 'Kriyo Kutu 1',
        containerType: 'cryo_box_81',
        labelScheme: 'numeric',
      },
    });
    expect(cryoRes.statusCode).toBe(201);
    const cryo = cryoRes.json().container;
    expect(cryo.rows).toBe(9);
    expect(cryo.cols).toBe(9);
    expect(cryo.totalSlots).toBe(81);

    // 3. Create two samples to place
    const s1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        sampleCode: 'SMP-PLT-001',
        name: 'Plaka Numunesi 1',
        sampleType: 'dna_extract',
      },
    });
    expect(s1Res.statusCode).toBe(201);
    const sample1Id = s1Res.json().sample.id as string;

    const s2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        sampleCode: 'SMP-PLT-002',
        name: 'Plaka Numunesi 2',
        sampleType: 'dna_extract',
      },
    });
    expect(s2Res.statusCode).toBe(201);
    const sample2Id = s2Res.json().sample.id as string;

    // 4. Assign sample1 to A1 (row 1, col 1)
    const assign1 = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${plate.id}/slots`,
      headers: admin.headers,
      payload: {
        rowIndex: 1,
        colIndex: 1,
        targetType: 'sample',
        targetId: sample1Id,
        label: 'S1',
      },
    });
    expect(assign1.statusCode).toBe(201);
    const slotA1 = assign1.json().slot;
    expect(slotA1.slotLabel).toBe('A1');
    expect(slotA1.targetCode).toBe('SMP-PLT-001');

    // 5. DB-level partial unique index blocks colliding assignment at A1
    const collideRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${plate.id}/slots`,
      headers: admin.headers,
      payload: {
        rowIndex: 1,
        colIndex: 1,
        targetType: 'sample',
        targetId: sample2Id,
      },
    });
    expect(collideRes.statusCode).toBe(409);
    expect(collideRes.json().error.code).toBe('SLOT_OCCUPIED');

    // Also place sample2 at A2 so we can test move collision rollback
    const assign2 = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${plate.id}/slots`,
      headers: admin.headers,
      payload: {
        rowIndex: 1,
        colIndex: 2,
        targetType: 'sample',
        targetId: sample2Id,
      },
    });
    expect(assign2.statusCode).toBe(201);

    // Attempt to move A1 onto occupied A2 -> must return 409 AND keep A1 intact
    const moveCollide = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${plate.id}/slots/${slotA1.id}/move`,
      headers: admin.headers,
      payload: { toRowIndex: 1, toColIndex: 2 },
    });
    expect(moveCollide.statusCode).toBe(409);
    expect(moveCollide.json().error.code).toBe('SLOT_OCCUPIED');

    // 6. Move A1 -> B3 (row 2, col 3) succeeds atomically
    const moveOk = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${plate.id}/slots/${slotA1.id}/move`,
      headers: admin.headers,
      payload: { toRowIndex: 2, toColIndex: 3, notes: 'Plate reorder' },
    });
    expect(moveOk.statusCode).toBe(200);
    expect(moveOk.json().previousAssignment.removedAt).toBeTruthy();
    expect(moveOk.json().newAssignment.slotLabel).toBe('B3');
    const slotB3Id = moveOk.json().newAssignment.id as string;

    // 7. Now A1 is free again! Verify occupancy summary
    const occRes = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/containers/occupancy',
      headers: admin.readHeaders,
    });
    expect(occRes.statusCode).toBe(200);
    expect(occRes.json().summary.totalContainers).toBe(2);
    expect(occRes.json().summary.totalSlots).toBe(177);
    expect(occRes.json().summary.occupiedSlots).toBe(2);

    // 8. Empty B3 and verify detail history + sample placements
    const removeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${plate.id}/slots/${slotB3Id}/remove`,
      headers: admin.headers,
      payload: { notes: 'PCR için alındı' },
    });
    expect(removeRes.statusCode).toBe(200);
    expect(removeRes.json().slot.removedAt).toBeTruthy();

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/containers/${plate.id}?includeHistory=true`,
      headers: admin.readHeaders,
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().container.occupiedSlots).toBe(1);
    expect(detailRes.json().container.history.length).toBeGreaterThanOrEqual(2);

    // 9. Verify audit_logs recorded all container & slot events
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type
       FROM public.audit_logs
       WHERE event_type IN (
         'storage_container.created',
         'storage_slot.assigned',
         'storage_slot.moved',
         'storage_slot.removed'
       )`
    );
    const events = new Set(auditRes.rows.map((r) => r.event_type));
    expect(events.has('storage_container.created')).toBe(true);
    expect(events.has('storage_slot.assigned')).toBe(true);
    expect(events.has('storage_slot.moved')).toBe(true);
    expect(events.has('storage_slot.removed')).toBe(true);
  });

  it('supports batch aliquoting with auto-placement, parent quantity deduction, pooling, lineage DAG, and recursive CTE cycle protection', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);

    // Find global uL unit_id from unit_definitions
    const unitRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.unit_definitions WHERE lab_id IS NULL AND unit_key = 'uL' LIMIT 1`
    );
    const uLUnitId = unitRes.rows[0]?.id ?? null;

    // 1. Create a 96-well plate for auto-placement
    const plateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: admin.headers,
      payload: {
        code: 'PLT-ALQ-96',
        name: 'Alikot Plakası',
        containerType: 'plate_96',
      },
    });
    expect(plateRes.statusCode).toBe(201);
    const plateId = plateRes.json().container.id as string;

    // 2. Create parent stock sample with quantity = 500 uL
    const parentRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        sampleCode: 'DNA-STOCK-01',
        name: 'Ana Genomik DNA Stoğu',
        sampleType: 'dna_extract',
        quantity: 500,
        unitId: uLUnitId,
      },
    });
    expect(parentRes.statusCode).toBe(201);
    const parent = parentRes.json().sample;
    expect(parent.quantity).toBe(500);

    // 3. Batch aliquot into 4 children (50 uL each), deducting from parent and auto-placing on plate
    const aliquotRes = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${parent.id}/aliquot`,
      headers: admin.headers,
      payload: {
        count: 4,
        relationshipType: 'aliquot',
        quantityPerAliquot: 50,
        deductFromParent: true,
        ratioOrVolume: '50 µL',
        autoPlaceContainerId: plateId,
        fillOrder: 'row_major',
      },
    });
    expect(aliquotRes.statusCode).toBe(201);
    const aliquotBody = aliquotRes.json();
    expect(aliquotBody.parentSample.quantity).toBe(300);
    expect(aliquotBody.aliquots).toHaveLength(4);
    expect(aliquotBody.relationships).toHaveLength(4);
    expect(aliquotBody.placements).toHaveLength(4);
    expect(aliquotBody.placements.map((p: { slotLabel: string }) => p.slotLabel)).toEqual([
      'A1',
      'A2',
      'A3',
      'A4',
    ]);
    expect(aliquotBody.aliquots[0].parentSampleId).toBe(parent.id);
    expect(aliquotBody.aliquots[0].storageLocation).toBe('PLT-ALQ-96 · A1');
    expect(aliquotBody.aliquots[0].storagePlacements).toHaveLength(1);

    const alq1Id = aliquotBody.aliquots[0].id as string;
    const alq2Id = aliquotBody.aliquots[1].id as string;
    const alq3Id = aliquotBody.aliquots[2].id as string;

    // 4. Pool 3 aliquots into a new pooled sample and place it in the next free slot (A5)
    const poolRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples/pool',
      headers: admin.headers,
      payload: {
        sourceSampleIds: [alq1Id, alq2Id, alq3Id],
        sampleCode: 'DNA-POOL-01',
        name: 'Havuzlanmış Sekans Kütüphanesi',
        quantity: 75,
        unitId: uLUnitId,
        ratioOrVolume: '25 µL x 3',
        autoPlaceContainerId: plateId,
      },
    });
    expect(poolRes.statusCode).toBe(201);
    const poolBody = poolRes.json();
    expect(poolBody.sample.sampleCode).toBe('DNA-POOL-01');
    expect(poolBody.relationships).toHaveLength(3);
    expect(poolBody.placement.slotLabel).toBe('A5');
    const poolId = poolBody.sample.id as string;

    // 5. Query lineage from root -> sees parent (depth 0), 4 aliquots (depth 1), and pool (depth 2)
    const rootLineageRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${parent.id}/lineage`,
      headers: admin.readHeaders,
    });
    expect(rootLineageRes.statusCode).toBe(200);
    const rootLineage = rootLineageRes.json();
    expect(rootLineage.nodes).toHaveLength(6);
    expect(rootLineage.edges).toHaveLength(7);

    // Query lineage from pool -> sees ancestors (aliquots at -1, stock at -2) and root pool at 0
    const poolLineageRes = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${poolId}/lineage`,
      headers: admin.readHeaders,
    });
    expect(poolLineageRes.statusCode).toBe(200);
    const poolLineage = poolLineageRes.json();
    const depthById = new Map<string, number>(
      poolLineage.nodes.map((n: { id: string; depth: number }) => [n.id, n.depth])
    );
    expect(depthById.get(poolId)).toBe(0);
    expect(depthById.get(alq1Id)).toBe(-1);
    expect(depthById.get(parent.id)).toBe(-2);

    // 6. Recursive CTE cycle protection:
    // Direct 2-node cycle: alq1 -> parent must fail with 409 SAMPLE_LINEAGE_CYCLE
    const directCycleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${alq1Id}/relationships`,
      headers: admin.headers,
      payload: {
        childSampleId: parent.id,
        relationshipType: 'dilution',
      },
    });
    expect(directCycleRes.statusCode).toBe(409);
    expect(directCycleRes.json().error.code).toBe('SAMPLE_LINEAGE_CYCLE');

    // 3-hop transitive cycle: pool -> parent (parent -> alq1 -> pool -> parent) must fail with 409
    const transitiveCycleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${poolId}/relationships`,
      headers: admin.headers,
      payload: {
        childSampleId: parent.id,
        relationshipType: 'extract',
      },
    });
    expect(transitiveCycleRes.statusCode).toBe(409);
    expect(transitiveCycleRes.json().error.code).toBe('SAMPLE_LINEAGE_CYCLE');

    // Verify immutability trigger on sample_relationships prevents UPDATE/DELETE even for owner
    await expect(
      env.ownerPool.query(
        `DELETE FROM public.sample_relationships WHERE child_sample_id = $1`,
        [poolId]
      )
    ).rejects.toThrow(/IMMUTABLE_SAMPLE_RELATIONSHIP/);

    // Verify audit_logs recorded sample.aliquoted and sample.pooled
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type
       FROM public.audit_logs
       WHERE event_type IN ('sample.aliquoted', 'sample.pooled')`
    );
    const eventTypes = new Set(auditRes.rows.map((r) => r.event_type));
    expect(eventTypes.has('sample.aliquoted')).toBe(true);
    expect(eventTypes.has('sample.pooled')).toBe(true);
  });

  it('enforces multi-tenant FORCE RLS isolation across labs and blocks viewer writes', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);

    // Create a viewer user in Lab A to verify viewer read-only enforcement
    const viewerHash = await hashPassword(seeded.users.demoPassword);
    const viewerUserRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ('viewer.phase1@agrobiotech.local', 'Gözlemci Kullanıcı', 'Stajyer', $1, true)
       RETURNING id`,
      [viewerHash]
    );
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (user_id, lab_id, role, is_active)
       VALUES ($1, $2, 'viewer', true)`,
      [viewerUserRes.rows[0]!.id, seeded.labs.genomicsLabId]
    );

    // Lab A admin vs Lab B user vs Lab A viewer
    const labAAdmin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const labBUser = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);
    const labAViewer = await loginAs('viewer.phase1@agrobiotech.local', seeded.users.demoPassword);

    // Create container + sample + aliquot in Lab A
    const containerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: labAAdmin.headers,
      payload: {
        code: 'LABA-BOX-01',
        name: 'Lab A Kriyo Kutu',
        containerType: 'cryo_box_81',
      },
    });
    expect(containerRes.statusCode).toBe(201);
    const labAContainerId = containerRes.json().container.id as string;

    const sampleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: labAAdmin.headers,
      payload: {
        sampleCode: 'LABA-SMP-01',
        name: 'Lab A Gizli Numune',
        sampleType: 'plant_tissue',
      },
    });
    expect(sampleRes.statusCode).toBe(201);
    const labASampleId = sampleRes.json().sample.id as string;

    const alqRes = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${labASampleId}/aliquot`,
      headers: labAAdmin.headers,
      payload: {
        count: 2,
        autoPlaceContainerId: labAContainerId,
      },
    });
    expect(alqRes.statusCode).toBe(201);

    // Lab B cannot list Lab A containers or access Lab A container detail or Lab A sample lineage
    const labBContainers = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/containers',
      headers: labBUser.readHeaders,
    });
    expect(labBContainers.statusCode).toBe(200);
    expect(labBContainers.json().items).toHaveLength(0);

    const labBDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/containers/${labAContainerId}`,
      headers: labBUser.readHeaders,
    });
    expect(labBDetail.statusCode).toBe(404);

    const labBLineage = await app.inject({
      method: 'GET',
      url: `/api/v1/samples/${labASampleId}/lineage`,
      headers: labBUser.readHeaders,
    });
    expect(labBLineage.statusCode).toBe(404);

    // Lab B creates its own container and attempts to assign Lab A's sample into it -> blocked!
    const labBBoxRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: labBUser.headers,
      payload: {
        code: 'LABB-BOX-01',
        name: 'Lab B Kutu',
        containerType: 'cryo_box_81',
      },
    });
    expect(labBBoxRes.statusCode).toBe(201);
    const labBContainerId = labBBoxRes.json().container.id as string;

    const crossTenantAssign = await app.inject({
      method: 'POST',
      url: `/api/v1/inventory/containers/${labBContainerId}/slots`,
      headers: labBUser.headers,
      payload: {
        rowIndex: 1,
        colIndex: 1,
        targetType: 'sample',
        targetId: labASampleId,
      },
    });
    expect(crossTenantAssign.statusCode).toBe(404);
    expect(crossTenantAssign.json().error.code).toBe('STORAGE_SLOT_TARGET_NOT_FOUND');

    // Viewer in Lab A can read containers & lineage, but is blocked (403) from writes
    const viewerRead = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/containers',
      headers: labAViewer.readHeaders,
    });
    expect(viewerRead.statusCode).toBe(200);
    expect(viewerRead.json().items).toHaveLength(1);

    const viewerCreateContainer = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: labAViewer.headers,
      payload: {
        code: 'VIEWER-BOX',
        name: 'Yetkisiz Kutu',
        containerType: 'plate_96',
      },
    });
    expect(viewerCreateContainer.statusCode).toBe(403);

    const viewerAliquot = await app.inject({
      method: 'POST',
      url: `/api/v1/samples/${labASampleId}/aliquot`,
      headers: labAViewer.headers,
      payload: { count: 2 },
    });
    expect(viewerAliquot.statusCode).toBe(403);
  });
});
