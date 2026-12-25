import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PoolClient } from 'pg';
import { loadConfig } from '../src/config/env.js';
import { withTransaction } from '../src/db/context.js';
import { createDbPool, type DbPool } from '../src/db/pool.js';
import { hashPassword } from '../src/security/password.js';

export const DEMO_LAB_CODES = {
  biotech: 'DEMO-BIOTECH-01',
  breeding: 'DEMO-BREED-02',
} as const;

export const DEMO_USER_EMAILS = {
  platformAdmin: 'admin.pilot@demo.agrolims.local',
  pi: 'pi.pilot@demo.agrolims.local',
  researcher: 'researcher.pilot@demo.agrolims.local',
  lab2Admin: 'marmara.admin@demo.agrolims.local',
} as const;

export const DEMO_PROJECT_CODES = {
  cornDrought: 'DEMO-PRJ-CORN-01',
  haploidRestricted: 'DEMO-PRJ-HAPLOID-02',
  marmaraBreeding: 'DEMO-PRJ-BREED-01',
} as const;

export const DEMO_DATASET_CODES = {
  anova: 'DEMO-DS-ANOVA-01',
  pca: 'DEMO-DS-PCA-02',
} as const;

export const DEMO_ANALYSIS_CODES = {
  anova: 'DEMO-ANL-ANOVA-01',
  pca: 'DEMO-ANL-PCA-02',
} as const;

const DEFAULT_DEMO_PASSWORD = 'PilotDemo!2026#Agro';

export interface SeedDemoOptions {
  nodeEnv?: string;
  allowDemoSeed?: boolean;
  appendToExisting?: boolean;
  demoPassword?: string;
}

export interface SeedDemoResult {
  labs: {
    biotechLabId: string;
    breedingLabId: string;
  };
  users: {
    platformAdminId: string;
    piId: string;
    researcherId: string;
    lab2AdminId: string;
    emails: typeof DEMO_USER_EMAILS;
    demoPassword: string;
  };
  projects: {
    cornDroughtId: string;
    haploidRestrictedId: string;
    marmaraBreedingId: string;
  };
  activities: {
    stressActivityId: string;
    haploidActivityId: string;
    breedingActivityId: string;
  };
  counts: {
    samplesSeeded: number;
    experimentsSeeded: number;
    datasetsSeeded: number;
    anovaObservations: number;
    pcaObservations: number;
  };
}

export class DemoSeedGuardError extends Error {
  readonly code: 'DEMO_SEED_BLOCKED_IN_PRODUCTION' | 'EXISTING_NON_DEMO_DATA_DETECTED';

  constructor(
    code: 'DEMO_SEED_BLOCKED_IN_PRODUCTION' | 'EXISTING_NON_DEMO_DATA_DETECTED',
    message: string
  ) {
    super(message);
    this.name = 'DemoSeedGuardError';
    this.code = code;
  }
}

interface DemoSampleSpec {
  labKey: 'biotech' | 'breeding';
  projectKey: 'cornDrought' | 'haploidRestricted' | 'marmaraBreeding';
  sampleCode: string;
  name: string;
  sampleType: 'seed' | 'plant_tissue' | 'tissue_culture' | 'dna_extract' | 'rna_extract';
  source: string;
  organismSpecies: string;
  genotypeCultivar: string;
  materialType: string;
  collectionDate: string;
  status: 'registered' | 'in_analysis' | 'stored' | 'depleted';
  storageCondition: string;
  storageLocation: string;
  description: string;
  metadata: Record<string, string | number | boolean>;
}

function buildDemoSamples(): DemoSampleSpec[] {
  const genotypes = ['TRK-MZ-01', 'TRK-MZ-02', 'TRK-MZ-03'] as const;
  const doses = ['0% PEG', '10% PEG', '20% PEG'] as const;
  const statuses: Array<'registered' | 'in_analysis' | 'stored' | 'depleted'> = [
    'in_analysis',
    'stored',
    'registered',
    'depleted',
  ];
  const samples: DemoSampleSpec[] = [];

  // 16 samples in Lab 1 / Project 1 (Mısır Kuraklık Toleransı ve Sentetik Tohum Optimizasyonu)
  for (let i = 0; i < 16; i += 1) {
    const idx = String(i + 1).padStart(3, '0');
    const genotype = genotypes[i % genotypes.length]!;
    const dose = doses[i % doses.length]!;
    const storageDays = i % 3 === 0 ? 0 : i % 3 === 1 ? 30 : 90;
    const isSyntheticSeed = i >= 9;
    samples.push({
      labKey: 'biotech',
      projectKey: 'cornDrought',
      sampleCode: `DEMO-SMP-MZ-${idx}`,
      name: isSyntheticSeed
        ? `${genotype} Sentetik Tohum Lotu (${storageDays} gün depolama)`
        : `${genotype} Kuraklık Stresi Fide Dokusu (${dose})`,
      sampleType: isSyntheticSeed ? 'seed' : i % 2 === 0 ? 'plant_tissue' : 'rna_extract',
      source: isSyntheticSeed
        ? `Kapsülleme Birimi S-02 / ${storageDays} Gün Depolama Serisi`
        : `İklimlendirme Kabini K-01 / ${dose} PEG-6000`,
      organismSpecies: 'Zea mays L. (Mısır)',
      genotypeCultivar: genotype,
      materialType: isSyntheticSeed ? 'Aljinat kapsüllü somatik embriyo' : '14 günlük fide kök ve yaprak dokusu',
      collectionDate: `2026-03-${String((i % 20) + 5).padStart(2, '0')}`,
      status: statuses[i % statuses.length]!,
      storageCondition: isSyntheticSeed ? '+4°C / %35 Bağıl Nem' : '-80°C Ultra Derin Dondurucu',
      storageLocation: isSyntheticSeed
        ? `DEMO-COOL-01 / Raf-${(i % 3) + 1} / Kutu-S${idx}`
        : `DEMO-UFD-01 / Raf-${(i % 4) + 1} / Kutu-M${idx}`,
      description: isSyntheticSeed
        ? `Sentetik tohum depolama canlılık ve biyokimyasal profil ölçümü için ayrılmış pilot numune.`
        : `PEG-6000 kuraklık stresi altında kök uzunluğu ve çimlenme oranları ölçülen pilot numune.`,
      metadata: {
        pilotPack: true,
        genotype,
        stressDose: dose,
        storageDays,
        replicateGroup: `R${(i % 4) + 1}`,
      },
    });
  }

  // 4 samples in Lab 1 / Project 2 (Restricted: Doku Kültürü Haploid İndüksiyon Protokolü)
  for (let i = 0; i < 4; i += 1) {
    const idx = String(i + 1).padStart(3, '0');
    samples.push({
      labKey: 'biotech',
      projectKey: 'haploidRestricted',
      sampleCode: `DEMO-SMP-HAP-${idx}`,
      name: `TRK-HAP-0${i + 1} Anther Kültürü Mikrospor Kallusu`,
      sampleType: i % 2 === 0 ? 'tissue_culture' : 'dna_extract',
      source: `Steril Doku Kültürü Odası TK-04 / Soğuk Ön Uygulama ${i < 2 ? '7 Gün' : '14 Gün'}`,
      organismSpecies: 'Zea mays L. (Haploid İndüksiyon Hattı)',
      genotypeCultivar: `TRK-HAP-0${i + 1}`,
      materialType: i % 2 === 0 ? 'Mikrospor kaynaklı embriyojenik kallus' : 'Ploidi doğrulama genomik DNA',
      collectionDate: `2026-04-0${i + 2}`,
      status: i % 2 === 0 ? 'in_analysis' : 'stored',
      storageCondition: i % 2 === 0 ? '+25°C Karanlık İnkübatör' : '-20°C Moleküler Dondurucu',
      storageLocation: `DEMO-RESTRICTED-01 / Tepsi-${i + 1}`,
      description: 'Kısıtlı erişimli haploid indüksiyon protokolüne ait fikri mülkiyet kapsamındaki pilot numune.',
      metadata: {
        pilotPack: true,
        coldPretreatmentDays: i < 2 ? 7 : 14,
        ploidyChecked: i % 2 === 1,
      },
    });
  }

  // 4 samples in Lab 2 / Project 1 (Marmara Moleküler Islah Birimi — cross-lab isolation)
  for (let i = 0; i < 4; i += 1) {
    const idx = String(i + 1).padStart(3, '0');
    samples.push({
      labKey: 'breeding',
      projectKey: 'marmaraBreeding',
      sampleCode: `DEMO-SMP-MRM-${idx}`,
      name: `MRM-WHT-1${i + 1} Kışlık Buğday SSR Genotipleme DNA`,
      sampleType: i % 2 === 0 ? 'dna_extract' : 'seed',
      source: `Marmara Islah İstasyonu Parsel P-0${i + 1}`,
      organismSpecies: 'Triticum aestivum L. (Kışlık Buğday)',
      genotypeCultivar: `MRM-WHT-1${i + 1}`,
      materialType: i % 2 === 0 ? 'CTAB yaprak genomik DNA' : 'F4 elit kendileme tohumu',
      collectionDate: `2026-03-1${i + 1}`,
      status: i % 2 === 0 ? 'in_analysis' : 'stored',
      storageCondition: i % 2 === 0 ? '-20°C Arşiv Dondurucu' : '+4°C Tohum Deposu',
      storageLocation: `MRM-FRZ-01 / Kutu-${idx}`,
      description: 'Marmara Moleküler Islah Birimi çapraz laboratuvar izolasyon doğrulama numunesi.',
      metadata: {
        pilotPack: true,
        breedingCycle: 'F4',
        markerPanel: 'SSR-24',
      },
    });
  }

  return samples;
}

