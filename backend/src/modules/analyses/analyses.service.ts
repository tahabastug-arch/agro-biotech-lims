import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { assertEffectivePermission } from '../auth/permissions.js';
import type {
  AnalysisArtifactMetaItem,
  AnalysisConfigurationItem,
  AnalysisDetailItem,
  AnalysisResultItem,
  AnalysisRunItem,
  AnalysisStatus,
  AnalysisSummaryItem,
} from './analyses.types.js';

const ANALYSIS_SELECT_FIELDS = `
  a.id,
  a.lab_id AS "labId",
  a.analysis_code AS "analysisCode",
  a.title,
  a.description,
  a.project_id AS "projectId",
  p.code AS "projectCode",
  a.experiment_id AS "experimentId",
  e.experiment_code AS "experimentCode",
  a.dataset_id AS "datasetId",
  d.dataset_code AS "datasetCode",
  d.title AS "datasetTitle",
  a.dataset_revision_number AS "datasetRevisionNumber",
  a.status,
  a.analysis_category AS "analysisCategory",
  a.analysis_method AS "analysisMethod",
  a.method_definition_id AS "methodDefinitionId",
  a.method_version_id AS "methodVersionId",
  a.method_version AS "methodVersion",
  a.template_id AS "templateId",
  a.template_version_id AS "templateVersionId",
  a.template_version AS "templateVersion",
  a.engine_key AS "engineKey",
  a.r_version AS "rVersion",
  a.r_packages AS "rPackages",
  a.last_run_at AS "lastRunAt",
  a.archived_at AS "archivedAt",
  a.created_by_user_id AS "createdByUserId",
  u.full_name AS "createdByName",
  a.created_at AS "createdAt",
  a.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM public.analysis_runs r WHERE r.analysis_id = a.id) AS "runCount"
`;

async function fetchAnalysisSummaryById(
  client: PoolClient,
  labId: string,
  analysisId: string
): Promise<AnalysisSummaryItem | null> {
  const res = await client.query<AnalysisSummaryItem>(
    `SELECT ${ANALYSIS_SELECT_FIELDS}
     FROM public.statistical_analyses a
     JOIN public.users u ON u.id = a.created_by_user_id
     JOIN public.scientific_datasets d ON d.id = a.dataset_id
     LEFT JOIN public.projects p ON p.id = a.project_id
     LEFT JOIN public.experiments e ON e.id = a.experiment_id
     WHERE a.id = $1 AND a.lab_id = $2`,
    [analysisId, labId]
  );
  return res.rows[0] ?? null;
}

async function fetchAnalysisConfig(
  client: PoolClient,
  labId: string,
  analysisId: string
): Promise<AnalysisConfigurationItem> {
  const res = await client.query<
    Omit<AnalysisConfigurationItem, 'confidenceLevel'> & { confidenceLevel: string | number }
  >(
    `SELECT
       id,
       analysis_id AS "analysisId",
       experimental_design AS "experimentalDesign",
       dependent_variable_id AS "dependentVariableId",
       independent_variable_ids AS "independentVariableIds",
       grouping_factor_ids AS "groupingFactorIds",
       block_variable_id AS "blockVariableId",
       replicate_variable_id AS "replicateVariableId",
       selected_variable_ids AS "selectedVariableIds",
       is_paired AS "isPaired",
       pairing_identifier AS "pairingIdentifier",
       excluded_observation_ids AS "excludedObservationIds",
       exclusion_reasons AS "exclusionReasons",
       missing_data_policy AS "missingDataPolicy",
       filters,
       transformations,
       multiple_comparison_adjustment AS "multipleComparisonAdjustment",
       confidence_level AS "confidenceLevel",
       pca_center AS "pcaCenter",
       pca_scale AS "pcaScale",
       method_parameters AS "methodParameters",
       updated_at AS "updatedAt"
     FROM public.analysis_configurations
     WHERE analysis_id = $1 AND lab_id = $2`,
    [analysisId, labId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'ANALYSIS_CONFIG_NOT_FOUND', 'Analiz yapılandırması bulunamadı.');
  }
  return {
    ...row,
    confidenceLevel: Number(row.confidenceLevel),
  };
}

