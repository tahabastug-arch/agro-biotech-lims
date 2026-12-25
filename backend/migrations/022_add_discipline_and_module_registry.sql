-- ============================================================================
-- Migration 022: Discipline & Module Registry, Module Lifecycle & Guards
-- ============================================================================
-- Implements Y21.1 per docs/Y21_1_MIGRATION_022_IMPLEMENTATION_SPEC.md:
--   1. System catalogs (read-only for lims_app):
--      - discipline_definitions
--      - module_definitions
--      - module_dependencies (DAG with advisory-locked cycle guard)
--      - module_discipline_compatibility
--   2. Lab / Project / Activity scoped registries:
--      - lab_disciplines
--      - project_disciplines
--      - activity_disciplines (single-direction sync -> laboratory_activities.discipline_key)
--      - lab_enabled_modules (6-state lifecycle; absent row = 'uninitialized')
--   3. New-lab trigger: auto-enables ONLY is_core = true modules.
--   4. SECURITY DEFINER management functions & app_is_module_writable_in_current_lab.
--   5. Restrictive INSERT/UPDATE RLS policies on 17 plant_materials tables.
--   6. Safe, idempotent backfill for pre-022 labs and activities.
-- ============================================================================

-- ============================================================================
-- 22.1 System Catalog Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.discipline_definitions (
  discipline_key text PRIMARY KEY CHECK (discipline_key ~ '^[a-z0-9_]{2,64}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 2 AND 120),
  category text NOT NULL CHECK (
    category IN (
      'biology', 'biotechnology', 'chemistry', 'environmental',
      'food_veterinary', 'physical_materials', 'general'
    )
  ),
  description text NOT NULL DEFAULT '',
  is_system boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.module_definitions (
  module_key text PRIMARY KEY CHECK (module_key ~ '^[a-z0-9_]{2,64}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '',
  current_version text NOT NULL CHECK (current_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.]+)?$'),
  minimum_platform_version text NOT NULL CHECK (minimum_platform_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.]+)?$'),
  lifecycle_status text NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active', 'deprecated', 'retired')),
  default_settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(default_settings) = 'object'),
  is_core boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.module_dependencies (
  module_key text NOT NULL REFERENCES public.module_definitions(module_key) ON DELETE RESTRICT,
  depends_on_module_key text NOT NULL REFERENCES public.module_definitions(module_key) ON DELETE RESTRICT,
  is_required boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module_key, depends_on_module_key),
  CONSTRAINT chk_md_no_self_dep CHECK (module_key <> depends_on_module_key)
);

CREATE TABLE IF NOT EXISTS public.module_discipline_compatibility (
  module_key text NOT NULL REFERENCES public.module_definitions(module_key) ON DELETE RESTRICT,
  discipline_key text NOT NULL REFERENCES public.discipline_definitions(discipline_key) ON DELETE RESTRICT,
  is_recommended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module_key, discipline_key)
);

CREATE INDEX IF NOT EXISTS idx_mdc_discipline_key
  ON public.module_discipline_compatibility (discipline_key, module_key);

-- ============================================================================
-- 22.2 Lab / Project / Activity Scoped Registry Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.lab_disciplines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  discipline_key text NOT NULL REFERENCES public.discipline_definitions(discipline_key) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT true,
  activated_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  activated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  deactivated_at timestamptz NULL,
  UNIQUE (lab_id, discipline_key)
);

CREATE INDEX IF NOT EXISTS idx_lab_disciplines_active
  ON public.lab_disciplines (lab_id, discipline_key)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS public.project_disciplines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  discipline_key text NOT NULL REFERENCES public.discipline_definitions(discipline_key) ON DELETE RESTRICT,
  is_primary boolean NOT NULL DEFAULT false,
  assigned_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT fk_pd_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  UNIQUE (project_id, discipline_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_primary_discipline
  ON public.project_disciplines (project_id)
  WHERE is_primary = true;

CREATE TABLE IF NOT EXISTS public.activity_disciplines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  discipline_key text NOT NULL REFERENCES public.discipline_definitions(discipline_key) ON DELETE RESTRICT,
  is_primary boolean NOT NULL DEFAULT false,
  assigned_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT fk_ad_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT,
  UNIQUE (activity_id, discipline_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_activity_primary_discipline
  ON public.activity_disciplines (activity_id)
  WHERE is_primary = true;

CREATE TABLE IF NOT EXISTS public.lab_enabled_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  module_key text NOT NULL REFERENCES public.module_definitions(module_key) ON DELETE RESTRICT,
  lifecycle_status text NOT NULL CHECK (
    lifecycle_status IN (
      'uninitialized',
      'enabled',
      'disabled_readonly',
      'upgrade_required',
      'incompatible_version',
      'deprecated_readonly'
    )
  ),
  installed_version text NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(settings) = 'object'),
  enabled_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  enabled_at timestamptz NULL,
  disabled_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  disabled_at timestamptz NULL,
  disabled_reason text NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (lab_id, module_key)
);

