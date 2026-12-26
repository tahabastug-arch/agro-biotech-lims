-- ============================================================================
-- Migration: 032_add_storage_containers_and_plate_maps.sql
-- Purpose: Phase 1 — Visual Storage Containers / 96-Well Plate Maps
--          Adds `storage_containers` and `storage_slot_assignments` tables,
--          partial unique index preventing active slot collisions,
--          bounds/polymorphic target validation triggers, and strict
--          session-bound FORCE ROW LEVEL SECURITY policies.
-- ============================================================================

-- ============================================================================
-- 1. Storage Containers (`public.storage_containers`)
-- ============================================================================

CREATE TABLE public.storage_containers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  location_id uuid NULL,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 200
  ),
  container_type text NOT NULL CHECK (
    container_type IN (
      'cryo_box_81',
      'cryo_box_100',
      'plate_96',
      'plate_384',
      'rack_grid',
      'custom'
    )
  ),
  rows integer NOT NULL CHECK (rows BETWEEN 1 AND 32),
  cols integer NOT NULL CHECK (cols BETWEEN 1 AND 32),
  label_scheme text NOT NULL DEFAULT 'alpha_numeric' CHECK (
    label_scheme IN ('alpha_numeric', 'numeric')
  ),
  description text NULL CHECK (
    description IS NULL OR pg_catalog.char_length(description) <= 2000
  ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(metadata) = 'object'
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_storage_containers_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_storage_containers_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_storage_containers_location_same_lab
    FOREIGN KEY (location_id, lab_id)
    REFERENCES public.storage_locations (id, lab_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_storage_containers_lab_upper_code
  ON public.storage_containers (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_storage_containers_lab_location
  ON public.storage_containers (lab_id, location_id);

CREATE INDEX idx_storage_containers_lab_type_active
  ON public.storage_containers (lab_id, container_type, is_active, name);

-- ============================================================================
-- 2. Storage Slot Assignments (`public.storage_slot_assignments`)
-- ============================================================================

CREATE TABLE public.storage_slot_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  container_id uuid NOT NULL,
  row_index integer NOT NULL CHECK (row_index >= 1),
  col_index integer NOT NULL CHECK (col_index >= 1),
  target_type text NOT NULL CHECK (
    target_type IN ('sample', 'inventory_lot', 'plant_material_storage')
  ),
  target_id uuid NOT NULL,
  label text NULL CHECK (
    label IS NULL OR pg_catalog.char_length(pg_catalog.btrim(label)) <= 120
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 1000
  ),
  assigned_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  removed_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  removed_at timestamptz NULL,
  CONSTRAINT fk_storage_slots_container_same_lab
    FOREIGN KEY (container_id, lab_id)
    REFERENCES public.storage_containers (id, lab_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_storage_slots_removed_order
    CHECK (removed_at IS NULL OR removed_at >= assigned_at)
);

-- DB-level active slot collision lock
CREATE UNIQUE INDEX uq_storage_slot_assignments_active_slot
  ON public.storage_slot_assignments (container_id, row_index, col_index)
  WHERE removed_at IS NULL;

CREATE INDEX idx_storage_slot_assignments_lab_container_active
  ON public.storage_slot_assignments (lab_id, container_id, row_index, col_index)
  WHERE removed_at IS NULL;

CREATE INDEX idx_storage_slot_assignments_lab_target_active
  ON public.storage_slot_assignments (lab_id, target_type, target_id)
  WHERE removed_at IS NULL;

CREATE INDEX idx_storage_slot_assignments_container_history
  ON public.storage_slot_assignments (container_id, assigned_at DESC);

-- ============================================================================
-- 3. Triggers: Immutability, Bounds Validation & Same-Lab Target Guard
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_storage_containers_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_max_row integer;
  v_max_col integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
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
      RAISE EXCEPTION 'IMMUTABLE_STORAGE_CONTAINER_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.rows < OLD.rows OR NEW.cols < OLD.cols THEN
      SELECT COALESCE(MAX(row_index), 0), COALESCE(MAX(col_index), 0)
      INTO v_max_row, v_max_col
      FROM public.storage_slot_assignments
      WHERE container_id = NEW.id
        AND removed_at IS NULL;

      IF v_max_row > NEW.rows OR v_max_col > NEW.cols THEN
        RAISE EXCEPTION 'CONTAINER_SHRINK_OCCUPIED_SLOTS: Cannot shrink container below occupied slots'
          USING ERRCODE = '22003';
      END IF;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_storage_containers_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_storage_containers_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_storage_containers_before_write() TO lims_app;

CREATE TRIGGER trg_storage_containers_before_write
  BEFORE INSERT OR UPDATE ON public.storage_containers
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_storage_containers_before_write();

CREATE OR REPLACE FUNCTION public.fn_storage_slot_assignments_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_rows integer;
  v_cols integer;
  v_is_active boolean;
  v_target_exists boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT sc.rows, sc.cols, sc.is_active
    INTO v_rows, v_cols, v_is_active
    FROM public.storage_containers sc
    WHERE sc.id = NEW.container_id
      AND sc.lab_id = NEW.lab_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'STORAGE_CONTAINER_NOT_FOUND'
        USING ERRCODE = '23503';
    END IF;

    IF NOT v_is_active THEN
      RAISE EXCEPTION 'STORAGE_CONTAINER_INACTIVE'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.row_index < 1 OR NEW.row_index > v_rows OR NEW.col_index < 1 OR NEW.col_index > v_cols THEN
      RAISE EXCEPTION 'SLOT_OUT_OF_BOUNDS: Slot (%, %) exceeds container dimensions (%x%)',
        NEW.row_index, NEW.col_index, v_rows, v_cols
        USING ERRCODE = '22003';
    END IF;

    IF NEW.target_type = 'sample' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.samples s
        WHERE s.id = NEW.target_id AND s.lab_id = NEW.lab_id
      ) INTO v_target_exists;
    ELSIF NEW.target_type = 'inventory_lot' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.inventory_lots l
        WHERE l.id = NEW.target_id AND l.lab_id = NEW.lab_id
      ) INTO v_target_exists;
    ELSIF NEW.target_type = 'plant_material_storage' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.material_storage_records m
        WHERE m.id = NEW.target_id AND m.lab_id = NEW.lab_id
      ) INTO v_target_exists;
    END IF;

    IF NOT v_target_exists THEN
      RAISE EXCEPTION 'STORAGE_SLOT_TARGET_NOT_FOUND: Target % (%) not found in lab',
        NEW.target_type, NEW.target_id
        USING ERRCODE = '23503';
    END IF;

    NEW.assigned_at := COALESCE(NEW.assigned_at, pg_catalog.clock_timestamp());
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.container_id IS DISTINCT FROM OLD.container_id
       OR NEW.row_index IS DISTINCT FROM OLD.row_index
       OR NEW.col_index IS DISTINCT FROM OLD.col_index
       OR NEW.target_type IS DISTINCT FROM OLD.target_type
       OR NEW.target_id IS DISTINCT FROM OLD.target_id
       OR NEW.assigned_by IS DISTINCT FROM OLD.assigned_by
       OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_STORAGE_SLOT_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.removed_at IS NOT NULL THEN
      RAISE EXCEPTION 'STORAGE_SLOT_ALREADY_REMOVED'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_storage_slot_assignments_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_storage_slot_assignments_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_storage_slot_assignments_before_write() TO lims_app;

