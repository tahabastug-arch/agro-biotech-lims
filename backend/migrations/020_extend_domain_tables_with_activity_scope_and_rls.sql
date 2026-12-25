-- ============================================================================
-- Migration: 020_extend_domain_tables_with_activity_scope_and_rls.sql
-- Purpose: Y20.3 — Laboratory Activity Context, Scope Enforcement & Complete RLS
--          - Extends domain tables with activity_id / scope_type
--          - Creates sample_activity_links (N:N) with FORCE RLS
--          - Deterministic backfill (project -> 'project', else 'legacy_unassigned')
--          - Unconditional legacy_unassigned INSERT prohibition & context triggers
--          - SECURITY DEFINER OWNER TO lims_owner parent RLS helper functions
--          - Full TO lims_app RLS policies across all modules (incl. 17 Plant
--            Materials tables, stored_files/versions, statistical_analyses/artifacts,
--            workflows/reports, quality_events, equipment/inventory refs)
-- ============================================================================

-- ============================================================================
-- 20.1 Schema Additions & Nullable Adjustments (Before Backfill)
-- ============================================================================

-- Experiments (008): project_id becomes nullable; activity_id & scope_type added
ALTER TABLE public.experiments
  ALTER COLUMN project_id DROP NOT NULL;

ALTER TABLE public.experiments
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

-- Samples (007): activity_id & scope_type added
ALTER TABLE public.samples
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

-- Sample-Activity N:N Links (020)
CREATE TABLE public.sample_activity_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  sample_id uuid NOT NULL,
  activity_id uuid NOT NULL,
  usage_role text NOT NULL DEFAULT 'referenced' CHECK (
    usage_role IN ('primary', 'referenced', 'derived_from', 'control')
  ),
  notes text CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 1000
  ),
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_sample_activity_links_pair UNIQUE (sample_id, activity_id),
  CONSTRAINT fk_sal_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_sal_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_sal_lab_activity ON public.sample_activity_links (lab_id, activity_id);
CREATE INDEX idx_sal_lab_sample ON public.sample_activity_links (lab_id, sample_id);

ALTER TABLE public.sample_activity_links OWNER TO lims_owner;
ALTER TABLE public.sample_activity_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sample_activity_links FORCE ROW LEVEL SECURITY;

CREATE POLICY sample_activity_links_owner_admin_policy ON public.sample_activity_links
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

-- Scientific Datasets (012)
ALTER TABLE public.scientific_datasets
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

-- Statistical Analyses (013)
ALTER TABLE public.statistical_analyses
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

-- Plant Materials (014)
ALTER TABLE public.plant_materials
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

-- Stored Files & Versions (017)
ALTER TABLE public.stored_files
  ADD COLUMN project_id uuid NULL,
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

ALTER TABLE public.stored_files
  ADD CONSTRAINT uq_stored_files_id_lab UNIQUE (id, lab_id);

-- Update stored_files.entity_type CHECK constraint to include 'laboratory_activity'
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
      'system', 'other'
    )
  );

ALTER TABLE public.stored_file_versions
  ADD CONSTRAINT fk_stored_file_versions_file_same_lab FOREIGN KEY (file_id, lab_id)
  REFERENCES public.stored_files(id, lab_id) ON DELETE RESTRICT;

-- Research Workflows & Scientific Reports (018)
ALTER TABLE public.research_workflows
  ALTER COLUMN project_id DROP NOT NULL;

ALTER TABLE public.research_workflows
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

ALTER TABLE public.scientific_reports
  ALTER COLUMN project_id DROP NOT NULL;

ALTER TABLE public.scientific_reports
  ADD COLUMN activity_id uuid NULL,
  ADD COLUMN scope_type text NULL;

-- Shared / Cross-cutting Tables (activity_id only, NO scope_type)
ALTER TABLE public.equipment_reservations
  ADD COLUMN activity_id uuid NULL;

ALTER TABLE public.equipment_usage_logs
  ADD COLUMN activity_id uuid NULL;

ALTER TABLE public.inventory_stock_movements
  ADD COLUMN activity_id uuid NULL;

ALTER TABLE public.quality_events
  ADD COLUMN activity_id uuid NULL;

-- ============================================================================
-- 20.2 Deterministic Backfill (as lims_owner, BEFORE Triggers)
-- ============================================================================

UPDATE public.experiments
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END;

UPDATE public.samples
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END;

UPDATE public.scientific_datasets d
SET
  project_id = COALESCE(d.project_id, e.project_id),
  activity_id = COALESCE(d.activity_id, e.activity_id),
  scope_type = CASE
    WHEN d.project_id IS NOT NULL THEN 'project'
    WHEN e.id IS NOT NULL THEN e.scope_type
    ELSE 'legacy_unassigned'
  END
FROM public.experiments e
WHERE d.experiment_id = e.id
  AND d.lab_id = e.lab_id;

UPDATE public.scientific_datasets
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END
WHERE scope_type IS NULL;

UPDATE public.statistical_analyses a
SET
  project_id = COALESCE(a.project_id, e.project_id, d.project_id),
  activity_id = COALESCE(a.activity_id, e.activity_id, d.activity_id),
  scope_type = CASE
    WHEN a.project_id IS NOT NULL THEN 'project'
    WHEN e.id IS NOT NULL THEN e.scope_type
    WHEN d.id IS NOT NULL THEN d.scope_type
    ELSE 'legacy_unassigned'
  END
FROM public.scientific_datasets d
LEFT JOIN public.experiments e ON false
WHERE a.dataset_id = d.id
  AND a.lab_id = d.lab_id
  AND a.experiment_id IS NULL;

UPDATE public.statistical_analyses a
SET
  project_id = COALESCE(a.project_id, e.project_id),
  activity_id = COALESCE(a.activity_id, e.activity_id),
  scope_type = CASE
    WHEN a.project_id IS NOT NULL THEN 'project'
    WHEN e.id IS NOT NULL THEN e.scope_type
    ELSE 'legacy_unassigned'
  END
FROM public.experiments e
WHERE a.experiment_id = e.id
  AND a.lab_id = e.lab_id
  AND a.scope_type IS NULL;

UPDATE public.statistical_analyses
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END
WHERE scope_type IS NULL;

UPDATE public.plant_materials
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END;

-- Stored files backfill from polymorphic entity_type / entity_id
UPDATE public.stored_files sf
SET project_id = p.id, scope_type = 'project'
FROM public.projects p
WHERE sf.entity_type = 'project' AND sf.entity_id = p.id AND sf.lab_id = p.lab_id;

UPDATE public.stored_files sf
SET project_id = e.project_id, activity_id = e.activity_id, scope_type = e.scope_type
FROM public.experiments e
WHERE sf.entity_type = 'experiment' AND sf.entity_id = e.id AND sf.lab_id = e.lab_id;

UPDATE public.stored_files sf
SET project_id = s.project_id, activity_id = s.activity_id, scope_type = s.scope_type
FROM public.samples s
WHERE sf.entity_type = 'sample' AND sf.entity_id = s.id AND sf.lab_id = s.lab_id;

UPDATE public.stored_files sf
SET project_id = pm.project_id, activity_id = pm.activity_id, scope_type = pm.scope_type
FROM public.plant_materials pm
WHERE sf.entity_type = 'plant_material' AND sf.entity_id = pm.id AND sf.lab_id = pm.lab_id;

UPDATE public.stored_files sf
SET project_id = sa.project_id, activity_id = sa.activity_id, scope_type = sa.scope_type
FROM public.statistical_analyses sa
WHERE sf.entity_type = 'analysis' AND sf.entity_id = sa.id AND sf.lab_id = sa.lab_id;

UPDATE public.stored_files sf
SET project_id = e.project_id, activity_id = e.activity_id, scope_type = e.scope_type
FROM public.eln_entries en
JOIN public.experiments e ON e.id = en.experiment_id AND e.lab_id = en.lab_id
WHERE sf.entity_type = 'eln_entry' AND sf.entity_id = en.id AND sf.lab_id = en.lab_id;

UPDATE public.stored_files sf
SET project_id = qe.project_id,
    scope_type = CASE WHEN qe.project_id IS NOT NULL THEN 'project' ELSE 'legacy_unassigned' END
FROM public.quality_events qe
WHERE sf.entity_type = 'quality_event' AND sf.entity_id = qe.id AND sf.lab_id = qe.lab_id;

UPDATE public.stored_files
SET scope_type = 'legacy_unassigned'
WHERE scope_type IS NULL;