CREATE INDEX IF NOT EXISTS idx_lab_enabled_modules_lookup
  ON public.lab_enabled_modules (lab_id, module_key, lifecycle_status);

-- ============================================================================
-- 22.3 Ownership, FORCE RLS & Policies (Zero TO PUBLIC, No Direct DML)
-- ============================================================================

ALTER TABLE public.discipline_definitions OWNER TO lims_owner;
ALTER TABLE public.module_definitions OWNER TO lims_owner;
ALTER TABLE public.module_dependencies OWNER TO lims_owner;
ALTER TABLE public.module_discipline_compatibility OWNER TO lims_owner;
ALTER TABLE public.lab_disciplines OWNER TO lims_owner;
ALTER TABLE public.project_disciplines OWNER TO lims_owner;
ALTER TABLE public.activity_disciplines OWNER TO lims_owner;
ALTER TABLE public.lab_enabled_modules OWNER TO lims_owner;

ALTER TABLE public.discipline_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discipline_definitions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.module_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.module_definitions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.module_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.module_dependencies FORCE ROW LEVEL SECURITY;
ALTER TABLE public.module_discipline_compatibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.module_discipline_compatibility FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lab_disciplines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_disciplines FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_disciplines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_disciplines FORCE ROW LEVEL SECURITY;
ALTER TABLE public.activity_disciplines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_disciplines FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lab_enabled_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_enabled_modules FORCE ROW LEVEL SECURITY;

-- Owner policies
DROP POLICY IF EXISTS discipline_definitions_owner_policy ON public.discipline_definitions;
CREATE POLICY discipline_definitions_owner_policy ON public.discipline_definitions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS module_definitions_owner_policy ON public.module_definitions;
CREATE POLICY module_definitions_owner_policy ON public.module_definitions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS module_dependencies_owner_policy ON public.module_dependencies;
CREATE POLICY module_dependencies_owner_policy ON public.module_dependencies FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS module_discipline_compatibility_owner_policy ON public.module_discipline_compatibility;
CREATE POLICY module_discipline_compatibility_owner_policy ON public.module_discipline_compatibility FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS lab_disciplines_owner_policy ON public.lab_disciplines;
CREATE POLICY lab_disciplines_owner_policy ON public.lab_disciplines FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS project_disciplines_owner_policy ON public.project_disciplines;
CREATE POLICY project_disciplines_owner_policy ON public.project_disciplines FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS activity_disciplines_owner_policy ON public.activity_disciplines;
CREATE POLICY activity_disciplines_owner_policy ON public.activity_disciplines FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS lab_enabled_modules_owner_policy ON public.lab_enabled_modules;
CREATE POLICY lab_enabled_modules_owner_policy ON public.lab_enabled_modules FOR ALL TO lims_owner USING (true) WITH CHECK (true);

-- App SELECT policies
DROP POLICY IF EXISTS discipline_definitions_app_select ON public.discipline_definitions;
CREATE POLICY discipline_definitions_app_select ON public.discipline_definitions
  FOR SELECT TO lims_app USING (public.current_authenticated_user_id() IS NOT NULL);

DROP POLICY IF EXISTS module_definitions_app_select ON public.module_definitions;
CREATE POLICY module_definitions_app_select ON public.module_definitions
  FOR SELECT TO lims_app USING (public.current_authenticated_user_id() IS NOT NULL);

DROP POLICY IF EXISTS module_dependencies_app_select ON public.module_dependencies;
CREATE POLICY module_dependencies_app_select ON public.module_dependencies
  FOR SELECT TO lims_app USING (public.current_authenticated_user_id() IS NOT NULL);

DROP POLICY IF EXISTS module_discipline_compatibility_app_select ON public.module_discipline_compatibility;
CREATE POLICY module_discipline_compatibility_app_select ON public.module_discipline_compatibility
  FOR SELECT TO lims_app USING (public.current_authenticated_user_id() IS NOT NULL);

DROP POLICY IF EXISTS lab_disciplines_app_select ON public.lab_disciplines;
CREATE POLICY lab_disciplines_app_select ON public.lab_disciplines
  FOR SELECT TO lims_app USING (lab_id = public.current_authenticated_lab_id());

DROP POLICY IF EXISTS project_disciplines_app_select ON public.project_disciplines;
CREATE POLICY project_disciplines_app_select ON public.project_disciplines
  FOR SELECT TO lims_app USING (public.app_can_read_project_in_current_lab(project_id, lab_id));

