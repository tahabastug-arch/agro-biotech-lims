-- ============================================================================
-- Migration 009: Y5 Electronic Lab Notebook (ELN) & Protocols with RLS
-- ============================================================================
-- Adds:
--   1. `public.protocols` (lab-scoped scientific protocols with unique code per lab)
--   2. `public.protocol_versions` (immutable, append-only versioned protocol content)
--   3. `public.eln_entries` (experiment-bound lab notebook entries with draft/finalized/archived
--      lifecycle, measurements, tags, and immutable finalized records + correction chain)
--   4. `public.eln_entry_samples` (many-to-many sample links with link/unlink history)
--   5. Database-level immutability triggers, session-bound RLS (`FORCE ROW LEVEL SECURITY`),
--      and least-privilege grants (`lims_app`: no DELETE, no TRUNCATE; no UPDATE on protocol_versions).
-- ============================================================================

-- 1. Protocols
CREATE TABLE IF NOT EXISTS public.protocols (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  protocol_code text NOT NULL,
  title text NOT NULL,
  description text,
  purpose text,
  category text NOT NULL DEFAULT 'other',
  organism_or_material text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  current_version_number integer NOT NULL DEFAULT 0 CHECK (current_version_number >= 0),
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT protocols_lab_code_unique UNIQUE (lab_id, protocol_code),
  CONSTRAINT protocols_id_lab_unique UNIQUE (id, lab_id)
);

CREATE INDEX IF NOT EXISTS idx_protocols_lab_status
  ON public.protocols (lab_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_protocols_lab_category
  ON public.protocols (lab_id, category);

-- 2. Protocol Versions (Append-Only, Immutable)
CREATE TABLE IF NOT EXISTS public.protocol_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  protocol_id uuid NOT NULL,
  lab_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  title_snapshot text NOT NULL,
  change_summary text,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  materials jsonb NOT NULL DEFAULT '[]'::jsonb,
  chemicals jsonb NOT NULL DEFAULT '[]'::jsonb,
  equipment jsonb NOT NULL DEFAULT '[]'::jsonb,
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT protocol_versions_protocol_lab_fk
    FOREIGN KEY (protocol_id, lab_id)
    REFERENCES public.protocols(id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT protocol_versions_protocol_version_unique UNIQUE (protocol_id, version_number),
  CONSTRAINT protocol_versions_id_proto_lab_unique UNIQUE (id, protocol_id, lab_id)
);

CREATE INDEX IF NOT EXISTS idx_protocol_versions_protocol_ver
  ON public.protocol_versions (protocol_id, version_number DESC);

-- 3. ELN Entries
CREATE TABLE IF NOT EXISTS public.eln_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  experiment_id uuid NOT NULL,
  entry_code text NOT NULL,
  title text NOT NULL,
  entry_type text NOT NULL CHECK (
    entry_type IN (
      'experiment_prep',
      'materials_methods',
      'procedure_log',
      'observation',
      'measurement',
      'result',
      'protocol_deviation',
      'general_note'
    )
  ),
  content text NOT NULL DEFAULT '',
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  protocol_id uuid,
  protocol_version_id uuid,
  materials_and_equipment text,
  observations_and_results text,
  measurements jsonb NOT NULL DEFAULT '[]'::jsonb,
  tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'archived')),
  is_correction boolean NOT NULL DEFAULT false,
  corrects_entry_id uuid,
  correction_reason text,
  finalized_at timestamptz,
  finalized_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  archived_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  archive_reason text,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT eln_entries_lab_code_unique UNIQUE (lab_id, entry_code),
  CONSTRAINT eln_entries_id_lab_unique UNIQUE (id, lab_id),
  CONSTRAINT eln_entries_experiment_lab_fk
    FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT eln_entries_protocol_version_fk
    FOREIGN KEY (protocol_version_id, protocol_id, lab_id)
    REFERENCES public.protocol_versions(id, protocol_id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT eln_entries_protocol_pair_check CHECK (
    (protocol_id IS NULL AND protocol_version_id IS NULL)
    OR (protocol_id IS NOT NULL AND protocol_version_id IS NOT NULL)
  ),
  CONSTRAINT eln_entries_correction_check CHECK (
    (is_correction = false AND corrects_entry_id IS NULL)
    OR (is_correction = true AND corrects_entry_id IS NOT NULL)
  )
);

