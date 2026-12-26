-- ============================================================================
-- Migration: 036_add_worklists_and_instrument_parsers.sql
-- Purpose: Phase 3A — Worklists (96/384-Well Plate & Batch Result Entry) and
--          Templated Instrument File Parsers with Immutable Import Logs,
--          same-lab foreign keys, and strict session-bound FORCE RLS policies.
-- ============================================================================

-- ============================================================================
-- 0. Extend electronic_signatures & stored_files entity_type CHECK constraints
--    to support worklists, datasets, analytical runs, and instrument imports.
-- ============================================================================

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'electronic_signatures'
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%entity_type%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.electronic_signatures DROP CONSTRAINT %I', v_conname);
  END IF;
END;
$$;

ALTER TABLE public.electronic_signatures
  ADD CONSTRAINT chk_electronic_signatures_entity_type CHECK (
    entity_type IN (
      'eln_entry',
      'analytical_result',
      'controlled_document_version',
      'coa_report',
      'worklist'
    )
  );

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'stored_files'
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%entity_type%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.stored_files DROP CONSTRAINT %I', v_conname);
  END IF;
END;
$$;

ALTER TABLE public.stored_files
  ADD CONSTRAINT chk_stored_files_entity_type CHECK (
    entity_type IN (
      'project', 'laboratory_activity', 'sample', 'experiment', 'eln_entry', 'protocol',
      'plant_material', 'analysis', 'quality_event', 'controlled_document',
      'worklist', 'dataset', 'analytical_run', 'instrument_import',
      'system', 'other'
    )
  );

-- ============================================================================
-- 1. Worklists (`public.worklists`)
-- ============================================================================