UPDATE public.research_workflows
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END;

UPDATE public.scientific_reports
SET scope_type = CASE
  WHEN project_id IS NOT NULL THEN 'project'
  ELSE 'legacy_unassigned'
END;

-- ============================================================================
-- 20.3 NOT NULL, CHECK Constraints, Composite FKs & Indexes
-- ============================================================================

ALTER TABLE public.experiments ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.samples ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.scientific_datasets ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.statistical_analyses ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.plant_materials ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.stored_files ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.research_workflows ALTER COLUMN scope_type SET NOT NULL;
ALTER TABLE public.scientific_reports ALTER COLUMN scope_type SET NOT NULL;

-- Strict scope_type CHECKs (no lab_unassigned)
ALTER TABLE public.experiments
  ADD CONSTRAINT chk_experiments_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type = 'legacy_unassigned' AND project_id IS NULL AND activity_id IS NULL)
  );

ALTER TABLE public.statistical_analyses
  ADD CONSTRAINT chk_statistical_analyses_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type = 'legacy_unassigned' AND project_id IS NULL AND activity_id IS NULL)
  );

ALTER TABLE public.research_workflows
  ADD CONSTRAINT chk_research_workflows_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type = 'legacy_unassigned' AND project_id IS NULL AND activity_id IS NULL)
  );

ALTER TABLE public.scientific_reports
  ADD CONSTRAINT chk_scientific_reports_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type = 'legacy_unassigned' AND project_id IS NULL AND activity_id IS NULL)
  );

-- Lab-unassigned-capable scope_type CHECKs
ALTER TABLE public.samples
  ADD CONSTRAINT chk_samples_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type IN ('lab_unassigned', 'legacy_unassigned') AND project_id IS NULL AND activity_id IS NULL)
  );

ALTER TABLE public.scientific_datasets
  ADD CONSTRAINT chk_scientific_datasets_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type IN ('lab_unassigned', 'legacy_unassigned') AND project_id IS NULL AND activity_id IS NULL)
  );

ALTER TABLE public.plant_materials
  ADD CONSTRAINT chk_plant_materials_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type IN ('lab_unassigned', 'legacy_unassigned') AND project_id IS NULL AND activity_id IS NULL)
  );

ALTER TABLE public.stored_files
  ADD CONSTRAINT chk_stored_files_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_type = 'activity' AND activity_id IS NOT NULL)
    OR (scope_type IN ('lab_unassigned', 'legacy_unassigned') AND project_id IS NULL AND activity_id IS NULL)
  );

-- Composite Same-Lab Foreign Keys
ALTER TABLE public.experiments
  ADD CONSTRAINT fk_experiments_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.samples
  ADD CONSTRAINT fk_samples_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.scientific_datasets
  ADD CONSTRAINT fk_datasets_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.statistical_analyses
  ADD CONSTRAINT fk_analyses_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.plant_materials
  ADD CONSTRAINT fk_plant_materials_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.stored_files
  ADD CONSTRAINT fk_stored_files_project_same_lab FOREIGN KEY (project_id, lab_id)
  REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_stored_files_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.research_workflows
  ADD CONSTRAINT fk_research_workflows_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.scientific_reports
  ADD CONSTRAINT fk_scientific_reports_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.equipment_reservations
  ADD CONSTRAINT fk_reservations_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.equipment_usage_logs
  ADD CONSTRAINT fk_usage_logs_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.inventory_stock_movements
  ADD CONSTRAINT fk_stock_movements_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

ALTER TABLE public.quality_events
  ADD CONSTRAINT fk_qe_activity_same_lab FOREIGN KEY (activity_id, lab_id)
  REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT;

