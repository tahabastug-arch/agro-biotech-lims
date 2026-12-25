-- ============================================================================
-- Migration 025: Analytical Chemistry Discipline Module (Y21.6)
-- ============================================================================
-- Implements:
--   1. Registers 'analytical_chemistry' module (is_core = false) in
--      module_definitions, module_dependencies & module_discipline_compatibility
--   2. 6 domain tables strictly within the analytical_chemistry boundary:
--      - analytical_methods
--      - analytical_sample_preparations
--      - analytical_calibrations
--      - analytical_runs
--      - analytical_results (with approved-result immutability trigger)
--      - analytical_qc_records
--   3. ENABLE + FORCE ROW LEVEL SECURITY + RESTRICTIVE module lifecycle
--      INSERT/UPDATE policies on all 6 tables (zero TO PUBLIC policies)
-- ============================================================================

-- 1. Register Analytical Chemistry module in Platform Registry (non-core)
INSERT INTO public.module_definitions (
  module_key, display_name, description, current_version, minimum_platform_version, lifecycle_status, is_core
) VALUES (
  'analytical_chemistry',
  'Analitik Kimya ve Enstrümantal Analiz',
  'HPLC, GC-MS, LC-MS/MS, UV-Vis, FTIR, AAS, ICP-OES/MS, iyon kromatografisi, titrasyon, kalibrasyon, LOD/LOQ, geri kazanım ve QC yönetimi',
  '1.0.0',
  '1.0.0-rc.3',
  'active',
  false
)
ON CONFLICT (module_key) DO NOTHING;

INSERT INTO public.module_dependencies (module_key, depends_on_module_key, is_required) VALUES
  ('analytical_chemistry', 'core_samples', true),
  ('analytical_chemistry', 'core_datasets', true),
  ('analytical_chemistry', 'core_analyses', true),
  ('analytical_chemistry', 'core_quality', true)
ON CONFLICT (module_key, depends_on_module_key) DO NOTHING;

INSERT INTO public.module_discipline_compatibility (module_key, discipline_key, is_recommended) VALUES
  ('analytical_chemistry', 'analytical_chemistry', true),
  ('analytical_chemistry', 'biochemistry', false),
  ('analytical_chemistry', 'food_science', false),
  ('analytical_chemistry', 'environmental_science', false)
ON CONFLICT (module_key, discipline_key) DO NOTHING;

-- 2. Analytical Methods (SOP / Instrumental Technique Definitions)
CREATE TABLE IF NOT EXISTS public.analytical_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  method_code varchar(64) NOT NULL,
  name varchar(200) NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 200),
  technique text NOT NULL CHECK (
    technique IN (
      'hplc', 'gc', 'gc_ms', 'lc_ms_ms', 'uv_vis', 'ftir', 'aas',
      'icp_oes', 'icp_ms', 'ion_chromatography', 'titration',
      'gravimetric', 'electrochemical', 'other'
    )
  ),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
  analyte_name varchar(160) NOT NULL,
  matrix_type varchar(120) NULL,
  default_unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  lod_value numeric(20, 8) NULL CHECK (lod_value IS NULL OR lod_value >= 0),
  loq_value numeric(20, 8) NULL CHECK (loq_value IS NULL OR loq_value >= 0),
  registry_method_key text NULL,
  equipment_id uuid NULL,
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytical_methods_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analytical_methods_lab_code_ver UNIQUE (lab_id, method_code, version),
  CONSTRAINT fk_analytical_methods_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_analytical_methods_lab_status
  ON public.analytical_methods (lab_id, status, technique);

-- 3. Analytical Sample Preparations
CREATE TABLE IF NOT EXISTS public.analytical_sample_preparations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  prep_code varchar(64) NOT NULL,
  sample_id uuid NOT NULL,
  activity_id uuid NULL,
  prep_type text NOT NULL CHECK (
    prep_type IN (
      'acceptance', 'extraction', 'dilution', 'filtration',
      'digestion', 'subsampling', 'blank', 'control', 'spike', 'other'
    )
  ),
  sample_role text NOT NULL DEFAULT 'unknown' CHECK (
    sample_role IN ('unknown', 'blank', 'control', 'spike', 'reference_material', 'duplicate')
  ),
  matrix_description text NULL,
  dilution_factor numeric(18, 6) NOT NULL DEFAULT 1 CHECK (dilution_factor > 0),
  initial_mass_or_volume numeric(20, 8) NULL CHECK (initial_mass_or_volume IS NULL OR initial_mass_or_volume >= 0),
  initial_unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  final_volume numeric(20, 8) NULL CHECK (final_volume IS NULL OR final_volume >= 0),
  final_unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  spike_added_concentration numeric(20, 8) NULL CHECK (spike_added_concentration IS NULL OR spike_added_concentration >= 0),
  reagent_lot_notes text NULL,
  notes text NULL,
  prepared_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytical_preps_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analytical_preps_lab_code UNIQUE (lab_id, prep_code),
  CONSTRAINT fk_analytical_preps_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_preps_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_analytical_preps_lab_sample
  ON public.analytical_sample_preparations (lab_id, sample_id, prepared_at DESC);