CREATE TABLE public.worklists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  project_id uuid NULL,
  activity_id uuid NULL,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  title text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 2 AND 240
  ),
  worklist_type text NOT NULL DEFAULT 'analytical_batch' CHECK (
    worklist_type IN ('analytical_batch', 'plate_96', 'plate_384', 'general_batch')
  ),
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'in_progress', 'completed', 'approved', 'cancelled')
  ),
  equipment_id uuid NULL,
  analytical_method_id uuid NULL,
  analytical_run_id uuid NULL,
  plate_rows integer NULL CHECK (plate_rows IS NULL OR plate_rows BETWEEN 1 AND 32),
  plate_cols integer NULL CHECK (plate_cols IS NULL OR plate_cols BETWEEN 1 AND 32),
  assigned_to uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_worklists_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_worklists_lab_code UNIQUE (lab_id, code),
  CONSTRAINT chk_worklists_plate_dims CHECK (
    (plate_rows IS NULL AND plate_cols IS NULL)
    OR (plate_rows IS NOT NULL AND plate_cols IS NOT NULL)
  ),
  CONSTRAINT fk_worklists_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_worklists_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_worklists_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_worklists_analytical_method_same_lab FOREIGN KEY (analytical_method_id, lab_id)
    REFERENCES public.analytical_methods(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_worklists_analytical_run_same_lab FOREIGN KEY (analytical_run_id, lab_id)
    REFERENCES public.analytical_runs(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_worklists_lab_upper_code
  ON public.worklists (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_worklists_lab_status
  ON public.worklists (lab_id, status, created_at DESC);

CREATE INDEX idx_worklists_lab_type
  ON public.worklists (lab_id, worklist_type, created_at DESC);

CREATE INDEX idx_worklists_lab_project
  ON public.worklists (lab_id, project_id)
  WHERE project_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_worklists_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.worklist_type = 'plate_96' AND NEW.plate_rows IS NULL AND NEW.plate_cols IS NULL THEN
      NEW.plate_rows := 8;
      NEW.plate_cols := 12;
    ELSIF NEW.worklist_type = 'plate_384' AND NEW.plate_rows IS NULL AND NEW.plate_cols IS NULL THEN
      NEW.plate_rows := 16;
      NEW.plate_cols := 24;
    END IF;
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_WORKLIST_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_worklists_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_worklists_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_worklists_before_write() TO lims_app;

CREATE TRIGGER trg_worklists_before_write
  BEFORE INSERT OR UPDATE ON public.worklists
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_worklists_before_write();

ALTER TABLE public.worklists OWNER TO lims_owner;
ALTER TABLE public.worklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worklists FORCE ROW LEVEL SECURITY;

CREATE POLICY worklists_owner_admin_policy ON public.worklists
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY worklists_select_policy ON public.worklists
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY worklists_insert_policy ON public.worklists
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

CREATE POLICY worklists_update_policy ON public.worklists
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

REVOKE ALL ON TABLE public.worklists FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.worklists TO lims_app;

-- ============================================================================
-- 2. Worklist Items (`public.worklist_items`)
-- ============================================================================

CREATE TABLE public.worklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  worklist_id uuid NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no >= 1),
  plate_row integer NULL CHECK (plate_row IS NULL OR plate_row BETWEEN 1 AND 32),
  plate_col integer NULL CHECK (plate_col IS NULL OR plate_col BETWEEN 1 AND 32),
  plate_label text NULL CHECK (
    plate_label IS NULL OR pg_catalog.char_length(pg_catalog.btrim(plate_label)) <= 16
  ),
  well_role text NOT NULL DEFAULT 'sample' CHECK (
    well_role IN ('sample', 'blank', 'standard', 'control', 'duplicate')
  ),
  sample_id uuid NULL,
  analyte_name text NULL CHECK (
    analyte_name IS NULL OR pg_catalog.char_length(pg_catalog.btrim(analyte_name)) <= 160
  ),
  expected_value numeric(24, 10) NULL,
  measured_value numeric(24, 10) NULL,
  unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  unit_text text NULL CHECK (
    unit_text IS NULL OR pg_catalog.char_length(pg_catalog.btrim(unit_text)) <= 64
  ),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'measured', 'verified', 'rejected')
  ),
  qc_flag text NOT NULL DEFAULT 'not_evaluated' CHECK (
    qc_flag IN ('pass', 'warn', 'fail', 'not_evaluated')
  ),
  analytical_result_id uuid NULL,
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 2000
  ),
  updated_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT chk_worklist_items_plate_pair CHECK (
    (plate_row IS NULL AND plate_col IS NULL)
    OR (plate_row IS NOT NULL AND plate_col IS NOT NULL)
  ),
  CONSTRAINT fk_worklist_items_worklist_same_lab FOREIGN KEY (worklist_id, lab_id)
    REFERENCES public.worklists(id, lab_id) ON DELETE CASCADE,
  CONSTRAINT fk_worklist_items_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_worklist_items_analytical_result_same_lab FOREIGN KEY (analytical_result_id, lab_id)
    REFERENCES public.analytical_results(id, lab_id) ON DELETE RESTRICT
);

-- DB-level collision lock preventing duplicate well positions on the same plate
CREATE UNIQUE INDEX uq_worklist_items_plate_position
  ON public.worklist_items (worklist_id, plate_row, plate_col)
  WHERE plate_row IS NOT NULL AND plate_col IS NOT NULL;

CREATE INDEX idx_worklist_items_lab_worklist_seq
  ON public.worklist_items (lab_id, worklist_id, sequence_no ASC);