/**
 * Read-only listing of historical statistical analysis records retained for
 * provenance and QMS foreign-key integrity.
 */
export async function listAuthorizedAnalyses(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    search?: string;
    projectId?: string;
    experimentId?: string;
    datasetId?: string;
    status?: AnalysisStatus;
    page?: number;
    pageSize?: number;
  }
): Promise<{
  items: AnalysisSummaryItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      await assertEffectivePermission(client, {
        labId: params.labId,
        permissionKey: 'analysis.view',
        projectId: params.projectId ?? null,
      });
      const conditions: string[] = ['a.lab_id = $1'];
      const values: unknown[] = [params.labId];
      let idx = 2;

      if (params.search?.trim()) {
        conditions.push(`(a.analysis_code ILIKE $${idx} OR a.title ILIKE $${idx} OR d.dataset_code ILIKE $${idx})`);
        values.push(`%${params.search.trim()}%`);
        idx += 1;
      }
      if (params.projectId) {
        conditions.push(`a.project_id = $${idx}`);
        values.push(params.projectId);
        idx += 1;
      }
      if (params.experimentId) {
        conditions.push(`a.experiment_id = $${idx}`);
        values.push(params.experimentId);
        idx += 1;
      }
      if (params.datasetId) {
        conditions.push(`a.dataset_id = $${idx}`);
        values.push(params.datasetId);
        idx += 1;
      }
      if (params.status) {
        conditions.push(`a.status = $${idx}`);
        values.push(params.status);
        idx += 1;
      }

      const whereSql = conditions.join(' AND ');
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total
         FROM public.statistical_analyses a
         JOIN public.scientific_datasets d ON d.id = a.dataset_id
         WHERE ${whereSql}`,
        values
      );
      const total = countRes.rows[0]?.total ?? 0;

      const listRes = await client.query<AnalysisSummaryItem>(
        `SELECT ${ANALYSIS_SELECT_FIELDS}
         FROM public.statistical_analyses a
         JOIN public.users u ON u.id = a.created_by_user_id
         JOIN public.scientific_datasets d ON d.id = a.dataset_id
         LEFT JOIN public.projects p ON p.id = a.project_id
         LEFT JOIN public.experiments e ON e.id = a.experiment_id
         WHERE ${whereSql}
         ORDER BY a.created_at DESC
         LIMIT $${idx} OFFSET $${idx + 1}`,
        [...values, pageSize, offset]
      );

      return {
        items: listRes.rows,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      };
    }
  );
}

/**
 * Read-only detail lookup for a historical statistical analysis record.
 */
export async function getAuthorizedAnalysisById(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    analysisId: string;
  }
): Promise<AnalysisDetailItem> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const summary = await fetchAnalysisSummaryById(client, params.labId, params.analysisId);
      if (!summary) {
        throw new AppError(404, 'ANALYSIS_NOT_FOUND', 'İstatistiksel analiz kaydı bulunamadı.');
      }
      await assertEffectivePermission(client, {
        labId: params.labId,
        permissionKey: 'analysis.view',
        projectId: summary.projectId,
      });
      const configuration = await fetchAnalysisConfig(client, params.labId, params.analysisId);

      const runsRes = await client.query<AnalysisRunItem>(
        `SELECT
           r.id,
           r.analysis_id AS "analysisId",
           r.run_number AS "runNumber",
           r.dataset_id AS "datasetId",
           r.dataset_revision_number AS "datasetRevisionNumber",
           r.analysis_method AS "analysisMethod",
           r.method_version_id AS "methodVersionId",
           r.method_version AS "methodVersion",
           r.template_version_id AS "templateVersionId",
           r.template_version AS "templateVersion",
           r.engine_key AS "engineKey",
           r.engine_version AS "engineVersion",
           r.status,
           r.parameters_snapshot AS "parametersSnapshot",
           r.data_prep_snapshot AS "dataPrepSnapshot",
           r.excluded_observations_snapshot AS "excludedObservationsSnapshot",
           r.assumption_results AS "assumptionResults",
           r.r_version AS "rVersion",
           r.r_packages AS "rPackages",
           r.started_at AS "startedAt",
           r.finished_at AS "finishedAt",
           r.duration_ms AS "durationMs",
           r.executed_by_user_id AS "executedByUserId",
           u.full_name AS "executedByName",
           r.error_code AS "errorCode",
           r.error_message AS "errorMessage",
           l.stdout_log AS "stdoutLog",
           l.stderr_log AS "stderrLog",
           l.exit_code AS "exitCode"
         FROM public.analysis_runs r
         JOIN public.users u ON u.id = r.executed_by_user_id
         LEFT JOIN public.analysis_execution_logs l ON l.run_id = r.id
         WHERE r.lab_id = $1 AND r.analysis_id = $2
         ORDER BY r.run_number DESC`,
        [params.labId, params.analysisId]
      );

      const latestResultRes = await client.query<AnalysisResultItem>(
        `SELECT
           res.id,
           res.analysis_id AS "analysisId",
           res.run_id AS "runId",
           res.summary_metrics AS "summaryMetrics",
           res.tables,
           res.recommended_method AS "recommendedMethod",
           res.warnings,
           res.created_at AS "createdAt"
         FROM public.analysis_results res
         JOIN public.analysis_runs r ON r.id = res.run_id
         WHERE res.lab_id = $1 AND res.analysis_id = $2
         ORDER BY r.run_number DESC
         LIMIT 1`,
        [params.labId, params.analysisId]
      );

      const artifactsRes = await client.query<AnalysisArtifactMetaItem>(
        `SELECT
           id,
           analysis_id AS "analysisId",
           run_id AS "runId",
           artifact_type AS "artifactType",
           file_name AS "fileName",
           mime_type AS "mimeType",
           size_bytes AS "sizeBytes",
           sha256_checksum AS "sha256Checksum",
           created_at AS "createdAt"
         FROM public.analysis_artifacts
         WHERE lab_id = $1 AND analysis_id = $2
         ORDER BY created_at DESC`,
        [params.labId, params.analysisId]
      );

      return {
        ...summary,
        configuration,
        runs: runsRes.rows,
        latestResult: latestResultRes.rows[0] ?? null,
        artifacts: artifactsRes.rows,
      };
    }
  );
}

/**
 * Read-only artifact download for historical analysis outputs.
 */
export async function downloadAuthorizedArtifact(
  pool: DbPool,
  params: {
    sessionTokenHash: string;
    userId: string;
    labId: string;
    analysisId: string;
    artifactId: string;
  }
): Promise<{ fileName: string; mimeType: string; bytes: Buffer }> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: params.sessionTokenHash, userId: params.userId, labId: params.labId },
    async (client) => {
      const res = await client.query<{
        file_name: string;
        mime_type: string;
        content_bytes: Buffer;
        project_id: string | null;
        activity_id: string | null;
      }>(
        `SELECT aa.file_name, aa.mime_type, aa.content_bytes, sa.project_id, sa.activity_id
         FROM public.analysis_artifacts aa
         JOIN public.statistical_analyses sa
           ON sa.id = aa.analysis_id AND sa.lab_id = aa.lab_id
         WHERE aa.id = $1 AND aa.analysis_id = $2 AND aa.lab_id = $3`,
        [params.artifactId, params.analysisId, params.labId]
      );
      const row = res.rows[0];
      if (!row) {
        throw new AppError(404, 'ARTIFACT_NOT_FOUND', 'İndirilecek analiz çıktısı bulunamadı.');
      }
      await assertEffectivePermission(client, {
        labId: params.labId,
        permissionKey: 'analysis.view',
        projectId: row.project_id,
        activityId: row.activity_id,
      });
      return {
        fileName: row.file_name,
        mimeType: row.mime_type,
        bytes: row.content_bytes,
      };
    }
  );
}
