-- ============================================================================
-- Migration: 008_add_experiments_management_and_rls.sql
-- Purpose: Implement Y4 Experiment Management (Deney Yönetimi) relational data
--          model (`experiments`, `experiment_groups`, `experiment_replicates`,
--          `experiment_samples`), foreign-key integrity, immutability triggers,
--          and session-bound PostgreSQL Row-Level Security (RLS) policies.
-- ============================================================================

-- Ensure `public.samples` has a composite unique constraint on `(id, lab_id)`
-- so `experiment_replicates` and `experiment_samples` can enforce same-lab
-- foreign-key integrity at the schema level.
ALTER TABLE public.samples
  ADD CONSTRAINT samples_id_lab_unique UNIQUE (id, lab_id);

-- ============================================================================
-- 1. Core Experiments Table (`public.experiments`)
-- ============================================================================

CREATE TABLE public.experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL,
  experiment_code text NOT NULL CHECK (
    experiment_code = pg_catalog.btrim(experiment_code)
    AND pg_catalog.char_length(experiment_code) BETWEEN 2 AND 64
  ),
  title text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 2 AND 240
  ),
  objective text CHECK (
    objective IS NULL OR pg_catalog.char_length(objective) <= 2000
  ),
  description text CHECK (
    description IS NULL OR pg_catalog.char_length(description) <= 4000
  ),
  lead_researcher_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  experiment_type text NOT NULL CHECK (
    experiment_type ~ '^[a-z0-9_]{2,64}$'
  ),
  design_type text NOT NULL DEFAULT 'completely_randomized' CHECK (
    design_type ~ '^[a-z0-9_]{2,64}$'
  ),
  design_config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(design_config) = 'object'
  ),
  organism_species text CHECK (
    organism_species IS NULL OR pg_catalog.char_length(pg_catalog.btrim(organism_species)) <= 160
  ),
  genotype_cultivar text CHECK (
    genotype_cultivar IS NULL OR pg_catalog.char_length(pg_catalog.btrim(genotype_cultivar)) <= 160
  ),
  experimental_material text CHECK (
    experimental_material IS NULL OR pg_catalog.char_length(pg_catalog.btrim(experimental_material)) <= 200
  ),
  experimental_unit text CHECK (
    experimental_unit IS NULL OR pg_catalog.char_length(pg_catalog.btrim(experimental_unit)) <= 200
  ),
  treatment_summary text CHECK (
    treatment_summary IS NULL OR pg_catalog.char_length(treatment_summary) <= 1000
  ),
  planned_replicates_per_group integer NOT NULL DEFAULT 3 CHECK (
    planned_replicates_per_group BETWEEN 1 AND 500
  ),
  start_date date,
  end_date date,
  status text NOT NULL DEFAULT 'planned' CHECK (
    status IN (
      'planned',
      'active',
      'on_hold',
      'completed',
      'archived'
    )
  ),
  notes text CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(metadata) = 'object'
  ),
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT experiments_id_lab_unique UNIQUE (id, lab_id),
  CONSTRAINT experiments_id_project_lab_unique UNIQUE (id, project_id, lab_id),
  CONSTRAINT experiments_lab_experiment_code_unique UNIQUE (lab_id, experiment_code),
  CONSTRAINT experiments_project_same_lab_fk
    FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiments_date_order_check CHECK (
    start_date IS NULL OR end_date IS NULL OR start_date <= end_date
  ),
  CONSTRAINT experiments_archived_timestamp_check CHECK (
    (status = 'archived' AND archived_at IS NOT NULL)
    OR (status <> 'archived' AND archived_at IS NULL)
  )
);

ALTER TABLE public.experiments OWNER TO lims_owner;

CREATE UNIQUE INDEX idx_experiments_lab_upper_experiment_code
  ON public.experiments (lab_id, pg_catalog.upper(experiment_code));

CREATE INDEX idx_experiments_lab_project
  ON public.experiments (lab_id, project_id);

CREATE INDEX idx_experiments_lab_status
  ON public.experiments (lab_id, status);