-- Indexes for activity_id and scope_type
CREATE INDEX idx_experiments_lab_activity ON public.experiments (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_experiments_lab_scope ON public.experiments (lab_id, scope_type);
CREATE INDEX idx_samples_lab_activity ON public.samples (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_samples_lab_scope ON public.samples (lab_id, scope_type);
CREATE INDEX idx_datasets_lab_activity ON public.scientific_datasets (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_analyses_lab_activity ON public.statistical_analyses (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_plant_materials_lab_activity ON public.plant_materials (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_stored_files_lab_activity ON public.stored_files (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_stored_files_lab_project ON public.stored_files (lab_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_workflows_lab_activity ON public.research_workflows (lab_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX idx_reports_lab_activity ON public.scientific_reports (lab_id, activity_id) WHERE activity_id IS NOT NULL;

-- ============================================================================
-- 20.4 Triggers: legacy_unassigned INSERT Ban & Context Consistency Guards
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_act_project_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.scope_type = 'legacy_unassigned' THEN
      RAISE EXCEPTION 'LEGACY_UNASSIGNED_INSERT_FORBIDDEN'
        USING ERRCODE = '23514';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.scope_type IS DISTINCT FROM 'legacy_unassigned'
       AND NEW.scope_type = 'legacy_unassigned'
    THEN
      RAISE EXCEPTION 'LEGACY_UNASSIGNED_TRANSITION_FORBIDDEN'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Verify activity_id <-> project_id consistency (prevents MATCH SIMPLE gaps)
  IF NEW.activity_id IS NOT NULL THEN
    SELECT a.project_id INTO v_act_project_id
    FROM public.laboratory_activities a
    WHERE a.id = NEW.activity_id
      AND a.lab_id = NEW.lab_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'ACTIVITY_NOT_FOUND_IN_LAB'
        USING ERRCODE = '23503';
    END IF;

    IF v_act_project_id IS NULL AND NEW.project_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACTIVITY_PROJECT_CONTEXT_MISMATCH'
        USING ERRCODE = '23514';
    END IF;

    IF v_act_project_id IS NOT NULL
       AND NEW.project_id IS NOT NULL
       AND NEW.project_id IS DISTINCT FROM v_act_project_id
    THEN
      RAISE EXCEPTION 'ACTIVITY_PROJECT_CONTEXT_MISMATCH'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert() TO lims_app;

CREATE TRIGGER trg_experiments_work_context
  BEFORE INSERT OR UPDATE ON public.experiments
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_samples_work_context
  BEFORE INSERT OR UPDATE ON public.samples
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_scientific_datasets_work_context
  BEFORE INSERT OR UPDATE ON public.scientific_datasets
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_statistical_analyses_work_context
  BEFORE INSERT OR UPDATE ON public.statistical_analyses
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_plant_materials_work_context
  BEFORE INSERT OR UPDATE ON public.plant_materials
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_stored_files_work_context
  BEFORE INSERT OR UPDATE ON public.stored_files
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_research_workflows_work_context
  BEFORE INSERT OR UPDATE ON public.research_workflows
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

CREATE TRIGGER trg_scientific_reports_work_context
  BEFORE INSERT OR UPDATE ON public.scientific_reports
  FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_work_context_and_forbid_legacy_insert();

-- Guard laboratory_activities.project_id changes against conflicting child rows (no auto-migration)
CREATE OR REPLACE FUNCTION public.fn_guard_activity_project_relink()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    IF EXISTS (
      SELECT 1 FROM public.experiments e
      WHERE e.lab_id = NEW.lab_id AND e.activity_id = NEW.id
        AND e.project_id IS NOT NULL AND e.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.samples s
      WHERE s.lab_id = NEW.lab_id AND s.activity_id = NEW.id
        AND s.project_id IS NOT NULL AND s.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.scientific_datasets d
      WHERE d.lab_id = NEW.lab_id AND d.activity_id = NEW.id
        AND d.project_id IS NOT NULL AND d.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.statistical_analyses sa
      WHERE sa.lab_id = NEW.lab_id AND sa.activity_id = NEW.id
        AND sa.project_id IS NOT NULL AND sa.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.plant_materials pm
      WHERE pm.lab_id = NEW.lab_id AND pm.activity_id = NEW.id
        AND pm.project_id IS NOT NULL AND pm.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.stored_files sf
      WHERE sf.lab_id = NEW.lab_id AND sf.activity_id = NEW.id
        AND sf.project_id IS NOT NULL AND sf.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.research_workflows rw
      WHERE rw.lab_id = NEW.lab_id AND rw.activity_id = NEW.id
        AND rw.project_id IS NOT NULL AND rw.project_id IS DISTINCT FROM NEW.project_id
    ) OR EXISTS (
      SELECT 1 FROM public.scientific_reports sr
      WHERE sr.lab_id = NEW.lab_id AND sr.activity_id = NEW.id
        AND sr.project_id IS NOT NULL AND sr.project_id IS DISTINCT FROM NEW.project_id
    ) THEN
      RAISE EXCEPTION 'ACTIVITY_HAS_CONFLICTING_PROJECT_RECORDS'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_guard_activity_project_relink() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_guard_activity_project_relink() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_guard_activity_project_relink() TO lims_app;

CREATE TRIGGER trg_laboratory_activities_guard_project_relink
  BEFORE UPDATE ON public.laboratory_activities
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_activity_project_relink();

-- Context consistency trigger for shared resource references (equipment, inventory, quality)
CREATE OR REPLACE FUNCTION public.fn_validate_associated_context_refs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_act_project_id uuid;
  v_exp_project_id uuid;
  v_exp_activity_id uuid;
  v_eln_exp_id uuid;
BEGIN
  IF NEW.activity_id IS NOT NULL THEN
    SELECT a.project_id INTO v_act_project_id
    FROM public.laboratory_activities a
    WHERE a.id = NEW.activity_id AND a.lab_id = NEW.lab_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CONTEXT_MISMATCH: activity not found in lab' USING ERRCODE = '23514';
    END IF;

    IF NEW.project_id IS NOT NULL AND v_act_project_id IS DISTINCT FROM NEW.project_id THEN
      RAISE EXCEPTION 'CONTEXT_MISMATCH: activity_id and project_id conflict' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.experiment_id IS NOT NULL THEN
    SELECT e.project_id, e.activity_id INTO v_exp_project_id, v_exp_activity_id
    FROM public.experiments e
    WHERE e.id = NEW.experiment_id AND e.lab_id = NEW.lab_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CONTEXT_MISMATCH: experiment not found in lab' USING ERRCODE = '23514';
    END IF;

    IF NEW.project_id IS NOT NULL AND v_exp_project_id IS NOT NULL AND NEW.project_id IS DISTINCT FROM v_exp_project_id THEN
      RAISE EXCEPTION 'CONTEXT_MISMATCH: experiment_id and project_id conflict' USING ERRCODE = '23514';
    END IF;

    IF NEW.activity_id IS NOT NULL AND v_exp_activity_id IS NOT NULL AND NEW.activity_id IS DISTINCT FROM v_exp_activity_id THEN
      RAISE EXCEPTION 'CONTEXT_MISMATCH: experiment_id and activity_id conflict' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_TABLE_NAME IN ('equipment_usage_logs', 'inventory_stock_movements', 'quality_events') THEN
    IF NEW.eln_entry_id IS NOT NULL THEN
      SELECT en.experiment_id INTO v_eln_exp_id
      FROM public.eln_entries en
      WHERE en.id = NEW.eln_entry_id AND en.lab_id = NEW.lab_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'CONTEXT_MISMATCH: eln_entry not found in lab' USING ERRCODE = '23514';
      END IF;

      IF NEW.experiment_id IS NOT NULL AND NEW.experiment_id IS DISTINCT FROM v_eln_exp_id THEN
        RAISE EXCEPTION 'CONTEXT_MISMATCH: eln_entry_id and experiment_id conflict' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_validate_associated_context_refs() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_validate_associated_context_refs() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_validate_associated_context_refs() TO lims_app;

CREATE TRIGGER trg_equipment_reservations_context_refs
  BEFORE INSERT OR UPDATE ON public.equipment_reservations
  FOR EACH ROW EXECUTE FUNCTION public.fn_validate_associated_context_refs();

CREATE TRIGGER trg_equipment_usage_logs_context_refs
  BEFORE INSERT OR UPDATE ON public.equipment_usage_logs
  FOR EACH ROW EXECUTE FUNCTION public.fn_validate_associated_context_refs();

CREATE TRIGGER trg_inventory_stock_movements_context_refs
  BEFORE INSERT OR UPDATE ON public.inventory_stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.fn_validate_associated_context_refs();

CREATE TRIGGER trg_quality_events_context_refs
  BEFORE INSERT OR UPDATE ON public.quality_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_validate_associated_context_refs();

-- Update 014 fn_prevent_plant_pedigree_cycle to SECURITY DEFINER OWNER TO lims_owner
ALTER FUNCTION public.fn_prevent_plant_pedigree_cycle() SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.fn_prevent_plant_pedigree_cycle() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_prevent_plant_pedigree_cycle() TO lims_app;

-- ============================================================================
-- 20.5 SECURITY DEFINER Helper Functions (OWNER TO lims_owner)
-- ============================================================================

-- Samples
CREATE OR REPLACE FUNCTION public.app_can_read_sample_via_activity_link(
  p_sample_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.sample_activity_links sal
    WHERE sal.sample_id = p_sample_id
      AND sal.lab_id = p_lab_id
      AND public.app_can_read_activity_in_current_lab(sal.activity_id, sal.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_read_sample_via_activity_link(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_sample_via_activity_link(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_sample_via_activity_link(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_sample_in_current_lab(
  p_sample_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.samples s
    WHERE s.id = p_sample_id
      AND s.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND (
        public.app_can_read_work_context_in_current_lab(s.project_id, s.activity_id, s.scope_type, s.lab_id)
        OR public.app_can_read_sample_via_activity_link(s.id, s.lab_id)
      )
  );
$$;

ALTER FUNCTION public.app_can_read_sample_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_sample_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_sample_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_sample_in_current_lab(
  p_sample_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.samples s
    WHERE s.id = p_sample_id
      AND s.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND s.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(s.project_id, s.activity_id, s.scope_type, s.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_sample_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_sample_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_sample_in_current_lab(uuid, uuid) TO lims_app;

-- Experiments (updated to work_context)
CREATE OR REPLACE FUNCTION public.app_can_read_experiment_in_current_lab(
  p_experiment_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.experiments e
    WHERE e.id = p_experiment_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_read_work_context_in_current_lab(e.project_id, e.activity_id, e.scope_type, e.lab_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.app_can_write_experiment_in_current_lab(
  p_experiment_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.experiments e
    WHERE e.id = p_experiment_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND e.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(e.project_id, e.activity_id, e.scope_type, e.lab_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.app_can_link_sample_to_experiment(
  p_experiment_id uuid,
  p_sample_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.experiments e
    JOIN public.samples s
      ON s.id = p_sample_id
     AND s.lab_id = e.lab_id
    WHERE e.id = p_experiment_id
      AND e.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND e.status <> 'archived'
      AND s.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(e.project_id, e.activity_id, e.scope_type, e.lab_id)
      AND public.app_can_read_sample_in_current_lab(s.id, s.lab_id)
      AND (
        s.project_id IS NULL
        OR e.project_id IS NULL
        OR s.project_id = e.project_id
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.app_can_link_sample_to_eln_entry(
  p_entry_id uuid,
  p_sample_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.eln_entries en
    JOIN public.experiments ex
      ON ex.id = en.experiment_id
     AND ex.lab_id = en.lab_id
    JOIN public.samples s
      ON s.id = p_sample_id
     AND s.lab_id = en.lab_id
    WHERE en.id = p_entry_id
      AND en.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND en.status = 'draft'
      AND ex.status <> 'archived'
      AND s.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(ex.project_id, ex.activity_id, ex.scope_type, ex.lab_id)
      AND public.app_can_read_sample_in_current_lab(s.id, s.lab_id)
      AND (
        s.project_id IS NULL
        OR ex.project_id IS NULL
        OR s.project_id = ex.project_id
      )
  );
$$;

-- Scientific Datasets
CREATE OR REPLACE FUNCTION public.app_can_read_dataset_in_current_lab(
  p_dataset_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.scientific_datasets d
    WHERE d.id = p_dataset_id
      AND d.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_read_work_context_in_current_lab(d.project_id, d.activity_id, d.scope_type, d.lab_id)
      AND (d.experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(d.experiment_id, d.lab_id))
      AND (d.eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(d.eln_entry_id, d.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_dataset_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_dataset_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_dataset_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_dataset_in_current_lab(
  p_dataset_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.scientific_datasets d
    WHERE d.id = p_dataset_id
      AND d.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_write_dataset_in_current_lab()
      AND d.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(d.project_id, d.activity_id, d.scope_type, d.lab_id)
      AND (d.experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(d.experiment_id, d.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_write_dataset_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_dataset_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_dataset_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_dataset_import_batch_in_current_lab(
  p_batch_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.dataset_import_batches b
    WHERE b.id = p_batch_id
      AND b.lab_id = p_lab_id
      AND public.app_can_read_dataset_in_current_lab(b.dataset_id, b.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_read_dataset_import_batch_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_dataset_import_batch_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_dataset_import_batch_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_dataset_import_batch_in_current_lab(
  p_batch_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.dataset_import_batches b
    WHERE b.id = p_batch_id
      AND b.lab_id = p_lab_id
      AND public.app_can_write_dataset_in_current_lab(b.dataset_id, b.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_dataset_import_batch_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_dataset_import_batch_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_dataset_import_batch_in_current_lab(uuid, uuid) TO lims_app;

-- Statistical Analyses (Düzeltme D)
CREATE OR REPLACE FUNCTION public.app_can_read_analysis_in_current_lab(
  p_analysis_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.statistical_analyses sa
    WHERE sa.id = p_analysis_id
      AND sa.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_read_work_context_in_current_lab(sa.project_id, sa.activity_id, sa.scope_type, sa.lab_id)
      AND public.app_can_read_dataset_in_current_lab(sa.dataset_id, sa.lab_id)
      AND (sa.experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(sa.experiment_id, sa.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_analysis_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_analysis_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_analysis_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_analysis_in_current_lab(
  p_analysis_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.statistical_analyses sa
    WHERE sa.id = p_analysis_id
      AND sa.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND sa.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(sa.project_id, sa.activity_id, sa.scope_type, sa.lab_id)
      AND public.app_can_read_dataset_in_current_lab(sa.dataset_id, sa.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_analysis_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_analysis_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_analysis_in_current_lab(uuid, uuid) TO lims_app;

-- Stored Files (Düzeltme D)
CREATE OR REPLACE FUNCTION public.app_can_read_stored_file_in_current_lab(
  p_file_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.stored_files sf
    WHERE sf.id = p_file_id
      AND sf.lab_id = p_lab_id
      AND (
        public.app_is_platform_admin()
        OR (
          p_lab_id = public.current_authenticated_lab_id()
          AND public.app_can_read_work_context_in_current_lab(sf.project_id, sf.activity_id, sf.scope_type, sf.lab_id)
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_read_stored_file_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_stored_file_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_stored_file_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_stored_file_in_current_lab(
  p_file_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.stored_files sf
    WHERE sf.id = p_file_id
      AND sf.lab_id = p_lab_id
      AND sf.status = 'active'
      AND (
        public.app_is_platform_admin()
        OR (
          p_lab_id = public.current_authenticated_lab_id()
          AND public.app_can_write_work_context_in_current_lab(sf.project_id, sf.activity_id, sf.scope_type, sf.lab_id)
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_write_stored_file_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_stored_file_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_stored_file_in_current_lab(uuid, uuid) TO lims_app;

-- Workflows & Scientific Reports
CREATE OR REPLACE FUNCTION public.app_can_read_workflow_in_current_lab(
  p_workflow_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.research_workflows rw
    WHERE rw.id = p_workflow_id
      AND rw.lab_id = p_lab_id
      AND (
        public.app_is_platform_admin()
        OR (
          p_lab_id = public.current_authenticated_lab_id()
          AND public.app_can_read_work_context_in_current_lab(rw.project_id, rw.activity_id, rw.scope_type, rw.lab_id)
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_read_workflow_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_workflow_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_workflow_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_workflow_in_current_lab(
  p_workflow_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.research_workflows rw
    WHERE rw.id = p_workflow_id
      AND rw.lab_id = p_lab_id
      AND rw.status <> 'cancelled'
      AND (
        public.app_is_platform_admin()
        OR (
          p_lab_id = public.current_authenticated_lab_id()
          AND public.app_can_write_work_context_in_current_lab(rw.project_id, rw.activity_id, rw.scope_type, rw.lab_id)
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_write_workflow_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_workflow_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_workflow_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_report_in_current_lab(
  p_report_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.scientific_reports sr
    WHERE sr.id = p_report_id
      AND sr.lab_id = p_lab_id
      AND (
        public.app_is_platform_admin()
        OR (
          p_lab_id = public.current_authenticated_lab_id()
          AND public.app_can_read_work_context_in_current_lab(sr.project_id, sr.activity_id, sr.scope_type, sr.lab_id)
          AND public.app_can_read_analysis_in_current_lab(sr.analysis_id, sr.lab_id)
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_read_report_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_report_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_report_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_report_in_current_lab(
  p_report_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.scientific_reports sr
    WHERE sr.id = p_report_id
      AND sr.lab_id = p_lab_id
      AND (
        public.app_is_platform_admin()
        OR (
          p_lab_id = public.current_authenticated_lab_id()
          AND public.app_can_write_work_context_in_current_lab(sr.project_id, sr.activity_id, sr.scope_type, sr.lab_id)
          AND public.app_can_read_analysis_in_current_lab(sr.analysis_id, sr.lab_id)
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_write_report_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_report_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_report_in_current_lab(uuid, uuid) TO lims_app;

-- Associated context refs helper (equipment, inventory, quality)
CREATE OR REPLACE FUNCTION public.app_can_read_associated_refs_in_current_lab(
  p_lab_id uuid,
  p_project_id uuid,
  p_activity_id uuid,
  p_experiment_id uuid,
  p_eln_entry_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id() THEN false
    WHEN NOT public.app_is_active_member_of_current_lab() THEN false
    ELSE (
      (p_project_id IS NULL OR public.app_can_read_project_in_current_lab(p_project_id, p_lab_id))
      AND (p_activity_id IS NULL OR public.app_can_read_activity_in_current_lab(p_activity_id, p_lab_id))
      AND (p_experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(p_experiment_id, p_lab_id))
      AND (p_eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(p_eln_entry_id, p_lab_id))
    )
  END;
$$;

ALTER FUNCTION public.app_can_read_associated_refs_in_current_lab(uuid, uuid, uuid, uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_associated_refs_in_current_lab(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_associated_refs_in_current_lab(uuid, uuid, uuid, uuid, uuid) TO lims_app;

-- Quality Events helper
CREATE OR REPLACE FUNCTION public.app_can_read_quality_event_in_current_lab(
  p_qe_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.quality_events qe
    WHERE qe.id = p_qe_id
      AND qe.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND (
        public.app_current_user_lab_role() IN ('lab_admin', 'quality_manager', 'principal_investigator')
        OR (
          public.app_can_read_associated_refs_in_current_lab(qe.lab_id, qe.project_id, qe.activity_id, qe.experiment_id, qe.eln_entry_id)
          AND (qe.sample_id IS NULL OR public.app_can_read_sample_in_current_lab(qe.sample_id, qe.lab_id))
          AND (qe.dataset_id IS NULL OR public.app_can_read_dataset_in_current_lab(qe.dataset_id, qe.lab_id))
          AND (qe.analysis_id IS NULL OR public.app_can_read_analysis_in_current_lab(qe.analysis_id, qe.lab_id))
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_read_quality_event_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_quality_event_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_quality_event_in_current_lab(uuid, uuid) TO lims_app;

-- ============================================================================
-- 20.5b Plant Materials (014) Parent Helper Functions (SECURITY DEFINER)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_read_plant_material_in_current_lab(
  p_material_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.plant_materials pm
    WHERE pm.id = p_material_id
      AND pm.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_can_read_work_context_in_current_lab(pm.project_id, pm.activity_id, pm.scope_type, pm.lab_id)
      AND (pm.primary_sample_id IS NULL OR public.app_can_read_sample_in_current_lab(pm.primary_sample_id, pm.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_plant_material_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_plant_material_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_plant_material_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_plant_material_in_current_lab(
  p_material_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.plant_materials pm
    WHERE pm.id = p_material_id
      AND pm.lab_id = p_lab_id
      AND p_lab_id = public.current_authenticated_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND pm.status <> 'archived'
      AND public.app_can_write_work_context_in_current_lab(pm.project_id, pm.activity_id, pm.scope_type, pm.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_plant_material_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_plant_material_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_plant_material_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_seed_lot_in_current_lab(
  p_lot_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.seed_lots sl
    WHERE sl.id = p_lot_id AND sl.lab_id = p_lab_id
      AND public.app_can_read_plant_material_in_current_lab(sl.material_id, sl.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_read_seed_lot_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_seed_lot_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_seed_lot_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_seed_lot_in_current_lab(
  p_lot_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.seed_lots sl
    WHERE sl.id = p_lot_id AND sl.lab_id = p_lab_id
      AND sl.viability_status <> 'archived'
      AND public.app_can_write_plant_material_in_current_lab(sl.material_id, sl.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_seed_lot_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_seed_lot_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_seed_lot_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_explant_in_current_lab(
  p_explant_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.plant_explants ex
    WHERE ex.id = p_explant_id AND ex.lab_id = p_lab_id
      AND public.app_can_read_plant_material_in_current_lab(ex.material_id, ex.lab_id)
      AND (ex.seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(ex.seed_lot_id, ex.lab_id))
      AND (ex.sample_id IS NULL OR public.app_can_read_sample_in_current_lab(ex.sample_id, ex.lab_id))
      AND (ex.experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(ex.experiment_id, ex.lab_id))
      AND (ex.eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(ex.eln_entry_id, ex.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_explant_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_explant_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_explant_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_explant_in_current_lab(
  p_explant_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.plant_explants ex
    WHERE ex.id = p_explant_id AND ex.lab_id = p_lab_id
      AND public.app_can_write_plant_material_in_current_lab(ex.material_id, ex.lab_id)
      AND (ex.seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(ex.seed_lot_id, ex.lab_id))
      AND (ex.sample_id IS NULL OR public.app_can_read_sample_in_current_lab(ex.sample_id, ex.lab_id))
      AND (ex.experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(ex.experiment_id, ex.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_write_explant_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_explant_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_explant_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_culture_in_current_lab(
  p_culture_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.in_vitro_cultures c
    WHERE c.id = p_culture_id AND c.lab_id = p_lab_id
      AND public.app_can_read_plant_material_in_current_lab(c.material_id, c.lab_id)
      AND (c.explant_id IS NULL OR public.app_can_read_explant_in_current_lab(c.explant_id, c.lab_id))
      AND (c.experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(c.experiment_id, c.lab_id))
      AND (c.eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(c.eln_entry_id, c.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_culture_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_culture_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_culture_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_culture_in_current_lab(
  p_culture_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.in_vitro_cultures c
    WHERE c.id = p_culture_id AND c.lab_id = p_lab_id
      AND c.status <> 'archived'
      AND public.app_can_write_plant_material_in_current_lab(c.material_id, c.lab_id)
      AND (c.explant_id IS NULL OR public.app_can_write_explant_in_current_lab(c.explant_id, c.lab_id))
      AND (c.experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(c.experiment_id, c.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_write_culture_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_culture_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_culture_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_regeneration_in_current_lab(
  p_reg_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.plant_regenerations r
    WHERE r.id = p_reg_id AND r.lab_id = p_lab_id
      AND public.app_can_read_culture_in_current_lab(r.source_culture_id, r.lab_id)
      AND public.app_can_read_plant_material_in_current_lab(r.material_id, r.lab_id)
      AND (r.source_explant_id IS NULL OR public.app_can_read_explant_in_current_lab(r.source_explant_id, r.lab_id))
      AND (r.regenerant_material_id IS NULL OR public.app_can_read_plant_material_in_current_lab(r.regenerant_material_id, r.lab_id))
      AND (r.experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(r.experiment_id, r.lab_id))
      AND (r.eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(r.eln_entry_id, r.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_regeneration_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_regeneration_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_regeneration_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_regeneration_in_current_lab(
  p_reg_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.plant_regenerations r
    WHERE r.id = p_reg_id AND r.lab_id = p_lab_id
      AND public.app_can_write_culture_in_current_lab(r.source_culture_id, r.lab_id)
      AND public.app_can_write_plant_material_in_current_lab(r.material_id, r.lab_id)
      AND (r.source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(r.source_explant_id, r.lab_id))
      AND (r.regenerant_material_id IS NULL OR public.app_can_write_plant_material_in_current_lab(r.regenerant_material_id, r.lab_id))
      AND (r.experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(r.experiment_id, r.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_write_regeneration_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_regeneration_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_regeneration_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_syn_seed_batch_in_current_lab(
  p_batch_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.synthetic_seed_batches b
    WHERE b.id = p_batch_id AND b.lab_id = p_lab_id
      AND public.app_can_read_plant_material_in_current_lab(b.material_id, b.lab_id)
      AND (b.source_explant_id IS NULL OR public.app_can_read_explant_in_current_lab(b.source_explant_id, b.lab_id))
      AND (b.source_culture_id IS NULL OR public.app_can_read_culture_in_current_lab(b.source_culture_id, b.lab_id))
      AND (b.experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(b.experiment_id, b.lab_id))
      AND (b.eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(b.eln_entry_id, b.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_read_syn_seed_batch_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_syn_seed_batch_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_syn_seed_batch_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_syn_seed_batch_in_current_lab(
  p_batch_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.synthetic_seed_batches b
    WHERE b.id = p_batch_id AND b.lab_id = p_lab_id
      AND public.app_can_write_plant_material_in_current_lab(b.material_id, b.lab_id)
      AND (b.source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(b.source_explant_id, b.lab_id))
      AND (b.source_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(b.source_culture_id, b.lab_id))
      AND (b.experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(b.experiment_id, b.lab_id))
  );
$$;

ALTER FUNCTION public.app_can_write_syn_seed_batch_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_syn_seed_batch_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_syn_seed_batch_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_mat_storage_in_current_lab(
  p_storage_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.material_storage_records m
    WHERE m.id = p_storage_id AND m.lab_id = p_lab_id
      AND public.app_can_read_plant_material_in_current_lab(m.material_id, m.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_read_mat_storage_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_mat_storage_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_mat_storage_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_mat_storage_in_current_lab(
  p_storage_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.material_storage_records m
    WHERE m.id = p_storage_id AND m.lab_id = p_lab_id
      AND m.status <> 'archived'
      AND public.app_can_write_plant_material_in_current_lab(m.material_id, m.lab_id)
  );
$$;

ALTER FUNCTION public.app_can_write_mat_storage_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_mat_storage_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_mat_storage_in_current_lab(uuid, uuid) TO lims_app;

-- ============================================================================
-- 20.6 RLS Policy Updates (TO lims_app ONLY)
-- ============================================================================

-- 1. Experiments
DROP POLICY IF EXISTS experiments_select_policy ON public.experiments;
CREATE POLICY experiments_select_policy ON public.experiments
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  );

DROP POLICY IF EXISTS experiments_insert_policy ON public.experiments;
CREATE POLICY experiments_insert_policy ON public.experiments
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_is_active_member_of_lab(lead_researcher_id, lab_id)
  );

DROP POLICY IF EXISTS experiments_update_policy ON public.experiments;
CREATE POLICY experiments_update_policy ON public.experiments
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_is_active_member_of_lab(lead_researcher_id, lab_id)
  );

-- 2. Samples & Sample-Activity Links
DROP POLICY IF EXISTS samples_select_policy ON public.samples;
CREATE POLICY samples_select_policy ON public.samples
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND (
      public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
      OR public.app_can_read_sample_via_activity_link(id, lab_id)
    )
  );

DROP POLICY IF EXISTS samples_insert_policy ON public.samples;
CREATE POLICY samples_insert_policy ON public.samples
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_is_active_member_of_lab(responsible_researcher_id, lab_id)
  );

DROP POLICY IF EXISTS samples_update_policy ON public.samples;
CREATE POLICY samples_update_policy ON public.samples
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_is_active_member_of_lab(responsible_researcher_id, lab_id)
  );

CREATE POLICY sample_activity_links_select_policy ON public.sample_activity_links
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_sample_in_current_lab(sample_id, lab_id)
    AND public.app_can_read_activity_in_current_lab(activity_id, lab_id)
  );

CREATE POLICY sample_activity_links_insert_policy ON public.sample_activity_links
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND linked_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_read_sample_in_current_lab(sample_id, lab_id)
    AND public.app_can_write_activity_in_current_lab(activity_id, lab_id)
  );

CREATE POLICY sample_activity_links_delete_policy ON public.sample_activity_links
  FOR DELETE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_activity_in_current_lab(activity_id, lab_id)
  );

REVOKE ALL ON TABLE public.sample_activity_links FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, DELETE ON TABLE public.sample_activity_links TO lims_app;

-- 3. Scientific Datasets & 6 Child Tables (012)
DROP POLICY IF EXISTS scientific_datasets_select_policy ON public.scientific_datasets;
CREATE POLICY scientific_datasets_select_policy ON public.scientific_datasets
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );

DROP POLICY IF EXISTS scientific_datasets_insert_policy ON public.scientific_datasets;
CREATE POLICY scientific_datasets_insert_policy ON public.scientific_datasets
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_dataset_in_current_lab()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

DROP POLICY IF EXISTS scientific_datasets_update_policy ON public.scientific_datasets;
CREATE POLICY scientific_datasets_update_policy ON public.scientific_datasets
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_dataset_in_current_lab()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_dataset_in_current_lab()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

DROP POLICY IF EXISTS dataset_variables_select_policy ON public.dataset_variables;
CREATE POLICY dataset_variables_select_policy ON public.dataset_variables
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_variables_insert_policy ON public.dataset_variables;
CREATE POLICY dataset_variables_insert_policy ON public.dataset_variables
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND created_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_variables_update_policy ON public.dataset_variables;
CREATE POLICY dataset_variables_update_policy ON public.dataset_variables
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_observations_select_policy ON public.dataset_observations;
CREATE POLICY dataset_observations_select_policy ON public.dataset_observations
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_observations_insert_policy ON public.dataset_observations;
CREATE POLICY dataset_observations_insert_policy ON public.dataset_observations
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND observed_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_observations_update_policy ON public.dataset_observations;
CREATE POLICY dataset_observations_update_policy ON public.dataset_observations
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_measurements_select_policy ON public.dataset_measurements;
CREATE POLICY dataset_measurements_select_policy ON public.dataset_measurements
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_measurements_insert_policy ON public.dataset_measurements;
CREATE POLICY dataset_measurements_insert_policy ON public.dataset_measurements
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND measured_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_measurements_update_policy ON public.dataset_measurements;
CREATE POLICY dataset_measurements_update_policy ON public.dataset_measurements
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_revisions_select_policy ON public.dataset_revisions;
CREATE POLICY dataset_revisions_select_policy ON public.dataset_revisions
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_dataset_in_current_lab(new_dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_revisions_insert_policy ON public.dataset_revisions;
CREATE POLICY dataset_revisions_insert_policy ON public.dataset_revisions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND created_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_dataset_in_current_lab(new_dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_import_batches_select_policy ON public.dataset_import_batches;
CREATE POLICY dataset_import_batches_select_policy ON public.dataset_import_batches
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_import_batches_insert_policy ON public.dataset_import_batches;
CREATE POLICY dataset_import_batches_insert_policy ON public.dataset_import_batches
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND imported_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

DROP POLICY IF EXISTS dataset_import_errors_select_policy ON public.dataset_import_errors;
CREATE POLICY dataset_import_errors_select_policy ON public.dataset_import_errors
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_dataset_import_batch_in_current_lab(batch_id, lab_id));

DROP POLICY IF EXISTS dataset_import_errors_insert_policy ON public.dataset_import_errors;
CREATE POLICY dataset_import_errors_insert_policy ON public.dataset_import_errors
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_dataset_import_batch_in_current_lab(batch_id, lab_id));

-- 4. Statistical Analyses & 5 Child Tables (013 — Düzeltme D)
DROP POLICY IF EXISTS lab_isolation_policy ON public.statistical_analyses;
CREATE POLICY statistical_analyses_select_policy ON public.statistical_analyses
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id)
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
  );
CREATE POLICY statistical_analyses_insert_policy ON public.statistical_analyses
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id)
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );
CREATE POLICY statistical_analyses_update_policy ON public.statistical_analyses
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  );

DROP POLICY IF EXISTS lab_isolation_policy ON public.analysis_configurations;
CREATE POLICY analysis_configurations_select_policy ON public.analysis_configurations
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_configurations_insert_policy ON public.analysis_configurations
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND updated_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_configurations_update_policy ON public.analysis_configurations
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND updated_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));

DROP POLICY IF EXISTS lab_isolation_policy ON public.analysis_runs;
CREATE POLICY analysis_runs_select_policy ON public.analysis_runs
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_runs_insert_policy ON public.analysis_runs
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND executed_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_runs_update_policy ON public.analysis_runs
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));

DROP POLICY IF EXISTS lab_isolation_policy ON public.analysis_results;
CREATE POLICY analysis_results_select_policy ON public.analysis_results
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_results_insert_policy ON public.analysis_results
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));

DROP POLICY IF EXISTS lab_isolation_policy ON public.analysis_artifacts;
CREATE POLICY analysis_artifacts_select_policy ON public.analysis_artifacts
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_artifacts_insert_policy ON public.analysis_artifacts
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND created_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));

DROP POLICY IF EXISTS lab_isolation_policy ON public.analysis_execution_logs;
CREATE POLICY analysis_execution_logs_select_policy ON public.analysis_execution_logs
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id));
CREATE POLICY analysis_execution_logs_insert_policy ON public.analysis_execution_logs
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_analysis_in_current_lab(analysis_id, lab_id));

-- 5. Stored Files & Versions (017 — Düzeltme D)
DROP POLICY IF EXISTS stored_files_select_policy ON public.stored_files;
CREATE POLICY stored_files_select_policy ON public.stored_files
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  );

DROP POLICY IF EXISTS stored_files_insert_policy ON public.stored_files;
CREATE POLICY stored_files_insert_policy ON public.stored_files
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND uploaded_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  );

DROP POLICY IF EXISTS stored_files_update_policy ON public.stored_files;
CREATE POLICY stored_files_update_policy ON public.stored_files
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  );

DROP POLICY IF EXISTS stored_file_versions_select_policy ON public.stored_file_versions;
CREATE POLICY stored_file_versions_select_policy ON public.stored_file_versions
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_read_stored_file_in_current_lab(file_id, lab_id)
    )
  );

DROP POLICY IF EXISTS stored_file_versions_insert_policy ON public.stored_file_versions;
CREATE POLICY stored_file_versions_insert_policy ON public.stored_file_versions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND uploaded_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_stored_file_in_current_lab(file_id, lab_id)
  );

-- 6. Plant Materials (014 — All 17 Tables per Düzeltme C)
-- 6.1 plant_materials
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_materials;
CREATE POLICY plant_materials_select_policy ON public.plant_materials
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND (primary_sample_id IS NULL OR public.app_can_read_sample_in_current_lab(primary_sample_id, lab_id))
  );
CREATE POLICY plant_materials_insert_policy ON public.plant_materials
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND (primary_sample_id IS NULL OR public.app_can_read_sample_in_current_lab(primary_sample_id, lab_id))
  );
CREATE POLICY plant_materials_update_policy ON public.plant_materials
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND status <> 'archived'
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND (primary_sample_id IS NULL OR public.app_can_read_sample_in_current_lab(primary_sample_id, lab_id))
  );

-- 6.2 plant_material_samples
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_material_samples;
CREATE POLICY plant_material_samples_select_policy ON public.plant_material_samples
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id) AND public.app_can_read_sample_in_current_lab(sample_id, lab_id));
CREATE POLICY plant_material_samples_insert_policy ON public.plant_material_samples
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND linked_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id) AND public.app_can_write_sample_in_current_lab(sample_id, lab_id));

-- 6.3 plant_material_relationships
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_material_relationships;
CREATE POLICY plant_material_relationships_select_policy ON public.plant_material_relationships
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_plant_material_in_current_lab(source_material_id, lab_id)
    AND public.app_can_read_plant_material_in_current_lab(derived_material_id, lab_id)
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY plant_material_relationships_insert_policy ON public.plant_material_relationships
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_read_plant_material_in_current_lab(source_material_id, lab_id)
    AND public.app_can_write_plant_material_in_current_lab(derived_material_id, lab_id)
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.4 seed_lots
DROP POLICY IF EXISTS lab_isolation_policy ON public.seed_lots;
CREATE POLICY seed_lots_select_policy ON public.seed_lots
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id));
CREATE POLICY seed_lots_insert_policy ON public.seed_lots
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND created_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id));
CREATE POLICY seed_lots_update_policy ON public.seed_lots
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND viability_status <> 'archived' AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id));

-- 6.5 seed_lot_movements
DROP POLICY IF EXISTS lab_isolation_policy ON public.seed_lot_movements;
CREATE POLICY seed_lot_movements_select_policy ON public.seed_lot_movements
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id)
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
  );
CREATE POLICY seed_lot_movements_insert_policy ON public.seed_lot_movements
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_seed_lot_in_current_lab(seed_lot_id, lab_id)
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
    AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
  );

-- 6.6 plant_explants
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_explants;
CREATE POLICY plant_explants_select_policy ON public.plant_explants
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id)
    AND (seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id))
    AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY plant_explants_insert_policy ON public.plant_explants
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id))
    AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );
CREATE POLICY plant_explants_update_policy ON public.plant_explants
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id))
    AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id))
    AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.7 in_vitro_cultures
DROP POLICY IF EXISTS lab_isolation_policy ON public.in_vitro_cultures;
CREATE POLICY in_vitro_cultures_select_policy ON public.in_vitro_cultures
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id)
    AND (explant_id IS NULL OR public.app_can_read_explant_in_current_lab(explant_id, lab_id))
    AND (parent_culture_id IS NULL OR public.app_can_read_culture_in_current_lab(parent_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY in_vitro_cultures_insert_policy ON public.in_vitro_cultures
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (explant_id IS NULL OR public.app_can_write_explant_in_current_lab(explant_id, lab_id))
    AND (parent_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(parent_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );
CREATE POLICY in_vitro_cultures_update_policy ON public.in_vitro_cultures
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (explant_id IS NULL OR public.app_can_write_explant_in_current_lab(explant_id, lab_id))
    AND (parent_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(parent_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (explant_id IS NULL OR public.app_can_write_explant_in_current_lab(explant_id, lab_id))
    AND (parent_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(parent_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.8 subculture_events
DROP POLICY IF EXISTS lab_isolation_policy ON public.subculture_events;
CREATE POLICY subculture_events_select_policy ON public.subculture_events
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_culture_in_current_lab(previous_culture_id, lab_id)
    AND public.app_can_read_culture_in_current_lab(new_culture_id, lab_id)
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY subculture_events_insert_policy ON public.subculture_events
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_culture_in_current_lab(previous_culture_id, lab_id)
    AND public.app_can_write_culture_in_current_lab(new_culture_id, lab_id)
  );

-- 6.9 plant_regenerations
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_regenerations;
CREATE POLICY plant_regenerations_select_policy ON public.plant_regenerations
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_culture_in_current_lab(source_culture_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_read_explant_in_current_lab(source_explant_id, lab_id))
    AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id)
    AND (regenerant_material_id IS NULL OR public.app_can_read_plant_material_in_current_lab(regenerant_material_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY plant_regenerations_insert_policy ON public.plant_regenerations
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_culture_in_current_lab(source_culture_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(source_explant_id, lab_id))
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (regenerant_material_id IS NULL OR public.app_can_write_plant_material_in_current_lab(regenerant_material_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );
CREATE POLICY plant_regenerations_update_policy ON public.plant_regenerations
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_culture_in_current_lab(source_culture_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(source_explant_id, lab_id))
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (regenerant_material_id IS NULL OR public.app_can_write_plant_material_in_current_lab(regenerant_material_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_culture_in_current_lab(source_culture_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(source_explant_id, lab_id))
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (regenerant_material_id IS NULL OR public.app_can_write_plant_material_in_current_lab(regenerant_material_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.10 synthetic_seed_batches
DROP POLICY IF EXISTS lab_isolation_policy ON public.synthetic_seed_batches;
CREATE POLICY synthetic_seed_batches_select_policy ON public.synthetic_seed_batches
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_read_explant_in_current_lab(source_explant_id, lab_id))
    AND (source_culture_id IS NULL OR public.app_can_read_culture_in_current_lab(source_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY synthetic_seed_batches_insert_policy ON public.synthetic_seed_batches
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(source_explant_id, lab_id))
    AND (source_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(source_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );
CREATE POLICY synthetic_seed_batches_update_policy ON public.synthetic_seed_batches
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(source_explant_id, lab_id))
    AND (source_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(source_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (source_explant_id IS NULL OR public.app_can_write_explant_in_current_lab(source_explant_id, lab_id))
    AND (source_culture_id IS NULL OR public.app_can_write_culture_in_current_lab(source_culture_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.11 synthetic_seed_tests
DROP POLICY IF EXISTS lab_isolation_policy ON public.synthetic_seed_tests;
CREATE POLICY synthetic_seed_tests_select_policy ON public.synthetic_seed_tests
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_syn_seed_batch_in_current_lab(batch_id, lab_id)
    AND (converted_regeneration_id IS NULL OR public.app_can_read_regeneration_in_current_lab(converted_regeneration_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY synthetic_seed_tests_insert_policy ON public.synthetic_seed_tests
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_syn_seed_batch_in_current_lab(batch_id, lab_id)
    AND (converted_regeneration_id IS NULL OR public.app_can_write_regeneration_in_current_lab(converted_regeneration_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.12 material_storage_records
DROP POLICY IF EXISTS lab_isolation_policy ON public.material_storage_records;
CREATE POLICY material_storage_records_select_policy ON public.material_storage_records
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id));
CREATE POLICY material_storage_records_insert_policy ON public.material_storage_records
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND created_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id));
CREATE POLICY material_storage_records_update_policy ON public.material_storage_records
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id))
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id));

-- 6.13 material_storage_movements
DROP POLICY IF EXISTS lab_isolation_policy ON public.material_storage_movements;
CREATE POLICY material_storage_movements_select_policy ON public.material_storage_movements
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_mat_storage_in_current_lab(storage_record_id, lab_id));
CREATE POLICY material_storage_movements_insert_policy ON public.material_storage_movements
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND performed_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_mat_storage_in_current_lab(storage_record_id, lab_id));

-- 6.14 plant_ploidy_verifications
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_ploidy_verifications;
CREATE POLICY plant_ploidy_verifications_select_policy ON public.plant_ploidy_verifications
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id)
    AND (dataset_id IS NULL OR public.app_can_read_dataset_in_current_lab(dataset_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id))
    AND (eln_entry_id IS NULL OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id))
  );
CREATE POLICY plant_ploidy_verifications_insert_policy ON public.plant_ploidy_verifications
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND (dataset_id IS NULL OR public.app_can_read_dataset_in_current_lab(dataset_id, lab_id))
    AND (experiment_id IS NULL OR public.app_can_write_experiment_in_current_lab(experiment_id, lab_id))
  );

-- 6.15 plant_material_experiments
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_material_experiments;
CREATE POLICY plant_material_experiments_select_policy ON public.plant_material_experiments
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id)
    AND public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
    AND (seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id))
    AND (explant_id IS NULL OR public.app_can_read_explant_in_current_lab(explant_id, lab_id))
    AND (culture_id IS NULL OR public.app_can_read_culture_in_current_lab(culture_id, lab_id))
  );
CREATE POLICY plant_material_experiments_insert_policy ON public.plant_material_experiments
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND linked_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id)
    AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)
    AND (seed_lot_id IS NULL OR public.app_can_read_seed_lot_in_current_lab(seed_lot_id, lab_id))
    AND (explant_id IS NULL OR public.app_can_read_explant_in_current_lab(explant_id, lab_id))
    AND (culture_id IS NULL OR public.app_can_read_culture_in_current_lab(culture_id, lab_id))
  );

-- 6.16 plant_material_dataset_links
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_material_dataset_links;
CREATE POLICY plant_material_dataset_links_select_policy ON public.plant_material_dataset_links
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id) AND public.app_can_read_dataset_in_current_lab(dataset_id, lab_id));
CREATE POLICY plant_material_dataset_links_insert_policy ON public.plant_material_dataset_links
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND linked_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id) AND public.app_can_write_dataset_in_current_lab(dataset_id, lab_id));

-- 6.17 plant_material_equipment_links
DROP POLICY IF EXISTS lab_isolation_policy ON public.plant_material_equipment_links;
CREATE POLICY plant_material_equipment_links_select_policy ON public.plant_material_equipment_links
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_plant_material_in_current_lab(material_id, lab_id));
CREATE POLICY plant_material_equipment_links_insert_policy ON public.plant_material_equipment_links
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND linked_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_plant_material_in_current_lab(material_id, lab_id) AND public.app_can_write_equipment_in_current_lab());

-- 7. Workflows, Observations & Scientific Reports (018)
DROP POLICY IF EXISTS research_workflows_select_policy ON public.research_workflows;
CREATE POLICY research_workflows_select_policy ON public.research_workflows
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  );

DROP POLICY IF EXISTS research_workflows_insert_policy ON public.research_workflows;
CREATE POLICY research_workflows_insert_policy ON public.research_workflows
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
  );

DROP POLICY IF EXISTS research_workflows_update_policy ON public.research_workflows;
CREATE POLICY research_workflows_update_policy ON public.research_workflows
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  );

DROP POLICY IF EXISTS research_workflow_stages_select_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_select_policy ON public.research_workflow_stages
  FOR SELECT TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_workflow_in_current_lab(workflow_id, lab_id)));

DROP POLICY IF EXISTS research_workflow_stages_insert_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_insert_policy ON public.research_workflow_stages
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_workflow_in_current_lab(workflow_id, lab_id));

DROP POLICY IF EXISTS research_workflow_stages_update_policy ON public.research_workflow_stages;
CREATE POLICY research_workflow_stages_update_policy ON public.research_workflow_stages
  FOR UPDATE TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_workflow_in_current_lab(workflow_id, lab_id)))
  WITH CHECK (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_workflow_in_current_lab(workflow_id, lab_id)));

DROP POLICY IF EXISTS research_workflow_links_select_policy ON public.research_workflow_links;
CREATE POLICY research_workflow_links_select_policy ON public.research_workflow_links
  FOR SELECT TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_workflow_in_current_lab(workflow_id, lab_id)));

DROP POLICY IF EXISTS research_workflow_links_insert_policy ON public.research_workflow_links;
CREATE POLICY research_workflow_links_insert_policy ON public.research_workflow_links
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND linked_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_workflow_in_current_lab(workflow_id, lab_id));

DROP POLICY IF EXISTS research_workflow_history_select_policy ON public.research_workflow_history;
CREATE POLICY research_workflow_history_select_policy ON public.research_workflow_history
  FOR SELECT TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_workflow_in_current_lab(workflow_id, lab_id)));

DROP POLICY IF EXISTS research_workflow_history_insert_policy ON public.research_workflow_history;
CREATE POLICY research_workflow_history_insert_policy ON public.research_workflow_history
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND actor_user_id = public.current_authenticated_user_id() AND public.app_can_write_workflow_in_current_lab(workflow_id, lab_id));

DROP POLICY IF EXISTS experiment_observations_select_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_select_policy ON public.experiment_observations
  FOR SELECT TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)));

DROP POLICY IF EXISTS experiment_observations_insert_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_insert_policy ON public.experiment_observations
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND observed_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id));

DROP POLICY IF EXISTS experiment_observations_update_policy ON public.experiment_observations;
CREATE POLICY experiment_observations_update_policy ON public.experiment_observations
  FOR UPDATE TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)))
  WITH CHECK (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_write_experiment_in_current_lab(experiment_id, lab_id)));

DROP POLICY IF EXISTS scientific_reports_select_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_select_policy ON public.scientific_reports
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_read_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
      AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id)
    )
  );

DROP POLICY IF EXISTS scientific_reports_insert_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_insert_policy ON public.scientific_reports
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    AND public.app_can_read_analysis_in_current_lab(analysis_id, lab_id)
  );

