-- ============================================================================
-- Migration 013: Statistical Analysis & R Integration (Y9)
-- ============================================================================
-- Adds:
--   1. statistical_analyses (analysis projects bound to finalized dataset revisions)
--   2. analysis_configurations (data prep, experimental design, exclusions, missing policy)
--   3. analysis_runs (immutable execution history; failed runs never overwrite prior runs)
--   4. analysis_results (structured statistical tables, effect sizes, recommendations)
--   5. analysis_artifacts (R scripts, PNG plots, CSV data, printable reports)
--   6. analysis_execution_logs (immutable stdout/stderr logs per run)
--
-- Security:
--   - ENABLE + FORCE ROW LEVEL SECURITY on all 6 tables
--   - owner_admin_policy + lab_isolation_policy using app_current_lab_id()
--   - Least-privilege grants for lims_app (NO DELETE, NO TRUNCATE)
--   - Immutability triggers on completed/failed runs, results, artifacts, and logs
-- ============================================================================

-- ============================================================================
-- 1. Statistical Analyses (Analysis Projects)
-- ============================================================================

CREATE TABLE public.statistical_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  analysis_code varchar(64) NOT NULL,
  title varchar(240) NOT NULL,
  description text NULL,
  project_id uuid NULL,
  experiment_id uuid NULL,
  dataset_id uuid NOT NULL,
  dataset_revision_number integer NOT NULL CHECK (dataset_revision_number >= 1),
  status varchar(24) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'ready', 'running', 'completed', 'failed', 'archived')
  ),
  analysis_category varchar(40) NOT NULL CHECK (
    analysis_category IN ('descriptive', 'assumption_check', 'comparative', 'correlation', 'pca')
  ),
  analysis_method varchar(64) NOT NULL CHECK (
    analysis_method IN (
      'descriptive_stats',
      'assumption_suite',
      'one_way_anova',
      'two_way_anova',
      'welch_anova',
      'tukey_hsd',
      'games_howell',
      'kruskal_wallis',
      'dunn_test',
      'mann_whitney_u',
      'wilcoxon_signed_rank',
      'pearson_correlation',
      'spearman_correlation',
      'pca'
    )
  ),
  r_version varchar(120) NULL,
  r_packages jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_run_at timestamptz NULL,
  archived_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_statistical_analyses_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_statistical_analyses_lab_code UNIQUE (lab_id, analysis_code),
  CONSTRAINT fk_analyses_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analyses_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analyses_dataset_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_statistical_analyses_lab_status
  ON public.statistical_analyses(lab_id, status, created_at DESC);

CREATE INDEX idx_statistical_analyses_lab_dataset
  ON public.statistical_analyses(lab_id, dataset_id);

CREATE INDEX idx_statistical_analyses_lab_project
  ON public.statistical_analyses(lab_id, project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX idx_statistical_analyses_lab_experiment
  ON public.statistical_analyses(lab_id, experiment_id)
  WHERE experiment_id IS NOT NULL;

-- ============================================================================
-- 2. Analysis Configurations (Data Preparation & Experimental Design)
-- ============================================================================

CREATE TABLE public.analysis_configurations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  analysis_id uuid NOT NULL,
  experimental_design varchar(32) NOT NULL DEFAULT 'crd' CHECK (
    experimental_design IN ('crd', 'rcbd', 'factorial', 'one_factor', 'two_factor', 'observational')
  ),
  dependent_variable_id uuid NULL,
  independent_variable_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  grouping_factor_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  block_variable_id uuid NULL,
  replicate_variable_id uuid NULL,
  selected_variable_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  is_paired boolean NOT NULL DEFAULT false,
  pairing_identifier text NULL,
  excluded_observation_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  exclusion_reasons jsonb NOT NULL DEFAULT '{}'::jsonb,
  missing_data_policy varchar(32) NOT NULL DEFAULT 'exclude_listwise' CHECK (
    missing_data_policy IN ('exclude_listwise', 'exclude_pairwise', 'flag_only')
  ),
  filters jsonb NOT NULL DEFAULT '[]'::jsonb,
  transformations jsonb NOT NULL DEFAULT '{}'::jsonb,
  multiple_comparison_adjustment varchar(24) NOT NULL DEFAULT 'holm' CHECK (
    multiple_comparison_adjustment IN ('tukey', 'holm', 'bonferroni', 'bh', 'none')
  ),
  confidence_level numeric(4, 3) NOT NULL DEFAULT 0.950 CHECK (
    confidence_level > 0.500 AND confidence_level < 1.000
  ),
  pca_center boolean NOT NULL DEFAULT true,
  pca_scale boolean NOT NULL DEFAULT true,
  updated_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analysis_configurations_analysis UNIQUE (analysis_id),
  CONSTRAINT fk_config_analysis_same_lab FOREIGN KEY (analysis_id, lab_id)
    REFERENCES public.statistical_analyses(id, lab_id) ON DELETE RESTRICT
);

