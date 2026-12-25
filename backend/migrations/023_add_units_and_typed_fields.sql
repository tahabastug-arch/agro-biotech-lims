-- ============================================================================
-- Migration 023: Scientific Measurement Unit System & Typed User Fields
-- ============================================================================
-- Implements Y21.4:
--   1. Extensible unit_dimensions & unit_definitions (global + lab-custom)
--   2. Typed field_definitions & entity_field_values with strict DB-level type,
--      polymorphic entity/tenant existence, unit dimension & snapshot guards
--   3. FORCE ROW LEVEL SECURITY on all tables, zero TO PUBLIC policies
--   4. Idempotent seed catalog for 17 scientific dimensions and SI/common units
-- ============================================================================

-- 1. Unit Dimensions (extensible catalog: global lab_id IS NULL or lab-custom)
CREATE TABLE IF NOT EXISTS public.unit_dimensions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dimension_key text NOT NULL CHECK (dimension_key ~ '^[a-z0-9_]{2,64}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  base_unit_key text NOT NULL CHECK (base_unit_key ~ '^[a-zA-Z0-9_]{1,64}$'),
  is_system boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_unit_dimensions_global_key
  ON public.unit_dimensions (dimension_key)
  WHERE lab_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_unit_dimensions_lab_key
  ON public.unit_dimensions (lab_id, dimension_key)
  WHERE lab_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unit_dimensions_lab
  ON public.unit_dimensions (lab_id, is_active);

-- 2. Unit Definitions (linear conversion to dimension base unit: base = value * factor + offset)
CREATE TABLE IF NOT EXISTS public.unit_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  dimension_id uuid NOT NULL REFERENCES public.unit_dimensions(id) ON DELETE RESTRICT,
  unit_key text NOT NULL CHECK (unit_key ~ '^[a-zA-Z0-9_]{1,64}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 1 AND 120),
  symbol text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(symbol)) BETWEEN 1 AND 32),
  conversion_factor numeric(28, 12) NOT NULL CHECK (conversion_factor > 0),
  conversion_offset numeric(28, 12) NOT NULL DEFAULT 0,
  is_base_unit boolean NOT NULL DEFAULT false,
  is_system boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  precision integer NOT NULL DEFAULT 4 CHECK (precision BETWEEN 0 AND 12),
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_unit_definitions_global_key
  ON public.unit_definitions (unit_key)
  WHERE lab_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_unit_definitions_lab_key
  ON public.unit_definitions (lab_id, unit_key)
  WHERE lab_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_unit_definitions_dimension
  ON public.unit_definitions (dimension_id, is_active);