DROP POLICY IF EXISTS activity_disciplines_app_select ON public.activity_disciplines;
CREATE POLICY activity_disciplines_app_select ON public.activity_disciplines
  FOR SELECT TO lims_app USING (public.app_can_read_activity_in_current_lab(activity_id, lab_id));

DROP POLICY IF EXISTS lab_enabled_modules_app_select ON public.lab_enabled_modules;
CREATE POLICY lab_enabled_modules_app_select ON public.lab_enabled_modules
  FOR SELECT TO lims_app USING (lab_id = public.current_authenticated_lab_id());

-- Least-privilege grants (SELECT only for lims_app)
REVOKE ALL ON TABLE public.discipline_definitions FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.discipline_definitions TO lims_app;

REVOKE ALL ON TABLE public.module_definitions FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.module_definitions TO lims_app;

REVOKE ALL ON TABLE public.module_dependencies FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.module_dependencies TO lims_app;

REVOKE ALL ON TABLE public.module_discipline_compatibility FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.module_discipline_compatibility TO lims_app;

REVOKE ALL ON TABLE public.lab_disciplines FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.lab_disciplines TO lims_app;

REVOKE ALL ON TABLE public.project_disciplines FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.project_disciplines TO lims_app;

REVOKE ALL ON TABLE public.activity_disciplines FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.activity_disciplines TO lims_app;

REVOKE ALL ON TABLE public.lab_enabled_modules FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.lab_enabled_modules TO lims_app;

-- ============================================================================
-- 22.4 Integrity Triggers (Cycle Guard, Core Lifecycle Guard, New Lab Trigger)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_prevent_module_dependency_cycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_has_cycle boolean := false;
BEGIN
  -- Serialize all module_dependencies mutations to prevent concurrent A->B / B->A cycles
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('module_dependencies_graph_lock'));

  IF NEW.module_key = NEW.depends_on_module_key THEN
    RAISE EXCEPTION 'MODULE_DEPENDENCY_CYCLE' USING ERRCODE = '42501';
  END IF;

  WITH RECURSIVE walk AS (
    SELECT NEW.depends_on_module_key AS cur_key
    UNION
    SELECT md.depends_on_module_key
    FROM public.module_dependencies md
    JOIN walk w ON md.module_key = w.cur_key
    WHERE NOT (TG_OP = 'UPDATE' AND md.module_key = OLD.module_key AND md.depends_on_module_key = OLD.depends_on_module_key)
  )
  SELECT EXISTS (SELECT 1 FROM walk WHERE cur_key = NEW.module_key)
  INTO v_has_cycle;

  IF v_has_cycle THEN
    RAISE EXCEPTION 'MODULE_DEPENDENCY_CYCLE' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_prevent_module_dependency_cycle() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_prevent_module_dependency_cycle() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_prevent_module_dependency_cycle() TO lims_app;

DROP TRIGGER IF EXISTS trg_module_dependencies_cycle_guard ON public.module_dependencies;
CREATE TRIGGER trg_module_dependencies_cycle_guard
  BEFORE INSERT OR UPDATE ON public.module_dependencies
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_module_dependency_cycle();

CREATE OR REPLACE FUNCTION public.fn_guard_core_module_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_is_core boolean := false;
BEGIN
  SELECT is_core INTO v_is_core
  FROM public.module_definitions
  WHERE module_key = NEW.module_key;

  IF v_is_core AND NEW.lifecycle_status IN ('disabled_readonly', 'deprecated_readonly', 'uninitialized') THEN
    RAISE EXCEPTION 'CORE_MODULE_CANNOT_BE_DISABLED' USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_guard_core_module_lifecycle() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_guard_core_module_lifecycle() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_guard_core_module_lifecycle() TO lims_app;

DROP TRIGGER IF EXISTS trg_lab_enabled_modules_core_guard ON public.lab_enabled_modules;
CREATE TRIGGER trg_lab_enabled_modules_core_guard
  BEFORE INSERT OR UPDATE ON public.lab_enabled_modules
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_core_module_lifecycle();

CREATE OR REPLACE FUNCTION public.fn_initialize_new_lab_core_modules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  INSERT INTO public.lab_enabled_modules (
    lab_id, module_key, lifecycle_status, installed_version, enabled_at
  )
  SELECT
    NEW.id, md.module_key, 'enabled', md.current_version, pg_catalog.clock_timestamp()
  FROM public.module_definitions md
  WHERE md.is_core = true
  ON CONFLICT (lab_id, module_key) DO NOTHING;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_initialize_new_lab_core_modules() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_initialize_new_lab_core_modules() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_initialize_new_lab_core_modules() TO lims_app;

