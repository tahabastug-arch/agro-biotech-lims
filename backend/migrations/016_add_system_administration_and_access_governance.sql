-- ============================================================================
-- Migration: 016_add_system_administration_and_access_governance.sql
-- Purpose: Y12 System Administration & Access Governance
--          - Platform admin flag & user login/activity timestamps
--          - quality_manager role support in lab_memberships
--          - Lab invitations (SHA-256 hashed single-use expiring tokens)
--          - Immutable membership & project access history tables
--          - Role-permission matrix, system settings, lab settings, admin notifications
--          - Narrowly scoped SECURITY DEFINER governance functions (lims_owner)
--          - RLS policies & least-privilege grants for lims_app
-- ============================================================================

-- 1. Extend public.users with platform admin & activity columns (no password_hash exposure)
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS is_platform_admin boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_activity_at timestamptz;

GRANT SELECT (id, email, full_name, title, is_active, is_platform_admin, last_login_at, last_activity_at, created_at, updated_at)
  ON TABLE public.users TO lims_app;

-- 2. Extend lab_memberships role constraint to include quality_manager
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'lab_memberships'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%role%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.lab_memberships DROP CONSTRAINT %I', v_conname);
  END IF;
END
$$;

ALTER TABLE public.lab_memberships
  ADD CONSTRAINT lab_memberships_role_check
  CHECK (
    role IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'quality_manager',
      'viewer'
    )
  );

-- 3. Platform admin helper (session-bound, SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.app_is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = public.current_authenticated_user_id()
      AND u.is_active = true
      AND u.is_platform_admin = true
  );
$$;

ALTER FUNCTION public.app_is_platform_admin() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_is_platform_admin() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_is_platform_admin() TO lims_app;

-- 4. Refine SELECT RLS policies on core tables for Platform Admin & Lab Admin governance
DROP POLICY IF EXISTS labs_select_member_only ON public.labs;
CREATE POLICY labs_select_member_only ON public.labs
  FOR SELECT
  TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      is_active = true
      AND EXISTS (
        SELECT 1
        FROM public.lab_memberships lm
        WHERE lm.lab_id = labs.id
          AND lm.user_id = public.app_current_user_id()
          AND lm.is_active = true
      )
    )
  );

DROP POLICY IF EXISTS lab_memberships_select_policy ON public.lab_memberships;
CREATE POLICY lab_memberships_select_policy ON public.lab_memberships
  FOR SELECT
  TO lims_app
  USING (
    public.app_is_platform_admin()
    OR user_id = public.app_current_user_id()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND (is_active = true OR public.app_current_user_lab_role() = 'lab_admin')
    )
  );

DROP POLICY IF EXISTS users_select_policy ON public.users;
CREATE POLICY users_select_policy ON public.users
  FOR SELECT
  TO lims_app
  USING (
    public.app_is_platform_admin()
    OR id = public.app_current_user_id()
    OR (
      public.app_is_active_member_of_current_lab()
      AND EXISTS (
        SELECT 1
        FROM public.lab_memberships lm
        WHERE lm.lab_id = public.app_current_lab_id()
          AND lm.user_id = users.id
          AND (lm.is_active = true OR public.app_current_user_lab_role() = 'lab_admin')
      )
    )
  );

DROP POLICY IF EXISTS audit_logs_insert_policy ON public.audit_logs;
CREATE POLICY audit_logs_insert_policy ON public.audit_logs
  FOR INSERT
  TO lims_app
  WITH CHECK (
    actor_user_id = public.app_current_user_id()
    AND (
      public.app_is_platform_admin()
      OR lab_id IS NULL
      OR (
        lab_id = public.app_current_lab_id()
        AND public.app_is_active_member_of_current_lab()
      )
    )
  );

DROP POLICY IF EXISTS audit_logs_select_policy ON public.audit_logs;
CREATE POLICY audit_logs_select_policy ON public.audit_logs
  FOR SELECT
  TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

-- 5. New Y12 Tables

-- 5.1 Lab Invitations (token_hash never exposed to lims_app SELECT)
CREATE TABLE IF NOT EXISTS public.lab_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  email text NOT NULL CHECK (email = lower(email) AND char_length(email) BETWEEN 5 AND 254),
  full_name text,
  role text NOT NULL CHECK (
    role IN ('lab_admin', 'principal_investigator', 'researcher', 'analyst', 'technician', 'quality_manager', 'viewer')
  ),
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  invited_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired')),
  expires_at timestamptz NOT NULL,
  accepted_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lab_invitations_lab_status ON public.lab_invitations (lab_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_lab_invitations_email_status ON public.lab_invitations (email, status);

-- 5.2 Immutable Membership History
CREATE TABLE IF NOT EXISTS public.membership_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('added', 'invited', 'accepted', 'declined', 'role_changed', 'deactivated', 'reactivated', 'removed')),
  previous_role text,
  new_role text,
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_membership_history_lab_created ON public.membership_history (lab_id, created_at DESC);

