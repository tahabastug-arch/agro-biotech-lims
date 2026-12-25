-- ============================================================================
-- Y14: Scientific Workflow Orchestration, Experiment Observations,
--      End-to-End Provenance & Scientific Reporting
-- ============================================================================

-- 1. Research Workflows (project-scoped orchestration containers)
CREATE TABLE IF NOT EXISTS public.research_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE RESTRICT,
  workflow_code text NOT NULL CHECK (char_length(workflow_code) BETWEEN 2 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 250),
  description text,
  template_key text,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'active', 'on_hold', 'completed', 'cancelled')
  ),
  enforce_stage_order boolean NOT NULL DEFAULT true,
  lead_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  started_at timestamptz,
  target_end_date date,
  completed_at timestamptz,
  notes text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_id, workflow_code),
  UNIQUE (id, lab_id)
);

CREATE INDEX IF NOT EXISTS idx_research_workflows_lab_project
  ON public.research_workflows (lab_id, project_id, status);

-- 2. Research Workflow Stages (ordered, customizable scientific pipeline steps)
CREATE TABLE IF NOT EXISTS public.research_workflow_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES public.research_workflows(id) ON DELETE RESTRICT,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  stage_order integer NOT NULL CHECK (stage_order >= 1),
  stage_key text NOT NULL CHECK (char_length(stage_key) BETWEEN 2 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 200),
  description text,
  required_record_types text[] NOT NULL DEFAULT ARRAY[]::text[],
  completion_criteria text,
  responsible_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'in_progress', 'completed', 'skipped', 'blocked')
  ),
  started_at timestamptz,
  completed_at timestamptz,
  completed_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, stage_order),
  UNIQUE (workflow_id, stage_key),
  UNIQUE (id, lab_id)
);

CREATE INDEX IF NOT EXISTS idx_research_workflow_stages_wf
  ON public.research_workflow_stages (workflow_id, stage_order);

-- 3. Research Workflow Record Links (references real records in existing modules)
CREATE TABLE IF NOT EXISTS public.research_workflow_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES public.research_workflows(id) ON DELETE RESTRICT,
  stage_id uuid REFERENCES public.research_workflow_stages(id) ON DELETE RESTRICT,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'plant_material',
      'seed_lot',
      'in_vitro_culture',
      'sample',
      'experiment',
      'experiment_group',
      'experiment_replicate',
      'protocol_version',
      'eln_entry',
      'inventory_lot',
      'equipment',
      'dataset',
      'dataset_revision',
      'analysis',
      'analysis_run',
      'stored_file'
    )
  ),
  entity_id uuid NOT NULL,
  entity_label text,
  link_role text NOT NULL DEFAULT 'primary' CHECK (
    link_role IN ('primary', 'input', 'output', 'reference', 'attachment')
  ),
  notes text,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, stage_id, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_research_workflow_links_wf
  ON public.research_workflow_links (workflow_id, stage_id);
CREATE INDEX IF NOT EXISTS idx_research_workflow_links_entity
  ON public.research_workflow_links (lab_id, entity_type, entity_id);

-- 4. Immutable Research Workflow History (append-only stage/status transition log)
CREATE TABLE IF NOT EXISTS public.research_workflow_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES public.research_workflows(id) ON DELETE RESTRICT,
  stage_id uuid REFERENCES public.research_workflow_stages(id) ON DELETE RESTRICT,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (
    event_type IN (
      'workflow_created',
      'workflow_status_changed',
      'stage_status_changed',
      'record_linked',
      'observation_synced',
      'report_generated'
    )
  ),
  previous_status text,
  new_status text,
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_research_workflow_history_wf
  ON public.research_workflow_history (workflow_id, created_at DESC);