ALTER TABLE public.eln_entries
  DROP CONSTRAINT IF EXISTS eln_entries_corrects_entry_fk;

ALTER TABLE public.eln_entries
  ADD CONSTRAINT eln_entries_corrects_entry_fk
  FOREIGN KEY (corrects_entry_id, lab_id)
  REFERENCES public.eln_entries(id, lab_id)
  ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_eln_entries_lab_exp_recorded
  ON public.eln_entries (lab_id, experiment_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_eln_entries_lab_type_status
  ON public.eln_entries (lab_id, entry_type, status);

CREATE INDEX IF NOT EXISTS idx_eln_entries_lab_creator
  ON public.eln_entries (lab_id, created_by_user_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_eln_entries_corrects
  ON public.eln_entries (corrects_entry_id)
  WHERE corrects_entry_id IS NOT NULL;

-- 4. ELN Entry <-> Sample Links (History-Preserving)
CREATE TABLE IF NOT EXISTS public.eln_entry_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  eln_entry_id uuid NOT NULL,
  sample_id uuid NOT NULL,
  lab_id uuid NOT NULL,
  notes text,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  is_active boolean NOT NULL DEFAULT true,
  unlinked_at timestamptz,
  unlinked_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  CONSTRAINT eln_entry_samples_entry_lab_fk
    FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT eln_entry_samples_sample_lab_fk
    FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS eln_entry_samples_active_unique
  ON public.eln_entry_samples (eln_entry_id, sample_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_eln_entry_samples_sample
  ON public.eln_entry_samples (sample_id, is_active);

-- ============================================================================
-- 5. Immutability & Lifecycle Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.protocols_before_write_trigger_fn()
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
      RAISE EXCEPTION 'IMMUTABLE_PROTOCOL_COLUMN'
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

ALTER FUNCTION public.protocols_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.protocols_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.protocols_before_write_trigger_fn() TO lims_app;

DROP TRIGGER IF EXISTS trg_protocols_before_write ON public.protocols;
CREATE TRIGGER trg_protocols_before_write
  BEFORE INSERT OR UPDATE ON public.protocols
  FOR EACH ROW
  EXECUTE FUNCTION public.protocols_before_write_trigger_fn();

CREATE OR REPLACE FUNCTION public.protocol_versions_immutable_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'IMMUTABLE_PROTOCOL_VERSION'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.protocol_versions_immutable_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.protocol_versions_immutable_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.protocol_versions_immutable_trigger_fn() TO lims_app;

DROP TRIGGER IF EXISTS trg_protocol_versions_immutable ON public.protocol_versions;
CREATE TRIGGER trg_protocol_versions_immutable
  BEFORE INSERT OR UPDATE ON public.protocol_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.protocol_versions_immutable_trigger_fn();

CREATE OR REPLACE FUNCTION public.eln_entries_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_target_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_correction = true THEN
      SELECT e.status INTO v_target_status
      FROM public.eln_entries e
      WHERE e.id = NEW.corrects_entry_id
        AND e.lab_id = NEW.lab_id;

      IF v_target_status IS NULL OR v_target_status = 'draft' THEN
        RAISE EXCEPTION 'CORRECTION_TARGET_MUST_BE_FINALIZED'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NEW.status = 'finalized' THEN
      NEW.finalized_at := COALESCE(NEW.finalized_at, pg_catalog.clock_timestamp());
      NEW.finalized_by_user_id := COALESCE(NEW.finalized_by_user_id, NEW.created_by_user_id);
      NEW.archived_at := NULL;
    ELSIF NEW.status = 'archived' THEN
      NEW.archived_at := COALESCE(NEW.archived_at, pg_catalog.clock_timestamp());
    ELSE
      NEW.finalized_at := NULL;
      NEW.finalized_by_user_id := NULL;
      NEW.archived_at := NULL;
    END IF;

    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.experiment_id IS DISTINCT FROM OLD.experiment_id
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.is_correction IS DISTINCT FROM OLD.is_correction
       OR NEW.corrects_entry_id IS DISTINCT FROM OLD.corrects_entry_id
    THEN
      RAISE EXCEPTION 'IMMUTABLE_ELN_ENTRY_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'archived' THEN
      RAISE EXCEPTION 'ARCHIVED_ELN_ENTRY_IMMUTABLE'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'finalized' THEN
      IF NEW.status IS DISTINCT FROM 'archived'
         OR NEW.entry_code IS DISTINCT FROM OLD.entry_code
         OR NEW.title IS DISTINCT FROM OLD.title
         OR NEW.entry_type IS DISTINCT FROM OLD.entry_type
         OR NEW.content IS DISTINCT FROM OLD.content
         OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at
         OR NEW.protocol_id IS DISTINCT FROM OLD.protocol_id
         OR NEW.protocol_version_id IS DISTINCT FROM OLD.protocol_version_id
         OR NEW.materials_and_equipment IS DISTINCT FROM OLD.materials_and_equipment
         OR NEW.observations_and_results IS DISTINCT FROM OLD.observations_and_results
         OR NEW.measurements IS DISTINCT FROM OLD.measurements
         OR NEW.tags IS DISTINCT FROM OLD.tags
         OR NEW.correction_reason IS DISTINCT FROM OLD.correction_reason
         OR NEW.finalized_at IS DISTINCT FROM OLD.finalized_at
         OR NEW.finalized_by_user_id IS DISTINCT FROM OLD.finalized_by_user_id
      THEN
        RAISE EXCEPTION 'FINALIZED_ELN_ENTRY_IMMUTABLE'
          USING ERRCODE = '42501';
      END IF;

      NEW.archived_at := COALESCE(NEW.archived_at, pg_catalog.clock_timestamp());
      NEW.archived_by_user_id := COALESCE(NEW.archived_by_user_id, public.app_current_user_id());
      NEW.updated_at := pg_catalog.clock_timestamp();
      RETURN NEW;
    END IF;

    -- Transitioning from draft
    IF OLD.status = 'draft' AND NEW.status = 'finalized' THEN
      NEW.finalized_at := COALESCE(NEW.finalized_at, pg_catalog.clock_timestamp());
      NEW.finalized_by_user_id := COALESCE(NEW.finalized_by_user_id, public.app_current_user_id());
      NEW.archived_at := NULL;
    ELSIF OLD.status = 'draft' AND NEW.status = 'archived' THEN
      NEW.finalized_at := NULL;
      NEW.finalized_by_user_id := NULL;
      NEW.archived_at := COALESCE(NEW.archived_at, pg_catalog.clock_timestamp());
      NEW.archived_by_user_id := COALESCE(NEW.archived_by_user_id, public.app_current_user_id());
    ELSE
      NEW.finalized_at := NULL;
      NEW.finalized_by_user_id := NULL;
      NEW.archived_at := NULL;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.eln_entries_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.eln_entries_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.eln_entries_before_write_trigger_fn() TO lims_app;

DROP TRIGGER IF EXISTS trg_eln_entries_before_write ON public.eln_entries;
CREATE TRIGGER trg_eln_entries_before_write
  BEFORE INSERT OR UPDATE ON public.eln_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.eln_entries_before_write_trigger_fn();

CREATE OR REPLACE FUNCTION public.eln_entry_samples_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_entry_status text;
BEGIN
  SELECT e.status INTO v_entry_status
  FROM public.eln_entries e
  WHERE e.id = NEW.eln_entry_id
    AND e.lab_id = NEW.lab_id;

  IF v_entry_status IS NULL OR v_entry_status <> 'draft' THEN
    RAISE EXCEPTION 'FINALIZED_ELN_ENTRY_IMMUTABLE'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.linked_at := COALESCE(NEW.linked_at, pg_catalog.clock_timestamp());
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.eln_entry_id IS DISTINCT FROM OLD.eln_entry_id
       OR NEW.sample_id IS DISTINCT FROM OLD.sample_id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.linked_by_user_id IS DISTINCT FROM OLD.linked_by_user_id
       OR NEW.linked_at IS DISTINCT FROM OLD.linked_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_ELN_SAMPLE_LINK_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.is_active = true AND NEW.is_active = false THEN
      NEW.unlinked_at := COALESCE(NEW.unlinked_at, pg_catalog.clock_timestamp());
      NEW.unlinked_by_user_id := COALESCE(NEW.unlinked_by_user_id, public.app_current_user_id());
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.eln_entry_samples_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.eln_entry_samples_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.eln_entry_samples_before_write_trigger_fn() TO lims_app;

DROP TRIGGER IF EXISTS trg_eln_entry_samples_before_write ON public.eln_entry_samples;
CREATE TRIGGER trg_eln_entry_samples_before_write
  BEFORE INSERT OR UPDATE ON public.eln_entry_samples
  FOR EACH ROW
  EXECUTE FUNCTION public.eln_entry_samples_before_write_trigger_fn();

-- ============================================================================
-- 6. Session-Bound Authorization Helper Functions for ELN & Protocol RLS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_write_protocol_in_current_lab()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.lab_memberships lm
    WHERE lm.user_id = public.current_authenticated_user_id()
      AND lm.lab_id = public.current_authenticated_lab_id()
      AND lm.is_active = true
      AND lm.role IN ('pi', 'researcher')
  );
$$;

ALTER FUNCTION public.app_can_write_protocol_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_protocol_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_protocol_in_current_lab() TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_protocol_in_current_lab(
  p_protocol_id uuid,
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
    FROM public.protocols p
    WHERE p.id = p_protocol_id
      AND p.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
  );
$$;

ALTER FUNCTION public.app_can_read_protocol_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_protocol_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_protocol_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_protocol_version_in_current_lab(
  p_protocol_id uuid,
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
    FROM public.protocols p
    WHERE p.id = p_protocol_id
      AND p.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND p.status <> 'archived'
      AND public.app_can_write_protocol_in_current_lab()
  );
$$;

ALTER FUNCTION public.app_can_write_protocol_version_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_protocol_version_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_protocol_version_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_eln_entry_in_current_lab(
  p_entry_id uuid,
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
    FROM public.eln_entries e
    WHERE e.id = p_entry_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_read_experiment_in_current_lab(e.experiment_id, e.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_read_eln_entry_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_eln_entry_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_eln_entry_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_link_sample_to_eln_entry(
  p_entry_id uuid,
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
    FROM public.eln_entries en
    JOIN public.experiments ex
      ON ex.id = en.experiment_id
     AND ex.lab_id = en.lab_id
    JOIN public.samples s
      ON s.id = p_sample_id
     AND s.lab_id = en.lab_id
    WHERE en.id = p_entry_id
      AND en.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND en.status = 'draft'
      AND ex.status <> 'archived'
      AND s.status <> 'archived'
      AND public.app_can_write_project_in_current_lab(ex.project_id, ex.lab_id)
      AND public.app_can_read_project_in_current_lab(s.project_id, s.lab_id)
      AND public.app_can_write_project_in_current_lab(s.project_id, s.lab_id)
      AND (s.project_id IS NULL OR s.project_id = ex.project_id)
  );
$$;

ALTER FUNCTION public.app_can_link_sample_to_eln_entry(uuid, uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_link_sample_to_eln_entry(uuid, uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_link_sample_to_eln_entry(uuid, uuid, uuid) TO lims_app;

-- ============================================================================
-- 7. Row-Level Security (RLS) & Least-Privilege Grants
-- ============================================================================

-- 7.1 `public.protocols`
ALTER TABLE public.protocols ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.protocols FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS protocols_owner_admin_policy ON public.protocols;
CREATE POLICY protocols_owner_admin_policy ON public.protocols
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS protocols_select_policy ON public.protocols;
CREATE POLICY protocols_select_policy ON public.protocols
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

DROP POLICY IF EXISTS protocols_insert_policy ON public.protocols;
CREATE POLICY protocols_insert_policy ON public.protocols
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_can_write_protocol_in_current_lab()
  );

DROP POLICY IF EXISTS protocols_update_policy ON public.protocols;
CREATE POLICY protocols_update_policy ON public.protocols
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_can_write_protocol_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_can_write_protocol_in_current_lab()
  );

-- 7.2 `public.protocol_versions`
ALTER TABLE public.protocol_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.protocol_versions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS protocol_versions_owner_admin_policy ON public.protocol_versions;
CREATE POLICY protocol_versions_owner_admin_policy ON public.protocol_versions
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS protocol_versions_select_policy ON public.protocol_versions;
CREATE POLICY protocol_versions_select_policy ON public.protocol_versions
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_can_read_protocol_in_current_lab(protocol_id, lab_id)
  );

DROP POLICY IF EXISTS protocol_versions_insert_policy ON public.protocol_versions;
CREATE POLICY protocol_versions_insert_policy ON public.protocol_versions
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_can_write_protocol_version_in_current_lab(protocol_id, lab_id)
  );

-- 7.3 `public.eln_entries`
ALTER TABLE public.eln_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eln_entries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS eln_entries_owner_admin_policy ON public.eln_entries;
CREATE POLICY eln_entries_owner_admin_policy ON public.eln_entries
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS eln_entries_select_policy ON public.eln_entries;
CREATE POLICY eln_entries_select_policy ON public.eln_entries
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
  );

DROP POLICY IF EXISTS eln_entries_insert_policy ON public.eln_entries;
CREATE POLICY eln_entries_insert_policy ON public.eln_entries
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND created_by_user_id = public.app_current_user_id()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  );