-- 5.3 Immutable Project Membership History
CREATE TABLE IF NOT EXISTS public.project_membership_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  lab_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('granted', 'role_changed', 'revoked')),
  previous_role text,
  new_role text,
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, lab_id) REFERENCES public.projects(id, lab_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_membership_history_lab ON public.project_membership_history (lab_id, project_id, created_at DESC);

-- Immutability trigger for membership & project access history
CREATE OR REPLACE FUNCTION public.prevent_governance_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_GOVERNANCE_HISTORY: history records cannot be updated or deleted'
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_governance_history_mutation() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.prevent_governance_history_mutation() FROM PUBLIC, lims_app;

DROP TRIGGER IF EXISTS trg_membership_history_immutable ON public.membership_history;
CREATE TRIGGER trg_membership_history_immutable
  BEFORE UPDATE OR DELETE ON public.membership_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_governance_history_mutation();

DROP TRIGGER IF EXISTS trg_project_membership_history_immutable ON public.project_membership_history;
CREATE TRIGGER trg_project_membership_history_immutable
  BEFORE UPDATE OR DELETE ON public.project_membership_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_governance_history_mutation();

-- 5.4 Role-Permission Matrix
CREATE TABLE IF NOT EXISTS public.role_permission_matrix (
  role_key text NOT NULL CHECK (
    role_key IN ('platform_admin', 'lab_admin', 'principal_investigator', 'researcher', 'analyst', 'technician', 'quality_manager', 'viewer')
  ),
  module_key text NOT NULL CHECK (
    module_key IN (
      'dashboard', 'projects', 'samples', 'experiments', 'eln', 'protocols',
      'inventory', 'equipment', 'datasets', 'analyses', 'plant_materials',
      'quality', 'controlled_documents', 'user_management', 'lab_management',
      'audit_logs', 'system_settings'
    )
  ),
  can_read boolean NOT NULL DEFAULT false,
  can_create boolean NOT NULL DEFAULT false,
  can_update boolean NOT NULL DEFAULT false,
  can_archive boolean NOT NULL DEFAULT false,
  can_approve boolean NOT NULL DEFAULT false,
  can_manage boolean NOT NULL DEFAULT false,
  can_export boolean NOT NULL DEFAULT false,
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_key, module_key)
);

-- 5.5 Platform System Settings & Lab Settings
CREATE TABLE IF NOT EXISTS public.system_settings (
  setting_key text PRIMARY KEY CHECK (char_length(setting_key) BETWEEN 2 AND 100),
  setting_value jsonb NOT NULL,
  value_type text NOT NULL CHECK (value_type IN ('string', 'number', 'boolean', 'json')),
  scope text NOT NULL DEFAULT 'platform' CHECK (scope IN ('platform')),
  description text NOT NULL,
  min_value numeric,
  max_value numeric,
  allowed_values jsonb,
  is_security_critical boolean NOT NULL DEFAULT false,
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lab_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  setting_key text NOT NULL CHECK (char_length(setting_key) BETWEEN 2 AND 100),
  setting_value jsonb NOT NULL,
  value_type text NOT NULL CHECK (value_type IN ('string', 'number', 'boolean', 'json')),
  description text NOT NULL,
  updated_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_id, setting_key)
);

-- 5.6 Governance Notifications
CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid REFERENCES public.labs(id) ON DELETE RESTRICT,
  recipient_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notification_type text NOT NULL CHECK (char_length(notification_type) BETWEEN 2 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 240),
  message text NOT NULL CHECK (char_length(message) BETWEEN 2 AND 2000),
  entity_type text,
  entity_id text,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_notifications_recipient ON public.admin_notifications (recipient_user_id, is_read, created_at DESC);

-- 6. Seed Default System Settings & Role Permission Matrix
INSERT INTO public.system_settings (setting_key, setting_value, value_type, description, min_value, max_value, allowed_values, is_security_critical)
VALUES
  ('default_page_size', '25'::jsonb, 'number', 'Listeleme ekranları için varsayılan sayfalama boyutu', 10, 100, NULL, false),
  ('date_format', '"YYYY-MM-DD"'::jsonb, 'string', 'Tarih gösterim biçimi', NULL, NULL, '["YYYY-MM-DD","DD.MM.YYYY","MM/DD/YYYY"]'::jsonb, false),
  ('timezone', '"Europe/Istanbul"'::jsonb, 'string', 'Varsayılan saat dilimi', NULL, NULL, NULL, false),
  ('language', '"tr"'::jsonb, 'string', 'Varsayılan arayüz dili', NULL, NULL, '["tr","en"]'::jsonb, false),
  ('document_review_default_days', '365'::jsonb, 'number', 'Kontrollü doküman varsayılan gözden geçirme süresi (gün)', 30, 1825, NULL, false),
  ('quality_risk_thresholds', '{"lowMax":15,"mediumMax":40,"highMax":75}'::jsonb, 'json', 'FMEA 5x5x5 risk seviyesi eşik değerleri', NULL, NULL, NULL, false),
  ('session_idle_timeout_minutes', '120'::jsonb, 'number', 'Oturum boşta kalma zaman aşımı (dakika)', 15, 1440, NULL, true),
  ('session_max_ttl_hours', '24'::jsonb, 'number', 'Azami oturum ömrü (saat)', 1, 168, NULL, true),
  ('invitation_expiry_hours', '72'::jsonb, 'number', 'Laboratuvar davet token geçerlilik süresi (saat)', 1, 336, NULL, true)
