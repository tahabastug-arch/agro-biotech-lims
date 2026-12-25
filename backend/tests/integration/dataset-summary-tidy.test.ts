import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData, type SeededDemoData } from '../../src/db/seed-dev.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]!.trim()).join('; ');
}

describe('Dataset Summary & Tidy Export API (Math, Tidy CSV, FORCE RLS)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  let seeded: SeededDemoData;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({
      config: env.config,
      pool: env.appPool,
    });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (env) await env.teardown();
  });

  beforeEach(async () => {
    await env.resetData();
    seeded = await seedDevelopmentData(env.ownerPool);
  });

  async function loginAs(email: string, password = seeded.users.demoPassword) {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email, password },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = parseCookies(loginRes.headers['set-cookie']);
    const body = loginRes.json() as { csrfToken: string };
    return { cookie, csrfToken: body.csrfToken };
  }

  async function createPopulatedDataset(cookie: string, csrfToken: string): Promise<string> {
    const headers = { cookie, 'x-csrf-token': csrfToken, origin: trustedOrigin };

    const dsRes = await app.inject({
      method: 'POST',
      url: '/api/v1/datasets',
      headers,
      payload: {
        datasetCode: 'DS-SUM-001',
        title: 'Tolerans ve Tidy Dışa Aktarım Test Veri Seti',
        datasetType: 'phenotyping',
      },
    });
    expect(dsRes.statusCode).toBe(201);
    const datasetId = (dsRes.json() as { dataset: { id: string } }).dataset.id;

    // 1. Numeric decimal variable (allows negative numbers)
    const vYieldRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/variables`,
      headers,
      payload: {
        variableCode: 'TEMP_DELTA',
        name: 'Sıcaklık Farkı',
        dataType: 'decimal',
        unit: '°C',
      },
    });
    expect(vYieldRes.statusCode).toBe(201);
    const vNumId = (vYieldRes.json() as { variable: { id: string } }).variable.id;

    // 2. Categorical grouping variable
    const vGroupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/variables`,
      headers,
      payload: {
        variableCode: 'TREATMENT_GRP',
        name: 'Uygulama Grubu',
        dataType: 'categorical',
        allowedCategories: ['Kontrol', 'Stres'],
      },
    });
    expect(vGroupRes.statusCode).toBe(201);
    const vCatId = (vGroupRes.json() as { variable: { id: string } }).variable.id;

    // 3. Text variable to verify CSV formula injection protection
    const vNoteRes = await app.inject({
      method: 'POST',
      url: `/api/v1/datasets/${datasetId}/variables`,
      headers,
      payload: {
        variableCode: 'RAW_NOTE',
        name: 'Ham Not',
        dataType: 'text',
      },
    });
    expect(vNoteRes.statusCode).toBe(201);
    const vTextId = (vNoteRes.json() as { variable: { id: string } }).variable.id;

    // Observations across two groups, with a negative value, a missing value, and a formula-like string
    const obsSpecs = [
      {
        code: 'OBS-1',
        observedAt: '2026-06-01T10:00:00.000Z',
        val: -12.4,
        missing: false,
        grp: 'Kontrol',
        note: '=SUM(A1:A2)',
      },
      {
        code: 'OBS-2',
        observedAt: '2026-06-02T10:00:00.000Z',
        val: 10.0,
        missing: false,
        grp: 'Kontrol',
        note: '+CMD',
      },
      {
        code: 'OBS-3',
        observedAt: '2026-06-03T10:00:00.000Z',
        val: 20.0,
        missing: false,
        grp: 'Stres',
        note: '@macro',
      },
      {
        code: 'OBS-4',
        observedAt: '2026-06-04T10:00:00.000Z',
        val: 30.0,
        missing: false,
        grp: 'Stres',
        note: 'Normal not',
      },
      {
        code: 'OBS-5',
        observedAt: '2026-06-05T10:00:00.000Z',
        val: null,
        missing: true,
        grp: 'Stres',
        note: 'Eksik ölçüm',
      },
    ];

    for (const spec of obsSpecs) {
      const obsRes = await app.inject({
        method: 'POST',
        url: `/api/v1/datasets/${datasetId}/observations`,
        headers,
        payload: {
          observationCode: spec.code,
          observedAt: spec.observedAt,
          measurements: [
            spec.missing
              ? { variableId: vNumId, isMissing: true }
              : { variableId: vNumId, value: spec.val },
            { variableId: vCatId, value: spec.grp },
            { variableId: vTextId, value: spec.note },
          ],
        },
      });
      expect(obsRes.statusCode).toBe(201);
    }

    return datasetId;
  }

  it('computes grouped/overall summary statistics, exports tidy CSV/TSV/summary_csv safely, and enforces FORCE RLS', async () => {
    const pi = await loginAs(seeded.users.piEmail);
    const datasetId = await createPopulatedDataset(pi.cookie, pi.csrfToken);

    // 1. Overall summary with tolerance bounds [-10, 25]
    const overallRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/summary?lowerBound=-10&upperBound=25`,
      headers: { cookie: pi.cookie },
    });
    expect(overallRes.statusCode).toBe(200);
    const overallBody = overallRes.json() as {
      summary: {
        datasetCode: string;
        observationCount: number;
        hasTimeSeries: boolean;
        availableGroupByOptions: Array<{ key: string }>;
        variables: Array<{
          variableCode: string;
          overall: {
            n: number;
            missingCount: number;
            mean: number;
            sd: number;
            median: number;
            q1: number;
            q3: number;
            iqr: number;
            min: number;
            max: number;
            outOfRangeCount: number;
          };
          timeSeries: Array<{ value: number; outOfRange: boolean }>;
        }>;
      };
    };

    expect(overallBody.summary.datasetCode).toBe('DS-SUM-001');
    expect(overallBody.summary.observationCount).toBe(5);
    expect(overallBody.summary.hasTimeSeries).toBe(true);
    expect(
      overallBody.summary.availableGroupByOptions.some((o) => o.key === 'TREATMENT_GRP')
    ).toBe(true);

    const tempSummary = overallBody.summary.variables.find(
      (v) => v.variableCode === 'TEMP_DELTA'
    )!;
    expect(tempSummary.overall.n).toBe(4);
    expect(tempSummary.overall.missingCount).toBe(1);
    expect(tempSummary.overall.mean).toBeCloseTo((-12.4 + 10 + 20 + 30) / 4, 8);
    expect(tempSummary.overall.min).toBe(-12.4);
    expect(tempSummary.overall.max).toBe(30);
    // -12.4 < -10 and 30 > 25 => 2 out-of-range
    expect(tempSummary.overall.outOfRangeCount).toBe(2);
    expect(tempSummary.timeSeries).toHaveLength(4);

    // 2. Grouped summary by categorical variable TREATMENT_GRP
    const groupedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/summary?groupBy=TREATMENT_GRP&lowerBound=-10&upperBound=25`,
      headers: { cookie: pi.cookie },
    });
    expect(groupedRes.statusCode).toBe(200);
    const groupedBody = groupedRes.json() as {
      summary: {
        groupBy: string;
        variables: Array<{
          groups: Array<{ groupLabel: string; n: number; missingCount: number; mean: number; outOfRangeCount: number }>;
        }>;
      };
    };
    expect(groupedBody.summary.groupBy).toBe('TREATMENT_GRP');
    const groups = groupedBody.summary.variables[0]!.groups;
    const kontrol = groups.find((g) => g.groupLabel === 'Kontrol')!;
    const stres = groups.find((g) => g.groupLabel === 'Stres')!;
    expect(kontrol.n).toBe(2);
    expect(kontrol.missingCount).toBe(0);
    expect(kontrol.mean).toBeCloseTo(-1.2, 8);
    expect(kontrol.outOfRangeCount).toBe(1);
    expect(stres.n).toBe(2);
    expect(stres.missingCount).toBe(1);
    expect(stres.mean).toBeCloseTo(25, 8);
    expect(stres.outOfRangeCount).toBe(1);

    // 3. Tidy CSV export: BOM, headers, negative number preserved, formula injection neutralized
    const tidyCsvRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/export-tidy?format=csv`,
      headers: { cookie: pi.cookie },
    });
    expect(tidyCsvRes.statusCode).toBe(200);
    expect(tidyCsvRes.headers['content-type']).toContain('text/csv');
    const csvText = tidyCsvRes.body;
    expect(csvText.startsWith('\uFEFF')).toBe(true);
    expect(csvText).toContain('dataset_code,experiment_code,observation_code,sample_code');
    expect(csvText).toContain('variable_code,variable_name,data_type,unit,value,is_missing,data_origin');
    // Negative number must NOT be prefixed with single quote
    expect(csvText).toContain(',TEMP_DELTA,Sıcaklık Farkı,decimal,°C,-12.4,false,');
    expect(csvText).not.toContain("'-12.4");
    // Formula-leading strings MUST be neutralized
    expect(csvText).toContain("'=SUM(A1:A2)");
    expect(csvText).toContain("'+CMD");
    expect(csvText).toContain("'@macro");

    // 4. Tidy TSV and Summary CSV exports
    const tidyTsvRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/export-tidy?format=tsv`,
      headers: { cookie: pi.cookie },
    });
    expect(tidyTsvRes.statusCode).toBe(200);
    expect(tidyTsvRes.headers['content-type']).toContain('text/tab-separated-values');
    expect(tidyTsvRes.body).toContain('dataset_code\texperiment_code\tobservation_code');

    const summaryCsvRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/export-tidy?format=summary_csv&groupBy=TREATMENT_GRP&lowerBound=-10&upperBound=25`,
      headers: { cookie: pi.cookie },
    });
    expect(summaryCsvRes.statusCode).toBe(200);
    expect(summaryCsvRes.body).toContain('dataset_code,variable_code,variable_name,unit,group_by,group,n,missing_count,mean,sd,se,median,q1,q3,iqr,min,max,cv_percent,lower_bound,upper_bound,out_of_range_count');
    expect(summaryCsvRes.body).toContain(',Kontrol,2,0,');
    expect(summaryCsvRes.body).toContain(',Stres,2,1,');

    // 5. FORCE RLS isolation: user in Lab B cannot access Lab A's dataset summary or tidy export
    const labBUser = await loginAs(seeded.users.pathologistEmail);
    const rlsSummaryRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/summary`,
      headers: { cookie: labBUser.cookie },
    });
    expect(rlsSummaryRes.statusCode).toBe(404);

    const rlsExportRes = await app.inject({
      method: 'GET',
      url: `/api/v1/datasets/${datasetId}/export-tidy?format=csv`,
      headers: { cookie: labBUser.cookie },
    });
    expect(rlsExportRes.statusCode).toBe(404);
  });
});
