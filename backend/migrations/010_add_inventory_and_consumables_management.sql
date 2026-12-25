-- Migration 010: Y6 Laboratory Inventory, Lots, Storage Locations, Stock Movements & RLS
-- Adds lab-scoped inventory items, independent lot/batch tracking, hierarchical storage
-- locations with move history, immutable atomic stock movements, experiment/ELN links,
-- and strict least-privilege RLS policies.

-- ============================================================================
-- 1. Storage Locations (Hierarchical within a Lab)
-- ============================================================================

CREATE TABLE public.storage_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  parent_location_id uuid NULL,
  location_code varchar(64) NOT NULL,
  name varchar(200) NOT NULL,
  location_type varchar(32) NOT NULL CHECK (
    location_type IN (
      'room',
      'cabinet',
      'shelf',
      'drawer',
      'refrigerator',
      'freezer',
      'other'
    )
  ),
  temperature_condition varchar(120) NULL,
  description text NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_storage_locations_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_storage_locations_lab_code UNIQUE (lab_id, location_code),
  CONSTRAINT chk_storage_locations_not_self_parent CHECK (
    parent_location_id IS NULL OR parent_location_id <> id
  ),
  CONSTRAINT fk_storage_locations_parent_same_lab FOREIGN KEY (parent_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_storage_locations_lab_type
  ON public.storage_locations(lab_id, location_type, is_active, name);

CREATE INDEX idx_storage_locations_parent
  ON public.storage_locations(lab_id, parent_location_id);

-- ============================================================================
-- 2. Inventory Items (Chemicals, Media Components, Consumables, etc.)
-- ============================================================================

CREATE TABLE public.inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  item_code varchar(64) NOT NULL,
  name varchar(240) NOT NULL,
  category varchar(120) NOT NULL,
  material_type varchar(32) NOT NULL CHECK (
    material_type IN (
      'chemical',
      'consumable',
      'media_component',
      'biological_material',
      'lab_ware',
      'other'
    )
  ),
  manufacturer varchar(180) NULL,
  supplier varchar(180) NULL,
  catalog_number varchar(120) NULL,
  cas_number varchar(64) NULL,
  molecular_formula varchar(120) NULL,
  molecular_weight varchar(64) NULL,
  purity_or_concentration varchar(120) NULL,
  base_unit varchar(40) NOT NULL,
  critical_stock_level numeric(14, 4) NOT NULL DEFAULT 0 CHECK (critical_stock_level >= 0),
  storage_conditions varchar(240) NULL,
  hazard_info text NULL,
  description text NULL,
  status varchar(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  archived_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventory_items_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_inventory_items_lab_code UNIQUE (lab_id, item_code)
);

CREATE INDEX idx_inventory_items_lab_status_type
  ON public.inventory_items(lab_id, status, material_type, category);

CREATE INDEX idx_inventory_items_lab_name
  ON public.inventory_items(lab_id, name);

-- ============================================================================
-- 3. Inventory Lots / Batches (Independent per-lot tracking)
-- ============================================================================

CREATE TABLE public.inventory_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  inventory_item_id uuid NOT NULL,
  lot_number varchar(120) NOT NULL,
  manufacturer varchar(180) NULL,
  supplier varchar(180) NULL,
  purchase_date date NULL,
  received_date date NULL,
  expiration_date date NULL,
  opened_date date NULL,
  initial_quantity numeric(14, 4) NOT NULL CHECK (initial_quantity >= 0),
  current_quantity numeric(14, 4) NOT NULL DEFAULT 0 CHECK (current_quantity >= 0),
  unit varchar(40) NOT NULL,
  purity_or_concentration varchar(120) NULL,
  storage_location_id uuid NULL,
  status varchar(24) NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'quarantined', 'depleted', 'expired', 'archived')
  ),
  document_reference varchar(240) NULL,
  notes text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventory_lots_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_inventory_lots_id_lab_item UNIQUE (id, lab_id, inventory_item_id),
  CONSTRAINT uq_inventory_lots_lab_item_lot_number UNIQUE (lab_id, inventory_item_id, lot_number),
  CONSTRAINT fk_inventory_lots_item_same_lab FOREIGN KEY (inventory_item_id, lab_id)
    REFERENCES public.inventory_items(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_lots_location_same_lab FOREIGN KEY (storage_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_inventory_lots_lab_item_status
  ON public.inventory_lots(lab_id, inventory_item_id, status);

CREATE INDEX idx_inventory_lots_lab_expiration
  ON public.inventory_lots(lab_id, expiration_date)
  WHERE expiration_date IS NOT NULL;

CREATE INDEX idx_inventory_lots_lab_location
  ON public.inventory_lots(lab_id, storage_location_id)
  WHERE storage_location_id IS NOT NULL;

-- ============================================================================
-- 4. Lot Storage Location History (Immutable)
-- ============================================================================

CREATE TABLE public.inventory_lot_location_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  lot_id uuid NOT NULL,
  from_location_id uuid NULL,
  to_location_id uuid NULL,
  moved_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  moved_at timestamptz NOT NULL DEFAULT now(),
  reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_lot_location_history_lot_same_lab FOREIGN KEY (lot_id, lab_id)
    REFERENCES public.inventory_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_lot_location_history_from_same_lab FOREIGN KEY (from_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_lot_location_history_to_same_lab FOREIGN KEY (to_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_lot_location_history_lot_moved_at
  ON public.inventory_lot_location_history(lab_id, lot_id, moved_at DESC);

-- ============================================================================
-- 5. Inventory Stock Movements (Immutable, Atomic Ledger)
-- ============================================================================

CREATE TABLE public.inventory_stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  inventory_item_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  movement_type varchar(32) NOT NULL CHECK (
    movement_type IN (
      'initial_stock',
      'purchase_receipt',
      'lab_use',
      'experiment_use',
      'eln_use',
      'return_in',
      'loss_waste',
      'disposal',
      'count_adjustment',
      'transfer_out',
      'transfer_in',
      'reversal'
    )
  ),
  direction smallint NOT NULL CHECK (direction IN (1, -1)),
  quantity numeric(14, 4) NOT NULL CHECK (quantity > 0),
  unit varchar(40) NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  project_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  reverses_movement_id uuid NULL,
  transfer_peer_lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  quantity_before numeric(14, 4) NOT NULL DEFAULT 0 CHECK (quantity_before >= 0),
  quantity_after numeric(14, 4) NOT NULL DEFAULT 0 CHECK (quantity_after >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventory_stock_movements_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_stock_movements_item_same_lab FOREIGN KEY (inventory_item_id, lab_id)
    REFERENCES public.inventory_items(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_movements_lot_same_lab FOREIGN KEY (lot_id, lab_id, inventory_item_id)
    REFERENCES public.inventory_lots(id, lab_id, inventory_item_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_movements_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_movements_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_movements_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_movements_reverses_same_lab FOREIGN KEY (reverses_movement_id, lab_id)
    REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_inventory_stock_movements_reverses_id
  ON public.inventory_stock_movements(reverses_movement_id)
  WHERE reverses_movement_id IS NOT NULL;

CREATE INDEX idx_stock_movements_lab_occurred
  ON public.inventory_stock_movements(lab_id, occurred_at DESC, created_at DESC);

CREATE INDEX idx_stock_movements_lot_occurred
  ON public.inventory_stock_movements(lab_id, lot_id, occurred_at DESC);

CREATE INDEX idx_stock_movements_item_occurred
  ON public.inventory_stock_movements(lab_id, inventory_item_id, occurred_at DESC);

CREATE INDEX idx_stock_movements_experiment
  ON public.inventory_stock_movements(lab_id, experiment_id)
  WHERE experiment_id IS NOT NULL;

CREATE INDEX idx_stock_movements_eln_entry
  ON public.inventory_stock_movements(lab_id, eln_entry_id)
  WHERE eln_entry_id IS NOT NULL;

-- ============================================================================
-- 6. Integrity, Atomicity & Immutability Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_inventory_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_inventory_set_updated_at() OWNER TO lims_owner;

CREATE TRIGGER trg_storage_locations_updated_at
  BEFORE UPDATE ON public.storage_locations
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_inventory_set_updated_at();

CREATE TRIGGER trg_inventory_items_updated_at
  BEFORE UPDATE ON public.inventory_items
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_inventory_set_updated_at();

CREATE TRIGGER trg_inventory_lots_updated_at
  BEFORE UPDATE ON public.inventory_lots
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_inventory_set_updated_at();

-- Prevent uncontrolled direct updates to inventory_lots.current_quantity
CREATE OR REPLACE FUNCTION public.fn_inventory_lots_guard_quantity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.current_quantity IS DISTINCT FROM OLD.current_quantity THEN
    IF COALESCE(pg_catalog.current_setting('app.allow_lot_quantity_mutation', true), '') <> '1' THEN
      RAISE EXCEPTION 'DIRECT_LOT_QUANTITY_UPDATE_FORBIDDEN: current_quantity can only change via inventory_stock_movements'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_inventory_lots_guard_quantity() OWNER TO lims_owner;

CREATE TRIGGER trg_inventory_lots_guard_quantity
  BEFORE UPDATE ON public.inventory_lots
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_inventory_lots_guard_quantity();

-- Atomic stock movement trigger: locks lot FOR UPDATE, prevents negative stock,
-- computes quantity_before/quantity_after, updates lot quantity & depleted/active status.
CREATE OR REPLACE FUNCTION public.fn_inventory_stock_movements_apply_atomic()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_lot_qty numeric(14, 4);
  v_lot_unit varchar(40);
  v_lot_status varchar(24);
  v_next_qty numeric(14, 4);
  v_new_status varchar(24);
  v_orig record;
BEGIN
  SELECT l.current_quantity, l.unit, l.status
    INTO v_lot_qty, v_lot_unit, v_lot_status
  FROM public.inventory_lots l
  WHERE l.id = NEW.lot_id
    AND l.lab_id = NEW.lab_id
    AND l.inventory_item_id = NEW.inventory_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LOT_NOT_FOUND: lot % not found for item % in lab %',
      NEW.lot_id, NEW.inventory_item_id, NEW.lab_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NEW.unit <> v_lot_unit THEN
    RAISE EXCEPTION 'MOVEMENT_UNIT_MISMATCH: movement unit % does not match lot unit %',
      NEW.unit, v_lot_unit
      USING ERRCODE = '22023';
  END IF;

  IF v_lot_status = 'archived' THEN
    RAISE EXCEPTION 'LOT_ARCHIVED: archived lot % cannot accept stock movements', NEW.lot_id
      USING ERRCODE = '22023';
  END IF;

  IF NEW.direction = -1
     AND v_lot_status IN ('quarantined', 'expired')
     AND NEW.movement_type NOT IN ('disposal', 'loss_waste', 'count_adjustment', 'reversal') THEN
    RAISE EXCEPTION 'LOT_NOT_AVAILABLE_FOR_ISSUE: lot % has status %', NEW.lot_id, v_lot_status
      USING ERRCODE = '22023';
  END IF;

  IF NEW.reverses_movement_id IS NOT NULL THEN
    SELECT m.id, m.lot_id, m.inventory_item_id, m.direction, m.quantity, m.movement_type
      INTO v_orig
    FROM public.inventory_stock_movements m
    WHERE m.id = NEW.reverses_movement_id
      AND m.lab_id = NEW.lab_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'REVERSAL_TARGET_NOT_FOUND: movement % not found in lab %',
        NEW.reverses_movement_id, NEW.lab_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_orig.lot_id <> NEW.lot_id OR v_orig.inventory_item_id <> NEW.inventory_item_id THEN
      RAISE EXCEPTION 'REVERSAL_LOT_MISMATCH: reversal must reference same lot and item'
        USING ERRCODE = '22023';
    END IF;

    IF NEW.direction <> -v_orig.direction OR NEW.quantity <> v_orig.quantity THEN
      RAISE EXCEPTION 'REVERSAL_AMOUNT_MISMATCH: reversal must negate exact direction and quantity'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_next_qty := v_lot_qty + (NEW.direction * NEW.quantity);

  IF v_next_qty < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK: lot % has %, requested %',
      NEW.lot_id, v_lot_qty, NEW.quantity
      USING ERRCODE = '22023';
  END IF;

  NEW.quantity_before := v_lot_qty;
  NEW.quantity_after := v_next_qty;

  v_new_status := v_lot_status;
  IF v_next_qty = 0 AND v_lot_status = 'active' THEN
    v_new_status := 'depleted';
  ELSIF v_next_qty > 0 AND v_lot_status = 'depleted' THEN
    v_new_status := 'active';
  END IF;

  PERFORM pg_catalog.set_config('app.allow_lot_quantity_mutation', '1', true);
  UPDATE public.inventory_lots
  SET current_quantity = v_next_qty,
      status = v_new_status
  WHERE id = NEW.lot_id;
  PERFORM pg_catalog.set_config('app.allow_lot_quantity_mutation', '0', true);

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_inventory_stock_movements_apply_atomic() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_inventory_stock_movements_apply_atomic() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_inventory_stock_movements_apply_atomic() TO lims_app;

CREATE TRIGGER trg_inventory_stock_movements_apply_atomic
  BEFORE INSERT ON public.inventory_stock_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_inventory_stock_movements_apply_atomic();

-- Immutable stock movements (no UPDATE or DELETE allowed)
CREATE OR REPLACE FUNCTION public.fn_prevent_stock_movement_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_STOCK_MOVEMENT: stock movements cannot be updated or deleted; create a reversal movement instead'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_stock_movement_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_inventory_stock_movements_immutable
  BEFORE UPDATE OR DELETE ON public.inventory_stock_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_stock_movement_mutation();

-- Immutable location history (no UPDATE or DELETE allowed)
CREATE OR REPLACE FUNCTION public.fn_prevent_location_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_LOCATION_HISTORY: lot location history records cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_location_history_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_inventory_lot_location_history_immutable
  BEFORE UPDATE OR DELETE ON public.inventory_lot_location_history
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_location_history_mutation();

-- ============================================================================
-- 7. Session-Bound Authorization Helper Function for Inventory RLS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_write_inventory_in_current_lab()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.lab_memberships lm
    WHERE lm.user_id = public.current_authenticated_user_id()
      AND lm.lab_id = public.current_authenticated_lab_id()
      AND lm.is_active = true
      AND lm.role IN ('lab_admin', 'principal_investigator', 'researcher', 'analyst', 'technician')
  );
$$;

ALTER FUNCTION public.app_can_write_inventory_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_inventory_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_inventory_in_current_lab() TO lims_app;

-- ============================================================================
-- 8. Row Level Security (FORCE ROW LEVEL SECURITY on all Y6 tables)
-- ============================================================================

ALTER TABLE public.storage_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_locations FORCE ROW LEVEL SECURITY;

CREATE POLICY storage_locations_owner_admin_policy ON public.storage_locations
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY storage_locations_select_policy ON public.storage_locations
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY storage_locations_insert_policy ON public.storage_locations
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

CREATE POLICY storage_locations_update_policy ON public.storage_locations
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_inventory_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items FORCE ROW LEVEL SECURITY;

CREATE POLICY inventory_items_owner_admin_policy ON public.inventory_items
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY inventory_items_select_policy ON public.inventory_items
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY inventory_items_insert_policy ON public.inventory_items
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

CREATE POLICY inventory_items_update_policy ON public.inventory_items
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_inventory_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

ALTER TABLE public.inventory_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_lots FORCE ROW LEVEL SECURITY;

CREATE POLICY inventory_lots_owner_admin_policy ON public.inventory_lots
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY inventory_lots_select_policy ON public.inventory_lots
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY inventory_lots_insert_policy ON public.inventory_lots
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

CREATE POLICY inventory_lots_update_policy ON public.inventory_lots
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_inventory_in_current_lab()
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

ALTER TABLE public.inventory_lot_location_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_lot_location_history FORCE ROW LEVEL SECURITY;

CREATE POLICY inventory_lot_location_history_owner_admin_policy ON public.inventory_lot_location_history
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY inventory_lot_location_history_select_policy ON public.inventory_lot_location_history
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY inventory_lot_location_history_insert_policy ON public.inventory_lot_location_history
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND moved_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_inventory_in_current_lab()
  );

ALTER TABLE public.inventory_stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_stock_movements FORCE ROW LEVEL SECURITY;

CREATE POLICY inventory_stock_movements_owner_admin_policy ON public.inventory_stock_movements
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY inventory_stock_movements_select_policy ON public.inventory_stock_movements
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

CREATE POLICY inventory_stock_movements_insert_policy ON public.inventory_stock_movements
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND performed_by_user_id = public.current_authenticated_user_id()
    AND public.app_can_write_inventory_in_current_lab()
    AND (
      experiment_id IS NULL
      OR public.app_can_read_experiment_in_current_lab(experiment_id, lab_id)
    )
    AND (
      eln_entry_id IS NULL
      OR public.app_can_read_eln_entry_in_current_lab(eln_entry_id, lab_id)
    )
  );

-- ============================================================================
-- 9. Least-Privilege Grants for lims_app & Ownership
-- ============================================================================

ALTER TABLE public.storage_locations OWNER TO lims_owner;
ALTER TABLE public.inventory_items OWNER TO lims_owner;
ALTER TABLE public.inventory_lots OWNER TO lims_owner;
ALTER TABLE public.inventory_lot_location_history OWNER TO lims_owner;
ALTER TABLE public.inventory_stock_movements OWNER TO lims_owner;

REVOKE ALL ON TABLE
  public.storage_locations,
  public.inventory_items,
  public.inventory_lots,
  public.inventory_lot_location_history,
  public.inventory_stock_movements
FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON TABLE public.storage_locations TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.inventory_items TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.inventory_lots TO lims_app;
GRANT SELECT, INSERT ON TABLE public.inventory_lot_location_history TO lims_app;
GRANT SELECT, INSERT ON TABLE public.inventory_stock_movements TO lims_app;
