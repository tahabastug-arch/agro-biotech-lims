import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { buildApp } from '../src/app.js';
import { withAuthenticatedDbContext } from '../src/db/context.js';
import { hashPassword } from '../src/security/password.js';
import { setupTestDatabase, type TestDbEnvironment } from '../tests/helpers/test-db.js';

type BenchScale = 'quick' | 'standard';

interface ScaleConfig {
  concurrencyLevels: number[];
  requestsPerStage: number;
  samples: number;
  experiments: number;
  datasets: number;
  observations: number;
  auditLogs: number;
  jobEvents: number;
  deepOffsetSamples: number;
  deepOffsetAudit: number;
  httpIterations: number;
}

const SCALE_CONFIGS: Record<BenchScale, ScaleConfig> = {
  quick: {
    concurrencyLevels: [10],
    requestsPerStage: 120,
    samples: 2_000,
    experiments: 400,
    datasets: 200,
    observations: 4_000,
    auditLogs: 10_000,
    jobEvents: 1_000,
    deepOffsetSamples: 600,
    deepOffsetAudit: 2_000,
    httpIterations: 10,
  },
  standard: {
    concurrencyLevels: [10, 25],
    requestsPerStage: 300,
    samples: 10_000,
    experiments: 2_000,
    datasets: 1_000,
    observations: 20_000,
    auditLogs: 50_000,
    jobEvents: 5_000,
    deepOffsetSamples: 3_000,
    deepOffsetAudit: 10_000,
    httpIterations: 5,
  },
};

