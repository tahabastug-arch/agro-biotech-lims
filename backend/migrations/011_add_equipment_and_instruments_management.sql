-- Migration 011: Y7 Laboratory Equipment & Instruments Management, Reservations,
-- Maintenance, Calibration, Usage Logs & RLS

-- ============================================================================
-- 1. Equipment & Instruments Inventory
-- ============================================================================

CREATE TABLE public.equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  equipment_code varchar(64) NOT NULL,
  name varchar(240) NOT NULL,
  category varchar(120) NOT NULL,
  brand varchar(120) NULL,
  model varchar(120) NULL,
  serial_number varchar(120) NULL,
  manufacturer varchar(180) NULL,
  supplier varchar(180) NULL,
  purchase_date date NULL,
  installation_date date NULL,
  warranty_end_date date NULL,
  storage_location_id uuid NULL,
  physical_location varchar(240) NULL,
  responsible_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  technical_specs text NULL,
  usage_instructions text NULL,
  description text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  requires_calibration boolean NOT NULL DEFAULT false,
  calibration_interval_days integer NULL CHECK (
    calibration_interval_days IS NULL OR calibration_interval_days > 0
  ),
  maintenance_interval_days integer NULL CHECK (
    maintenance_interval_days IS NULL OR maintenance_interval_days > 0
  ),
  status varchar(32) NOT NULL DEFAULT 'active' CHECK (
    status IN (
      'active',
      'out_of_service',
      'maintenance',
      'calibration',
      'out_of_order',
      'retired'
    )
  ),
  is_archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_equipment_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_equipment_lab_code UNIQUE (lab_id, equipment_code),
  CONSTRAINT fk_equipment_location_same_lab FOREIGN KEY (storage_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_equipment_lab_serial_number
  ON public.equipment(lab_id, serial_number)
  WHERE serial_number IS NOT NULL;

CREATE INDEX idx_equipment_lab_status_category
  ON public.equipment(lab_id, is_archived, status, category);

-- ============================================================================
-- 2. Equipment Reservations
-- ============================================================================

CREATE TABLE public.equipment_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  equipment_id uuid NOT NULL,
  reserved_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  start_time timestamptz NOT NULL,
  end_time timestamptz NOT NULL,
  purpose text NOT NULL,
  project_id uuid NULL,
  experiment_id uuid NULL,
  notes text NULL,
  status varchar(24) NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'approved', 'rejected', 'cancelled', 'completed')
  ),
  reviewed_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz NULL,
  rejection_reason text NULL,
  cancelled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_equipment_reservation_range CHECK (end_time > start_time),
  CONSTRAINT uq_equipment_reservations_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_equipment_reservations_id_lab_eq UNIQUE (id, lab_id, equipment_id),
  CONSTRAINT fk_reservations_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservations_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservations_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_equipment_reservations_eq_time
  ON public.equipment_reservations(lab_id, equipment_id, status, start_time, end_time);

-- ============================================================================
-- 3. Equipment Maintenance Records (Immutable with Correction History)
-- ============================================================================