DROP POLICY IF EXISTS scientific_reports_update_policy ON public.scientific_reports;
CREATE POLICY scientific_reports_update_policy ON public.scientific_reports
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_write_work_context_in_current_lab(project_id, activity_id, scope_type, lab_id)
    )
  );

DROP POLICY IF EXISTS scientific_report_versions_select_policy ON public.scientific_report_versions;
CREATE POLICY scientific_report_versions_select_policy ON public.scientific_report_versions
  FOR SELECT TO lims_app
  USING (public.app_is_platform_admin() OR (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_report_in_current_lab(report_id, lab_id)));

DROP POLICY IF EXISTS scientific_report_versions_insert_policy ON public.scientific_report_versions;
CREATE POLICY scientific_report_versions_insert_policy ON public.scientific_report_versions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND generated_by_user_id = public.current_authenticated_user_id() AND public.app_can_write_report_in_current_lab(report_id, lab_id));

-- 8. Quality Events & Child Tables (015)
DROP POLICY IF EXISTS lab_isolation_policy ON public.quality_events;
CREATE POLICY quality_events_select_policy ON public.quality_events
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND (
      public.app_current_user_lab_role() IN ('lab_admin', 'quality_manager', 'principal_investigator')
      OR (
        public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id)
        AND (sample_id IS NULL OR public.app_can_read_sample_in_current_lab(sample_id, lab_id))
        AND (dataset_id IS NULL OR public.app_can_read_dataset_in_current_lab(dataset_id, lab_id))
        AND (analysis_id IS NULL OR public.app_can_read_analysis_in_current_lab(analysis_id, lab_id))
      )
    )
  );
