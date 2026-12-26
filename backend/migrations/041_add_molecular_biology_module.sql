-- ============================================================================
-- Migration: 041_add_molecular_biology_module.sql
-- Purpose: Phase 4B — Optional Molecular Biology Discipline Module:
--          1. Registers 'molecular_biology' (is_core = false) in
--             module_definitions, module_dependencies & compatibility registry
--          2. Extends stored_files.entity_type CHECK for molecular_plasmid
--             and molecular_construct
--          3. Domain tables with FORCE RLS + RESTRICTIVE module lifecycle guard:
--             - molecular_primers
--             - molecular_plasmids
--             - molecular_constructs
--             - molecular_entity_links (with same-lab polymorphic target guard)
-- ============================================================================

-- ============================================================================
-- 1. Register Optional `molecular_biology` Module (Non-Core, Off by Default)
-- ============================================================================

INSERT INTO public.module_definitions (
  module_key,
  display_name,
  description,
  current_version,
  minimum_platform_version,
  lifecycle_status,
  is_core
) VALUES (
  'molecular_biology',
  'Moleküler Biyoloji ve Genetik',
  'IUPAC primer kütüphanesi (GC%, Tm), plazmid/vektör yönetimi (FASTA/GenBank), genetik konstrüktler ve numune/deney/bitki materyali bağlantıları',
  '1.0.0',
  '1.0.0-rc.3',
  'active',
  false
)
ON CONFLICT (module_key) DO NOTHING;

INSERT INTO public.module_dependencies (module_key, depends_on_module_key, is_required) VALUES
  ('molecular_biology', 'core_samples', true),
  ('molecular_biology', 'core_experiments', true)
ON CONFLICT (module_key, depends_on_module_key) DO NOTHING;

INSERT INTO public.module_discipline_compatibility (module_key, discipline_key, is_recommended) VALUES
  ('molecular_biology', 'molecular_biology', true),
  ('molecular_biology', 'plant_biotech', false),
  ('molecular_biology', 'plant_breeding', false),
  ('molecular_biology', 'microbiology', false),
  ('molecular_biology', 'biochemistry', false)
ON CONFLICT (module_key, discipline_key) DO NOTHING;

-- ============================================================================
-- 2. Extend `stored_files.entity_type` CHECK Constraint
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
      'scheduled_report', 'molecular_plasmid', 'molecular_construct',
      'system', 'other'
    )
  );

-- ============================================================================
-- 3. Molecular Primers (`public.molecular_primers`)
-- ============================================================================