CREATE INDEX idx_experiments_lab_type
  ON public.experiments (lab_id, experiment_type);

CREATE INDEX idx_experiments_lab_dates
  ON public.experiments (lab_id, start_date DESC, end_date DESC);

CREATE INDEX idx_experiments_lead_researcher
  ON public.experiments (lead_researcher_id);

-- ============================================================================
-- 2. Experiment Groups & Treatments Table (`public.experiment_groups`)
-- ============================================================================

CREATE TABLE public.experiment_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  group_code text NOT NULL CHECK (
    group_code = pg_catalog.btrim(group_code)
    AND pg_catalog.char_length(group_code) BETWEEN 1 AND 48
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 160
  ),
  group_type text NOT NULL DEFAULT 'treatment' CHECK (
    group_type IN ('control', 'positive_control', 'negative_control', 'treatment')
  ),
  treatment_name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(treatment_name)) BETWEEN 1 AND 200
  ),
  treatment_dose numeric(14, 4) CHECK (
    treatment_dose IS NULL OR treatment_dose >= 0
  ),
  treatment_unit text CHECK (
    treatment_unit IS NULL OR pg_catalog.char_length(pg_catalog.btrim(treatment_unit)) <= 64
  ),
  experimental_unit text CHECK (
    experimental_unit IS NULL OR pg_catalog.char_length(pg_catalog.btrim(experimental_unit)) <= 200
  ),
  replicate_count integer NOT NULL DEFAULT 3 CHECK (
    replicate_count BETWEEN 1 AND 500
  ),
  block_label text CHECK (
    block_label IS NULL OR pg_catalog.char_length(pg_catalog.btrim(block_label)) <= 80
  ),
  description text CHECK (
    description IS NULL OR pg_catalog.char_length(description) <= 2000
  ),
  factors jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(factors) = 'object'
  ),
  display_order integer NOT NULL DEFAULT 1 CHECK (
    display_order BETWEEN 1 AND 10000
  ),
  is_active boolean NOT NULL DEFAULT true,
  archived_at timestamptz,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT experiment_groups_id_exp_lab_unique UNIQUE (id, experiment_id, lab_id),
  CONSTRAINT experiment_groups_experiment_same_lab_fk
    FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_groups_archived_consistency_check CHECK (
    (is_active = true AND archived_at IS NULL)
    OR (is_active = false AND archived_at IS NOT NULL)
  )
);

ALTER TABLE public.experiment_groups OWNER TO lims_owner;

CREATE UNIQUE INDEX idx_experiment_groups_active_upper_code
  ON public.experiment_groups (experiment_id, pg_catalog.upper(group_code))
  WHERE is_active = true;

CREATE INDEX idx_experiment_groups_exp_order
  ON public.experiment_groups (experiment_id, is_active, display_order ASC, group_code ASC);

-- ============================================================================
-- 3. Experiment Replicates Table (`public.experiment_replicates`)
-- ============================================================================

CREATE TABLE public.experiment_replicates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL,
  group_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  replicate_number integer NOT NULL CHECK (
    replicate_number BETWEEN 1 AND 1000
  ),
  replicate_code text NOT NULL CHECK (
    replicate_code = pg_catalog.btrim(replicate_code)
    AND pg_catalog.char_length(replicate_code) BETWEEN 2 AND 64
  ),
  experimental_unit_label text CHECK (
    experimental_unit_label IS NULL OR pg_catalog.char_length(pg_catalog.btrim(experimental_unit_label)) <= 200
  ),
  block_number integer CHECK (
    block_number IS NULL OR block_number BETWEEN 1 AND 500
  ),
  sample_id uuid,
  status text NOT NULL DEFAULT 'planned' CHECK (
    status IN ('planned', 'in_progress', 'completed', 'excluded')
  ),
  outcome_notes text CHECK (
    outcome_notes IS NULL OR pg_catalog.char_length(outcome_notes) <= 2000
  ),
  measurements jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(measurements) = 'object'
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT experiment_replicates_id_exp_lab_unique UNIQUE (id, experiment_id, lab_id),
  CONSTRAINT experiment_replicates_group_exp_lab_fk
    FOREIGN KEY (group_id, experiment_id, lab_id)
    REFERENCES public.experiment_groups (id, experiment_id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_replicates_sample_same_lab_fk
    FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples (id, lab_id)
    ON DELETE RESTRICT
);