CREATE POLICY quality_events_insert_policy ON public.quality_events
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND reported_by_user_id = public.current_authenticated_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id)
  );
CREATE POLICY quality_events_update_policy ON public.quality_events
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(id, lab_id) AND public.app_current_user_lab_role() <> 'viewer')
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_current_user_lab_role() <> 'viewer' AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id));

DROP POLICY IF EXISTS lab_isolation_policy ON public.quality_event_status_history;
CREATE POLICY quality_event_status_history_select_policy ON public.quality_event_status_history
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id));
CREATE POLICY quality_event_status_history_insert_policy ON public.quality_event_status_history
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id) AND public.app_current_user_lab_role() <> 'viewer');

DROP POLICY IF EXISTS lab_isolation_policy ON public.quality_risk_assessments;
CREATE POLICY quality_risk_assessments_select_policy ON public.quality_risk_assessments
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id));
CREATE POLICY quality_risk_assessments_insert_policy ON public.quality_risk_assessments
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id) AND public.app_current_user_lab_role() <> 'viewer');

DROP POLICY IF EXISTS lab_isolation_policy ON public.quality_root_cause_analyses;
CREATE POLICY quality_root_cause_analyses_select_policy ON public.quality_root_cause_analyses
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id));
CREATE POLICY quality_root_cause_analyses_insert_policy ON public.quality_root_cause_analyses
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id) AND public.app_current_user_lab_role() <> 'viewer');

