-- ============================================================================
-- Migration: 040_add_resource_reservations_and_recurring_schedules.sql
-- Purpose: Phase 4B — Bookable Lab Resources (Rooms / Hoods / Growth Chambers /
--          Greenhouse Zones / Clean Rooms), Recurring Reservation Series for
--          both Resources and Equipment, Atomic Overlap Protection Trigger,
--          and Strict Session-Bound FORCE RLS.
-- ============================================================================

-- ============================================================================
-- 1. Bookable Resources (`public.bookable_resources`)
-- ============================================================================

CREATE TABLE public.bookable_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 1 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 240
  ),
  resource_type text NOT NULL CHECK (
    resource_type IN (
      'laminar_hood',
      'growth_chamber',
      'greenhouse_zone',
      'autoclave_room',
      'clean_room',
      'lab_bench',
      'other'
    )
  ),
  location_id uuid NULL,
  equipment_id uuid NULL,
  capacity integer NULL CHECK (capacity IS NULL OR capacity > 0),
  status text NOT NULL DEFAULT 'available' CHECK (
    status IN ('available', 'maintenance', 'out_of_service')
  ),
  booking_notes text NULL CHECK (
    booking_notes IS NULL OR pg_catalog.char_length(booking_notes) <= 4000
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_bookable_resources_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_bookable_resources_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_bookable_resources_location_same_lab FOREIGN KEY (location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_bookable_resources_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_bookable_resources_lab_upper_code
  ON public.bookable_resources (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_bookable_resources_lab_status_type
  ON public.bookable_resources (lab_id, is_active, status, resource_type);

-- ============================================================================
-- 2. Recurring Reservation Series (`public.resource_reservation_series`)
-- ============================================================================

CREATE TABLE public.resource_reservation_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  target_type text NOT NULL CHECK (target_type IN ('resource', 'equipment')),
  resource_id uuid NULL,
  equipment_id uuid NULL,
  title text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 240
  ),
  purpose text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(purpose)) BETWEEN 1 AND 2000
  ),
  project_id uuid NULL,
  recurrence_rule text NOT NULL CHECK (
    recurrence_rule IN ('daily', 'weekly', 'biweekly', 'monthly')
  ),
  interval_value integer NOT NULL DEFAULT 1 CHECK (
    interval_value >= 1 AND interval_value <= 12
  ),
  days_of_week smallint[] NULL CHECK (
    days_of_week IS NULL
    OR (
      cardinality(days_of_week) >= 1
      AND days_of_week <@ ARRAY[0::smallint, 1::smallint, 2::smallint, 3::smallint, 4::smallint, 5::smallint, 6::smallint]
    )
  ),
  series_start_date date NOT NULL,
  series_end_date date NULL CHECK (
    series_end_date IS NULL OR series_end_date >= series_start_date
  ),
  occurrence_count integer NULL CHECK (
    occurrence_count IS NULL OR (occurrence_count >= 1 AND occurrence_count <= 52)
  ),
  start_time_local time NOT NULL,
  end_time_local time NOT NULL,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT chk_rrs_time_range CHECK (end_time_local > start_time_local),
  CONSTRAINT chk_rrs_target_match CHECK (
    (target_type = 'resource' AND resource_id IS NOT NULL AND equipment_id IS NULL)
    OR (target_type = 'equipment' AND equipment_id IS NOT NULL AND resource_id IS NULL)
  ),
  CONSTRAINT uq_resource_reservation_series_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_rrs_resource_same_lab FOREIGN KEY (resource_id, lab_id)
    REFERENCES public.bookable_resources(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_rrs_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_rrs_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_rrs_lab_target_created
  ON public.resource_reservation_series (lab_id, target_type, created_at DESC);

-- ============================================================================
-- 3. Resource Reservations (`public.resource_reservations`)
-- ============================================================================

CREATE TABLE public.resource_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  resource_id uuid NOT NULL,
  series_id uuid NULL,
  reserved_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  project_id uuid NULL,
  title text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 240
  ),
  purpose text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(purpose)) BETWEEN 1 AND 2000
  ),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (
    status IN ('confirmed', 'cancelled', 'completed')
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 2000
  ),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT chk_resource_reservation_range CHECK (ends_at > starts_at),
  CONSTRAINT uq_resource_reservations_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_resource_reservations_resource_same_lab FOREIGN KEY (resource_id, lab_id)
    REFERENCES public.bookable_resources(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_resource_reservations_series_same_lab FOREIGN KEY (series_id, lab_id)
    REFERENCES public.resource_reservation_series(id, lab_id) ON DELETE SET NULL (series_id),
  CONSTRAINT fk_resource_reservations_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_resource_reservations_res_time
  ON public.resource_reservations (lab_id, resource_id, status, starts_at, ends_at);

CREATE INDEX idx_resource_reservations_series
  ON public.resource_reservations (lab_id, series_id)
  WHERE series_id IS NOT NULL;

CREATE INDEX idx_resource_reservations_user_time
  ON public.resource_reservations (lab_id, reserved_by_user_id, starts_at);

-- ============================================================================
-- 4. Backward-Compatible `series_id` on `public.equipment_reservations`
-- ============================================================================

ALTER TABLE public.equipment_reservations
  ADD COLUMN IF NOT EXISTS series_id uuid NULL;

ALTER TABLE public.equipment_reservations
  ADD CONSTRAINT fk_equipment_reservations_series_same_lab
  FOREIGN KEY (series_id, lab_id)
  REFERENCES public.resource_reservation_series(id, lab_id)
  ON DELETE SET NULL (series_id);

CREATE INDEX idx_equipment_reservations_series
  ON public.equipment_reservations (lab_id, series_id)
  WHERE series_id IS NOT NULL;

-- ============================================================================
-- 5. Triggers: `updated_at` & Atomic Overlap/Concurrency Guard
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_resources_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_resources_set_updated_at() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_resources_set_updated_at() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_resources_set_updated_at() TO lims_app;

CREATE TRIGGER trg_bookable_resources_updated_at
  BEFORE UPDATE ON public.bookable_resources
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_resources_set_updated_at();

CREATE TRIGGER trg_resource_reservations_updated_at
  BEFORE UPDATE ON public.resource_reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_resources_set_updated_at();

-- Atomic concurrency & overlap guard (mirrors 011 fn_equipment_reservations_guard)
CREATE OR REPLACE FUNCTION public.fn_resource_reservations_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_res record;
  v_conflict_id uuid;
BEGIN
  IF NEW.status = 'confirmed' THEN
    SELECT id, status, is_active
      INTO v_res
    FROM public.bookable_resources
    WHERE id = NEW.resource_id
      AND lab_id = NEW.lab_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESOURCE_NOT_FOUND: bookable resource % not found in lab %',
        NEW.resource_id, NEW.lab_id
        USING ERRCODE = 'P0002';
    END IF;

    IF NOT v_res.is_active OR v_res.status IN ('maintenance', 'out_of_service') THEN
      RAISE EXCEPTION 'RESOURCE_NOT_BOOKABLE: resource % has status % (active=%)',
        NEW.resource_id, v_res.status, v_res.is_active
        USING ERRCODE = '22023';
    END IF;

    SELECT r.id
      INTO v_conflict_id
    FROM public.resource_reservations r
    WHERE r.resource_id = NEW.resource_id
      AND r.lab_id = NEW.lab_id
      AND r.id <> NEW.id
      AND r.status = 'confirmed'
      AND r.starts_at < NEW.ends_at
      AND r.ends_at > NEW.starts_at
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'RESERVATION_TIME_CONFLICT: overlaps with confirmed resource reservation %',
        v_conflict_id
        USING ERRCODE = '23P01';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_resource_reservations_guard() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_resource_reservations_guard() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_resource_reservations_guard() TO lims_app;

CREATE TRIGGER trg_resource_reservations_guard
  BEFORE INSERT OR UPDATE ON public.resource_reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_resource_reservations_guard();

-- ============================================================================
-- 6. Row Level Security (ENABLE + FORCE RLS), Ownership & Least-Privilege Grants
-- ============================================================================

ALTER TABLE public.bookable_resources OWNER TO lims_owner;
ALTER TABLE public.resource_reservation_series OWNER TO lims_owner;
ALTER TABLE public.resource_reservations OWNER TO lims_owner;

ALTER TABLE public.bookable_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookable_resources FORCE ROW LEVEL SECURITY;

CREATE POLICY bookable_resources_owner_admin_policy ON public.bookable_resources
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY bookable_resources_select_policy ON public.bookable_resources
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY bookable_resources_insert_policy ON public.bookable_resources
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  );

CREATE POLICY bookable_resources_update_policy ON public.bookable_resources
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  );

ALTER TABLE public.resource_reservation_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resource_reservation_series FORCE ROW LEVEL SECURITY;

CREATE POLICY resource_reservation_series_owner_admin_policy ON public.resource_reservation_series
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY resource_reservation_series_select_policy ON public.resource_reservation_series
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY resource_reservation_series_insert_policy ON public.resource_reservation_series
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  );

ALTER TABLE public.resource_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resource_reservations FORCE ROW LEVEL SECURITY;

CREATE POLICY resource_reservations_owner_admin_policy ON public.resource_reservations
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY resource_reservations_select_policy ON public.resource_reservations
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY resource_reservations_insert_policy ON public.resource_reservations
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND reserved_by_user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  );

CREATE POLICY resource_reservations_update_policy ON public.resource_reservations
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_can_write_equipment_in_current_lab())
  );

REVOKE ALL ON TABLE
  public.bookable_resources,
  public.resource_reservation_series,
  public.resource_reservations
FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON TABLE public.bookable_resources TO lims_app;
GRANT SELECT, INSERT ON TABLE public.resource_reservation_series TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.resource_reservations TO lims_app;