-- ============================================================================
-- 3. Analysis Runs (Execution History)
-- ============================================================================

CREATE TABLE public.analysis_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  analysis_id uuid NOT NULL,
  run_number integer NOT NULL CHECK (run_number >= 1),
  dataset_id uuid NOT NULL,
  dataset_revision_number integer NOT NULL CHECK (dataset_revision_number >= 1),
  analysis_method varchar(64) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'running' CHECK (
    status IN ('running', 'completed', 'failed')
  ),
  parameters_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  data_prep_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  excluded_observations_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  assumption_results jsonb NULL,
  r_version varchar(120) NULL,
  r_packages jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz NULL,
  duration_ms integer NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  executed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  error_code varchar(64) NULL,
  error_message text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analysis_runs_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analysis_runs_analysis_number UNIQUE (analysis_id, run_number),
  CONSTRAINT fk_runs_analysis_same_lab FOREIGN KEY (analysis_id, lab_id)
    REFERENCES public.statistical_analyses(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_runs_dataset_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_analysis_runs_analysis
  ON public.analysis_runs(lab_id, analysis_id, run_number DESC);

-- ============================================================================
-- 4. Analysis Results (Structured Tables & Numeric Findings)
-- ============================================================================

CREATE TABLE public.analysis_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  analysis_id uuid NOT NULL,
  run_id uuid NOT NULL,
  summary_metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  tables jsonb NOT NULL DEFAULT '{}'::jsonb,
  recommended_method jsonb NULL,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analysis_results_run UNIQUE (run_id),
  CONSTRAINT fk_results_analysis_same_lab FOREIGN KEY (analysis_id, lab_id)
    REFERENCES public.statistical_analyses(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_results_run_same_lab FOREIGN KEY (run_id, lab_id)
    REFERENCES public.analysis_runs(id, lab_id) ON DELETE RESTRICT
);

-- ============================================================================
-- 5. Analysis Artifacts (R Scripts, PNG Plots, Data CSV, Reports)
-- ============================================================================

CREATE TABLE public.analysis_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  analysis_id uuid NOT NULL,
  run_id uuid NULL,
  artifact_type varchar(32) NOT NULL CHECK (
    artifact_type IN ('r_script', 'plot_png', 'data_csv', 'dictionary_csv', 'result_json', 'report_html')
  ),
  file_name varchar(255) NOT NULL,
  mime_type varchar(120) NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 10485760),
  sha256_checksum varchar(64) NOT NULL,
  content_bytes bytea NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_artifacts_analysis_same_lab FOREIGN KEY (analysis_id, lab_id)
    REFERENCES public.statistical_analyses(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_artifacts_run_same_lab FOREIGN KEY (run_id, lab_id)
    REFERENCES public.analysis_runs(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_analysis_artifacts_analysis_run
  ON public.analysis_artifacts(lab_id, analysis_id, run_id, created_at DESC);

-- ============================================================================
-- 6. Analysis Execution Logs (Immutable Console & Error Output)
-- ============================================================================

CREATE TABLE public.analysis_execution_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  analysis_id uuid NOT NULL,
  run_id uuid NOT NULL,
  stdout_log text NOT NULL DEFAULT '',
  stderr_log text NOT NULL DEFAULT '',
  exit_code integer NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analysis_execution_logs_run UNIQUE (run_id),
  CONSTRAINT fk_logs_analysis_same_lab FOREIGN KEY (analysis_id, lab_id)
    REFERENCES public.statistical_analyses(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_logs_run_same_lab FOREIGN KEY (run_id, lab_id)
    REFERENCES public.analysis_runs(id, lab_id) ON DELETE RESTRICT
);

-- ============================================================================
-- 7. Triggers: Dataset Finalization Guard & Run/Result/Log Immutability
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_statistical_analyses_require_finalized_dataset()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ds_status text;
  v_ds_rev integer;
BEGIN
  SELECT status, revision_number
    INTO v_ds_status, v_ds_rev
    FROM public.scientific_datasets
   WHERE id = NEW.dataset_id AND lab_id = NEW.lab_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DATASET_NOT_FOUND: dataset % not found in lab %', NEW.dataset_id, NEW.lab_id
      USING ERRCODE = 'P0002';
  END IF;

  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (NEW.dataset_id IS DISTINCT FROM OLD.dataset_id OR NEW.dataset_revision_number IS DISTINCT FROM OLD.dataset_revision_number)) THEN
    IF v_ds_status <> 'finalized' THEN
      RAISE EXCEPTION 'ANALYSIS_REQUIRES_FINALIZED_DATASET: dataset % must be finalized (current status: %)', NEW.dataset_id, v_ds_status
        USING ERRCODE = '22023';
    END IF;
    IF NEW.dataset_revision_number <> v_ds_rev THEN
      RAISE EXCEPTION 'ANALYSIS_REVISION_MISMATCH: expected revision %, got %', v_ds_rev, NEW.dataset_revision_number
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_statistical_analyses_require_finalized_dataset() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_statistical_analyses_require_finalized_dataset() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_statistical_analyses_require_finalized_dataset() TO lims_app;

CREATE TRIGGER trg_statistical_analyses_finalized_dataset
  BEFORE INSERT OR UPDATE ON public.statistical_analyses
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_statistical_analyses_require_finalized_dataset();

CREATE OR REPLACE FUNCTION public.fn_prevent_y9_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'analysis_runs' THEN
    IF TG_OP = 'UPDATE' AND OLD.status = 'running' THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'IMMUTABLE_ANALYSIS_RECORD: % records cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_y9_immutable_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_analysis_runs_immutable
  BEFORE UPDATE OR DELETE ON public.analysis_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y9_immutable_mutation();

CREATE TRIGGER trg_analysis_results_immutable
  BEFORE UPDATE OR DELETE ON public.analysis_results
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y9_immutable_mutation();

CREATE TRIGGER trg_analysis_artifacts_immutable
  BEFORE UPDATE OR DELETE ON public.analysis_artifacts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y9_immutable_mutation();

CREATE TRIGGER trg_analysis_execution_logs_immutable
  BEFORE UPDATE OR DELETE ON public.analysis_execution_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y9_immutable_mutation();

-- ============================================================================
-- 8. Row Level Security (ENABLE + FORCE) & Least-Privilege Grants
-- ============================================================================

DO $$
DECLARE
  t text;
  y9_tables text[] := ARRAY[
    'statistical_analyses',
    'analysis_configurations',
    'analysis_runs',
    'analysis_results',
    'analysis_artifacts',
    'analysis_execution_logs'
  ];
BEGIN
  FOREACH t IN ARRAY y9_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY owner_admin_policy ON public.%I FOR ALL TO lims_owner USING (true) WITH CHECK (true)',
      t
    );
    EXECUTE format(
      'CREATE POLICY lab_isolation_policy ON public.%I FOR ALL TO lims_app USING (lab_id = public.app_current_lab_id()) WITH CHECK (lab_id = public.app_current_lab_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, lims_app', t);
  END LOOP;
END;
$$;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.statistical_analyses,
  public.analysis_configurations,
  public.analysis_runs
TO lims_app;

GRANT SELECT, INSERT ON TABLE
  public.analysis_results,
  public.analysis_artifacts,
  public.analysis_execution_logs
TO lims_app;
