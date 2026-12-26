-- ============================================================================
-- Migration: 033_add_sample_lineage_and_aliquots.sql
-- Purpose: Phase 1 — General Sample Lineage, Aliquoting & Pooling
--          1. Backward-compatible optional `quantity`, `unit_id`, and
--             `parent_sample_id` columns on `public.samples`.
--          2. `public.sample_relationships` DAG table with recursive CTE
--             cycle-prevention trigger (mirroring `plant_material_relationships`),
--             immutability trigger, and session-bound FORCE RLS policies.
-- ============================================================================

-- ============================================================================
-- 1. Extend `public.samples` (Backward Compatible)
-- ============================================================================

ALTER TABLE public.samples
  ADD COLUMN quantity numeric(18, 6) NULL CHECK (quantity IS NULL OR quantity >= 0),
  ADD COLUMN unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  ADD COLUMN parent_sample_id uuid NULL;

ALTER TABLE public.samples
  ADD CONSTRAINT chk_samples_not_self_parent
    CHECK (parent_sample_id IS NULL OR parent_sample_id <> id),
  ADD CONSTRAINT fk_samples_parent_same_lab
    FOREIGN KEY (parent_sample_id, lab_id)
    REFERENCES public.samples (id, lab_id)
    ON DELETE RESTRICT;

CREATE INDEX idx_samples_lab_parent_sample
  ON public.samples (lab_id, parent_sample_id)
  WHERE parent_sample_id IS NOT NULL;

CREATE INDEX idx_samples_unit_id
  ON public.samples (unit_id)
  WHERE unit_id IS NOT NULL;

-- Ensure any assigned unit_id is either global (lab_id IS NULL) or belongs to the sample's lab
CREATE OR REPLACE FUNCTION public.fn_samples_validate_unit_and_parent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_unit_valid boolean;
BEGIN
  IF NEW.unit_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.unit_definitions ud
      WHERE ud.id = NEW.unit_id
        AND (ud.lab_id IS NULL OR ud.lab_id = NEW.lab_id)
    ) INTO v_unit_valid;

    IF NOT v_unit_valid THEN
      RAISE EXCEPTION 'INVALID_SAMPLE_UNIT_SCOPE: Unit does not belong to global catalog or sample lab'
        USING ERRCODE = '23503';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_samples_validate_unit_and_parent() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_samples_validate_unit_and_parent() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_samples_validate_unit_and_parent() TO lims_app;

CREATE TRIGGER trg_samples_validate_unit_and_parent
  BEFORE INSERT OR UPDATE OF unit_id, lab_id ON public.samples
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_samples_validate_unit_and_parent();

-- ============================================================================
-- 2. Sample Relationships Table (`public.sample_relationships`)
-- ============================================================================

CREATE TABLE public.sample_relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  parent_sample_id uuid NOT NULL,
  child_sample_id uuid NOT NULL,
  relationship_type text NOT NULL CHECK (
    relationship_type IN (
      'aliquot',
      'dilution',
      'extract',
      'pool_input',
      'split'
    )
  ),
  ratio_or_volume text NULL CHECK (
    ratio_or_volume IS NULL OR pg_catalog.char_length(pg_catalog.btrim(ratio_or_volume)) <= 120
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 2000
  ),
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT chk_sample_rel_not_self CHECK (parent_sample_id <> child_sample_id),
  CONSTRAINT uq_sample_rel_unique_edge UNIQUE (lab_id, parent_sample_id, child_sample_id, relationship_type),
  CONSTRAINT fk_sample_rel_parent_same_lab
    FOREIGN KEY (parent_sample_id, lab_id)
    REFERENCES public.samples (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_sample_rel_child_same_lab
    FOREIGN KEY (child_sample_id, lab_id)
    REFERENCES public.samples (id, lab_id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_sample_rel_lab_parent
  ON public.sample_relationships (lab_id, parent_sample_id);

CREATE INDEX idx_sample_rel_lab_child
  ON public.sample_relationships (lab_id, child_sample_id);

-- ============================================================================
-- 3. Recursive CTE Cycle Prevention & Immutability Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_prevent_sample_lineage_cycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cycle_found boolean := false;
BEGIN
  IF NEW.parent_sample_id = NEW.child_sample_id THEN
    RAISE EXCEPTION 'SAMPLE_LINEAGE_CYCLE: A sample cannot be its own ancestor'
      USING ERRCODE = '42501';
  END IF;

  -- Walk all ancestors of parent_sample_id; if child_sample_id appears, adding parent -> child creates a cycle.
  WITH RECURSIVE ancestors AS (
    SELECT r.parent_sample_id AS ancestor_id
    FROM public.sample_relationships r
    WHERE r.lab_id = NEW.lab_id
      AND r.child_sample_id = NEW.parent_sample_id
    UNION
    SELECT r.parent_sample_id
    FROM public.sample_relationships r
    JOIN ancestors a ON a.ancestor_id = r.child_sample_id
    WHERE r.lab_id = NEW.lab_id
  )
  SELECT EXISTS (
    SELECT 1 FROM ancestors WHERE ancestor_id = NEW.child_sample_id
  ) INTO v_cycle_found;

  IF v_cycle_found THEN
    RAISE EXCEPTION 'SAMPLE_LINEAGE_CYCLE: Circular sample lineage relationship is not allowed'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_prevent_sample_lineage_cycle() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_prevent_sample_lineage_cycle() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_prevent_sample_lineage_cycle() TO lims_app;

CREATE TRIGGER trg_sample_relationships_no_cycle
  BEFORE INSERT OR UPDATE ON public.sample_relationships
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_sample_lineage_cycle();

CREATE OR REPLACE FUNCTION public.fn_prevent_sample_relationship_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_SAMPLE_RELATIONSHIP: sample_relationships records cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_sample_relationship_mutation() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_prevent_sample_relationship_mutation() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_prevent_sample_relationship_mutation() TO lims_app;

CREATE TRIGGER trg_sample_relationships_immutable
  BEFORE UPDATE OR DELETE ON public.sample_relationships
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_sample_relationship_mutation();

-- ============================================================================
-- 4. Ownership, FORCE RLS Policies & Least-Privilege Grants
-- ============================================================================

ALTER TABLE public.sample_relationships OWNER TO lims_owner;

ALTER TABLE public.sample_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sample_relationships FORCE ROW LEVEL SECURITY;

CREATE POLICY sample_relationships_owner_admin_policy ON public.sample_relationships
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY sample_relationships_select_policy ON public.sample_relationships
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND EXISTS (
      SELECT 1
      FROM public.samples p
      WHERE p.id = sample_relationships.parent_sample_id
        AND p.lab_id = sample_relationships.lab_id
    )
    AND EXISTS (
      SELECT 1
      FROM public.samples c
      WHERE c.id = sample_relationships.child_sample_id
        AND c.lab_id = sample_relationships.lab_id
    )
  );

CREATE POLICY sample_relationships_insert_policy ON public.sample_relationships
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by_user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician'
    )
    AND EXISTS (
      SELECT 1
      FROM public.samples p
      WHERE p.id = sample_relationships.parent_sample_id
        AND p.lab_id = sample_relationships.lab_id
    )
    AND EXISTS (
      SELECT 1
      FROM public.samples c
      WHERE c.id = sample_relationships.child_sample_id
        AND c.lab_id = sample_relationships.lab_id
    )
  );

REVOKE ALL ON TABLE public.sample_relationships FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.sample_relationships TO lims_app;
