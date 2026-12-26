-- ============================================================================
-- Migration: 035_add_electronic_signatures_and_coa_specs.sql
-- Purpose: Phase 2 — Optional ISO/IEC 17025 Clause 7.11 Electronic Signature
--          Policy, Immutable Electronic Signatures, Re-Auth Helper, and
--          CoA Specification / Measurement Uncertainty Columns.
-- ============================================================================

-- ============================================================================
-- 1. Lab Compliance Settings (`public.lab_compliance_settings`)
--    Defaults to iso17025_strict_mode = FALSE for frictionless academic usage.
-- ============================================================================

CREATE TABLE public.lab_compliance_settings (
  lab_id uuid PRIMARY KEY REFERENCES public.labs(id) ON DELETE RESTRICT,
  iso17025_strict_mode boolean NOT NULL DEFAULT false,
  require_reauth_for_approval boolean NOT NULL DEFAULT false,
  require_signature_reason boolean NOT NULL DEFAULT true,
  coa_header_text text NULL CHECK (
    coa_header_text IS NULL OR pg_catalog.char_length(coa_header_text) <= 500
  ),
  coa_footer_text text NULL CHECK (
    coa_footer_text IS NULL OR pg_catalog.char_length(coa_footer_text) <= 500
  ),
  updated_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE OR REPLACE FUNCTION public.fn_lab_compliance_settings_before_write()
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
    IF NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_COMPLIANCE_SETTINGS_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_lab_compliance_settings_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_lab_compliance_settings_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_lab_compliance_settings_before_write() TO lims_app;

CREATE TRIGGER trg_lab_compliance_settings_before_write
  BEFORE INSERT OR UPDATE ON public.lab_compliance_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_lab_compliance_settings_before_write();

ALTER TABLE public.lab_compliance_settings OWNER TO lims_owner;
ALTER TABLE public.lab_compliance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_compliance_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY lab_compliance_settings_owner_admin_policy ON public.lab_compliance_settings
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY lab_compliance_settings_select_policy ON public.lab_compliance_settings
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY lab_compliance_settings_insert_policy ON public.lab_compliance_settings
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY lab_compliance_settings_update_policy ON public.lab_compliance_settings
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

REVOKE ALL ON TABLE public.lab_compliance_settings FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.lab_compliance_settings TO lims_app;

-- ============================================================================
-- 2. Immutable Electronic Signatures (`public.electronic_signatures`)
-- ============================================================================

CREATE TABLE public.electronic_signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'eln_entry',
      'analytical_result',
      'controlled_document_version',
      'coa_report'
    )
  ),
  entity_id uuid NOT NULL,
  meaning text NOT NULL CHECK (
    meaning IN ('authored', 'reviewed', 'approved', 'verified')
  ),
  reason text NULL CHECK (
    reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(reason)) <= 1000
  ),
  content_sha256 text NOT NULL CHECK (
    content_sha256 ~ '^[0-9a-f]{64}$'
  ),
  signed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  signed_by_name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(signed_by_name)) BETWEEN 2 AND 200
  ),
  reauth_verified boolean NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX idx_electronic_signatures_lab_entity
  ON public.electronic_signatures (lab_id, entity_type, entity_id, signed_at DESC);