ALTER TABLE public.experiment_replicates OWNER TO lims_owner;

CREATE UNIQUE INDEX idx_experiment_replicates_active_group_num
  ON public.experiment_replicates (group_id, replicate_number)
  WHERE is_active = true;

CREATE UNIQUE INDEX idx_experiment_replicates_active_exp_code
  ON public.experiment_replicates (experiment_id, pg_catalog.upper(replicate_code))
  WHERE is_active = true;

CREATE INDEX idx_experiment_replicates_exp_group
  ON public.experiment_replicates (experiment_id, group_id, is_active, replicate_number ASC);

-- ============================================================================
-- 4. Experiment–Sample Association & History Table (`public.experiment_samples`)
-- ============================================================================

CREATE TABLE public.experiment_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL,
  sample_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  group_id uuid,
  replicate_id uuid,
  usage_role text NOT NULL DEFAULT 'input_material' CHECK (
    usage_role IN (
      'source_material',
      'input_material',
      'treatment_sample',
      'replicate_sample',
      'output_sample',
      'quality_control'
    )
  ),
  notes text CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 1000
  ),
  is_active boolean NOT NULL DEFAULT true,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  unlinked_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  unlinked_at timestamptz,
  unlink_reason text CHECK (
    unlink_reason IS NULL OR pg_catalog.char_length(unlink_reason) <= 500
  ),
  CONSTRAINT experiment_samples_experiment_same_lab_fk
    FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_samples_sample_same_lab_fk
    FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_samples_group_exp_lab_fk
    FOREIGN KEY (group_id, experiment_id, lab_id)
    REFERENCES public.experiment_groups (id, experiment_id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_samples_rep_exp_lab_fk
    FOREIGN KEY (replicate_id, experiment_id, lab_id)
    REFERENCES public.experiment_replicates (id, experiment_id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_samples_unlink_consistency_check CHECK (
    (is_active = true AND unlinked_at IS NULL AND unlinked_by_user_id IS NULL)
    OR (is_active = false AND unlinked_at IS NOT NULL AND unlinked_by_user_id IS NOT NULL)
  )
);

ALTER TABLE public.experiment_samples OWNER TO lims_owner;

CREATE UNIQUE INDEX idx_experiment_samples_active_unique
  ON public.experiment_samples (experiment_id, sample_id)
  WHERE is_active = true;

CREATE INDEX idx_experiment_samples_experiment
  ON public.experiment_samples (experiment_id, is_active, linked_at DESC);

CREATE INDEX idx_experiment_samples_sample
  ON public.experiment_samples (sample_id, is_active, linked_at DESC);

-- ============================================================================
-- 5. Immutability & Timestamp Maintenance Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.experiments_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'archived' AND NEW.archived_at IS NULL THEN
      NEW.archived_at := pg_catalog.clock_timestamp();
    ELSIF NEW.status <> 'archived' THEN
      NEW.archived_at := NULL;
    END IF;
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_EXPERIMENT_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status = 'archived' THEN
      NEW.archived_at := COALESCE(OLD.archived_at, NEW.archived_at, pg_catalog.clock_timestamp());
    ELSE
      NEW.archived_at := NULL;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.experiments_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.experiments_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.experiments_before_write_trigger_fn() TO lims_app;

CREATE TRIGGER trg_experiments_before_write
  BEFORE INSERT OR UPDATE ON public.experiments
  FOR EACH ROW
  EXECUTE FUNCTION public.experiments_before_write_trigger_fn();

CREATE OR REPLACE FUNCTION public.experiment_children_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    IF TG_TABLE_NAME = 'experiment_groups' THEN
      IF NEW.is_active = false AND NEW.archived_at IS NULL THEN
        NEW.archived_at := pg_catalog.clock_timestamp();
      ELSIF NEW.is_active = true THEN
        NEW.archived_at := NULL;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.experiment_id IS DISTINCT FROM OLD.experiment_id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_EXPERIMENT_CHILD_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF TG_TABLE_NAME = 'experiment_groups' THEN
      IF NEW.is_active = false THEN
        NEW.archived_at := COALESCE(OLD.archived_at, NEW.archived_at, pg_catalog.clock_timestamp());
      ELSE
        NEW.archived_at := NULL;
      END IF;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.experiment_children_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.experiment_children_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.experiment_children_before_write_trigger_fn() TO lims_app;

CREATE TRIGGER trg_experiment_groups_before_write
  BEFORE INSERT OR UPDATE ON public.experiment_groups
  FOR EACH ROW
  EXECUTE FUNCTION public.experiment_children_before_write_trigger_fn();

CREATE TRIGGER trg_experiment_replicates_before_write
  BEFORE INSERT OR UPDATE ON public.experiment_replicates
  FOR EACH ROW
  EXECUTE FUNCTION public.experiment_children_before_write_trigger_fn();

CREATE OR REPLACE FUNCTION public.experiment_samples_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.linked_at := COALESCE(NEW.linked_at, pg_catalog.clock_timestamp());
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.experiment_id IS DISTINCT FROM OLD.experiment_id
       OR NEW.sample_id IS DISTINCT FROM OLD.sample_id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.linked_by_user_id IS DISTINCT FROM OLD.linked_by_user_id
       OR NEW.linked_at IS DISTINCT FROM OLD.linked_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_EXPERIMENT_SAMPLE_LINK_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.is_active = false AND OLD.is_active = true THEN
      NEW.unlinked_at := COALESCE(NEW.unlinked_at, pg_catalog.clock_timestamp());
      NEW.unlinked_by_user_id := COALESCE(NEW.unlinked_by_user_id, public.app_current_user_id());
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.experiment_samples_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.experiment_samples_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.experiment_samples_before_write_trigger_fn() TO lims_app;

CREATE TRIGGER trg_experiment_samples_before_write
  BEFORE INSERT OR UPDATE ON public.experiment_samples
  FOR EACH ROW
  EXECUTE FUNCTION public.experiment_samples_before_write_trigger_fn();

-- ============================================================================
-- 6. Session-Bound Authorization Helper Functions for Experiment RLS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_read_experiment_in_current_lab(
  p_experiment_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.experiments e
    WHERE e.id = p_experiment_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_read_project_in_current_lab(e.project_id, e.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_read_experiment_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_experiment_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_experiment_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_experiment_in_current_lab(
  p_experiment_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.experiments e
    WHERE e.id = p_experiment_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND e.status <> 'archived'
      AND public.app_can_write_project_in_current_lab(e.project_id, e.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_experiment_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_experiment_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_experiment_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_link_sample_to_experiment(
  p_experiment_id uuid,
  p_sample_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.experiments e
    JOIN public.samples s
      ON s.id = p_sample_id
     AND s.lab_id = e.lab_id
    WHERE e.id = p_experiment_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND e.status <> 'archived'
      AND s.status <> 'archived'
      AND public.app_can_write_project_in_current_lab(e.project_id, e.lab_id)
      AND public.app_can_read_project_in_current_lab(s.project_id, s.lab_id)
      AND public.app_can_write_project_in_current_lab(s.project_id, s.lab_id)
      AND (s.project_id IS NULL OR s.project_id = e.project_id)
  );
$$;

ALTER FUNCTION public.app_can_link_sample_to_experiment(uuid, uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_link_sample_to_experiment(uuid, uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_link_sample_to_experiment(uuid, uuid, uuid) TO lims_app;

-- ============================================================================
-- 7. Row-Level Security (RLS) & Least-Privilege Grants
-- ============================================================================

-- 7.1 `public.experiments`
ALTER TABLE public.experiments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS experiments_owner_admin_policy ON public.experiments;
CREATE POLICY experiments_owner_admin_policy ON public.experiments
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS experiments_select_policy ON public.experiments;
CREATE POLICY experiments_select_policy ON public.experiments
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_read_project_in_current_lab(project_id, lab_id)
  );

DROP POLICY IF EXISTS experiments_insert_policy ON public.experiments;
CREATE POLICY experiments_insert_policy ON public.experiments
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_project_in_current_lab(project_id, lab_id)
    AND public.app_is_active_member_of_lab(lead_researcher_id, lab_id)
  );

DROP POLICY IF EXISTS experiments_update_policy ON public.experiments;
CREATE POLICY experiments_update_policy ON public.experiments
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_project_in_current_lab(project_id, lab_id)
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_project_in_current_lab(project_id, lab_id)
    AND public.app_is_active_member_of_lab(lead_researcher_id, lab_id)
  );

REVOKE ALL PRIVILEGES ON TABLE public.experiments FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.experiments TO lims_app;

-- 7.2 `public.experiment_groups`
ALTER TABLE public.experiment_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_groups FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS experiment_groups_owner_admin_policy ON public.experiment_groups;
CREATE POLICY experiment_groups_owner_admin_policy ON public.experiment_groups
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS experiment_groups_select_policy ON public.experiment_groups;
CREATE POLICY experiment_groups_select_policy ON public.experiment_groups
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
  );

DROP POLICY IF EXISTS experiment_groups_insert_policy ON public.experiment_groups;
CREATE POLICY experiment_groups_insert_policy ON public.experiment_groups
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  );

DROP POLICY IF EXISTS experiment_groups_update_policy ON public.experiment_groups;
CREATE POLICY experiment_groups_update_policy ON public.experiment_groups
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  );

REVOKE ALL PRIVILEGES ON TABLE public.experiment_groups FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.experiment_groups TO lims_app;

-- 7.3 `public.experiment_replicates`
ALTER TABLE public.experiment_replicates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_replicates FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS experiment_replicates_owner_admin_policy ON public.experiment_replicates;
CREATE POLICY experiment_replicates_owner_admin_policy ON public.experiment_replicates
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS experiment_replicates_select_policy ON public.experiment_replicates;
CREATE POLICY experiment_replicates_select_policy ON public.experiment_replicates
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
  );

