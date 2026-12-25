import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { LocalFileStorageAdapter, setStorageAdapterForTests } from '../../src/modules/ops/storage.adapter.js';
import { generateSecureToken, hashTokenSha256 } from '../../src/security/token.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

async function createApiSessionForUser(
  env: TestDbEnvironment,
  email: string,
  activeLabId: string
): Promise<{ userId: string; rawToken: string; csrfToken: string }> {
  const userRes = await env.ownerPool.query<{ id: string }>(`SELECT id FROM public.users WHERE email = $1`, [email]);
  const userId = userRes.rows[0]!.id;
  const rawToken = generateSecureToken(32);
  const tokenHash = hashTokenSha256(rawToken);
  const csrfToken = generateSecureToken(24);
  const csrfHash = hashTokenSha256(csrfToken);
  await env.ownerPool.query(
    `INSERT INTO public.sessions (user_id, active_lab_id, token_hash, csrf_token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '2 hours')`,
    [userId, activeLabId, tokenHash, csrfHash]
  );
  return { userId, rawToken, csrfToken };
}

describe('Y14 Scientific Workflow Orchestration, Observations, Provenance & Reports (PostgreSQL RLS)', () => {
  let env: TestDbEnvironment;
  let storageDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let seeded: Awaited<ReturnType<typeof seedDevelopmentData>>;

  beforeAll(async () => {
    env = await setupTestDatabase();
    seeded = await seedDevelopmentData(env.ownerPool);

    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lims-y14-storage-'));
    setStorageAdapterForTests(new LocalFileStorageAdapter(storageDir));

    app = await buildApp({
      config: env.config,
      pool: env.appPool,
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await env?.teardown();
    if (storageDir) {
      await fs.rm(storageDir, { recursive: true, force: true });
    }
  });

  it('executes full Maize in vitro & synthetic seed workflow, observations -> dataset sync, pinned revision provenance, PDF/DOCX reports, and enforces RLS + immutability', async () => {
    const labAId = seeded.labs.genomicsLabId;
    const labBId = seeded.labs.pathologyLabId;

    const viewerEmail = 'y14.viewer@agro-lims.local';
    const viewerUserRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, password_hash, is_active)
       VALUES ($1, 'Y14 Test Viewer', 'scrypt$dummy$hash', true)
       ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [viewerEmail]
    );
    await env.ownerPool.query(
      `INSERT INTO public.lab_memberships (user_id, lab_id, role, is_active)
       VALUES ($1, $2, 'viewer', true)
       ON CONFLICT (user_id, lab_id) DO UPDATE SET role = 'viewer', is_active = true`,
      [viewerUserRes.rows[0]!.id, labAId]
    );

    const piSession = await createApiSessionForUser(env, seeded.users.piEmail, labAId);
    const viewerSession = await createApiSessionForUser(env, viewerEmail, labAId);
    const labBSession = await createApiSessionForUser(env, seeded.users.pathologistEmail, labBId);

    const piHeaders = {
      origin: 'http://localhost:5173',
      cookie: `lims_session=${piSession.rawToken}`,
      'x-csrf-token': piSession.csrfToken,
    };
    const viewerHeaders = {
      origin: 'http://localhost:5173',
      cookie: `lims_session=${viewerSession.rawToken}`,
      'x-csrf-token': viewerSession.csrfToken,
    };
    const labBHeaders = {
      origin: 'http://localhost:5173',
      cookie: `lims_session=${labBSession.rawToken}`,
      'x-csrf-token': labBSession.csrfToken,
    };

    const projRes = await env.ownerPool.query<{ id: string }>(
      `SELECT id FROM public.projects WHERE lab_id = $1 LIMIT 1`,
      [labAId]
    );
    const projectId = projRes.rows[0]!.id;

    // 1. Create 19-stage Maize in vitro regeneration & synthetic seed workflow
    const createWfRes = await app.inject({
      method: 'POST',
      url: '/workflows',
      headers: piHeaders,
      payload: {
        projectId,
        workflowCode: 'WF-MAIZE-INVITRO-01',
        title: 'Mısırda İn Vitro Rejenerasyon ve Sentetik Tohum Teknolojisi',
        templateKey: 'maize_in_vitro_synthetic_seed',
        enforceStageOrder: true,
      },
    });
    expect(createWfRes.statusCode).toBe(201);
    const wfDetail = createWfRes.json();
    expect(wfDetail.stages).toHaveLength(19);
    const workflowId = wfDetail.workflow.id as string;
    const stage1 = wfDetail.stages[0];
    const stage2 = wfDetail.stages[1];

    // 2. Enforce stage order: cannot start stage 2 while stage 1 is pending
    const outOfOrderRes = await app.inject({
      method: 'PATCH',
      url: `/workflows/${workflowId}/stages/${stage2.id}`,
      headers: piHeaders,
      payload: { status: 'in_progress', expectedVersion: stage2.version },
    });
    expect(outOfOrderRes.statusCode).toBe(409);
    expect(outOfOrderRes.json().error.code).toBe('STAGE_ORDER_VIOLATION');

    // Complete stage 1, then start stage 2
    const completeStage1 = await app.inject({
      method: 'PATCH',
      url: `/workflows/${workflowId}/stages/${stage1.id}`,
      headers: piHeaders,
      payload: { status: 'completed', expectedVersion: stage1.version },
    });
    expect(completeStage1.statusCode).toBe(200);
    expect(completeStage1.json().stage.version).toBe(2);

    // Concurrent optimistic lock check: using stale expectedVersion=1 must return 409
    const staleStage1 = await app.inject({
      method: 'PATCH',
      url: `/workflows/${workflowId}/stages/${stage1.id}`,
      headers: piHeaders,
      payload: { status: 'in_progress', expectedVersion: 1 },
    });
    expect(staleStage1.statusCode).toBe(409);
    expect(staleStage1.json().error.code).toBe('WORKFLOW_STAGE_CONFLICT');

    // Now stage 2 can start
    const startStage2 = await app.inject({
      method: 'PATCH',
      url: `/workflows/${workflowId}/stages/${stage2.id}`,
      headers: piHeaders,
      payload: { status: 'in_progress', expectedVersion: stage2.version },
    });
    expect(startStage2.statusCode).toBe(200);

    // 3. Seed real module records (plant_material, experiment, group, replicate, sample, protocol_version, eln_entry, dataset, analysis, analysis_run)
    const pmRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.plant_materials (
         lab_id, project_id, scope_type, material_code, name, material_type, species, genotype, responsible_researcher_id, created_by_user_id
       ) VALUES ($1, $2, 'project', 'PM-ZEA-B73', 'Zea mays B73 Inbred', 'inbred_line', 'Zea mays', 'B73', $3, $3)
       RETURNING id`,
      [labAId, projectId, piSession.userId]
    );
    const plantMaterialId = pmRes.rows[0]!.id;

    const expRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.experiments (
         lab_id, project_id, scope_type, experiment_code, title, experiment_type, lead_researcher_id, status, created_by_user_id
       ) VALUES ($1, $2, 'project', 'EXP-ZEA-01', 'Mısır Embriyojenik Kallus Deneyi', 'tissue_culture', $3, 'active', $3)
       RETURNING id`,
      [labAId, projectId, piSession.userId]
    );
    const experimentId = expRes.rows[0]!.id;

    await env.ownerPool.query(
      `INSERT INTO public.plant_material_experiments (lab_id, material_id, experiment_id, role_in_experiment, linked_by_user_id)
       VALUES ($1, $2, $3, 'donor', $4)`,
      [labAId, plantMaterialId, experimentId, piSession.userId]
    );

    const grpRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.experiment_groups (lab_id, experiment_id, group_code, name, treatment_name, created_by_user_id)
       VALUES ($1, $2, 'G1', '2 mg/L 2,4-D', 'Somatik embriyogenez indüksiyonu', $3)
       RETURNING id`,
      [labAId, experimentId, piSession.userId]
    );
    const groupId = grpRes.rows[0]!.id;

    const repRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.experiment_replicates (lab_id, experiment_id, group_id, replicate_code, replicate_number, created_by_user_id)
       VALUES ($1, $2, $3, 'R1', 1, $4)
       RETURNING id`,
      [labAId, experimentId, groupId, piSession.userId]
    );
    const replicateId = repRes.rows[0]!.id;

    const smpRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.samples (lab_id, project_id, scope_type, sample_code, name, sample_type, status, responsible_researcher_id, created_by_user_id)
       VALUES ($1, $2, 'project', 'SMP-ZEA-EX1', 'Mısır B73 Eksplantı', 'plant_tissue', 'registered', $3, $3)
       RETURNING id`,
      [labAId, projectId, piSession.userId]
    );
    const sampleId = smpRes.rows[0]!.id;

    const protRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.protocols (lab_id, protocol_code, title, category, created_by_user_id)
       VALUES ($1, 'PRT-ZEA-STER', 'Mısır Eksplant Yüzey Sterilizasyonu', 'tissue_culture', $2)
       RETURNING id`,
      [labAId, piSession.userId]
    );
    const protocolId = protRes.rows[0]!.id;

    const pvRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.protocol_versions (lab_id, protocol_id, version_number, title_snapshot, steps, created_by_user_id)
       VALUES ($1, $2, 1, 'Mısır Eksplant Yüzey Sterilizasyonu', '["%70 Etanol 1 dk", "%2 NaOCl 15 dk"]'::jsonb, $3)
       RETURNING id`,
      [labAId, protocolId, piSession.userId]
    );
    const protocolVersionId = pvRes.rows[0]!.id;

    const elnRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.eln_entries (
         lab_id, experiment_id, protocol_id, protocol_version_id, entry_code, title, entry_type,
         content, status, created_by_user_id, finalized_at
       ) VALUES ($1, $2, $3, $4, 'ELN-ZEA-01', 'Kültür Başlatma Kaydı', 'procedure_log', 'Kontaminasyon yok.', 'finalized', $5, now())
       RETURNING id`,
      [labAId, experimentId, protocolId, protocolVersionId, piSession.userId]
    );
    const elnEntryId = elnRes.rows[0]!.id;

    // Link real records to workflow
    const linkExpRes = await app.inject({
      method: 'POST',
      url: `/workflows/${workflowId}/links`,
      headers: piHeaders,
      payload: { stageId: stage2.id, entityType: 'plant_material', entityId: plantMaterialId },
    });
    expect(linkExpRes.statusCode).toBe(201);

    // Cross-lab link attempt from Lab B must be rejected
    const crossLabLinkRes = await app.inject({
      method: 'POST',
      url: `/workflows/${workflowId}/links`,
      headers: labBHeaders,
      payload: { entityType: 'plant_material', entityId: plantMaterialId },
    });
    expect(crossLabLinkRes.statusCode).toBe(404);

    // 4. Create Experiment Observations with 0 vs isMissing=true distinction
    const obsZeroRes = await app.inject({
      method: 'POST',
      url: '/workflows/observations',
      headers: piHeaders,
      payload: {
        experimentId,
        experimentGroupId: groupId,
        experimentReplicateId: replicateId,
        sampleId,
        plantMaterialId,
        workflowId,
        variableKey: 'contamination_count',
        variableName: 'Kontaminasyon Sayısı',
        unit: 'adet',
        dataType: 'numeric',
        isMissing: false,
        valueNumeric: 0,
      },
    });
    expect(obsZeroRes.statusCode).toBe(201);
    expect(obsZeroRes.json().observation.isMissing).toBe(false);
    expect(obsZeroRes.json().observation.valueNumeric).toBe(0);

    const obsMissingRes = await app.inject({
      method: 'POST',
      url: '/workflows/observations',
      headers: piHeaders,
      payload: {
        experimentId,
        experimentGroupId: groupId,
        experimentReplicateId: replicateId,
        sampleId,
        plantMaterialId,
        workflowId,
        variableKey: 'germination_pct',
        variableName: 'Sentetik Tohum Çimlenme Oranı',
        unit: '%',
        dataType: 'numeric',
        isMissing: true,
      },
    });
    expect(obsMissingRes.statusCode).toBe(201);
    expect(obsMissingRes.json().observation.isMissing).toBe(true);
    expect(obsMissingRes.json().observation.valueNumeric).toBeNull();

    // 5. Create Scientific Dataset and sync observations into it
    const dsRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.scientific_datasets (
         lab_id, project_id, scope_type, dataset_code, title, dataset_type, status, revision_number, created_by_user_id
       ) VALUES ($1, $2, 'project', 'DS-ZEA-01', 'Mısır Rejenerasyon Veri Seti', 'tissue_culture_phenotyping', 'draft', 1, $3)
       RETURNING id`,
      [labAId, projectId, piSession.userId]
    );
    const datasetId = dsRes.rows[0]!.id;

    const syncRes = await app.inject({
      method: 'POST',
      url: '/workflows/observations/sync-to-dataset',
      headers: piHeaders,
      payload: { experimentId, datasetId, workflowId },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().syncedCount).toBe(2);

    await env.ownerPool.query(
      `UPDATE public.scientific_datasets
       SET status = 'finalized', finalized_at = now(), finalized_by_user_id = $2
       WHERE id = $1`,
      [datasetId, piSession.userId]
    );

    const anaRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.statistical_analyses (
         lab_id, project_id, scope_type, dataset_id, dataset_revision_number, analysis_code, title,
         analysis_category, analysis_method, status, created_by_user_id
       ) VALUES ($1, $2, 'project', $3, 1, 'ANA-ZEA-01', 'Mısır Çimlenme ANOVA', 'comparative', 'one_way_anova', 'completed', $4)
       RETURNING id`,
      [labAId, projectId, datasetId, piSession.userId]
    );
    const analysisId = anaRes.rows[0]!.id;

    const runRes = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.analysis_runs (
         lab_id, analysis_id, run_number, dataset_id, dataset_revision_number, analysis_method, status, r_version,
         parameters_snapshot, executed_by_user_id, started_at, finished_at
       ) VALUES ($1, $2, 1, $3, 1, 'one_way_anova', 'completed', 'R version 4.4.1', '{"alpha": 0.05}'::jsonb, $4, now(), now())
       RETURNING id`,
      [labAId, analysisId, datasetId, piSession.userId]
    );
    await env.ownerPool.query(
      `INSERT INTO public.analysis_results (lab_id, analysis_id, run_id, summary_metrics)
       VALUES ($1, $2, $3, '{"p_value": 0.0042, "f_stat": 12.8}'::jsonb)`,
      [labAId, analysisId, runRes.rows[0]!.id]
    );

    // Link analysis to workflow
    await app.inject({
      method: 'POST',
      url: `/workflows/${workflowId}/links`,
      headers: piHeaders,
      payload: { entityType: 'analysis', entityId: analysisId },
    });

    // Create dataset revision 2 as a new derived revision row AFTER analysis completed — provenance must STILL pin revision 1!
    const ds2Res = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.scientific_datasets (
         lab_id, project_id, scope_type, dataset_code, title, dataset_type, status, revision_number,
         parent_dataset_id, root_dataset_id, revision_reason, created_by_user_id
       ) VALUES ($1, $2, 'project', 'DS-ZEA-01-V2', 'Mısır Rejenerasyon Veri Seti v2', 'tissue_culture_phenotyping', 'draft', 2, $3, $3, 'Ek gözlemler', $4)
       RETURNING id`,
      [labAId, projectId, datasetId, piSession.userId]
    );
    await env.ownerPool.query(
      `INSERT INTO public.dataset_revisions (lab_id, root_dataset_id, parent_dataset_id, new_dataset_id, revision_number, reason, created_by_user_id)
       VALUES ($1, $2, $2, $3, 2, 'Ek gözlemler', $4)`,
      [labAId, datasetId, ds2Res.rows[0]!.id, piSession.userId]
    );

    // 6. Verify End-to-End Provenance Resolution
    const provRes = await app.inject({
      method: 'GET',
      url: `/workflows/provenance/analyses/${analysisId}`,
      headers: piHeaders,
    });
    expect(provRes.statusCode).toBe(200);
    const prov = provRes.json().provenance;
    expect(prov.dataset.pinnedRevisionNumber).toBe(1);
    expect(prov.dataset.currentRevisionNumber).toBe(2);
    expect(prov.experiments.map((e: { id: string }) => e.id)).toContain(experimentId);
    expect(prov.plantMaterials.map((m: { id: string }) => m.id)).toContain(plantMaterialId);
    expect(prov.elnEntries.map((e: { id: string }) => e.id)).toContain(elnEntryId);
    expect(prov.protocols.map((p: { protocolId: string }) => p.protocolId)).toContain(protocolId);
    expect(prov.workflows.map((w: { id: string }) => w.id)).toContain(workflowId);

    // 7. Generate & Download PDF and DOCX Scientific Reports (without re-running R)
    const pdfRes = await app.inject({
      method: 'POST',
      url: '/workflows/reports',
      headers: piHeaders,
      payload: {
        projectId,
        workflowId,
        analysisId,
        reportCode: 'RPT-ZEA-2026',
        title: 'Mısır İn Vitro Rejenerasyon Bilimsel Raporu',
        exportFormat: 'pdf',
      },
    });
    expect(pdfRes.statusCode).toBe(201);
    const reportId = pdfRes.json().report.id as string;

    const pdfDownload = await app.inject({
      method: 'GET',
      url: `/workflows/reports/${reportId}/versions/1/download`,
      headers: piHeaders,
    });
    expect(pdfDownload.statusCode).toBe(200);
    expect(pdfDownload.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const docxRes = await app.inject({
      method: 'POST',
      url: '/workflows/reports',
      headers: piHeaders,
      payload: {
        projectId,
        workflowId,
        analysisId,
        reportCode: 'RPT-ZEA-2026',
        title: 'Mısır İn Vitro Rejenerasyon Bilimsel Raporu',
        exportFormat: 'docx',
      },
    });
    expect(docxRes.statusCode).toBe(201);
    expect(docxRes.json().version.versionNumber).toBe(2);

    const docxDownload = await app.inject({
      method: 'GET',
      url: `/workflows/reports/${reportId}/versions/2/download`,
      headers: piHeaders,
    });
    expect(docxDownload.statusCode).toBe(200);
    expect(docxDownload.rawPayload[0]).toBe(0x50); // 'P'
    expect(docxDownload.rawPayload[1]).toBe(0x4b); // 'K'

    // 8. Security: Viewer cannot mutate, Lab B cannot read Lab A workflow/provenance/reports
    const viewerCreateRes = await app.inject({
      method: 'POST',
      url: '/workflows',
      headers: viewerHeaders,
      payload: { projectId, workflowCode: 'WF-VIEWER', title: 'Viewer Blocked' },
    });
    expect(viewerCreateRes.statusCode).toBe(403);

    const labBReadWf = await app.inject({
      method: 'GET',
      url: `/workflows/${workflowId}`,
      headers: labBHeaders,
    });
    expect(labBReadWf.statusCode).toBe(404);

    const labBReadProv = await app.inject({
      method: 'GET',
      url: `/workflows/provenance/analyses/${analysisId}`,
      headers: labBHeaders,
    });
    expect(labBReadProv.statusCode).toBe(404);

    // 9. Immutability trigger check on research_workflow_history & scientific_report_versions
    await expect(
      env.ownerPool.query(`UPDATE public.research_workflow_history SET reason = 'tampered' WHERE workflow_id = $1`, [workflowId])
    ).rejects.toThrow(/IMMUTABLE_WORKFLOW_HISTORY/);

    await expect(
      env.ownerPool.query(`DELETE FROM public.scientific_report_versions WHERE report_id = $1`, [reportId])
    ).rejects.toThrow(/IMMUTABLE_WORKFLOW_HISTORY/);
  }, 60_000);
});
