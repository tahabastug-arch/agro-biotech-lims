-- ============================================================================
-- Migration: 044_add_admin_delete_policies_for_remaining_modules.sql
-- Purpose: Grant lab_admin-scoped DELETE RLS policies and least-privilege
--          DELETE table permissions for the remaining 6 modules (Equipment &
--          Resource Reservations, Scientific Datasets, Quality Management,
--          Plant Materials & Media Recipes, Molecular Biology, Analytical
--          Chemistry) plus Storage Containers, while preserving FORCE RLS,
--          lab isolation, and cryptographic e-signature immutability.
-- ============================================================================

DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    -- 1. Equipment & Resource Reservations
    'equipment',
    'equipment_reservations',
    'equipment_maintenance_records',
    'equipment_calibration_records',
    'equipment_usage_logs',
    'bookable_resources',
    'resource_reservation_series',
    'resource_reservations',
    -- 2. Scientific Datasets
    'scientific_datasets',
    'dataset_variables',
    'dataset_observations',
    'dataset_measurements',
    'dataset_revisions',
    'dataset_import_batches',
    'dataset_import_errors',
    -- 3. Quality Management
    'quality_events',
    'quality_event_status_history',
    'quality_risk_assessments',
    'quality_root_cause_analyses',
    'quality_capa_actions',
    'quality_capa_history',
    'quality_change_controls',
    'quality_change_control_history',
    'quality_internal_audits',
    'quality_audit_findings',
    'controlled_documents',
    'controlled_document_versions',
    'quality_notifications',
    'quality_report_exports',
    -- 4. Plant Materials & Media Recipes
    'plant_materials',
    'plant_material_samples',
    'plant_material_relationships',
    'seed_lots',
    'seed_lot_movements',
    'plant_explants',
    'in_vitro_cultures',
    'subculture_events',
    'plant_regenerations',
    'synthetic_seed_batches',
    'synthetic_seed_tests',
    'material_storage_records',
    'material_storage_movements',
    'plant_ploidy_verifications',
    'plant_material_experiments',
    'plant_material_dataset_links',
    'plant_material_equipment_links',
    'media_recipes',
    'media_recipe_ingredients',
    'media_batches',
    'media_batch_stock_usages',
    -- 5. Molecular Biology
    'molecular_primers',
    'molecular_plasmids',
    'molecular_constructs',
    'molecular_entity_links',
    -- 6. Analytical Chemistry
    'analytical_methods',
    'analytical_sample_preparations',
    'analytical_calibrations',
    'analytical_runs',
    'analytical_results',
    'analytical_qc_records',
    -- 7. Storage Containers & Plate Maps
    'storage_containers',
    'storage_slot_assignments'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_admin_delete_policy', v_table);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I
         FOR DELETE TO lims_app
         USING (
           lab_id = (SELECT public.current_authenticated_lab_id())
           AND (SELECT public.app_is_active_member_of_current_lab())
           AND (SELECT public.app_current_user_lab_role()) = ''lab_admin''
         )',
      v_table || '_admin_delete_policy',
      v_table
    );
    EXECUTE format('GRANT DELETE ON TABLE public.%I TO lims_app', v_table);
  END LOOP;
END
$$;

-- Quality tables use a legacy FOR ALL lab_isolation_policy; add a RESTRICTIVE
-- FOR DELETE guard so only lab_admin can delete rows even with GRANT DELETE.
DO $$
DECLARE
  v_table text;
  v_quality_tables text[] := ARRAY[
    'quality_events',
    'quality_event_status_history',
    'quality_risk_assessments',
    'quality_root_cause_analyses',
    'quality_capa_actions',
    'quality_capa_history',
    'quality_change_controls',
    'quality_change_control_history',
    'quality_internal_audits',
    'quality_audit_findings',
    'controlled_documents',
    'controlled_document_versions',
    'quality_notifications',
    'quality_report_exports'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_quality_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_admin_delete_restrict_policy', v_table);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I
         AS RESTRICTIVE
         FOR DELETE TO lims_app
         USING (
           lab_id = (SELECT public.current_authenticated_lab_id())
           AND (SELECT public.app_is_active_member_of_current_lab())
           AND (SELECT public.app_current_user_lab_role()) = ''lab_admin''
         )',
      v_table || '_admin_delete_restrict_policy',
      v_table
    );
  END LOOP;