CREATE TABLE public.equipment_maintenance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  equipment_id uuid NOT NULL,
  maintenance_type varchar(32) NOT NULL CHECK (
    maintenance_type IN (
      'periodic',
      'breakdown',
      'preventive',
      'part_replacement',
      'cleaning_check',
      'other'
    )
  ),
  reason text NOT NULL,
  start_date date NOT NULL,
  end_date date NULL,
  performed_by varchar(240) NOT NULL,
  actions_taken text NOT NULL,
  replaced_parts text NULL,
  cost numeric(12, 2) NULL CHECK (cost IS NULL OR cost >= 0),
  outcome text NOT NULL,
  next_maintenance_date date NULL,
  notes text NULL,
  stock_movement_id uuid NULL,
  is_correction boolean NOT NULL DEFAULT false,
  corrects_record_id uuid NULL,
  correction_reason text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_equipment_maintenance_id_lab UNIQUE (id, lab_id),
  CONSTRAINT chk_maintenance_dates CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT fk_maintenance_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_maintenance_stock_movement_same_lab FOREIGN KEY (stock_movement_id, lab_id)
    REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_maintenance_corrects_same_lab FOREIGN KEY (corrects_record_id, lab_id)
    REFERENCES public.equipment_maintenance_records(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_equipment_maintenance_eq_date
  ON public.equipment_maintenance_records(lab_id, equipment_id, start_date DESC);

-- ============================================================================
-- 4. Equipment Calibration Records (Immutable)
-- ============================================================================

CREATE TABLE public.equipment_calibration_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  equipment_id uuid NOT NULL,
  calibration_date date NOT NULL,
  performed_by varchar(240) NOT NULL,
  method varchar(240) NOT NULL,
  reference_standard varchar(240) NOT NULL,
  result text NOT NULL,
  acceptance_status varchar(24) NOT NULL CHECK (
    acceptance_status IN ('passed', 'failed', 'conditional')
  ),
  certificate_reference varchar(240) NULL,
  valid_until date NULL,
  next_calibration_date date NULL,
  notes text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_equipment_calibration_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_calibration_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_equipment_calibration_eq_date
  ON public.equipment_calibration_records(lab_id, equipment_id, calibration_date DESC, created_at DESC);

-- ============================================================================
-- 5. Equipment Usage Logs
-- ============================================================================

CREATE TABLE public.equipment_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  equipment_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reservation_id uuid NULL,
  project_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz NULL,
  purpose text NOT NULL,
  pre_use_condition text NULL,
  post_use_condition text NULL,
  notes text NULL,
  status varchar(24) NOT NULL DEFAULT 'in_progress' CHECK (
    status IN ('in_progress', 'completed')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_equipment_usage_time CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT fk_usage_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_usage_reservation_same_lab FOREIGN KEY (reservation_id, lab_id, equipment_id)
    REFERENCES public.equipment_reservations(id, lab_id, equipment_id) ON DELETE RESTRICT,
  CONSTRAINT fk_usage_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_usage_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_usage_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_equipment_usage_eq_started
  ON public.equipment_usage_logs(lab_id, equipment_id, started_at DESC);

CREATE INDEX idx_equipment_usage_experiment
  ON public.equipment_usage_logs(lab_id, experiment_id)
  WHERE experiment_id IS NOT NULL;

CREATE INDEX idx_equipment_usage_eln
  ON public.equipment_usage_logs(lab_id, eln_entry_id)
  WHERE eln_entry_id IS NOT NULL;

-- ============================================================================
-- 6. Triggers: Updated_at, Reservation Overlap/Concurrency, Immutability, Calibration Guard
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_equipment_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_equipment_set_updated_at() OWNER TO lims_owner;

CREATE TRIGGER trg_equipment_updated_at
  BEFORE UPDATE ON public.equipment
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_equipment_set_updated_at();

CREATE TRIGGER trg_equipment_reservations_updated_at
  BEFORE UPDATE ON public.equipment_reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_equipment_set_updated_at();

CREATE TRIGGER trg_equipment_usage_logs_updated_at
  BEFORE UPDATE ON public.equipment_usage_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_equipment_set_updated_at();

-- Atomic reservation concurrency & conflict guard
CREATE OR REPLACE FUNCTION public.fn_equipment_reservations_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_eq record;
  v_conflict_id uuid;
BEGIN
  IF NEW.status IN ('pending', 'approved') THEN
    SELECT id, status, is_archived
      INTO v_eq
    FROM public.equipment
    WHERE id = NEW.equipment_id
      AND lab_id = NEW.lab_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'EQUIPMENT_NOT_FOUND: equipment % not found in lab %',
        NEW.equipment_id, NEW.lab_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_eq.is_archived OR v_eq.status IN ('maintenance', 'out_of_order', 'out_of_service', 'retired', 'calibration') THEN
      RAISE EXCEPTION 'EQUIPMENT_NOT_RESERVABLE: equipment % has status %',
        NEW.equipment_id, v_eq.status
        USING ERRCODE = '22023';
    END IF;

    IF NEW.status = 'approved' THEN
      SELECT r.id
        INTO v_conflict_id
      FROM public.equipment_reservations r
      WHERE r.equipment_id = NEW.equipment_id
        AND r.lab_id = NEW.lab_id
        AND r.id <> NEW.id
        AND r.status = 'approved'
        AND r.start_time < NEW.end_time
        AND r.end_time > NEW.start_time
      LIMIT 1;

      IF FOUND THEN
        RAISE EXCEPTION 'RESERVATION_TIME_CONFLICT: overlaps with approved reservation %',
          v_conflict_id
          USING ERRCODE = '23P01';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_equipment_reservations_guard() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_equipment_reservations_guard() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_equipment_reservations_guard() TO lims_app;

CREATE TRIGGER trg_equipment_reservations_guard
  BEFORE INSERT OR UPDATE ON public.equipment_reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_equipment_reservations_guard();

-- Immutable Maintenance & Calibration Records
CREATE OR REPLACE FUNCTION public.fn_prevent_maintenance_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_MAINTENANCE_RECORD: maintenance records cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_maintenance_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_equipment_maintenance_immutable
  BEFORE UPDATE OR DELETE ON public.equipment_maintenance_records
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_maintenance_mutation();

CREATE OR REPLACE FUNCTION public.fn_prevent_calibration_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_CALIBRATION_RECORD: calibration records cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_calibration_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_equipment_calibration_immutable
  BEFORE UPDATE OR DELETE ON public.equipment_calibration_records
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_calibration_mutation();

-- Usage log guard: enforces active equipment, valid calibration (when required), and completed immutability
CREATE OR REPLACE FUNCTION public.fn_equipment_usage_logs_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_eq record;
  v_cal record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_USAGE_LOG: equipment usage logs cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'completed' THEN
      RAISE EXCEPTION 'COMPLETED_USAGE_LOG_IMMUTABLE: completed usage log cannot be modified'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'INSERT'
  SELECT id, status, is_archived, requires_calibration
    INTO v_eq
  FROM public.equipment
  WHERE id = NEW.equipment_id
    AND lab_id = NEW.lab_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EQUIPMENT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_eq.is_archived OR v_eq.status <> 'active' THEN
    RAISE EXCEPTION 'EQUIPMENT_NOT_AVAILABLE_FOR_USE: equipment status is %', v_eq.status
      USING ERRCODE = '22023';
  END IF;

  IF v_eq.requires_calibration THEN
    SELECT c.acceptance_status, c.valid_until
      INTO v_cal
    FROM public.equipment_calibration_records c
    WHERE c.equipment_id = NEW.equipment_id
      AND c.lab_id = NEW.lab_id
    ORDER BY c.calibration_date DESC, c.created_at DESC
    LIMIT 1;

    IF NOT FOUND OR v_cal.acceptance_status = 'failed' OR (v_cal.valid_until IS NOT NULL AND v_cal.valid_until < CURRENT_DATE) THEN
      RAISE EXCEPTION 'EQUIPMENT_CALIBRATION_INVALID: equipment requires valid passing calibration before use'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_equipment_usage_logs_guard() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_equipment_usage_logs_guard() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_equipment_usage_logs_guard() TO lims_app;

CREATE TRIGGER trg_equipment_usage_logs_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.equipment_usage_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_equipment_usage_logs_guard();

-- ============================================================================
-- 7. Authorization Helper Functions for Equipment RLS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_write_equipment_in_current_lab()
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
      AND lm.role IN ('lab_admin', 'principal_investigator', 'researcher', 'analyst', 'technician')
  );
$$;

ALTER FUNCTION public.app_can_write_equipment_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_equipment_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_equipment_in_current_lab() TO lims_app;

-- ============================================================================
-- 8. Row Level Security (FORCE ROW LEVEL SECURITY on all Y7 tables)
-- ============================================================================

ALTER TABLE public.equipment ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment FORCE ROW LEVEL SECURITY;

CREATE POLICY equipment_owner_admin_policy ON public.equipment
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY equipment_select_policy ON public.equipment
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY equipment_insert_policy ON public.equipment
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
  );

