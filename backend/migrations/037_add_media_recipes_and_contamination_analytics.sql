-- ============================================================================
-- Migration: 037_add_media_recipes_and_contamination_analytics.sql
-- Purpose: Phase 3B — Plant Tissue Culture Media Recipe Library, Preparation
--          Batches with Atomic Inventory Stock Usages, and Contamination
--          Analytics extensions on in_vitro_cultures.
-- Security:
--   - ENABLE + FORCE ROW LEVEL SECURITY on all new tables
--   - Strict lims_owner / lims_app separation and least-privilege grants
--   - Same-lab composite foreign keys
--   - Immutable stock-usage ledger trigger
-- ============================================================================

-- ============================================================================
-- 1. Media Recipes (`public.media_recipes`)
-- ============================================================================

CREATE TABLE public.media_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 240
  ),
  base_formula text NOT NULL DEFAULT 'MS' CHECK (
    base_formula IN ('MS', 'WPM', 'B5', 'DKW', 'N6', 'custom')
  ),
  reference_volume_ml numeric(14, 4) NOT NULL DEFAULT 1000 CHECK (
    reference_volume_ml > 0
  ),
  target_ph numeric(4, 2) NULL CHECK (
    target_ph IS NULL OR (target_ph >= 0 AND target_ph <= 14)
  ),
  autoclave_temp_c numeric(5, 2) NOT NULL DEFAULT 121 CHECK (
    autoclave_temp_c > 0 AND autoclave_temp_c <= 200
  ),
  autoclave_duration_min integer NOT NULL DEFAULT 20 CHECK (
    autoclave_duration_min >= 0 AND autoclave_duration_min <= 600
  ),
  gelling_agent text NULL CHECK (
    gelling_agent IS NULL OR pg_catalog.char_length(pg_catalog.btrim(gelling_agent)) <= 160
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_media_recipes_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_media_recipes_lab_code UNIQUE (lab_id, code)
);

CREATE UNIQUE INDEX uq_media_recipes_lab_upper_code
  ON public.media_recipes (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_media_recipes_lab_formula_active
  ON public.media_recipes (lab_id, base_formula, is_active, created_at DESC);

CREATE OR REPLACE FUNCTION public.fn_media_recipes_before_write()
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
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_MEDIA_RECIPE_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_media_recipes_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_media_recipes_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_media_recipes_before_write() TO lims_app;

CREATE TRIGGER trg_media_recipes_before_write
  BEFORE INSERT OR UPDATE ON public.media_recipes
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_media_recipes_before_write();

ALTER TABLE public.media_recipes OWNER TO lims_owner;
ALTER TABLE public.media_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_recipes FORCE ROW LEVEL SECURITY;

CREATE POLICY media_recipes_owner_admin_policy ON public.media_recipes
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY media_recipes_select_policy ON public.media_recipes
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY media_recipes_insert_policy ON public.media_recipes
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

CREATE POLICY media_recipes_update_policy ON public.media_recipes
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

REVOKE ALL ON TABLE public.media_recipes FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.media_recipes TO lims_app;

-- ============================================================================
-- 2. Media Recipe Ingredients (`public.media_recipe_ingredients`)
-- ============================================================================

CREATE TABLE public.media_recipe_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  recipe_id uuid NOT NULL,
  inventory_item_id uuid NULL,
  ingredient_name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(ingredient_name)) BETWEEN 1 AND 200
  ),
  role text NOT NULL DEFAULT 'other' CHECK (
    role IN (
      'basal_salt',
      'sugar',
      'gelling_agent',
      'pgr',
      'vitamin',
      'antibiotic',
      'antioxidant',
      'other'
    )
  ),
  amount_per_liter numeric(14, 6) NOT NULL CHECK (amount_per_liter > 0),
  unit_id uuid NULL REFERENCES public.unit_definitions(id) ON DELETE RESTRICT,
  unit_text text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(unit_text)) BETWEEN 1 AND 64
  ),
  stock_concentration text NULL CHECK (
    stock_concentration IS NULL OR pg_catalog.char_length(pg_catalog.btrim(stock_concentration)) <= 120
  ),
  add_timing text NOT NULL DEFAULT 'pre_autoclave' CHECK (
    add_timing IN ('pre_autoclave', 'post_autoclave_filter_sterile')
  ),
  sort_order integer NOT NULL DEFAULT 1 CHECK (sort_order >= 0),
  CONSTRAINT uq_media_recipe_ingredients_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_mri_recipe_same_lab FOREIGN KEY (recipe_id, lab_id)
    REFERENCES public.media_recipes(id, lab_id) ON DELETE CASCADE,
  CONSTRAINT fk_mri_inventory_item_same_lab FOREIGN KEY (inventory_item_id, lab_id)
    REFERENCES public.inventory_items(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_mri_lab_recipe_order
  ON public.media_recipe_ingredients (lab_id, recipe_id, sort_order ASC);

CREATE INDEX idx_mri_lab_inventory_item
  ON public.media_recipe_ingredients (lab_id, inventory_item_id)
  WHERE inventory_item_id IS NOT NULL;

ALTER TABLE public.media_recipe_ingredients OWNER TO lims_owner;
ALTER TABLE public.media_recipe_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_recipe_ingredients FORCE ROW LEVEL SECURITY;

CREATE POLICY media_recipe_ingredients_owner_admin_policy ON public.media_recipe_ingredients
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY media_recipe_ingredients_select_policy ON public.media_recipe_ingredients
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY media_recipe_ingredients_insert_policy ON public.media_recipe_ingredients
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

CREATE POLICY media_recipe_ingredients_update_policy ON public.media_recipe_ingredients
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

CREATE POLICY media_recipe_ingredients_delete_policy ON public.media_recipe_ingredients
  FOR DELETE TO lims_app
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
  );