END
$$;

-- ============================================================================
-- 1. Equipment immutability triggers: allow lab_admin DELETE during cleanup
--    while keeping UPDATE prohibited for all roles and DELETE prohibited for non-admins.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_prevent_maintenance_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_MAINTENANCE_RECORD: maintenance records cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;
ALTER FUNCTION public.fn_prevent_maintenance_mutation() OWNER TO lims_owner;

CREATE OR REPLACE FUNCTION public.fn_prevent_calibration_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_CALIBRATION_RECORD: calibration records cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;
ALTER FUNCTION public.fn_prevent_calibration_mutation() OWNER TO lims_owner;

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
    IF (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
      RETURN OLD;
    END IF;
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

-- ============================================================================
-- 2. Scientific Datasets triggers: allow lab_admin to reopen/unarchive to draft
--    and perform guarded permanent DELETE (including child cleanup).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_scientific_datasets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_is_lab_admin boolean;
BEGIN
  v_is_lab_admin := ((SELECT public.app_current_user_lab_role()) = 'lab_admin');

  IF TG_OP = 'DELETE' THEN
    IF v_is_lab_admin THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'DATASET_DELETE_NOT_ALLOWED: scientific_datasets cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('finalized', 'archived') THEN
    IF v_is_lab_admin AND NEW.status = 'draft' THEN
      NEW.finalized_at := NULL;
      NEW.archived_at := NULL;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'FINALIZED_DATASET_IMMUTABLE: dataset % has status % and cannot be modified',
      OLD.id, OLD.status
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'finalized' AND OLD.status <> 'finalized' THEN
    NEW.finalized_at := COALESCE(NEW.finalized_at, now());
  END IF;

  IF NEW.status = 'archived' AND OLD.status <> 'archived' THEN
    NEW.archived_at := COALESCE(NEW.archived_at, now());
  END IF;

  RETURN NEW;
END;
$$;
ALTER FUNCTION public.fn_scientific_datasets_guard() OWNER TO lims_owner;

CREATE OR REPLACE FUNCTION public.fn_dataset_child_immutability_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ds_id uuid;
  v_status varchar(24);
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;

  v_ds_id := COALESCE(NEW.dataset_id, OLD.dataset_id);
  SELECT status INTO v_status
  FROM public.scientific_datasets
  WHERE id = v_ds_id
  FOR SHARE;

  IF v_status IN ('finalized', 'archived') THEN
    RAISE EXCEPTION 'FINALIZED_DATASET_IMMUTABLE: child records of dataset % (%) cannot be modified',
      v_ds_id, v_status
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.fn_dataset_child_immutability_guard() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_dataset_child_immutability_guard() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_dataset_child_immutability_guard() TO lims_app;

CREATE OR REPLACE FUNCTION public.fn_prevent_y8_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_DATASET_AUDIT_RECORD: % cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;
ALTER FUNCTION public.fn_prevent_y8_audit_mutation() OWNER TO lims_owner;

-- ============================================================================
-- 3. Plant Materials & Media Recipes immutability triggers:
--    allow lab_admin DELETE during force-delete cleanup.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_prevent_y10_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_PLANT_HISTORY_RECORD: % records cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;
ALTER FUNCTION public.fn_prevent_y10_immutable_mutation() OWNER TO lims_owner;

CREATE OR REPLACE FUNCTION public.fn_media_batch_stock_usages_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_MEDIA_BATCH_STOCK_USAGE: Media batch stock usages cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;
ALTER FUNCTION public.fn_media_batch_stock_usages_immutable() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_media_batch_stock_usages_immutable() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_media_batch_stock_usages_immutable() TO lims_app;

-- ============================================================================
-- 4. Quality Management immutability trigger:
--    allow lab_admin DELETE of UNSIGNED records during cleanup; preserve
--    cryptographic e-signature immutability on controlled_document_versions.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_prevent_y11_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_has_signature boolean;
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    IF TG_TABLE_NAME = 'controlled_document_versions' THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.electronic_signatures es
        WHERE es.lab_id = OLD.lab_id
          AND es.entity_type = 'controlled_document_version'
          AND es.entity_id = OLD.id
      ) INTO v_has_signature;

      IF v_has_signature THEN
        RAISE EXCEPTION 'SIGNED_CONTROLLED_DOCUMENT_IMMUTABLE: Electronically signed document version cannot be deleted'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_TABLE_NAME = 'quality_root_cause_analyses' THEN
    IF TG_OP = 'UPDATE' AND OLD.status = 'in_progress' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_QUALITY_RECORD: Completed root cause analysis cannot be modified or deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'quality_internal_audits' THEN
    IF TG_OP = 'UPDATE' AND OLD.status IN ('planned', 'in_progress') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_QUALITY_RECORD: Completed internal audit cannot be modified or deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'controlled_document_versions' THEN
    IF TG_OP = 'UPDATE' AND OLD.status IN ('draft', 'under_review') THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND NEW.status IN ('effective', 'obsolete', 'archived')
       AND NEW.content_summary = OLD.content_summary
       AND COALESCE(NEW.file_reference, '') = COALESCE(OLD.file_reference, '') THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'effective' AND NEW.status IN ('obsolete', 'archived')
       AND NEW.content_summary = OLD.content_summary
       AND COALESCE(NEW.file_reference, '') = COALESCE(OLD.file_reference, '') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_CONTROLLED_DOCUMENT: Approved/effective document version content cannot be modified; create a new version'
      USING ERRCODE = '42501';
  END IF;

  RAISE EXCEPTION 'IMMUTABLE_QUALITY_RECORD: % records cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;