-- 3. Typed Field Definitions
CREATE TABLE IF NOT EXISTS public.field_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (
    entity_type IN ('sample', 'experiment', 'plant_material', 'dataset')
  ),
  field_key text NOT NULL CHECK (field_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  data_type text NOT NULL CHECK (
    data_type IN ('text', 'integer', 'decimal', 'boolean', 'date', 'datetime', 'enum', 'multi_select')
  ),
  is_required boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 100,
  validation_rules jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(validation_rules) = 'object'),
  unit_dimension_id uuid NULL REFERENCES public.unit_dimensions(id) ON DELETE RESTRICT,
  default_unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  allowed_values jsonb NULL CHECK (allowed_values IS NULL OR pg_catalog.jsonb_typeof(allowed_values) = 'array'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  archived_at timestamptz NULL,
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_definitions_global_key
  ON public.field_definitions (entity_type, field_key)
  WHERE lab_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_definitions_lab_key
  ON public.field_definitions (lab_id, entity_type, field_key)
  WHERE lab_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_field_definitions_lab_entity
  ON public.field_definitions (lab_id, entity_type, is_active, sort_order);

-- 4. Typed Entity Field Values (NO security/scope duplication; typed columns + unit snapshot)
CREATE TABLE IF NOT EXISTS public.entity_field_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (
    entity_type IN ('sample', 'experiment', 'plant_material', 'dataset')
  ),
  entity_id uuid NOT NULL,
  field_definition_id uuid NOT NULL REFERENCES public.field_definitions(id) ON DELETE RESTRICT,
  field_version integer NOT NULL DEFAULT 1 CHECK (field_version >= 1),
  value_text text NULL,
  value_integer bigint NULL,
  value_decimal numeric(28, 10) NULL,
  value_boolean boolean NULL,
  value_date date NULL,
  value_datetime timestamptz NULL,
  value_enum text NULL,
  value_multi_select text[] NULL,
  unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  unit_factor_snapshot numeric(28, 12) NULL,
  unit_offset_snapshot numeric(28, 12) NULL,
  normalized_base_value numeric(32, 12) NULL,
  updated_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_id, entity_type, entity_id, field_definition_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_field_values_lookup
  ON public.entity_field_values (lab_id, entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_entity_field_values_field_def
  ON public.entity_field_values (field_definition_id);

-- ============================================================================
-- Ownership & Least-Privilege Grants
-- ============================================================================

ALTER TABLE public.unit_dimensions OWNER TO lims_owner;
ALTER TABLE public.unit_definitions OWNER TO lims_owner;
ALTER TABLE public.field_definitions OWNER TO lims_owner;
ALTER TABLE public.entity_field_values OWNER TO lims_owner;

REVOKE ALL ON public.unit_dimensions FROM PUBLIC, lims_app;
REVOKE ALL ON public.unit_definitions FROM PUBLIC, lims_app;
REVOKE ALL ON public.field_definitions FROM PUBLIC, lims_app;
REVOKE ALL ON public.entity_field_values FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON public.unit_dimensions TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.unit_definitions TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.field_definitions TO lims_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.entity_field_values TO lims_app;

-- ============================================================================
-- FORCE ROW LEVEL SECURITY & Policies (zero TO PUBLIC)
-- ============================================================================

ALTER TABLE public.unit_dimensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_dimensions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS unit_dimensions_owner_policy ON public.unit_dimensions;
CREATE POLICY unit_dimensions_owner_policy ON public.unit_dimensions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS unit_dimensions_select_policy ON public.unit_dimensions;
CREATE POLICY unit_dimensions_select_policy ON public.unit_dimensions
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab()));

DROP POLICY IF EXISTS unit_dimensions_insert_policy ON public.unit_dimensions;
CREATE POLICY unit_dimensions_insert_policy ON public.unit_dimensions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  );

DROP POLICY IF EXISTS unit_dimensions_update_policy ON public.unit_dimensions;
CREATE POLICY unit_dimensions_update_policy ON public.unit_dimensions
  FOR UPDATE TO lims_app
  USING (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  )
  WITH CHECK (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  );

ALTER TABLE public.unit_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_definitions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS unit_definitions_owner_policy ON public.unit_definitions;
CREATE POLICY unit_definitions_owner_policy ON public.unit_definitions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS unit_definitions_select_policy ON public.unit_definitions;
CREATE POLICY unit_definitions_select_policy ON public.unit_definitions
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab()));

DROP POLICY IF EXISTS unit_definitions_insert_policy ON public.unit_definitions;
CREATE POLICY unit_definitions_insert_policy ON public.unit_definitions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  );

DROP POLICY IF EXISTS unit_definitions_update_policy ON public.unit_definitions;
CREATE POLICY unit_definitions_update_policy ON public.unit_definitions
  FOR UPDATE TO lims_app
  USING (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  )
  WITH CHECK (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  );

ALTER TABLE public.field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_definitions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS field_definitions_owner_policy ON public.field_definitions;
CREATE POLICY field_definitions_owner_policy ON public.field_definitions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS field_definitions_select_policy ON public.field_definitions;
CREATE POLICY field_definitions_select_policy ON public.field_definitions
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab()));

DROP POLICY IF EXISTS field_definitions_insert_policy ON public.field_definitions;
CREATE POLICY field_definitions_insert_policy ON public.field_definitions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  );