REVOKE ALL ON TABLE public.media_recipe_ingredients FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.media_recipe_ingredients TO lims_app;

-- ============================================================================
-- 3. Media Preparation Batches (`public.media_batches`)
-- ============================================================================

CREATE TABLE public.media_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  batch_code text NOT NULL CHECK (
    batch_code = pg_catalog.btrim(batch_code)
    AND pg_catalog.char_length(batch_code) BETWEEN 2 AND 64
  ),
  recipe_id uuid NOT NULL,
  prepared_volume_ml numeric(14, 4) NOT NULL CHECK (prepared_volume_ml > 0),
  scaled_ingredients jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    pg_catalog.jsonb_typeof(scaled_ingredients) = 'array'
  ),
  measured_ph numeric(4, 2) NULL CHECK (
    measured_ph IS NULL OR (measured_ph >= 0 AND measured_ph <= 14)
  ),
  autoclave_temp_c numeric(5, 2) NULL CHECK (
    autoclave_temp_c IS NULL OR (autoclave_temp_c > 0 AND autoclave_temp_c <= 200)
  ),
  autoclave_duration_min integer NULL CHECK (
    autoclave_duration_min IS NULL OR (autoclave_duration_min >= 0 AND autoclave_duration_min <= 600)
  ),
  autoclave_cycle_code text NULL CHECK (
    autoclave_cycle_code IS NULL OR pg_catalog.char_length(pg_catalog.btrim(autoclave_cycle_code)) <= 80
  ),
  equipment_id uuid NULL,
  prepared_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  prepared_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NULL,
  status text NOT NULL DEFAULT 'prepared' CHECK (
    status IN ('prepared', 'in_use', 'exhausted', 'contaminated', 'discarded')
  ),
  notes text NULL CHECK (
    notes IS NULL OR pg_catalog.char_length(notes) <= 4000
  ),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_media_batches_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_media_batches_lab_code UNIQUE (lab_id, batch_code),
  CONSTRAINT fk_mb_recipe_same_lab FOREIGN KEY (recipe_id, lab_id)
    REFERENCES public.media_recipes(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_mb_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT chk_mb_expires_after_prepared CHECK (
    expires_at IS NULL OR expires_at >= prepared_at
  )
);

CREATE UNIQUE INDEX uq_media_batches_lab_upper_code
  ON public.media_batches (lab_id, pg_catalog.upper(batch_code));

CREATE INDEX idx_media_batches_lab_recipe_prepared
  ON public.media_batches (lab_id, recipe_id, prepared_at DESC);

CREATE INDEX idx_media_batches_lab_status
  ON public.media_batches (lab_id, status, prepared_at DESC);