-- 5. Experiment Observations (direct experimental observation capture -> dataset sync)
CREATE TABLE IF NOT EXISTS public.experiment_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  experiment_id uuid NOT NULL REFERENCES public.experiments(id) ON DELETE RESTRICT,
  experiment_group_id uuid REFERENCES public.experiment_groups(id) ON DELETE RESTRICT,
  experiment_replicate_id uuid REFERENCES public.experiment_replicates(id) ON DELETE RESTRICT,
  sample_id uuid REFERENCES public.samples(id) ON DELETE RESTRICT,
  plant_material_id uuid REFERENCES public.plant_materials(id) ON DELETE RESTRICT,
  workflow_id uuid REFERENCES public.research_workflows(id) ON DELETE RESTRICT,
  observed_at timestamptz NOT NULL DEFAULT now(),
  observed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  variable_key text NOT NULL CHECK (char_length(variable_key) BETWEEN 1 AND 80),
  variable_name text NOT NULL CHECK (char_length(variable_name) BETWEEN 1 AND 150),
  unit text,
  data_type text NOT NULL DEFAULT 'numeric' CHECK (
    data_type IN ('numeric', 'integer', 'categorical', 'boolean', 'text')
  ),
  is_missing boolean NOT NULL DEFAULT false,
  value_numeric double precision,
  value_integer integer,
  value_text text,
  value_boolean boolean,
  value_categorical text,
  validity_status text NOT NULL DEFAULT 'valid' CHECK (
    validity_status IN ('valid', 'suspect', 'invalid')
  ),
  notes text,
  stored_file_id uuid REFERENCES public.stored_files(id) ON DELETE RESTRICT,
  synced_dataset_id uuid REFERENCES public.scientific_datasets(id) ON DELETE RESTRICT,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (is_missing = true AND value_numeric IS NULL AND value_integer IS NULL AND value_text IS NULL AND value_boolean IS NULL AND value_categorical IS NULL)
    OR (
      is_missing = false AND (
        (data_type = 'numeric' AND value_numeric IS NOT NULL)
        OR (data_type = 'integer' AND value_integer IS NOT NULL)
        OR (data_type = 'text' AND value_text IS NOT NULL)
        OR (data_type = 'boolean' AND value_boolean IS NOT NULL)
        OR (data_type = 'categorical' AND value_categorical IS NOT NULL)
      )
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_experiment_observations_exp
  ON public.experiment_observations (lab_id, experiment_id, observed_at DESC);

-- 6. Scientific Reports & Immutable Report Versions
CREATE TABLE IF NOT EXISTS public.scientific_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE RESTRICT,
  workflow_id uuid REFERENCES public.research_workflows(id) ON DELETE RESTRICT,
  analysis_id uuid NOT NULL REFERENCES public.statistical_analyses(id) ON DELETE RESTRICT,
  analysis_run_id uuid REFERENCES public.analysis_runs(id) ON DELETE RESTRICT,
  report_code text NOT NULL CHECK (char_length(report_code) BETWEEN 2 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 250),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_id, report_code),
  UNIQUE (id, lab_id)
);

CREATE INDEX IF NOT EXISTS idx_scientific_reports_lab_project
  ON public.scientific_reports (lab_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.scientific_report_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.scientific_reports(id) ON DELETE RESTRICT,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  version_number integer NOT NULL CHECK (version_number >= 1),
  export_format text NOT NULL CHECK (export_format IN ('pdf', 'docx')),
  dataset_id uuid NOT NULL REFERENCES public.scientific_datasets(id) ON DELETE RESTRICT,
  dataset_revision_number integer NOT NULL CHECK (dataset_revision_number >= 1),
  provenance_snapshot jsonb NOT NULL,
  summary_markdown text NOT NULL,
  stored_file_id uuid NOT NULL REFERENCES public.stored_files(id) ON DELETE RESTRICT,
  sha256_checksum text NOT NULL CHECK (char_length(sha256_checksum) = 64),
  generated_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_scientific_report_versions_report
  ON public.scientific_report_versions (report_id, version_number DESC);

-- 7. Immutability Triggers for Workflow History and Report Versions
CREATE OR REPLACE FUNCTION public.prevent_workflow_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_WORKFLOW_HISTORY: % is append-only; UPDATE and DELETE are prohibited', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_workflow_history_mutation() OWNER TO lims_owner;

DROP TRIGGER IF EXISTS trg_research_workflow_history_immutable ON public.research_workflow_history;
CREATE TRIGGER trg_research_workflow_history_immutable
  BEFORE UPDATE OR DELETE ON public.research_workflow_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_workflow_history_mutation();

DROP TRIGGER IF EXISTS trg_scientific_report_versions_immutable ON public.scientific_report_versions;
CREATE TRIGGER trg_scientific_report_versions_immutable
  BEFORE UPDATE OR DELETE ON public.scientific_report_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_workflow_history_mutation();

-- 8. Ownership, ENABLE + FORCE ROW LEVEL SECURITY, Policies & Least-Privilege Grants
ALTER TABLE public.research_workflows OWNER TO lims_owner;
ALTER TABLE public.research_workflow_stages OWNER TO lims_owner;
ALTER TABLE public.research_workflow_links OWNER TO lims_owner;
ALTER TABLE public.research_workflow_history OWNER TO lims_owner;
ALTER TABLE public.experiment_observations OWNER TO lims_owner;
ALTER TABLE public.scientific_reports OWNER TO lims_owner;
ALTER TABLE public.scientific_report_versions OWNER TO lims_owner;

ALTER TABLE public.research_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflows FORCE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflow_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflow_stages FORCE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflow_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflow_links FORCE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflow_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_workflow_history FORCE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_observations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.scientific_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scientific_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE public.scientific_report_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scientific_report_versions FORCE ROW LEVEL SECURITY;

-- lims_owner admin policies
DROP POLICY IF EXISTS research_workflows_owner_admin_policy ON public.research_workflows;
CREATE POLICY research_workflows_owner_admin_policy ON public.research_workflows FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS research_workflow_stages_owner_admin_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_owner_admin_policy ON public.research_workflow_stages FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS research_workflow_links_owner_admin_policy ON public.research_workflow_links;
CREATE POLICY research_workflow_links_owner_admin_policy ON public.research_workflow_links FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS research_workflow_history_owner_admin_policy ON public.research_workflow_history;
CREATE POLICY research_workflow_history_owner_admin_policy ON public.research_workflow_history FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS experiment_observations_owner_admin_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_owner_admin_policy ON public.experiment_observations FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS scientific_reports_owner_admin_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_owner_admin_policy ON public.scientific_reports FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS scientific_report_versions_owner_admin_policy ON public.scientific_report_versions;
CREATE POLICY scientific_report_versions_owner_admin_policy ON public.scientific_report_versions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

-- lims_app tenant RLS policies: research_workflows
DROP POLICY IF EXISTS research_workflows_select_policy ON public.research_workflows;
CREATE POLICY research_workflows_select_policy ON public.research_workflows
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS research_workflows_insert_policy ON public.research_workflows;
CREATE POLICY research_workflows_insert_policy ON public.research_workflows
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND created_by_user_id = public.app_current_user_id()
  );