CREATE TABLE public.molecular_primers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 1 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 240
  ),
  sequence_5_to_3 text NOT NULL CHECK (
    pg_catalog.char_length(sequence_5_to_3) BETWEEN 1 AND 2000
    AND sequence_5_to_3 ~ '^[ACGTRYSWKMBDHVNU]+$'
  ),
  orientation text NOT NULL DEFAULT 'forward' CHECK (
    orientation IN ('forward', 'reverse', 'probe', 'sgrna', 'oligo')
  ),
  target_gene text NULL CHECK (
    target_gene IS NULL OR pg_catalog.char_length(target_gene) <= 160
  ),
  length_bp integer NOT NULL CHECK (length_bp > 0),
  gc_percent numeric(6, 2) NOT NULL CHECK (gc_percent >= 0 AND gc_percent <= 100),
  tm_celsius numeric(6, 2) NULL,
  modification_5 text NULL CHECK (
    modification_5 IS NULL OR pg_catalog.char_length(modification_5) <= 120
  ),
  modification_3 text NULL CHECK (
    modification_3 IS NULL OR pg_catalog.char_length(modification_3) <= 120
  ),
  concentration_um numeric(12, 4) NULL CHECK (
    concentration_um IS NULL OR concentration_um >= 0
  ),
  storage_location_id uuid NULL,
  inventory_lot_id uuid NULL,
  project_id uuid NULL,
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_molecular_primers_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_molecular_primers_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_molecular_primers_location_same_lab FOREIGN KEY (storage_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_primers_lot_same_lab FOREIGN KEY (inventory_lot_id, lab_id)
    REFERENCES public.inventory_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_primers_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_molecular_primers_lab_upper_code
  ON public.molecular_primers (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_molecular_primers_lab_orientation
  ON public.molecular_primers (lab_id, orientation, created_at DESC);

-- ============================================================================
-- 4. Molecular Plasmids (`public.molecular_plasmids`)
-- ============================================================================

CREATE TABLE public.molecular_plasmids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 1 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 240
  ),
  backbone text NULL CHECK (
    backbone IS NULL OR pg_catalog.char_length(backbone) <= 160
  ),
  vector_type text NOT NULL DEFAULT 'cloning' CHECK (
    vector_type IN ('cloning', 'expression', 'binary_agrobacterium', 'crispr_cas', 'viral', 'other')
  ),
  size_bp integer NULL CHECK (size_bp IS NULL OR size_bp > 0),
  resistance_markers text[] NOT NULL DEFAULT '{}'::text[],
  promoter text NULL CHECK (
    promoter IS NULL OR pg_catalog.char_length(promoter) <= 160
  ),
  insert_name text NULL CHECK (
    insert_name IS NULL OR pg_catalog.char_length(insert_name) <= 240
  ),
  host_strain text NULL CHECK (
    host_strain IS NULL OR pg_catalog.char_length(host_strain) <= 160
  ),
  sequence_text text NULL,
  sequence_format text NULL CHECK (
    sequence_format IS NULL OR sequence_format IN ('fasta', 'genbank', 'raw')
  ),
  sequence_file_id uuid NULL,
  is_circular boolean NOT NULL DEFAULT true,
  project_id uuid NULL,
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_molecular_plasmids_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_molecular_plasmids_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_molecular_plasmids_file_same_lab FOREIGN KEY (sequence_file_id, lab_id)
    REFERENCES public.stored_files(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_plasmids_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_molecular_plasmids_lab_upper_code
  ON public.molecular_plasmids (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_molecular_plasmids_lab_vector_type
  ON public.molecular_plasmids (lab_id, vector_type, created_at DESC);

-- ============================================================================
-- 5. Molecular Constructs (`public.molecular_constructs`)
-- ============================================================================

CREATE TABLE public.molecular_constructs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 1 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 240
  ),
  construct_type text NOT NULL DEFAULT 'pcr_amplicon' CHECK (
    construct_type IN (
      'crispr_edit',
      'overexpression',
      'rnai',
      'reporter',
      'pcr_amplicon',
      'marker_panel',
      'other'
    )
  ),
  plasmid_id uuid NULL,
  forward_primer_id uuid NULL,
  reverse_primer_id uuid NULL,
  target_species text NULL CHECK (
    target_species IS NULL OR pg_catalog.char_length(target_species) <= 160
  ),
  target_locus text NULL CHECK (
    target_locus IS NULL OR pg_catalog.char_length(target_locus) <= 160
  ),
  expected_amplicon_bp integer NULL CHECK (
    expected_amplicon_bp IS NULL OR expected_amplicon_bp > 0
  ),
  verification_status text NOT NULL DEFAULT 'designed' CHECK (
    verification_status IN ('designed', 'cloned', 'sequenced', 'validated', 'retired')
  ),
  sequence_file_id uuid NULL,
  project_id uuid NULL,
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_molecular_constructs_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_molecular_constructs_lab_code UNIQUE (lab_id, code),
  CONSTRAINT fk_molecular_constructs_plasmid_same_lab FOREIGN KEY (plasmid_id, lab_id)
    REFERENCES public.molecular_plasmids(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_constructs_fwd_primer_same_lab FOREIGN KEY (forward_primer_id, lab_id)
    REFERENCES public.molecular_primers(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_constructs_rev_primer_same_lab FOREIGN KEY (reverse_primer_id, lab_id)
    REFERENCES public.molecular_primers(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_constructs_file_same_lab FOREIGN KEY (sequence_file_id, lab_id)
    REFERENCES public.stored_files(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_molecular_constructs_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_molecular_constructs_lab_upper_code
  ON public.molecular_constructs (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_molecular_constructs_lab_status
  ON public.molecular_constructs (lab_id, verification_status, construct_type, created_at DESC);

-- ============================================================================
-- 6. Molecular Entity Links (`public.molecular_entity_links`)
-- ============================================================================

CREATE TABLE public.molecular_entity_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  construct_id uuid NOT NULL,
  target_type text NOT NULL CHECK (
    target_type IN ('plant_material', 'sample', 'experiment')
  ),
  target_id uuid NOT NULL,
  link_role text NOT NULL DEFAULT 'genotyping' CHECK (
    link_role IN ('transformation', 'genotyping', 'qpcr_assay', 'validation')
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 2000
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_molecular_entity_links_unique UNIQUE (construct_id, target_type, target_id, link_role),
  CONSTRAINT fk_molecular_entity_links_construct_same_lab FOREIGN KEY (construct_id, lab_id)
    REFERENCES public.molecular_constructs(id, lab_id) ON DELETE CASCADE
);

CREATE INDEX idx_molecular_entity_links_lab_construct
  ON public.molecular_entity_links (lab_id, construct_id, created_at DESC);

CREATE INDEX idx_molecular_entity_links_lab_target
  ON public.molecular_entity_links (lab_id, target_type, target_id);

-- ============================================================================
-- 7. Triggers: `updated_at` & Same-Lab Polymorphic Target Guard
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_molecular_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_molecular_set_updated_at() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_molecular_set_updated_at() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_molecular_set_updated_at() TO lims_app;

CREATE TRIGGER trg_molecular_primers_updated_at
  BEFORE UPDATE ON public.molecular_primers
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_molecular_set_updated_at();

CREATE TRIGGER trg_molecular_plasmids_updated_at
  BEFORE UPDATE ON public.molecular_plasmids
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_molecular_set_updated_at();

CREATE TRIGGER trg_molecular_constructs_updated_at
  BEFORE UPDATE ON public.molecular_constructs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_molecular_set_updated_at();

CREATE OR REPLACE FUNCTION public.fn_validate_molecular_entity_link_target()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_exists boolean := false;
BEGIN
  IF NEW.target_type = 'plant_material' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.plant_materials pm
      WHERE pm.id = NEW.target_id AND pm.lab_id = NEW.lab_id
    ) INTO v_exists;
  ELSIF NEW.target_type = 'sample' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.samples s
      WHERE s.id = NEW.target_id AND s.lab_id = NEW.lab_id
    ) INTO v_exists;
  ELSIF NEW.target_type = 'experiment' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.experiments e
      WHERE e.id = NEW.target_id AND e.lab_id = NEW.lab_id
    ) INTO v_exists;
  END IF;

  IF NOT v_exists THEN
    RAISE EXCEPTION 'MOLECULAR_LINK_TARGET_NOT_FOUND: % (%) not found in lab %',
      NEW.target_type, NEW.target_id, NEW.lab_id
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_validate_molecular_entity_link_target() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_validate_molecular_entity_link_target() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_validate_molecular_entity_link_target() TO lims_app;

CREATE TRIGGER trg_molecular_entity_links_target_guard
  BEFORE INSERT OR UPDATE ON public.molecular_entity_links
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_molecular_entity_link_target();

-- ============================================================================
-- 8. Row Level Security + Module Lifecycle Restrictive Policies + Grants
-- ============================================================================

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'molecular_primers',
    'molecular_plasmids',
    'molecular_constructs',
    'molecular_entity_links'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO lims_owner', tbl);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);

    EXECUTE format('DROP POLICY IF EXISTS owner_all_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY owner_all_policy ON public.%I FOR ALL TO lims_owner USING (true) WITH CHECK (true)',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS app_select_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY app_select_policy ON public.%I FOR SELECT TO lims_app USING (lab_id = (SELECT public.current_authenticated_lab_id()) AND (SELECT public.app_is_active_member_of_current_lab()))',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS app_insert_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY app_insert_policy ON public.%I FOR INSERT TO lims_app WITH CHECK (lab_id = (SELECT public.current_authenticated_lab_id()) AND created_by = (SELECT public.current_authenticated_user_id()) AND (SELECT public.app_is_active_member_of_current_lab()))',
      tbl
    );

    -- Module lifecycle RESTRICTIVE INSERT guard
    EXECUTE format('DROP POLICY IF EXISTS module_insert_guard_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY module_insert_guard_policy ON public.%I AS RESTRICTIVE FOR INSERT TO lims_app WITH CHECK (public.app_is_module_writable_in_current_lab(lab_id, ''molecular_biology''))',
      tbl
    );

    IF tbl <> 'molecular_entity_links' THEN
      EXECUTE format('DROP POLICY IF EXISTS app_update_policy ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY app_update_policy ON public.%I FOR UPDATE TO lims_app USING (lab_id = (SELECT public.current_authenticated_lab_id()) AND (SELECT public.app_is_active_member_of_current_lab())) WITH CHECK (lab_id = (SELECT public.current_authenticated_lab_id()) AND (SELECT public.app_is_active_member_of_current_lab()))',
        tbl
      );

      EXECUTE format('DROP POLICY IF EXISTS module_update_guard_policy ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY module_update_guard_policy ON public.%I AS RESTRICTIVE FOR UPDATE TO lims_app USING (public.app_is_module_writable_in_current_lab(lab_id, ''molecular_biology'')) WITH CHECK (public.app_is_module_writable_in_current_lab(lab_id, ''molecular_biology''))',
        tbl
      );

      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, lims_app', tbl);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO lims_app', tbl);
    ELSE
      EXECUTE format('DROP POLICY IF EXISTS app_delete_policy ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY app_delete_policy ON public.%I FOR DELETE TO lims_app USING (lab_id = (SELECT public.current_authenticated_lab_id()) AND (SELECT public.app_is_active_member_of_current_lab()))',
        tbl
      );

      EXECUTE format('DROP POLICY IF EXISTS module_delete_guard_policy ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY module_delete_guard_policy ON public.%I AS RESTRICTIVE FOR DELETE TO lims_app USING (public.app_is_module_writable_in_current_lab(lab_id, ''molecular_biology''))',
        tbl
      );

      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, lims_app', tbl);
      EXECUTE format('GRANT SELECT, INSERT, DELETE ON TABLE public.%I TO lims_app', tbl);
    END IF;
  END LOOP;
END $$;