async function ensureExperimentGroup(
  client: PoolClient,
  params: {
    experimentId: string;
    labId: string;
    groupCode: string;
    name: string;
    groupType: 'control' | 'treatment';
    treatmentName: string;
    treatmentDose: number;
    treatmentUnit: string;
    experimentalUnit: string;
    replicateCount: number;
    description: string;
    displayOrder: number;
    createdByUserId: string;
  }
): Promise<string> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.experiment_groups
     WHERE experiment_id = $1 AND lab_id = $2 AND upper(group_code) = upper($3) AND is_active = true
     LIMIT 1`,
    [params.experimentId, params.labId, params.groupCode]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.experiment_groups (
       experiment_id, lab_id, group_code, name, group_type,
       treatment_name, treatment_dose, treatment_unit, experimental_unit,
       replicate_count, description, display_order, created_by_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      params.experimentId,
      params.labId,
      params.groupCode,
      params.name,
      params.groupType,
      params.treatmentName,
      params.treatmentDose,
      params.treatmentUnit,
      params.experimentalUnit,
      params.replicateCount,
      params.description,
      params.displayOrder,
      params.createdByUserId,
    ]
  );
  return inserted.rows[0]!.id;
}

async function ensureExperimentReplicate(
  client: PoolClient,
  params: {
    experimentId: string;
    groupId: string;
    labId: string;
    replicateNumber: number;
    replicateCode: string;
    experimentalUnitLabel: string;
    status: 'planned' | 'in_progress' | 'completed';
    createdByUserId: string;
  }
): Promise<string> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.experiment_replicates
     WHERE experiment_id = $1 AND group_id = $2 AND replicate_number = $3 AND is_active = true
     LIMIT 1`,
    [params.experimentId, params.groupId, params.replicateNumber]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.experiment_replicates (
       experiment_id, group_id, lab_id, replicate_number, replicate_code,
       experimental_unit_label, status, created_by_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      params.experimentId,
      params.groupId,
      params.labId,
      params.replicateNumber,
      params.replicateCode,
      params.experimentalUnitLabel,
      params.status,
      params.createdByUserId,
    ]
  );
  return inserted.rows[0]!.id;
}

async function ensureExperimentSampleLink(
  client: PoolClient,
  params: {
    experimentId: string;
    sampleId: string;
    labId: string;
    groupId: string;
    usageRole: 'source_material' | 'treatment_sample' | 'replicate_sample';
    notes: string;
    linkedByUserId: string;
  }
): Promise<void> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.experiment_samples
     WHERE experiment_id = $1 AND sample_id = $2 AND is_active = true
     LIMIT 1`,
    [params.experimentId, params.sampleId]
  );
  if (existing.rows[0]) return;

  await client.query(
    `INSERT INTO public.experiment_samples (
       experiment_id, sample_id, lab_id, group_id, usage_role, notes, is_active, linked_by_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
    [
      params.experimentId,
      params.sampleId,
      params.labId,
      params.groupId,
      params.usageRole,
      params.notes,
      params.linkedByUserId,
    ]
  );
}

