-- ============================================================================
-- Migration 026: Standard Addition & Internal Standard Calibration Support
-- ============================================================================
-- Backward-compatible schema additions to analytical_calibrations,
-- analytical_runs, and analytical_results for Y21.6.2 provenance.
-- ============================================================================

ALTER TABLE public.analytical_calibrations
  ADD COLUMN IF NOT EXISTS calibration_version integer NOT NULL DEFAULT 1 CHECK (calibration_version >= 1),
  ADD COLUMN IF NOT EXISTS calculation_parameters jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.analytical_runs
  ADD COLUMN IF NOT EXISTS calibration_version integer NULL CHECK (calibration_version IS NULL OR calibration_version >= 1),
  ADD COLUMN IF NOT EXISTS internal_standard_signal numeric(24, 10) NULL,
  ADD COLUMN IF NOT EXISTS internal_standard_concentration numeric(20, 8) NULL,
  ADD COLUMN IF NOT EXISTS signal_ratio numeric(24, 10) NULL,
  ADD COLUMN IF NOT EXISTS sample_volume_ml numeric(20, 8) NULL CHECK (sample_volume_ml IS NULL OR sample_volume_ml > 0),
  ADD COLUMN IF NOT EXISTS total_volume_ml numeric(20, 8) NULL CHECK (total_volume_ml IS NULL OR total_volume_ml > 0);

ALTER TABLE public.analytical_results
  ADD COLUMN IF NOT EXISTS calculation_parameters jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_analytical_calibrations_method_type_ver'
  ) THEN
    ALTER TABLE public.analytical_calibrations
      ADD CONSTRAINT uq_analytical_calibrations_method_type_ver
      UNIQUE (lab_id, analytical_method_id, regression_type, calibration_version);
  END IF;
END $$;
