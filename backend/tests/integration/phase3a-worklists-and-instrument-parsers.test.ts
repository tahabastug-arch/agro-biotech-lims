import { createHash } from 'node:crypto';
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

describe('Phase 3A — Worklists (96-Well Batch Results) & Templated Instrument File Parser', () => {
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

  it('1. supports worklist CRUD, 96-well auto-assign, 409 well collision lock, bulk results, commit-to-dataset/run, and ISO 17025 e-signature enforcement', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    // Grant lab_admin role so compliance settings can be toggled via API
    await env.ownerPool.query(
      `UPDATE public.lab_memberships lm
       SET role = 'lab_admin'
       FROM public.users u
       WHERE lm.user_id = u.id
         AND u.email = $1
         AND lm.lab_id = $2`,
      [seeded.users.piEmail, seeded.labs.genomicsLabId]
    );
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);

    // Enable analytical_chemistry module for commit-to-run verification
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
       VALUES ($1, 'analytical_chemistry', 'enabled', '1.0.0')
       ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
      [seeded.labs.genomicsLabId]
    );

    // Create two samples
    const s1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        sampleCode: 'SMP-WL-001',
        name: 'Mısır Yaprak Ekstraktı 1',
        sampleType: 'plant_tissue',
      },
    });
    expect(s1Res.statusCode).toBe(201);
    const sample1Id = (s1Res.json() as { sample: { id: string } }).sample.id;

    const s2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        sampleCode: 'SMP-WL-002',
        name: 'Mısır Yaprak Ekstraktı 2',
        sampleType: 'plant_tissue',
      },
    });
    expect(s2Res.statusCode).toBe(201);
    const sample2Id = (s2Res.json() as { sample: { id: string } }).sample.id;

    // Create 96-well plate worklist
    const createWlRes = await app.inject({
      method: 'POST',
      url: '/api/v1/worklists',
      headers: admin.headers,
      payload: {
        code: 'WL-PLATE-001',
        title: 'qPCR 96-Kuyu Çalışma Listesi',
        worklistType: 'plate_96',
        notes: 'İlk seri plaka',
      },
    });
    expect(createWlRes.statusCode).toBe(201);
    const wlBody = createWlRes.json() as { worklist: { id: string; plateRows: number; plateCols: number; status: string } };
    expect(wlBody.worklist.plateRows).toBe(8);
    expect(wlBody.worklist.plateCols).toBe(12);
    expect(wlBody.worklist.status).toBe('draft');
    const worklistId = wlBody.worklist.id;

    // Bulk add blank + standard + 2 samples with autoAssignPlate: true
    const bulkAddRes = await app.inject({
      method: 'POST',
      url: `/api/v1/worklists/${worklistId}/items/bulk`,
      headers: admin.headers,
      payload: {
        autoAssignPlate: true,
        items: [
          { wellRole: 'blank', analyteName: 'ACT1', unitText: 'Ct' },
          { wellRole: 'standard', analyteName: 'ACT1', expectedValue: 20.0, unitText: 'Ct' },
          { wellRole: 'sample', sampleId: sample1Id, analyteName: 'ACT1', unitText: 'Ct' },
          { wellRole: 'sample', sampleId: sample2Id, analyteName: 'ACT1', unitText: 'Ct' },
        ],
      },
    });
    expect(bulkAddRes.statusCode).toBe(201);
    const addedBody = bulkAddRes.json() as {
      addedItems: Array<{ id: string; plateLabel: string; wellRole: string }>;
    };
    expect(addedBody.addedItems.map((i) => i.plateLabel)).toEqual(['A1', 'A2', 'A3', 'A4']);

    // Collision lock: attempting to assign another item to A1 must return 409
    const collisionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/worklists/${worklistId}/items/bulk`,
      headers: admin.headers,
      payload: {
        items: [{ wellRole: 'control', plateRow: 1, plateCol: 1, analyteName: 'ACT1' }],
      },
    });
    expect(collisionRes.statusCode).toBe(409);
    expect((collisionRes.json() as { error: { code: string } }).error.code).toBe(
      'WORKLIST_WELL_COLLISION'
    );

    // Bulk results update (atomic)
    const bulkUpdRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/worklists/${worklistId}/items/bulk-results`,
      headers: admin.headers,
      payload: {
        items: [
          { itemId: addedBody.addedItems[0]!.id, measuredValue: 0.02, qcFlag: 'pass', status: 'verified' },
          { itemId: addedBody.addedItems[1]!.id, measuredValue: 20.1, qcFlag: 'pass', status: 'verified' },
          { plateLabel: 'A3', measuredValue: 21.45, qcFlag: 'pass', status: 'verified' },
          { plateLabel: 'A4', measuredValue: 22.8, qcFlag: 'warn', status: 'measured' },
        ],
      },
    });
    expect(bulkUpdRes.statusCode).toBe(200);
    const updBody = bulkUpdRes.json() as {
      updatedCount: number;
      worklist: { status: string; measuredCount: number; verifiedCount: number };
    };
    expect(updBody.updatedCount).toBe(4);
    expect(updBody.worklist.status).toBe('in_progress');
    expect(updBody.worklist.measuredCount).toBe(4);
    expect(updBody.worklist.verifiedCount).toBe(3);

    // Create a dataset & commit worklist results to it
    const dsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/datasets',
      headers: admin.headers,
      payload: {
        datasetCode: 'DS-WL-001',
        title: 'Worklist Aktarım Veri Seti',
        datasetType: 'qpcr',
      },
    });
    expect(dsRes.statusCode).toBe(201);
    const datasetId = (dsRes.json() as { dataset: { id: string } }).dataset.id;

    const commitDsRes = await app.inject({
      method: 'POST',
      url: `/api/v1/worklists/${worklistId}/commit-to-dataset`,
      headers: admin.headers,
      payload: { datasetId, autoCreateVariable: true },
    });
    expect(commitDsRes.statusCode).toBe(200);
    const commitDsBody = commitDsRes.json() as {
      committedCount: number;
      createdObservationIds: string[];
      createdMeasurementIds: string[];
    };
    expect(commitDsBody.committedCount).toBe(4);
    expect(commitDsBody.createdObservationIds).toHaveLength(4);
    expect(commitDsBody.createdMeasurementIds).toHaveLength(4);

    // Enable ISO/IEC 17025 strict mode and verify commit-to-run requires e-signature (428)
    const strictRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/compliance/settings',
      headers: admin.headers,
      payload: { iso17025StrictMode: true, requireSignatureReason: true },
    });
    expect(strictRes.statusCode).toBe(200);

    // Create an analytical method so commit-to-run can create runs+results for samples
    const methRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/methods',
      headers: admin.headers,
      payload: {
        methodCode: 'MTH-WL-01',
        name: 'qPCR Kantifikasyon Metodu',
        technique: 'other',
        analyteName: 'ACT1',
      },
    });
    expect(methRes.statusCode).toBe(201);
    const methodId = (methRes.json() as { method: { id: string } }).method.id;

    // Without inline signature -> 428 ELECTRONIC_SIGNATURE_REQUIRED
    const noSigRunRes = await app.inject({
      method: 'POST',
      url: `/api/v1/worklists/${worklistId}/commit-to-run`,
      headers: admin.headers,
      payload: { analyticalMethodId: methodId, approveResults: true },
    });
    expect(noSigRunRes.statusCode).toBe(428);
    expect((noSigRunRes.json() as { error: { code: string } }).error.code).toBe(
      'ELECTRONIC_SIGNATURE_REQUIRED'
    );

    // With valid password re-auth signature -> 200 OK & worklist approved
    const signedRunRes = await app.inject({
      method: 'POST',
      url: `/api/v1/worklists/${worklistId}/commit-to-run`,
      headers: admin.headers,
      payload: {
        analyticalMethodId: methodId,
        approveResults: true,
        signature: {
          password: seeded.users.demoPassword,
          reason: 'ISO 17025 toplu çalışma listesi onayı',
          meaning: 'approved',
        },
      },
    });
    expect(signedRunRes.statusCode).toBe(200);
    const signedRunBody = signedRunRes.json() as {
      committedCount: number;
      createdRunIds: string[];
      createdResultIds: string[];
      signatureId: string | null;
      worklist: { status: string };
    };
    expect(signedRunBody.committedCount).toBe(2); // 2 sample items have sample_id
    expect(signedRunBody.createdRunIds).toHaveLength(2);
    expect(signedRunBody.createdResultIds).toHaveLength(2);
    expect(signedRunBody.signatureId).toBeTruthy();
    expect(signedRunBody.worklist.status).toBe('approved');

    // Audit log check
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type FROM public.audit_logs WHERE entity_id = $1 ORDER BY created_at ASC`,
      [worklistId]
    );
    const events = auditRes.rows.map((r) => r.event_type);
    expect(events).toContain('worklist.created');
    expect(events).toContain('worklist.items.bulk_added');
    expect(events).toContain('worklist.items.bulk_results_updated');
    expect(events).toContain('worklist.committed_to_dataset');
    expect(events).toContain('worklist.committed_to_run');
  });

  it('2. parses all 4 formats (delimited_table, matrix_96, key_value_txt, json_path), stores SHA-256 evidence, enforces import log immutability, and isolates across labs via RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const labA = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const labB = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Verify 4 built-in presets
    const presetsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/instrument-parsers/presets',
      headers: labA.readHeaders,
    });
    expect(presetsRes.statusCode).toBe(200);
    const presetsBody = presetsRes.json() as { presets: Array<{ presetCode: string }> };
    expect(presetsBody.presets.map((p) => p.presetCode)).toEqual([
      'NANODROP_UVVIS_TSV',
      'QPCR_CT_CSV',
      'PLATE_READER_96_MATRIX',
      'HPLC_PEAK_AREA_CSV',
    ]);

    // Seed samples in Lab A
    const smp1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: labA.headers,
      payload: { sampleCode: 'ND-001', name: 'DNA İzolatı 1', sampleType: 'dna_rna' },
    });
    expect(smp1Res.statusCode).toBe(201);
    const smp2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: labA.headers,
      payload: { sampleCode: 'ND-002', name: 'DNA İzolatı 2', sampleType: 'dna_rna' },
    });
    expect(smp2Res.statusCode).toBe(201);

    // Create worklist & dataset in Lab A
    const wlRes = await app.inject({
      method: 'POST',
      url: '/api/v1/worklists',
      headers: labA.headers,
      payload: { code: 'WL-INST-01', title: 'Cihaz Aktarım Plakası', worklistType: 'plate_96' },
    });
    const worklistId = (wlRes.json() as { worklist: { id: string } }).worklist.id;

    const dsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/datasets',
      headers: labA.headers,
      payload: { datasetCode: 'DS-INST-01', title: 'Cihaz Veri Seti', datasetType: 'spectrophotometry' },
    });
    const datasetId = (dsRes.json() as { dataset: { id: string } }).dataset.id;

    // 2A. delimited_table (NanoDrop TSV with Turkish decimal commas)
    const tsvContent = 'Sample ID\tNucleic Acid(ng/uL)\tUnit\nND-001\t145,75\tng/uL\nND-002\t92,30\tng/uL\nUNKNOWN-9\t10,5\tng/uL';
    const previewTsvRes = await app.inject({
      method: 'POST',
      url: '/api/v1/instrument-parsers/preview',
      headers: labA.headers,
      payload: {
        presetCode: 'NANODROP_UVVIS_TSV',
        fileName: 'nanodrop.tsv',
        rawContent: tsvContent,
        targetType: 'worklist',
        targetId: worklistId,
      },
    });
    expect(previewTsvRes.statusCode).toBe(200);
    const previewTsv = previewTsvRes.json() as {
      parsedRowCount: number;
      matchedSampleCount: number;
      unmatchedSampleCount: number;
      rows: Array<{ sampleCode: string; numericValue: number; matchStatus: string }>;
    };
    expect(previewTsv.parsedRowCount).toBe(3);
    expect(previewTsv.matchedSampleCount).toBe(2);
    expect(previewTsv.unmatchedSampleCount).toBe(1);
    expect(previewTsv.rows[0]!.numericValue).toBeCloseTo(145.75, 4);
    expect(previewTsv.rows[1]!.numericValue).toBeCloseTo(92.3, 4);

    // 2B. matrix_96 (8x12 plate reader grid with Turkish decimal commas) -> import to worklist
    const matrixCsv = ',1,2,3\nA,"0,115","0,452","0,891"\nB,"0,108","0,467","0,905"';
    const expectedSha = createHash('sha256').update(Buffer.from(matrixCsv, 'utf8')).digest('hex');

    const importMatrixRes = await app.inject({
      method: 'POST',
      url: '/api/v1/instrument-parsers/import',
      headers: labA.headers,
      payload: {
        presetCode: 'PLATE_READER_96_MATRIX',
        targetType: 'worklist',
        targetId: worklistId,
        fileName: 'plate_od450.csv',
        rawContent: matrixCsv,
      },
    });
    expect(importMatrixRes.statusCode).toBe(201);
    const importMatrix = importMatrixRes.json() as {
      rawFileId: string;
      fileSha256: string;
      importedRowCount: number;
      importLog: { id: string; rawFileId: string };
    };
    expect(importMatrix.importedRowCount).toBe(6);
    expect(importMatrix.fileSha256).toBe(expectedSha);
    expect(importMatrix.rawFileId).toBeTruthy();

    // Verify stored_files evidence record exists with matching SHA-256
    const sfCheck = await env.ownerPool.query<{ sha256_checksum: string; entity_type: string }>(
      `SELECT sha256_checksum, entity_type FROM public.stored_files WHERE id = $1`,
      [importMatrix.rawFileId]
    );
    expect(sfCheck.rows[0]).toEqual({
      sha256_checksum: expectedSha,
      entity_type: 'instrument_import',
    });

    // Verify instrument_import_logs immutability trigger rejects UPDATE and DELETE even as lims_owner
    await expect(
      env.ownerPool.query(
        `UPDATE public.instrument_import_logs SET file_name = 'tampered.csv' WHERE id = $1`,
        [importMatrix.importLog.id]
      )
    ).rejects.toThrow(/IMMUTABLE_INSTRUMENT_IMPORT_LOG/);

    await expect(
      env.ownerPool.query(`DELETE FROM public.instrument_import_logs WHERE id = $1`, [
        importMatrix.importLog.id,
      ])
    ).rejects.toThrow(/IMMUTABLE_INSTRUMENT_IMPORT_LOG/);

    // 2C. key_value_txt saved profile -> import into dataset
    const kvProfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/instrument-parsers/profiles',
      headers: labA.headers,
      payload: {
        code: 'BAL-KV-01',
        name: 'Analitik Terazi Key-Value Şablonu',
        instrumentType: 'balance',
        format: 'key_value_txt',
        sampleCodeColumn: 'Sample',
        valueColumn: 'Mass',
        unitColumn: 'Unit',
        valueTransform: { defaultAnalyte: 'Kuru Ağırlık', decimalSeparator: 'auto' },
      },
    });
    expect(kvProfRes.statusCode).toBe(201);
    const kvProfileId = (kvProfRes.json() as { profile: { id: string } }).profile.id;

    const kvTxt = 'Sample: ND-001\nMass: 12,485\nUnit: mg\n---\nSample: ND-002\nMass: 14,120\nUnit: mg';
    const importKvRes = await app.inject({
      method: 'POST',
      url: '/api/v1/instrument-parsers/import',
      headers: labA.headers,
      payload: {
        profileId: kvProfileId,
        targetType: 'dataset',
        targetId: datasetId,
        fileName: 'balance_log.txt',
        rawContent: kvTxt,
      },
    });
    expect(importKvRes.statusCode).toBe(201);
    expect((importKvRes.json() as { importedRowCount: number }).importedRowCount).toBe(2);

    // 2D. json_path saved profile -> preview & import into dataset
    const jsonProfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/instrument-parsers/profiles',
      headers: labA.headers,
      payload: {
        code: 'JSON-SPEC-01',
        name: 'Spektrometre JSON Şablonu',
        instrumentType: 'spectrophotometer',
        format: 'json_path',
        sampleCodeColumn: 'meta.sample',
        valueColumn: 'reading.abs',
        analyteColumn: 'reading.channel',
        unitColumn: 'reading.unit',
        columnMap: { recordsPath: 'payload.measurements' },
      },
    });
    expect(jsonProfRes.statusCode).toBe(201);
    const jsonProfileId = (jsonProfRes.json() as { profile: { id: string } }).profile.id;

    const jsonDoc = JSON.stringify({
      instrument: 'SpecX',
      payload: {
        measurements: [
          { meta: { sample: 'ND-001' }, reading: { abs: '1,842', channel: 'A260', unit: 'AU' } },
          { meta: { sample: 'ND-002' }, reading: { abs: 1.915, channel: 'A260', unit: 'AU' } },
        ],
      },
    });
    const importJsonRes = await app.inject({
      method: 'POST',
      url: '/api/v1/instrument-parsers/import',
      headers: labA.headers,
      payload: {
        profileId: jsonProfileId,
        targetType: 'dataset',
        targetId: datasetId,
        fileName: 'spec_output.json',
        rawContent: jsonDoc,
      },
    });
    expect(importJsonRes.statusCode).toBe(201);
    expect((importJsonRes.json() as { importedRowCount: number }).importedRowCount).toBe(2);

    // 2E. Cross-lab RLS isolation verification (Lab B cannot read Lab A's worklists, profiles, or import logs)
    const labBWlList = await app.inject({
      method: 'GET',
      url: '/api/v1/worklists',
      headers: labB.readHeaders,
    });
    expect(labBWlList.statusCode).toBe(200);
    expect((labBWlList.json() as { worklists: unknown[] }).worklists).toHaveLength(0);

    const labBWlGet = await app.inject({
      method: 'GET',
      url: `/api/v1/worklists/${worklistId}`,
      headers: labB.readHeaders,
    });
    expect(labBWlGet.statusCode).toBe(404);

    const labBProfList = await app.inject({
      method: 'GET',
      url: '/api/v1/instrument-parsers/profiles',
      headers: labB.readHeaders,
    });
    expect(labBProfList.statusCode).toBe(200);
    expect((labBProfList.json() as { profiles: unknown[] }).profiles).toHaveLength(0);

    const labBLogList = await app.inject({
      method: 'GET',
      url: '/api/v1/instrument-parsers/logs',
      headers: labB.readHeaders,
    });
    expect(labBLogList.statusCode).toBe(200);
    expect((labBLogList.json() as { logs: unknown[] }).logs).toHaveLength(0);
  });
});