ON CONFLICT (setting_key) DO NOTHING;

-- Seed Role Permission Matrix across all 17 modules
INSERT INTO public.role_permission_matrix (role_key, module_key, can_read, can_create, can_update, can_archive, can_approve, can_manage, can_export)
SELECT r.role_key, m.module_key,
  -- can_read
  CASE
    WHEN r.role_key = 'platform_admin' THEN m.module_key IN ('dashboard','user_management','lab_management','audit_logs','system_settings')
    WHEN r.role_key = 'viewer' THEN m.module_key NOT IN ('user_management','lab_management','audit_logs','system_settings')
    WHEN r.role_key = 'quality_manager' THEN m.module_key NOT IN ('user_management','lab_management','system_settings')
    WHEN r.role_key IN ('lab_admin','principal_investigator') THEN true
    ELSE m.module_key NOT IN ('user_management','lab_management','audit_logs','system_settings')
  END,
  -- can_create
  CASE
    WHEN r.role_key = 'viewer' THEN false
    WHEN r.role_key = 'platform_admin' THEN m.module_key IN ('user_management','lab_management')
    WHEN r.role_key = 'quality_manager' THEN m.module_key IN ('quality','controlled_documents')
    WHEN r.role_key = 'lab_admin' THEN m.module_key NOT IN ('system_settings')
    WHEN r.role_key = 'principal_investigator' THEN m.module_key NOT IN ('user_management','lab_management','system_settings')
    ELSE m.module_key IN ('samples','experiments','eln','protocols','inventory','equipment','datasets','analyses','plant_materials','quality','controlled_documents')
  END,
  -- can_update
  CASE
    WHEN r.role_key = 'viewer' THEN false
    WHEN r.role_key = 'platform_admin' THEN m.module_key IN ('user_management','lab_management','system_settings')
    WHEN r.role_key = 'quality_manager' THEN m.module_key IN ('quality','controlled_documents')
    WHEN r.role_key = 'lab_admin' THEN m.module_key NOT IN ('system_settings')
    WHEN r.role_key = 'principal_investigator' THEN m.module_key NOT IN ('user_management','lab_management','system_settings')
    ELSE m.module_key IN ('samples','experiments','eln','protocols','inventory','equipment','datasets','analyses','plant_materials','quality','controlled_documents')
  END,
  -- can_archive
  CASE
    WHEN r.role_key IN ('lab_admin','principal_investigator') THEN m.module_key NOT IN ('user_management','lab_management','system_settings','audit_logs')
    WHEN r.role_key = 'quality_manager' THEN m.module_key IN ('quality','controlled_documents')
    ELSE false
  END,
  -- can_approve
  CASE
    WHEN r.role_key IN ('lab_admin','principal_investigator') THEN m.module_key IN ('eln','protocols','datasets','quality','controlled_documents')
    WHEN r.role_key = 'quality_manager' THEN m.module_key IN ('quality','controlled_documents')
    ELSE false
  END,
  -- can_manage
  CASE
    WHEN r.role_key = 'platform_admin' THEN m.module_key IN ('user_management','lab_management','system_settings','audit_logs')
    WHEN r.role_key = 'lab_admin' THEN m.module_key IN ('user_management','lab_management','projects','audit_logs','system_settings')
    WHEN r.role_key = 'quality_manager' THEN m.module_key IN ('quality','controlled_documents')
    ELSE false
  END,
  -- can_export
  CASE
    WHEN r.role_key = 'viewer' THEN false
    WHEN r.role_key = 'platform_admin' THEN m.module_key IN ('audit_logs','user_management','lab_management')
    WHEN r.role_key IN ('lab_admin','principal_investigator') THEN m.module_key IN ('samples','datasets','analyses','quality','audit_logs')
    WHEN r.role_key = 'quality_manager' THEN m.module_key IN ('quality','controlled_documents')
    ELSE m.module_key IN ('samples','datasets','analyses')
  END
FROM (
  VALUES ('platform_admin'),('lab_admin'),('principal_investigator'),('researcher'),('analyst'),('technician'),('quality_manager'),('viewer')
) AS r(role_key)
CROSS JOIN (
  VALUES ('dashboard'),('projects'),('samples'),('experiments'),('eln'),('protocols'),
         ('inventory'),('equipment'),('datasets'),('analyses'),('plant_materials'),
         ('quality'),('controlled_documents'),('user_management'),('lab_management'),
         ('audit_logs'),('system_settings')
) AS m(module_key)
ON CONFLICT (role_key, module_key) DO NOTHING;