DROP POLICY IF EXISTS experiment_replicates_insert_policy ON public.experiment_replicates;
CREATE POLICY experiment_replicates_insert_policy ON public.experiment_replicates
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
    AND (
      sample_id IS NULL
      OR public.app_can_link_sample_to_experiment(experiment_id, sample_id, lab_id)
    )
  );

DROP POLICY IF EXISTS experiment_replicates_update_policy ON public.experiment_replicates;
CREATE POLICY experiment_replicates_update_policy ON public.experiment_replicates
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
    AND (
      sample_id IS NULL
      OR public.app_can_link_sample_to_experiment(experiment_id, sample_id, lab_id)
    )
  );

REVOKE ALL PRIVILEGES ON TABLE public.experiment_replicates FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.experiment_replicates TO lims_app;

-- 7.4 `public.experiment_samples`
ALTER TABLE public.experiment_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_samples FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS experiment_samples_owner_admin_policy ON public.experiment_samples;
CREATE POLICY experiment_samples_owner_admin_policy ON public.experiment_samples
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS experiment_samples_select_policy ON public.experiment_samples;
CREATE POLICY experiment_samples_select_policy ON public.experiment_samples
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
  );

DROP POLICY IF EXISTS experiment_samples_insert_policy ON public.experiment_samples;
CREATE POLICY experiment_samples_insert_policy ON public.experiment_samples
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND linked_by_user_id = public.app_current_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_link_sample_to_experiment(experiment_id, sample_id, lab_id)
  );

DROP POLICY IF EXISTS experiment_samples_update_policy ON public.experiment_samples;
CREATE POLICY experiment_samples_update_policy ON public.experiment_samples
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  );

REVOKE ALL PRIVILEGES ON TABLE public.experiment_samples FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.experiment_samples TO lims_app;
