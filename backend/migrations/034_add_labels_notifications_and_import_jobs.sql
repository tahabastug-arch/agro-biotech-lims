-- ============================================================================
-- Migration: 034_add_labels_notifications_and_import_jobs.sql
-- Purpose: Phase 2 — Label Templates (PDF A4 / Thermal ZPL) & Unified
--          User Notifications with strict session-bound FORCE RLS policies.
-- ============================================================================

-- ============================================================================
-- 1. Label Templates (`public.label_templates`)
-- ============================================================================

CREATE TABLE public.label_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 200
  ),
  target_type text NOT NULL CHECK (
    target_type IN (
      'sample',
      'inventory_lot',
      'in_vitro_culture',
      'equipment',
      'storage_container'
    )
  ),
  format text NOT NULL CHECK (
    format IN ('pdf_a4', 'zpl')
  ),
  barcode_type text NOT NULL DEFAULT 'code128' CHECK (
    barcode_type IN ('code128', 'qr', 'datamatrix')
  ),
  width_mm numeric(6, 2) NOT NULL CHECK (width_mm >= 10 AND width_mm <= 210),
  height_mm numeric(6, 2) NOT NULL CHECK (height_mm >= 8 AND height_mm <= 297),
  columns_per_row integer NOT NULL DEFAULT 1 CHECK (columns_per_row BETWEEN 1 AND 10),
  layout_config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(layout_config) = 'object'
  ),
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_label_templates_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_label_templates_lab_code UNIQUE (lab_id, code)
);

CREATE UNIQUE INDEX uq_label_templates_lab_upper_code
  ON public.label_templates (lab_id, pg_catalog.upper(code));

CREATE UNIQUE INDEX uq_label_templates_default_target_format
  ON public.label_templates (lab_id, target_type, format)
  WHERE is_default = true AND is_active = true;

CREATE INDEX idx_label_templates_lab_target_active
  ON public.label_templates (lab_id, target_type, format, is_active);

CREATE OR REPLACE FUNCTION public.fn_label_templates_before_write()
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
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_LABEL_TEMPLATE_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_label_templates_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_label_templates_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_label_templates_before_write() TO lims_app;

CREATE TRIGGER trg_label_templates_before_write
  BEFORE INSERT OR UPDATE ON public.label_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_label_templates_before_write();

-- Ownership, FORCE RLS & least-privilege grants
ALTER TABLE public.label_templates OWNER TO lims_owner;

ALTER TABLE public.label_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.label_templates FORCE ROW LEVEL SECURITY;

CREATE POLICY label_templates_owner_admin_policy ON public.label_templates
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY label_templates_select_policy ON public.label_templates
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY label_templates_insert_policy ON public.label_templates
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by_user_id = (SELECT public.current_authenticated_user_id())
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

CREATE POLICY label_templates_update_policy ON public.label_templates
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

REVOKE ALL ON TABLE public.label_templates FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.label_templates TO lims_app;

-- ============================================================================
-- 2. Unified User Notifications (`public.user_notifications`)
-- ============================================================================

CREATE TABLE public.user_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  category text NOT NULL CHECK (
    category IN ('inventory', 'equipment', 'plant_storage', 'quality', 'admin', 'system')
  ),
  severity text NOT NULL DEFAULT 'info' CHECK (
    severity IN ('info', 'warning', 'critical')
  ),
  title text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 2 AND 240
  ),
  message text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(message)) BETWEEN 2 AND 2000
  ),
  entity_type text NULL CHECK (
    entity_type IS NULL OR pg_catalog.char_length(entity_type) <= 80
  ),
  entity_id text NULL CHECK (
    entity_id IS NULL OR pg_catalog.char_length(entity_id) <= 120
  ),
  dedup_key text NULL CHECK (
    dedup_key IS NULL OR pg_catalog.char_length(dedup_key) <= 200
  ),
  read_at timestamptz NULL,
  dismissed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE UNIQUE INDEX uq_user_notifications_dedup
  ON public.user_notifications (lab_id, user_id, dedup_key)
  WHERE dedup_key IS NOT NULL;

CREATE INDEX idx_user_notifications_user_unread
  ON public.user_notifications (lab_id, user_id, created_at DESC)
  WHERE dismissed_at IS NULL;

CREATE INDEX idx_user_notifications_category
  ON public.user_notifications (lab_id, user_id, category, created_at DESC);

CREATE OR REPLACE FUNCTION public.fn_user_notifications_before_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.category IS DISTINCT FROM OLD.category
     OR NEW.severity IS DISTINCT FROM OLD.severity
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.message IS DISTINCT FROM OLD.message
     OR NEW.entity_type IS DISTINCT FROM OLD.entity_type
     OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
     OR NEW.dedup_key IS DISTINCT FROM OLD.dedup_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'IMMUTABLE_USER_NOTIFICATION_COLUMN'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_user_notifications_before_update() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_user_notifications_before_update() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_user_notifications_before_update() TO lims_app;

CREATE TRIGGER trg_user_notifications_before_update
  BEFORE UPDATE ON public.user_notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_user_notifications_before_update();

-- Ownership, FORCE RLS & least-privilege grants
ALTER TABLE public.user_notifications OWNER TO lims_owner;

ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_notifications FORCE ROW LEVEL SECURITY;

CREATE POLICY user_notifications_owner_admin_policy ON public.user_notifications
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY user_notifications_select_policy ON public.user_notifications
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY user_notifications_insert_policy ON public.user_notifications
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (
      user_id = (SELECT public.current_authenticated_user_id())
      OR (SELECT public.app_current_user_lab_role()) IN (
        'lab_admin',
        'principal_investigator',
        'quality_manager'
      )
    )
  );

CREATE POLICY user_notifications_update_policy ON public.user_notifications
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

REVOKE ALL ON TABLE public.user_notifications FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.user_notifications TO lims_app;