CREATE INDEX idx_media_batches_lab_autoclave_cycle
  ON public.media_batches (lab_id, autoclave_cycle_code)
  WHERE autoclave_cycle_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_media_batches_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.prepared_at := COALESCE(NEW.prepared_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.recipe_id IS DISTINCT FROM OLD.recipe_id
       OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
       OR NEW.prepared_at IS DISTINCT FROM OLD.prepared_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_MEDIA_BATCH_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_media_batches_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_media_batches_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_media_batches_before_write() TO lims_app;

CREATE TRIGGER trg_media_batches_before_write
  BEFORE INSERT OR UPDATE ON public.media_batches
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_media_batches_before_write();

ALTER TABLE public.media_batches OWNER TO lims_owner;
ALTER TABLE public.media_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_batches FORCE ROW LEVEL SECURITY;

CREATE POLICY media_batches_owner_admin_policy ON public.media_batches
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY media_batches_select_policy ON public.media_batches
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY media_batches_insert_policy ON public.media_batches
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND prepared_by = (SELECT public.current_authenticated_user_id())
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

CREATE POLICY media_batches_update_policy ON public.media_batches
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

REVOKE ALL ON TABLE public.media_batches FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.media_batches TO lims_app;

-- ============================================================================
-- 4. Media Batch Stock Usages (`public.media_batch_stock_usages`, immutable)
-- ============================================================================

CREATE TABLE public.media_batch_stock_usages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  media_batch_id uuid NOT NULL,
  inventory_lot_id uuid NOT NULL,
  stock_movement_id uuid NOT NULL,
  deducted_quantity numeric(14, 4) NOT NULL CHECK (deducted_quantity > 0),
  unit_text text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(unit_text)) BETWEEN 1 AND 64
  ),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_mbsu_stock_movement UNIQUE (stock_movement_id),
  CONSTRAINT fk_mbsu_batch_same_lab FOREIGN KEY (media_batch_id, lab_id)
    REFERENCES public.media_batches(id, lab_id) ON DELETE CASCADE,
  CONSTRAINT fk_mbsu_lot_same_lab FOREIGN KEY (inventory_lot_id, lab_id)
    REFERENCES public.inventory_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_mbsu_movement_same_lab FOREIGN KEY (stock_movement_id, lab_id)
    REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_mbsu_lab_batch
  ON public.media_batch_stock_usages (lab_id, media_batch_id);

CREATE INDEX idx_mbsu_lab_lot
  ON public.media_batch_stock_usages (lab_id, inventory_lot_id);

CREATE OR REPLACE FUNCTION public.fn_media_batch_stock_usages_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_MEDIA_BATCH_STOCK_USAGE: Media batch stock usages cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_media_batch_stock_usages_immutable() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_media_batch_stock_usages_immutable() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_media_batch_stock_usages_immutable() TO lims_app;

CREATE TRIGGER trg_media_batch_stock_usages_immutable
  BEFORE UPDATE OR DELETE ON public.media_batch_stock_usages
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_media_batch_stock_usages_immutable();

ALTER TABLE public.media_batch_stock_usages OWNER TO lims_owner;
ALTER TABLE public.media_batch_stock_usages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_batch_stock_usages FORCE ROW LEVEL SECURITY;

CREATE POLICY media_batch_stock_usages_owner_admin_policy ON public.media_batch_stock_usages
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY media_batch_stock_usages_select_policy ON public.media_batch_stock_usages
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY media_batch_stock_usages_insert_policy ON public.media_batch_stock_usages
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

REVOKE ALL ON TABLE public.media_batch_stock_usages FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.media_batch_stock_usages TO lims_app;

-- ============================================================================
-- 5. Backwards-Compatible Extensions on `public.in_vitro_cultures`
-- ============================================================================

ALTER TABLE public.in_vitro_cultures
  ADD COLUMN IF NOT EXISTS media_batch_id uuid NULL,
  ADD COLUMN IF NOT EXISTS contamination_agent varchar(32) NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS contamination_detected_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS contamination_notes text NULL;

ALTER TABLE public.in_vitro_cultures
  ADD CONSTRAINT chk_ivc_contamination_agent CHECK (
    contamination_agent IN (
      'none',
      'bacterial',
      'fungal',
      'endophytic',
      'yeast',
      'mixed',
      'unknown'
    )
  );

ALTER TABLE public.in_vitro_cultures
  ADD CONSTRAINT fk_ivc_media_batch_same_lab FOREIGN KEY (media_batch_id, lab_id)
    REFERENCES public.media_batches(id, lab_id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_in_vitro_cultures_lab_media_batch
  ON public.in_vitro_cultures (lab_id, media_batch_id)
  WHERE media_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_in_vitro_cultures_lab_contamination_agent
  ON public.in_vitro_cultures (lab_id, contamination_agent);
