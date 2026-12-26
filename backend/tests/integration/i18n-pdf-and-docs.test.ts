import zlib from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { buildScheduledPdfReport } from '../../src/modules/scheduler/scheduler.service.js';
import { resolveRequestLocale } from '../../src/modules/shared/locale.js';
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
 * Decodes real visible UTF-8 text from our Utf8PdfDocument PDF binary by parsing
 * each font's `/ToUnicode` CMap stream and mapping `<GID>` Tj runs in page content streams.
 */
function decodeUtf8PdfText(pdfBuffer: Buffer): string {
  const rawLatin1 = pdfBuffer.toString('latin1');
  const objects = new Map<number, { header: string; inflatedStream: string | null }>();

  const objRegex = /(\d+)\s+0\s+obj\n/g;
  let match: RegExpExecArray | null;
  while ((match = objRegex.exec(rawLatin1)) !== null) {
    const objId = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endIdx = rawLatin1.indexOf('\nendobj', bodyStart);
    if (endIdx === -1) break;

    const streamIdx = rawLatin1.indexOf('\nstream\n', bodyStart);
    let header = rawLatin1.slice(bodyStart, endIdx);
    let inflatedStream: string | null = null;

    if (streamIdx !== -1 && streamIdx < endIdx) {
      header = rawLatin1.slice(bodyStart, streamIdx);
      const dataStart = streamIdx + '\nstream\n'.length;
      const streamEnd = rawLatin1.indexOf('\nendstream', dataStart);
      if (streamEnd !== -1 && streamEnd <= endIdx) {
        const rawBytes = pdfBuffer.subarray(dataStart, streamEnd);
        try {
          inflatedStream = zlib.inflateSync(rawBytes).toString('utf8');
        } catch {
          inflatedStream = null;
        }
      }
    }

    objects.set(objId, { header, inflatedStream });
  }

  // Map font slot (/F1..F4) -> ToUnicode GID map
  const fontSlotToType0Id = new Map<string, number>();
  for (const obj of objects.values()) {
    const fontDictMatch = /\/Font\s*<<([^>]+)>>/.exec(obj.header);
    if (fontDictMatch) {
      const slotRegex = /\/(F\d+)\s+(\d+)\s+0\s+R/g;
      let sm: RegExpExecArray | null;
      while ((sm = slotRegex.exec(fontDictMatch[1]!)) !== null) {
        fontSlotToType0Id.set(sm[1]!, Number(sm[2]));
      }
    }
  }

  const slotMaps = new Map<string, Map<string, string>>();
  for (const [slot, type0Id] of fontSlotToType0Id.entries()) {
    const type0Obj = objects.get(type0Id);
    const toUnicodeMatch = type0Obj ? /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(type0Obj.header) : null;
    if (!toUnicodeMatch) continue;
    const cmapText = objects.get(Number(toUnicodeMatch[1]))?.inflatedStream ?? '';
    const gidMap = new Map<string, string>();
    const bfcharRegex = /<([0-9A-F]{4})>\s*<([0-9A-F]{4,8})>/gi;
    let bm: RegExpExecArray | null;
    while ((bm = bfcharRegex.exec(cmapText)) !== null) {
      const gidHex = bm[1]!.toUpperCase();
      const uniHex = bm[2]!.toUpperCase();
      let decoded = '';
      if (uniHex.length === 4) {
        decoded = String.fromCharCode(Number.parseInt(uniHex, 16));
      } else if (uniHex.length === 8) {
        decoded = String.fromCharCode(
          Number.parseInt(uniHex.slice(0, 4), 16),
          Number.parseInt(uniHex.slice(4, 8), 16)
        );
      }
      gidMap.set(gidHex, decoded);
    }
    slotMaps.set(slot, gidMap);
  }

  // Decode all page content streams
  const textParts: string[] = [];
  for (const obj of objects.values()) {
    if (!obj.inflatedStream || !obj.inflatedStream.includes('Tj')) continue;
    const tokenRegex = /\/(F\d+)\s+[\d.]+\s+Tf|<([0-9A-F]+)>\s*Tj|\bET\b/gi;
    let currentSlot = 'F1';
    let tm: RegExpExecArray | null;
    let lineBuf = '';
    while ((tm = tokenRegex.exec(obj.inflatedStream)) !== null) {
      if (tm[1]) {
        currentSlot = tm[1];
      } else if (tm[2]) {
        const hex = tm[2].toUpperCase();
        const gidMap = slotMaps.get(currentSlot);
        for (let i = 0; i + 4 <= hex.length; i += 4) {
          const gid = hex.slice(i, i + 4);
          lineBuf += gidMap?.get(gid) ?? '';
        }
      } else {
        lineBuf += '\n';
      }
    }
    if (lineBuf) textParts.push(lineBuf);
  }

  return textParts.join('\n');
}

