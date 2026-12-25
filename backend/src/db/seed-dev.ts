import { loadConfig } from '../config/env.js';
import { hashPassword } from '../security/password.js';
import { withTransaction } from './context.js';
import { createDbPool, type DbPool } from './pool.js';

export interface SeededDemoData {
  labs: {
    genomicsLabId: string;
    pathologyLabId: string;
  };
  users: {
    piEmail: string;
    researcherEmail: string;
    pathologistEmail: string;
    demoPassword: string;
  };
}

/**
 * Populates deterministic local development / demonstration data using the
 * privileged migration/owner connection pool. Never executed in production.
 */
export async function seedDevelopmentData(migratePool: DbPool): Promise<SeededDemoData> {
  const demoPassword = process.env.DEV_SEED_USER_PASSWORD ?? 'BiotechLab!2026';
  const passwordHash = await hashPassword(demoPassword);

  return withTransaction(migratePool, async (client) => {
    const genomicsLabRes = await client.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, description, is_active)
       VALUES (
         'AGRO-GENOMICS-01',
         'Bitki Genomik ve Moleküler Islah Laboratuvarı',
         'Tarımsal Biyoteknoloji Bölümü',
         'CRISPR/Cas9 gen düzenleme, kuraklık toleransı ve moleküler markör destekli seleksiyon araştırmaları.',
         true
       )
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             department = EXCLUDED.department,
             description = EXCLUDED.description
       RETURNING id`
    );

    const pathologyLabRes = await client.query<{ id: string }>(
      `INSERT INTO public.labs (code, name, department, description, is_active)
       VALUES (
         'PLANT-PATHO-02',
         'Fitopatoloji ve Biyogüvenlik Araştırma Laboratuvarı',
         'Bitki Koruma ve Biyoteknoloji Bölümü',
         'Viral/fungal bitki patojenleri moleküler tanı ve dayanıklılık genetiği çalışmaları.',
         true
       )
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             department = EXCLUDED.department,
             description = EXCLUDED.description
       RETURNING id`
    );

    const genomicsLabId = genomicsLabRes.rows[0]!.id;
    const pathologyLabId = pathologyLabRes.rows[0]!.id;

    const piEmail = 'aylin.kaya@agrobiotech.local';
    const researcherEmail = 'emre.demir@agrobiotech.local';
    const pathologistEmail = 'selin.acar@agrobiotech.local';

    const piRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ($1, 'Prof. Dr. Aylin Kaya', 'Baş Araştırmacı (PI) / Laboratuvar Sorumlusu', $2, true)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash
       RETURNING id`,
      [piEmail, passwordHash]
    );

    const researcherRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ($1, 'Dr. Emre Demir', 'Moleküler Biyoloji Araştırmacısı', $2, true)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash
       RETURNING id`,
      [researcherEmail, passwordHash]
    );

    const pathologistRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, title, password_hash, is_active)
       VALUES ($1, 'Doç. Dr. Selin Acar', 'Fitopatoloji Baş Araştırmacısı', $2, true)
       ON CONFLICT (email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             title = EXCLUDED.title,
             password_hash = EXCLUDED.password_hash
       RETURNING id`,
      [pathologistEmail, passwordHash]
    );

    const piUserId = piRes.rows[0]!.id;
    const researcherUserId = researcherRes.rows[0]!.id;
    const pathologistUserId = pathologistRes.rows[0]!.id;

    // Memberships:
    // 1. Prof. Dr. Aylin Kaya -> PI in Genomics Lab (primary) AND Viewer in Pathology Lab (multi-lab user)
    await client.query(
      `INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
       VALUES
         ($1, $3, 'principal_investigator', true, true),
         ($2, $3, 'viewer', false, true),
         ($1, $4, 'researcher', true, true),
         ($2, $5, 'principal_investigator', true, true)
       ON CONFLICT (lab_id, user_id) DO UPDATE
         SET role = EXCLUDED.role,
             is_primary = EXCLUDED.is_primary,
             is_active = EXCLUDED.is_active`,
      [genomicsLabId, pathologyLabId, piUserId, researcherUserId, pathologistUserId]
    );

    // Projects in Genomics Lab (AGRO-GENOMICS-01):
    // Project 1: lab_members access level
    const prj1Res = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1,
         'PRJ-2026-WHEAT-DREB',
         'Ekmeklik Buğdayda DREB2A Gen Düzenlemesi ile Kuraklık Toleransı',
         'CRISPR/Cas9 ribonükleoprotein (RNP) protokolü ile kuraklık stresine dayanıklı hatların geliştirilmesi ve tarla öncesi fizyolojik doğrulaması.',
         'Triticum aestivum L. (Ekmeklik Buğday)',
         'CRISPR/Cas9 Gen Düzenleme ve Abiyotik Stres Fizyolojisi',
         'active',
         'lab_members',
         $2,
         '2026-01-15',
         '2027-06-30'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary
       RETURNING id`,
      [genomicsLabId, piUserId]
    );

    // Project 2: restricted access level (Emre Demir IS assigned)
    const prj2Res = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1,
         'PRJ-2026-TOMATO-SALT',
         'Domates Kök Anaçlarında HKT1;2 Alelifikasyonu ve Tuzluluk Dayanımı',
         'Tuzlu topraklarda verim kaybını önlemeye yönelik iyon homeostazisi hedef genlerinin doku kültürü rejenerasyon hatlarında analizi.',
         'Solanum lycopersicum (Domates)',
         'Moleküler Islah ve Doku Kültürü',
         'active',
         'restricted',
         $2,
         '2026-03-01',
         '2027-09-15'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary
       RETURNING id`,
      [genomicsLabId, piUserId]
    );

    // Project 3: restricted access level (patent-sensitive; Emre Demir is NOT assigned, only PI sees it)
    const prj3Res = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1,
         'PRJ-2026-SUNFLOWER-PATENT',
         'Ayçiçeği Orobanche (Canavar Otu) Direnç Geni Patent Doğrulama Çalışması',
         'Ticari tohumculuk ortaklığı kapsamında kısıtlı erişimli moleküler markör validasyonu.',
         'Helianthus annuus (Ayçiçeği)',
         'Fikri Mülkiyet ve Moleküler Markör Geliştirme',
         'planning',
         'restricted',
         $2,
         '2026-05-01',
         '2027-12-31'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary
       RETURNING id`,
      [genomicsLabId, piUserId]
    );

    // Project 4: in Pathology Lab (PLANT-PATHO-02)
    const prj4Res = await client.query<{ id: string }>(
      `INSERT INTO public.projects (
         lab_id, code, title, summary, crop_species, research_area,
         status, access_level, lead_researcher_id, start_date, target_end_date
       ) VALUES (
         $1,
         'PRJ-2026-CITRUS-TRISTEZA',
         'Turunçgil Tristeza Virüsü (CTV) İzolatlarının RT-qPCR Sekans Karakterizasyonu',
         'Doğu Akdeniz turunçgil bahçelerinden toplanan sürgün örneklerinde viral yük ve genotip dağılımı.',
         'Citrus sinensis (Portakal)',
         'Moleküler Fitopatoloji ve Epidemiyoloji',
         'active',
         'lab_members',
         $2,
         '2026-02-10',
         '2026-12-20'
       )
       ON CONFLICT (lab_id, code) DO UPDATE
         SET title = EXCLUDED.title,
             summary = EXCLUDED.summary
       RETURNING id`,
      [pathologyLabId, pathologistUserId]
    );

    // Project memberships in Genomics Lab
    await client.query(
      `INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
       VALUES
         ($1, $4, $5, 'project_lead'),
         ($1, $4, $6, 'researcher'),
         ($2, $4, $5, 'project_lead'),
         ($2, $4, $6, 'researcher'),
         ($3, $4, $5, 'project_lead')
       ON CONFLICT (project_id, user_id) DO UPDATE
         SET project_role = EXCLUDED.project_role`,
      [
        prj1Res.rows[0]!.id,
        prj2Res.rows[0]!.id,
        prj3Res.rows[0]!.id,
        genomicsLabId,
        piUserId,
        researcherUserId,
      ]
    );

    // Seed biological samples across Genomics Lab and Pathology Lab
    await client.query(
      `INSERT INTO public.samples (
         lab_id,
         project_id,
         scope_type,
         sample_code,
         name,
         sample_type,
         source,
         organism_species,
         genotype_cultivar,
         material_type,
         collection_date,
         responsible_researcher_id,
         status,
         storage_condition,
         storage_location,
         description,
         notes,
         metadata,
         created_by_user_id
       ) VALUES
       (
         $1,
         $3,
         'project',
         'SMP-2026-WHEAT-001',
         'DREB2A-T1 Kuraklık Stresi Bayrak Yaprağı Dokusu',
         'plant_tissue',
         'İklimlendirme Kabini B-04 / PEG-6000 Osmotik Stres Denemesi',
         'Triticum aestivum L. (Ekmeklik Buğday)',
         'Gerek-79 (T1 CRISPR-DREB2A Hat-4)',
         'Bayrak yaprağı meristem dokusu',
         '2026-02-14',
         $8,
         'in_analysis',
         '-80°C Ultra Derin Dondurucu',
         'UFD-01 / Raf-2 / Kutu-A3 / Konum B04',
         'Kuraklık stresi 72. saat örneklemesi; qRT-PCR ekspresyon analizi için sıvı azotta donduruldu.',
         'RNA izolasyonu öncesi RNase-free kriyotüpte bütünlük kontrolü yapıldı.',
         '{"freshWeightMg": 250, "stressDurationHours": 72, "replicate": "R2"}'::jsonb,
         $7
       ),
       (
         $1,
         $3,
         'project',
         'SMP-2026-WHEAT-002',
         'DREB2A-T1 Hedef Bölge Amplikon Sekanslama Genomik DNA',
         'dna_extract',
         'Sera C-12 / T1 Jenerasyon Fide Yaprağı',
         'Triticum aestivum L. (Ekmeklik Buğday)',
         'Gerek-79 (T1 CRISPR-DREB2A Hat-4)',
         'Yüksek molekül ağırlıklı genomik DNA (gDNA)',
         '2026-02-18',
         $7,
         'stored',
         '-20°C Moleküler Arşiv Dondurucusu',
         'FRZ-03 / Raf-1 / Kutu-DNA-09 / Konum D01',
         'CTAB protokolü ile saflaştırılmış CRISPR hedef bölge (on-target / off-target) doğrulama DNA ekstraktı.',
         'NanoDrop A260/A280 oranı 1.87; agaroz jelde tek bant doğrulandı.',
         '{"concentrationNgUl": 142.5, "a260a280": 1.87, "elutionBuffer": "10mM Tris-HCl pH 8.0"}'::jsonb,
         $7
       ),
       (
         $1,
         $4,
         'project',
         'SMP-2026-TOMATO-001',
         'HKT1;2 Tuz Toleranslı Kök Anaç Rejenerasyon Kallusu',
         'tissue_culture',
         'Doku Kültürü Odası TK-02 / 120 mM NaCl Seleksiyon Ortamı',
         'Solanum lycopersicum (Domates)',
         'M82 x Solanum pennellii HKT1;2-B2',
         'Organogenik kök anaç kallus kültürü',
         '2026-03-09',
         $8,
         'registered',
         '+24°C Fotoperiyodik İnkübatör (16s Işık / 8s Karanlık)',
         'INC-02 / Tepsi-4 / Petri-11',
         'MS + 2.0 mg/L BAP + 120 mM NaCl ortamında 3. alt kültürden alınan canlı kallus hattı.',
         'Sürgün indüksiyon aşamasına geçiş için haftalık canlılık takibi yapılıyor.',
         '{"subculturePassage": 3, "naclConcentrationMm": 120, "medium": "MS + 2mg/L BAP"}'::jsonb,
         $8
       ),
       (
         $1,
         $5,
         'project',
         'SMP-2026-SUNF-PAT-001',
         'Orobanche Cumana Irk-G Dirençli F2 Elit Tohum Lotu',
         'seed',
         'Trakya İzolasyon Parseli IP-07 / Kendileme Kese Hasadı',
         'Helianthus annuus (Ayçiçeği)',
         'HA-OR7-PATENT-LINE-09',
         'F2 homozigot dirençli elit tohum',
         '2026-05-12',
         $7,
         'stored',
         '+4°C / %30 Bağıl Nem Germplazm Tohum Kasası',
         'VAULT-01 / Dolap-B / Çekmece-04 / Zarf-19',
         'Ticari patent başvurusu kapsamındaki Or7 markör pozitif elit kendileme hattı tohum örneği.',
         'Yalnızca PI onayıyla moleküler markör doğrulama ekibine çıkış yapılabilir.',
         '{"seedCount": 450, "germinationRatePercent": 96, "moisturePercent": 6.8}'::jsonb,
         $7
       ),
       (
         $2,
         $6,
         'project',
         'SMP-2026-CTV-001',
         'Adana Yüreğir Portakal Sürgün Floem Total RNA İzolatı',
         'rna_extract',
         'Adana Yüreğir Karataş Yolu Bahçe No:14 / Ağaç-08',
         'Citrus sinensis (Portakal)',
         'Washington Navel (Turunç Anacı Üzerinde)',
         'Floem dokusu viral total RNA ekstraktı',
         '2026-02-22',
         $9,
         'in_analysis',
         '-80°C Biyogüvenlik Dondurucusu',
         'BSL2-UFD-01 / Raf-4 / Kutu-CTV-02 / Konum A01',
         'CTV p25 kaplama proteini RT-qPCR kantifikasyonu ve sekanslama için izole edilen viral RNA.',
         'Biyogüvenlik Seviye-2 protokolüne uygun olarak çift katmanlı tüpte muhafaza edilmektedir.',
         '{"rinScore": 8.4, "ctValueP25": 21.3, "biosafetyLevel": "BSL-2"}'::jsonb,
         $9
       )
       ON CONFLICT (lab_id, sample_code) DO UPDATE
         SET name = EXCLUDED.name,
             sample_type = EXCLUDED.sample_type,
             status = EXCLUDED.status,
             storage_condition = EXCLUDED.storage_condition,
             storage_location = EXCLUDED.storage_location,
             description = EXCLUDED.description`,
      [
        genomicsLabId,
        pathologyLabId,
        prj1Res.rows[0]!.id,
        prj2Res.rows[0]!.id,
        prj3Res.rows[0]!.id,
        prj4Res.rows[0]!.id,
        piUserId,
        researcherUserId,
        pathologistUserId,
      ]
    );

    // Seed experiments across Genomics Lab and Pathology Lab
    const exp1Res = await client.query<{ id: string }>(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective, description,
         lead_researcher_id, experiment_type, design_type, design_config,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         treatment_summary, planned_replicates_per_group, start_date, end_date,
         status, metadata, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'EXP-2026-WHEAT-PEG01',
         'DREB2A-T1 Hatlarında PEG-6000 Osmotik Stres Tolerans Deneyi',
         'Farklı PEG-6000 konsantrasyonlarının CRISPR-DREB2A hatlarında yaprak su potansiyeli ve gen ekspresyonu üzerindeki etkisini belirlemek.',
         'Tam faktöriyel düzende kontrol (%0) ve iki osmotik stres dozu (%10 ve %20 PEG-6000) uygulanmaktadır.',
         $3, 'stress_tolerance', 'full_factorial',
         '{"factors": ["genotype", "peg_concentration"], "randomization": "stratified"}'::jsonb,
         'Triticum aestivum L. (Ekmeklik Buğday)',
         'Gerek-79 (T1 CRISPR-DREB2A Hat-4)',
         '14 günlük fide yaprak ve kök dokusu',
         'Her biri 5 fide içeren hidroponik kültür kabı',
         'PEG-6000 (%0 Kontrol, %10, %20)',
         3, '2026-02-10', '2026-03-25', 'active',
         '{"photoperiod": "16/8", "temperatureC": 23}'::jsonb,
         $4
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title,
             status = EXCLUDED.status
       RETURNING id`,
      [genomicsLabId, prj1Res.rows[0]!.id, researcherUserId, piUserId]
    );

    // Patent-restricted experiment (only PI can view/manage)
    await client.query(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective,
         lead_researcher_id, experiment_type, design_type,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         planned_replicates_per_group, start_date, status, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'EXP-2026-SUNF-OR7-01',
         'HA-OR7-PATENT Hattı Orobanche Irk-G Kısıtlı Biyoanalizi',
         'Ticari patent başvurusu kapsamındaki elit tohum lotunun ırk-G parazit direnç doğrulaması.',
         $3, 'pathogen_challenge', 'randomized_complete_block',
         'Helianthus annuus (Ayçiçeği)', 'HA-OR7-PATENT-LINE-09',
         'F2 elit tohum lotu', '1 litrelik steril torf/perlit saksısı',
         4, '2026-05-15', 'planned', $3
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title`,
      [genomicsLabId, prj3Res.rows[0]!.id, piUserId]
    );

    // Pathology Lab experiment
    await client.query(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, objective,
         lead_researcher_id, experiment_type, design_type,
         organism_species, genotype_cultivar, experimental_material, experimental_unit,
         planned_replicates_per_group, start_date, status, created_by_user_id
       ) VALUES (
         $1, $2, 'project', 'EXP-2026-CTV-RTQ01',
         'CTV p25 İzolatları RT-qPCR Viral Yük Kalibrasyon Deneyi',
         'Doğu Akdeniz saha izolatlarının standart eğri üzerinden mutlak viral kopya sayısı tayini.',
         $3, 'molecular_assay', 'completely_randomized',
         'Citrus sinensis (Portakal)', 'Washington Navel',
         'Sürgün floem total RNA ekstraktı', '96-kuyucuklu optik qPCR reaksiyon tüpü',
         3, '2026-02-25', 'active', $3
       )
       ON CONFLICT (lab_id, experiment_code) DO UPDATE
         SET title = EXCLUDED.title`,
      [pathologyLabId, prj4Res.rows[0]!.id, pathologistUserId]
    );

    const exp1Id = exp1Res.rows[0]!.id;

    // Seed groups for EXP-2026-WHEAT-PEG01 if none exist
    const existingGroupCountRes = await client.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.experiment_groups WHERE experiment_id = $1`,
      [exp1Id]
    );
    if ((existingGroupCountRes.rows[0]?.cnt ?? 0) === 0) {
      const gCtrlRes = await client.query<{ id: string }>(
        `INSERT INTO public.experiment_groups (
           experiment_id, lab_id, group_code, name, group_type,
           treatment_name, treatment_dose, treatment_unit, experimental_unit,
           replicate_count, description, display_order, created_by_user_id
         ) VALUES (
           $1, $2, 'G-CTRL', 'Kontrol Grubu (%0 PEG)', 'control',
           'Hoagland Besin Solüsyonu (PEG Yok)', 0, '% (w/v)',
           'Hidroponik kap (5 fide)', 3, 'Osmotik stres uygulanmayan referans kontrol grubu.', 1, $3
         ) RETURNING id`,
        [exp1Id, genomicsLabId, researcherUserId]
      );

      const gTreatRes = await client.query<{ id: string }>(
        `INSERT INTO public.experiment_groups (
           experiment_id, lab_id, group_code, name, group_type,
           treatment_name, treatment_dose, treatment_unit, experimental_unit,
           replicate_count, description, display_order, created_by_user_id
         ) VALUES (
           $1, $2, 'G-PEG15', 'Orta Stres Grubu (%15 PEG-6000)', 'treatment',
           'PEG-6000 Osmotik Stres', 15, '% (w/v)',
           'Hidroponik kap (5 fide)', 3, '72 saat %15 PEG-6000 uygulaması.', 2, $3
         ) RETURNING id`,
        [exp1Id, genomicsLabId, researcherUserId]
      );

      const gCtrlId = gCtrlRes.rows[0]!.id;
      const gTreatId = gTreatRes.rows[0]!.id;

      for (let r = 1; r <= 3; r += 1) {
        await client.query(
          `INSERT INTO public.experiment_replicates (
             experiment_id, group_id, lab_id, replicate_number, replicate_code,
             experimental_unit_label, status, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, 'completed', $7)`,
          [exp1Id, gCtrlId, genomicsLabId, r, `G-CTRL-R${r}`, `Hidroponik Kap C-${r}`, researcherUserId]
        );
        await client.query(
          `INSERT INTO public.experiment_replicates (
             experiment_id, group_id, lab_id, replicate_number, replicate_code,
             experimental_unit_label, status, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, 'in_progress', $7)`,
          [exp1Id, gTreatId, genomicsLabId, r, `G-PEG15-R${r}`, `Hidroponik Kap T-${r}`, researcherUserId]
        );
      }

      const wheatSampleRes = await client.query<{ id: string }>(
        `SELECT id FROM public.samples WHERE lab_id = $1 AND sample_code = 'SMP-2026-WHEAT-001' LIMIT 1`,
        [genomicsLabId]
      );
      if (wheatSampleRes.rows[0]) {
        await client.query(
          `INSERT INTO public.experiment_samples (
             experiment_id, sample_id, lab_id, group_id, usage_role, notes, is_active, linked_by_user_id
           ) VALUES (
             $1, $2, $3, $4, 'treatment_sample',
             '72. saat bayrak yaprağı dokusu qRT-PCR analizine aktarıldı.', true, $5
           )`,
          [exp1Id, wheatSampleRes.rows[0].id, genomicsLabId, gTreatId, researcherUserId]
        );
      }

      // Y5: Seed Protocols & ELN Entries
      const proto1Res = await client.query<{ id: string }>(
        `INSERT INTO public.protocols (
           lab_id, protocol_code, title, description, purpose, category,
           organism_or_material, status, current_version_number, created_by_user_id
         ) VALUES (
           $1, 'PRT-GEN-PEG-01', 'Buğday Fidelerinde PEG-6000 Osmotik Stres Protokolü',
           'Hidroponik kültürde PEG-6000 ile kontrollü kuraklık stresi uygulama standardı.',
           'Tekrarlanabilir osmotik potansiyel (-0.8 MPa) altında gen ekspresyonu ve fizyolojik tepki ölçümü.',
           'stress_tolerance', 'Triticum aestivum L. (21 günlük fide)', 'active', 2, $2
         ) RETURNING id`,
        [genomicsLabId, piUserId]
      );
      const proto1Id = proto1Res.rows[0]!.id;

      await client.query(
        `INSERT INTO public.protocol_versions (
           protocol_id, lab_id, version_number, title_snapshot, change_summary,
           steps, materials, chemicals, equipment, parameters, notes, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'Buğday Fidelerinde PEG-6000 Osmotik Stres Protokolü', 'İlk standart sürüm',
           $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb,
           'İlk validasyon serisi.', $8
         )`,
        [
          proto1Id,
          genomicsLabId,
          JSON.stringify([
            { stepNumber: 1, title: 'Tohum sterilizasyonu', instruction: '%70 etanol ve %2 NaOCl ile yüzey sterilizasyonu', durationMinutes: 15, temperatureC: 22 },
            { stepNumber: 2, title: 'Hoagland ortamına aktarım', instruction: '1/2 Hoagland besin çözeltisinde 14 gün büyütme', durationMinutes: 20160, temperatureC: 24 },
          ]),
          JSON.stringify([{ name: 'Hidroponik kap', quantity: '12', unit: 'adet' }]),
          JSON.stringify([{ name: 'PEG-6000', concentration: '%15 (w/v)', volume: '2 L' }]),
          JSON.stringify([{ name: 'İklimlendirme kabini', settings: '24°C, 16/8 saat fotoperiyot' }]),
          JSON.stringify({ temperatureC: 24, photoperiod: '16/8' }),
          piUserId,
        ]
      );

      const proto1V2Res = await client.query<{ id: string }>(
        `INSERT INTO public.protocol_versions (
           protocol_id, lab_id, version_number, title_snapshot, change_summary,
           steps, materials, chemicals, equipment, parameters, notes, created_by_user_id
         ) VALUES (
           $1, $2, 2, 'Buğday Fidelerinde PEG-6000 Osmotik Stres Protokolü', '72. saat örnekleme ve pH 5.8 sabitleme eklendi',
           $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb,
           'Güncel laboratuvar SOP.', $8
         ) RETURNING id`,
        [
          proto1Id,
          genomicsLabId,
          JSON.stringify([
            { stepNumber: 1, title: 'Tohum sterilizasyonu', instruction: '%70 etanol (1 dk) ve %2 NaOCl (12 dk) ile yüzey sterilizasyonu', durationMinutes: 13, temperatureC: 22 },
            { stepNumber: 2, title: 'Hoagland ortamı pH ayarı', instruction: '1/2 Hoagland çözeltisini pH 5.8 değerine tamponla', durationMinutes: 20, temperatureC: 22 },
            { stepNumber: 3, title: 'PEG-6000 uygulaması ve örnekleme', instruction: '72. saatte bayrak yaprağı dokusunu sıvı azotta dondur', durationMinutes: 4320, temperatureC: 24 },
          ]),
          JSON.stringify([{ name: 'Hidroponik kap', quantity: '12', unit: 'adet' }, { name: 'Kriyo tüp (2 mL)', quantity: '48', unit: 'adet' }]),
          JSON.stringify([{ name: 'PEG-6000', concentration: '%15 (w/v)', volume: '2 L' }, { name: 'Sıvı Azot', concentration: 'Saf', volume: '5 L' }]),
          JSON.stringify([{ name: 'İklimlendirme kabini', settings: '24°C, %60 nem, 16/8 fotoperiyot' }, { name: 'pH Metre', settings: '2 nokta kalibrasyonlu' }]),
          JSON.stringify({ temperatureC: 24, pH: 5.8, samplingHours: [0, 24, 72] }),
          researcherUserId,
        ]
      );
      const proto1V2Id = proto1V2Res.rows[0]!.id;

      await client.query(
        `INSERT INTO public.protocols (
           lab_id, protocol_code, title, description, purpose, category,
           organism_or_material, status, current_version_number, created_by_user_id
         ) VALUES (
           $1, 'PRT-GEN-RNA-02', 'Bitki Dokusundan Toplam RNA İzolasyonu (Taslak)',
           'TRIzol tabanlı RNA izolasyonu ve DNaz muamelesi.', 'qRT-PCR öncesi yüksek saflıkta RNA eldesi.',
           'molecular_biology', 'Yaprak dokusu (100 mg)', 'draft', 0, $2
         )`,
        [genomicsLabId, researcherUserId]
      );

      const eln1Res = await client.query<{ id: string }>(
        `INSERT INTO public.eln_entries (
           lab_id, experiment_id, entry_code, title, entry_type, content,
           recorded_at, protocol_id, protocol_version_id, materials_and_equipment,
           observations_and_results, measurements, tags, status, created_by_user_id, finalized_by_user_id
         ) VALUES (
           $1, $2, 'ELN-2026-WHEAT-001', '72. Saat PEG-6000 Stres Uygulaması ve Yaprak Örneklemesi',
           'procedure_log',
           'G-CTRL ve G-PEG15 gruplarındaki fideler 72. saat sonunda incelendi. Bayrak yaprağı örnekleri sıvı azot ile sabitlendi.',
           '2026-03-18T10:30:00Z', $3, $4,
           'Hidroponik kaplar, pH metre, %15 PEG-6000 çözeltisi, kriyo tüpler',
           'PEG15 grubunda belirgin yaprak kıvrılması ve turgor kaybı gözlendi; kontrol grubu sağlıklı.',
           $5::jsonb, ARRAY['peg6000', 'bayrak-yaprak', '72h'], 'draft', $6, NULL
         ) RETURNING id`,
        [
          genomicsLabId,
          exp1Id,
          proto1Id,
          proto1V2Id,
          JSON.stringify([
            { parameterName: 'Ortam pH', value: '5.82', unit: 'pH', notes: 'Hedef aralık içinde' },
            { parameterName: 'RWC (Bağıl Su İçeriği)', value: '61.4', unit: '%', notes: 'G-PEG15 ortalaması' },
          ]),
          researcherUserId,
        ]
      );

      if (wheatSampleRes.rows[0]) {
        await client.query(
          `INSERT INTO public.eln_entry_samples (
             eln_entry_id, sample_id, lab_id, notes, linked_by_user_id, is_active
           ) VALUES ($1, $2, $3, '72. saat doku örneği defter kaydına bağlandı.', $4, true)`,
          [eln1Res.rows[0]!.id, wheatSampleRes.rows[0].id, genomicsLabId, researcherUserId]
        );
      }

      await client.query(
        `UPDATE public.eln_entries
         SET status = 'finalized',
             finalized_by_user_id = $2
         WHERE id = $1`,
        [eln1Res.rows[0]!.id, researcherUserId]
      );

      await client.query(
        `INSERT INTO public.eln_entries (
           lab_id, experiment_id, entry_code, title, entry_type, content,
           recorded_at, protocol_id, protocol_version_id, materials_and_equipment,
           observations_and_results, measurements, tags, status, created_by_user_id
         ) VALUES (
           $1, $2, 'ELN-2026-WHEAT-002', 'Prolin Birikimi Spektrofotometrik Ön Ölçüm (Taslak)',
           'measurement',
           'Ninhidrin reaksiyonu sonrası 520 nm absorbans okumaları başlatıldı. Tekerrür ortalamaları hesaplanıyor.',
           '2026-03-19T14:15:00Z', $3, $4,
           'UV-Vis Spektrofotometre, 96-kuyucuklu mikroplaka',
           'Ön okumalar PEG15 grubunda ~3.2 kat artışa işaret ediyor.',
           $5::jsonb, ARRAY['prolin', 'spektrofotometre'], 'draft', $6
         )`,
        [
          genomicsLabId,
          exp1Id,
          proto1Id,
          proto1V2Id,
          JSON.stringify([
            { parameterName: 'Absorbans (520 nm)', value: '0.742', unit: 'OD' },
          ]),
          researcherUserId,
        ]
      );

      // Pathology Lab ELN seed
      const pathExpRes = await client.query<{ id: string }>(
        `SELECT id FROM public.experiments WHERE lab_id = $1 AND experiment_code = 'EXP-2026-CTV-RTQ01' LIMIT 1`,
        [pathologyLabId]
      );
      if (pathExpRes.rows[0]) {
        await client.query(
          `INSERT INTO public.eln_entries (
             lab_id, experiment_id, entry_code, title, entry_type, content,
             recorded_at, observations_and_results, measurements, tags, status, created_by_user_id, finalized_by_user_id
           ) VALUES (
             $1, $2, 'ELN-2026-CTV-001', 'CTV Kılıf Proteini RT-qPCR Amplifikasyon Kaydı',
             'result',
             'TaqMan prob seti ile 40 döngü RT-qPCR çalıştırıldı. Pozitif ve negatif kontroller doğrulandı.',
             '2026-04-02T11:00:00Z',
             'CTV pozitif örneklerde Ct 19.4 değerinde net amplifikasyon alındı.',
             $3::jsonb, ARRAY['ctv', 'rt-qpcr'], 'finalized', $4, $4
           )`,
          [
            pathologyLabId,
            pathExpRes.rows[0].id,
            JSON.stringify([{ parameterName: 'Ct Değeri', value: '19.4', unit: 'cycle' }]),
            pathologistUserId,
          ]
        );
      }
    }

    // Y6: Inventory, Lots, Storage Locations & Stock Movements seed
    const existingInvCheck = await client.query<{ id: string }>(
      `SELECT id FROM public.inventory_items WHERE lab_id = $1 AND item_code = 'INV-GEN-PEG6000' LIMIT 1`,
      [genomicsLabId]
    );
    if (existingInvCheck.rowCount === 0) {
      const roomRes = await client.query<{ id: string }>(
        `INSERT INTO public.storage_locations (
           lab_id, location_code, name, location_type, temperature_condition, created_by_user_id
         ) VALUES ($1, 'LOC-GEN-RM01', 'Moleküler Biyoloji Hazırlık Odası', 'room', '20-24 °C', $2)
         RETURNING id`,
        [genomicsLabId, piUserId]
      );
      const roomId = roomRes.rows[0]!.id;

      const cabRes = await client.query<{ id: string }>(
        `INSERT INTO public.storage_locations (
           lab_id, parent_location_id, location_code, name, location_type, temperature_condition, created_by_user_id
         ) VALUES ($1, $2, 'LOC-GEN-CAB01', 'Kimyasal Dolabı A', 'cabinet', 'Oda Sıcaklığı (Kuru)', $3)
         RETURNING id`,
        [genomicsLabId, roomId, piUserId]
      );
      const cabId = cabRes.rows[0]!.id;

      const frzRes = await client.query<{ id: string }>(
        `INSERT INTO public.storage_locations (
           lab_id, parent_location_id, location_code, name, location_type, temperature_condition, created_by_user_id
         ) VALUES ($1, $2, 'LOC-GEN-FRZ01', '-20°C Derin Dondurucu', 'freezer', '-20 °C', $3)
         RETURNING id`,
        [genomicsLabId, roomId, piUserId]
      );
      const frzId = frzRes.rows[0]!.id;

      const patRoomRes = await client.query<{ id: string }>(
        `INSERT INTO public.storage_locations (
           lab_id, location_code, name, location_type, temperature_condition, created_by_user_id
         ) VALUES ($1, 'LOC-PAT-RM01', 'Patoloji Reaktif Odası', 'room', '4 °C / -20 °C', $2)
         RETURNING id`,
        [pathologyLabId, pathologistUserId]
      );
      const patRoomId = patRoomRes.rows[0]!.id;

      const pegItemRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_items (
           lab_id, item_code, name, category, material_type, manufacturer, supplier,
           catalog_number, cas_number, molecular_formula, molecular_weight, purity_or_concentration,
           base_unit, critical_stock_level, storage_conditions, hazard_info, description, created_by_user_id
         ) VALUES (
           $1, 'INV-GEN-PEG6000', 'Polietilen Glikol 6000 (PEG-6000)', 'Ozmotik Stres Ajanları', 'chemical',
           'Merck', 'Sigma-Aldrich Türkiye', '8.07491', '25322-68-3', 'H(OCH2CH2)nOH', '~6000 g/mol', '%99+ Saflık',
           'g', 100, 'Kuru ve serin ortamda ağzı sıkıca kapalı', 'Düşük tehlike; toz solunmasından kaçının',
           'Kuraklık stresi denemelerinde ozmotik potansiyel ayarlamak için kullanılır.', $2
         ) RETURNING id`,
        [genomicsLabId, piUserId]
      );
      const pegItemId = pegItemRes.rows[0]!.id;

      const msItemRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_items (
           lab_id, item_code, name, category, material_type, manufacturer, supplier,
           catalog_number, base_unit, critical_stock_level, storage_conditions, description, created_by_user_id
         ) VALUES (
           $1, 'INV-GEN-MSMEDIA', 'Murashige & Skoog (MS) Bazal Besiyeri', 'Doku Kültürü Besiyerleri', 'media_component',
           'Duchefa Biochemie', 'BioLab Tedarik', 'M0222', 'g', 200, '2-8 °C, nemden koruyun',
           'Bitki doku kültürü ve sentetik tohum rejenerasyon ortamı.', $2
         ) RETURNING id`,
        [genomicsLabId, researcherUserId]
      );
      const msItemId = msItemRes.rows[0]!.id;

      const tipItemRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_items (
           lab_id, item_code, name, category, material_type, manufacturer, supplier,
           catalog_number, base_unit, critical_stock_level, storage_conditions, description, created_by_user_id
         ) VALUES (
           $1, 'INV-GEN-TIP200', '200 µL Filtreli Pipet Ucu (Steril)', 'Genel Sarf Malzemeleri', 'consumable',
           'Eppendorf', 'Analitik Lab', '0030078551', 'kutu', 5, 'Oda sıcaklığı',
           'DNaz/RNaz içermeyen steril filtreli pipet ucu (96 adet/kutu).', $2
         ) RETURNING id`,
        [genomicsLabId, researcherUserId]
      );
      const tipItemId = tipItemRes.rows[0]!.id;

      const taqItemRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_items (
           lab_id, item_code, name, category, material_type, manufacturer, supplier,
           catalog_number, purity_or_concentration, base_unit, critical_stock_level, storage_conditions, created_by_user_id
         ) VALUES (
           $1, 'INV-PAT-TAQMAN', 'RT-qPCR Master Mix (2X)', 'Moleküler Tanı Reaktifleri', 'chemical',
           'Thermo Fisher', 'GenMed', '4444557', '2X Konsantre', 'mL', 5, '-20 °C karanlıkta', $2
         ) RETURNING id`,
        [pathologyLabId, pathologistUserId]
      );
      const taqItemId = taqItemRes.rows[0]!.id;

      // Lots
      const pegLot1Res = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_lots (
           lab_id, inventory_item_id, lot_number, manufacturer, supplier,
           purchase_date, received_date, expiration_date, initial_quantity, current_quantity,
           unit, storage_location_id, status, document_reference, created_by_user_id
         ) VALUES (
           $1, $2, 'LOT-PEG-2026A', 'Merck', 'Sigma-Aldrich Türkiye',
           CURRENT_DATE - 30, CURRENT_DATE - 25, CURRENT_DATE + 180, 500, 0,
           'g', $3, 'active', 'COA-2026-PEG-881', $4
         ) RETURNING id`,
        [genomicsLabId, pegItemId, cabId, piUserId]
      );
      const pegLot1Id = pegLot1Res.rows[0]!.id;

      const pegLot2Res = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_lots (
           lab_id, inventory_item_id, lot_number, manufacturer, supplier,
           purchase_date, received_date, expiration_date, initial_quantity, current_quantity,
           unit, storage_location_id, status, created_by_user_id
         ) VALUES (
           $1, $2, 'LOT-PEG-2025B', 'Merck', 'Sigma-Aldrich Türkiye',
           CURRENT_DATE - 360, CURRENT_DATE - 350, CURRENT_DATE + 12, 250, 0,
           'g', $3, 'active', $4
         ) RETURNING id`,
        [genomicsLabId, pegItemId, cabId, piUserId]
      );
      const pegLot2Id = pegLot2Res.rows[0]!.id;

      const msLotRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_lots (
           lab_id, inventory_item_id, lot_number, manufacturer, supplier,
           purchase_date, received_date, expiration_date, initial_quantity, current_quantity,
           unit, storage_location_id, status, created_by_user_id
         ) VALUES (
           $1, $2, 'LOT-MS-2026A', 'Duchefa Biochemie', 'BioLab Tedarik',
           CURRENT_DATE - 45, CURRENT_DATE - 40, CURRENT_DATE + 240, 150, 0,
           'g', $3, 'active', $4
         ) RETURNING id`,
        [genomicsLabId, msItemId, frzId, researcherUserId]
      );
      const msLotId = msLotRes.rows[0]!.id;

      const tipLotRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_lots (
           lab_id, inventory_item_id, lot_number, manufacturer, supplier,
           received_date, initial_quantity, current_quantity, unit, storage_location_id, status, created_by_user_id
         ) VALUES (
           $1, $2, 'LOT-TIP-01', 'Eppendorf', 'Analitik Lab',
           CURRENT_DATE - 20, 20, 0, 'kutu', $3, 'active', $4
         ) RETURNING id`,
        [genomicsLabId, tipItemId, roomId, researcherUserId]
      );
      const tipLotId = tipLotRes.rows[0]!.id;

      const taqLotRes = await client.query<{ id: string }>(
        `INSERT INTO public.inventory_lots (
           lab_id, inventory_item_id, lot_number, manufacturer, supplier,
           received_date, expiration_date, initial_quantity, current_quantity, unit, storage_location_id, status, created_by_user_id
         ) VALUES (
           $1, $2, 'LOT-TAQ-2026A', 'Thermo Fisher', 'GenMed',
           CURRENT_DATE - 15, CURRENT_DATE + 150, 10, 0, 'mL', $3, 'active', $4
         ) RETURNING id`,
        [pathologyLabId, taqItemId, patRoomId, pathologistUserId]
      );
      const taqLotId = taqLotRes.rows[0]!.id;

      // Location history
      await client.query(
        `INSERT INTO public.inventory_lot_location_history (lab_id, lot_id, from_location_id, to_location_id, moved_by_user_id, reason)
         VALUES
           ($1, $2, NULL, $3, $4, 'İlk lot yerleşimi'),
           ($1, $5, NULL, $3, $4, 'İlk lot yerleşimi'),
           ($1, $6, NULL, $7, $8, 'İlk lot yerleşimi'),
           ($1, $9, NULL, $10, $8, 'İlk lot yerleşimi')`,
        [genomicsLabId, pegLot1Id, cabId, piUserId, pegLot2Id, msLotId, frzId, researcherUserId, tipLotId, roomId]
      );

      // Initial stock movements
      await client.query(
        `INSERT INTO public.inventory_stock_movements (lab_id, inventory_item_id, lot_id, movement_type, direction, quantity, unit, performed_by_user_id, notes)
         VALUES
           ($1, $2, $3, 'initial_stock', 1, 500, 'g', $4, 'Başlangıç stoğu'),
           ($1, $2, $5, 'initial_stock', 1, 250, 'g', $4, 'Başlangıç stoğu'),
           ($1, $6, $7, 'initial_stock', 1, 150, 'g', $8, 'Başlangıç stoğu'),
           ($1, $9, $10, 'initial_stock', 1, 20, 'kutu', $8, 'Başlangıç stoğu'),
           ($11, $12, $13, 'initial_stock', 1, 10, 'mL', $14, 'Başlangıç stoğu')`,
        [
          genomicsLabId, pegItemId, pegLot1Id, piUserId, pegLot2Id,
          msItemId, msLotId, researcherUserId,
          tipItemId, tipLotId,
          pathologyLabId, taqItemId, taqLotId, pathologistUserId,
        ]
      );

      // Link usage to EXP-2026-WHEAT-PEG01 & ELN-2026-WHEAT-001
      const wheatExpSeed = await client.query<{ id: string; project_id: string }>(
        `SELECT id, project_id FROM public.experiments WHERE lab_id = $1 AND experiment_code = 'EXP-2026-WHEAT-PEG01' LIMIT 1`,
        [genomicsLabId]
      );
      const wheatElnSeed = await client.query<{ id: string }>(
        `SELECT id FROM public.eln_entries WHERE lab_id = $1 AND entry_code = 'ELN-2026-WHEAT-001' LIMIT 1`,
        [genomicsLabId]
      );
      if (wheatExpSeed.rows[0]) {
        await client.query(
          `INSERT INTO public.inventory_stock_movements (
             lab_id, inventory_item_id, lot_id, movement_type, direction, quantity, unit,
             performed_by_user_id, notes, project_id, experiment_id, eln_entry_id
           ) VALUES (
             $1, $2, $3, $4, -1, 75, 'g', $5,
             '%15 PEG-6000 çözeltisi hazırlığı için kullanıldı.',
             $6, $7, $8
           )`,
          [
            genomicsLabId,
            pegItemId,
            pegLot1Id,
            wheatElnSeed.rows[0] ? 'eln_use' : 'experiment_use',
            researcherUserId,
            wheatExpSeed.rows[0].project_id,
            wheatExpSeed.rows[0].id,
            wheatElnSeed.rows[0]?.id ?? null,
          ]
        );
        await client.query(
          `INSERT INTO public.inventory_stock_movements (
             lab_id, inventory_item_id, lot_id, movement_type, direction, quantity, unit,
             performed_by_user_id, notes, project_id, experiment_id
           ) VALUES (
             $1, $2, $3, 'experiment_use', -1, 3, 'kutu', $4,
             'Tekerrür çözelti aktarımları için tüketildi.',
             $5, $6
           )`,
          [
            genomicsLabId,
            tipItemId,
            tipLotId,
            researcherUserId,
            wheatExpSeed.rows[0].project_id,
            wheatExpSeed.rows[0].id,
          ]
        );
      }
    }

    // ------------------------------------------------------------------------
    // Y7: Equipment & Instruments Management seed data
    // ------------------------------------------------------------------------
    const existingEquipment = await client.query<{ id: string }>(
      `SELECT id FROM public.equipment WHERE lab_id = $1 AND equipment_code = 'EQ-GEN-PCR01' LIMIT 1`,
      [genomicsLabId]
    );

    if (existingEquipment.rowCount === 0) {
      const pcrRes = await client.query<{ id: string }>(
        `INSERT INTO public.equipment (
           lab_id, equipment_code, name, category, brand, model, serial_number,
           manufacturer, supplier, purchase_date, installation_date, warranty_end_date,
           physical_location, responsible_user_id, technical_specs, usage_instructions,
           description, requires_calibration, calibration_interval_days, maintenance_interval_days,
           status, created_by_user_id
         ) VALUES (
           $1, 'EQ-GEN-PCR01', 'Thermal Cycler Pro 96', 'PCR / Amplifikasyon',
           'Bio-Rad', 'C1000 Touch', 'SN-BR-96001',
           'Bio-Rad Laboratories', 'GenomLab Tedarik',
           CURRENT_DATE - 365, CURRENT_DATE - 350, CURRENT_DATE + 365,
           'Genomik Lab - Moleküler Tezgah 1', $2,
           '96 kuyucuklu blok, 4-100°C sıcaklık aralığı, ±0.2°C doğruluk, 5°C/sn ısıtma hızı.',
           'Çalıştırmadan önce kapak kilidini kontrol edin ve protokol sıcaklığını doğrulayın.',
           'Rutin PCR ve qPCR ön amplifikasyon cihazı.',
           true, 180, 90,
           'active', $2
         ) RETURNING id`,
        [genomicsLabId, piUserId]
      );
      const pcrId = pcrRes.rows[0]!.id;

      const specRes = await client.query<{ id: string }>(
        `INSERT INTO public.equipment (
           lab_id, equipment_code, name, category, brand, model, serial_number,
           manufacturer, supplier, purchase_date, installation_date, warranty_end_date,
           physical_location, responsible_user_id, technical_specs, usage_instructions,
           description, requires_calibration, calibration_interval_days, maintenance_interval_days,
           status, created_by_user_id
         ) VALUES (
           $1, 'EQ-GEN-SPEC01', 'UV-Vis Spektrofotometre', 'Spektroskopi',
           'Thermo Scientific', 'NanoDrop One', 'SN-ND-20418',
           'Thermo Fisher Scientific', 'Analitik Çözümler A.Ş.',
           CURRENT_DATE - 500, CURRENT_DATE - 480, CURRENT_DATE + 180,
           'Genomik Lab - Ölçüm İstasyonu', $2,
           '190-850 nm dalga boyu aralığı, 1-2 µL numune hacmi.',
           'Ölçüm öncesi kaideyi distile su ile temizleyin ve blank alın.',
           'Nükleik asit ve protein konsantrasyon ölçüm cihazı (kalibrasyon süresi dolmuş örnek).',
           true, 180, 120,
           'active', $3
         ) RETURNING id`,
        [genomicsLabId, researcherUserId, piUserId]
      );
      const specId = specRes.rows[0]!.id;

      await client.query(
        `INSERT INTO public.equipment (
           lab_id, equipment_code, name, category, brand, model, serial_number,
           manufacturer, physical_location, responsible_user_id,
           requires_calibration, maintenance_interval_days, status, created_by_user_id
         ) VALUES (
           $1, 'EQ-PAT-INC01', 'İnkübatör Kabini 250L', 'İnkübasyon',
           'Memmert', 'IN260', 'SN-MM-26011',
           'Memmert GmbH', 'Fitopatoloji Lab - Kültür Odası', $2,
           false, 90, 'active', $2
         )`,
        [pathologyLabId, pathologistUserId]
      );

      // Valid calibration for PCR01, expired calibration for SPEC01
      await client.query(
        `INSERT INTO public.equipment_calibration_records (
           lab_id, equipment_id, calibration_date, performed_by, method,
           reference_standard, result, acceptance_status, certificate_reference,
           valid_until, next_calibration_date, notes, created_by_user_id
         ) VALUES
           ($1, $2, CURRENT_DATE - 30, 'TÜBİTAK UME Yetkili Kalibrasyon', 'Çok noktalı blok sıcaklık doğrulaması',
            'NIST İzlenebilir Termokupl Ref-96', 'Tüm kuyucuklarda sapma < ±0.15°C', 'passed',
            'CAL-2026-PCR01-01', CURRENT_DATE + 150, CURRENT_DATE + 150,
            'Yıllık periyodik kalibrasyon başarıyla tamamlandı.', $4),
           ($1, $3, CURRENT_DATE - 210, 'Analitik Kalibrasyon Servisi', 'Holmium oksit dalga boyu testi',
            'NIST SRM 2034', '260 nm ve 280 nm doğrulaması tamamlandı', 'passed',
            'CAL-2025-SPEC01-02', CURRENT_DATE - 30, CURRENT_DATE - 30,
            'Geçerlilik süresi dolduğu için yenileme bekleniyor.', $4)`,
        [genomicsLabId, pcrId, specId, piUserId]
      );

      // Maintenance record for PCR01
      await client.query(
        `INSERT INTO public.equipment_maintenance_records (
           lab_id, equipment_id, maintenance_type, reason, start_date, end_date,
           performed_by, actions_taken, outcome, next_maintenance_date, notes, created_by_user_id
         ) VALUES (
           $1, $2, 'periodic', 'Üç aylık fan ve ısıtma bloğu bakımı',
           CURRENT_DATE - 20, CURRENT_DATE - 20, 'Bio-Rad Teknik Servis',
           'Soğutma fanı temizlendi, ısıtıcı kapak contası kontrol edildi.',
           'Cihaz tam performansla çalışıyor.', CURRENT_DATE + 70,
           'Planlı bakım zamanında tamamlandı.', $3
         )`,
        [genomicsLabId, pcrId, piUserId]
      );

      const wheatExpForEq = await client.query<{ id: string; project_id: string }>(
        `SELECT id, project_id FROM public.experiments WHERE lab_id = $1 AND experiment_code = 'EXP-2026-WHEAT-PEG01' LIMIT 1`,
        [genomicsLabId]
      );
      const wheatElnForEq = await client.query<{ id: string }>(
        `SELECT id FROM public.eln_entries WHERE lab_id = $1 AND entry_code = 'ELN-2026-WHEAT-001' LIMIT 1`,
        [genomicsLabId]
      );

      const resInsert = await client.query<{ id: string }>(
        `INSERT INTO public.equipment_reservations (
           lab_id, equipment_id, reserved_by_user_id, start_time, end_time,
           purpose, project_id, experiment_id, status, reviewed_by_user_id, reviewed_at
         ) VALUES (
           $1, $2, $3,
           now() + interval '1 day', now() + interval '1 day 2 hours',
           'Buğday stres yanıtı PCR amplifikasyonu', $4, $5,
           'approved', $6, now()
         ) RETURNING id`,
        [
          genomicsLabId,
          pcrId,
          researcherUserId,
          wheatExpForEq.rows[0]?.project_id ?? null,
          wheatExpForEq.rows[0]?.id ?? null,
          piUserId,
        ]
      );

      await client.query(
        `INSERT INTO public.equipment_usage_logs (
           lab_id, equipment_id, user_id, reservation_id, project_id, experiment_id, eln_entry_id,
           started_at, ended_at, purpose, pre_use_condition, post_use_condition, status
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           now() - interval '3 hours', now() - interval '1 hour',
           'PEG-6000 deneyi için örnek ön amplifikasyonu',
           'Blok temiz, kapak kilidi sorunsuz',
           'Çalışma sorunsuz tamamlandı, blok temizlendi',
           'completed'
         )`,
        [
          genomicsLabId,
          pcrId,
          researcherUserId,
          resInsert.rows[0]!.id,
          wheatExpForEq.rows[0]?.project_id ?? null,
          wheatExpForEq.rows[0]?.id ?? null,
          wheatElnForEq.rows[0]?.id ?? null,
        ]
      );
    }

    // ------------------------------------------------------------------------
    // Y8: Scientific Data & Measurements seed data
    // ------------------------------------------------------------------------
    const existingDataset = await client.query<{ id: string }>(
      `SELECT id FROM public.scientific_datasets WHERE lab_id = $1 AND dataset_code = 'DS-2026-WHEAT-01' LIMIT 1`,
      [genomicsLabId]
    );

    if (existingDataset.rowCount === 0) {
      const wheatExpY8 = await client.query<{ id: string; project_id: string }>(
        `SELECT id, project_id FROM public.experiments WHERE lab_id = $1 AND experiment_code = 'EXP-2026-WHEAT-PEG01' LIMIT 1`,
        [genomicsLabId]
      );
      const wheatElnY8 = await client.query<{ id: string }>(
        `SELECT id FROM public.eln_entries WHERE lab_id = $1 AND entry_code = 'ELN-2026-WHEAT-001' LIMIT 1`,
        [genomicsLabId]
      );
      const wheatSampleY8 = await client.query<{ id: string }>(
        `SELECT id FROM public.samples WHERE lab_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [genomicsLabId]
      );
      const wheatUsageY8 = await client.query<{ id: string }>(
        `SELECT id FROM public.equipment_usage_logs WHERE lab_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [genomicsLabId]
      );

      const dsRes = await client.query<{ id: string }>(
        `INSERT INTO public.scientific_datasets (
           lab_id, dataset_code, title, description, project_id, scope_type, experiment_id, eln_entry_id,
           dataset_type, data_source, status, tags, created_by_user_id
         ) VALUES (
           $1, 'DS-2026-WHEAT-01', 'Buğday PEG-6000 Fide Morfometri Veri Seti',
           'Kuraklık stresi altında kök/sürgün uzaması ve canlılık gözlem ölçümleri.',
           $2, CASE WHEN $2::uuid IS NOT NULL THEN 'project' ELSE 'lab_unassigned' END, $3, $4, 'morphometric', 'manual', 'draft',
           ARRAY['buğday', 'peg-6000', 'morfometri'], $5
         ) RETURNING id`,
        [
          genomicsLabId,
          wheatExpY8.rows[0]?.project_id ?? null,
          wheatExpY8.rows[0]?.id ?? null,
          wheatElnY8.rows[0]?.id ?? null,
          researcherUserId,
        ]
      );
      const dsId = dsRes.rows[0]!.id;

      const rootVarRes = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, measurement_method, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'ROOT_LEN', 'Kök Uzunluğu', 'Ana kök uzunluğu ölçümü', 'decimal', 'cm',
           0, 100, 2, true, 'Dijital kumpas ölçümü', 1, $3
         ) RETURNING id`,
        [genomicsLabId, dsId, researcherUserId]
      );
      const shootVarRes = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type, unit,
           min_value, max_value, decimal_precision, is_required, measurement_method, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'SHOOT_LEN', 'Sürgün Uzunluğu', 'Tepe sürgün uzunluğu', 'decimal', 'cm',
           0, 100, 2, true, 'Dijital kumpas ölçümü', 2, $3
         ) RETURNING id`,
        [genomicsLabId, dsId, researcherUserId]
      );
      const viabVarRes = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_variables (
           lab_id, dataset_id, variable_code, name, description, data_type,
           allowed_categories, is_required, sort_order, created_by_user_id
         ) VALUES (
           $1, $2, 'VIABILITY', 'Canlılık Durumu', 'Gözlemsel fide canlılık sınıfı', 'categorical',
           ARRAY['canli', 'stresli', 'nekrotik'], true, 3, $3
         ) RETURNING id`,
        [genomicsLabId, dsId, researcherUserId]
      );

      let groupId: string | null = null;
      let repId: string | null = null;
      if (wheatExpY8.rows[0]?.id) {
        const grpRes = await client.query<{ id: string }>(
          `SELECT id FROM public.experiment_groups WHERE experiment_id = $1 AND lab_id = $2 ORDER BY created_at ASC LIMIT 1`,
          [wheatExpY8.rows[0].id, genomicsLabId]
        );
        groupId = grpRes.rows[0]?.id ?? null;
        if (groupId) {
          const rRes = await client.query<{ id: string }>(
            `SELECT id FROM public.experiment_replicates WHERE experiment_id = $1 AND group_id = $2 AND lab_id = $3 ORDER BY replicate_number ASC LIMIT 1`,
            [wheatExpY8.rows[0].id, groupId, genomicsLabId]
          );
          repId = rRes.rows[0]?.id ?? null;
        }
      }

      const obsRes = await client.query<{ id: string }>(
        `INSERT INTO public.dataset_observations (
           lab_id, dataset_id, observation_code, experiment_id, experiment_group_id,
           experiment_replicate_id, sample_id, equipment_usage_log_id, eln_entry_id,
           observed_by_user_id, notes
         ) VALUES ($1, $2, 'OBS-W01', $3, $4, $5, $6, $7, $8, $9, 'İlk 7. gün ölçümü')
         RETURNING id`,
        [
          genomicsLabId,
          dsId,
          wheatExpY8.rows[0]?.id ?? null,
          groupId,
          repId,
          wheatSampleY8.rows[0]?.id ?? null,
          wheatUsageY8.rows[0]?.id ?? null,
          wheatElnY8.rows[0]?.id ?? null,
          researcherUserId,
        ]
      );
      const obsId = obsRes.rows[0]!.id;

      await client.query(
        `INSERT INTO public.dataset_measurements (
           lab_id, dataset_id, observation_id, variable_id, is_missing, value_numeric,
           measured_by_user_id, data_origin
         ) VALUES
           ($1, $2, $3, $4, false, 6.45, $6, 'raw'),
           ($1, $2, $3, $5, false, 8.20, $6, 'raw')`,
        [genomicsLabId, dsId, obsId, rootVarRes.rows[0]!.id, shootVarRes.rows[0]!.id, researcherUserId]
      );
      await client.query(
        `INSERT INTO public.dataset_measurements (
           lab_id, dataset_id, observation_id, variable_id, is_missing, value_categorical,
           measured_by_user_id, data_origin
         ) VALUES ($1, $2, $3, $4, false, 'canli', $5, 'raw')`,
        [genomicsLabId, dsId, obsId, viabVarRes.rows[0]!.id, researcherUserId]
      );

      await client.query(
        `INSERT INTO public.scientific_datasets (
           lab_id, dataset_code, title, scope_type, dataset_type, data_source, status, created_by_user_id
         ) VALUES ($1, 'DS-2026-PAT-01', 'Fitopatoloji Patojen İnokülasyon Veri Seti', 'lab_unassigned', 'pathogen_assay', 'manual', 'draft', $2)`,
        [pathologyLabId, pathologistUserId]
      );
    }

    // Enable plant_biotech & plant_materials for the two seeded demo labs (when 022+ is applied)
    await client.query(
      `INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
       VALUES ($1, 'plant_biotech', true), ($2, 'plant_biotech', true)
       ON CONFLICT (lab_id, discipline_key) DO NOTHING`,
      [genomicsLabId, pathologyLabId]
    );
    await client.query(
      `INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_at)
       VALUES
         ($1, 'plant_materials', 'enabled', '1.0.0', now()),
         ($2, 'plant_materials', 'enabled', '1.0.0', now())
       ON CONFLICT (lab_id, module_key) DO NOTHING`,
      [genomicsLabId, pathologyLabId]
    );

    return {
      labs: { genomicsLabId, pathologyLabId },
      users: { piEmail, researcherEmail, pathologistEmail, demoPassword },
    };
  });
}

async function runCli(): Promise<void> {
  const config = loadConfig();
  if (config.NODE_ENV === 'production') {
    throw new Error('Development seed script cannot be executed in production environment.');
  }

  const migratePool = createDbPool(config.DATABASE_MIGRATE_URL, 2);
  try {
    const result = await seedDevelopmentData(migratePool);
    console.log('[seed] Geliştirme ortamı başlangıç verileri hazırlandı:');
    console.log(`  - PI Kullanıcı (2 Lab Üyesi): ${result.users.piEmail}`);
    console.log(`  - Araştırmacı Kullanıcı (Genomik Lab): ${result.users.researcherEmail}`);
    console.log(`  - Fitopatoloji PI Kullanıcı: ${result.users.pathologistEmail}`);
  } finally {
    await migratePool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli().catch((err) => {
    console.error('[seed] Hata:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