CREATE INDEX idx_electronic_signatures_lab_signer
  ON public.electronic_signatures (lab_id, signed_by_user_id, signed_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_electronic_signature_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_ELECTRONIC_SIGNATURE: Electronic signatures are immutable and cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_electronic_signature_mutation() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.prevent_electronic_signature_mutation() FROM PUBLIC, lims_app;

CREATE TRIGGER trg_electronic_signatures_immutable
  BEFORE UPDATE OR DELETE ON public.electronic_signatures
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_electronic_signature_mutation();

ALTER TABLE public.electronic_signatures OWNER TO lims_owner;
ALTER TABLE public.electronic_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.electronic_signatures FORCE ROW LEVEL SECURITY;

CREATE POLICY electronic_signatures_owner_admin_policy ON public.electronic_signatures
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY electronic_signatures_select_policy ON public.electronic_signatures
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY electronic_signatures_insert_policy ON public.electronic_signatures
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND signed_by_user_id = (SELECT public.current_authenticated_user_id())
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

REVOKE ALL ON TABLE public.electronic_signatures FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.electronic_signatures TO lims_app;

-- ============================================================================
-- 3. Session-Bound Password Re-Authentication Verifier (SECURITY DEFINER)
--    Strictly bound to `current_authenticated_user_id()` so lims_app can
--    verify the active user's scrypt PHC candidate for e-signatures without
--    ever reading `users.password_hash` or testing arbitrary emails.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.auth_verify_current_session_password(
  p_candidate_phc text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_email text;
  v_authenticated boolean := false;
BEGIN
  v_user_id := public.current_authenticated_user_id();
  IF v_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT u.email
    INTO v_email
    FROM public.users u
   WHERE u.id = v_user_id
     AND u.is_active = true
   LIMIT 1;

  IF NOT FOUND OR v_email IS NULL THEN
    RETURN false;
  END IF;

  SELECT v.authenticated
    INTO v_authenticated
    FROM public.auth_verify_password_for_login(v_email, p_candidate_phc) v
   LIMIT 1;

  RETURN COALESCE(v_authenticated, false);
END;
$$;

ALTER FUNCTION public.auth_verify_current_session_password(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_verify_current_session_password(text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_verify_current_session_password(text) TO lims_owner, lims_app;

-- ============================================================================
-- 4. Optional CoA Specification & Measurement Uncertainty Columns
--    Backward-compatible ADD COLUMN IF NOT EXISTS on analytical tables.
-- ============================================================================

ALTER TABLE public.analytical_methods
  ADD COLUMN IF NOT EXISTS spec_min numeric(24, 10) NULL,
  ADD COLUMN IF NOT EXISTS spec_max numeric(24, 10) NULL,
  ADD COLUMN IF NOT EXISTS spec_unit varchar(64) NULL,
  ADD COLUMN IF NOT EXISTS measurement_uncertainty numeric(20, 8) NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_analytical_methods_spec_bounds'
  ) THEN
    ALTER TABLE public.analytical_methods
      ADD CONSTRAINT chk_analytical_methods_spec_bounds
      CHECK (spec_min IS NULL OR spec_max IS NULL OR spec_min <= spec_max);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_analytical_methods_uncertainty_nonneg'
  ) THEN
    ALTER TABLE public.analytical_methods
      ADD CONSTRAINT chk_analytical_methods_uncertainty_nonneg
      CHECK (measurement_uncertainty IS NULL OR measurement_uncertainty >= 0);
  END IF;
END
$$;

ALTER TABLE public.analytical_results
  ADD COLUMN IF NOT EXISTS spec_min numeric(24, 10) NULL,
  ADD COLUMN IF NOT EXISTS spec_max numeric(24, 10) NULL,
  ADD COLUMN IF NOT EXISTS spec_unit varchar(64) NULL,
  ADD COLUMN IF NOT EXISTS measurement_uncertainty numeric(20, 8) NULL,
  ADD COLUMN IF NOT EXISTS compliance_verdict text NOT NULL DEFAULT 'not_evaluated';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_analytical_results_spec_bounds'
  ) THEN
    ALTER TABLE public.analytical_results
      ADD CONSTRAINT chk_analytical_results_spec_bounds
      CHECK (spec_min IS NULL OR spec_max IS NULL OR spec_min <= spec_max);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_analytical_results_uncertainty_nonneg'
  ) THEN
    ALTER TABLE public.analytical_results
      ADD CONSTRAINT chk_analytical_results_uncertainty_nonneg
      CHECK (measurement_uncertainty IS NULL OR measurement_uncertainty >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_analytical_results_compliance_verdict'
  ) THEN
    ALTER TABLE public.analytical_results
      ADD CONSTRAINT chk_analytical_results_compliance_verdict
      CHECK (compliance_verdict IN ('pass', 'fail', 'not_evaluated'));
  END IF;
END
$$;
