-- ============================================================================
-- Migration: 043_add_admin_delete_policies_for_core_modules.sql
-- Purpose: Grant lab_admin-scoped DELETE RLS policies and least-privilege
--          DELETE table permissions for the 6 core modules (Projects,
--          Experiments, ELN, Samples, Workflows, Activities) and their child
--          tables while preserving FORCE RLS, lab isolation, and cryptographic
--          e-signature immutability.
-- ============================================================================

-- Helper block: create lab_admin-scoped FOR DELETE RLS policies and GRANT DELETE
-- on all core module tables and their owned child tables.
DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    -- 1. Projects
    'projects',
    'project_disciplines',
    -- 2. Experiments (+ groups, replicates, sample links, spatial layouts, observations)
    'experiments',
    'experiment_groups',
    'experiment_replicates',
    'experiment_samples',
    'experiment_spatial_layouts',
    'experiment_spatial_cells',
    'experiment_observations',
    -- 3. ELN (+ protocols)
    'eln_entries',
    'eln_entry_samples',
    'protocols',
    'protocol_versions',
    -- 4. Samples (+ lineage & activity links)
    'samples',
    'sample_relationships',
    'sample_activity_links',
    -- 5. Research Workflows (+ stages, links, history, scientific reports)
    'research_workflows',
    'research_workflow_stages',
    'research_workflow_links',
    'research_workflow_history',
    'scientific_reports',
    'scientific_report_versions',
    -- 6. Laboratory Activities (+ memberships, history, disciplines)
    'laboratory_activities',
    'laboratory_activity_memberships',
    'laboratory_activity_membership_history',
    'activity_disciplines'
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

-- ============================================================================
-- Allow lab_admin to reopen archived/cancelled laboratory activities via UPDATE
-- (regular users continue to be restricted by laboratory_activities_update_policy)
-- ============================================================================
DROP POLICY IF EXISTS laboratory_activities_admin_update_policy ON public.laboratory_activities;
CREATE POLICY laboratory_activities_admin_update_policy ON public.laboratory_activities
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

-- ============================================================================
-- Update ELN before-write trigger:
-- Preserve strict immutability for signed or non-admin finalized/archived entries,
-- while allowing lab_admin to unarchive or reopen UNSIGNED entries back to draft.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.eln_entries_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_target_status text;
  v_is_lab_admin boolean;
  v_has_signature boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_correction = true THEN
      SELECT e.status INTO v_target_status
      FROM public.eln_entries e
      WHERE e.id = NEW.corrects_entry_id
        AND e.lab_id = NEW.lab_id;

      IF v_target_status IS NULL THEN
        RAISE EXCEPTION 'CORRECTION_TARGET_NOT_FOUND'
          USING ERRCODE = '23503';
      END IF;

      IF v_target_status = 'draft' THEN
        RAISE EXCEPTION 'CORRECTION_TARGET_MUST_BE_FINALIZED'
          USING ERRCODE = '23514';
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

    v_is_lab_admin := ((SELECT public.app_current_user_lab_role()) = 'lab_admin');

    IF OLD.status = 'archived' THEN
      IF v_is_lab_admin AND NEW.status = 'draft' THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.electronic_signatures es
          WHERE es.lab_id = OLD.lab_id
            AND es.entity_type = 'eln_entry'
            AND es.entity_id = OLD.id
        ) INTO v_has_signature;

        IF v_has_signature THEN
          RAISE EXCEPTION 'SIGNED_ELN_ENTRY_IMMUTABLE'
            USING ERRCODE = '42501';
        END IF;

        NEW.finalized_at := NULL;
        NEW.finalized_by_user_id := NULL;
        NEW.archived_at := NULL;
        NEW.archived_by_user_id := NULL;
        NEW.archive_reason := NULL;
        NEW.updated_at := pg_catalog.clock_timestamp();
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'ARCHIVED_ELN_ENTRY_IMMUTABLE'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'finalized' THEN
      IF v_is_lab_admin AND NEW.status = 'draft' THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.electronic_signatures es
          WHERE es.lab_id = OLD.lab_id
            AND es.entity_type = 'eln_entry'
            AND es.entity_id = OLD.id
        ) INTO v_has_signature;

        IF v_has_signature THEN
          RAISE EXCEPTION 'SIGNED_ELN_ENTRY_IMMUTABLE'
            USING ERRCODE = '42501';
        END IF;

        NEW.finalized_at := NULL;
        NEW.finalized_by_user_id := NULL;
        NEW.archived_at := NULL;
        NEW.archived_by_user_id := NULL;
        NEW.archive_reason := NULL;
        NEW.updated_at := pg_catalog.clock_timestamp();
        RETURN NEW;
      END IF;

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

-- ============================================================================
-- Allow lab_admin cascading cleanup of workflow history & activity membership
-- history rows during force-delete transactions (UPDATE remains prohibited).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_workflow_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_WORKFLOW_HISTORY: % is append-only; UPDATE and DELETE are prohibited', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_workflow_history_mutation() OWNER TO lims_owner;

CREATE OR REPLACE FUNCTION public.prevent_activity_membership_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT public.app_current_user_lab_role()) = 'lab_admin' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_ACTIVITY_MEMBERSHIP_HISTORY: UPDATE and non-admin DELETE are prohibited'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_activity_membership_history_mutation() OWNER TO lims_owner;

DROP TRIGGER IF EXISTS trg_lam_history_immutable ON public.laboratory_activity_membership_history;
CREATE TRIGGER trg_lam_history_immutable
  BEFORE UPDATE OR DELETE ON public.laboratory_activity_membership_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_activity_membership_history_mutation();