DROP POLICY IF EXISTS lab_isolation_policy ON public.quality_capa_actions;
CREATE POLICY quality_capa_actions_select_policy ON public.quality_capa_actions
  FOR SELECT TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND (quality_event_id IS NULL OR public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id)));
CREATE POLICY quality_capa_actions_insert_policy ON public.quality_capa_actions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND (quality_event_id IS NULL OR public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id)) AND public.app_current_user_lab_role() <> 'viewer');
CREATE POLICY quality_capa_actions_update_policy ON public.quality_capa_actions
  FOR UPDATE TO lims_app
  USING (lab_id = public.current_authenticated_lab_id() AND (quality_event_id IS NULL OR public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id)) AND public.app_current_user_lab_role() <> 'viewer')
  WITH CHECK (lab_id = public.current_authenticated_lab_id() AND (quality_event_id IS NULL OR public.app_can_read_quality_event_in_current_lab(quality_event_id, lab_id)) AND public.app_current_user_lab_role() <> 'viewer');

-- 9. Shared Resource INSERT/UPDATE Context Checks (Equipment & Inventory)
DROP POLICY IF EXISTS equipment_reservations_insert_policy ON public.equipment_reservations;
CREATE POLICY equipment_reservations_insert_policy ON public.equipment_reservations
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND reserved_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, NULL)
  );

