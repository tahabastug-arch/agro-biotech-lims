import type { LabRole } from '../labs/labs.types.js';

export type AnalysisStatus =
  | 'draft'
  | 'ready'
  | 'running'
  | 'completed'
  | 'failed'
  | 'archived';

export type AnalysisCategory =
  | 'descriptive'
  | 'assumption_check'
  | 'comparative'
  | 'correlation'
  | 'pca'
  | 'regression'
  | 'survival'
  | 'custom';

export type KnownAnalysisMethod =
  | 'descriptive_stats'
  | 'assumption_suite'
  | 'student_t_test'
  | 'welch_t_test'
  | 'paired_t_test'
  | 'one_way_anova'
  | 'two_way_anova'
  | 'welch_anova'
  | 'tukey_hsd'
  | 'games_howell'
  | 'kruskal_wallis'
  | 'dunn_test'
  | 'mann_whitney_u'
  | 'wilcoxon_signed_rank'
  | 'repeated_measures_anova'
  | 'friedman_test'
  | 'pearson_correlation'
  | 'spearman_correlation'
  | 'kendall_correlation'
  | 'pca'
  | 'ancova'
  | 'split_plot_anova'
  | 'glm_analysis'
  | 'analytical_calibration_regression'
  | 'analytical_qc_control_chart';

export type AnalysisMethod = KnownAnalysisMethod | (string & {});

export type ExperimentalDesign =
  | 'crd'
  | 'rcbd'
  | 'factorial'
  | 'split_plot'
  | 'one_factor'
  | 'two_factor'
  | 'observational';

export type MissingDataPolicy =
  | 'exclude_listwise'
  | 'exclude_pairwise'
  | 'flag_only';

export type MultipleComparisonAdjustment =
  | 'tukey'
  | 'holm'
  | 'bonferroni'
  | 'bh'
  | 'none';

export type VariableTransformation = 'none' | 'log10' | 'ln' | 'sqrt' | 'scale';

export interface AnalysisFilterRule {
  variableCode: string;
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'not_missing';
  value?: string | number | null;
}

export interface AnalysisConfigurationItem {
  id: string;
  analysisId: string;
  experimentalDesign: ExperimentalDesign;
  dependentVariableId: string | null;
  independentVariableIds: string[];
  groupingFactorIds: string[];
  blockVariableId: string | null;
  replicateVariableId: string | null;
  selectedVariableIds: string[];
  isPaired: boolean;
  pairingIdentifier: string | null;
  excludedObservationIds: string[];
  exclusionReasons: Record<string, string>;
  missingDataPolicy: MissingDataPolicy;
  filters: AnalysisFilterRule[];
  transformations: Record<string, VariableTransformation>;
  multipleComparisonAdjustment: MultipleComparisonAdjustment;
  confidenceLevel: number;
  pcaCenter: boolean;
  pcaScale: boolean;
  methodParameters?: Record<string, unknown>;
  updatedAt: string;
}

export interface AnalysisSummaryItem {
  id: string;
  labId: string;
  analysisCode: string;
  title: string;
  description: string | null;
  projectId: string | null;
  projectCode: string | null;
  experimentId: string | null;
  experimentCode: string | null;
  datasetId: string;
  datasetCode: string;
  datasetTitle: string;
  datasetRevisionNumber: number;
  status: AnalysisStatus;
  analysisCategory: AnalysisCategory;
  analysisMethod: AnalysisMethod;
  methodDefinitionId?: string | null;
  methodVersionId?: string | null;
  methodVersion?: number | null;
  templateId?: string | null;
  templateVersionId?: string | null;
  templateVersion?: number | null;
  engineKey?: string | null;
  rVersion: string | null;
  rPackages: Record<string, string>;
  lastRunAt: string | null;
  archivedAt: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  runCount: number;
}

export interface AnalysisRunItem {
  id: string;
  analysisId: string;
  runNumber: number;
  datasetId: string;
  datasetRevisionNumber: number;
  analysisMethod: AnalysisMethod;
  methodVersionId?: string | null;
  methodVersion?: number | null;
  templateVersionId?: string | null;
  templateVersion?: number | null;
  engineKey?: string | null;
  engineVersion?: string | null;
  status: 'running' | 'completed' | 'failed';
  parametersSnapshot: Record<string, unknown>;
  dataPrepSnapshot: Record<string, unknown>;
  excludedObservationsSnapshot: Array<{ observationId: string; observationCode: string | null; reason: string }>;
  assumptionResults: Record<string, unknown> | null;
  rVersion: string | null;
  rPackages: Record<string, string>;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  executedByUserId: string;
  executedByName: string;
  errorCode: string | null;
  errorMessage: string | null;
  stdoutLog?: string;
  stderrLog?: string;
  exitCode?: number | null;
}