CREATE TRIGGER trg_storage_slot_assignments_before_write
  BEFORE INSERT OR UPDATE ON public.storage_slot_assignments
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_storage_slot_assignments_before_write();

-- ============================================================================
-- 4. Ownership, FORCE RLS Policies & Least-Privilege Grants
-- ============================================================================

ALTER TABLE public.storage_containers OWNER TO lims_owner;
ALTER TABLE public.storage_slot_assignments OWNER TO lims_owner;

ALTER TABLE public.storage_containers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_containers FORCE ROW LEVEL SECURITY;

CREATE POLICY storage_containers_owner_admin_policy ON public.storage_containers
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY storage_containers_select_policy ON public.storage_containers
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY storage_containers_insert_policy ON public.storage_containers
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by_user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_can_write_inventory_in_current_lab())
  );

CREATE POLICY storage_containers_update_policy ON public.storage_containers
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_inventory_in_current_lab())
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_inventory_in_current_lab())
  );

ALTER TABLE public.storage_slot_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_slot_assignments FORCE ROW LEVEL SECURITY;

CREATE POLICY storage_slot_assignments_owner_admin_policy ON public.storage_slot_assignments
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY storage_slot_assignments_select_policy ON public.storage_slot_assignments
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY storage_slot_assignments_insert_policy ON public.storage_slot_assignments
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND assigned_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_can_write_inventory_in_current_lab())
  );

CREATE POLICY storage_slot_assignments_update_policy ON public.storage_slot_assignments
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_inventory_in_current_lab())
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_inventory_in_current_lab())
  );

REVOKE ALL ON TABLE
  public.storage_containers,
  public.storage_slot_assignments
FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON TABLE public.storage_containers TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.storage_slot_assignments TO lims_app;