DROP TRIGGER IF EXISTS trg_labs_initialize_core_modules ON public.labs;
CREATE TRIGGER trg_labs_initialize_core_modules
  AFTER INSERT ON public.labs
  FOR EACH ROW EXECUTE FUNCTION public.fn_initialize_new_lab_core_modules();

-- ============================================================================
-- 22.5 Module Writability Helper & Restrictive RLS on 17 Plant Materials Tables
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_is_module_writable_in_current_lab(
  p_lab_id uuid,
  p_module_key text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    public.current_authenticated_user_id() IS NOT NULL
    AND p_lab_id IS NOT NULL
    AND p_lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND EXISTS (
      SELECT 1
      FROM public.lab_enabled_modules lem
      WHERE lem.lab_id = p_lab_id
        AND lem.module_key = p_module_key
        AND lem.lifecycle_status = 'enabled'
    );
$$;

ALTER FUNCTION public.app_is_module_writable_in_current_lab(uuid, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_is_module_writable_in_current_lab(uuid, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_is_module_writable_in_current_lab(uuid, text) TO lims_app;

DO $$
DECLARE
  v_tbl text;
  v_pm_tables text[] := ARRAY[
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
    'plant_material_equipment_links'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_pm_tables LOOP
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON public.%I', v_tbl || '_module_writable_insert', v_tbl);
    EXECUTE pg_catalog.format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT TO lims_app WITH CHECK (public.app_is_module_writable_in_current_lab(lab_id, ''plant_materials''))',
      v_tbl || '_module_writable_insert', v_tbl
    );

    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON public.%I', v_tbl || '_module_writable_update', v_tbl);
    EXECUTE pg_catalog.format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE TO lims_app USING (public.app_is_module_writable_in_current_lab(lab_id, ''plant_materials'')) WITH CHECK (public.app_is_module_writable_in_current_lab(lab_id, ''plant_materials''))',
      v_tbl || '_module_writable_update', v_tbl
    );
  END LOOP;
END;
$$;

-- ============================================================================
-- 22.6 SECURITY DEFINER Management Functions
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_set_lab_discipline(
  p_lab_id uuid,
  p_discipline_key text,
  p_is_active boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB' USING ERRCODE = '42501';
  END IF;

  IF NOT (v_actor.lab_role = 'lab_admin' OR public.app_is_platform_admin()) THEN
    RAISE EXCEPTION 'FORBIDDEN_LAB_ADMIN' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.discipline_definitions WHERE discipline_key = p_discipline_key AND is_active = true) THEN
    RAISE EXCEPTION 'DISCIPLINE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.lab_disciplines (
    lab_id, discipline_key, is_active, activated_by_user_id,
    activated_at, deactivated_at
  ) VALUES (
    p_lab_id, p_discipline_key, p_is_active, v_actor.user_id,
    pg_catalog.clock_timestamp(),
    CASE WHEN p_is_active THEN NULL ELSE pg_catalog.clock_timestamp() END
  )
  ON CONFLICT (lab_id, discipline_key) DO UPDATE
  SET is_active = EXCLUDED.is_active,
      deactivated_at = CASE WHEN EXCLUDED.is_active THEN NULL ELSE pg_catalog.clock_timestamp() END
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

ALTER FUNCTION public.admin_set_lab_discipline(uuid, text, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_set_lab_discipline(uuid, text, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_set_lab_discipline(uuid, text, boolean) TO lims_app;

CREATE OR REPLACE FUNCTION public.manage_project_disciplines(
  p_lab_id uuid,
  p_project_id uuid,
  p_action text,
  p_discipline_key text,
  p_is_primary boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_is_lead boolean := false;
  v_count int;
  v_was_primary boolean := false;
BEGIN
  IF p_action NOT IN ('add', 'remove', 'set_primary') THEN
    RAISE EXCEPTION 'INVALID_ACTION' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.projects WHERE id = p_project_id AND lab_id = p_lab_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.project_memberships
    WHERE project_id = p_project_id AND lab_id = p_lab_id AND user_id = v_actor.user_id AND project_role = 'project_lead'
  ) INTO v_is_lead;

  IF NOT (v_actor.lab_role IN ('lab_admin', 'principal_investigator') OR v_is_lead) THEN
    RAISE EXCEPTION 'FORBIDDEN_PROJECT_DISCIPLINE_MANAGE' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'add' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.lab_disciplines WHERE lab_id = p_lab_id AND discipline_key = p_discipline_key AND is_active = true
    ) THEN
      RAISE EXCEPTION 'DISCIPLINE_NOT_ACTIVE_IN_LAB' USING ERRCODE = '42501';
    END IF;

    SELECT count(*)::int INTO v_count FROM public.project_disciplines WHERE project_id = p_project_id;
    IF v_count = 0 OR p_is_primary THEN
      UPDATE public.project_disciplines SET is_primary = false WHERE project_id = p_project_id AND is_primary = true;
    END IF;

    INSERT INTO public.project_disciplines (project_id, lab_id, discipline_key, is_primary, assigned_by_user_id)
    VALUES (p_project_id, p_lab_id, p_discipline_key, (v_count = 0 OR p_is_primary), v_actor.user_id)
    ON CONFLICT (project_id, discipline_key) DO UPDATE
    SET is_primary = CASE WHEN p_is_primary THEN true ELSE public.project_disciplines.is_primary END;
  ELSIF p_action = 'set_primary' THEN
    IF NOT EXISTS (SELECT 1 FROM public.project_disciplines WHERE project_id = p_project_id AND discipline_key = p_discipline_key) THEN
      RAISE EXCEPTION 'PROJECT_DISCIPLINE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.project_disciplines SET is_primary = false WHERE project_id = p_project_id AND is_primary = true;
    UPDATE public.project_disciplines SET is_primary = true WHERE project_id = p_project_id AND discipline_key = p_discipline_key;
  ELSIF p_action = 'remove' THEN
    SELECT is_primary INTO v_was_primary
    FROM public.project_disciplines WHERE project_id = p_project_id AND discipline_key = p_discipline_key;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PROJECT_DISCIPLINE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    SELECT count(*)::int INTO v_count FROM public.project_disciplines WHERE project_id = p_project_id;
    IF v_was_primary AND v_count > 1 THEN
      RAISE EXCEPTION 'PRIMARY_DISCIPLINE_CANNOT_BE_DELETED_WHILE_OTHERS_EXIST' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.project_disciplines WHERE project_id = p_project_id AND discipline_key = p_discipline_key;
  END IF;
END;
$$;

ALTER FUNCTION public.manage_project_disciplines(uuid, uuid, text, text, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.manage_project_disciplines(uuid, uuid, text, text, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.manage_project_disciplines(uuid, uuid, text, text, boolean) TO lims_app;

CREATE OR REPLACE FUNCTION public.manage_activity_disciplines(
  p_lab_id uuid,
  p_activity_id uuid,
  p_action text,
  p_discipline_key text,
  p_is_primary boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_act record;
  v_count int;
  v_was_primary boolean := false;
BEGIN
  IF p_action NOT IN ('add', 'remove', 'set_primary') THEN
    RAISE EXCEPTION 'INVALID_ACTION' USING ERRCODE = '22023';
  END IF;

  -- Level 1
  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB' USING ERRCODE = '42501';
  END IF;

  -- Level 2 & 3 (lock project FOR SHARE, then activity FOR UPDATE to serialize concurrent sync)
  SELECT id, project_id INTO v_act FROM public.laboratory_activities WHERE id = p_activity_id AND lab_id = p_lab_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVITY_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_act.project_id IS NOT NULL THEN
    PERFORM 1 FROM public.projects WHERE id = v_act.project_id AND lab_id = p_lab_id FOR SHARE;
  END IF;

  PERFORM 1 FROM public.laboratory_activities WHERE id = p_activity_id AND lab_id = p_lab_id FOR UPDATE;

  IF NOT public.app_has_effective_permission(p_lab_id, 'activity.members.manage', v_act.project_id, p_activity_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_DISCIPLINE_MANAGE' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'add' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.lab_disciplines WHERE lab_id = p_lab_id AND discipline_key = p_discipline_key AND is_active = true
    ) THEN
      RAISE EXCEPTION 'DISCIPLINE_NOT_ACTIVE_IN_LAB' USING ERRCODE = '42501';
    END IF;

    SELECT count(*)::int INTO v_count FROM public.activity_disciplines WHERE activity_id = p_activity_id;
    IF v_count = 0 OR p_is_primary THEN
      UPDATE public.activity_disciplines SET is_primary = false WHERE activity_id = p_activity_id AND is_primary = true;
    END IF;

    INSERT INTO public.activity_disciplines (activity_id, lab_id, discipline_key, is_primary, assigned_by_user_id)
    VALUES (p_activity_id, p_lab_id, p_discipline_key, (v_count = 0 OR p_is_primary), v_actor.user_id)
    ON CONFLICT (activity_id, discipline_key) DO UPDATE
    SET is_primary = CASE WHEN p_is_primary THEN true ELSE public.activity_disciplines.is_primary END;

    IF v_count = 0 OR p_is_primary THEN
      UPDATE public.laboratory_activities SET discipline_key = p_discipline_key WHERE id = p_activity_id;
    END IF;
  ELSIF p_action = 'set_primary' THEN
    IF NOT EXISTS (SELECT 1 FROM public.activity_disciplines WHERE activity_id = p_activity_id AND discipline_key = p_discipline_key) THEN
      RAISE EXCEPTION 'ACTIVITY_DISCIPLINE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.activity_disciplines SET is_primary = false WHERE activity_id = p_activity_id AND is_primary = true;
    UPDATE public.activity_disciplines SET is_primary = true WHERE activity_id = p_activity_id AND discipline_key = p_discipline_key;
    UPDATE public.laboratory_activities SET discipline_key = p_discipline_key WHERE id = p_activity_id;
  ELSIF p_action = 'remove' THEN
    SELECT is_primary INTO v_was_primary
    FROM public.activity_disciplines WHERE activity_id = p_activity_id AND discipline_key = p_discipline_key;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ACTIVITY_DISCIPLINE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    SELECT count(*)::int INTO v_count FROM public.activity_disciplines WHERE activity_id = p_activity_id;
    IF v_was_primary AND v_count > 1 THEN
      RAISE EXCEPTION 'PRIMARY_DISCIPLINE_CANNOT_BE_DELETED_WHILE_OTHERS_EXIST' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.activity_disciplines WHERE activity_id = p_activity_id AND discipline_key = p_discipline_key;
    IF v_was_primary THEN
      UPDATE public.laboratory_activities SET discipline_key = NULL WHERE id = p_activity_id;
    END IF;
  END IF;
END;
$$;

ALTER FUNCTION public.manage_activity_disciplines(uuid, uuid, text, text, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.manage_activity_disciplines(uuid, uuid, text, text, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.manage_activity_disciplines(uuid, uuid, text, text, boolean) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_set_lab_module_lifecycle(
  p_lab_id uuid,
  p_module_key text,
  p_lifecycle_status text,
  p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_mod record;
  v_id uuid;
  v_has_compat boolean;
BEGIN
  IF p_lifecycle_status NOT IN (
    'enabled', 'disabled_readonly', 'upgrade_required', 'incompatible_version', 'deprecated_readonly'
  ) THEN
    RAISE EXCEPTION 'INVALID_MODULE_LIFECYCLE_STATUS' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB' USING ERRCODE = '42501';
  END IF;

  IF NOT (v_actor.lab_role = 'lab_admin' OR public.app_is_platform_admin()) THEN
    RAISE EXCEPTION 'FORBIDDEN_LAB_ADMIN' USING ERRCODE = '42501';
  END IF;

  SELECT module_key, current_version, is_core INTO v_mod
  FROM public.module_definitions WHERE module_key = p_module_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MODULE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  -- Serialize per-lab module lifecycle transitions
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('lab_mod:' || p_lab_id::text || ':' || p_module_key));

  IF p_lifecycle_status = 'enabled' THEN
    -- Verify required module dependencies are enabled in this lab
    IF EXISTS (
      SELECT 1
      FROM public.module_dependencies md
      WHERE md.module_key = p_module_key
        AND md.is_required = true
        AND NOT EXISTS (
          SELECT 1 FROM public.lab_enabled_modules lem
          WHERE lem.lab_id = p_lab_id
            AND lem.module_key = md.depends_on_module_key
            AND lem.lifecycle_status = 'enabled'
        )
    ) THEN
      RAISE EXCEPTION 'MISSING_MODULE_DEPENDENCY' USING ERRCODE = '42501';
    END IF;

    -- For non-core modules with discipline compatibility rules, require >=1 active compatible lab discipline
    IF NOT v_mod.is_core THEN
      SELECT EXISTS (
        SELECT 1 FROM public.module_discipline_compatibility WHERE module_key = p_module_key
      ) INTO v_has_compat;

      IF v_has_compat AND NOT EXISTS (
        SELECT 1
        FROM public.module_discipline_compatibility mdc
        JOIN public.lab_disciplines ld
          ON ld.discipline_key = mdc.discipline_key
         AND ld.lab_id = p_lab_id
         AND ld.is_active = true
        WHERE mdc.module_key = p_module_key
      ) THEN
        RAISE EXCEPTION 'MODULE_DISCIPLINE_INCOMPATIBLE' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF p_lifecycle_status IN ('disabled_readonly', 'deprecated_readonly', 'incompatible_version') THEN
    -- Prevent disabling/breaking a module that has active enabled dependents in this lab
    IF EXISTS (
      SELECT 1
      FROM public.module_dependencies md
      JOIN public.lab_enabled_modules lem
        ON lem.lab_id = p_lab_id
       AND lem.module_key = md.module_key
       AND lem.lifecycle_status = 'enabled'
      WHERE md.depends_on_module_key = p_module_key
        AND md.is_required = true
    ) THEN
      RAISE EXCEPTION 'MODULE_HAS_ACTIVE_DEPENDENTS' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.lab_enabled_modules (
    lab_id, module_key, lifecycle_status, installed_version,
    enabled_by_user_id, enabled_at, disabled_by_user_id, disabled_at, disabled_reason
  ) VALUES (
    p_lab_id, p_module_key, p_lifecycle_status, v_mod.current_version,
    CASE WHEN p_lifecycle_status = 'enabled' THEN v_actor.user_id ELSE NULL END,
    CASE WHEN p_lifecycle_status = 'enabled' THEN pg_catalog.clock_timestamp() ELSE NULL END,
    CASE WHEN p_lifecycle_status IN ('disabled_readonly', 'deprecated_readonly') THEN v_actor.user_id ELSE NULL END,
    CASE WHEN p_lifecycle_status IN ('disabled_readonly', 'deprecated_readonly') THEN pg_catalog.clock_timestamp() ELSE NULL END,
    p_reason
  )
  ON CONFLICT (lab_id, module_key) DO UPDATE
  SET lifecycle_status = EXCLUDED.lifecycle_status,
      installed_version = COALESCE(public.lab_enabled_modules.installed_version, EXCLUDED.installed_version),
      enabled_by_user_id = CASE WHEN EXCLUDED.lifecycle_status = 'enabled' THEN v_actor.user_id ELSE public.lab_enabled_modules.enabled_by_user_id END,
      enabled_at = CASE WHEN EXCLUDED.lifecycle_status = 'enabled' THEN pg_catalog.clock_timestamp() ELSE public.lab_enabled_modules.enabled_at END,
      disabled_by_user_id = CASE WHEN EXCLUDED.lifecycle_status IN ('disabled_readonly', 'deprecated_readonly') THEN v_actor.user_id ELSE NULL END,
      disabled_at = CASE WHEN EXCLUDED.lifecycle_status IN ('disabled_readonly', 'deprecated_readonly') THEN pg_catalog.clock_timestamp() ELSE NULL END,
      disabled_reason = CASE WHEN EXCLUDED.lifecycle_status IN ('disabled_readonly', 'deprecated_readonly') THEN p_reason ELSE NULL END
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

ALTER FUNCTION public.admin_set_lab_module_lifecycle(uuid, text, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_set_lab_module_lifecycle(uuid, text, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_set_lab_module_lifecycle(uuid, text, text, text) TO lims_app;

-- ============================================================================
-- 22.7 Catalog Seeds & Safe Idempotent Backfill
-- ============================================================================

INSERT INTO public.discipline_definitions (discipline_key, display_name, category, description, is_system, is_active) VALUES
  ('plant_biotech',        'Bitki Biyoteknolojisi',      'biotechnology',      'Bitki genetik kaynakları ve biyoteknoloji araştırmaları', true, true),
  ('plant_tissue_culture', 'Bitki Doku Kültürü',         'biotechnology',      'İn vitro kültür, eksplant, rejenerasyon ve sentetik tohum', true, true),
  ('plant_breeding',       'Bitki Genetiği ve Islahı',   'biology',            'Islah popülasyonları, fenotipleme ve germplazm yönetimi', true, true),
  ('molecular_biology',    'Moleküler Biyoloji ve Genetik','biology',          'PCR, qPCR, sekanslama ve genetik analizler', true, true),
  ('microbiology',         'Mikrobiyoloji',              'biology',            'Mikrobiyal kültür, izolasyon ve antimikrobiyal testler', true, true),
  ('biochemistry',         'Biyokimya',                  'chemistry',          'Enzim kinetiği, protein ve metabolit analizleri', true, true),
  ('analytical_chemistry', 'Analitik Kimya',             'chemistry',          'HPLC, GC-MS, ICP-OES ve kromatografi analizleri', true, true),
  ('entomology',           'Entomoloji',                 'biology',            'Böcek biyolojisi ve zararlı yönetimi', true, true),
  ('plant_pathology',      'Bitki Patolojisi',           'biology',            'Fitopatojen tanısı ve hastalık dayanıklılık testleri', true, true),
  ('soil_science',         'Toprak ve Bitki Besleme',    'environmental',      'Toprak kimyası, besin elementi ve verimlilik', true, true),
  ('environmental_science','Ekoloji ve Çevre Bilimleri', 'environmental',      'Su, toprak ve ekosistem izleme', true, true),
  ('food_science',         'Gıda Bilimi',                'food_veterinary',    'Gıda güvenliği, kalite ve bileşen analizleri', true, true),
  ('veterinary_biomed',    'Veteriner ve Biyomedikal',   'food_veterinary',    'Veteriner teşhis ve biyomedikal araştırmalar', true, true),
  ('materials_physics',    'Fizik ve Malzeme Bilimi',    'physical_materials', 'Malzeme karakterizasyonu ve fiziksel testler', true, true)
ON CONFLICT (discipline_key) DO NOTHING;

INSERT INTO public.module_definitions (module_key, display_name, description, current_version, minimum_platform_version, lifecycle_status, is_core) VALUES
  ('core_projects',    'Proje ve Faaliyet Yönetimi',  'Çekirdek proje ve laboratuvar faaliyetleri', '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_samples',     'Numune Yönetimi',             'Çekirdek numune kayıt ve izleme',           '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_experiments', 'Deney Yönetimi',              'Çekirdek deney tasarımı ve yürütme',        '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_eln',         'Elektronik Laboratuvar Defteri','Çekirdek ELN ve protokol yönetimi',       '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_datasets',    'Bilimsel Veri Setleri',       'Çekirdek veri seti ve ölçüm altyapısı',     '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_analyses',    'İstatistiksel Analizler',     'Çekirdek R analiz çalıştırıcısı',           '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_quality',     'Kalite Yönetimi',             'Çekirdek kalite olayları, CAPA ve doküman', '1.0.0', '1.0.0-rc.3', 'active', true),
  ('core_ops',         'Dosya ve Operasyonlar',       'Çekirdek dosya depolama ve iş kuyruğu',     '1.0.0', '1.0.0-rc.3', 'active', true),
  ('plant_materials',  'Bitki Materyalleri ve Germplazm','Bitki materyalleri, tohum, in vitro kültür ve depolama', '1.0.0', '1.0.0-rc.3', 'active', false)
ON CONFLICT (module_key) DO NOTHING;

INSERT INTO public.module_dependencies (module_key, depends_on_module_key, is_required) VALUES
  ('plant_materials', 'core_samples', true),
  ('plant_materials', 'core_experiments', true)
ON CONFLICT (module_key, depends_on_module_key) DO NOTHING;

INSERT INTO public.module_discipline_compatibility (module_key, discipline_key, is_recommended) VALUES
  ('plant_materials', 'plant_biotech', true),
  ('plant_materials', 'plant_tissue_culture', true),
  ('plant_materials', 'plant_breeding', true),
  ('plant_materials', 'plant_pathology', false)
ON CONFLICT (module_key, discipline_key) DO NOTHING;

-- Preserve any unknown non-null discipline_key values already in laboratory_activities
INSERT INTO public.discipline_definitions (discipline_key, display_name, category, description, is_system, is_active)
SELECT DISTINCT
  la.discipline_key,
  la.discipline_key,
  'general',
  'Backfilled legacy discipline key from laboratory_activities',
  false,
  true
FROM public.laboratory_activities la
WHERE la.discipline_key IS NOT NULL
ON CONFLICT (discipline_key) DO NOTHING;

-- Backfill activity_disciplines for existing activities with non-null discipline_key
INSERT INTO public.activity_disciplines (activity_id, lab_id, discipline_key, is_primary, assigned_by_user_id)
SELECT la.id, la.lab_id, la.discipline_key, true, la.created_by_user_id
FROM public.laboratory_activities la
WHERE la.discipline_key IS NOT NULL
ON CONFLICT (activity_id, discipline_key) DO NOTHING;

-- Backfill core modules as 'enabled' for all existing labs (preserving existing statuses)
INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_at)
SELECT l.id, md.module_key, 'enabled', md.current_version, pg_catalog.clock_timestamp()
FROM public.labs l
CROSS JOIN public.module_definitions md
WHERE md.is_core = true
ON CONFLICT (lab_id, module_key) DO NOTHING;

-- Backfill plant_biotech discipline & plant_materials module ONLY for existing labs with plant_materials data
INSERT INTO public.lab_disciplines (lab_id, discipline_key, is_active)
SELECT DISTINCT pm.lab_id, 'plant_biotech', true
FROM public.plant_materials pm
ON CONFLICT (lab_id, discipline_key) DO NOTHING;

INSERT INTO public.lab_enabled_modules (lab_id, module_key, lifecycle_status, installed_version, enabled_at)
SELECT DISTINCT pm.lab_id, 'plant_materials', 'enabled', '1.0.0', pg_catalog.clock_timestamp()
FROM public.plant_materials pm
ON CONFLICT (lab_id, module_key) DO NOTHING;