DROP POLICY IF EXISTS eln_entries_update_policy ON public.eln_entries;
CREATE POLICY eln_entries_update_policy ON public.eln_entries
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
  );

-- 7.4 `public.eln_entry_samples`
ALTER TABLE public.eln_entry_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eln_entry_samples FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS eln_entry_samples_owner_admin_policy ON public.eln_entry_samples;
CREATE POLICY eln_entry_samples_owner_admin_policy ON public.eln_entry_samples
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS eln_entry_samples_select_policy ON public.eln_entry_samples;
CREATE POLICY eln_entry_samples_select_policy ON public.eln_entry_samples
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id)
  );

DROP POLICY IF EXISTS eln_entry_samples_insert_policy ON public.eln_entry_samples;
CREATE POLICY eln_entry_samples_insert_policy ON public.eln_entry_samples
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND linked_by_user_id = public.app_current_user_id()
    AND public.app_can_link_sample_to_eln_entry(eln_entry_id, sample_id, lab_id)
  );

DROP POLICY IF EXISTS eln_entry_samples_update_policy ON public.eln_entry_samples;
CREATE POLICY eln_entry_samples_update_policy ON public.eln_entry_samples
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_can_link_sample_to_eln_entry(eln_entry_id, sample_id, lab_id)
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_can_link_sample_to_eln_entry(eln_entry_id, sample_id, lab_id)
  );

-- 7.5 Ownership & Least-Privilege Grants
ALTER TABLE public.protocols OWNER TO lims_owner;
ALTER TABLE public.protocol_versions OWNER TO lims_owner;
ALTER TABLE public.eln_entries OWNER TO lims_owner;
ALTER TABLE public.eln_entry_samples OWNER TO lims_owner;

REVOKE ALL ON public.protocols FROM PUBLIC, lims_app;
REVOKE ALL ON public.protocol_versions FROM PUBLIC, lims_app;
REVOKE ALL ON public.eln_entries FROM PUBLIC, lims_app;
REVOKE ALL ON public.eln_entry_samples FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON public.protocols TO lims_app;
GRANT SELECT, INSERT ON public.protocol_versions TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.eln_entries TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.eln_entry_samples TO lims_app;