-- 4. Analytical Calibrations & Reference Standards
CREATE TABLE IF NOT EXISTS public.analytical_calibrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  calibration_code varchar(64) NOT NULL,
  analytical_method_id uuid NOT NULL,
  equipment_id uuid NULL,
  activity_id uuid NULL,
  reference_material_name text NULL,
  reference_material_lot text NULL,
  unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  regression_type text NOT NULL DEFAULT 'linear_ols' CHECK (
    regression_type IN ('linear_ols', 'weighted_1_x', 'weighted_1_x2', 'standard_addition', 'internal_standard')
  ),
  slope numeric(24, 10) NULL,
  intercept numeric(24, 10) NULL,
  r_squared numeric(10, 8) NULL CHECK (r_squared IS NULL OR (r_squared >= 0 AND r_squared <= 1)),
  calculated_lod numeric(20, 8) NULL CHECK (calculated_lod IS NULL OR calculated_lod >= 0),
  calculated_loq numeric(20, 8) NULL CHECK (calculated_loq IS NULL OR calculated_loq >= 0),
  standards_points jsonb NOT NULL DEFAULT '[]'::jsonb,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (
    verification_status IN ('pending', 'verified', 'failed', 'expired')
  ),
  verified_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  verified_at timestamptz NULL,
  valid_until timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytical_calibrations_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analytical_calibrations_lab_code UNIQUE (lab_id, calibration_code),
  CONSTRAINT fk_analytical_cals_method_same_lab FOREIGN KEY (analytical_method_id, lab_id)
    REFERENCES public.analytical_methods(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_cals_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_cals_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_analytical_calibrations_lab_method
  ON public.analytical_calibrations (lab_id, analytical_method_id, verification_status);

-- 5. Analytical Runs (Raw Instrument Acquisition & Provenance)
CREATE TABLE IF NOT EXISTS public.analytical_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  run_code varchar(64) NOT NULL,
  sample_id uuid NOT NULL,
  preparation_id uuid NULL,
  analytical_method_id uuid NOT NULL,
  method_version integer NOT NULL CHECK (method_version >= 1),
  calibration_id uuid NULL,
  equipment_id uuid NULL,
  equipment_status_snapshot text NULL,
  activity_id uuid NULL,
  raw_data_file_id uuid NULL REFERENCES public.stored_files(id) ON DELETE RESTRICT,
  raw_signal_value numeric(24, 10) NULL,
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  operator_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytical_runs_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analytical_runs_lab_code UNIQUE (lab_id, run_code),
  CONSTRAINT fk_analytical_runs_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_runs_prep_same_lab FOREIGN KEY (preparation_id, lab_id)
    REFERENCES public.analytical_sample_preparations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_runs_method_same_lab FOREIGN KEY (analytical_method_id, lab_id)
    REFERENCES public.analytical_methods(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_runs_cal_same_lab FOREIGN KEY (calibration_id, lab_id)
    REFERENCES public.analytical_calibrations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_runs_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_runs_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_analytical_runs_lab_sample
  ON public.analytical_runs (lab_id, sample_id, acquired_at DESC);

-- 6. Analytical Results (Versioned Processed/Reported Results + Approval Immutability)
CREATE TABLE IF NOT EXISTS public.analytical_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  run_id uuid NOT NULL,
  result_version integer NOT NULL DEFAULT 1 CHECK (result_version >= 1),
  analyte_name varchar(160) NOT NULL,
  measured_concentration numeric(24, 10) NOT NULL,
  dilution_corrected_concentration numeric(24, 10) NOT NULL,
  unit_id uuid NOT NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  normalized_base_value numeric(28, 12) NULL,
  recovery_percent numeric(10, 4) NULL CHECK (recovery_percent IS NULL OR recovery_percent >= 0),
  rsd_percent numeric(10, 4) NULL CHECK (rsd_percent IS NULL OR rsd_percent >= 0),
  expanded_uncertainty numeric(20, 8) NULL CHECK (expanded_uncertainty IS NULL OR expanded_uncertainty >= 0),
  below_lod boolean NOT NULL DEFAULT false,
  below_loq boolean NOT NULL DEFAULT false,
  qc_status text NOT NULL DEFAULT 'pending' CHECK (qc_status IN ('pending', 'passed', 'warning', 'failed')),
  approval_status text NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft', 'reviewed', 'approved', 'superseded')),
  approved_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at timestamptz NULL,
  quality_event_id uuid NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytical_results_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analytical_results_run_ver UNIQUE (run_id, result_version),
  CONSTRAINT fk_analytical_results_run_same_lab FOREIGN KEY (run_id, lab_id)
    REFERENCES public.analytical_runs(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_analytical_results_lab_status
  ON public.analytical_results (lab_id, approval_status, qc_status);

-- 7. Analytical QC & Method Validation Records
CREATE TABLE IF NOT EXISTS public.analytical_qc_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  qc_code varchar(64) NOT NULL,
  analytical_method_id uuid NOT NULL,
  calibration_id uuid NULL,
  run_id uuid NULL,
  qc_type text NOT NULL CHECK (
    qc_type IN (
      'control_chart', 'method_validation', 'method_verification',
      'spike_recovery', 'blank_check', 'duplicate_precision'
    )
  ),
  target_value numeric(24, 10) NULL,
  measured_value numeric(24, 10) NOT NULL,
  lower_control_limit numeric(24, 10) NULL,
  upper_control_limit numeric(24, 10) NULL,
  recovery_percent numeric(10, 4) NULL,
  rsd_percent numeric(10, 4) NULL,
  status text NOT NULL DEFAULT 'passed' CHECK (status IN ('passed', 'warning', 'failed')),
  quality_event_id uuid NULL,
  recorded_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_analytical_qc_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_analytical_qc_lab_code UNIQUE (lab_id, qc_code),
  CONSTRAINT fk_analytical_qc_method_same_lab FOREIGN KEY (analytical_method_id, lab_id)
    REFERENCES public.analytical_methods(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_qc_cal_same_lab FOREIGN KEY (calibration_id, lab_id)
    REFERENCES public.analytical_calibrations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_analytical_qc_run_same_lab FOREIGN KEY (run_id, lab_id)
    REFERENCES public.analytical_runs(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_analytical_qc_lab_method
  ON public.analytical_qc_records (lab_id, analytical_method_id, recorded_at DESC);

-- ============================================================================
-- 8. Integrity, Unit Normalization & Approved-Result Immutability Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_analytical_run_raw_file_lab()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_file_lab_id uuid;
BEGIN
  IF NEW.raw_data_file_id IS NOT NULL THEN
    SELECT lab_id INTO v_file_lab_id FROM public.stored_files WHERE id = NEW.raw_data_file_id;
    IF v_file_lab_id IS NULL OR v_file_lab_id <> NEW.lab_id THEN
      RAISE EXCEPTION 'CROSS_LAB_RAW_FILE_FORBIDDEN: raw_data_file_id must belong to the same lab.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_analytical_run_raw_file ON public.analytical_runs;
CREATE TRIGGER trg_guard_analytical_run_raw_file
  BEFORE INSERT OR UPDATE ON public.analytical_runs
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_analytical_run_raw_file_lab();

CREATE OR REPLACE FUNCTION public.fn_normalize_analytical_result_unit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_unit record;
BEGIN
  SELECT lab_id, conversion_factor, conversion_offset, is_active
    INTO v_unit
  FROM public.unit_definitions
  WHERE id = NEW.unit_id;

  IF NOT FOUND OR NOT v_unit.is_active THEN
    RAISE EXCEPTION 'INVALID_ANALYTICAL_UNIT: unit_id is invalid or inactive.'
      USING ERRCODE = '22023';
  END IF;

  IF v_unit.lab_id IS NOT NULL AND v_unit.lab_id <> NEW.lab_id THEN
    RAISE EXCEPTION 'CROSS_LAB_UNIT_FORBIDDEN: unit_id belongs to another lab.'
      USING ERRCODE = '42501';
  END IF;

  NEW.normalized_base_value := NEW.dilution_corrected_concentration * v_unit.conversion_factor + v_unit.conversion_offset;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_normalize_analytical_result_unit ON public.analytical_results;
CREATE TRIGGER trg_normalize_analytical_result_unit
  BEFORE INSERT OR UPDATE ON public.analytical_results
  FOR EACH ROW EXECUTE FUNCTION public.fn_normalize_analytical_result_unit();

CREATE OR REPLACE FUNCTION public.fn_guard_approved_analytical_result()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.approval_status = 'approved' THEN
      RAISE EXCEPTION 'APPROVED_RESULT_IMMUTABLE: approved analytical results cannot be deleted.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.approval_status = 'approved' THEN
    -- Only allow transitioning approved -> superseded (e.g. when issuing a new result_version)
    IF NOT (
      NEW.approval_status = 'superseded'
      AND NEW.lab_id IS NOT DISTINCT FROM OLD.lab_id
      AND NEW.run_id IS NOT DISTINCT FROM OLD.run_id
      AND NEW.result_version IS NOT DISTINCT FROM OLD.result_version
      AND NEW.analyte_name IS NOT DISTINCT FROM OLD.analyte_name
      AND NEW.measured_concentration IS NOT DISTINCT FROM OLD.measured_concentration
      AND NEW.dilution_corrected_concentration IS NOT DISTINCT FROM OLD.dilution_corrected_concentration
      AND NEW.unit_id IS NOT DISTINCT FROM OLD.unit_id
      AND NEW.normalized_base_value IS NOT DISTINCT FROM OLD.normalized_base_value
      AND NEW.recovery_percent IS NOT DISTINCT FROM OLD.recovery_percent
      AND NEW.rsd_percent IS NOT DISTINCT FROM OLD.rsd_percent
      AND NEW.expanded_uncertainty IS NOT DISTINCT FROM OLD.expanded_uncertainty
      AND NEW.below_lod IS NOT DISTINCT FROM OLD.below_lod
      AND NEW.below_loq IS NOT DISTINCT FROM OLD.below_loq
      AND NEW.qc_status IS NOT DISTINCT FROM OLD.qc_status
      AND NEW.approved_by_user_id IS NOT DISTINCT FROM OLD.approved_by_user_id
      AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at
      AND NEW.created_by_user_id IS NOT DISTINCT FROM OLD.created_by_user_id
      AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
    ) THEN
      RAISE EXCEPTION 'APPROVED_RESULT_IMMUTABLE: approved analytical results cannot be modified.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_approved_analytical_result ON public.analytical_results;
CREATE TRIGGER trg_guard_approved_analytical_result
  BEFORE UPDATE OR DELETE ON public.analytical_results
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_approved_analytical_result();

-- ============================================================================
-- 9. Row Level Security + Module Lifecycle Restrictive Policies (Zero TO PUBLIC)
-- ============================================================================

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'analytical_methods',
    'analytical_sample_preparations',
    'analytical_calibrations',
    'analytical_runs',
    'analytical_results',
    'analytical_qc_records'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);

    EXECUTE format('DROP POLICY IF EXISTS owner_all_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY owner_all_policy ON public.%I FOR ALL TO lims_owner USING (true) WITH CHECK (true)',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS app_select_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY app_select_policy ON public.%I FOR SELECT TO lims_app USING (lab_id = public.app_current_lab_id())',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS app_insert_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY app_insert_policy ON public.%I FOR INSERT TO lims_app WITH CHECK (lab_id = public.app_current_lab_id())',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS app_update_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY app_update_policy ON public.%I FOR UPDATE TO lims_app USING (lab_id = public.app_current_lab_id()) WITH CHECK (lab_id = public.app_current_lab_id())',
      tbl
    );

    -- Module lifecycle RESTRICTIVE policies (identical pattern to Migration 022)
    EXECUTE format('DROP POLICY IF EXISTS module_insert_guard_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY module_insert_guard_policy ON public.%I AS RESTRICTIVE FOR INSERT TO lims_app WITH CHECK (public.app_is_module_writable_in_current_lab(lab_id, ''analytical_chemistry''))',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS module_update_guard_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY module_update_guard_policy ON public.%I AS RESTRICTIVE FOR UPDATE TO lims_app USING (public.app_is_module_writable_in_current_lab(lab_id, ''analytical_chemistry'')) WITH CHECK (public.app_is_module_writable_in_current_lab(lab_id, ''analytical_chemistry''))',
      tbl
    );

    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO lims_app', tbl);
  END LOOP;
END $$;