DROP POLICY IF EXISTS research_workflows_update_policy ON public.research_workflows;
CREATE POLICY research_workflows_update_policy ON public.research_workflows
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  );

-- lims_app tenant RLS policies: research_workflow_stages
DROP POLICY IF EXISTS research_workflow_stages_select_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_select_policy ON public.research_workflow_stages
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS research_workflow_stages_insert_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_insert_policy ON public.research_workflow_stages
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
  );

DROP POLICY IF EXISTS research_workflow_stages_update_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_update_policy ON public.research_workflow_stages
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  );

-- lims_app tenant RLS policies: research_workflow_links
DROP POLICY IF EXISTS research_workflow_links_select_policy ON public.research_workflow_links;
CREATE POLICY research_workflow_links_select_policy ON public.research_workflow_links
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS research_workflow_links_insert_policy ON public.research_workflow_links;
CREATE POLICY research_workflow_links_insert_policy ON public.research_workflow_links
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND linked_by_user_id = public.app_current_user_id()
  );

-- lims_app tenant RLS policies: research_workflow_history (append-only)
DROP POLICY IF EXISTS research_workflow_history_select_policy ON public.research_workflow_history;
CREATE POLICY research_workflow_history_select_policy ON public.research_workflow_history
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS research_workflow_history_insert_policy ON public.research_workflow_history;
CREATE POLICY research_workflow_history_insert_policy ON public.research_workflow_history
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND actor_user_id = public.app_current_user_id()
  );

-- lims_app tenant RLS policies: experiment_observations
DROP POLICY IF EXISTS experiment_observations_select_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_select_policy ON public.experiment_observations
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS experiment_observations_insert_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_insert_policy ON public.experiment_observations
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND observed_by_user_id = public.app_current_user_id()
  );

DROP POLICY IF EXISTS experiment_observations_update_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_update_policy ON public.experiment_observations
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  );

-- lims_app tenant RLS policies: scientific_reports & scientific_report_versions
DROP POLICY IF EXISTS scientific_reports_select_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_select_policy ON public.scientific_reports
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS scientific_reports_insert_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_insert_policy ON public.scientific_reports
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND created_by_user_id = public.app_current_user_id()
  );

DROP POLICY IF EXISTS scientific_reports_update_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_update_policy ON public.scientific_reports
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  );

DROP POLICY IF EXISTS scientific_report_versions_select_policy ON public.scientific_report_versions;
CREATE POLICY scientific_report_versions_select_policy ON public.scientific_report_versions
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS scientific_report_versions_insert_policy ON public.scientific_report_versions;
CREATE POLICY scientific_report_versions_insert_policy ON public.scientific_report_versions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND generated_by_user_id = public.app_current_user_id()
  );

-- Least-privilege grants (no DELETE or TRUNCATE for lims_app)
REVOKE ALL ON public.research_workflows FROM PUBLIC;
REVOKE ALL ON public.research_workflow_stages FROM PUBLIC;
REVOKE ALL ON public.research_workflow_links FROM PUBLIC;
REVOKE ALL ON public.research_workflow_history FROM PUBLIC;
REVOKE ALL ON public.experiment_observations FROM PUBLIC;
REVOKE ALL ON public.scientific_reports FROM PUBLIC;
REVOKE ALL ON public.scientific_report_versions FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON public.research_workflows TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.research_workflow_stages TO lims_app;
GRANT SELECT, INSERT ON public.research_workflow_links TO lims_app;
GRANT SELECT, INSERT ON public.research_workflow_history TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.experiment_observations TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.scientific_reports TO lims_app;
GRANT SELECT, INSERT ON public.scientific_report_versions TO lims_app;
