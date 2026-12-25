-- Migration 012: Y8 Scientific Data & Measurements Management, Variables,
-- Observations, Revisions, CSV Import Batches & RLS

-- ============================================================================
-- 0. Ensure composite (id, lab_id) FK target exists on equipment_usage_logs
-- ============================================================================

ALTER TABLE public.equipment_usage_logs
  ADD CONSTRAINT uq_equipment_usage_logs_id_lab UNIQUE (id, lab_id);

-- ============================================================================
-- 1. Scientific Datasets
-- ============================================================================

CREATE TABLE public.scientific_datasets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dataset_code varchar(64) NOT NULL,
  title varchar(240) NOT NULL,
  description text NULL,
  project_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  dataset_type varchar(80) NOT NULL,
  data_source varchar(32) NOT NULL DEFAULT 'manual' CHECK (
    data_source IN ('manual', 'csv_import', 'system_integration')
  ),
  status varchar(24) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'validated', 'finalized', 'archived')
  ),
  tags text[] NOT NULL DEFAULT '{}'::text[],
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision_number integer NOT NULL DEFAULT 1 CHECK (revision_number >= 1),
  parent_dataset_id uuid NULL,
  root_dataset_id uuid NULL,
  revision_reason text NULL,
  finalized_at timestamptz NULL,
  finalized_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_scientific_datasets_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_scientific_datasets_lab_code UNIQUE (lab_id, dataset_code),
  CONSTRAINT fk_datasets_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_datasets_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_datasets_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_datasets_parent_same_lab FOREIGN KEY (parent_dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_datasets_root_same_lab FOREIGN KEY (root_dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_scientific_datasets_lab_status
  ON public.scientific_datasets(lab_id, status, created_at DESC);

CREATE INDEX idx_scientific_datasets_lab_exp
  ON public.scientific_datasets(lab_id, experiment_id)
  WHERE experiment_id IS NOT NULL;

CREATE INDEX idx_scientific_datasets_lab_project
  ON public.scientific_datasets(lab_id, project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX idx_scientific_datasets_lab_eln
  ON public.scientific_datasets(lab_id, eln_entry_id)
  WHERE eln_entry_id IS NOT NULL;

-- ============================================================================
-- 2. Dataset Variables / Data Dictionary
-- ============================================================================

CREATE TABLE public.dataset_variables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dataset_id uuid NOT NULL,
  variable_code varchar(64) NOT NULL,
  name varchar(180) NOT NULL,
  description text NULL,
  data_type varchar(24) NOT NULL CHECK (
    data_type IN ('integer', 'decimal', 'text', 'boolean', 'date', 'categorical')
  ),
  unit varchar(48) NULL,
  min_value numeric(18, 6) NULL,
  max_value numeric(18, 6) NULL,
  allowed_categories text[] NULL,
  decimal_precision integer NULL CHECK (
    decimal_precision IS NULL OR (decimal_precision >= 0 AND decimal_precision <= 10)
  ),
  is_required boolean NOT NULL DEFAULT false,
  measurement_method text NULL,
  protocol_id uuid NULL,
  protocol_reference text NULL,
  is_derived boolean NOT NULL DEFAULT false,
  derivation_formula jsonb NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dataset_variables_id_ds_lab UNIQUE (id, dataset_id, lab_id),
  CONSTRAINT uq_dataset_variables_ds_code UNIQUE (dataset_id, variable_code),
  CONSTRAINT chk_dataset_variables_range CHECK (
    min_value IS NULL OR max_value IS NULL OR max_value >= min_value
  ),
  CONSTRAINT fk_variables_dataset_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_variables_protocol_same_lab FOREIGN KEY (protocol_id, lab_id)
    REFERENCES public.protocols(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_dataset_variables_ds_order
  ON public.dataset_variables(lab_id, dataset_id, sort_order ASC, created_at ASC);

-- ============================================================================
-- 3. Dataset Observations
-- ============================================================================

CREATE TABLE public.dataset_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dataset_id uuid NOT NULL,
  observation_code varchar(64) NULL,
  experiment_id uuid NULL,
  experiment_group_id uuid NULL,
  experiment_replicate_id uuid NULL,
  sample_id uuid NULL,
  equipment_usage_log_id uuid NULL,
  eln_entry_id uuid NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  observed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  is_archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dataset_observations_id_ds_lab UNIQUE (id, dataset_id, lab_id),
  CONSTRAINT chk_obs_group_requires_exp CHECK (
    (experiment_group_id IS NULL AND experiment_replicate_id IS NULL) OR experiment_id IS NOT NULL
  ),
  CONSTRAINT fk_obs_dataset_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_obs_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_obs_group_same_exp_lab FOREIGN KEY (experiment_group_id, experiment_id, lab_id)
    REFERENCES public.experiment_groups(id, experiment_id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_obs_replicate_same_exp_lab FOREIGN KEY (experiment_replicate_id, experiment_id, lab_id)
    REFERENCES public.experiment_replicates(id, experiment_id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_obs_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_obs_equipment_usage_same_lab FOREIGN KEY (equipment_usage_log_id, lab_id)
    REFERENCES public.equipment_usage_logs(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_obs_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_dataset_observations_code_active
  ON public.dataset_observations(dataset_id, observation_code)
  WHERE observation_code IS NOT NULL AND is_archived = false;

CREATE UNIQUE INDEX uq_dataset_observations_dedup_sample_rep
  ON public.dataset_observations(dataset_id, sample_id, experiment_replicate_id, observed_at)
  WHERE sample_id IS NOT NULL AND experiment_replicate_id IS NOT NULL AND is_archived = false;

CREATE INDEX idx_dataset_observations_ds_time
  ON public.dataset_observations(lab_id, dataset_id, is_archived, observed_at DESC);

CREATE INDEX idx_dataset_observations_sample
  ON public.dataset_observations(lab_id, sample_id)
  WHERE sample_id IS NOT NULL;

CREATE INDEX idx_dataset_observations_equipment_usage
  ON public.dataset_observations(lab_id, equipment_usage_log_id)
  WHERE equipment_usage_log_id IS NOT NULL;

-- ============================================================================
-- 4. Dataset Measurements (Typed Values; Missing != 0)
-- ============================================================================

CREATE TABLE public.dataset_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dataset_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  variable_id uuid NOT NULL,
  is_missing boolean NOT NULL DEFAULT false,
  value_integer bigint NULL,
  value_numeric numeric(20, 6) NULL,
  value_text text NULL,
  value_boolean boolean NULL,
  value_date date NULL,
  value_categorical varchar(180) NULL,
  measured_at timestamptz NOT NULL DEFAULT now(),
  measured_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  data_origin varchar(24) NOT NULL DEFAULT 'raw' CHECK (
    data_origin IN ('raw', 'csv_import', 'derived', 'system')
  ),
  transformation_description text NULL,
  source_variable_ids uuid[] NULL,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_meas_observation_same_ds_lab FOREIGN KEY (observation_id, dataset_id, lab_id)
    REFERENCES public.dataset_observations(id, dataset_id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_meas_variable_same_ds_lab FOREIGN KEY (variable_id, dataset_id, lab_id)
    REFERENCES public.dataset_variables(id, dataset_id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_dataset_measurements_obs_var_active
  ON public.dataset_measurements(observation_id, variable_id)
  WHERE is_deleted = false;

CREATE INDEX idx_dataset_measurements_ds_obs
  ON public.dataset_measurements(lab_id, dataset_id, observation_id)
  WHERE is_deleted = false;

-- ============================================================================
-- 5. Dataset Revisions (Immutable)
-- ============================================================================

CREATE TABLE public.dataset_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  root_dataset_id uuid NOT NULL,
  parent_dataset_id uuid NOT NULL,
  new_dataset_id uuid NOT NULL,
  revision_number integer NOT NULL CHECK (revision_number >= 2),
  reason text NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dataset_revisions_new_ds UNIQUE (new_dataset_id),
  CONSTRAINT fk_rev_root_same_lab FOREIGN KEY (root_dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_rev_parent_same_lab FOREIGN KEY (parent_dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_rev_new_same_lab FOREIGN KEY (new_dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_dataset_revisions_root
  ON public.dataset_revisions(lab_id, root_dataset_id, revision_number ASC);

-- ============================================================================
-- 6. CSV Import Batches & Errors (Immutable Audit Trail)
-- ============================================================================

CREATE TABLE public.dataset_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dataset_id uuid NOT NULL,
  file_name varchar(255) NOT NULL,
  delimiter varchar(8) NOT NULL,
  decimal_separator varchar(4) NOT NULL,
  total_rows integer NOT NULL CHECK (total_rows >= 0),
  success_rows integer NOT NULL CHECK (success_rows >= 0),
  error_rows integer NOT NULL CHECK (error_rows >= 0),
  status varchar(24) NOT NULL CHECK (status IN ('preview', 'committed', 'failed')),
  imported_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dataset_import_batches_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_import_batch_ds_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_dataset_import_batches_ds
  ON public.dataset_import_batches(lab_id, dataset_id, created_at DESC);

CREATE TABLE public.dataset_import_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 1),
  column_name varchar(180) NULL,
  raw_value text NULL,
  error_code varchar(64) NOT NULL,
  error_message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_import_err_batch_same_lab FOREIGN KEY (batch_id, lab_id)
    REFERENCES public.dataset_import_batches(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_dataset_import_errors_batch
  ON public.dataset_import_errors(lab_id, batch_id, row_number ASC);

-- ============================================================================
-- 7. Triggers: Updated_at, Finalized Dataset Immutability, Measurement Guard
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_y8_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_y8_set_updated_at() OWNER TO lims_owner;

CREATE TRIGGER trg_scientific_datasets_updated_at
  BEFORE UPDATE ON public.scientific_datasets
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_y8_set_updated_at();

CREATE TRIGGER trg_dataset_variables_updated_at
  BEFORE UPDATE ON public.dataset_variables
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_y8_set_updated_at();

CREATE TRIGGER trg_dataset_observations_updated_at
  BEFORE UPDATE ON public.dataset_observations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_y8_set_updated_at();

CREATE TRIGGER trg_dataset_measurements_updated_at
  BEFORE UPDATE ON public.dataset_measurements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_y8_set_updated_at();

-- Prevent mutations on finalized/archived datasets
CREATE OR REPLACE FUNCTION public.fn_scientific_datasets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DATASET_DELETE_NOT_ALLOWED: scientific_datasets cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('finalized', 'archived') THEN
    RAISE EXCEPTION 'FINALIZED_DATASET_IMMUTABLE: dataset % has status % and cannot be modified',
      OLD.id, OLD.status
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'finalized' AND OLD.status <> 'finalized' THEN
    NEW.finalized_at := COALESCE(NEW.finalized_at, now());
  END IF;

  IF NEW.status = 'archived' AND OLD.status <> 'archived' THEN
    NEW.archived_at := COALESCE(NEW.archived_at, now());
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_scientific_datasets_guard() OWNER TO lims_owner;

CREATE TRIGGER trg_scientific_datasets_guard
  BEFORE UPDATE OR DELETE ON public.scientific_datasets
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_scientific_datasets_guard();

-- Prevent mutating child rows (variables, observations, measurements) of finalized/archived datasets
CREATE OR REPLACE FUNCTION public.fn_dataset_child_immutability_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ds_id uuid;
  v_status varchar(24);
BEGIN
  v_ds_id := COALESCE(NEW.dataset_id, OLD.dataset_id);
  SELECT status INTO v_status
  FROM public.scientific_datasets
  WHERE id = v_ds_id
  FOR SHARE;

  IF v_status IN ('finalized', 'archived') THEN
    RAISE EXCEPTION 'FINALIZED_DATASET_IMMUTABLE: child records of dataset % (%) cannot be modified',
      v_ds_id, v_status
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_dataset_child_immutability_guard() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_dataset_child_immutability_guard() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_dataset_child_immutability_guard() TO lims_app;

CREATE TRIGGER trg_dataset_variables_immutability
  BEFORE INSERT OR UPDATE OR DELETE ON public.dataset_variables
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_dataset_child_immutability_guard();

CREATE TRIGGER trg_dataset_observations_immutability
  BEFORE INSERT OR UPDATE OR DELETE ON public.dataset_observations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_dataset_child_immutability_guard();

CREATE TRIGGER trg_dataset_measurements_immutability
  BEFORE INSERT OR UPDATE OR DELETE ON public.dataset_measurements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_dataset_child_immutability_guard();

-- Validate measurement value type, range, and categorical constraints (Missing != 0)
CREATE OR REPLACE FUNCTION public.fn_dataset_measurements_validate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_var record;
BEGIN
  IF NEW.is_deleted THEN
    RETURN NEW;
  END IF;

  SELECT data_type, min_value, max_value, allowed_categories
    INTO v_var
  FROM public.dataset_variables
  WHERE id = NEW.variable_id
    AND dataset_id = NEW.dataset_id
    AND lab_id = NEW.lab_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'VARIABLE_NOT_FOUND: variable % not found in dataset %',
      NEW.variable_id, NEW.dataset_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NEW.is_missing THEN
    NEW.value_integer := NULL;
    NEW.value_numeric := NULL;
    NEW.value_text := NULL;
    NEW.value_boolean := NULL;
    NEW.value_date := NULL;
    NEW.value_categorical := NULL;
    RETURN NEW;
  END IF;

  IF v_var.data_type = 'integer' THEN
    IF NEW.value_integer IS NULL THEN
      RAISE EXCEPTION 'INVALID_MEASUREMENT_TYPE: integer variable requires value_integer'
        USING ERRCODE = '22023';
    END IF;
    IF v_var.min_value IS NOT NULL AND NEW.value_integer::numeric < v_var.min_value THEN
      RAISE EXCEPTION 'MEASUREMENT_OUT_OF_RANGE: value % < min %', NEW.value_integer, v_var.min_value
        USING ERRCODE = '22023';
    END IF;
    IF v_var.max_value IS NOT NULL AND NEW.value_integer::numeric > v_var.max_value THEN
      RAISE EXCEPTION 'MEASUREMENT_OUT_OF_RANGE: value % > max %', NEW.value_integer, v_var.max_value
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_var.data_type = 'decimal' THEN
    IF NEW.value_numeric IS NULL THEN
      RAISE EXCEPTION 'INVALID_MEASUREMENT_TYPE: decimal variable requires value_numeric'
        USING ERRCODE = '22023';
    END IF;
    IF v_var.min_value IS NOT NULL AND NEW.value_numeric < v_var.min_value THEN
      RAISE EXCEPTION 'MEASUREMENT_OUT_OF_RANGE: value % < min %', NEW.value_numeric, v_var.min_value
        USING ERRCODE = '22023';
    END IF;
    IF v_var.max_value IS NOT NULL AND NEW.value_numeric > v_var.max_value THEN
      RAISE EXCEPTION 'MEASUREMENT_OUT_OF_RANGE: value % > max %', NEW.value_numeric, v_var.max_value
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_var.data_type = 'text' THEN
    IF NEW.value_text IS NULL OR length(btrim(NEW.value_text)) = 0 THEN
      RAISE EXCEPTION 'INVALID_MEASUREMENT_TYPE: text variable requires non-empty value_text'
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_var.data_type = 'boolean' THEN
    IF NEW.value_boolean IS NULL THEN
      RAISE EXCEPTION 'INVALID_MEASUREMENT_TYPE: boolean variable requires value_boolean'
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_var.data_type = 'date' THEN
    IF NEW.value_date IS NULL THEN
      RAISE EXCEPTION 'INVALID_MEASUREMENT_TYPE: date variable requires value_date'
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_var.data_type = 'categorical' THEN
    IF NEW.value_categorical IS NULL OR length(btrim(NEW.value_categorical)) = 0 THEN
      RAISE EXCEPTION 'INVALID_MEASUREMENT_TYPE: categorical variable requires value_categorical'
        USING ERRCODE = '22023';
    END IF;
    IF v_var.allowed_categories IS NOT NULL AND cardinality(v_var.allowed_categories) > 0 THEN
      IF NOT (NEW.value_categorical = ANY(v_var.allowed_categories)) THEN
        RAISE EXCEPTION 'INVALID_CATEGORICAL_VALUE: % is not in allowed categories', NEW.value_categorical
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_dataset_measurements_validate() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_dataset_measurements_validate() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_dataset_measurements_validate() TO lims_app;

CREATE TRIGGER trg_dataset_measurements_validate
  BEFORE INSERT OR UPDATE ON public.dataset_measurements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_dataset_measurements_validate();

-- Immutable revisions & import errors
CREATE OR REPLACE FUNCTION public.fn_prevent_y8_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_DATASET_AUDIT_RECORD: % cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_y8_audit_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_dataset_revisions_immutable
  BEFORE UPDATE OR DELETE ON public.dataset_revisions
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y8_audit_mutation();

CREATE TRIGGER trg_dataset_import_errors_immutable
  BEFORE UPDATE OR DELETE ON public.dataset_import_errors
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y8_audit_mutation();

-- ============================================================================
-- 8. Authorization Helper & FORCE ROW LEVEL SECURITY
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_write_dataset_in_current_lab()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.lab_memberships lm
    WHERE lm.user_id = public.app_current_user_id()
      AND lm.lab_id = public.app_current_lab_id()
      AND lm.is_active = true
      AND lm.role IN ('lab_admin', 'principal_investigator', 'researcher', 'analyst', 'technician')
  );
$$;

ALTER FUNCTION public.app_can_write_dataset_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_dataset_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_dataset_in_current_lab() TO lims_app;

ALTER TABLE public.scientific_datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scientific_datasets FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_variables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_variables FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_observations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_measurements FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_import_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_import_errors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dataset_import_errors FORCE ROW LEVEL SECURITY;

-- Owner policies
CREATE POLICY owner_admin_policy ON public.scientific_datasets FOR ALL TO lims_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_admin_policy ON public.dataset_variables FOR ALL TO lims_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_admin_policy ON public.dataset_observations FOR ALL TO lims_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_admin_policy ON public.dataset_measurements FOR ALL TO lims_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_admin_policy ON public.dataset_revisions FOR ALL TO lims_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_admin_policy ON public.dataset_import_batches FOR ALL TO lims_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_admin_policy ON public.dataset_import_errors FOR ALL TO lims_owner USING (true) WITH CHECK (true);

-- Lab-isolated policies for lims_app
CREATE POLICY scientific_datasets_select_policy ON public.scientific_datasets
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY scientific_datasets_insert_policy ON public.scientific_datasets
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());
CREATE POLICY scientific_datasets_update_policy ON public.scientific_datasets
  FOR UPDATE TO lims_app
  USING (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab())
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

CREATE POLICY dataset_variables_select_policy ON public.dataset_variables
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY dataset_variables_insert_policy ON public.dataset_variables
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());
CREATE POLICY dataset_variables_update_policy ON public.dataset_variables
  FOR UPDATE TO lims_app
  USING (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab())
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

CREATE POLICY dataset_observations_select_policy ON public.dataset_observations
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY dataset_observations_insert_policy ON public.dataset_observations
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());
CREATE POLICY dataset_observations_update_policy ON public.dataset_observations
  FOR UPDATE TO lims_app
  USING (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab())
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

CREATE POLICY dataset_measurements_select_policy ON public.dataset_measurements
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY dataset_measurements_insert_policy ON public.dataset_measurements
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());
CREATE POLICY dataset_measurements_update_policy ON public.dataset_measurements
  FOR UPDATE TO lims_app
  USING (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab())
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

CREATE POLICY dataset_revisions_select_policy ON public.dataset_revisions
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY dataset_revisions_insert_policy ON public.dataset_revisions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

CREATE POLICY dataset_import_batches_select_policy ON public.dataset_import_batches
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY dataset_import_batches_insert_policy ON public.dataset_import_batches
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

CREATE POLICY dataset_import_errors_select_policy ON public.dataset_import_errors
  FOR SELECT TO lims_app
  USING (lab_id = public.app_current_lab_id());
CREATE POLICY dataset_import_errors_insert_policy ON public.dataset_import_errors
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.app_current_lab_id() AND public.app_can_write_dataset_in_current_lab());

-- ============================================================================
-- 9. Least-Privilege Grants for lims_app (No DELETE / TRUNCATE)
-- ============================================================================

REVOKE ALL ON TABLE
  public.scientific_datasets,
  public.dataset_variables,
  public.dataset_observations,
  public.dataset_measurements,
  public.dataset_revisions,
  public.dataset_import_batches,
  public.dataset_import_errors
FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.scientific_datasets,
  public.dataset_variables,
  public.dataset_observations,
  public.dataset_measurements
TO lims_app;

GRANT SELECT, INSERT ON TABLE
  public.dataset_revisions,
  public.dataset_import_batches,
  public.dataset_import_errors
TO lims_app;