export interface AnalysisResultItem {
  id: string;
  analysisId: string;
  runId: string;
  summaryMetrics: Record<string, unknown>;
  tables: Record<string, unknown[]>;
  recommendedMethod: { method: string; rationale: string } | null;
  warnings: string[];
  createdAt: string;
}

export interface AnalysisArtifactMetaItem {
  id: string;
  analysisId: string;
  runId: string | null;
  artifactType: 'r_script' | 'plot_png' | 'data_csv' | 'dictionary_csv' | 'result_json' | 'report_html';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  createdAt: string;
}

export interface AnalysisDetailItem extends AnalysisSummaryItem {
  configuration: AnalysisConfigurationItem;
  runs: AnalysisRunItem[];
  latestResult: AnalysisResultItem | null;
  artifacts: AnalysisArtifactMetaItem[];
}

export interface AnalysisDataPreviewResult {
  totalObservations: number;
  includedCount: number;
  excludedCount: number;
  missingSummary: Record<string, number>;
  variables: Array<{
    id: string;
    variableCode: string;
    name: string;
    dataType: string;
    unit: string | null;
  }>;
  excludedObservations: Array<{
    observationId: string;
    observationCode: string | null;
    reason: string;
  }>;
  previewRows: Array<Record<string, unknown>>;
}

export interface AnalysisActorParams {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress: string | null;
}

export interface AnalysisEngineItem {
  id: string;
  engineKey: string;
  displayName: string;
  engineType: string;
  adapterKey: string;
  engineVersion: string;
  capabilities: Record<string, unknown>;
  isActive: boolean;
  isSystem: boolean;
}

export interface AnalysisMethodVersionItem {
  id: string;
  methodDefinitionId: string;
  labId: string | null;
  version: number;
  engineKey: string;
  inputSchema: Record<string, unknown>;
  parameterSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  validationRules: Record<string, unknown>;
  compatibilityRequirements: Record<string, unknown>;
  status: 'active' | 'deprecated' | 'archived';
  createdByUserId: string | null;
  createdAt: string;
}

export interface AnalysisTemplateVersionItem {
  id: string;
  templateId: string;
  labId: string | null;
  version: number;
  methodVersionId: string;
  engineKey: string;
  rScriptMethodKey: string | null;
  defaultParameters: Record<string, unknown>;
  inputOverrides: Record<string, unknown>;
  validationOverrides: Record<string, unknown>;
  outputExpectations: Record<string, unknown>;
  status: 'active' | 'archived';
  createdByUserId: string | null;
  createdAt: string;
}

export interface AnalysisMethodTemplateItem {
  id: string;
  labId: string | null;
  methodDefinitionId: string;
  templateKey: string;
  displayName: string;
  description: string;
  moduleKey: string | null;
  isDefault: boolean;
  isSystem: boolean;
  status: 'active' | 'archived';
  currentVersion: number;
  latestVersion: AnalysisTemplateVersionItem | null;
  versions?: AnalysisTemplateVersionItem[];
  createdAt: string;
  updatedAt: string;
}

export interface AnalysisMethodRegistryItem {
  id: string;
  labId: string | null;
  methodKey: string;
  methodName: string;
  description: string;
  category: AnalysisCategory;
  moduleKey: string | null;
  moduleLifecycleStatus: string | null;
  isSystem: boolean;
  status: 'active' | 'deprecated' | 'archived';
  currentVersion: number;
  disciplineKeys: string[];
  latestVersion: AnalysisMethodVersionItem | null;
  defaultTemplate: AnalysisMethodTemplateItem | null;
  versions?: AnalysisMethodVersionItem[];
  templates?: AnalysisMethodTemplateItem[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ValidateAnalysisCompatibilityResult {
  compatible: boolean;
  errors: string[];
  warnings: string[];
  resolvedMethodVersionId: string;
  resolvedMethodVersion: number;
  resolvedTemplateVersionId: string;
  resolvedTemplateVersion: number;
  resolvedEngineKey: string;
  resolvedRScriptMethodKey: string | null;
}