ALTER FUNCTION public.fn_prevent_y11_immutable_mutation() OWNER TO lims_owner;

-- ============================================================================
-- 5. Analytical Chemistry approved-result guard:
--    allow lab_admin to delete or reopen UNSIGNED approved results while
--    strictly blocking mutation/deletion of cryptographically e-signed results.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_guard_approved_analytical_result()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_is_lab_admin boolean;
  v_has_signature boolean;
BEGIN
  v_is_lab_admin := ((SELECT public.app_current_user_lab_role()) = 'lab_admin');

  IF TG_OP = 'DELETE' THEN
    IF OLD.approval_status = 'approved' THEN
      IF v_is_lab_admin THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.electronic_signatures es
          WHERE es.lab_id = OLD.lab_id
            AND (
              (es.entity_type = 'analytical_result' AND es.entity_id = OLD.id)
              OR (es.entity_type = 'coa_report' AND es.entity_id = OLD.run_id)
            )
        ) INTO v_has_signature;

        IF v_has_signature THEN
          RAISE EXCEPTION 'SIGNED_ANALYTICAL_RESULT_IMMUTABLE: electronically signed analytical results cannot be deleted.'
            USING ERRCODE = '42501';
        END IF;
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'APPROVED_RESULT_IMMUTABLE: approved analytical results cannot be deleted.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.approval_status = 'approved' THEN
    IF v_is_lab_admin AND NEW.approval_status = 'draft' THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.electronic_signatures es
        WHERE es.lab_id = OLD.lab_id
          AND (
            (es.entity_type = 'analytical_result' AND es.entity_id = OLD.id)
            OR (es.entity_type = 'coa_report' AND es.entity_id = OLD.run_id)
          )
      ) INTO v_has_signature;

      IF v_has_signature THEN
        RAISE EXCEPTION 'SIGNED_ANALYTICAL_RESULT_IMMUTABLE: electronically signed analytical results cannot be reopened.'
          USING ERRCODE = '42501';
      END IF;

      NEW.approved_by_user_id := NULL;
      NEW.approved_at := NULL;
      NEW.updated_at := now();
      RETURN NEW;
    END IF;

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
ALTER FUNCTION public.fn_guard_approved_analytical_result() OWNER TO lims_owner;