DROP POLICY IF EXISTS equipment_reservations_update_policy ON public.equipment_reservations;
CREATE POLICY equipment_reservations_update_policy ON public.equipment_reservations
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, NULL)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, NULL)
  );

DROP POLICY IF EXISTS equipment_usage_logs_insert_policy ON public.equipment_usage_logs;
CREATE POLICY equipment_usage_logs_insert_policy ON public.equipment_usage_logs
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND user_id = public.current_authenticated_user_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id)
  );

DROP POLICY IF EXISTS equipment_usage_logs_update_policy ON public.equipment_usage_logs;
CREATE POLICY equipment_usage_logs_update_policy ON public.equipment_usage_logs
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_equipment_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id)
  );

DROP POLICY IF EXISTS inventory_stock_movements_insert_policy ON public.inventory_stock_movements;
CREATE POLICY inventory_stock_movements_insert_policy ON public.inventory_stock_movements
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_inventory_in_current_lab()
    AND public.app_can_read_associated_refs_in_current_lab(lab_id, project_id, activity_id, experiment_id, eln_entry_id)
  );

-- 10. Drop obsolete 3-arg work_context overloads if present
DROP FUNCTION IF EXISTS public.app_can_read_work_context_in_current_lab(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.app_can_write_work_context_in_current_lab(uuid, uuid, uuid);
