import zlib from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { buildPdfBuffer } from '../../src/modules/workflows/report-generator.js';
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

/**
 * Inflates all FlateDecode streams in a PDF buffer and concatenates UTF-8 text
 * from ToUnicode CMaps / content streams so tests can verify real Turkish Unicode mappings.
 */
function extractInflatedPdfStreams(pdfBuffer: Buffer): string {
  const parts: string[] = [];
  const streamMarker = Buffer.from('stream\n', 'ascii');
  const endMarker = Buffer.from('\nendstream', 'ascii');
  let pos = 0;
  while (pos < pdfBuffer.length) {
    const start = pdfBuffer.indexOf(streamMarker, pos);
    if (start === -1) break;
    const dataStart = start + streamMarker.length;
    const end = pdfBuffer.indexOf(endMarker, dataStart);
    if (end === -1) break;
    const raw = pdfBuffer.subarray(dataStart, end);
    try {
      const inflated = zlib.inflateSync(raw);
      parts.push(inflated.toString('utf8'));
    } catch {
      // Non-deflated or binary stream
    }
    pos = end + endMarker.length;
  }
  return parts.join('\n');
}

describe('Phase 2 — Barcode/QR/ZPL Labels, UTF-8 Turkish PDFs/CoA, Optional ISO/IEC 17025 E-Sign, Unified Notifications & Bulk CSV', () => {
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

  it('1. renders Code128+QR PDF & Zebra ZPL labels, persists templates, and resolves scan codes with RLS isolation', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const pathologist = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Create sample with Turkish characters
    const smpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        sampleCode: 'SMP-LBL-001',
        name: 'Şeker Pancarı Öğütülmüş Yaprak Çeşidi',
        sampleType: 'plant_tissue',
        storageLocation: '-80°C Dolap Ş1',
      },
    });
    expect(smpRes.statusCode).toBe(201);
    const sampleId = smpRes.json().sample.id as string;

    // Create equipment
    const eqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment',
      headers: admin.headers,
      payload: {
        equipmentCode: 'EQ-SCAN-01',
        name: 'Üçlü Kuadrupol LC-MS/MS',
        category: 'chromatography',
      },
    });
    expect(eqRes.statusCode).toBe(201);
    const equipmentId = eqRes.json().equipment.id as string;

    // Create storage container
    const boxRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/containers',
      headers: admin.headers,
      payload: {
        code: 'BOX-CRYO-99',
        name: 'Kriyo Kutusu Öğe 99',
        containerType: 'cryo_box_81',
      },
    });
    expect(boxRes.statusCode).toBe(201);
    const containerId = boxRes.json().container.id as string;

    // Create and update label template
    const tplCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/labels/templates',
      headers: admin.headers,
      payload: {
        code: 'TPL-CRYO-01',
        name: 'Kriyo Tüp Şablonu',
        targetType: 'sample',
        format: 'pdf_a4',
        barcodeType: 'code128',
        widthMm: 62,
        heightMm: 32,
        columnsPerRow: 3,
        isDefault: true,
      },
    });
    expect(tplCreate.statusCode).toBe(201);
    const templateId = tplCreate.json().template.id as string;

    const tplPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/labels/templates/${templateId}`,
      headers: admin.headers,
      payload: { name: 'Kriyo Tüp Şablonu (Güncel)' },
    });
    expect(tplPatch.statusCode).toBe(200);
    expect(tplPatch.json().template.name).toBe('Kriyo Tüp Şablonu (Güncel)');

    // Render A4 PDF label
    const pdfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/labels/render',
      headers: admin.headers,
      payload: {
        targetType: 'sample',
        entityIds: [sampleId],
        templateId,
        copies: 2,
      },
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.headers['x-label-count']).toBe('2');
    const pdfBuf = pdfRes.rawPayload;
    expect(pdfBuf.subarray(0, 8).toString('ascii')).toContain('%PDF-1.4');
    expect(pdfBuf.toString('latin1')).toContain('/CIDFontType2');
    expect(pdfBuf.toString('latin1')).toContain('/ToUnicode');

    // Render Zebra ZPL label
    const zplRes = await app.inject({
      method: 'POST',
      url: '/api/v1/labels/render',
      headers: admin.headers,
      payload: {
        targetType: 'sample',
        entityIds: [sampleId],
        format: 'zpl',
        barcodeType: 'code128',
        widthMm: 60,
        heightMm: 35,
      },
    });
    expect(zplRes.statusCode).toBe(200);
    expect(zplRes.body).toContain('^XA');
    expect(zplRes.body).toContain('^CI28');
    expect(zplRes.body).toContain('^BCN');
    expect(zplRes.body).toContain('SMP-LBL-001');
    expect(zplRes.body).toContain('^XZ');

    // Quick scan resolve across entities
    const scanSample = await app.inject({
      method: 'GET',
      url: '/api/v1/scan/resolve?code=LIMS:SAMPLE:SMP-LBL-001',
      headers: admin.readHeaders,
    });
    expect(scanSample.statusCode).toBe(200);
    expect(scanSample.json().found).toBe(true);
    expect(scanSample.json().match.entityType).toBe('sample');
    expect(scanSample.json().match.entityId).toBe(sampleId);

    const scanEq = await app.inject({
      method: 'GET',
      url: '/api/v1/scan/resolve?code=eq-scan-01',
      headers: admin.readHeaders,
    });
    expect(scanEq.statusCode).toBe(200);
    expect(scanEq.json().match.entityType).toBe('equipment');
    expect(scanEq.json().match.entityId).toBe(equipmentId);

    const scanBox = await app.inject({
      method: 'GET',
      url: '/api/v1/scan/resolve?code=BOX-CRYO-99',
      headers: admin.readHeaders,
    });
    expect(scanBox.statusCode).toBe(200);
    expect(scanBox.json().match.entityType).toBe('storage_container');
    expect(scanBox.json().match.entityId).toBe(containerId);

    // Cross-lab RLS isolation: Pathology lab cannot resolve Genomics lab's sample or template
    const crossLabScan = await app.inject({
      method: 'GET',
      url: '/api/v1/scan/resolve?code=SMP-LBL-001',
      headers: pathologist.readHeaders,
    });
    expect(crossLabScan.statusCode).toBe(200);
    expect(crossLabScan.json().found).toBe(false);

    const crossLabTpls = await app.inject({
      method: 'GET',
      url: '/api/v1/labels/templates',
      headers: pathologist.readHeaders,
    });
    expect(crossLabTpls.statusCode).toBe(200);
    expect(crossLabTpls.json().templates).toEqual([]);
  });

  it('2. generates UTF-8 Turkish CoA, ELN, Experiment, and Workflow PDFs preserving all Turkish characters (ğĞşŞıİöÖüÜçÇ)', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);

    // Enable analytical_chemistry module for Genomics Lab
    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
       VALUES ($1, 'analytical_chemistry', 'enabled', '1.0.0')
       ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
      [seeded.labs.genomicsLabId]
    );

    // Get a project and a unit
    const projRes = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: admin.readHeaders });
    const projectId = projRes.json().projects[0].id as string;
    const unitsRes = await app.inject({ method: 'GET', url: '/api/v1/platform/units', headers: admin.readHeaders });
    const unitId = unitsRes.json().units[0].id as string;

    // Create sample, experiment, and ELN entry with all 12 Turkish special characters
    const trText = 'Ğğ Şş İı Öö Üü Çç — Şeker Pancarı Yoğunluğu Ölçümü';
    const smpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        projectId,
        sampleCode: 'SMP-TR-COA-1',
        name: trText,
        sampleType: 'plant_tissue',
      },
    });
    expect(smpRes.statusCode).toBe(201);
    const sampleId = smpRes.json().sample.id as string;

    const expRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: admin.headers,
      payload: {
        projectId,
        experimentCode: 'EXP-TR-PDF-1',
        title: `Deney: ${trText}`,
        experimentType: 'field_trial',
        designType: 'crd',
        objective: 'Türkçe karakterli deney özeti testi',
      },
    });
    expect(expRes.statusCode).toBe(201);
    const experimentId = expRes.json().experiment.id as string;

    const elnRes = await app.inject({
      method: 'POST',
      url: '/api/v1/eln/entries',
      headers: admin.headers,
      payload: {
        experimentId,
        entryCode: 'ELN-TR-PDF-1',
        title: `Defter: ${trText}`,
        entryType: 'observation',
        content: `Detaylı gözlem: ${trText}`,
        sampleIds: [sampleId],
      },
    });
    expect(elnRes.statusCode).toBe(201);
    const elnId = elnRes.json().entry.id as string;

    // Create analytical method with CoA spec limits & measurement uncertainty, run, and result
    const methRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/methods',
      headers: admin.headers,
      payload: {
        methodCode: 'HPLC-TR-01',
        name: 'Çayda Kafein ve Polifenol Tayini (Özel)',
        technique: 'hplc',
        analyteName: 'Kafein Öğesi',
        defaultUnitId: unitId,
        lodValue: 0.05,
        loqValue: 0.15,
        specMin: 1.0,
        specMax: 10.0,
        specUnit: 'mg/L',
        measurementUncertainty: 0.12,
      },
    });
    expect(methRes.statusCode).toBe(201);
    const methodId = methRes.json().method.id as string;

    const runRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/runs',
      headers: admin.headers,
      payload: {
        runCode: 'RUN-TR-01',
        sampleId,
        analyticalMethodId: methodId,
      },
    });
    expect(runRes.statusCode).toBe(201);
    const runId = runRes.json().run.id as string;

    const resCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/results',
      headers: admin.headers,
      payload: {
        runId,
        unitId,
        measuredConcentration: 5.42,
        qcStatus: 'passed',
      },
    });
    expect(resCreate.statusCode).toBe(201);
    expect(resCreate.json().result.complianceVerdict).toBe('pass');
    expect(resCreate.json().result.measurementUncertainty).toBe(0.12);

    // Export CoA PDF, ELN PDF, Experiment PDF, and Workflow buildPdfBuffer
    const [coaRes, elnPdfRes, expPdfRes] = await Promise.all([
      app.inject({ method: 'GET', url: `/api/v1/analytical-chemistry/runs/${runId}/coa.pdf`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/eln/entries/${elnId}/export.pdf`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/experiments/${experimentId}/summary.pdf`, headers: admin.readHeaders }),
    ]);

    for (const r of [coaRes, elnPdfRes, expPdfRes]) {
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toContain('application/pdf');
      expect(r.headers['x-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
      expect(r.rawPayload.subarray(0, 8).toString('ascii')).toContain('%PDF-1.4');
      // Verify ToUnicode CMap preserves real Turkish UTF-16BE codepoints (ğ=011F, Ğ=011E, ş=015F, Ş=015E, ı=0131, İ=0130, ö=00F6, Ö=00D6, ü=00FC, Ü=00DC, ç=00E7, Ç=00C7)
      const inflated = extractInflatedPdfStreams(r.rawPayload);
      for (const hex of ['<011F>', '<011E>', '<015F>', '<015E>', '<0131>', '<0130>', '<00F6>', '<00D6>', '<00FC>', '<00DC>', '<00E7>', '<00C7>']) {
        expect(inflated, `Expected Turkish ToUnicode mapping ${hex}`).toContain(hex);
      }
    }

    // Verify upgraded workflow buildPdfBuffer preserves Turkish too
    const wfPdf = buildPdfBuffer(trText, [`Satır: ${trText}`]);
    expect(wfPdf.subarray(0, 8).toString('ascii')).toContain('%PDF-1.4');
    const wfInflated = extractInflatedPdfStreams(wfPdf);
    expect(wfInflated).toContain('<011F>');
    expect(wfInflated).toContain('<015F>');
    expect(wfInflated).toContain('<0130>');
  });

  it('3. enforces optional ISO/IEC 17025 Clause 7.11 e-signature policy, scrypt re-auth, SHA-256 verification, immutability & RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const researcher = await loginAs(seeded.users.researcherEmail, seeded.users.demoPassword);
    const pathologist = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Default strict mode must be FALSE
    const defSettings = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/settings',
      headers: admin.readHeaders,
    });
    expect(defSettings.statusCode).toBe(200);
    expect(defSettings.json().settings.iso17025StrictMode).toBe(false);

    // Non-lab_admin cannot update compliance settings
    const forbiddenPatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/compliance/settings',
      headers: researcher.headers,
      payload: { iso17025StrictMode: true },
    });
    expect(forbiddenPatch.statusCode).toBe(403);

    // Create experiment + 2 ELN entries
    const projRes = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: admin.readHeaders });
    const projectId = projRes.json().projects[0].id as string;
    const expRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments',
      headers: admin.headers,
      payload: {
        projectId,
        experimentCode: 'EXP-ESIGN-01',
        title: 'E-İmza Test Deneyi',
        experimentType: 'lab_assay',
        designType: 'crd',
      },
    });
    const experimentId = expRes.json().experiment.id as string;

    const eln1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/eln/entries',
      headers: admin.headers,
      payload: {
        experimentId,
        entryCode: 'ELN-ESIGN-1',
        title: 'Standart Mod ELN Kaydı',
        entryType: 'result',
        content: 'Tek tık kesinleştirme testi',
      },
    });
    const eln1Id = eln1Res.json().entry.id as string;

    // With strict mode FALSE, one-click finalize works with zero friction
    const fin1 = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${eln1Id}/finalize`,
      headers: admin.headers,
      payload: {},
    });
    expect(fin1.statusCode).toBe(200);
    expect(fin1.json().entry.status).toBe('finalized');

    // Promote PI to lab_admin so we can test lab_admin-only compliance settings toggle
    await env.ownerPool.query(
      `UPDATE public.lab_memberships SET role = 'lab_admin'
       WHERE lab_id = $1 AND user_id = (SELECT id FROM public.users WHERE email = $2)`,
      [seeded.labs.genomicsLabId, seeded.users.piEmail]
    );

    // Enable strict mode as lab_admin
    const enableStrict = await app.inject({
      method: 'PATCH',
      url: '/api/v1/compliance/settings',
      headers: admin.headers,
      payload: {
        iso17025StrictMode: true,
        requireReauthForApproval: true,
        requireSignatureReason: true,
        coaHeaderText: 'Tarımsal Biyoteknoloji Analiz Birimi',
      },
    });
    expect(enableStrict.statusCode).toBe(200);
    expect(enableStrict.json().settings.iso17025StrictMode).toBe(true);

    // Create second ELN entry under strict mode
    const eln2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/eln/entries',
      headers: admin.headers,
      payload: {
        experimentId,
        entryCode: 'ELN-ESIGN-2',
        title: 'Sıkı Mod ELN Kaydı',
        entryType: 'result',
        content: 'Parola doğrulamalı e-imza testi',
      },
    });
    const eln2Id = eln2Res.json().entry.id as string;

    // Without signature -> 428 ELECTRONIC_SIGNATURE_REQUIRED
    const fin2Blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${eln2Id}/finalize`,
      headers: admin.headers,
      payload: {},
    });
    expect(fin2Blocked.statusCode).toBe(428);
    expect(fin2Blocked.json().error.code).toBe('ELECTRONIC_SIGNATURE_REQUIRED');

    // Wrong password -> 401 SIGNATURE_REAUTH_FAILED
    const fin2WrongPw = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${eln2Id}/finalize`,
      headers: admin.headers,
      payload: {
        signature: {
          password: 'WrongPassword!999',
          reason: 'Onay denemesi',
          meaning: 'approved',
        },
      },
    });
    expect(fin2WrongPw.statusCode).toBe(401);
    expect(fin2WrongPw.json().error.code).toBe('SIGNATURE_REAUTH_FAILED');

    // Correct password + reason -> 200 finalized + signature stored
    const fin2Ok = await app.inject({
      method: 'POST',
      url: `/api/v1/eln/entries/${eln2Id}/finalize`,
      headers: admin.headers,
      payload: {
        signature: {
          password: seeded.users.demoPassword,
          reason: 'Veriler ve hesaplamalar doğrulandı.',
          meaning: 'approved',
        },
      },
    });
    expect(fin2Ok.statusCode).toBe(200);
    expect(fin2Ok.json().entry.status).toBe('finalized');

    // List and verify signature SHA-256
    const listSigs = await app.inject({
      method: 'GET',
      url: `/api/v1/signatures?entityType=eln_entry&entityId=${eln2Id}`,
      headers: admin.readHeaders,
    });
    expect(listSigs.statusCode).toBe(200);
    expect(listSigs.json().signatures).toHaveLength(1);
    const sigId = listSigs.json().signatures[0].id as string;
    expect(listSigs.json().signatures[0].reauthVerified).toBe(true);

    const verifyOk = await app.inject({
      method: 'POST',
      url: `/api/v1/signatures/${sigId}/verify`,
      headers: admin.headers,
      payload: {},
    });
    expect(verifyOk.statusCode).toBe(200);
    expect(verifyOk.json().verification.valid).toBe(true);

    // Immutability: UPDATE & DELETE must fail even for lims_owner
    await expect(
      env.ownerPool.query(`UPDATE public.electronic_signatures SET reason = 'tampered' WHERE id = $1`, [sigId])
    ).rejects.toThrow(/IMMUTABLE_ELECTRONIC_SIGNATURE/i);
    await expect(
      env.ownerPool.query(`DELETE FROM public.electronic_signatures WHERE id = $1`, [sigId])
    ).rejects.toThrow(/IMMUTABLE_ELECTRONIC_SIGNATURE/i);

    // Cross-lab RLS isolation: Pathology lab sees 0 signatures from Genomics lab
    const crossLabSigs = await app.inject({
      method: 'GET',
      url: `/api/v1/signatures?entityType=eln_entry&entityId=${eln2Id}`,
      headers: pathologist.readHeaders,
    });
    expect(crossLabSigs.statusCode).toBe(200);
    expect(crossLabSigs.json().signatures).toEqual([]);
  });

  it('4. aggregates unified notification center, isolates user_notifications via RLS, and persists read state', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const researcher = await loginAs(seeded.users.researcherEmail, seeded.users.demoPassword);

    // Create an inventory item with criticalStockLevel > 0 (0 stock -> critical stock alert!)
    const itemRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inventory/items',
      headers: admin.headers,
      payload: {
        itemCode: 'INV-CRIT-01',
        name: 'Kritik Reaktif',
        materialType: 'chemical',
        category: 'reagent',
        baseUnit: 'mL',
        criticalStockLevel: 50,
      },
    });
    expect(itemRes.statusCode).toBe(201);

    // Insert a private user_notification for PI only
    const notifInsert = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.user_notifications (lab_id, user_id, category, severity, title, message)
       VALUES ($1, $2, 'system', 'warning', 'PI Özel Bildirimi', 'Yalnızca PI görebilmelidir.')
       RETURNING id`,
      [seeded.labs.genomicsLabId, admin.userId]
    );
    const piNotifId = notifInsert.rows[0]!.id;

    // Admin sees both inventory live alert and own system notification
    const centerRes = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/center',
      headers: admin.readHeaders,
    });
    expect(centerRes.statusCode).toBe(200);
    const center = centerRes.json();
    expect(center.unreadCount).toBeGreaterThanOrEqual(2);
    expect(center.items.some((i: { id: string }) => i.id === piNotifId)).toBe(true);
    expect(center.items.some((i: { category: string }) => i.category === 'inventory')).toBe(true);

    // Researcher CANNOT see PI's private user_notification (user-level RLS)
    const resCenter = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/center',
      headers: researcher.readHeaders,
    });
    expect(resCenter.statusCode).toBe(200);
    expect(resCenter.json().items.some((i: { id: string }) => i.id === piNotifId)).toBe(false);

    // Researcher CANNOT mark PI's notification read
    const resMarkOther = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${piNotifId}/read`,
      headers: researcher.headers,
      payload: {},
    });
    expect(resMarkOther.statusCode).toBe(404);

    // Admin marks single notification read and then read-all
    const markOne = await app.inject({
      method: 'POST',
      url: `/api/v1/notifications/${piNotifId}/read`,
      headers: admin.headers,
      payload: {},
    });
    expect(markOne.statusCode).toBe(200);

    const markAll = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/read-all',
      headers: admin.headers,
      payload: {},
    });
    expect(markAll.statusCode).toBe(200);

    const afterCenter = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/center',
      headers: admin.readHeaders,
    });
    expect(afterCenter.json().unreadCount).toBe(0);
  });

  it('5. downloads CSV templates, validates dryRun previews with row errors, and atomically imports samples & equipment with RLS isolation', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const pathologist = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // Template download
    const tplRes = await app.inject({
      method: 'GET',
      url: '/api/v1/imports/samples/template.csv',
      headers: admin.readHeaders,
    });
    expect(tplRes.statusCode).toBe(200);
    expect(tplRes.headers['content-type']).toContain('text/csv');
    expect(tplRes.body).toContain('sample_code');

    // Dry-run with 1 valid row and 1 invalid row (bad date + duplicate/short code)
    const badCsv = [
      'sample_code,name,sample_type,status,collection_date',
      'SMP-CSV-001,Buğday Yaprağı Şahit,plant_tissue,registered,2026-05-01',
      'X,Hatalı Tarih Numunesi,plant_tissue,registered,99-99-9999',
    ].join('\n');

    const dryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/samples/csv?dryRun=true',
      headers: admin.headers,
      payload: { csvContent: badCsv, dryRun: true },
    });
    expect(dryRes.statusCode).toBe(200);
    expect(dryRes.json().dryRun).toBe(true);
    expect(dryRes.json().totalRows).toBe(2);
    expect(dryRes.json().validRows).toBe(1);
    expect(dryRes.json().errorCount).toBeGreaterThanOrEqual(2);
    expect(dryRes.json().importedCount).toBe(0);

    // Valid commit import
    const goodCsv = [
      'sample_code;name;sample_type;status;storage_location;collection_date',
      'SMP-CSV-101;Buğday Öğe 1 (Çeşit Ş);plant_tissue;registered;-80°C Dolap A;2026-05-10',
      'SMP-CSV-102;Arpa Kök Örneği (İkinci);plant_tissue;stored;-20°C Dolap B;2026-05-11',
    ].join('\n');

    const commitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/samples/csv',
      headers: admin.headers,
      payload: { csvContent: goodCsv, dryRun: false },
    });
    expect(commitRes.statusCode).toBe(201);
    expect(commitRes.json().importedCount).toBe(2);
    expect(commitRes.json().createdIds).toHaveLength(2);

    // Verify imported samples exist in active lab and are isolated from Pathology lab
    const scanOk = await app.inject({
      method: 'GET',
      url: '/api/v1/scan/resolve?code=SMP-CSV-101',
      headers: admin.readHeaders,
    });
    expect(scanOk.json().found).toBe(true);
    expect(scanOk.json().match.title).toBe('Buğday Öğe 1 (Çeşit Ş)');

    const scanOtherLab = await app.inject({
      method: 'GET',
      url: '/api/v1/scan/resolve?code=SMP-CSV-101',
      headers: pathologist.readHeaders,
    });
    expect(scanOtherLab.json().found).toBe(false);

    // Bulk import equipment too
    const eqCsv = [
      'equipment_code,name,category,brand,calibration_required,calibration_interval_days',
      'EQ-CSV-01,Hassas Analitik Terazi,balance,Mettler Toledo,true,365',
    ].join('\n');
    const eqCommit = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/equipment/csv',
      headers: admin.headers,
      payload: { csvContent: eqCsv, dryRun: false },
    });
    expect(eqCommit.statusCode).toBe(201);
    expect(eqCommit.json().importedCount).toBe(1);
  });
});