async function ensureActivityMembership(
  client: PoolClient,
  params: {
    activityId: string;
    labId: string;
    userId: string;
    role: 'activity_lead' | 'contributor' | 'viewer';
    grantedByUserId: string;
  }
): Promise<void> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.laboratory_activity_memberships
     WHERE activity_id = $1 AND user_id = $2 AND revoked_at IS NULL
     LIMIT 1`,
    [params.activityId, params.userId]
  );
  if (existing.rows[0]) return;

  await client.query(
    `INSERT INTO public.laboratory_activity_memberships (
       activity_id, lab_id, user_id, role, granted_by_user_id
     ) VALUES ($1, $2, $3, $4, $5)`,
    [params.activityId, params.labId, params.userId, params.role, params.grantedByUserId]
  );
}

/**
 * Deterministic, idempotent enterprise pilot / demo seed pack.
 *
 * Safety guarantees:
 * - Refuses to run when NODE_ENV === 'production' unless `allowDemoSeed: true`.
 * - Never deletes or truncates existing records.
 * - Refuses to run if non-demo labs or users exist unless `appendToExisting: true`.
 * - Completely idempotent on repeated executions on the same database.
 */
export async function seedDemoEnvironment(
  pools: { ownerPool: DbPool; appPool: DbPool },
  options?: SeedDemoOptions
): Promise<SeedDemoResult> {
  const effectiveNodeEnv = (options?.nodeEnv ?? process.env.NODE_ENV ?? 'development').trim().toLowerCase();
  if (effectiveNodeEnv === 'production' && !options?.allowDemoSeed) {
    throw new DemoSeedGuardError(
      'DEMO_SEED_BLOCKED_IN_PRODUCTION',
      'Güvenlik kilidi: NODE_ENV=production ortamında demo verisi yüklenemez. Yalnızca açık pilot kurulumunda --allow-demo-seed bayrağı ile çalıştırılabilir.'
    );
  }

  // Non-demo data safety check (never delete/overwrite production data)
  const demoLabCodeList = Object.values(DEMO_LAB_CODES);
  const demoUserEmailList = Object.values(DEMO_USER_EMAILS);
  const existingCheck = await pools.ownerPool.query<{
    non_demo_labs: number;
    non_demo_users: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM public.labs WHERE code <> ALL($1::text[])) AS non_demo_labs,
       (SELECT count(*)::int FROM public.users WHERE lower(email) <> ALL($2::text[])) AS non_demo_users`,
    [demoLabCodeList, demoUserEmailList]
  );
  const nonDemoLabs = existingCheck.rows[0]?.non_demo_labs ?? 0;
  const nonDemoUsers = existingCheck.rows[0]?.non_demo_users ?? 0;

  if ((nonDemoLabs > 0 || nonDemoUsers > 0) && !options?.appendToExisting) {
    throw new DemoSeedGuardError(
      'EXISTING_NON_DEMO_DATA_DETECTED',
      `Veritabanında demo dışı mevcut kayıt tespit edildi (${nonDemoLabs} laboratuvar, ${nonDemoUsers} kullanıcı). Mevcut verileri korumak için işlem durduruldu; mevcut verilerin yanına eklemek için --append-to-existing bayrağını açıkça verin.`
    );
  }

  const demoPassword = options?.demoPassword ?? process.env.DEMO_SEED_PASSWORD ?? DEFAULT_DEMO_PASSWORD;
  const passwordHash = await hashPassword(demoPassword);

  const dbSeed = await withTransaction(pools.ownerPool, async (client) => {
    // 1. Two Labs (multi-lab isolation demonstration)
    const biotechLabRes = await client.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, description, is_active)
       VALUES (
         $1,
         'Trakya Bitki Biyoteknolojisi Pilot Laboratuvarı',
         'Tarımsal Biyoteknoloji ve Doku Kültürü Bölümü',
         'Kuraklık toleransı, sentetik tohum optimizasyonu ve haploid indüksiyon pilot araştırma birimi.',
         true
       )
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             department = EXCLUDED.department,
             description = EXCLUDED.description,
             is_active = true
       RETURNING id`,
      [DEMO_LAB_CODES.biotech]
    );
    const biotechLabId = biotechLabRes.rows[0]!.id;

    const breedingLabRes = await client.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, description, is_active)
       VALUES (
         $1,
         'Marmara Moleküler Islah Birimi',
         'Bitki Genetiği ve Moleküler Islah Bölümü',
         'Çapraz laboratuvar RLS izolasyonu doğrulaması için ayrılmış ikinci kurumsal ıslah birimi.',
         true
       )
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             department = EXCLUDED.department,
             description = EXCLUDED.description,
             is_active = true
       RETURNING id`,
      [DEMO_LAB_CODES.breeding]
    );
    const breedingLabId = breedingLabRes.rows[0]!.id;

    // 2. Demo Users (real scrypt hash via security/password.ts)
    const adminUserRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
       VALUES ($1, 'Dr. Hakan Yıldız', 'Platform ve Pilot Laboratuvar Yöneticisi', $2, true, true)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash,
             is_active = true,
             is_platform_admin = true
       RETURNING id`,
      [DEMO_USER_EMAILS.platformAdmin, passwordHash]
    );
    const platformAdminId = adminUserRes.rows[0]!.id;

    const piUserRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
       VALUES ($1, 'Prof. Dr. Zeynep Arslan', 'Baş Araştırmacı (PI)', $2, true, false)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash,
             is_active = true
       RETURNING id`,
      [DEMO_USER_EMAILS.pi, passwordHash]
    );
    const piId = piUserRes.rows[0]!.id;

    const researcherUserRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
       VALUES ($1, 'Mert Çelik', 'Biyoteknoloji Araştırmacısı', $2, true, false)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash,
             is_active = true
       RETURNING id`,
      [DEMO_USER_EMAILS.researcher, passwordHash]
    );
    const researcherId = researcherUserRes.rows[0]!.id;

    const lab2AdminRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
       VALUES ($1, 'Doç. Dr. Derya Kılıç', 'Marmara Islah Birimi Yöneticisi', $2, true, false)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash,
             is_active = true
       RETURNING id`,
      [DEMO_USER_EMAILS.lab2Admin, passwordHash]
    );
    const lab2AdminId = lab2AdminRes.rows[0]!.id;

    // 3. Lab Memberships
    await client.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES
         ($1, $3, 'lab_admin', true, true),
         ($1, $4, 'principal_investigator', true, true),
         ($1, $5, 'researcher', true, true),
         ($2, $6, 'lab_admin', true, true)
       ON CONFLICT (lab_id, user_id) DO UPDATE
         SET role = EXCLUDED.role,
             is_primary = EXCLUDED.is_primary,
             is_active = true`,
      [biotechLabId, breedingLabId, platformAdminId, piId, researcherId, lab2AdminId]
    );

    // 4. Enable plant_biotech discipline & plant_materials module for both demo labs
    await client.query(
      `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active, activated_by_user_id, activated_at)
       VALUES
         ($1, 'plant_biotech', true, $3, now()),
         ($2, 'plant_biotech', true, $4, now())
       ON CONFLICT (lab_id, discipline_key) DO UPDATE
         SET is_active = true,
             deactivated_at = null`,
      [biotechLabId, breedingLabId, platformAdminId, lab2AdminId]
    );

    await client.query(
      `INSERT INTO public.lab_enabled_modules (
         lab_id, module_key, lifecycle_status, installed_version, enabled_by_user_id, enabled_at
       )
       SELECT $1::uuid, md.module_key, 'enabled', md.current_version, $3::uuid, now()
       FROM public.module_definitions md
       WHERE md.module_key = 'plant_materials'
       UNION ALL
       SELECT $2::uuid, md.module_key, 'enabled', md.current_version, $4::uuid, now()
       FROM public.module_definitions md
       WHERE md.module_key = 'plant_materials'
       ON CONFLICT (lab_id, module_key) DO UPDATE
         SET lifecycle_status = 'enabled'`,
      [biotechLabId, breedingLabId, platformAdminId, lab2AdminId]
    );

    // 5. Projects (2 in Lab 1: lab_members + restricted; 1 in Lab 2)
    const cornPrjRes = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1, $2,
         'Mısır Kuraklık Toleransı ve Sentetik Tohum Optimizasyonu',
         'PEG-6000 osmotik stres altında yerel mısır hatlarının çimlenme/kök tepkileri ve aljinat kapsüllü sentetik tohum depolama stabilitesi.',
         'Zea mays L. (Mısır)',
         'Abiyotik Stres Fizyolojisi ve Sentetik Tohum Teknolojisi',
         'active', 'lab_members', $3, '2026-01-15', '2027-06-30'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary,
             access_level = EXCLUDED.access_level
       RETURNING id`,
      [biotechLabId, DEMO_PROJECT_CODES.cornDrought, piId]
    );
    const cornDroughtId = cornPrjRes.rows[0]!.id;

    const haploidPrjRes = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1, $2,
         'Doku Kültürü Haploid İndüksiyon Protokolü',
         'Kısıtlı erişimli anther kültürü ve soğuk ön uygulama ile çiftlenmiş haploid (DH) mısır hattı geliştirme protokolü.',
         'Zea mays L. (Haploid Hat)',
         'Bitki Doku Kültürü ve Çiftlenmiş Haploid Teknolojisi',
         'active', 'restricted', $3, '2026-02-01', '2027-08-31'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary,
             access_level = EXCLUDED.access_level
       RETURNING id`,
      [biotechLabId, DEMO_PROJECT_CODES.haploidRestricted, piId]
    );
    const haploidRestrictedId = haploidPrjRes.rows[0]!.id;

    const breedPrjRes = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1, $2,
         'Marmara Kışlık Buğday Moleküler Markör Seleksiyonu',
         'Marmara bölgesi kışlık buğday popülasyonlarında SSR markör destekli pas dayanıklılığı taraması.',
         'Triticum aestivum L. (Kışlık Buğday)',
         'Moleküler Markör Destekli Islah',
         'active', 'lab_members', $3, '2026-01-20', '2027-05-15'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary,
             access_level = EXCLUDED.access_level
       RETURNING id`,
      [breedingLabId, DEMO_PROJECT_CODES.marmaraBreeding, lab2AdminId]
    );
    const marmaraBreedingId = breedPrjRes.rows[0]!.id;

    // Project memberships (researcher is ONLY on cornDrought, NOT on haploidRestricted!)
    await client.query(
      `INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
       VALUES
         ($1, $4, $6, 'project_lead'),
         ($1, $4, $7, 'researcher'),
         ($1, $4, $8, 'researcher'),
         ($2, $4, $6, 'project_lead'),
         ($2, $4, $7, 'project_lead'),
         ($3, $5, $9, 'project_lead')
       ON CONFLICT (project_id, user_id) DO UPDATE
         SET project_role = EXCLUDED.project_role`,
      [
        cornDroughtId,
        haploidRestrictedId,
        marmaraBreedingId,
        biotechLabId,
        breedingLabId,
        piId,
        platformAdminId,
        researcherId,
        lab2AdminId,
      ]
    );

    // 6. Laboratory Activities
    const stressActRes = await client.query<{ id: string }>(
      `INSERT INTO public.laboratory_activities (
         lab_id, project_id, activity_code, title, description,
         activity_type, discipline_key, access_level, status,
         responsible_user_id, start_date, created_by_user_id
       ) VALUES (
         $1, $2, 'DEMO-ACT-STRESS-01',
         'Kuraklık Stresi Fide ve Sentetik Tohum Biyoanalizleri',
         'PEG-6000 çimlenme testleri ve depolama sonrası morfolojik/biyokimyasal ölçümler.',
         'experimental_study', 'plant_biotech', 'lab', 'active',
         $3, '2026-02-01', $3
       )
       ON CONFLICT (lab_id, activity_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [biotechLabId, cornDroughtId, piId]
    );
    const stressActivityId = stressActRes.rows[0]!.id;

    const haploidActRes = await client.query<{ id: string }>(
      `INSERT INTO public.laboratory_activities (
         lab_id, project_id, activity_code, title, description,
         activity_type, discipline_key, access_level, status,
         responsible_user_id, start_date, created_by_user_id
       ) VALUES (
         $1, $2, 'DEMO-ACT-HAPLOID-02',
         'Anther Kültürü Mikrospor Embriyogenez Protokolü',
         'Kısıtlı erişimli haploid indüksiyon ve ploidi doğrulama faaliyeti.',
         'protocol_development', 'plant_biotech', 'restricted', 'active',
         $3, '2026-03-01', $3
       )
       ON CONFLICT (lab_id, activity_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [biotechLabId, haploidRestrictedId, piId]
    );
    const haploidActivityId = haploidActRes.rows[0]!.id;

    const breedActRes = await client.query<{ id: string }>(
      `INSERT INTO public.laboratory_activities (
         lab_id, project_id, activity_code, title, description,
         activity_type, discipline_key, access_level, status,
         responsible_user_id, start_date, created_by_user_id
       ) VALUES (
         $1, $2, 'DEMO-ACT-BREED-01',
         'SSR Markör Genotipleme Tarama Serisi',
         'Marmara Islah Birimi kışlık buğday hatlarında moleküler markör taraması.',
         'molecular_screening', 'plant_biotech', 'lab', 'active',
         $3, '2026-02-10', $3
       )
       ON CONFLICT (lab_id, activity_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [breedingLabId, marmaraBreedingId, lab2AdminId]
    );
    const breedingActivityId = breedActRes.rows[0]!.id;

    await ensureActivityMembership(client, {
      activityId: stressActivityId,
      labId: biotechLabId,
      userId: piId,
      role: 'activity_lead',
      grantedByUserId: platformAdminId,
    });
    await ensureActivityMembership(client, {
      activityId: stressActivityId,
      labId: biotechLabId,
      userId: researcherId,
      role: 'contributor',
      grantedByUserId: piId,
    });
    await ensureActivityMembership(client, {
      activityId: haploidActivityId,
      labId: biotechLabId,
      userId: piId,
      role: 'activity_lead',
      grantedByUserId: platformAdminId,
    });
    await ensureActivityMembership(client, {
      activityId: breedingActivityId,
      labId: breedingLabId,
      userId: lab2AdminId,
      role: 'activity_lead',
      grantedByUserId: lab2AdminId,
    });

    // 7. Samples (24 realistic coded samples)
    const sampleSpecs = buildDemoSamples();
    const sampleIdByCode = new Map<string, string>();
    for (const s of sampleSpecs) {
      const labId = s.labKey === 'biotech' ? biotechLabId : breedingLabId;
      const projectId =
        s.projectKey === 'cornDrought'
          ? cornDroughtId
          : s.projectKey === 'haploidRestricted'
            ? haploidRestrictedId
            : marmaraBreedingId;
      const responsibleUserId =
        s.labKey === 'breeding'
          ? lab2AdminId
          : s.projectKey === 'haploidRestricted'
            ? piId
            : researcherId;
      const createdByUserId = s.labKey === 'breeding' ? lab2AdminId : piId;

      const sRes = await client.query<{ id: string }>(
        `INSERT INTO public.samples (
           lab_id, project_id, scope_type, sample_code, name, sample_type,
           source, organism_species, genotype_cultivar, material_type,
           collection_date, responsible_researcher_id, status,
           storage_condition, storage_location, description, metadata, created_by_user_id
         ) VALUES (
           $1, $2, 'project', $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12,
           $13, $14, $15, $16::jsonb, $17
         )
         ON CONFLICT (lab_id, sample_code) DO UPDATE
           SET name = EXCLUDED.name,
               status = EXCLUDED.status,
               storage_condition = EXCLUDED.storage_condition,
               storage_location = EXCLUDED.storage_location,
               description = EXCLUDED.description
         RETURNING id`,
        [
          labId,
          projectId,
          s.sampleCode,
          s.name,
          s.sampleType,
          s.source,
          s.organismSpecies,
          s.genotypeCultivar,
          s.materialType,
          s.collectionDate,
          responsibleUserId,
          s.status,
          s.storageCondition,
          s.storageLocation,
          s.description,
          JSON.stringify(s.metadata),
          createdByUserId,
        ]
      );
      sampleIdByCode.set(s.sampleCode, sRes.rows[0]!.id);
    }

    // 8. Experiments (3 in Lab 1 + 1 in Lab 2 = 4 structured experiments)
    const expAnovaRes = await client.query<{ id: string }>(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective, description,
         lead_researcher_id, experiment_type, design_type, design_config,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         treatment_summary, planned_replicates_per_group, start_date, end_date,
         status, metadata, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'DEMO-EXP-CORN-ANOVA-01',
         'Mısır Hatlarında PEG-6000 Kuraklık Stresi Çimlenme ve Kök Uzunluğu Deneyi',
         'Üç mısır genotipinde artan PEG-6000 osmotik stres dozlarının kök uzaması ve çimlenme oranı üzerindeki etkisini ölçmek.',
         'Tam şansa bağlı faktöriyel düzende 3 stres dozu (%0, %10, %20 PEG-6000) × 3 genotip × 4 tekerrür (36 deney birimi).',
         $3, 'stress_tolerance', 'full_factorial',
         '{"factors": ["treatment", "genotype"], "replicatesPerCell": 4}'::jsonb,
         'Zea mays L. (Mısır)', 'TRK-MZ-01 / TRK-MZ-02 / TRK-MZ-03',
         'Sterilize edilmiş mısır tohumları ve 14 günlük fide kökleri',
         'Her biri 20 tohum içeren steril çimlendirme kabı',
         'PEG-6000 (%0 Kontrol, %10 Orta Stres, %20 Yüksek Stres)',
         4, '2026-02-15', '2026-03-20', 'completed',
         '{"pilotPack": true, "temperatureC": 24, "photoperiod": "16/8"}'::jsonb,
         $4
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [biotechLabId, cornDroughtId, researcherId, piId]
    );
    const expAnovaId = expAnovaRes.rows[0]!.id;

    const expPcaRes = await client.query<{ id: string }>(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective, description,
         lead_researcher_id, experiment_type, design_type, design_config,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         treatment_summary, planned_replicates_per_group, start_date, end_date,
         status, metadata, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'DEMO-EXP-CORN-PCA-02',
         'Sentetik Tohum Depolama Süresi Çok Değişkenli Morfolojik ve Biyokimyasal Profil Deneyi',
         '0, 30 ve 90 gün +4°C depolama sonrası sentetik tohum fidelerinin çok değişkenli morfolojik/biyokimyasal ayrışmasını PCA ile incelemek.',
         '3 depolama süresi × 15 tekerrür = 45 çok değişkenli gözlem (sürgün boyu, klorofil SPAD, prolin, RWC, kuru biyokütle).',
         $3, 'seed_viability', 'completely_randomized',
         '{"storageDurationsDays": [0, 30, 90], "multivariateVars": 5}'::jsonb,
         'Zea mays L. (Mısır)', 'TRK-MZ-01 Sentetik Tohum Hattı',
         'Aljinat kapsüllü somatik embriyo fideleri',
         'Tekil in vitro kültür tüpü',
         '+4°C Depolama (0 gün, 30 gün, 90 gün)',
         4, '2026-03-01', '2026-04-10', 'completed',
         '{"pilotPack": true, "storageTempC": 4}'::jsonb,
         $4
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [biotechLabId, cornDroughtId, researcherId, piId]
    );
    const expPcaId = expPcaRes.rows[0]!.id;

    const expHaploidRes = await client.query<{ id: string }>(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective, description,
         lead_researcher_id, experiment_type, design_type, design_config,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         treatment_summary, planned_replicates_per_group, start_date,
         status, metadata, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'DEMO-EXP-HAP-03',
         'Haploid İndüksiyon Anther Kültürü Soğuk Ön Uygulama Deneyi (Kısıtlı)',
         '7 ve 14 günlük +4°C soğuk ön uygulamanın mikrospor embriyogenez frekansına etkisini karşılaştırmak.',
         'Yalnızca proje üyelerinin görebildiği kısıtlı erişimli doku kültürü protokol deneyi.',
         $3, 'tissue_culture', 'randomized_complete_block',
         '{"coldPretreatmentDays": [7, 14]}'::jsonb,
         'Zea mays L. (Haploid Hat)', 'TRK-HAP-01..04',
         'Uninükleat aşama mısır antherleri',
         '60 mm steril petri kabı (25 anther/petri)',
         '+4°C Soğuk Ön Uygulama (7 gün vs. 14 gün)',
         3, '2026-04-01', 'active',
         '{"pilotPack": true, "confidential": true}'::jsonb,
         $3
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [biotechLabId, haploidRestrictedId, piId]
    );
    const expHaploidId = expHaploidRes.rows[0]!.id;

    const expBreedRes = await client.query<{ id: string }>(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective,
         lead_researcher_id, experiment_type, design_type,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         planned_replicates_per_group, start_date, status, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'DEMO-EXP-BREED-01',
         'Marmara Kışlık Buğday SSR-24 Markör Tarama Deneyi',
         'F4 elit hatlarında sarı pas dayanıklılık alellerinin SSR markörleri ile doğrulanması.',
         $3, 'molecular_assay', 'completely_randomized',
         'Triticum aestivum L. (Kışlık Buğday)', 'MRM-WHT-11..14',
         'CTAB genomik DNA ekstraktı', '96-kuyucuklu PCR plakası',
         3, '2026-03-10', 'active', $3
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [breedingLabId, marmaraBreedingId, lab2AdminId]
    );
    const expBreedId = expBreedRes.rows[0]!.id;

    // Groups, Replicates & Sample links for Exp 1 (ANOVA)
    const anovaGroupSpecs = [
      { code: 'G-CTRL', name: 'Kontrol (%0 PEG-6000)', type: 'control' as const, dose: 0, order: 1 },
      { code: 'G-PEG10', name: 'Orta Stres (%10 PEG-6000)', type: 'treatment' as const, dose: 10, order: 2 },
      { code: 'G-PEG20', name: 'Yüksek Stres (%20 PEG-6000)', type: 'treatment' as const, dose: 20, order: 3 },
    ];
    const anovaGroupIds: string[] = [];
    for (const g of anovaGroupSpecs) {
      const gid = await ensureExperimentGroup(client, {
        experimentId: expAnovaId,
        labId: biotechLabId,
        groupCode: g.code,
        name: g.name,
        groupType: g.type,
        treatmentName: 'PEG-6000 Osmotik Stres',
        treatmentDose: g.dose,
        treatmentUnit: '% (w/v)',
        experimentalUnit: 'Çimlendirme kabı (20 tohum)',
        replicateCount: 4,
        description: `${g.name} uygulama grubu.`,
        displayOrder: g.order,
        createdByUserId: researcherId,
      });
      anovaGroupIds.push(gid);
      for (let r = 1; r <= 4; r += 1) {
        await ensureExperimentReplicate(client, {
          experimentId: expAnovaId,
          groupId: gid,
          labId: biotechLabId,
          replicateNumber: r,
          replicateCode: `${g.code}-R${r}`,
          experimentalUnitLabel: `Kap ${g.code}-${r}`,
          status: 'completed',
          createdByUserId: researcherId,
        });
      }
    }
    for (let i = 0; i < 9; i += 1) {
      const sampleId = sampleIdByCode.get(`DEMO-SMP-MZ-${String(i + 1).padStart(3, '0')}`);
      if (sampleId) {
        await ensureExperimentSampleLink(client, {
          experimentId: expAnovaId,
          sampleId,
          labId: biotechLabId,
          groupId: anovaGroupIds[i % 3]!,
          usageRole: 'treatment_sample',
          notes: 'PEG-6000 stres denemesi kök/çimlenme ölçüm numunesi.',
          linkedByUserId: researcherId,
        });
      }
    }

    // Groups, Replicates & Sample links for Exp 2 (PCA)
    const pcaGroupSpecs = [
      { code: 'G-D00', name: '0 Gün Depolama (Taze)', type: 'control' as const, dose: 0, order: 1 },
      { code: 'G-D30', name: '30 Gün Depolama (+4°C)', type: 'treatment' as const, dose: 30, order: 2 },
      { code: 'G-D90', name: '90 Gün Depolama (+4°C)', type: 'treatment' as const, dose: 90, order: 3 },
    ];
    const pcaGroupIds: string[] = [];
    for (const g of pcaGroupSpecs) {
      const gid = await ensureExperimentGroup(client, {
        experimentId: expPcaId,
        labId: biotechLabId,
        groupCode: g.code,
        name: g.name,
        groupType: g.type,
        treatmentName: '+4°C Sentetik Tohum Depolama',
        treatmentDose: g.dose,
        treatmentUnit: 'gün',
        experimentalUnit: 'In vitro kültür tüpü',
        replicateCount: 4,
        description: `${g.name} depolama grubu.`,
        displayOrder: g.order,
        createdByUserId: researcherId,
      });
      pcaGroupIds.push(gid);
      for (let r = 1; r <= 4; r += 1) {
        await ensureExperimentReplicate(client, {
          experimentId: expPcaId,
          groupId: gid,
          labId: biotechLabId,
          replicateNumber: r,
          replicateCode: `${g.code}-R${r}`,
          experimentalUnitLabel: `Tüp ${g.code}-${r}`,
          status: 'completed',
          createdByUserId: researcherId,
        });
      }
    }
    for (let i = 9; i < 16; i += 1) {
      const sampleId = sampleIdByCode.get(`DEMO-SMP-MZ-${String(i + 1).padStart(3, '0')}`);
      if (sampleId) {
        await ensureExperimentSampleLink(client, {
          experimentId: expPcaId,
          sampleId,
          labId: biotechLabId,
          groupId: pcaGroupIds[i % 3]!,
          usageRole: 'source_material',
          notes: 'Sentetik tohum depolama profili kaynak numunesi.',
          linkedByUserId: researcherId,
        });
      }
    }

    // Groups, Replicates & Sample links for Exp 3 (Restricted Haploid)
    const hapG1 = await ensureExperimentGroup(client, {
      experimentId: expHaploidId,
      labId: biotechLabId,
      groupCode: 'G-4C-7D',
      name: '+4°C Soğuk Ön Uygulama (7 Gün)',
      groupType: 'control',
      treatmentName: 'Soğuk Ön Uygulama',
      treatmentDose: 7,
      treatmentUnit: 'gün',
      experimentalUnit: 'Petri kabı (25 anther)',
      replicateCount: 3,
      description: 'Referans 7 günlük soğuk ön uygulama.',
      displayOrder: 1,
      createdByUserId: piId,
    });
    const hapG2 = await ensureExperimentGroup(client, {
      experimentId: expHaploidId,
      labId: biotechLabId,
      groupCode: 'G-4C-14D',
      name: '+4°C Soğuk Ön Uygulama (14 Gün)',
      groupType: 'treatment',
      treatmentName: 'Soğuk Ön Uygulama',
      treatmentDose: 14,
      treatmentUnit: 'gün',
      experimentalUnit: 'Petri kabı (25 anther)',
      replicateCount: 3,
      description: 'Uzatılmış 14 günlük soğuk ön uygulama.',
      displayOrder: 2,
      createdByUserId: piId,
    });
    for (let r = 1; r <= 3; r += 1) {
      await ensureExperimentReplicate(client, {
        experimentId: expHaploidId,
        groupId: hapG1,
        labId: biotechLabId,
        replicateNumber: r,
        replicateCode: `G-4C-7D-R${r}`,
        experimentalUnitLabel: `Petri 7D-${r}`,
        status: 'in_progress',
        createdByUserId: piId,
      });
      await ensureExperimentReplicate(client, {
        experimentId: expHaploidId,
        groupId: hapG2,
        labId: biotechLabId,
        replicateNumber: r,
        replicateCode: `G-4C-14D-R${r}`,
        experimentalUnitLabel: `Petri 14D-${r}`,
        status: 'in_progress',
        createdByUserId: piId,
      });
    }
    for (let i = 0; i < 4; i += 1) {
      const sampleId = sampleIdByCode.get(`DEMO-SMP-HAP-${String(i + 1).padStart(3, '0')}`);
      if (sampleId) {
        await ensureExperimentSampleLink(client, {
          experimentId: expHaploidId,
          sampleId,
          labId: biotechLabId,
          groupId: i < 2 ? hapG1 : hapG2,
          usageRole: 'replicate_sample',
          notes: 'Kısıtlı haploid indüksiyon numunesi.',
          linkedByUserId: piId,
        });
      }
    }

    // Group for Lab 2 experiment
    const breedG1 = await ensureExperimentGroup(client, {
      experimentId: expBreedId,
      labId: breedingLabId,
      groupCode: 'G-SSR-F4',
      name: 'F4 Elit Seleksiyon Paneli',
      groupType: 'treatment',
      treatmentName: 'SSR-24 Genotipleme',
      treatmentDose: 24,
      treatmentUnit: 'markör',
      experimentalUnit: 'PCR kuyucuğu',
      replicateCount: 3,
      description: 'Marmara F4 kışlık buğday SSR markör paneli.',
      displayOrder: 1,
      createdByUserId: lab2AdminId,
    });
    const mrmSample1 = sampleIdByCode.get('DEMO-SMP-MRM-001');
    if (mrmSample1) {
      await ensureExperimentSampleLink(client, {
        experimentId: expBreedId,
        sampleId: mrmSample1,
        labId: breedingLabId,
        groupId: breedG1,
        usageRole: 'source_material',
        notes: 'Marmara SSR tarama DNA numunesi.',
        linkedByUserId: lab2AdminId,
      });
    }

    // 9. Scientific Dataset 1: ANOVA (36 clean observations: 3 treatments × 3 genotypes × 4 replicates)
    let anovaDatasetId: string;
    const existingAnovaDs = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM public.scientific_datasets
       WHERE lab_id = $1 AND dataset_code = $2
       LIMIT 1`,
      [biotechLabId, DEMO_DATASET_CODES.anova]
    );

    const anovaVarIds: Record<'TREATMENT' | 'GENOTYPE' | 'ROOT_LENGTH_CM' | 'GERMINATION_PCT', string> = {
      TREATMENT: '',
      GENOTYPE: '',
      ROOT_LENGTH_CM: '',
      GERMINATION_PCT: '',
    };

    if (existingAnovaDs.rows[0]) {
      anovaDatasetId = existingAnovaDs.rows[0].id;
      const existingVars = await client.query<{ id: string; variable_code: string }>(
        `SELECT id, variable_code FROM public.dataset_variables WHERE dataset_id = $1 AND lab_id = $2`,
        [anovaDatasetId, biotechLabId]
      );
      for (const v of existingVars.rows) {
        if (v.variable_code in anovaVarIds) {
          anovaVarIds[v.variable_code as keyof typeof anovaVarIds] = v.id;
        }
      }
    } else {
      const dsRes = await client.query<{ id: string }>(
        `INSERT INTO public.scientific_datasets (
           lab_id, dataset_code, title, description, project_id, experiment_id,
           scope_type, dataset_type, data_source, status, tags, metadata, created_by_user_id
         ) VALUES (
           $1, $2,
           'Mısır Kuraklık Stresi Çimlenme ve Kök Uzunluğu Veri Seti (ANOVA)',
           '3 PEG-6000 stres dozu × 3 mısır genotipi × 4 tekerrür = 36 gözlemli, tek/çift yönlü ANOVA analizine hazır pilot veri seti.',
           $3, $4, 'project', 'stress_tolerance', 'manual', 'draft',
           ARRAY['pilot', 'anova', 'kuraklik', 'misir'],
           '{"pilotPack": true, "design": "3x3x4_factorial"}'::jsonb,
           $5
         ) RETURNING id`,
        [biotechLabId, DEMO_DATASET_CODES.anova, cornDroughtId, expAnovaId, piId]
      );
      anovaDatasetId = dsRes.rows[0]!.id;

      const vTreatment = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type,
           allowed_categories, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'TREATMENT', 'PEG-6000 Stres Dozu', 'Osmotik stres uygulama grubu', 'categorical',
           ARRAY['Kontrol_0PEG', 'Orta_10PEG', 'Yuksek_20PEG'], true, 1, $3
         ) RETURNING id`,
        [biotechLabId, anovaDatasetId, piId]
      );
      const vGenotype = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type,
           allowed_categories, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'GENOTYPE', 'Mısır Genotipi', 'Değerlendirilen yerel mısır hattı', 'categorical',
           ARRAY['TRK-MZ-01', 'TRK-MZ-02', 'TRK-MZ-03'], true, 2, $3
         ) RETURNING id`,
        [biotechLabId, anovaDatasetId, piId]
      );
      const vRoot = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, measurement_method, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'ROOT_LENGTH_CM', 'Kök Uzunluğu', '14. gün ana kök uzunluğu', 'decimal', 'cm',
           0, 50, 2, true, 'Dijital kumpas ölçümü', 3, $3
         ) RETURNING id`,
        [biotechLabId, anovaDatasetId, piId]
      );
      const vGerm = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, measurement_method, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'GERMINATION_PCT', 'Çimlenme Oranı', '7. gün çimlenen tohum yüzdesi', 'decimal', '%',
           0, 100, 1, true, 'ISTA çimlenme sayımı', 4, $3
         ) RETURNING id`,
        [biotechLabId, anovaDatasetId, piId]
      );

      anovaVarIds.TREATMENT = vTreatment.rows[0]!.id;
      anovaVarIds.GENOTYPE = vGenotype.rows[0]!.id;
      anovaVarIds.ROOT_LENGTH_CM = vRoot.rows[0]!.id;
      anovaVarIds.GERMINATION_PCT = vGerm.rows[0]!.id;

      // Deterministic, statistically clean 36 observations
      const treatments: Array<{ code: string; rootBase: number; germBase: number }> = [
        { code: 'Kontrol_0PEG', rootBase: 14.4, germBase: 94.0 },
        { code: 'Orta_10PEG', rootBase: 10.2, germBase: 79.5 },
        { code: 'Yuksek_20PEG', rootBase: 6.1, germBase: 56.0 },
      ];
      const genotypeOffsets: Array<{ code: string; rootDelta: number; germDelta: number }> = [
        { code: 'TRK-MZ-01', rootDelta: 0.9, germDelta: 3.0 },
        { code: 'TRK-MZ-02', rootDelta: 0.0, germDelta: 0.0 },
        { code: 'TRK-MZ-03', rootDelta: -0.7, germDelta: -2.5 },
      ];
      const replicateNoise = [-0.45, -0.15, 0.2, 0.4];

      let obsSeq = 1;
      for (const t of treatments) {
        for (const g of genotypeOffsets) {
          for (let r = 0; r < 4; r += 1) {
            const obsCode = `DEMO-ANOVA-OBS-${String(obsSeq).padStart(2, '0')}`;
            const rootVal = Number((t.rootBase + g.rootDelta + replicateNoise[r]!).toFixed(2));
            const germVal = Number(Math.min(100, Math.max(0, t.germBase + g.germDelta + replicateNoise[r]! * 3)).toFixed(1));
            const obsRes = await client.query<{ id: string }>(
              `INSERT INTO public.dataset_observations (
                 lab_id, dataset_id, observation_code, experiment_id, observed_by_user_id, notes
               ) VALUES ($1, $2, $3, $4, $5, $6)
               RETURNING id`,
              [
                biotechLabId,
                anovaDatasetId,
                obsCode,
                expAnovaId,
                researcherId,
                `${t.code} / ${g.code} / Tekerrür ${r + 1}`,
              ]
            );
            const obsId = obsRes.rows[0]!.id;

            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing, value_categorical,
                 measured_by_user_id, data_origin
               ) VALUES
                 ($1, $2, $3, $4, false, $6, $8, 'raw'),
                 ($1, $2, $3, $5, false, $7, $8, 'raw')`,
              [biotechLabId, anovaDatasetId, obsId, anovaVarIds.TREATMENT, anovaVarIds.GENOTYPE, t.code, g.code, researcherId]
            );
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing, value_numeric,
                 measured_by_user_id, data_origin
               ) VALUES
                 ($1, $2, $3, $4, false, $6, $8, 'raw'),
                 ($1, $2, $3, $5, false, $7, $8, 'raw')`,
              [biotechLabId, anovaDatasetId, obsId, anovaVarIds.ROOT_LENGTH_CM, anovaVarIds.GERMINATION_PCT, rootVal, germVal, researcherId]
            );
            obsSeq += 1;
          }
        }
      }

      // Finalize dataset so R statistical analyses can run on it
      await client.query(
        `UPDATE public.scientific_datasets
         SET status = 'finalized',
             finalized_at = now(),
             finalized_by_user_id = $2,
             updated_at = now()
         WHERE id = $1`,
        [anovaDatasetId, piId]
      );
    }

    // 10. Scientific Dataset 2: PCA (45 clean multivariate observations: 3 storage groups × 15 replicates)
    let pcaDatasetId: string;
    const existingPcaDs = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM public.scientific_datasets
       WHERE lab_id = $1 AND dataset_code = $2
       LIMIT 1`,
      [biotechLabId, DEMO_DATASET_CODES.pca]
    );

    const pcaVarIds: Record<
      'STORAGE_GROUP' | 'SHOOT_LENGTH_CM' | 'CHLOROPHYLL_SPAD' | 'PROLINE_UMOL_G' | 'REL_WATER_CONTENT' | 'DRY_BIOMASS_MG',
      string
    > = {
      STORAGE_GROUP: '',
      SHOOT_LENGTH_CM: '',
      CHLOROPHYLL_SPAD: '',
      PROLINE_UMOL_G: '',
      REL_WATER_CONTENT: '',
      DRY_BIOMASS_MG: '',
    };

    if (existingPcaDs.rows[0]) {
      pcaDatasetId = existingPcaDs.rows[0].id;
      const existingVars = await client.query<{ id: string; variable_code: string }>(
        `SELECT id, variable_code FROM public.dataset_variables WHERE dataset_id = $1 AND lab_id = $2`,
        [pcaDatasetId, biotechLabId]
      );
      for (const v of existingVars.rows) {
        if (v.variable_code in pcaVarIds) {
          pcaVarIds[v.variable_code as keyof typeof pcaVarIds] = v.id;
        }
      }
    } else {
      const dsRes = await client.query<{ id: string }>(
        `INSERT INTO public.scientific_datasets (
           lab_id, dataset_code, title, description, project_id, experiment_id,
           scope_type, dataset_type, data_source, status, tags, metadata, created_by_user_id
         ) VALUES (
           $1, $2,
           'Sentetik Tohum Çok Değişkenli Morfolojik ve Biyokimyasal Profil (PCA)',
           '3 depolama süresi × 15 tekerrür = 45 gözlemli, 5 sayısal özellikli temel bileşenler analizi (PCA) pilot veri seti.',
           $3, $4, 'project', 'seed_viability', 'manual', 'draft',
           ARRAY['pilot', 'pca', 'sentetik-tohum', 'cok-degiskenli'],
           '{"pilotPack": true, "numericVariables": 5}'::jsonb,
           $5
         ) RETURNING id`,
        [biotechLabId, DEMO_DATASET_CODES.pca, cornDroughtId, expPcaId, piId]
      );
      pcaDatasetId = dsRes.rows[0]!.id;

      const vGroup = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type,
           allowed_categories, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'STORAGE_GROUP', 'Depolama Süresi Grubu', '+4°C depolama süresi sınıfı', 'categorical',
           ARRAY['Gun_0', 'Gun_30', 'Gun_90'], true, 1, $3
         ) RETURNING id`,
        [biotechLabId, pcaDatasetId, piId]
      );
      const vShoot = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'SHOOT_LENGTH_CM', 'Sürgün Uzunluğu', '21. gün fide sürgün boyu', 'decimal', 'cm',
           0, 50, 2, true, 2, $3
         ) RETURNING id`,
        [biotechLabId, pcaDatasetId, piId]
      );
      const vSpad = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'CHLOROPHYLL_SPAD', 'Klorofil İndeksi', 'SPAD-502 yaprak klorofil okuması', 'decimal', 'SPAD',
           0, 100, 2, true, 3, $3
         ) RETURNING id`,
        [biotechLabId, pcaDatasetId, piId]
      );
      const vProline = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'PROLINE_UMOL_G', 'Prolin Konsantrasyonu', 'Taze yaprak dokusu prolin birikimi', 'decimal', 'µmol/g',
           0, 100, 2, true, 4, $3
         ) RETURNING id`,
        [biotechLabId, pcaDatasetId, piId]
      );
      const vRwc = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'REL_WATER_CONTENT', 'Bağıl Su İçeriği (RWC)', 'Yaprak bağıl su içeriği yüzdesi', 'decimal', '%',
           0, 100, 2, true, 5, $3
         ) RETURNING id`,
        [biotechLabId, pcaDatasetId, piId]
      );
      const vBiomass = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'DRY_BIOMASS_MG', 'Kuru Biyokütle', '65°C etüv sonrası fide kuru ağırlığı', 'decimal', 'mg',
           0, 500, 2, true, 6, $3
         ) RETURNING id`,
        [biotechLabId, pcaDatasetId, piId]
      );

      pcaVarIds.STORAGE_GROUP = vGroup.rows[0]!.id;
      pcaVarIds.SHOOT_LENGTH_CM = vShoot.rows[0]!.id;
      pcaVarIds.CHLOROPHYLL_SPAD = vSpad.rows[0]!.id;
      pcaVarIds.PROLINE_UMOL_G = vProline.rows[0]!.id;
      pcaVarIds.REL_WATER_CONTENT = vRwc.rows[0]!.id;
      pcaVarIds.DRY_BIOMASS_MG = vBiomass.rows[0]!.id;

      // Deterministic 45 observations (3 storage groups × 15 replicates) with clear multivariate structure
      const storageProfiles = [
        { code: 'Gun_0', shoot: 16.5, spad: 44.2, proline: 3.4, rwc: 88.5, biomass: 148.0 },
        { code: 'Gun_30', shoot: 13.8, spad: 38.6, proline: 6.1, rwc: 80.2, biomass: 124.5 },
        { code: 'Gun_90', shoot: 9.7, spad: 30.4, proline: 10.8, rwc: 68.4, biomass: 92.0 },
      ];

      let obsSeq = 1;
      for (let gIdx = 0; gIdx < storageProfiles.length; gIdx += 1) {
        const prof = storageProfiles[gIdx]!;
        for (let r = 0; r < 15; r += 1) {
          const waveA = Math.sin((r + 1) * 0.9 + gIdx) * 0.8;
          const waveB = Math.cos((r + 1) * 1.3 - gIdx) * 0.6;
          const shoot = Number((prof.shoot + waveA * 1.1 + waveB * 0.4).toFixed(2));
          const spad = Number((prof.spad + waveA * 2.1 - waveB * 0.9).toFixed(2));
          const proline = Number(Math.max(0.5, prof.proline - waveA * 0.7 + waveB * 0.8).toFixed(2));
          const rwc = Number(Math.min(99, Math.max(40, prof.rwc + waveA * 2.4 + waveB * 1.2)).toFixed(2));
          const biomass = Number((prof.biomass + waveA * 7.5 - waveB * 3.2).toFixed(2));

          const obsCode = `DEMO-PCA-OBS-${String(obsSeq).padStart(2, '0')}`;
          const obsRes = await client.query<{ id: string }>(
            `INSERT INTO public.dataset_observations (
               lab_id, dataset_id, observation_code, experiment_id, observed_by_user_id, notes
             ) VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [
              biotechLabId,
              pcaDatasetId,
              obsCode,
              expPcaId,
              researcherId,
              `${prof.code} / Sentetik tohum tekerrür ${r + 1}`,
            ]
          );
          const obsId = obsRes.rows[0]!.id;

          await client.query(
            `INSERT INTO public.dataset_measurements (
               lab_id, dataset_id, observation_id, variable_id, is_missing, value_categorical,
               measured_by_user_id, data_origin
             ) VALUES ($1, $2, $3, $4, false, $5, $6, 'raw')`,
            [biotechLabId, pcaDatasetId, obsId, pcaVarIds.STORAGE_GROUP, prof.code, researcherId]
          );
          await client.query(
            `INSERT INTO public.dataset_measurements (
               lab_id, dataset_id, observation_id, variable_id, is_missing, value_numeric,
               measured_by_user_id, data_origin
             ) VALUES
               ($1, $2, $3, $4, false, $9, $14, 'raw'),
               ($1, $2, $3, $5, false, $10, $14, 'raw'),
               ($1, $2, $3, $6, false, $11, $14, 'raw'),
               ($1, $2, $3, $7, false, $12, $14, 'raw'),
               ($1, $2, $3, $8, false, $13, $14, 'raw')`,
            [
              biotechLabId,
              pcaDatasetId,
              obsId,
              pcaVarIds.SHOOT_LENGTH_CM,
              pcaVarIds.CHLOROPHYLL_SPAD,
              pcaVarIds.PROLINE_UMOL_G,
              pcaVarIds.REL_WATER_CONTENT,
              pcaVarIds.DRY_BIOMASS_MG,
              shoot,
              spad,
              proline,
              rwc,
              biomass,
              researcherId,
            ]
          );
          obsSeq += 1;
        }
      }

      await client.query(
        `UPDATE public.scientific_datasets
         SET status = 'finalized',
             finalized_at = now(),
             finalized_by_user_id = $2,
             updated_at = now()
         WHERE id = $1`,
        [pcaDatasetId, piId]
      );
    }

    return {
      biotechLabId,
      breedingLabId,
      platformAdminId,
      piId,
      researcherId,
      lab2AdminId,
      cornDroughtId,
      haploidRestrictedId,
      marmaraBreedingId,
      stressActivityId,
      haploidActivityId,
      breedingActivityId,
      expAnovaId,
      expPcaId,
      anovaDatasetId,
      pcaDatasetId,
      anovaVarIds,
      pcaVarIds,
      sampleCount: sampleSpecs.length,
    };
  });

  // Finalized demo datasets are ready for Data Summary & Tidy Export (embedded R runtime removed).
  return {
    labs: {
      biotechLabId: dbSeed.biotechLabId,
      breedingLabId: dbSeed.breedingLabId,
    },
    users: {
      platformAdminId: dbSeed.platformAdminId,
      piId: dbSeed.piId,
      researcherId: dbSeed.researcherId,
      lab2AdminId: dbSeed.lab2AdminId,
      emails: DEMO_USER_EMAILS,
      demoPassword,
    },
    projects: {
      cornDroughtId: dbSeed.cornDroughtId,
      haploidRestrictedId: dbSeed.haploidRestrictedId,
      marmaraBreedingId: dbSeed.marmaraBreedingId,
    },
    activities: {
      stressActivityId: dbSeed.stressActivityId,
      haploidActivityId: dbSeed.haploidActivityId,
      breedingActivityId: dbSeed.breedingActivityId,
    },
    counts: {
      samplesSeeded: dbSeed.sampleCount,
      experimentsSeeded: 4,
      datasetsSeeded: 2,
      anovaObservations: 36,
      pcaObservations: 45,
    },
  };
}