CREATE POLICY equipment_update_policy ON public.equipment
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
  );

ALTER TABLE public.equipment_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment_reservations FORCE ROW LEVEL SECURITY;

CREATE POLICY equipment_reservations_owner_admin_policy ON public.equipment_reservations
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY equipment_reservations_select_policy ON public.equipment_reservations
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY equipment_reservations_insert_policy ON public.equipment_reservations
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND reserved_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND (
      experiment_id IS NULL
      OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
    )
  );

CREATE POLICY equipment_reservations_update_policy ON public.equipment_reservations
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
  );

ALTER TABLE public.equipment_maintenance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment_maintenance_records FORCE ROW LEVEL SECURITY;

CREATE POLICY equipment_maintenance_owner_admin_policy ON public.equipment_maintenance_records
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY equipment_maintenance_select_policy ON public.equipment_maintenance_records
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY equipment_maintenance_insert_policy ON public.equipment_maintenance_records
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
  );

ALTER TABLE public.equipment_calibration_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment_calibration_records FORCE ROW LEVEL SECURITY;

CREATE POLICY equipment_calibration_owner_admin_policy ON public.equipment_calibration_records
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY equipment_calibration_select_policy ON public.equipment_calibration_records
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY equipment_calibration_insert_policy ON public.equipment_calibration_records
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
  );

ALTER TABLE public.equipment_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment_usage_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY equipment_usage_owner_admin_policy ON public.equipment_usage_logs
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY equipment_usage_select_policy ON public.equipment_usage_logs
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY equipment_usage_insert_policy ON public.equipment_usage_logs
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND (
      experiment_id IS NULL
      OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
    )
    AND (
      eln_entry_id IS NULL
      OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id)
    )
  );

CREATE POLICY equipment_usage_update_policy ON public.equipment_usage_logs
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
  );

-- ============================================================================
-- 9. Least-Privilege Grants for lims_app & Ownership
-- ============================================================================

ALTER TABLE public.equipment OWNER TO lims_owner;
ALTER TABLE public.equipment_reservations OWNER TO lims_owner;
ALTER TABLE public.equipment_maintenance_records OWNER TO lims_owner;
ALTER TABLE public.equipment_calibration_records OWNER TO lims_owner;
ALTER TABLE public.equipment_usage_logs OWNER TO lims_owner;

REVOKE ALL ON TABLE
  public.equipment,
  public.equipment_reservations,
  public.equipment_maintenance_records,
  public.equipment_calibration_records,
  public.equipment_usage_logs
FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON TABLE public.equipment TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.equipment_reservations TO lims_app;
GRANT SELECT, INSERT ON TABLE public.equipment_maintenance_records TO lims_app;
GRANT SELECT, INSERT ON TABLE public.equipment_calibration_records TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.equipment_usage_logs TO lims_app;