-- 7. Ownership, FORCE RLS & Least-Privilege Grants on New Tables
ALTER TABLE public.lab_invitations OWNER TO lims_owner;
ALTER TABLE public.membership_history OWNER TO lims_owner;
ALTER TABLE public.project_membership_history OWNER TO lims_owner;
ALTER TABLE public.role_permission_matrix OWNER TO lims_owner;
ALTER TABLE public.system_settings OWNER TO lims_owner;
ALTER TABLE public.lab_settings OWNER TO lims_owner;
ALTER TABLE public.admin_notifications OWNER TO lims_owner;

ALTER TABLE public.lab_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_invitations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.membership_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membership_history FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_membership_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_membership_history FORCE ROW LEVEL SECURITY;
ALTER TABLE public.role_permission_matrix ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permission_matrix FORCE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lab_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.admin_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_notifications FORCE ROW LEVEL SECURITY;

-- RLS Policies for new tables
DROP POLICY IF EXISTS lab_invitations_owner_admin_policy ON public.lab_invitations;
CREATE POLICY lab_invitations_owner_admin_policy ON public.lab_invitations FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS membership_history_owner_admin_policy ON public.membership_history;
CREATE POLICY membership_history_owner_admin_policy ON public.membership_history FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS project_membership_history_owner_admin_policy ON public.project_membership_history;
CREATE POLICY project_membership_history_owner_admin_policy ON public.project_membership_history FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS role_permission_matrix_owner_admin_policy ON public.role_permission_matrix;
CREATE POLICY role_permission_matrix_owner_admin_policy ON public.role_permission_matrix FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS system_settings_owner_admin_policy ON public.system_settings;
CREATE POLICY system_settings_owner_admin_policy ON public.system_settings FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS lab_settings_owner_admin_policy ON public.lab_settings;
CREATE POLICY lab_settings_owner_admin_policy ON public.lab_settings FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS admin_notifications_owner_admin_policy ON public.admin_notifications;
CREATE POLICY admin_notifications_owner_admin_policy ON public.admin_notifications FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS lab_invitations_select_policy ON public.lab_invitations;
CREATE POLICY lab_invitations_select_policy ON public.lab_invitations
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() = 'lab_admin'
    )
    OR lower(email) = (SELECT lower(u.email) FROM public.users u WHERE u.id = public.app_current_user_id())
  );

DROP POLICY IF EXISTS membership_history_select_policy ON public.membership_history;
CREATE POLICY membership_history_select_policy ON public.membership_history
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

DROP POLICY IF EXISTS project_membership_history_select_policy ON public.project_membership_history;
CREATE POLICY project_membership_history_select_policy ON public.project_membership_history
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

DROP POLICY IF EXISTS role_permission_matrix_select_policy ON public.role_permission_matrix;
CREATE POLICY role_permission_matrix_select_policy ON public.role_permission_matrix
  FOR SELECT TO lims_app
  USING (public.app_current_user_id() IS NOT NULL);

DROP POLICY IF EXISTS role_permission_matrix_update_policy ON public.role_permission_matrix;
CREATE POLICY role_permission_matrix_update_policy ON public.role_permission_matrix
  FOR UPDATE TO lims_app
  USING (public.app_is_platform_admin())
  WITH CHECK (public.app_is_platform_admin());

DROP POLICY IF EXISTS system_settings_select_policy ON public.system_settings;
CREATE POLICY system_settings_select_policy ON public.system_settings
  FOR SELECT TO lims_app
  USING (public.app_current_user_id() IS NOT NULL);

DROP POLICY IF EXISTS system_settings_update_policy ON public.system_settings;
CREATE POLICY system_settings_update_policy ON public.system_settings
  FOR UPDATE TO lims_app
  USING (public.app_is_platform_admin())
  WITH CHECK (public.app_is_platform_admin());

DROP POLICY IF EXISTS lab_settings_select_policy ON public.lab_settings;
CREATE POLICY lab_settings_select_policy ON public.lab_settings
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS lab_settings_write_policy ON public.lab_settings;
CREATE POLICY lab_settings_write_policy ON public.lab_settings
  FOR ALL TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() = 'lab_admin'
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() = 'lab_admin'
    )
  );

DROP POLICY IF EXISTS admin_notifications_select_policy ON public.admin_notifications;
CREATE POLICY admin_notifications_select_policy ON public.admin_notifications
  FOR SELECT TO lims_app
  USING (recipient_user_id = public.app_current_user_id());

DROP POLICY IF EXISTS admin_notifications_update_policy ON public.admin_notifications;
CREATE POLICY admin_notifications_update_policy ON public.admin_notifications
  FOR UPDATE TO lims_app
  USING (recipient_user_id = public.app_current_user_id())
  WITH CHECK (recipient_user_id = public.app_current_user_id());

DROP POLICY IF EXISTS admin_notifications_insert_policy ON public.admin_notifications;
CREATE POLICY admin_notifications_insert_policy ON public.admin_notifications
  FOR INSERT TO lims_app
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

-- Grants (NO DELETE, NO TRUNCATE, NO token_hash SELECT on lab_invitations!)
REVOKE ALL ON TABLE public.lab_invitations FROM PUBLIC, lims_app;
GRANT SELECT (id, lab_id, email, full_name, role, invited_by_user_id, status, expires_at, accepted_by_user_id, accepted_at, revoked_at, created_at, updated_at)
  ON TABLE public.lab_invitations TO lims_app;