DROP POLICY IF EXISTS field_definitions_update_policy ON public.field_definitions;
CREATE POLICY field_definitions_update_policy ON public.field_definitions
  FOR UPDATE TO lims_app
  USING (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  )
  WITH CHECK (
    lab_id IS NOT NULL
    AND (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND (public.app_current_user_lab_role() = 'lab_admin' OR public.app_is_platform_admin())
  );

ALTER TABLE public.entity_field_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_field_values FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS entity_field_values_owner_policy ON public.entity_field_values;
CREATE POLICY entity_field_values_owner_policy ON public.entity_field_values FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS entity_field_values_select_policy ON public.entity_field_values;
CREATE POLICY entity_field_values_select_policy ON public.entity_field_values
  FOR SELECT TO lims_app
  USING ((lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab()));

DROP POLICY IF EXISTS entity_field_values_insert_policy ON public.entity_field_values;
CREATE POLICY entity_field_values_insert_policy ON public.entity_field_values
  FOR INSERT TO lims_app
  WITH CHECK (
    (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND public.app_current_user_lab_role() <> 'viewer'
  );

DROP POLICY IF EXISTS entity_field_values_update_policy ON public.entity_field_values;
CREATE POLICY entity_field_values_update_policy ON public.entity_field_values
  FOR UPDATE TO lims_app
  USING (
    (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND public.app_current_user_lab_role() <> 'viewer'
  )
  WITH CHECK (
    (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND public.app_current_user_lab_role() <> 'viewer'
  );

DROP POLICY IF EXISTS entity_field_values_delete_policy ON public.entity_field_values;
CREATE POLICY entity_field_values_delete_policy ON public.entity_field_values
  FOR DELETE TO lims_app
  USING (
    (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
    AND public.app_current_user_lab_role() <> 'viewer'
  );

-- ============================================================================
-- DB-Level Integrity Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_unit_definition_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_dim_lab_id uuid;
BEGIN
  SELECT lab_id INTO v_dim_lab_id
  FROM public.unit_dimensions
  WHERE id = NEW.dimension_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNIT_DIMENSION_NOT_FOUND' USING ERRCODE = '23503';
  END IF;

  IF NEW.lab_id IS NULL AND v_dim_lab_id IS NOT NULL THEN
    RAISE EXCEPTION 'GLOBAL_UNIT_CANNOT_USE_LAB_DIMENSION' USING ERRCODE = '42501';
  END IF;

  IF NEW.lab_id IS NOT NULL AND v_dim_lab_id IS NOT NULL AND v_dim_lab_id IS DISTINCT FROM NEW.lab_id THEN
    RAISE EXCEPTION 'CROSS_LAB_UNIT_DIMENSION' USING ERRCODE = '42501';
  END IF;

  IF NEW.is_base_unit AND (NEW.conversion_factor <> 1 OR NEW.conversion_offset <> 0) THEN
    RAISE EXCEPTION 'BASE_UNIT_MUST_HAVE_IDENTITY_CONVERSION' USING ERRCODE = '22023';
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_guard_unit_definition_integrity() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_guard_unit_definition_integrity() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_guard_unit_definition_integrity() TO lims_app;

DROP TRIGGER IF EXISTS trg_unit_definitions_integrity ON public.unit_definitions;
CREATE TRIGGER trg_unit_definitions_integrity
  BEFORE INSERT OR UPDATE ON public.unit_definitions
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_unit_definition_integrity();

CREATE OR REPLACE FUNCTION public.fn_guard_field_definition_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_unit_dim_id uuid;
  v_unit_lab_id uuid;
  v_dim_lab_id uuid;
  v_has_values boolean := false;
BEGIN
  IF NEW.unit_dimension_id IS NOT NULL THEN
    SELECT lab_id INTO v_dim_lab_id FROM public.unit_dimensions WHERE id = NEW.unit_dimension_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'UNIT_DIMENSION_NOT_FOUND' USING ERRCODE = '23503';
    END IF;
    IF NEW.lab_id IS NOT NULL AND v_dim_lab_id IS NOT NULL AND v_dim_lab_id IS DISTINCT FROM NEW.lab_id THEN
      RAISE EXCEPTION 'CROSS_LAB_UNIT_DIMENSION' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.default_unit_id IS NOT NULL THEN
    IF NEW.unit_dimension_id IS NULL THEN
      RAISE EXCEPTION 'DEFAULT_UNIT_REQUIRES_UNIT_DIMENSION' USING ERRCODE = '22023';
    END IF;
    SELECT dimension_id, lab_id INTO v_unit_dim_id, v_unit_lab_id
    FROM public.unit_definitions WHERE id = NEW.default_unit_id;
    IF NOT FOUND OR v_unit_dim_id IS DISTINCT FROM NEW.unit_dimension_id THEN
      RAISE EXCEPTION 'INCOMPATIBLE_UNIT_DIMENSION' USING ERRCODE = '22023';
    END IF;
    IF NEW.lab_id IS NOT NULL AND v_unit_lab_id IS NOT NULL AND v_unit_lab_id IS DISTINCT FROM NEW.lab_id THEN
      RAISE EXCEPTION 'CROSS_LAB_UNIT_DEFINITION' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.data_type IN ('enum', 'multi_select') THEN
    IF NEW.allowed_values IS NULL OR pg_catalog.jsonb_array_length(NEW.allowed_values) = 0 THEN
      RAISE EXCEPTION 'ENUM_REQUIRES_ALLOWED_VALUES' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.data_type IS DISTINCT FROM NEW.data_type OR OLD.unit_dimension_id IS DISTINCT FROM NEW.unit_dimension_id THEN
      SELECT EXISTS (
        SELECT 1 FROM public.entity_field_values WHERE field_definition_id = OLD.id
      ) INTO v_has_values;
      IF v_has_values THEN
        RAISE EXCEPTION 'FIELD_DEFINITION_IN_USE_TYPE_LOCKED' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF OLD.validation_rules IS DISTINCT FROM NEW.validation_rules
       OR OLD.allowed_values IS DISTINCT FROM NEW.allowed_values
       OR OLD.is_required IS DISTINCT FROM NEW.is_required THEN
      NEW.version := OLD.version + 1;
    END IF;
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_guard_field_definition_integrity() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_guard_field_definition_integrity() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_guard_field_definition_integrity() TO lims_app;

DROP TRIGGER IF EXISTS trg_field_definitions_integrity ON public.field_definitions;
CREATE TRIGGER trg_field_definitions_integrity
  BEFORE INSERT OR UPDATE ON public.field_definitions
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_field_definition_integrity();

CREATE OR REPLACE FUNCTION public.fn_guard_entity_field_value_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_fd record;
  v_unit record;
  v_entity_exists boolean := false;
  v_non_null_count integer := 0;
  v_elem text;
BEGIN
  SELECT id, lab_id, entity_type, data_type, unit_dimension_id, allowed_values, version
  INTO v_fd
  FROM public.field_definitions
  WHERE id = NEW.field_definition_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIELD_DEFINITION_NOT_FOUND' USING ERRCODE = '23503';
  END IF;

  IF v_fd.lab_id IS NOT NULL AND v_fd.lab_id IS DISTINCT FROM NEW.lab_id THEN
    RAISE EXCEPTION 'CROSS_LAB_FIELD_DEFINITION' USING ERRCODE = '42501';
  END IF;

  IF v_fd.entity_type IS DISTINCT FROM NEW.entity_type THEN
    RAISE EXCEPTION 'FIELD_ENTITY_TYPE_MISMATCH' USING ERRCODE = '22023';
  END IF;

  -- Polymorphic FK + tenant isolation verification against core domain tables
  IF NEW.entity_type = 'sample' THEN
    SELECT EXISTS (SELECT 1 FROM public.samples WHERE id = NEW.entity_id AND lab_id = NEW.lab_id) INTO v_entity_exists;
  ELSIF NEW.entity_type = 'experiment' THEN
    SELECT EXISTS (SELECT 1 FROM public.experiments WHERE id = NEW.entity_id AND lab_id = NEW.lab_id) INTO v_entity_exists;
  ELSIF NEW.entity_type = 'plant_material' THEN
    SELECT EXISTS (SELECT 1 FROM public.plant_materials WHERE id = NEW.entity_id AND lab_id = NEW.lab_id) INTO v_entity_exists;
  ELSIF NEW.entity_type = 'dataset' THEN
    SELECT EXISTS (SELECT 1 FROM public.scientific_datasets WHERE id = NEW.entity_id AND lab_id = NEW.lab_id) INTO v_entity_exists;
  END IF;

  IF NOT v_entity_exists THEN
    RAISE EXCEPTION 'TARGET_ENTITY_NOT_FOUND_IN_LAB' USING ERRCODE = '23503';
  END IF;

  -- Strict typed column enforcement: exactly one typed column matching data_type must be non-null
  v_non_null_count :=
    (CASE WHEN NEW.value_text IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_integer IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_decimal IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_boolean IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_date IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_datetime IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_enum IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN NEW.value_multi_select IS NOT NULL THEN 1 ELSE 0 END);

  IF v_non_null_count <> 1 THEN
    RAISE EXCEPTION 'INVALID_TYPED_VALUE_COLUMN_COUNT' USING ERRCODE = '22023';
  END IF;

  IF (v_fd.data_type = 'text' AND NEW.value_text IS NULL)
     OR (v_fd.data_type = 'integer' AND NEW.value_integer IS NULL)
     OR (v_fd.data_type = 'decimal' AND NEW.value_decimal IS NULL)
     OR (v_fd.data_type = 'boolean' AND NEW.value_boolean IS NULL)
     OR (v_fd.data_type = 'date' AND NEW.value_date IS NULL)
     OR (v_fd.data_type = 'datetime' AND NEW.value_datetime IS NULL)
     OR (v_fd.data_type = 'enum' AND NEW.value_enum IS NULL)
     OR (v_fd.data_type = 'multi_select' AND NEW.value_multi_select IS NULL) THEN
    RAISE EXCEPTION 'FIELD_VALUE_DATA_TYPE_MISMATCH' USING ERRCODE = '22023';
  END IF;

  IF v_fd.data_type = 'enum' THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements_text(v_fd.allowed_values) AS opt(val)
      WHERE opt.val = NEW.value_enum
    ) THEN
      RAISE EXCEPTION 'INVALID_ENUM_OPTION' USING ERRCODE = '22023';
    END IF;
  ELSIF v_fd.data_type = 'multi_select' THEN
    FOREACH v_elem IN ARRAY NEW.value_multi_select LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements_text(v_fd.allowed_values) AS opt(val)
        WHERE opt.val = v_elem
      ) THEN
        RAISE EXCEPTION 'INVALID_MULTI_SELECT_OPTION' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  -- Unit dimension check + snapshot preservation
  IF NEW.unit_id IS NOT NULL THEN
    IF v_fd.unit_dimension_id IS NULL THEN
      RAISE EXCEPTION 'FIELD_DOES_NOT_ACCEPT_UNIT' USING ERRCODE = '22023';
    END IF;

    SELECT id, lab_id, dimension_id, conversion_factor, conversion_offset
    INTO v_unit
    FROM public.unit_definitions
    WHERE id = NEW.unit_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'UNIT_DEFINITION_NOT_FOUND' USING ERRCODE = '23503';
    END IF;

    IF v_unit.lab_id IS NOT NULL AND v_unit.lab_id IS DISTINCT FROM NEW.lab_id THEN
      RAISE EXCEPTION 'CROSS_LAB_UNIT_DEFINITION' USING ERRCODE = '42501';
    END IF;

    IF v_unit.dimension_id IS DISTINCT FROM v_fd.unit_dimension_id THEN
      RAISE EXCEPTION 'INCOMPATIBLE_UNIT_DIMENSION' USING ERRCODE = '22023';
    END IF;

    NEW.unit_factor_snapshot := v_unit.conversion_factor;
    NEW.unit_offset_snapshot := v_unit.conversion_offset;
    IF NEW.value_decimal IS NOT NULL THEN
      NEW.normalized_base_value := NEW.value_decimal * v_unit.conversion_factor + v_unit.conversion_offset;
    ELSIF NEW.value_integer IS NOT NULL THEN
      NEW.normalized_base_value := NEW.value_integer::numeric * v_unit.conversion_factor + v_unit.conversion_offset;
    END IF;
  ELSE
    NEW.unit_factor_snapshot := NULL;
    NEW.unit_offset_snapshot := NULL;
    NEW.normalized_base_value := NULL;
  END IF;

  NEW.field_version := v_fd.version;
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_guard_entity_field_value_integrity() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_guard_entity_field_value_integrity() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_guard_entity_field_value_integrity() TO lims_app;

DROP TRIGGER IF EXISTS trg_entity_field_values_integrity ON public.entity_field_values;
CREATE TRIGGER trg_entity_field_values_integrity
  BEFORE INSERT OR UPDATE ON public.entity_field_values
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_entity_field_value_integrity();

-- ============================================================================
-- Seed 17 Scientific Unit Dimensions & SI/Common Units (Idempotent)
-- ============================================================================

INSERT INTO public.unit_dimensions (dimension_key, display_name, description, base_unit_key, is_system, is_active) VALUES
  ('length',              'Uzunluk',             'Metrik ve mikroskopik uzunluk birimleri',           'm',         true, true),
  ('area',                'Alan',                'Yüzey alanı birimleri',                             'm2',        true, true),
  ('volume',              'Hacim',               'Sıvı ve gaz hacim birimleri',                       'L',         true, true),
  ('mass',                'Kütle',               'Ağırlık ve kütle birimleri',                        'kg',        true, true),
  ('time',                'Zaman',               'Süre ve zaman aralığı birimleri',                   's',         true, true),
  ('temperature',         'Sıcaklık',            'Termodinamik ve laboratuvar sıcaklık birimleri',    'K',         true, true),
  ('pressure',            'Basınç',              'Basınç ve vakum birimleri',                         'Pa',        true, true),
  ('energy',              'Enerji',              'Enerji ve iş birimleri',                            'J',         true, true),
  ('power',               'Güç',                 'Elektriksel ve mekanik güç birimleri',              'W',         true, true),
  ('velocity',            'Hız',                 'Doğrusal hız ve akış hızı birimleri',               'm_per_s',   true, true),
  ('concentration',       'Molar Konsantrasyon', 'Molarite temelli çözelti derişimi birimleri',       'mol_per_L', true, true),
  ('mass_concentration',  'Kütle Konsantrasyonu','Kütle/hacim temelli çözelti derişimi birimleri',    'g_per_L',   true, true),
  ('amount_of_substance', 'Madde Miktarı',       'Mol temelli madde miktarı birimleri',               'mol',       true, true),
  ('electric_current',    'Elektrik Akımı',      'Elektrik akımı birimleri',                          'A',         true, true),
  ('voltage',             'Gerilim',             'Elektriksel potansiyel farkı birimleri',            'V',         true, true),
  ('frequency',           'Frekans',             'Salınım ve frekans birimleri',                      'Hz',        true, true),
  ('density',             'Yoğunluk',            'Kütle yoğunluğu birimleri',                         'kg_per_m3', true, true)
ON CONFLICT (dimension_key) WHERE lab_id IS NULL DO NOTHING;

INSERT INTO public.unit_definitions (dimension_id, unit_key, display_name, symbol, conversion_factor, conversion_offset, is_base_unit, is_system, is_active, precision)
SELECT d.id, u.unit_key, u.display_name, u.symbol, u.conversion_factor, u.conversion_offset, u.is_base_unit, true, true, u.precision
FROM (
  VALUES
    -- Length (base: m)
    ('length', 'm',   'Metre',      'm',   1::numeric,        0::numeric, true,  4),
    ('length', 'cm',  'Santimetre', 'cm',  0.01::numeric,     0::numeric, false, 4),
    ('length', 'mm',  'Milimetre',  'mm',  0.001::numeric,    0::numeric, false, 4),
    ('length', 'um',  'Mikrometre', 'µm',  0.000001::numeric, 0::numeric, false, 6),
    -- Area (base: m2)
    ('area', 'm2',  'Metrekare',      'm²',  1::numeric,      0::numeric, true,  4),
    ('area', 'cm2', 'Santimetrekare', 'cm²', 0.0001::numeric, 0::numeric, false, 4),
    -- Volume (base: L)
    ('volume', 'L',  'Litre',      'L',  1::numeric,        0::numeric, true,  4),
    ('volume', 'mL', 'Mililitre',  'mL', 0.001::numeric,    0::numeric, false, 4),
    ('volume', 'uL', 'Mikrolitre', 'µL', 0.000001::numeric, 0::numeric, false, 6),
    -- Mass (base: kg)
    ('mass', 'kg', 'Kilogram', 'kg', 1::numeric,           0::numeric, true,  4),
    ('mass', 'g',  'Gram',     'g',  0.001::numeric,       0::numeric, false, 4),
    ('mass', 'mg', 'Miligram', 'mg', 0.000001::numeric,    0::numeric, false, 6),
    ('mass', 'ug', 'Mikrogram','µg', 0.000000001::numeric, 0::numeric, false, 9),
    -- Time (base: s)
    ('time', 's',   'Saniye', 's',   1::numeric,     0::numeric, true,  4),
    ('time', 'min', 'Dakika', 'min', 60::numeric,    0::numeric, false, 4),
    ('time', 'h',   'Saat',   'h',   3600::numeric,  0::numeric, false, 4),
    ('time', 'day', 'Gün',    'day', 86400::numeric, 0::numeric, false, 4),
    -- Temperature (base: K)
    ('temperature', 'K',    'Kelvin',     'K',  1::numeric,              0::numeric,              true,  4),
    ('temperature', 'degC', 'Santigrat',  '°C', 1::numeric,              273.15::numeric,         false, 2),
    ('temperature', 'degF', 'Fahrenheit', '°F', 0.555555555556::numeric, 255.372222222222::numeric,false, 2),
    -- Pressure (base: Pa)
    ('pressure', 'Pa',  'Paskal',     'Pa',  1::numeric,      0::numeric, true,  2),
    ('pressure', 'kPa', 'Kilopaskal', 'kPa', 1000::numeric,   0::numeric, false, 4),
    ('pressure', 'bar', 'Bar',        'bar', 100000::numeric, 0::numeric, false, 4),
    -- Energy (base: J)
    ('energy', 'J',  'Joule',     'J',  1::numeric,    0::numeric, true,  4),
    ('energy', 'kJ', 'Kilojoule', 'kJ', 1000::numeric, 0::numeric, false, 4),
    -- Power (base: W)
    ('power', 'W',  'Watt',     'W',  1::numeric,    0::numeric, true,  4),
    ('power', 'kW', 'Kilowatt', 'kW', 1000::numeric, 0::numeric, false, 4),
    -- Velocity (base: m_per_s)
    ('velocity', 'm_per_s', 'Metre / Saniye', 'm/s', 1::numeric, 0::numeric, true, 4),
    -- Molar Concentration (base: mol_per_L)
    ('concentration', 'mol_per_L',  'Mol / Litre',      'mol/L',  1::numeric,        0::numeric, true,  4),
    ('concentration', 'mmol_per_L', 'Milimol / Litre',  'mmol/L', 0.001::numeric,    0::numeric, false, 4),
    ('concentration', 'umol_per_L', 'Mikromol / Litre', 'µmol/L', 0.000001::numeric, 0::numeric, false, 6),
    -- Mass Concentration (base: g_per_L)
    ('mass_concentration', 'g_per_L',   'Gram / Litre',         'g/L',   1::numeric,     0::numeric, true,  4),
    ('mass_concentration', 'mg_per_L',  'Miligram / Litre',     'mg/L',  0.001::numeric, 0::numeric, false, 4),
    ('mass_concentration', 'ug_per_mL', 'Mikrogram / Mililitre','µg/mL', 0.001::numeric, 0::numeric, false, 4),
    -- Amount of substance (base: mol)
    ('amount_of_substance', 'mol',  'Mol',     'mol',  1::numeric,     0::numeric, true,  6),
    ('amount_of_substance', 'mmol', 'Milimol', 'mmol', 0.001::numeric, 0::numeric, false, 6),
    -- Electric current (base: A)
    ('electric_current', 'A',  'Amper',     'A',  1::numeric,     0::numeric, true,  4),
    ('electric_current', 'mA', 'Miliamper', 'mA', 0.001::numeric, 0::numeric, false, 4),
    -- Voltage (base: V)
    ('voltage', 'V',  'Volt',     'V',  1::numeric,     0::numeric, true,  4),
    ('voltage', 'mV', 'Milivolt', 'mV', 0.001::numeric, 0::numeric, false, 4),
    -- Frequency (base: Hz)
    ('frequency', 'Hz',  'Hertz',     'Hz',  1::numeric,       0::numeric, true,  4),
    ('frequency', 'kHz', 'Kilohertz', 'kHz', 1000::numeric,    0::numeric, false, 4),
    ('frequency', 'MHz', 'Megahertz', 'MHz', 1000000::numeric, 0::numeric, false, 4),
    -- Density (base: kg_per_m3)
    ('density', 'kg_per_m3', 'Kilogram / Metreküp', 'kg/m³', 1::numeric,    0::numeric, true,  4),
    ('density', 'g_per_cm3', 'Gram / Santimetreküp','g/cm³', 1000::numeric, 0::numeric, false, 4)
) AS u(dimension_key, unit_key, display_name, symbol, conversion_factor, conversion_offset, is_base_unit, precision)
JOIN public.unit_dimensions d ON d.dimension_key = u.dimension_key AND d.lab_id IS NULL
ON CONFLICT (unit_key) WHERE lab_id IS NULL DO NOTHING;