CREATE INDEX idx_worklist_items_lab_sample
  ON public.worklist_items (lab_id, sample_id)
  WHERE sample_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_worklist_items_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_plate_rows integer;
  v_plate_cols integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.worklist_id IS DISTINCT FROM OLD.worklist_id
    THEN
      RAISE EXCEPTION 'IMMUTABLE_WORKLIST_ITEM_COLUMN'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.plate_row IS NOT NULL AND NEW.plate_col IS NOT NULL THEN
    SELECT w.plate_rows, w.plate_cols
      INTO v_plate_rows, v_plate_cols
      FROM public.worklists w
     WHERE w.id = NEW.worklist_id
       AND w.lab_id = NEW.lab_id;

    IF v_plate_rows IS NOT NULL AND (NEW.plate_row < 1 OR NEW.plate_row > v_plate_rows) THEN
      RAISE EXCEPTION 'WORKLIST_PLATE_ROW_OUT_OF_BOUNDS'
        USING ERRCODE = '22003';
    END IF;
    IF v_plate_cols IS NOT NULL AND (NEW.plate_col < 1 OR NEW.plate_col > v_plate_cols) THEN
      RAISE EXCEPTION 'WORKLIST_PLATE_COL_OUT_OF_BOUNDS'
        USING ERRCODE = '22003';
    END IF;

    IF NEW.plate_label IS NULL OR pg_catalog.btrim(NEW.plate_label) = '' THEN
      NEW.plate_label := chr(64 + NEW.plate_row) || NEW.plate_col::text;
    END IF;
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_worklist_items_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_worklist_items_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_worklist_items_before_write() TO lims_app;

CREATE TRIGGER trg_worklist_items_before_write
  BEFORE INSERT OR UPDATE ON public.worklist_items
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_worklist_items_before_write();

ALTER TABLE public.worklist_items OWNER TO lims_owner;
ALTER TABLE public.worklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worklist_items FORCE ROW LEVEL SECURITY;

CREATE POLICY worklist_items_owner_admin_policy ON public.worklist_items
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY worklist_items_select_policy ON public.worklist_items
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY worklist_items_insert_policy ON public.worklist_items
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

CREATE POLICY worklist_items_update_policy ON public.worklist_items
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

CREATE POLICY worklist_items_delete_policy ON public.worklist_items
  FOR DELETE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

REVOKE ALL ON TABLE public.worklist_items FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.worklist_items TO lims_app;

-- ============================================================================
-- 3. Instrument Parser Profiles (`public.instrument_parser_profiles`)
-- ============================================================================

