-- ============================================================================
-- Migration: 007_add_samples_management_and_rls.sql
-- Purpose: Implement Y3 Sample Management (Numune Yönetimi) data model,
--          constraints, indexes, immutability triggers, and session-bound
--          PostgreSQL Row-Level Security (RLS) policies.
-- ============================================================================

-- ============================================================================
-- 1. Sample Management Table (`public.samples`)
-- ============================================================================

CREATE TABLE public.samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  project_id uuid,
  sample_code text NOT NULL CHECK (
    sample_code = pg_catalog.btrim(sample_code)
    AND pg_catalog.char_length(sample_code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 200
  ),
  sample_type text NOT NULL CHECK (
    sample_type ~ '^[a-z0-9_]{2,64}$'
  ),
  source text CHECK (
    source IS NULL OR pg_catalog.char_length(pg_catalog.btrim(source)) <= 240
  ),
  organism_species text CHECK (
    organism_species IS NULL OR pg_catalog.char_length(pg_catalog.btrim(organism_species)) <= 160
  ),
  genotype_cultivar text CHECK (
    genotype_cultivar IS NULL OR pg_catalog.char_length(pg_catalog.btrim(genotype_cultivar)) <= 160
  ),
  material_type text CHECK (
    material_type IS NULL OR pg_catalog.char_length(pg_catalog.btrim(material_type)) <= 160
  ),
  collection_date date,
  responsible_researcher_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'registered' CHECK (
    status IN (
      'registered',
      'in_analysis',
      'stored',
      'depleted',
      'contaminated',
      'archived'
    )
  ),
  storage_condition text CHECK (
    storage_condition IS NULL OR pg_catalog.char_length(pg_catalog.btrim(storage_condition)) <= 160
  ),
  storage_location text CHECK (
    storage_location IS NULL OR pg_catalog.char_length(pg_catalog.btrim(storage_location)) <= 200
  ),
  description text CHECK (
    description IS NULL OR pg_catalog.char_length(description) <= 2000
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
  CONSTRAINT samples_lab_sample_code_unique UNIQUE (lab_id, sample_code),
  CONSTRAINT samples_project_same_lab_fk
    FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT samples_archived_timestamp_check CHECK (
    (status = 'archived' AND archived_at IS NOT NULL)
    OR (status <> 'archived' AND archived_at IS NULL)
  )
);

ALTER TABLE public.samples OWNER TO lims_owner;

-- Case-insensitive uniqueness within the same lab so 'smp-001' and 'SMP-001' cannot collide
CREATE UNIQUE INDEX idx_samples_lab_upper_sample_code
  ON public.samples (lab_id, pg_catalog.upper(sample_code));

CREATE INDEX idx_samples_lab_created_at
  ON public.samples (lab_id, created_at DESC);

CREATE INDEX idx_samples_lab_status
  ON public.samples (lab_id, status);

CREATE INDEX idx_samples_lab_type
  ON public.samples (lab_id, sample_type);

CREATE INDEX idx_samples_lab_project
  ON public.samples (lab_id, project_id);

CREATE INDEX idx_samples_lab_collection_date
  ON public.samples (lab_id, collection_date DESC);

CREATE INDEX idx_samples_responsible_researcher
  ON public.samples (responsible_researcher_id);

-- ============================================================================
-- 2. Trigger for Immutable Columns & Automatic Timestamp / Archive Maintenance
-- ============================================================================

CREATE OR REPLACE FUNCTION public.samples_before_write_trigger_fn()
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
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_SAMPLE_COLUMN'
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

ALTER FUNCTION public.samples_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.samples_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.samples_before_write_trigger_fn() TO lims_app;

CREATE TRIGGER trg_samples_before_write
  BEFORE INSERT OR UPDATE ON public.samples
  FOR EACH ROW
  EXECUTE FUNCTION public.samples_before_write_trigger_fn();

-- ============================================================================
-- 3. Session-Bound Authorization Helper Functions for Sample RLS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_is_active_member_of_lab(
  p_user_id uuid,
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
    FROM public.lab_memberships lm
    JOIN public.users u
      ON u.id = lm.user_id
    JOIN public.labs l
      ON l.id = lm.lab_id
    WHERE p_lab_id IS NOT NULL
      AND p_user_id IS NOT NULL
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND lm.lab_id = p_lab_id
      AND lm.user_id = p_user_id
      AND lm.is_active = true
      AND u.is_active = true
      AND l.is_active = true
  );
$$;

ALTER FUNCTION public.app_is_active_member_of_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_is_active_member_of_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_is_active_member_of_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_project_in_current_lab(
  p_project_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN p_lab_id IS NULL
      OR p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id()
      OR NOT public.app_is_active_member_of_current_lab()
      THEN false
    WHEN p_project_id IS NULL
      THEN true
    ELSE EXISTS (
      SELECT 1
      FROM public.projects p
      WHERE p.id = p_project_id
        AND p.lab_id = p_lab_id
        AND (
          public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
          OR p.access_level = 'lab_members'
          OR p.lead_researcher_id = public.current_authenticated_user_id()
          OR EXISTS (
            SELECT 1
            FROM public.project_memberships pm
            WHERE pm.project_id = p.id
              AND pm.lab_id = p.lab_id
              AND pm.user_id = public.current_authenticated_user_id()
          )
        )
    )
  END;
$$;

ALTER FUNCTION public.app_can_read_project_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_project_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_project_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_project_in_current_lab(
  p_project_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN p_lab_id IS NULL
      OR p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id()
      OR NOT public.app_is_active_member_of_current_lab()
      OR public.app_current_user_lab_role() NOT IN (
        'lab_admin',
        'principal_investigator',
        'researcher',
        'analyst',
        'technician'
      )
      THEN false
    WHEN p_project_id IS NULL
      THEN true
    ELSE EXISTS (
      SELECT 1
      FROM public.projects p
      WHERE p.id = p_project_id
        AND p.lab_id = p_lab_id
        AND p.status IN ('planning', 'active', 'on_hold')
        AND (
          public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
          OR p.access_level = 'lab_members'
          OR p.lead_researcher_id = public.current_authenticated_user_id()
          OR EXISTS (
            SELECT 1
            FROM public.project_memberships pm
            WHERE pm.project_id = p.id
              AND pm.lab_id = p.lab_id
              AND pm.user_id = public.current_authenticated_user_id()
              AND pm.project_role IN ('project_lead', 'researcher', 'analyst')
          )
        )
    )
  END;
$$;

ALTER FUNCTION public.app_can_write_project_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_project_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_project_in_current_lab(uuid, uuid) TO lims_app;

-- ============================================================================
-- 4. Row-Level Security (RLS) & Least-Privilege Grants on `public.samples`
-- ============================================================================

ALTER TABLE public.samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.samples FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS samples_owner_admin_policy ON public.samples;
CREATE POLICY samples_owner_admin_policy ON public.samples
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS samples_select_policy ON public.samples;
CREATE POLICY samples_select_policy ON public.samples
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_read_project_in_current_lab(project_id, lab_id)
  );

DROP POLICY IF EXISTS samples_insert_policy ON public.samples;
CREATE POLICY samples_insert_policy ON public.samples
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_project_in_current_lab(project_id, lab_id)
    AND public.app_is_active_member_of_lab(responsible_researcher_id, lab_id)
  );

DROP POLICY IF EXISTS samples_update_policy ON public.samples;
CREATE POLICY samples_update_policy ON public.samples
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
    AND public.app_is_active_member_of_lab(responsible_researcher_id, lab_id)
  );

REVOKE ALL PRIVILEGES ON TABLE public.samples FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.samples TO lims_app;
