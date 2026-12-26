-- ============================================================================
-- Migration: 038_add_experiment_spatial_layouts.sql
-- Purpose: Phase 3B — Greenhouse Bench / Growth Chamber / Field Plot / Tissue
--          Culture Shelf 2D Spatial Layouts & Block-Plot-Pot Grid Cells
--          with RCBD/CRD randomization metadata, collision locks, bounds &
--          auto cell_label trigger, and strict session-bound FORCE RLS.
-- ============================================================================

-- Ensure experiment_groups and experiment_replicates expose composite (id, lab_id)
-- unique constraints for same-lab foreign keys from experiment_spatial_cells.
ALTER TABLE public.experiment_groups
  ADD CONSTRAINT uq_experiment_groups_id_lab UNIQUE (id, lab_id);

ALTER TABLE public.experiment_replicates
  ADD CONSTRAINT uq_experiment_replicates_id_lab UNIQUE (id, lab_id);

-- ============================================================================
-- 1. Experiment Spatial Layouts (`public.experiment_spatial_layouts`)
-- ============================================================================

CREATE TABLE public.experiment_spatial_layouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  experiment_id uuid NOT NULL,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 240
  ),
  environment_type text NOT NULL DEFAULT 'greenhouse_bench' CHECK (
    environment_type IN (
      'greenhouse_bench',
      'growth_chamber',
      'field_plot',
      'tissue_culture_shelf'
    )
  ),
  design_type text NOT NULL DEFAULT 'rcbd' CHECK (
    design_type IN (
      'rcbd',
      'crd',
      'split_plot',
      'latin_square',
      'custom'
    )
  ),
  rows integer NOT NULL CHECK (rows BETWEEN 1 AND 64),
  cols integer NOT NULL CHECK (cols BETWEEN 1 AND 64),
  block_count integer NOT NULL DEFAULT 1 CHECK (block_count BETWEEN 1 AND 64),
  location_id uuid NULL,
  randomization_seed text NULL CHECK (
    randomization_seed IS NULL OR pg_catalog.char_length(pg_catalog.btrim(randomization_seed)) <= 120
  ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(metadata) = 'object'
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_experiment_spatial_layouts_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_experiment_spatial_layouts_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_esl_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE CASCADE,
  CONSTRAINT fk_esl_location_same_lab FOREIGN KEY (location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_experiment_spatial_layouts_lab_upper_code
  ON public.experiment_spatial_layouts (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_esl_lab_experiment
  ON public.experiment_spatial_layouts (lab_id, experiment_id, created_at DESC);

CREATE INDEX idx_esl_lab_environment
  ON public.experiment_spatial_layouts (lab_id, environment_type);

-- ============================================================================
-- 2. Experiment Spatial Cells (`public.experiment_spatial_cells`)
-- ============================================================================

CREATE TABLE public.experiment_spatial_cells (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  layout_id uuid NOT NULL,
  row_index integer NOT NULL CHECK (row_index >= 1),
  col_index integer NOT NULL CHECK (col_index >= 1),
  cell_label text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(cell_label)) BETWEEN 1 AND 32
  ),
  block_number integer NULL CHECK (block_number IS NULL OR block_number >= 1),
  experiment_group_id uuid NULL,
  experiment_replicate_id uuid NULL,
  sample_id uuid NULL,
  plant_material_id uuid NULL,
  status text NOT NULL DEFAULT 'empty' CHECK (
    status IN ('empty', 'planted', 'active', 'harvested', 'lost')
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 2000
  ),
  updated_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_experiment_spatial_cells_position UNIQUE (layout_id, row_index, col_index),
  CONSTRAINT fk_esc_layout_same_lab FOREIGN KEY (layout_id, lab_id)
    REFERENCES public.experiment_spatial_layouts(id, lab_id) ON DELETE CASCADE,
  CONSTRAINT fk_esc_group_same_lab FOREIGN KEY (experiment_group_id, lab_id)
    REFERENCES public.experiment_groups(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_esc_replicate_same_lab FOREIGN KEY (experiment_replicate_id, lab_id)
    REFERENCES public.experiment_replicates(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_esc_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_esc_plant_material_same_lab FOREIGN KEY (plant_material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_esc_lab_layout_coords
  ON public.experiment_spatial_cells (lab_id, layout_id, row_index ASC, col_index ASC);

CREATE INDEX idx_esc_lab_group
  ON public.experiment_spatial_cells (lab_id, experiment_group_id)
  WHERE experiment_group_id IS NOT NULL;

CREATE INDEX idx_esc_lab_sample
  ON public.experiment_spatial_cells (lab_id, sample_id)
  WHERE sample_id IS NOT NULL;

CREATE INDEX idx_esc_lab_plant_material
  ON public.experiment_spatial_cells (lab_id, plant_material_id)
  WHERE plant_material_id IS NOT NULL;

-- ============================================================================
-- 3. Triggers: Immutability, Bounds Protection & Auto Cell Label Generation
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_experiment_spatial_layouts_before_write()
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
       OR NEW.experiment_id IS DISTINCT FROM OLD.experiment_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_SPATIAL_LAYOUT_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.rows < OLD.rows OR NEW.cols < OLD.cols THEN
      SELECT COALESCE(MAX(row_index), 0), COALESCE(MAX(col_index), 0)
        INTO v_max_row, v_max_col
        FROM public.experiment_spatial_cells
       WHERE layout_id = NEW.id;

      IF v_max_row > NEW.rows OR v_max_col > NEW.cols THEN
        RAISE EXCEPTION 'SPATIAL_LAYOUT_SHRINK_OCCUPIED_CELLS: Cannot shrink layout below existing cell coordinates'
          USING ERRCODE = '22003';
      END IF;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_experiment_spatial_layouts_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_experiment_spatial_layouts_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_experiment_spatial_layouts_before_write() TO lims_app;

CREATE TRIGGER trg_experiment_spatial_layouts_before_write
  BEFORE INSERT OR UPDATE ON public.experiment_spatial_layouts
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_experiment_spatial_layouts_before_write();

CREATE OR REPLACE FUNCTION public.fn_experiment_spatial_cells_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_rows integer;
  v_cols integer;
  v_experiment_id uuid;
  v_group_exp_id uuid;
  v_rep_exp_id uuid;
  v_rep_group_id uuid;
  v_row_alpha text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.layout_id IS DISTINCT FROM OLD.layout_id
    THEN
      RAISE EXCEPTION 'IMMUTABLE_SPATIAL_CELL_COLUMN'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT l.rows, l.cols, l.experiment_id
    INTO v_rows, v_cols, v_experiment_id
    FROM public.experiment_spatial_layouts l
   WHERE l.id = NEW.layout_id
     AND l.lab_id = NEW.lab_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SPATIAL_LAYOUT_NOT_FOUND'
      USING ERRCODE = '23503';
  END IF;

  IF NEW.row_index < 1 OR NEW.row_index > v_rows THEN
    RAISE EXCEPTION 'SPATIAL_CELL_ROW_OUT_OF_BOUNDS: Row % exceeds layout rows %', NEW.row_index, v_rows
      USING ERRCODE = '22003';
  END IF;

  IF NEW.col_index < 1 OR NEW.col_index > v_cols THEN
    RAISE EXCEPTION 'SPATIAL_CELL_COL_OUT_OF_BOUNDS: Col % exceeds layout cols %', NEW.col_index, v_cols
      USING ERRCODE = '22003';
  END IF;

  IF NEW.experiment_group_id IS NOT NULL THEN
    SELECT g.experiment_id
      INTO v_group_exp_id
      FROM public.experiment_groups g
     WHERE g.id = NEW.experiment_group_id
       AND g.lab_id = NEW.lab_id;

    IF NOT FOUND OR v_group_exp_id <> v_experiment_id THEN
      RAISE EXCEPTION 'SPATIAL_CELL_GROUP_EXPERIMENT_MISMATCH'
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF NEW.experiment_replicate_id IS NOT NULL THEN
    SELECT r.experiment_id, r.group_id
      INTO v_rep_exp_id, v_rep_group_id
      FROM public.experiment_replicates r
     WHERE r.id = NEW.experiment_replicate_id
       AND r.lab_id = NEW.lab_id;

    IF NOT FOUND OR v_rep_exp_id <> v_experiment_id THEN
      RAISE EXCEPTION 'SPATIAL_CELL_REPLICATE_EXPERIMENT_MISMATCH'
        USING ERRCODE = '23503';
    END IF;

    IF NEW.experiment_group_id IS NULL THEN
      NEW.experiment_group_id := v_rep_group_id;
    ELSIF NEW.experiment_group_id <> v_rep_group_id THEN
      RAISE EXCEPTION 'SPATIAL_CELL_REPLICATE_GROUP_MISMATCH'
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF NEW.cell_label IS NULL OR pg_catalog.btrim(NEW.cell_label) = '' THEN
    IF NEW.row_index <= 26 THEN
      v_row_alpha := chr(64 + NEW.row_index);
    ELSE
      v_row_alpha := chr(64 + ((NEW.row_index - 1) / 26)) || chr(65 + ((NEW.row_index - 1) % 26));
    END IF;
    NEW.cell_label := v_row_alpha || NEW.col_index::text;
  ELSE
    NEW.cell_label := pg_catalog.btrim(NEW.cell_label);
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_experiment_spatial_cells_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_experiment_spatial_cells_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_experiment_spatial_cells_before_write() TO lims_app;

CREATE TRIGGER trg_experiment_spatial_cells_before_write
  BEFORE INSERT OR UPDATE ON public.experiment_spatial_cells
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_experiment_spatial_cells_before_write();

-- ============================================================================
-- 4. Ownership, FORCE RLS Policies & Least-Privilege Grants
-- ============================================================================

ALTER TABLE public.experiment_spatial_layouts OWNER TO lims_owner;
ALTER TABLE public.experiment_spatial_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_spatial_layouts FORCE ROW LEVEL SECURITY;

CREATE POLICY experiment_spatial_layouts_owner_admin_policy ON public.experiment_spatial_layouts
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY experiment_spatial_layouts_select_policy ON public.experiment_spatial_layouts
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY experiment_spatial_layouts_insert_policy ON public.experiment_spatial_layouts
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

CREATE POLICY experiment_spatial_layouts_update_policy ON public.experiment_spatial_layouts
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

REVOKE ALL ON TABLE public.experiment_spatial_layouts FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.experiment_spatial_layouts TO lims_app;

ALTER TABLE public.experiment_spatial_cells OWNER TO lims_owner;
ALTER TABLE public.experiment_spatial_cells ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.experiment_spatial_cells FORCE ROW LEVEL SECURITY;

CREATE POLICY experiment_spatial_cells_owner_admin_policy ON public.experiment_spatial_cells
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY experiment_spatial_cells_select_policy ON public.experiment_spatial_cells
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY experiment_spatial_cells_insert_policy ON public.experiment_spatial_cells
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

CREATE POLICY experiment_spatial_cells_update_policy ON public.experiment_spatial_cells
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

REVOKE ALL ON TABLE public.experiment_spatial_cells FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.experiment_spatial_cells TO lims_app;