interface LatencyStats {
  count: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

interface StageReport {
  concurrency: number;
  totalRequests: number;
  wallTimeMs: number;
  throughputRps: number;
  error4xxCount: number;
  error5xxCount: number;
  rlsLeakCount: number;
  peakPoolWaiting: number;
  peakNodeRssMb: number;
  eventLoopDelayP99Ms: number;
  byEndpoint: Record<string, LatencyStats>;
}

interface ExplainPlanSummary {
  name: string;
  planningTimeMs: number;
  executionTimeMs: number;
  hasSeqScan: boolean;
  seqScanRelations: string[];
  usedIndexes: string[];
  sharedHitBlocks: number;
  sharedReadBlocks: number;
}

interface BenchReport {
  schemaVersion: '1.0';
  measuredAt: string;
  scale: BenchScale;
  environment: {
    gitCommit: string;
    os: { platform: string; arch: string; release: string };
    cpu: { model: string; cores: number };
    ramTotalGb: number;
    nodeVersion: string;
    postgresVersion: string;
    appPoolMax: number;
  };
  scenario1ApiLoad: {
    rlsLeakCount: number;
    error5xxCount: number;
    stages: StageReport[];
  };
  scenario2ScaleAndPlans: {
    rowCounts: {
      samples: number;
      experiments: number;
      datasets: number;
      observations: number;
      auditLogs: number;
      jobEvents: number;
    };
    diskUsageMb: {
      databaseTotalMb: number;
      tables: Record<string, number>;
    };
    explainPlans: ExplainPlanSummary[];
    httpLatencyMs: Record<string, LatencyStats>;
  };
}

function parseArgs(argv: string[]): {
  scale: BenchScale;
  outJson?: string;
  outMd?: string;
} {
  let scale: BenchScale =
    process.env.BENCH_SCALE?.trim().toLowerCase() === 'quick' ? 'quick' : 'standard';
  let outJson: string | undefined;
  let outMd: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--scale' && argv[i + 1]) {
      const val = argv[++i]!.toLowerCase();
      if (val === 'quick' || val === 'standard') scale = val;
    } else if (arg === '--out-json' && argv[i + 1]) {
      outJson = argv[++i];
    } else if (arg === '--out-md' && argv[i + 1]) {
      outMd = argv[++i];
    }
  }
  return { scale, ...(outJson ? { outJson } : {}), ...(outMd ? { outMd } : {}) };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computeLatencyStats(samples: number[]): LatencyStats {
  if (samples.length === 0) {
    return { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
  return {
    count: sorted.length,
    p50Ms: round2(pick(0.5)),
    p95Ms: round2(pick(0.95)),
    p99Ms: round2(pick(0.99)),
    maxMs: round2(sorted[sorted.length - 1] ?? 0),
  };
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getGitCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

interface AuthSession {
  userId: string;
  labId: string;
  email: string;
  role: string;
  cookieHeader: string;
  csrfToken: string;
  sessionTokenHash: string;
}

async function loginUser(
  baseUrl: string,
  origin: string,
  email: string,
  password: string,
  userId: string,
  labId: string,
  role: string
): Promise<AuthSession> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Login failed for ${email}: HTTP ${res.status} ${await res.text()}`);
  }
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter((v): v is string => Boolean(v));

  let rawSessionToken = '';
  let csrfToken = '';
  const cookiePairs: string[] = [];
  for (const c of setCookies) {
    const pair = c.split(';')[0] ?? '';
    if (!pair) continue;
    cookiePairs.push(pair);
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = decodeURIComponent(pair.slice(eqIdx + 1).trim());
    if (name === 'lims_session') rawSessionToken = val;
    if (name === 'lims_session_csrf') csrfToken = val;
  }
  if (!rawSessionToken || !csrfToken) {
    throw new Error(`Missing session or CSRF cookie for ${email}`);
  }
  return {
    userId,
    labId,
    email,
    role,
    cookieHeader: cookiePairs.join('; '),
    csrfToken,
    sessionTokenHash: createHash('sha256').update(rawSessionToken).digest('hex'),
  };
}

interface SeededTopology {
  labs: Array<{ id: string; code: string; projectId: string }>;
  labAdmins: AuthSession[];
  researchers: AuthSession[];
  platformAdmin: AuthSession;
}

async function seedBaseTopology(
  env: TestDbEnvironment,
  baseUrl: string,
  origin: string
): Promise<SeededTopology> {
  const password = 'BenchLoad!2026Strong';
  const pwHash = await hashPassword(password);

  const labs: Array<{ id: string; code: string; projectId: string }> = [];
  const labAdminMeta: Array<{ id: string; email: string; labId: string }> = [];
  const researcherMeta: Array<{ id: string; email: string; labId: string }> = [];

  for (const code of ['LAB-A', 'LAB-B', 'LAB-C']) {
    const labRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, is_active) VALUES ($1, $2, 'Tarımsal Biyoteknoloji', true) RETURNING id`,
      [code, `Benchmark ${code}`]
    );
    const labId = labRes.rows[0]!.id;

    const adminEmail = `admin.${code.toLowerCase()}@bench.local`;
    const resEmail = `researcher.${code.toLowerCase()}@bench.local`;

    const adminU = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
       VALUES ($1, $2, $3, true, false) RETURNING id`,
      [adminEmail, `Admin ${code}`, pwHash]
    );
    const resU = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
       VALUES ($1, $2, $3, true, false) RETURNING id`,
      [resEmail, `Researcher ${code}`, pwHash]
    );

    const adminId = adminU.rows[0]!.id;
    const researcherId = resU.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active)
       VALUES ($1, $2, 'lab_admin', true), ($1, $3, 'researcher', true)`,
      [labId, adminId, researcherId]
    );

    const projRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.projects (lab_id, code, title, research_area, status, access_level, lead_researcher_id)
       VALUES ($1, $2, $3, 'Tarımsal Biyoteknoloji', 'active', 'lab_members', $4) RETURNING id`,
      [labId, `PRJ-${code}-01`, `Benchmark Projesi ${code}`, adminId]
    );
    const projectId = projRes.rows[0]!.id;

    // Seed small baseline rows per lab for Scenario 1 reads
    await env.ownerPool.query(
      `INSERT INTO public.samples (
         lab_id, project_id, scope_type, sample_code, name, sample_type, organism_species,
         responsible_researcher_id, status, created_by_user_id, created_at
       )
       SELECT
         $1::uuid,
         $2::uuid,
         'project',
         $3 || '-S0-' || lpad(g::text, 4, '0'),
         'Baseline Numune ' || g,
         'plant_tissue',
         'Triticum aestivum L.',
         $4::uuid,
         'stored',
         $4::uuid,
         now() - (g || ' minutes')::interval
       FROM generate_series(1, 20) AS g`,
      [labId, projectId, code, researcherId]
    );

    await env.ownerPool.query(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, lead_researcher_id,
         experiment_type, design_type, status, created_by_user_id, created_at
       )
       SELECT
         $1::uuid,
         $2::uuid,
         'project',
         $3 || '-E0-' || lpad(g::text, 4, '0'),
         'Baseline Deney ' || g,
         $4::uuid,
         'abiotic_stress',
         'completely_randomized',
         'active',
         $4::uuid,
         now() - (g || ' hours')::interval
       FROM generate_series(1, 5) AS g`,
      [labId, projectId, code, adminId]
    );

    await env.ownerPool.query(
      `INSERT INTO public.scientific_datasets (
         lab_id, dataset_code, title, project_id, scope_type, dataset_type, status, created_by_user_id, created_at
       )
       SELECT
         $1::uuid,
         $3 || '-D0-' || lpad(g::text, 4, '0'),
         'Baseline Veri Seti ' || g,
         $2::uuid,
         'project',
         'phenotyping',
         'finalized',
         $4::uuid,
         now() - (g || ' hours')::interval
       FROM generate_series(1, 3) AS g`,
      [labId, projectId, code, adminId]
    );

    labs.push({ id: labId, code, projectId });
    labAdminMeta.push({ id: adminId, email: adminEmail, labId });
    researcherMeta.push({ id: researcherId, email: resEmail, labId });
  }

  // Platform admin (assigned to LAB-A)
  const platEmail = 'platform.admin@bench.local';
  const platU = await env.ownerPool.query<{ id: string }>(
    `INSERT INTO public.users (email, full_name, password_hash, is_active, is_platform_admin)
     VALUES ($1, 'Platform Yöneticisi', $2, true, true) RETURNING id`,
    [platEmail, pwHash]
  );
  const platId = platU.rows[0]!.id;
  await env.ownerPool.query(
    `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_active)
     VALUES ($1, $2, 'lab_admin', true)`,
    [labs[0]!.id, platId]
  );

  const labAdmins = await Promise.all(
    labAdminMeta.map((u) => loginUser(baseUrl, origin, u.email, password, u.id, u.labId, 'lab_admin'))
  );
  const researchers = await Promise.all(
    researcherMeta.map((u) => loginUser(baseUrl, origin, u.email, password, u.id, u.labId, 'researcher'))
  );
  const platformAdmin = await loginUser(
    baseUrl,
    origin,
    platEmail,
    password,
    platId,
    labs[0]!.id,
    'lab_admin'
  );

  return { labs, labAdmins, researchers, platformAdmin };
}

async function runScenario1(
  env: TestDbEnvironment,
  topology: SeededTopology,
  baseUrl: string,
  origin: string,
  scaleCfg: ScaleConfig
): Promise<BenchReport['scenario1ApiLoad']> {
  const stages: StageReport[] = [];
  let totalRlsLeaks = 0;
  let total5xx = 0;
  let writeSeq = 1;

  for (const concurrency of scaleCfg.concurrencyLevels) {
    const rng = createMulberry32(42 + concurrency);
    const totalRequests = scaleCfg.requestsPerStage;
    const latenciesByEndpoint = new Map<string, number[]>();
    let nextIdx = 0;
    let error4xxCount = 0;
    let error5xxCount = 0;
    let rlsLeakCount = 0;
    let peakPoolWaiting = 0;
    let peakNodeRssMb = process.memoryUsage().rss / (1024 * 1024);

    const elMonitor = monitorEventLoopDelay({ resolution: 10 });
    elMonitor.enable();

    const sampler = setInterval(() => {
      if (env.appPool.waitingCount > peakPoolWaiting) {
        peakPoolWaiting = env.appPool.waitingCount;
      }
      const rssMb = process.memoryUsage().rss / (1024 * 1024);
      if (rssMb > peakNodeRssMb) peakNodeRssMb = rssMb;
    }, 50);
    sampler.unref();

    const tStart = performance.now();

    const recordLatency = (key: string, ms: number) => {
      const arr = latenciesByEndpoint.get(key);
      if (arr) arr.push(ms);
      else latenciesByEndpoint.set(key, [ms]);
    };

    const worker = async () => {
      while (true) {
        const myIdx = nextIdx++;
        if (myIdx >= totalRequests) break;

        const labIdx = myIdx % topology.labs.length;
        const lab = topology.labs[labIdx]!;
        const adminSess = topology.labAdmins[labIdx]!;
        const resSess = topology.researchers[labIdx]!;
        const roll = rng();

        let endpointKey: string;
        const reqStart = performance.now();
        let res: Response;

        if (roll < 0.35) {
          endpointKey = 'GET /api/v1/samples';
          res = await fetch(`${baseUrl}/api/v1/samples?page=1&pageSize=20`, {
            headers: { cookie: resSess.cookieHeader },
          });
        } else if (roll < 0.50) {
          endpointKey = 'GET /api/v1/experiments';
          res = await fetch(`${baseUrl}/api/v1/experiments?page=1&pageSize=20`, {
            headers: { cookie: resSess.cookieHeader },
          });
        } else if (roll < 0.65) {
          endpointKey = 'GET /api/v1/datasets';
          res = await fetch(`${baseUrl}/api/v1/datasets?page=1&pageSize=20`, {
            headers: { cookie: resSess.cookieHeader },
          });
        } else if (roll < 0.75) {
          endpointKey = 'GET /api/v1/admin/audit-logs';
          res = await fetch(`${baseUrl}/api/v1/admin/audit-logs?page=1&pageSize=25`, {
            headers: { cookie: adminSess.cookieHeader },
          });
        } else {
          endpointKey = 'POST /api/v1/samples';
          const seq = writeSeq++;
          res = await fetch(`${baseUrl}/api/v1/samples`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin,
              cookie: resSess.cookieHeader,
              'x-csrf-token': resSess.csrfToken,
            },
            body: JSON.stringify({
              sampleCode: `LD-${lab.code}-C${concurrency}-${String(seq).padStart(5, '0')}`,
              name: `Yük Testi Numune ${seq}`,
              sampleType: 'plant_tissue',
              projectId: lab.projectId,
              organismSpecies: 'Triticum aestivum L.',
              status: 'registered',
            }),
          });
        }

        const elapsedMs = performance.now() - reqStart;
        recordLatency(endpointKey, elapsedMs);

        if (env.appPool.waitingCount > peakPoolWaiting) {
          peakPoolWaiting = env.appPool.waitingCount;
        }

        if (res.status >= 500) {
          error5xxCount += 1;
          await res.text().catch(() => undefined);
          continue;
        }
        if (res.status >= 400) {
          error4xxCount += 1;
          await res.text().catch(() => undefined);
          continue;
        }

        const body = (await res.json()) as {
          items?: Array<{ labId?: string | null }>;
          sample?: { labId?: string };
        };
        if (Array.isArray(body.items)) {
          for (const item of body.items) {
            if (item.labId && item.labId !== lab.id) {
              rlsLeakCount += 1;
            }
          }
        } else if (body.sample && body.sample.labId !== lab.id) {
          rlsLeakCount += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    clearInterval(sampler);
    elMonitor.disable();
    const wallTimeMs = performance.now() - tStart;

    const byEndpoint: Record<string, LatencyStats> = {};
    for (const [k, v] of latenciesByEndpoint.entries()) {
      byEndpoint[k] = computeLatencyStats(v);
    }

    totalRlsLeaks += rlsLeakCount;
    total5xx += error5xxCount;

    stages.push({
      concurrency,
      totalRequests,
      wallTimeMs: round2(wallTimeMs),
      throughputRps: round2((totalRequests / wallTimeMs) * 1000),
      error4xxCount,
      error5xxCount,
      rlsLeakCount,
      peakPoolWaiting,
      peakNodeRssMb: round2(peakNodeRssMb),
      eventLoopDelayP99Ms: round2(elMonitor.percentile(99) / 1e6),
      byEndpoint,
    });
  }

  return {
    rlsLeakCount: totalRlsLeaks,
    error5xxCount: total5xx,
    stages,
  };
}

interface PgPlanNode {
  'Node Type'?: string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: PgPlanNode[];
}

function inspectPlanTree(node: PgPlanNode): {
  hasSeqScan: boolean;
  seqScanRelations: Set<string>;
  usedIndexes: Set<string>;
  sharedHitBlocks: number;
  sharedReadBlocks: number;
} {
  const seqScanRelations = new Set<string>();
  const usedIndexes = new Set<string>();
  let sharedHitBlocks = node['Shared Hit Blocks'] ?? 0;
  let sharedReadBlocks = node['Shared Read Blocks'] ?? 0;

  if (node['Node Type'] === 'Seq Scan') {
    seqScanRelations.add(node['Relation Name'] ?? 'unknown');
  }
  if (node['Index Name']) {
    usedIndexes.add(node['Index Name']);
  }

  for (const child of node.Plans ?? []) {
    const sub = inspectPlanTree(child);
    for (const r of sub.seqScanRelations) seqScanRelations.add(r);
    for (const i of sub.usedIndexes) usedIndexes.add(i);
    sharedHitBlocks += sub.sharedHitBlocks;
    sharedReadBlocks += sub.sharedReadBlocks;
  }

  return {
    hasSeqScan: seqScanRelations.size > 0,
    seqScanRelations,
    usedIndexes,
    sharedHitBlocks,
    sharedReadBlocks,
  };
}

async function runExplainWithSession(
  env: TestDbEnvironment,
  session: AuthSession,
  name: string,
  sql: string,
  values: unknown[]
): Promise<ExplainPlanSummary> {
  return withAuthenticatedDbContext(
    env.appPool,
    {
      sessionTokenHash: session.sessionTokenHash,
      userId: session.userId,
      labId: session.labId,
    },
    async (client) => {
      const res = await client.query<{ 'QUERY PLAN': Array<{ Plan: PgPlanNode; 'Planning Time': number; 'Execution Time': number }> }>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
        values
      );
      const root = res.rows[0]!['QUERY PLAN'][0]!;
      const info = inspectPlanTree(root.Plan);
      return {
        name,
        planningTimeMs: round2(root['Planning Time'] ?? 0),
        executionTimeMs: round2(root['Execution Time'] ?? 0),
        hasSeqScan: info.hasSeqScan,
        seqScanRelations: [...info.seqScanRelations],
        usedIndexes: [...info.usedIndexes],
        sharedHitBlocks: info.sharedHitBlocks,
        sharedReadBlocks: info.sharedReadBlocks,
      };
    }
  );
}

async function runScenario2(
  env: TestDbEnvironment,
  topology: SeededTopology,
  baseUrl: string,
  scaleCfg: ScaleConfig
): Promise<BenchReport['scenario2ScaleAndPlans']> {
  const labCount = topology.labs.length;
  const samplesPerLab = Math.ceil(scaleCfg.samples / labCount);
  const expsPerLab = Math.ceil(scaleCfg.experiments / labCount);
  const datasetsPerLab = Math.ceil(scaleCfg.datasets / labCount);
  const obsPerLab = Math.ceil(scaleCfg.observations / labCount);
  const auditPerLab = Math.ceil(scaleCfg.auditLogs / labCount);
  const jobEventsPerLab = Math.ceil(scaleCfg.jobEvents / labCount);

  for (let i = 0; i < labCount; i++) {
    const lab = topology.labs[i]!;
    const admin = topology.labAdmins[i]!;
    const researcher = topology.researchers[i]!;
    console.error(`[bench:load] Scenario 2: bulk seeding ${lab.code}...`);

    await env.ownerPool.query(
      `INSERT INTO public.samples (
         lab_id, project_id, scope_type, sample_code, name, sample_type, organism_species,
         responsible_researcher_id, status, created_by_user_id, created_at
       )
       SELECT
         $1::uuid,
         $2::uuid,
         'project',
         $3 || '-BLK-' || lpad(g::text, 6, '0'),
         'Ölçek Numunesi ' || g,
         CASE WHEN g % 3 = 0 THEN 'dna_extract' WHEN g % 3 = 1 THEN 'plant_tissue' ELSE 'seed' END,
         'Triticum aestivum L.',
         $4::uuid,
         CASE WHEN g % 4 = 0 THEN 'in_analysis' ELSE 'stored' END,
         $4::uuid,
         now() - (g || ' seconds')::interval
       FROM generate_series(1, $5::int) AS g`,
      [lab.id, lab.projectId, lab.code, researcher.userId, samplesPerLab]
    );

    await env.ownerPool.query(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, lead_researcher_id,
         experiment_type, design_type, status, created_by_user_id, created_at
       )
       SELECT
         $1::uuid,
         $2::uuid,
         'project',
         $3 || '-EXP-' || lpad(g::text, 6, '0'),
         'Ölçek Deneyi ' || g,
         $4::uuid,
         'abiotic_stress',
         'completely_randomized',
         CASE WHEN g % 2 = 0 THEN 'active' ELSE 'completed' END,
         $4::uuid,
         now() - (g || ' minutes')::interval
       FROM generate_series(1, $5::int) AS g`,
      [lab.id, lab.projectId, lab.code, admin.userId, expsPerLab]
    );

    const dsRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.scientific_datasets (
         lab_id, dataset_code, title, project_id, scope_type, dataset_type, status, created_by_user_id, created_at
       )
       SELECT
         $1::uuid,
         $3 || '-DS-' || lpad(g::text, 6, '0'),
         'Ölçek Veri Seti ' || g,
         $2::uuid,
         'project',
         'phenotyping',
         CASE WHEN g % 2 = 0 THEN 'finalized' ELSE 'draft' END,
         $4::uuid,
         now() - (g || ' minutes')::interval
       FROM generate_series(1, $5::int) AS g
       RETURNING id`,
      [lab.id, lab.projectId, lab.code, admin.userId, datasetsPerLab]
    );

    const firstDsId = dsRes.rows[0]!.id;
    await env.ownerPool.query(
      `INSERT INTO public.dataset_observations (
         lab_id, dataset_id, observation_code, observed_at, observed_by_user_id, is_archived
       )
       SELECT
         $1::uuid,
         $2::uuid,
         'OBS-' || lpad(g::text, 6, '0'),
         now() - (g || ' seconds')::interval,
         $3::uuid,
         false
       FROM generate_series(1, $4::int) AS g`,
      [lab.id, firstDsId, researcher.userId, obsPerLab]
    );

    await env.ownerPool.query(
      `INSERT INTO public.audit_logs (
         lab_id, actor_user_id, event_type, entity_type, entity_id, metadata, created_at
       )
       SELECT
         $1::uuid,
         $2::uuid,
         CASE WHEN g % 3 = 0 THEN 'sample.created' WHEN g % 3 = 1 THEN 'experiment.updated' ELSE 'dataset.viewed' END,
         CASE WHEN g % 3 = 0 THEN 'sample' WHEN g % 3 = 1 THEN 'experiment' ELSE 'dataset' END,
         'ent-' || g::text,
         '{}'::jsonb,
         now() - (g || ' seconds')::interval
       FROM generate_series(1, $3::int) AS g`,
      [lab.id, admin.userId, auditPerLab]
    );

    const jobRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.background_jobs (
         lab_id, created_by_user_id, job_type, status, completed_at, created_at
       ) VALUES ($1::uuid, $2::uuid, 'csv_export', 'completed', now(), now()) RETURNING id`,
      [lab.id, admin.userId]
    );
    const jobId = jobRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.background_job_events (
         job_id, lab_id, event_type, previous_status, new_status, attempt_number, message, actor_user_id, created_at
       )
       SELECT
         $1::uuid,
         $2::uuid,
         'progress',
         'running',
         'running',
         1,
         'Adım ' || g,
         $3::uuid,
         now() - (g || ' seconds')::interval
       FROM generate_series(1, $4::int) AS g`,
      [jobId, lab.id, admin.userId, jobEventsPerLab]
    );
  }

  console.error('[bench:load] Scenario 2: running ANALYZE and measuring disk...');
  await env.ownerPool.query('ANALYZE');

  // Disk usage measurement
  const dbSizeRes = await env.ownerPool.query<{ db_bytes: string }>(
    `SELECT pg_database_size(current_database())::text AS db_bytes`
  );
  const databaseTotalMb = round2(Number(dbSizeRes.rows[0]?.db_bytes ?? '0') / (1024 * 1024));

  const targetTables = [
    'samples',
    'experiments',
    'scientific_datasets',
    'dataset_observations',
    'audit_logs',
    'background_job_events',
  ];
  const tablesDiskMb: Record<string, number> = {};
  for (const tbl of targetTables) {
    const tRes = await env.ownerPool.query<{ bytes: string }>(
      `SELECT pg_total_relation_size($1::regclass)::text AS bytes`,
      [`public.${tbl}`]
    );
    tablesDiskMb[tbl] = round2(Number(tRes.rows[0]?.bytes ?? '0') / (1024 * 1024));
  }

  // Exact row counts
  const countsRes = await env.ownerPool.query<{
    samples: number;
    experiments: number;
    datasets: number;
    observations: number;
    audit_logs: number;
    job_events: number;
  }>(`
    SELECT
      (SELECT count(*)::int FROM public.samples) AS samples,
      (SELECT count(*)::int FROM public.experiments) AS experiments,
      (SELECT count(*)::int FROM public.scientific_datasets) AS datasets,
      (SELECT count(*)::int FROM public.dataset_observations) AS observations,
      (SELECT count(*)::int FROM public.audit_logs) AS audit_logs,
      (SELECT count(*)::int FROM public.background_job_events) AS job_events
  `);
  const counts = countsRes.rows[0]!;

  // EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) under real lims_app RLS
  const labA = topology.labs[0]!;
  const labAAdmin = topology.labAdmins[0]!;
  const labAResearcher = topology.researchers[0]!;
  const platAdmin = topology.platformAdmin;

  console.error('[bench:load] Scenario 2: running EXPLAIN (ANALYZE, BUFFERS)...');
  const explainPlans: ExplainPlanSummary[] = [
    await runExplainWithSession(
      env,
      labAResearcher,
      'samples_page1',
      `SELECT s.id, s.sample_code, s.created_at
       FROM public.samples s
       WHERE s.lab_id = $1 AND s.lab_id = public.app_current_lab_id()
       ORDER BY s.created_at DESC NULLS LAST, s.sample_code ASC
       LIMIT 20 OFFSET 0`,
      [labA.id]
    ),
    await runExplainWithSession(
      env,
      labAResearcher,
      `samples_offset_${scaleCfg.deepOffsetSamples}`,
      `SELECT s.id, s.sample_code, s.created_at
       FROM public.samples s
       WHERE s.lab_id = $1 AND s.lab_id = public.app_current_lab_id()
       ORDER BY s.created_at DESC NULLS LAST, s.sample_code ASC
       LIMIT 20 OFFSET $2`,
      [labA.id, scaleCfg.deepOffsetSamples]
    ),
    await runExplainWithSession(
      env,
      labAResearcher,
      'experiments_default_sort',
      `SELECT e.id, e.experiment_code, e.created_at
       FROM public.experiments e
       WHERE e.lab_id = $1 AND e.lab_id = public.app_current_lab_id()
       ORDER BY e.created_at DESC NULLS LAST, e.experiment_code ASC
       LIMIT 20 OFFSET 0`,
      [labA.id]
    ),
    await runExplainWithSession(
      env,
      labAResearcher,
      'scientific_datasets_default_sort',
      `SELECT d.id, d.dataset_code, d.created_at
       FROM public.scientific_datasets d
       WHERE d.lab_id = $1
       ORDER BY d.created_at DESC
       LIMIT 20 OFFSET 0`,
      [labA.id]
    ),
    await runExplainWithSession(
      env,
      labAAdmin,
      'audit_logs_lab_admin_page1',
      `SELECT al.id, al.event_type, al.created_at
       FROM public.audit_logs al
       ORDER BY al.created_at DESC
       LIMIT 25 OFFSET 0`,
      []
    ),
    await runExplainWithSession(
      env,
      platAdmin,
      'audit_logs_platform_admin_page1',
      `SELECT al.id, al.event_type, al.created_at
       FROM public.audit_logs al
       ORDER BY al.created_at DESC
       LIMIT 25 OFFSET 0`,
      []
    ),
    await runExplainWithSession(
      env,
      platAdmin,
      `audit_logs_platform_admin_offset_${scaleCfg.deepOffsetAudit}`,
      `SELECT al.id, al.event_type, al.created_at
       FROM public.audit_logs al
       ORDER BY al.created_at DESC
       LIMIT 25 OFFSET $1`,
      [scaleCfg.deepOffsetAudit]
    ),
    await runExplainWithSession(
      env,
      labAAdmin,
      'background_job_events_general',
      `SELECT e.id, e.job_id, e.created_at
       FROM public.background_job_events e
       ORDER BY e.created_at DESC
       LIMIT 200`,
      []
    ),
  ];

  // Measure HTTP p50/p95/p99 on the large dataset
  const deepSamplePage = Math.floor(scaleCfg.deepOffsetSamples / 20) + 1;
  const httpTargets: Array<{ key: string; url: string; session: AuthSession }> = [
    { key: 'GET /samples (page 1)', url: `${baseUrl}/api/v1/samples?page=1&pageSize=20`, session: labAResearcher },
    { key: `GET /samples (page ${deepSamplePage})`, url: `${baseUrl}/api/v1/samples?page=${deepSamplePage}&pageSize=20`, session: labAResearcher },
    { key: 'GET /experiments (page 1)', url: `${baseUrl}/api/v1/experiments?page=1&pageSize=20`, session: labAResearcher },
    { key: 'GET /datasets (page 1)', url: `${baseUrl}/api/v1/datasets?page=1&pageSize=20`, session: labAResearcher },
    { key: 'GET /admin/audit-logs (lab_admin)', url: `${baseUrl}/api/v1/admin/audit-logs?page=1&pageSize=25`, session: labAAdmin },
    { key: 'GET /admin/audit-logs (platform_admin)', url: `${baseUrl}/api/v1/admin/audit-logs?page=1&pageSize=25`, session: platAdmin },
    { key: 'GET /ops/job-events', url: `${baseUrl}/api/v1/ops/job-events`, session: labAAdmin },
  ];

  const httpLatencyMs: Record<string, LatencyStats> = {};
  for (const target of httpTargets) {
    console.error(`[bench:load] Scenario 2 HTTP: ${target.key} (${scaleCfg.httpIterations}x)...`);
    const times: number[] = [];
    for (let k = 0; k < scaleCfg.httpIterations; k++) {
      const t0 = performance.now();
      const res = await fetch(target.url, { headers: { cookie: target.session.cookieHeader } });
      await res.text();
      if (!res.ok) {
        throw new Error(`Scenario 2 HTTP check failed for ${target.key}: HTTP ${res.status}`);
      }
      times.push(performance.now() - t0);
    }
    httpLatencyMs[target.key] = computeLatencyStats(times);
  }

  return {
    rowCounts: {
      samples: counts.samples,
      experiments: counts.experiments,
      datasets: counts.datasets,
      observations: counts.observations,
      auditLogs: counts.audit_logs,
      jobEvents: counts.job_events,
    },
    diskUsageMb: {
      databaseTotalMb,
      tables: tablesDiskMb,
    },
    explainPlans,
    httpLatencyMs,
  };
}

function renderMarkdown(report: BenchReport): string {
  const lines: string[] = [];
  lines.push(`# Agro-Biotech LIMS — Yük ve Performans Benchmark Raporu (${report.scale})`);
  lines.push('');
  lines.push(`- **Ölçüm Tarihi:** \`${report.measuredAt}\``);
  lines.push(`- **Git Commit:** \`${report.environment.gitCommit}\``);
  lines.push(
    `- **Donanım / OS:** ${report.environment.cpu.model} (${report.environment.cpu.cores} çekirdek), ${report.environment.ramTotalGb} GB RAM, \`${report.environment.os.platform}/${report.environment.os.arch}\` (${report.environment.os.release})`
  );
  lines.push(
    `- **Çalışma Zamanları:** Node \`${report.environment.nodeVersion}\`, PostgreSQL \`${report.environment.postgresVersion}\`, API DB Pool \`max=${report.environment.appPoolMax}\``
  );
  lines.push('');

  lines.push('## Senaryo 1 — Çoklu Laboratuvar RLS Altında Eşzamanlı API Yükü');
  lines.push(`- **RLS Kaçak Sayısı:** \`${report.scenario1ApiLoad.rlsLeakCount}\` | **HTTP 5xx:** \`${report.scenario1ApiLoad.error5xxCount}\``);
  lines.push('');
  lines.push('| Eşzamanlılık | İstek | Throughput (req/s) | 4xx | 5xx | RLS Kaçak | Tepe Pool Wait | Tepe Node RSS (MB) | Event Loop p99 (ms) |');
  lines.push('| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const s of report.scenario1ApiLoad.stages) {
    lines.push(
      `| ${s.concurrency} | ${s.totalRequests} | ${s.throughputRps} | ${s.error4xxCount} | ${s.error5xxCount} | ${s.rlsLeakCount} | ${s.peakPoolWaiting} | ${s.peakNodeRssMb} | ${s.eventLoopDelayP99Ms} |`
    );
  }
  lines.push('');
  for (const s of report.scenario1ApiLoad.stages) {
    lines.push(`### Endpoint Gecikmeleri (concurrency=${s.concurrency})`);
    lines.push('| Endpoint | İstek | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
    for (const [ep, st] of Object.entries(s.byEndpoint)) {
      lines.push(`| \`${ep}\` | ${st.count} | ${st.p50Ms} | ${st.p95Ms} | ${st.p99Ms} | ${st.maxMs} |`);
    }
    lines.push('');
  }

  lines.push('## Senaryo 2 — Büyük Veri Hacmi, Disk Büyümesi ve `EXPLAIN (ANALYZE, BUFFERS)`');
  const rc = report.scenario2ScaleAndPlans.rowCounts;
  lines.push(
    `- **Satır Hacmi:** \`samples=${rc.samples}\`, \`experiments=${rc.experiments}\`, \`datasets=${rc.datasets}\`, \`observations=${rc.observations}\`, \`audit_logs=${rc.auditLogs}\`, \`job_events=${rc.jobEvents}\``
  );
  lines.push(`- **Toplam DB Boyutu:** \`${report.scenario2ScaleAndPlans.diskUsageMb.databaseTotalMb} MB\``);
  lines.push(
    `- **Tablo Boyutları (MB):** ${Object.entries(report.scenario2ScaleAndPlans.diskUsageMb.tables)
      .map(([k, v]) => `\`${k}=${v}\``)
      .join(', ')}`
  );
  lines.push('');
  lines.push('| Sorgu Planı | Execution (ms) | Seq Scan? | Kullanılan İndeksler | Hit / Read Blok |');
  lines.push('| :--- | ---: | :---: | :--- | ---: |');
  for (const p of report.scenario2ScaleAndPlans.explainPlans) {
    lines.push(
      `| \`${p.name}\` | ${p.executionTimeMs} | ${p.hasSeqScan ? `EVET (${p.seqScanRelations.join(', ')})` : 'Hayır'} | ${p.usedIndexes.join(', ') || '—'} | ${p.sharedHitBlocks} / ${p.sharedReadBlocks} |`
    );
  }
  lines.push('');
  lines.push('| Büyük Hacim HTTP Uç Noktası | p50 (ms) | p95 (ms) | p99 (ms) |');
  lines.push('| :--- | ---: | ---: | ---: |');
  for (const [ep, st] of Object.entries(report.scenario2ScaleAndPlans.httpLatencyMs)) {
    lines.push(`| \`${ep}\` | ${st.p50Ms} | ${st.p95Ms} | ${st.p99Ms} |`);
  }
  lines.push('');

  return lines.join('\n') + '\n';
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const scaleCfg = SCALE_CONFIGS[args.scale];
  const appPoolMax = 10;

  let env: TestDbEnvironment | null = null;
  let app: Awaited<ReturnType<typeof buildApp>> | null = null;

  try {
    console.error(`[bench:load] Bootstrapping ephemeral embedded-postgres (scale=${args.scale})...`);
    env = await setupTestDatabase({ appPoolMax });
    const origin = 'http://127.0.0.1:5173';
    app = await buildApp({ config: env.config, pool: env.appPool });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const baseUrl = address.replace(/\/$/, '');

    console.error('[bench:load] Seeding multi-lab topology...');
    const topology = await seedBaseTopology(env, baseUrl, origin);
    console.error('[bench:load] Running Scenario 1 (concurrent multi-lab API load)...');
    const scenario1ApiLoad = await runScenario1(env, topology, baseUrl, origin, scaleCfg);
    console.error('[bench:load] Running Scenario 2 (large-scale seed, disk, EXPLAIN ANALYZE, HTTP)...');
    const scenario2ScaleAndPlans = await runScenario2(env, topology, baseUrl, scaleCfg);
    console.error('[bench:load] All scenarios completed.');

    const cpus = os.cpus();
    const report: BenchReport = {
      schemaVersion: '1.0',
      measuredAt: new Date().toISOString(),
      scale: args.scale,
      environment: {
        gitCommit: getGitCommit(),
        os: { platform: os.platform(), arch: os.arch(), release: os.release() },
        cpu: { model: cpus[0]?.model ?? 'unknown', cores: cpus.length },
        ramTotalGb: round2(os.totalmem() / (1024 ** 3)),
        nodeVersion: process.version,
        postgresVersion: env.cluster.serverVersion,
        appPoolMax,
      },
      scenario1ApiLoad,
      scenario2ScaleAndPlans,
    };

    const markdown = renderMarkdown(report);
    if (args.outJson) {
      await fs.writeFile(args.outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    if (args.outMd) {
      await fs.writeFile(args.outMd, markdown, 'utf8');
    }

    process.stdout.write(markdown);
    process.stdout.write('\n--- BENCH_JSON_BEGIN ---\n');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    process.stdout.write('--- BENCH_JSON_END ---\n');

    if (scenario1ApiLoad.rlsLeakCount > 0 || scenario1ApiLoad.error5xxCount > 0) {
      console.error(
        `[bench:load] FAILED: rlsLeakCount=${scenario1ApiLoad.rlsLeakCount}, error5xxCount=${scenario1ApiLoad.error5xxCount}`
      );
      process.exitCode = 1;
    }
  } finally {
    if (app) {
      await app.close().catch(() => undefined);
    }
    if (env) {
      await env.teardown().catch(() => undefined);
    }
  }
}

main().catch((err) => {
  console.error('[bench:load] Fatal error:', err);
  process.exit(1);
});