REVOKE ALL ON TABLE public.membership_history FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.membership_history TO lims_app;

REVOKE ALL ON TABLE public.project_membership_history FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.project_membership_history TO lims_app;

REVOKE ALL ON TABLE public.role_permission_matrix FROM PUBLIC, lims_app;
GRANT SELECT, UPDATE ON TABLE public.role_permission_matrix TO lims_app;

REVOKE ALL ON TABLE public.system_settings FROM PUBLIC, lims_app;
GRANT SELECT, UPDATE ON TABLE public.system_settings TO lims_app;

REVOKE ALL ON TABLE public.lab_settings FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.lab_settings TO lims_app;

REVOKE ALL ON TABLE public.admin_notifications FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE (is_read, read_at) ON TABLE public.admin_notifications TO lims_app;

-- ============================================================================
-- 8. Narrowly Scoped SECURITY DEFINER Governance Functions (lims_owner)
--    Preserve zero direct DML on users/labs/lab_memberships/project_memberships/sessions
-- ============================================================================

-- 8.1 Create User (Platform Admin only)
CREATE OR REPLACE FUNCTION public.admin_create_user(
  p_email text,
  p_full_name text,
  p_title text,
  p_password_hash text,
  p_is_platform_admin boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_user_id uuid;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL OR NOT public.app_is_platform_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN_PLATFORM_ADMIN' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.users (email, full_name, title, password_hash, is_active, is_platform_admin)
  VALUES (lower(trim(p_email)), trim(p_full_name), nullif(trim(coalesce(p_title, '')), ''), p_password_hash, true, coalesce(p_is_platform_admin, false))
  RETURNING id INTO v_user_id;

  RETURN v_user_id;
END;
$$;

ALTER FUNCTION public.admin_create_user(text, text, text, text, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_create_user(text, text, text, text, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_create_user(text, text, text, text, boolean) TO lims_app;

-- 8.2 Set User Active/Inactive + Revoke all active sessions on deactivation (Platform Admin only)
CREATE OR REPLACE FUNCTION public.admin_set_user_active(
  p_target_user_id uuid,
  p_is_active boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL OR NOT public.app_is_platform_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN_PLATFORM_ADMIN' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id = v_actor_id AND NOT p_is_active THEN
    RAISE EXCEPTION 'CANNOT_DEACTIVATE_SELF' USING ERRCODE = '42501';
  END IF;

  UPDATE public.users
  SET is_active = p_is_active, updated_at = now()
  WHERE id = p_target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF NOT p_is_active THEN
    UPDATE public.sessions
    SET revoked_at = pg_catalog.clock_timestamp()
    WHERE user_id = p_target_user_id AND revoked_at IS NULL;
  END IF;
END;
$$;

ALTER FUNCTION public.admin_set_user_active(uuid, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_set_user_active(uuid, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_set_user_active(uuid, boolean) TO lims_app;

-- 8.3 Create / Update / Deactivate Lab (Platform Admin only)
CREATE OR REPLACE FUNCTION public.admin_create_lab(
  p_code text,
  p_name text,
  p_department text,
  p_description text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_lab_id uuid;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL OR NOT public.app_is_platform_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN_PLATFORM_ADMIN' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.labs (code, name, department, description, is_active)
  VALUES (trim(p_code), trim(p_name), trim(p_department), nullif(trim(coalesce(p_description, '')), ''), true)
  RETURNING id INTO v_lab_id;

  RETURN v_lab_id;
END;
$$;

ALTER FUNCTION public.admin_create_lab(text, text, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_create_lab(text, text, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_create_lab(text, text, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_update_lab(
  p_lab_id uuid,
  p_name text,
  p_department text,
  p_description text,
  p_is_active boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL OR NOT public.app_is_platform_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN_PLATFORM_ADMIN' USING ERRCODE = '42501';
  END IF;

  UPDATE public.labs
  SET name = coalesce(nullif(trim(p_name), ''), name),
      department = coalesce(nullif(trim(p_department), ''), department),
      description = CASE WHEN p_description IS NOT NULL THEN nullif(trim(p_description), '') ELSE description END,
      is_active = coalesce(p_is_active, is_active),
      updated_at = now()
  WHERE id = p_lab_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LAB_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF p_is_active = false THEN
    UPDATE public.sessions
    SET revoked_at = pg_catalog.clock_timestamp()
    WHERE active_lab_id = p_lab_id AND revoked_at IS NULL;
  END IF;
END;
$$;

ALTER FUNCTION public.admin_update_lab(uuid, text, text, text, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_update_lab(uuid, text, text, text, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_update_lab(uuid, text, text, text, boolean) TO lims_app;

-- 8.4 Upsert / Role Change / Deactivate Lab Membership (with Last Active Lab Admin Guard)
CREATE OR REPLACE FUNCTION public.admin_upsert_lab_membership(
  p_lab_id uuid,
  p_user_id uuid,
  p_role text,
  p_is_active boolean,
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_actor_lab_id uuid;
  v_is_plat boolean;
  v_existing record;
  v_active_admin_count integer;
  v_membership_id uuid;
  v_action text;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  v_actor_lab_id := public.current_authenticated_lab_id();
  v_is_plat := public.app_is_platform_admin();

  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  IF NOT v_is_plat THEN
    IF v_actor_lab_id IS DISTINCT FROM p_lab_id OR public.app_current_user_lab_role() <> 'lab_admin' THEN
      RAISE EXCEPTION 'FORBIDDEN_LAB_ADMIN' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT id, role, is_active INTO v_existing
  FROM public.lab_memberships
  WHERE lab_id = p_lab_id AND user_id = p_user_id
  FOR UPDATE;

  IF FOUND THEN
    -- Last active lab_admin guard
    IF v_existing.role = 'lab_admin' AND v_existing.is_active = true
       AND (p_role <> 'lab_admin' OR p_is_active = false) THEN
      SELECT count(*)::int INTO v_active_admin_count
      FROM public.lab_memberships
      WHERE lab_id = p_lab_id AND role = 'lab_admin' AND is_active = true AND id <> v_existing.id;

      IF v_active_admin_count = 0 THEN
        RAISE EXCEPTION 'LAST_LAB_ADMIN_CANNOT_BE_REMOVED' USING ERRCODE = '42501';
      END IF;
    END IF;

    UPDATE public.lab_memberships
    SET role = p_role, is_active = p_is_active
    WHERE id = v_existing.id;

    v_membership_id := v_existing.id;

    IF v_existing.is_active = true AND p_is_active = false THEN
      v_action := 'deactivated';
      UPDATE public.sessions
      SET revoked_at = pg_catalog.clock_timestamp()
      WHERE user_id = p_user_id AND active_lab_id = p_lab_id AND revoked_at IS NULL;
    ELSIF v_existing.is_active = false AND p_is_active = true THEN
      v_action := 'reactivated';
    ELSE
      v_action := 'role_changed';
    END IF;

    INSERT INTO public.membership_history (lab_id, user_id, action, previous_role, new_role, actor_user_id, notes)
    VALUES (p_lab_id, p_user_id, v_action, v_existing.role, p_role, v_actor_id, p_notes);
  ELSE
    INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
    VALUES (p_lab_id, p_user_id, p_role, false, p_is_active)
    RETURNING id INTO v_membership_id;

    INSERT INTO public.membership_history (lab_id, user_id, action, previous_role, new_role, actor_user_id, notes)
    VALUES (p_lab_id, p_user_id, 'added', NULL, p_role, v_actor_id, p_notes);
  END IF;

  RETURN v_membership_id;
END;
$$;

ALTER FUNCTION public.admin_upsert_lab_membership(uuid, uuid, text, boolean, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_upsert_lab_membership(uuid, uuid, text, boolean, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_upsert_lab_membership(uuid, uuid, text, boolean, text) TO lims_app;

-- 8.5 Lab Invitations (create, accept single-use expiring token, decline, revoke)
CREATE OR REPLACE FUNCTION public.admin_create_invitation(
  p_lab_id uuid,
  p_email text,
  p_full_name text,
  p_role text,
  p_token_hash text,
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_actor_lab_id uuid;
  v_inv_id uuid;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  v_actor_lab_id := public.current_authenticated_lab_id();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  IF NOT public.app_is_platform_admin() THEN
    IF v_actor_lab_id IS DISTINCT FROM p_lab_id OR public.app_current_user_lab_role() <> 'lab_admin' THEN
      RAISE EXCEPTION 'FORBIDDEN_LAB_ADMIN' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.lab_invitations (lab_id, email, full_name, role, token_hash, invited_by_user_id, status, expires_at)
  VALUES (p_lab_id, lower(trim(p_email)), nullif(trim(coalesce(p_full_name, '')), ''), p_role, p_token_hash, v_actor_id, 'pending', p_expires_at)
  RETURNING id INTO v_inv_id;

  RETURN v_inv_id;
END;
$$;

ALTER FUNCTION public.admin_create_invitation(uuid, text, text, text, text, timestamptz) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_create_invitation(uuid, text, text, text, text, timestamptz) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_create_invitation(uuid, text, text, text, text, timestamptz) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_accept_invitation(
  p_token_hash text
)
RETURNS TABLE (invitation_id uuid, lab_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_actor_id uuid;
  v_actor_email text;
  v_inv record;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT lower(email) INTO v_actor_email FROM public.users WHERE id = v_actor_id;

  SELECT i.* INTO v_inv
  FROM public.lab_invitations i
  WHERE i.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_USED_OR_REVOKED' USING ERRCODE = '42501';
  END IF;

  IF v_inv.expires_at <= pg_catalog.clock_timestamp() THEN
    UPDATE public.lab_invitations SET status = 'expired', updated_at = now() WHERE id = v_inv.id;
    RAISE EXCEPTION 'INVITATION_EXPIRED' USING ERRCODE = '42501';
  END IF;

  IF lower(v_inv.email) <> v_actor_email THEN
    RAISE EXCEPTION 'INVITATION_EMAIL_MISMATCH' USING ERRCODE = '42501';
  END IF;

  UPDATE public.lab_invitations
  SET status = 'accepted', accepted_by_user_id = v_actor_id, accepted_at = now(), updated_at = now()
  WHERE id = v_inv.id;

  INSERT INTO public.lab_memberships (lab_id, user_id, role, is_primary, is_active)
  VALUES (v_inv.lab_id, v_actor_id, v_inv.role, false, true)
  ON CONFLICT (lab_id, user_id)
  DO UPDATE SET role = EXCLUDED.role, is_active = true;

  INSERT INTO public.membership_history (lab_id, user_id, action, previous_role, new_role, actor_user_id, notes)
  VALUES (v_inv.lab_id, v_actor_id, 'accepted', NULL, v_inv.role, v_actor_id, 'Davet kabul edildi');

  RETURN QUERY SELECT v_inv.id, v_inv.lab_id, v_inv.role;
END;
$$;

ALTER FUNCTION public.admin_accept_invitation(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_accept_invitation(text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_accept_invitation(text) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_update_invitation_status(
  p_invitation_id uuid,
  p_new_status text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_actor_id uuid;
  v_actor_email text;
  v_inv record;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;
  SELECT lower(email) INTO v_actor_email FROM public.users WHERE id = v_actor_id;

  SELECT * INTO v_inv FROM public.lab_invitations WHERE id = p_invitation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF p_new_status = 'declined' THEN
    IF lower(v_inv.email) <> v_actor_email THEN
      RAISE EXCEPTION 'FORBIDDEN_INVITATION_DECLINE' USING ERRCODE = '42501';
    END IF;
  ELSIF p_new_status = 'revoked' THEN
    IF NOT public.app_is_platform_admin() AND (public.current_authenticated_lab_id() IS DISTINCT FROM v_inv.lab_id OR public.app_current_user_lab_role() <> 'lab_admin') THEN
      RAISE EXCEPTION 'FORBIDDEN_LAB_ADMIN' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'INVALID_INVITATION_STATUS' USING ERRCODE = '22023';
  END IF;

  UPDATE public.lab_invitations
  SET status = p_new_status,
      revoked_at = CASE WHEN p_new_status = 'revoked' THEN now() ELSE revoked_at END,
      updated_at = now()
  WHERE id = p_invitation_id;
END;
$$;

ALTER FUNCTION public.admin_update_invitation_status(uuid, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_update_invitation_status(uuid, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_update_invitation_status(uuid, text) TO lims_app;

-- 8.6 Project Access Grant / Revoke (requires active lab membership!)
CREATE OR REPLACE FUNCTION public.admin_grant_project_access(
  p_lab_id uuid,
  p_project_id uuid,
  p_user_id uuid,
  p_project_role text,
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_existing_role text;
  v_pm_id uuid;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  IF NOT public.app_is_platform_admin() THEN
    IF public.current_authenticated_lab_id() IS DISTINCT FROM p_lab_id OR public.app_current_user_lab_role() NOT IN ('lab_admin', 'principal_investigator') THEN
      RAISE EXCEPTION 'FORBIDDEN_PROJECT_ACCESS_ADMIN' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Must be an active member of the lab!
  IF NOT EXISTS (
    SELECT 1 FROM public.lab_memberships lm
    WHERE lm.lab_id = p_lab_id AND lm.user_id = p_user_id AND lm.is_active = true
  ) THEN
    RAISE EXCEPTION 'USER_NOT_ACTIVE_LAB_MEMBER' USING ERRCODE = '23503';
  END IF;

  SELECT project_role INTO v_existing_role
  FROM public.project_memberships
  WHERE project_id = p_project_id AND user_id = p_user_id
  FOR UPDATE;

  INSERT INTO public.project_memberships (project_id, lab_id, user_id, project_role)
  VALUES (p_project_id, p_lab_id, p_user_id, p_project_role)
  ON CONFLICT (project_id, user_id)
  DO UPDATE SET project_role = EXCLUDED.project_role
  RETURNING id INTO v_pm_id;

  INSERT INTO public.project_membership_history (project_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes)
  VALUES (
    p_project_id, p_lab_id, p_user_id,
    CASE WHEN v_existing_role IS NULL THEN 'granted' ELSE 'role_changed' END,
    v_existing_role, p_project_role, v_actor_id, p_notes
  );

  RETURN v_pm_id;
END;
$$;

ALTER FUNCTION public.admin_grant_project_access(uuid, uuid, uuid, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_grant_project_access(uuid, uuid, uuid, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_grant_project_access(uuid, uuid, uuid, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_revoke_project_access(
  p_lab_id uuid,
  p_project_id uuid,
  p_user_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_existing_role text;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  IF NOT public.app_is_platform_admin() THEN
    IF public.current_authenticated_lab_id() IS DISTINCT FROM p_lab_id OR public.app_current_user_lab_role() NOT IN ('lab_admin', 'principal_investigator') THEN
      RAISE EXCEPTION 'FORBIDDEN_PROJECT_ACCESS_ADMIN' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT project_role INTO v_existing_role
  FROM public.project_memberships
  WHERE project_id = p_project_id AND lab_id = p_lab_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_existing_role IS NULL THEN
    RAISE EXCEPTION 'PROJECT_MEMBERSHIP_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.project_memberships
  WHERE project_id = p_project_id AND lab_id = p_lab_id AND user_id = p_user_id;

  INSERT INTO public.project_membership_history (project_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes)
  VALUES (p_project_id, p_lab_id, p_user_id, 'revoked', v_existing_role, NULL, v_actor_id, p_notes);
END;
$$;

ALTER FUNCTION public.admin_revoke_project_access(uuid, uuid, uuid, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_revoke_project_access(uuid, uuid, uuid, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_revoke_project_access(uuid, uuid, uuid, text) TO lims_app;

-- 8.7 Session Revocation Functions (own session, target session in scope, or all sessions of user)
CREATE OR REPLACE FUNCTION public.admin_revoke_session(
  p_session_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_target record;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT id, user_id, active_lab_id INTO v_target
  FROM public.sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SESSION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.app_is_platform_admin()
     AND v_target.user_id <> v_actor_id
     AND NOT (v_target.active_lab_id = public.current_authenticated_lab_id() AND public.app_current_user_lab_role() = 'lab_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN_SESSION_REVOKE' USING ERRCODE = '42501';
  END IF;

  UPDATE public.sessions
  SET revoked_at = coalesce(revoked_at, pg_catalog.clock_timestamp())
  WHERE id = p_session_id;

  RETURN v_target.user_id;
END;
$$;

ALTER FUNCTION public.admin_revoke_session(uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_revoke_session(uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_revoke_session(uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_revoke_user_sessions(
  p_target_user_id uuid,
  p_except_current boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_current_hash text;
  v_count integer;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  v_current_hash := public.app_current_session_token_hash();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id <> v_actor_id AND NOT public.app_is_platform_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN_SESSION_REVOKE' USING ERRCODE = '42501';
  END IF;

  WITH updated AS (
    UPDATE public.sessions
    SET revoked_at = pg_catalog.clock_timestamp()
    WHERE user_id = p_target_user_id
      AND revoked_at IS NULL
      AND (NOT p_except_current OR token_hash <> v_current_hash)
    RETURNING 1
  )
  SELECT count(*)::int INTO v_count FROM updated;

  RETURN v_count;
END;
$$;

ALTER FUNCTION public.admin_revoke_user_sessions(uuid, boolean) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_revoke_user_sessions(uuid, boolean) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_revoke_user_sessions(uuid, boolean) TO lims_app;

-- 8.8 Scoped Session Listing (never exposes token_hash or csrf_token_hash)
CREATE OR REPLACE FUNCTION public.admin_list_sessions(
  p_mine_only boolean DEFAULT false,
  p_active_only boolean DEFAULT true,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  "userId" uuid,
  "userEmail" text,
  "userName" text,
  "activeLabId" uuid,
  "activeLabCode" text,
  "activeLabName" text,
  "ipAddress" text,
  "userAgent" text,
  "expiresAt" text,
  "revokedAt" text,
  "lastSeenAt" text,
  "createdAt" text,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_actor_lab_id uuid;
  v_is_plat boolean;
  v_is_lab_admin boolean;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  v_actor_lab_id := public.current_authenticated_lab_id();
  v_is_plat := public.app_is_platform_admin();
  v_is_lab_admin := (public.app_current_user_lab_role() = 'lab_admin');

  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id,
         s.user_id AS "userId",
         u.email AS "userEmail",
         u.full_name AS "userName",
         s.active_lab_id AS "activeLabId",
         l.code AS "activeLabCode",
         l.name AS "activeLabName",
         s.ip_address AS "ipAddress",
         s.user_agent AS "userAgent",
         s.expires_at::text AS "expiresAt",
         s.revoked_at::text AS "revokedAt",
         s.last_seen_at::text AS "lastSeenAt",
         s.created_at::text AS "createdAt",
         CASE
           WHEN s.revoked_at IS NOT NULL THEN 'revoked'
           WHEN s.expires_at <= pg_catalog.clock_timestamp() THEN 'expired'
           ELSE 'active'
         END AS status
  FROM public.sessions s
  JOIN public.users u ON u.id = s.user_id
  JOIN public.labs l ON l.id = s.active_lab_id
  WHERE (
      v_is_plat
      OR s.user_id = v_actor_id
      OR (v_is_lab_admin AND s.active_lab_id = v_actor_lab_id)
    )
    AND (NOT coalesce(p_mine_only, false) OR s.user_id = v_actor_id)
    AND (p_user_id IS NULL OR s.user_id = p_user_id)
    AND (NOT coalesce(p_active_only, false) OR (s.revoked_at IS NULL AND s.expires_at > pg_catalog.clock_timestamp()))
  ORDER BY s.last_seen_at DESC
  LIMIT 200;
END;
$$;

ALTER FUNCTION public.admin_list_sessions(boolean, boolean, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_list_sessions(boolean, boolean, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_list_sessions(boolean, boolean, uuid) TO lims_app;