CREATE TABLE public.instrument_parser_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 200
  ),
  instrument_type text NOT NULL DEFAULT 'general' CHECK (
    instrument_type IN (
      'qpcr',
      'spectrophotometer',
      'plate_reader',
      'hplc_gc',
      'balance',
      'general'
    )
  ),
  equipment_id uuid NULL,
  analytical_method_id uuid NULL,
  format text NOT NULL CHECK (
    format IN ('delimited_table', 'matrix_96', 'key_value_txt', 'json_path')
  ),
  delimiter text NOT NULL DEFAULT 'auto' CHECK (
    delimiter IN (',', ';', E'\t', 'auto')
  ),
  skip_rows integer NOT NULL DEFAULT 0 CHECK (skip_rows >= 0 AND skip_rows <= 500),
  header_row_index integer NOT NULL DEFAULT 0 CHECK (header_row_index >= 0 AND header_row_index <= 500),
  sample_code_column text NULL CHECK (
    sample_code_column IS NULL OR pg_catalog.char_length(sample_code_column) <= 120
  ),
  value_column text NULL CHECK (
    value_column IS NULL OR pg_catalog.char_length(value_column) <= 120
  ),
  analyte_column text NULL CHECK (
    analyte_column IS NULL OR pg_catalog.char_length(analyte_column) <= 120
  ),
  unit_column text NULL CHECK (
    unit_column IS NULL OR pg_catalog.char_length(unit_column) <= 120
  ),
  well_column text NULL CHECK (
    well_column IS NULL OR pg_catalog.char_length(well_column) <= 120
  ),
  column_map jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(column_map) = 'object'
  ),
  value_transform jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(value_transform) = 'object'
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_instrument_parser_profiles_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_instrument_parser_profiles_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_instrument_profiles_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_instrument_profiles_method_same_lab FOREIGN KEY (analytical_method_id, lab_id)
    REFERENCES public.analytical_methods(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_instrument_parser_profiles_lab_upper_code
  ON public.instrument_parser_profiles (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_instrument_parser_profiles_lab_active
  ON public.instrument_parser_profiles (lab_id, is_active, instrument_type, name);

CREATE OR REPLACE FUNCTION public.fn_instrument_parser_profiles_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_INSTRUMENT_PARSER_PROFILE_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_instrument_parser_profiles_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_instrument_parser_profiles_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_instrument_parser_profiles_before_write() TO lims_app;

CREATE TRIGGER trg_instrument_parser_profiles_before_write
  BEFORE INSERT OR UPDATE ON public.instrument_parser_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_instrument_parser_profiles_before_write();

ALTER TABLE public.instrument_parser_profiles OWNER TO lims_owner;
ALTER TABLE public.instrument_parser_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instrument_parser_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY instrument_parser_profiles_owner_admin_policy ON public.instrument_parser_profiles
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY instrument_parser_profiles_select_policy ON public.instrument_parser_profiles
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY instrument_parser_profiles_insert_policy ON public.instrument_parser_profiles
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

CREATE POLICY instrument_parser_profiles_update_policy ON public.instrument_parser_profiles
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

REVOKE ALL ON TABLE public.instrument_parser_profiles FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.instrument_parser_profiles TO lims_app;

-- ============================================================================
-- 4. Immutable Instrument Import Logs (`public.instrument_import_logs`)
-- ============================================================================

CREATE TABLE public.instrument_import_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  profile_id uuid NULL,
  target_type text NOT NULL CHECK (
    target_type IN ('worklist', 'dataset', 'analytical_run')
  ),
  target_id uuid NOT NULL,
  raw_file_id uuid NULL,
  file_name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(file_name)) BETWEEN 1 AND 260
  ),
  file_sha256 text NOT NULL CHECK (
    file_sha256 ~ '^[0-9a-f]{64}$'
  ),
  parsed_row_count integer NOT NULL DEFAULT 0 CHECK (parsed_row_count >= 0),
  imported_row_count integer NOT NULL DEFAULT 0 CHECK (imported_row_count >= 0),
  skipped_row_count integer NOT NULL DEFAULT 0 CHECK (skipped_row_count >= 0),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    pg_catalog.jsonb_typeof(warnings) = 'array'
  ),
  imported_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  imported_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT fk_instrument_import_logs_profile_same_lab FOREIGN KEY (profile_id, lab_id)
    REFERENCES public.instrument_parser_profiles(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_instrument_import_logs_raw_file_same_lab FOREIGN KEY (raw_file_id, lab_id)
    REFERENCES public.stored_files(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_instrument_import_logs_lab_target
  ON public.instrument_import_logs (lab_id, target_type, target_id, imported_at DESC);

CREATE INDEX idx_instrument_import_logs_lab_profile
  ON public.instrument_import_logs (lab_id, profile_id, imported_at DESC)
  WHERE profile_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevent_instrument_import_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_INSTRUMENT_IMPORT_LOG: Instrument import logs are immutable and cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_instrument_import_log_mutation() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.prevent_instrument_import_log_mutation() FROM PUBLIC, lims_app;

CREATE TRIGGER trg_instrument_import_logs_immutable
  BEFORE UPDATE OR DELETE ON public.instrument_import_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_instrument_import_log_mutation();

ALTER TABLE public.instrument_import_logs OWNER TO lims_owner;
ALTER TABLE public.instrument_import_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instrument_import_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY instrument_import_logs_owner_admin_policy ON public.instrument_import_logs
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY instrument_import_logs_select_policy ON public.instrument_import_logs
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY instrument_import_logs_insert_policy ON public.instrument_import_logs
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND imported_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager'
    )
  );

REVOKE ALL ON TABLE public.instrument_import_logs FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.instrument_import_logs TO lims_app;