describe('i18n Tur 1 — Backend PDF/CoA/ELN/Experiment/Scheduler/Workflow & OpenAPI Docs (lang=tr|en)', () => {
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
    };
    const csrfToken = body.csrfToken ?? body.session?.csrfToken ?? '';
    return {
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

  it('1. resolves locale safely from ?lang query param, Accept-Language header, and defaults to tr', () => {
    expect(resolveRequestLocale({ query: { lang: 'en' } })).toBe('en');
    expect(resolveRequestLocale({ query: { lang: 'tr' } })).toBe('tr');
    expect(resolveRequestLocale({ query: { lang: 'fr' }, headers: { 'accept-language': 'en-US,en;q=0.9,tr;q=0.5' } })).toBe('en');
    expect(resolveRequestLocale({ headers: { 'accept-language': 'tr-TR,tr;q=0.9,en;q=0.8' } })).toBe('tr');
    expect(resolveRequestLocale({ headers: { 'accept-language': 'de-DE,fr;q=0.9' } })).toBe('tr');
    expect(resolveRequestLocale({})).toBe('tr');
  });

  it('2. renders CoA, ELN, and Experiment Summary PDFs in both lang=tr and lang=en with localized headers, verdicts, signatures, and ISO/IEC 17025 footer', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    const admin = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);

    await env.ownerPool.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version)
       VALUES ($1, 'analytical_chemistry', 'enabled', '1.0.0')
       ON CONFLICT (lab_id, module_key) DO UPDATE SET lifecycle_status = 'enabled'`,
      [seeded.labs.genomicsLabId]
    );

    const projRes = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: admin.readHeaders });
    const projectId = projRes.json().projects[0].id as string;
    const unitsRes = await app.inject({ method: 'GET', url: '/api/v1/platform/units', headers: admin.readHeaders });
    const unitId = unitsRes.json().units[0].id as string;

    const smpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/samples',
      headers: admin.headers,
      payload: {
        projectId,
        sampleCode: 'SMP-I18N-01',
        name: 'Wheat Leaf Extract',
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
        experimentCode: 'EXP-I18N-01',
        title: 'Drought Tolerance Trial',
        experimentType: 'field_trial',
        designType: 'crd',
        objective: 'Evaluate osmotic adjustment across treatments',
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
        entryCode: 'ELN-I18N-01',
        title: 'Spectrophotometric Assay Notes',
        entryType: 'observation',
        content: 'Baseline absorbance recorded at 520 nm.',
        sampleIds: [sampleId],
      },
    });
    expect(elnRes.statusCode).toBe(201);
    const elnId = elnRes.json().entry.id as string;

    // Sign ELN entry to verify signature block localization in PDF
    const signRes = await app.inject({
      method: 'POST',
      url: '/api/v1/signatures',
      headers: admin.headers,
      payload: {
        entityType: 'eln_entry',
        entityId: elnId,
        meaning: 'approved',
        reason: 'QC verified',
        password: seeded.users.demoPassword,
      },
    });
    expect(signRes.statusCode).toBe(201);

    const methRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/methods',
      headers: admin.headers,
      payload: {
        methodCode: 'HPLC-I18N-01',
        name: 'Phenolic Acid Assay',
        technique: 'hplc',
        analyteName: 'Gallic Acid',
        defaultUnitId: unitId,
        lodValue: 0.05,
        loqValue: 0.15,
        specMin: 1.0,
        specMax: 10.0,
        specUnit: 'mg/L',
        measurementUncertainty: 0.1,
      },
    });
    expect(methRes.statusCode).toBe(201);
    const methodId = methRes.json().method.id as string;

    const runRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/runs',
      headers: admin.headers,
      payload: {
        runCode: 'RUN-I18N-01',
        sampleId,
        analyticalMethodId: methodId,
      },
    });
    expect(runRes.statusCode).toBe(201);
    const runId = runRes.json().run.id as string;

    const resultPassRes = await app.inject({
      method: 'POST',
      url: '/api/v1/analytical-chemistry/results',
      headers: admin.headers,
      payload: {
        runId,
        unitId,
        measuredConcentration: 4.5,
        qcStatus: 'passed',
      },
    });
    expect(resultPassRes.statusCode).toBe(201);
    expect(resultPassRes.json().result.complianceVerdict).toBe('pass');

    // Fetch CoA, ELN, Experiment PDFs in TR and EN
    const [coaTr, coaEn, elnTr, elnEn, expTr, expEn] = await Promise.all([
      app.inject({ method: 'GET', url: `/api/v1/analytical-chemistry/runs/${runId}/coa.pdf?lang=tr`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/analytical-chemistry/runs/${runId}/coa.pdf?lang=en`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/eln/entries/${elnId}/export.pdf?lang=tr`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/eln/entries/${elnId}/export.pdf?lang=en`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/experiments/${experimentId}/summary.pdf?lang=tr`, headers: admin.readHeaders }),
      app.inject({ method: 'GET', url: `/api/v1/experiments/${experimentId}/summary.pdf?lang=en`, headers: admin.readHeaders }),
    ]);

    for (const r of [coaTr, coaEn, elnTr, elnEn, expTr, expEn]) {
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toContain('application/pdf');
      expect(r.rawPayload.subarray(0, 8).toString('ascii')).toContain('%PDF-1.4');
    }

    // CoA TR vs EN text assertions
    const coaTrText = decodeUtf8PdfText(coaTr.rawPayload);
    const coaEnText = decodeUtf8PdfText(coaEn.rawPayload);
    expect(coaTrText).toContain('Analiz Sertifikası');
    expect(coaTrText).toContain('UYGUN');
    expect(coaTrText).toContain('ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)');

    expect(coaEnText).toContain('Certificate of Analysis (CoA)');
    expect(coaEnText).toContain('Method, Instrument, and Calibration Information');
    expect(coaEnText).toContain('Analytical Results & Specification Assessment');
    expect(coaEnText).toContain('Compliance');
    expect(coaEnText).toContain('PASS');
    expect(coaEnText).toContain('Verification Digest (SHA-256):');
    expect(coaEnText).toContain(
      'ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)'
    );
    expect(coaEnText).not.toContain('ISO 17025 certified');

    // ELN TR vs EN text assertions (including signature block)
    const elnTrText = decodeUtf8PdfText(elnTr.rawPayload);
    const elnEnText = decodeUtf8PdfText(elnEn.rawPayload);
    expect(elnTrText).toContain('Elektronik Laboratuvar Defteri (ELN)');
    expect(elnTrText).toContain('Elektronik İmza Kayıtları');
    expect(elnEnText).toContain('Electronic Lab Notebook (ELN)');
    expect(elnEnText).toContain('Notebook Entry Content & Findings');
    expect(elnEnText).toContain('Electronic Signature Records (ISO/IEC 17025 Clause 7.11 Data Control)');
    expect(elnEnText).toContain('Approved (Password Verified)');
    expect(elnEnText).toContain('Reason: QC verified');

    // Experiment Summary TR vs EN text assertions
    const expTrText = decodeUtf8PdfText(expTr.rawPayload);
    const expEnText = decodeUtf8PdfText(expEn.rawPayload);
    expect(expTrText).toContain('Deney Özet Raporu');
    expect(expTr.headers['content-disposition']).toContain('Deney-EXP-I18N-01.pdf');
    expect(expEnText).toContain('Experiment Summary Report');
    expect(expEnText).toContain('Experiment Summary & Objective');
    expect(expEnText).toContain('Experimental Groups (0)');
    expect(expEn.headers['content-disposition']).toContain('Experiment-EXP-I18N-01.pdf');
  });

  it('3. generates English workflow & scheduler PDFs and serves /api/v1/docs in TR and EN with switcher links', async () => {
    // Workflow report generator EN
    const wfEn = buildPdfBuffer('Workflow Provenance Report', ['Line 1: OK'], 'en');
    const wfEnText = decodeUtf8PdfText(wfEn);
    expect(wfEnText).toContain('Report Content');
    expect(wfEnText).toContain('ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)');

    // Scheduler report helper EN
    const schedEn = buildScheduledPdfReport(
      'qms_summary_report',
      'QMS-WK',
      'Weekly Quality Digest',
      {
        lab: { id: 'lab-1', code: 'GEN-01', name: 'Genomics Lab', department: 'Biotech' },
        lowStockItems: [],
        expiringLots: [],
        calibrationDue: [],
        cryoAlerts: [],
        openQualityEvents: [],
        openCapas: [],
      },
      'en'
    );
    expect(schedEn.filename).toContain('qms-summary-report');
    const schedEnText = decodeUtf8PdfText(schedEn.buffer);
    expect(schedEnText).toContain('QMS Summary Report');
    expect(schedEnText).toContain('Quality Management (QMS) Summary Metrics');
    expect(schedEnText).toContain('PASS');

    // OpenAPI /api/v1/docs TR vs EN
    const [docsTr, docsEn, docsHeaderEn] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/docs' }),
      app.inject({ method: 'GET', url: '/api/v1/docs?lang=en' }),
      app.inject({ method: 'GET', url: '/api/v1/docs', headers: { 'accept-language': 'en-US,en;q=0.9' } }),
    ]);

    expect(docsTr.statusCode).toBe(200);
    expect(docsTr.body).toContain('<html lang="tr"');
    expect(docsTr.body).toContain('Agro-Biotech LIMS — OpenAPI 3.1 Belgeleri');
    expect(docsTr.body).toContain('href="?lang=en"');

    expect(docsEn.statusCode).toBe(200);
    expect(docsEn.body).toContain('<html lang="en"');
    expect(docsEn.body).toContain('Agro-Biotech LIMS — OpenAPI 3.1 Documentation');
    expect(docsEn.body).toContain('OpenAPI 3.1 · Offline');
    expect(docsEn.body).toContain('All Methods');
    expect(docsEn.body).toContain('href="?lang=tr"');

    expect(docsHeaderEn.statusCode).toBe(200);
    expect(docsHeaderEn.body).toContain('<html lang="en"');
    expect(docsHeaderEn.body).toContain('Agro-Biotech LIMS — OpenAPI 3.1 Documentation');
  });
});