function parseCliFlags(argv: string[]): {
  allowDemoSeed: boolean;
  appendToExisting: boolean;
} {
  return {
    allowDemoSeed: argv.includes('--allow-demo-seed'),
    appendToExisting: argv.includes('--append-to-existing'),
  };
}

async function runCli(): Promise<void> {
  const flags = parseCliFlags(process.argv.slice(2));
  const config = loadConfig();

  const ownerPool = createDbPool(config.DATABASE_MIGRATE_URL, 2);
  const appPool = createDbPool(config.DATABASE_APP_URL, 4);
  try {
    const result = await seedDemoEnvironment(
      { ownerPool, appPool },
      {
        nodeEnv: config.NODE_ENV,
        allowDemoSeed: flags.allowDemoSeed,
        appendToExisting: flags.appendToExisting,
      }
    );

    console.log('');
    console.log('[seed:demo] Kurumsal Pilot / Demo Veri Paketi hazırlandı.');
    console.log('====================================================================');
    console.log('UYARI: Aşağıdaki hesaplar ve parola YALNIZCA PİLOT/DEMO AMAÇLIDIR.');
    console.log('       Üretim ortamında bu hesapları kullanmayın.');
    console.log('--------------------------------------------------------------------');
    console.log(`  Lab 1 (Ana Demo)      : ${DEMO_LAB_CODES.biotech} — Trakya Bitki Biyoteknolojisi Pilot Laboratuvarı`);
    console.log(`  Lab 2 (İzolasyon)     : ${DEMO_LAB_CODES.breeding} — Marmara Moleküler Islah Birimi`);
    console.log(`  Platform + Lab1 Admin : ${result.users.emails.platformAdmin}`);
    console.log(`  Lab1 PI               : ${result.users.emails.pi}`);
    console.log(`  Lab1 Researcher       : ${result.users.emails.researcher}`);
    console.log(`  Lab2 Admin            : ${result.users.emails.lab2Admin}`);
    console.log(`  Demo Parola           : ${result.users.demoPassword}  (YALNIZCA PİLOT/DEMO AMAÇLIDIR)`);
    console.log('--------------------------------------------------------------------');
    console.log(
      `  Kayıtlar: 2 lab | 3 proje | 3 faaliyet | ${result.counts.samplesSeeded} numune | ` +
        `${result.counts.experimentsSeeded} deney | ${result.counts.datasetsSeeded} kesinleştirilmiş veri seti ` +
        `(${result.counts.anovaObservations} + ${result.counts.pcaObservations} gözlem)`
    );
    console.log('====================================================================');
  } finally {
    await Promise.allSettled([appPool.end(), ownerPool.end()]);
  }
}

const isDirectCliExecution =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectCliExecution) {
  runCli().catch((err) => {
    console.error('[seed:demo] Hata:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
