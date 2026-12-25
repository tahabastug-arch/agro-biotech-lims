-- ============================================================================
-- Migration 021: Fine-Grained Permission Model (21 Keys, Deny-Wins) &
--                Atomic Activity Lead / Membership Governance
-- ============================================================================
-- Implements Revision 3.3 Section 6 (Correction E), Section 7 (Correction F),
-- and Section 9.3:
--   1. Extends role_permission_matrix (016) module_key CHECK with
--      'laboratory_activities' and seeds default rows idempotently.
--   2. Creates permission_key_definitions (all 21 keys),
--      context_role_permissions (LabPermissions, ProjectPermissions,
--      ActivityPermissions), and permission_overrides (explicit allow/deny).
--   3. Creates public.app_has_effective_permission(...) implementing
--      Coarse Module Gate (Deny-Wins) + Explicit Overrides (Deny-Wins) +
--      LabPermissions ∩ ProjectLayer ∩ ActivityLayer + Default Deny +
--      Ownership & Context-Lead rules.
--   4. Upgrades create_laboratory_activity_with_lead,
--      admin_grant_activity_access, and admin_revoke_activity_access to use
--      app_has_effective_permission and enforce LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED
--      under concurrency locks.
--   5. Upgrades admin_upsert_lab_membership with deterministic Level 1-4
--      locking, session revocation, laboratory_activity_memberships revocation,
--      and admin_notifications on open activity responsibility deactivation.
-- ============================================================================

-- ============================================================================
-- 21.1 Extend role_permission_matrix (016) with 'laboratory_activities'
-- ============================================================================

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'role_permission_matrix'
      AND c.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%module_key%'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.role_permission_matrix DROP CONSTRAINT %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.role_permission_matrix
  ADD CONSTRAINT role_permission_matrix_module_key_check CHECK (
    module_key IN (
      'dashboard', 'projects', 'samples', 'experiments', 'eln', 'protocols',
      'inventory', 'equipment', 'datasets', 'analyses', 'plant_materials',
      'quality', 'controlled_documents', 'user_management', 'lab_management',
      'audit_logs', 'system_settings', 'laboratory_activities'
    )
  );

INSERT INTO public.role_permission_matrix (
  role_key, module_key, can_read, can_create, can_update, can_archive, can_approve, can_manage, can_export
) VALUES
  ('platform_admin',         'laboratory_activities', true, true,  true,  true,  true,  true,  true),
  ('lab_admin',              'laboratory_activities', true, true,  true,  true,  true,  true,  true),
  ('principal_investigator', 'laboratory_activities', true, true,  true,  true,  true,  true,  true),
  ('researcher',             'laboratory_activities', true, true,  true,  false, false, true,  true),
  ('analyst',                'laboratory_activities', true, true,  true,  false, false, false, true),
  ('technician',             'laboratory_activities', true, false, true,  false, false, false, false),
  ('quality_manager',        'laboratory_activities', true, true,  true,  false, true,  false, true),
  ('viewer',                 'laboratory_activities', true, false, false, false, false, false, false)
ON CONFLICT (role_key, module_key) DO NOTHING;

-- ============================================================================
-- 21.2 Fine-Grained Permission Tables (21 Keys, Context Matrix, Overrides)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.permission_key_definitions (
  permission_key text PRIMARY KEY CHECK (permission_key ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
  module_key text NOT NULL CHECK (
    module_key IN (
      'dashboard', 'projects', 'samples', 'experiments', 'eln', 'protocols',
      'inventory', 'equipment', 'datasets', 'analyses', 'plant_materials',
      'quality', 'controlled_documents', 'user_management', 'lab_management',
      'audit_logs', 'system_settings', 'laboratory_activities'
    )
  ),
  gate_column text NOT NULL CHECK (
    gate_column IN ('can_read', 'can_create', 'can_update', 'can_archive', 'can_approve', 'can_manage', 'can_export')
  ),
  description text NOT NULL,
  requires_ownership_for_non_lead boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.context_role_permissions (
  layer text NOT NULL CHECK (layer IN ('lab', 'project', 'activity')),
  role_key text NOT NULL,
  permission_key text NOT NULL REFERENCES public.permission_key_definitions(permission_key) ON DELETE RESTRICT,
  effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
  requires_context_lead boolean NOT NULL DEFAULT false,
  ownership_only boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (layer, role_key, permission_key)
);

CREATE TABLE IF NOT EXISTS public.permission_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  permission_key text NOT NULL REFERENCES public.permission_key_definitions(permission_key) ON DELETE RESTRICT,
  scope_layer text NOT NULL CHECK (scope_layer IN ('lab', 'project', 'activity')),
  project_id uuid NULL REFERENCES public.projects(id) ON DELETE RESTRICT,
  activity_id uuid NULL REFERENCES public.laboratory_activities(id) ON DELETE RESTRICT,
  effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
  reason text NULL,
  is_active boolean NOT NULL DEFAULT true,
  granted_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_permission_overrides_scope CHECK (
    (scope_layer = 'lab' AND project_id IS NULL AND activity_id IS NULL)
    OR (scope_layer = 'project' AND project_id IS NOT NULL AND activity_id IS NULL)
    OR (scope_layer = 'activity' AND activity_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_permission_overrides_lookup
  ON public.permission_overrides (lab_id, user_id, permission_key)
  WHERE is_active = true;

ALTER TABLE public.permission_key_definitions OWNER TO lims_owner;
ALTER TABLE public.context_role_permissions OWNER TO lims_owner;
ALTER TABLE public.permission_overrides OWNER TO lims_owner;

ALTER TABLE public.permission_key_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permission_key_definitions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.context_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.context_role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permission_overrides FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS permission_key_definitions_owner_policy ON public.permission_key_definitions;
CREATE POLICY permission_key_definitions_owner_policy ON public.permission_key_definitions
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS permission_key_definitions_app_select ON public.permission_key_definitions;
CREATE POLICY permission_key_definitions_app_select ON public.permission_key_definitions
  FOR SELECT TO lims_app USING (public.current_authenticated_user_id() IS NOT NULL);

DROP POLICY IF EXISTS context_role_permissions_owner_policy ON public.context_role_permissions;
CREATE POLICY context_role_permissions_owner_policy ON public.context_role_permissions
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS context_role_permissions_app_select ON public.context_role_permissions;
CREATE POLICY context_role_permissions_app_select ON public.context_role_permissions
  FOR SELECT TO lims_app USING (public.current_authenticated_user_id() IS NOT NULL);

DROP POLICY IF EXISTS permission_overrides_owner_policy ON public.permission_overrides;
CREATE POLICY permission_overrides_owner_policy ON public.permission_overrides
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS permission_overrides_app_select ON public.permission_overrides;
CREATE POLICY permission_overrides_app_select ON public.permission_overrides
  FOR SELECT TO lims_app USING (lab_id = public.current_authenticated_lab_id());

REVOKE ALL ON TABLE public.permission_key_definitions FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.permission_key_definitions TO lims_app;

REVOKE ALL ON TABLE public.context_role_permissions FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.context_role_permissions TO lims_app;

REVOKE ALL ON TABLE public.permission_overrides FROM PUBLIC, lims_app;
GRANT SELECT ON TABLE public.permission_overrides TO lims_app;

-- ============================================================================
-- 21.3 Seed All 21 Permission Keys & Revision 3.3 Role Matrices
-- ============================================================================

INSERT INTO public.permission_key_definitions (
  permission_key, module_key, gate_column, description, requires_ownership_for_non_lead
) VALUES
  ('activity.create',            'laboratory_activities', 'can_create',  'Create laboratory activity in lab or project', false),
  ('analysis.view',              'analyses',              'can_read',    'View statistical analyses and results', false),
  ('analysis.run.standard',      'analyses',              'can_create',  'Run standard built-in statistical analyses', false),
  ('analysis.run.custom_script', 'analyses',              'can_create',  'Run custom R statistical scripts', false),
  ('analysis.cancel',            'analyses',              'can_update',  'Cancel queued or running analyses', true),
  ('report.create',              'controlled_documents',  'can_create',  'Create scientific reports', false),
  ('report.edit',                'controlled_documents',  'can_update',  'Edit draft scientific reports', false),
  ('report.approve',             'controlled_documents',  'can_approve', 'Approve scientific reports', false),
  ('report.publish',             'controlled_documents',  'can_approve', 'Publish approved scientific reports', false),
  ('activity.members.manage',    'laboratory_activities', 'can_manage',  'Manage laboratory activity memberships', false),
  ('activity.access.manage',     'laboratory_activities', 'can_manage',  'Manage laboratory activity access level', false),
  ('data.create',                'datasets',              'can_create',  'Create scientific records and datasets', false),
  ('data.edit',                  'datasets',              'can_update',  'Edit scientific records and datasets', false),
  ('data.revise',                'datasets',              'can_update',  'Create scientific revisions on records', false),
  ('data.delete',                'datasets',              'can_archive', 'Archive or cancel scientific records', false),
  ('file.upload',                'controlled_documents',  'can_create',  'Upload stored files and versions', false),
  ('file.download',              'controlled_documents',  'can_read',    'Download stored files and artifacts', false),
  ('file.archive',               'controlled_documents',  'can_archive', 'Archive stored files', false),
  ('quality.create',             'quality',               'can_create',  'Create quality events and CAPAs', false),
  ('quality.review',             'quality',               'can_approve', 'Review quality events and audit findings', false),
  ('quality.close',              'quality',               'can_approve', 'Close quality events and change controls', false)
ON CONFLICT (permission_key) DO UPDATE
SET module_key = EXCLUDED.module_key,
    gate_column = EXCLUDED.gate_column;

-- LabPermissions (Table 6.1)
INSERT INTO public.context_role_permissions (layer, role_key, permission_key, effect, requires_context_lead, ownership_only) VALUES
  -- lab_admin
  ('lab', 'lab_admin', 'activity.create',            'allow', false, false),
  ('lab', 'lab_admin', 'analysis.view',              'allow', false, false),
  ('lab', 'lab_admin', 'analysis.run.standard',      'allow', false, false),
  ('lab', 'lab_admin', 'analysis.run.custom_script', 'allow', false, false),
  ('lab', 'lab_admin', 'analysis.cancel',            'allow', false, false),
  ('lab', 'lab_admin', 'report.create',              'allow', false, false),
  ('lab', 'lab_admin', 'report.edit',                'allow', false, false),
  ('lab', 'lab_admin', 'report.approve',             'allow', false, false),
  ('lab', 'lab_admin', 'report.publish',             'allow', false, false),
  ('lab', 'lab_admin', 'activity.members.manage',    'allow', false, false),
  ('lab', 'lab_admin', 'activity.access.manage',     'allow', false, false),
  ('lab', 'lab_admin', 'data.create',                'allow', false, false),
  ('lab', 'lab_admin', 'data.edit',                  'allow', false, false),
  ('lab', 'lab_admin', 'data.revise',                'allow', false, false),
  ('lab', 'lab_admin', 'data.delete',                'allow', false, false),
  ('lab', 'lab_admin', 'file.upload',                'allow', false, false),
  ('lab', 'lab_admin', 'file.download',              'allow', false, false),
  ('lab', 'lab_admin', 'file.archive',               'allow', false, false),
  ('lab', 'lab_admin', 'quality.create',             'allow', false, false),
  ('lab', 'lab_admin', 'quality.review',             'allow', false, false),
  ('lab', 'lab_admin', 'quality.close',              'allow', false, false),
  -- principal_investigator (all except quality.close)
  ('lab', 'principal_investigator', 'activity.create',            'allow', false, false),
  ('lab', 'principal_investigator', 'analysis.view',              'allow', false, false),
  ('lab', 'principal_investigator', 'analysis.run.standard',      'allow', false, false),
  ('lab', 'principal_investigator', 'analysis.run.custom_script', 'allow', false, false),
  ('lab', 'principal_investigator', 'analysis.cancel',            'allow', false, false),
  ('lab', 'principal_investigator', 'report.create',              'allow', false, false),
  ('lab', 'principal_investigator', 'report.edit',                'allow', false, false),
  ('lab', 'principal_investigator', 'report.approve',             'allow', false, false),
  ('lab', 'principal_investigator', 'report.publish',             'allow', false, false),
  ('lab', 'principal_investigator', 'activity.members.manage',    'allow', false, false),
  ('lab', 'principal_investigator', 'activity.access.manage',     'allow', false, false),
  ('lab', 'principal_investigator', 'data.create',                'allow', false, false),
  ('lab', 'principal_investigator', 'data.edit',                  'allow', false, false),
  ('lab', 'principal_investigator', 'data.revise',                'allow', false, false),
  ('lab', 'principal_investigator', 'data.delete',                'allow', false, false),
  ('lab', 'principal_investigator', 'file.upload',                'allow', false, false),
  ('lab', 'principal_investigator', 'file.download',              'allow', false, false),
  ('lab', 'principal_investigator', 'file.archive',               'allow', false, false),
  ('lab', 'principal_investigator', 'quality.create',             'allow', false, false),
  ('lab', 'principal_investigator', 'quality.review',             'allow', false, false),
  -- researcher (activity.members.manage & activity.access.manage require context lead; analysis.cancel own/lead)
  ('lab', 'researcher', 'activity.create',            'allow', false, false),
  ('lab', 'researcher', 'analysis.view',              'allow', false, false),
  ('lab', 'researcher', 'analysis.run.standard',      'allow', false, false),
  ('lab', 'researcher', 'analysis.run.custom_script', 'allow', false, false),
  ('lab', 'researcher', 'analysis.cancel',            'allow', false, true),
  ('lab', 'researcher', 'report.create',              'allow', false, false),
  ('lab', 'researcher', 'report.edit',                'allow', false, false),
  ('lab', 'researcher', 'activity.members.manage',    'allow', true,  false),
  ('lab', 'researcher', 'activity.access.manage',     'allow', true,  false),
  ('lab', 'researcher', 'data.create',                'allow', false, false),
  ('lab', 'researcher', 'data.edit',                  'allow', false, false),
  ('lab', 'researcher', 'data.revise',                'allow', false, false),
  ('lab', 'researcher', 'file.upload',                'allow', false, false),
  ('lab', 'researcher', 'file.download',              'allow', false, false),
  ('lab', 'researcher', 'quality.create',             'allow', false, false),
  -- analyst
  ('lab', 'analyst', 'activity.create',            'allow', false, false),
  ('lab', 'analyst', 'analysis.view',              'allow', false, false),
  ('lab', 'analyst', 'analysis.run.standard',      'allow', false, false),
  ('lab', 'analyst', 'analysis.run.custom_script', 'allow', false, false),
  ('lab', 'analyst', 'analysis.cancel',            'allow', false, true),
  ('lab', 'analyst', 'report.create',              'allow', false, false),
  ('lab', 'analyst', 'report.edit',                'allow', false, false),
  ('lab', 'analyst', 'data.create',                'allow', false, false),
  ('lab', 'analyst', 'data.edit',                  'allow', false, false),
  ('lab', 'analyst', 'data.revise',                'allow', false, false),
  ('lab', 'analyst', 'file.upload',                'allow', false, false),
  ('lab', 'analyst', 'file.download',              'allow', false, false),
  ('lab', 'analyst', 'quality.create',             'allow', false, false),
  -- technician
  ('lab', 'technician', 'analysis.view',         'allow', false, false),
  ('lab', 'technician', 'analysis.run.standard', 'allow', false, false),
  ('lab', 'technician', 'data.create',           'allow', false, false),
  ('lab', 'technician', 'data.edit',             'allow', false, false),
  ('lab', 'technician', 'file.upload',           'allow', false, false),
  ('lab', 'technician', 'file.download',         'allow', false, false),
  ('lab', 'technician', 'quality.create',        'allow', false, false),
  -- quality_manager
  ('lab', 'quality_manager', 'activity.create', 'allow', false, false),
  ('lab', 'quality_manager', 'analysis.view',   'allow', false, false),
  ('lab', 'quality_manager', 'report.create',   'allow', false, false),
  ('lab', 'quality_manager', 'report.edit',     'allow', false, false),
  ('lab', 'quality_manager', 'report.approve',  'allow', false, false),
  ('lab', 'quality_manager', 'report.publish',  'allow', false, false),
  ('lab', 'quality_manager', 'data.revise',     'allow', false, false),
  ('lab', 'quality_manager', 'file.upload',     'allow', false, false),
  ('lab', 'quality_manager', 'file.download',   'allow', false, false),
  ('lab', 'quality_manager', 'file.archive',    'allow', false, false),
  ('lab', 'quality_manager', 'quality.create',  'allow', false, false),
  ('lab', 'quality_manager', 'quality.review',  'allow', false, false),
  ('lab', 'quality_manager', 'quality.close',   'allow', false, false),
  -- viewer
  ('lab', 'viewer', 'analysis.view', 'allow', false, false),
  ('lab', 'viewer', 'file.download', 'allow', false, false),

  -- ProjectPermissions (Table 6.2)
  -- project_lead: all 21 keys
  ('project', 'project_lead', 'activity.create',            'allow', false, false),
  ('project', 'project_lead', 'analysis.view',              'allow', false, false),
  ('project', 'project_lead', 'analysis.run.standard',      'allow', false, false),
  ('project', 'project_lead', 'analysis.run.custom_script', 'allow', false, false),
  ('project', 'project_lead', 'analysis.cancel',            'allow', false, false),
  ('project', 'project_lead', 'report.create',              'allow', false, false),
  ('project', 'project_lead', 'report.edit',                'allow', false, false),
  ('project', 'project_lead', 'report.approve',             'allow', false, false),
  ('project', 'project_lead', 'report.publish',             'allow', false, false),
  ('project', 'project_lead', 'activity.members.manage',    'allow', false, false),
  ('project', 'project_lead', 'activity.access.manage',     'allow', false, false),
  ('project', 'project_lead', 'data.create',                'allow', false, false),
  ('project', 'project_lead', 'data.edit',                  'allow', false, false),
  ('project', 'project_lead', 'data.revise',                'allow', false, false),
  ('project', 'project_lead', 'data.delete',                'allow', false, false),
  ('project', 'project_lead', 'file.upload',                'allow', false, false),
  ('project', 'project_lead', 'file.download',              'allow', false, false),
  ('project', 'project_lead', 'file.archive',               'allow', false, false),
  ('project', 'project_lead', 'quality.create',             'allow', false, false),
  ('project', 'project_lead', 'quality.review',             'allow', false, false),
  ('project', 'project_lead', 'quality.close',              'allow', false, false),
  -- project researcher
  ('project', 'researcher', 'activity.create',            'allow', false, false),
  ('project', 'researcher', 'analysis.view',              'allow', false, false),
  ('project', 'researcher', 'analysis.run.standard',      'allow', false, false),
  ('project', 'researcher', 'analysis.run.custom_script', 'allow', false, false),
  ('project', 'researcher', 'analysis.cancel',            'allow', false, true),
  ('project', 'researcher', 'report.create',              'allow', false, false),
  ('project', 'researcher', 'report.edit',                'allow', false, false),
  ('project', 'researcher', 'data.create',                'allow', false, false),
  ('project', 'researcher', 'data.edit',                  'allow', false, false),
  ('project', 'researcher', 'data.revise',                'allow', false, false),
  ('project', 'researcher', 'file.upload',                'allow', false, false),
  ('project', 'researcher', 'file.download',              'allow', false, false),
  ('project', 'researcher', 'quality.create',             'allow', false, false),
  -- project analyst
  ('project', 'analyst', 'analysis.view',              'allow', false, false),
  ('project', 'analyst', 'analysis.run.standard',      'allow', false, false),
  ('project', 'analyst', 'analysis.run.custom_script', 'allow', false, false),
  ('project', 'analyst', 'analysis.cancel',            'allow', false, true),
  ('project', 'analyst', 'report.create',              'allow', false, false),
  ('project', 'analyst', 'report.edit',                'allow', false, false),
  ('project', 'analyst', 'data.create',                'allow', false, false),
  ('project', 'analyst', 'data.edit',                  'allow', false, false),
  ('project', 'analyst', 'data.revise',                'allow', false, false),
  ('project', 'analyst', 'file.upload',                'allow', false, false),
  ('project', 'analyst', 'file.download',              'allow', false, false),
  ('project', 'analyst', 'quality.create',             'allow', false, false),
  -- project observer
  ('project', 'observer', 'analysis.view', 'allow', false, false),
  ('project', 'observer', 'file.download', 'allow', false, false),

  -- ActivityPermissions (Table 6.2)
  -- activity_lead: all 20 activity-level keys (activity.create is N/A on existing activity)
  ('activity', 'activity_lead', 'analysis.view',              'allow', false, false),
  ('activity', 'activity_lead', 'analysis.run.standard',      'allow', false, false),
  ('activity', 'activity_lead', 'analysis.run.custom_script', 'allow', false, false),
  ('activity', 'activity_lead', 'analysis.cancel',            'allow', false, false),
  ('activity', 'activity_lead', 'report.create',              'allow', false, false),
  ('activity', 'activity_lead', 'report.edit',                'allow', false, false),
  ('activity', 'activity_lead', 'report.approve',             'allow', false, false),
  ('activity', 'activity_lead', 'report.publish',             'allow', false, false),
  ('activity', 'activity_lead', 'activity.members.manage',    'allow', false, false),
  ('activity', 'activity_lead', 'activity.access.manage',     'allow', false, false),
  ('activity', 'activity_lead', 'data.create',                'allow', false, false),
  ('activity', 'activity_lead', 'data.edit',                  'allow', false, false),
  ('activity', 'activity_lead', 'data.revise',                'allow', false, false),
  ('activity', 'activity_lead', 'data.delete',                'allow', false, false),
  ('activity', 'activity_lead', 'file.upload',                'allow', false, false),
  ('activity', 'activity_lead', 'file.download',              'allow', false, false),
  ('activity', 'activity_lead', 'file.archive',               'allow', false, false),
  ('activity', 'activity_lead', 'quality.create',             'allow', false, false),
  ('activity', 'activity_lead', 'quality.review',             'allow', false, false),
  ('activity', 'activity_lead', 'quality.close',              'allow', false, false),
  -- activity contributor
  ('activity', 'contributor', 'analysis.view',              'allow', false, false),
  ('activity', 'contributor', 'analysis.run.standard',      'allow', false, false),
  ('activity', 'contributor', 'analysis.run.custom_script', 'allow', false, false),
  ('activity', 'contributor', 'analysis.cancel',            'allow', false, true),
  ('activity', 'contributor', 'report.create',              'allow', false, false),
  ('activity', 'contributor', 'report.edit',                'allow', false, false),
  ('activity', 'contributor', 'data.create',                'allow', false, false),
  ('activity', 'contributor', 'data.edit',                  'allow', false, false),
  ('activity', 'contributor', 'data.revise',                'allow', false, false),
  ('activity', 'contributor', 'file.upload',                'allow', false, false),
  ('activity', 'contributor', 'file.download',              'allow', false, false),
  ('activity', 'contributor', 'quality.create',             'allow', false, false),
  -- activity viewer
  ('activity', 'viewer', 'analysis.view', 'allow', false, false),
  ('activity', 'viewer', 'file.download', 'allow', false, false)
ON CONFLICT (layer, role_key, permission_key) DO NOTHING;

-- ============================================================================
-- 21.4 app_has_effective_permission(...) — Intersection + Deny-Wins Engine
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_has_effective_permission(
  p_lab_id uuid,
  p_permission_key text,
  p_project_id uuid DEFAULT NULL,
  p_activity_id uuid DEFAULT NULL,
  p_record_owner_user_id uuid DEFAULT NULL,
  p_record_status text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id uuid;
  v_actor_lab_id uuid;
  v_lab_role text;
  v_def record;
  v_gate_allowed boolean := false;
  v_lab_perm record;
  v_effective_project_id uuid;
  v_proj_access text;
  v_proj_role text;
  v_proj_perm record;
  v_act_access text;
  v_act_project_id uuid;
  v_act_role text;
  v_act_perm record;
  v_needs_ownership boolean := false;
  v_is_context_lead boolean := false;
BEGIN
  v_actor_id := public.current_authenticated_user_id();
  v_actor_lab_id := public.current_authenticated_lab_id();

  IF v_actor_id IS NULL OR p_lab_id IS NULL OR v_actor_lab_id IS DISTINCT FROM p_lab_id OR p_permission_key IS NULL THEN
    RETURN false;
  END IF;

  -- Active lab membership required
  SELECT lm.role INTO v_lab_role
  FROM public.lab_memberships lm
  WHERE lm.lab_id = p_lab_id
    AND lm.user_id = v_actor_id
    AND lm.is_active = true;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- 1. Undefined permission key -> Default Deny
  SELECT permission_key, module_key, gate_column, requires_ownership_for_non_lead
  INTO v_def
  FROM public.permission_key_definitions
  WHERE permission_key = p_permission_key;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- 2. Record state lock (archived / finalized / closed / cancelled)
  IF p_record_status IN ('archived', 'finalized', 'closed', 'cancelled')
     AND p_permission_key NOT IN ('analysis.view', 'file.download')
  THEN
    RETURN false;
  END IF;

  -- 3. Coarse Module Gate (role_permission_matrix, Deny-Wins)
  SELECT CASE v_def.gate_column
    WHEN 'can_read'    THEN rpm.can_read
    WHEN 'can_create'  THEN rpm.can_create
    WHEN 'can_update'  THEN rpm.can_update
    WHEN 'can_archive' THEN rpm.can_archive
    WHEN 'can_approve' THEN rpm.can_approve
    WHEN 'can_manage'  THEN rpm.can_manage
    WHEN 'can_export'  THEN rpm.can_export
    ELSE false
  END
  INTO v_gate_allowed
  FROM public.role_permission_matrix rpm
  WHERE rpm.role_key = v_lab_role
    AND rpm.module_key = v_def.module_key;

  IF COALESCE(v_gate_allowed, false) = false THEN
    RETURN false;
  END IF;

  -- Resolve activity -> project_id if p_activity_id is given
  v_effective_project_id := p_project_id;
  IF p_activity_id IS NOT NULL THEN
    SELECT a.access_level, a.project_id
    INTO v_act_access, v_act_project_id
    FROM public.laboratory_activities a
    WHERE a.id = p_activity_id
      AND a.lab_id = p_lab_id;

    IF NOT FOUND THEN
      RETURN false;
    END IF;

    IF v_effective_project_id IS NULL THEN
      v_effective_project_id := v_act_project_id;
    ELSIF v_act_project_id IS NOT NULL AND v_act_project_id IS DISTINCT FROM v_effective_project_id THEN
      RETURN false;
    END IF;
  END IF;

  -- 4. Explicit permission_overrides Deny-Wins check
  IF EXISTS (
    SELECT 1
    FROM public.permission_overrides po
    WHERE po.lab_id = p_lab_id
      AND po.user_id = v_actor_id
      AND po.permission_key = p_permission_key
      AND po.is_active = true
      AND po.effect = 'deny'
      AND (
        po.scope_layer = 'lab'
        OR (po.scope_layer = 'project' AND po.project_id = v_effective_project_id)
        OR (po.scope_layer = 'activity' AND po.activity_id = p_activity_id)
      )
  ) THEN
    RETURN false;
  END IF;

  -- 5. Layer 1: LabPermissions(v_lab_role)
  SELECT effect, requires_context_lead, ownership_only
  INTO v_lab_perm
  FROM public.context_role_permissions
  WHERE layer = 'lab'
    AND role_key = v_lab_role
    AND permission_key = p_permission_key;

  IF NOT FOUND OR v_lab_perm.effect <> 'allow' THEN
    RETURN false;
  END IF;

  IF v_lab_perm.ownership_only THEN
    v_needs_ownership := true;
  END IF;

  -- 6. Layer 2: ProjectLayer(v_actor_id, v_effective_project_id)
  IF v_effective_project_id IS NOT NULL THEN
    SELECT p.access_level INTO v_proj_access
    FROM public.projects p
    WHERE p.id = v_effective_project_id
      AND p.lab_id = p_lab_id;

    IF NOT FOUND THEN
      RETURN false;
    END IF;

    SELECT pm.project_role INTO v_proj_role
    FROM public.project_memberships pm
    WHERE pm.project_id = v_effective_project_id
      AND pm.lab_id = p_lab_id
      AND pm.user_id = v_actor_id;

    IF FOUND THEN
      IF v_proj_role = 'project_lead' THEN
        v_is_context_lead := true;
      END IF;

      SELECT effect, ownership_only
      INTO v_proj_perm
      FROM public.context_role_permissions
      WHERE layer = 'project'
        AND role_key = v_proj_role
        AND permission_key = p_permission_key;

      IF NOT FOUND OR v_proj_perm.effect <> 'allow' THEN
        RETURN false;
      END IF;

      IF v_proj_perm.ownership_only THEN
        v_needs_ownership := true;
      END IF;
    ELSIF v_proj_access = 'restricted' THEN
      -- Restricted project non-member: only lab_admin governance recovery allowed
      IF NOT (
        v_lab_role = 'lab_admin'
        AND p_permission_key IN ('activity.members.manage', 'activity.access.manage', 'quality.close')
      ) THEN
        RETURN false;
      END IF;
    ELSE
      -- Open project (access_level = 'lab') implicit permissions
      IF v_lab_role = 'viewer' THEN
        IF p_permission_key NOT IN ('analysis.view', 'file.download') THEN
          RETURN false;
        END IF;
      ELSIF v_lab_role IN ('researcher', 'analyst', 'technician') THEN
        IF p_permission_key NOT IN (
          'activity.create',
          'analysis.view', 'analysis.run.standard', 'analysis.run.custom_script', 'analysis.cancel',
          'report.create', 'report.edit',
          'data.create', 'data.edit', 'data.revise',
          'file.upload', 'file.download', 'quality.create'
        ) THEN
          RETURN false;
        END IF;
        IF p_permission_key = 'analysis.cancel' THEN
          v_needs_ownership := true;
        END IF;
      END IF;
      -- principal_investigator, lab_admin, quality_manager pass via LabPermissions
    END IF;
  END IF;

  -- 7. Layer 3: ActivityLayer(v_actor_id, p_activity_id)
  IF p_activity_id IS NOT NULL THEN
    SELECT lam.role INTO v_act_role
    FROM public.laboratory_activity_memberships lam
    WHERE lam.activity_id = p_activity_id
      AND lam.lab_id = p_lab_id
      AND lam.user_id = v_actor_id
      AND lam.revoked_at IS NULL;

    IF FOUND THEN
      IF v_act_role = 'activity_lead' THEN
        v_is_context_lead := true;
      END IF;

      SELECT effect, ownership_only
      INTO v_act_perm
      FROM public.context_role_permissions
      WHERE layer = 'activity'
        AND role_key = v_act_role
        AND permission_key = p_permission_key;

      IF NOT FOUND OR v_act_perm.effect <> 'allow' THEN
        RETURN false;
      END IF;

      IF v_act_perm.ownership_only THEN
        v_needs_ownership := true;
      END IF;
    ELSIF v_act_access = 'restricted' THEN
      -- Restricted activity non-member: lab_admin governance recovery or parent project_lead member management
      IF NOT (
        (v_lab_role = 'lab_admin' AND p_permission_key IN ('activity.members.manage', 'activity.access.manage', 'quality.close'))
        OR (v_proj_role = 'project_lead' AND p_permission_key IN ('activity.members.manage', 'activity.access.manage'))
      ) THEN
        RETURN false;
      END IF;
    ELSE
      -- Open activity (access_level = 'lab') implicit permissions
      IF v_lab_role IN ('lab_admin', 'quality_manager') THEN
        IF p_permission_key NOT IN (
          'analysis.view', 'file.download', 'quality.create', 'quality.review', 'quality.close',
          'activity.members.manage', 'activity.access.manage'
        ) THEN
          RETURN false;
        END IF;
      ELSIF v_proj_role = 'project_lead' THEN
        -- Parent project_lead retains management/write in child open activity
        NULL;
      ELSE
        -- Non-member lab users on open activity: read-only + quality.create
        IF p_permission_key NOT IN ('analysis.view', 'file.download', 'quality.create') THEN
          RETURN false;
        END IF;
      END IF;
    END IF;
  END IF;

  -- 8. Context-lead requirement (e.g. researcher managing activity members/access)
  IF v_lab_perm.requires_context_lead AND NOT v_is_context_lead THEN
    RETURN false;
  END IF;

  -- 9. Ownership rule (e.g. analysis.cancel for non-lead)
  IF v_needs_ownership
     AND NOT v_is_context_lead
     AND v_lab_role NOT IN ('lab_admin', 'principal_investigator')
     AND p_record_owner_user_id IS NOT NULL
     AND v_actor_id IS DISTINCT FROM p_record_owner_user_id
  THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

ALTER FUNCTION public.app_has_effective_permission(uuid, text, uuid, uuid, uuid, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_has_effective_permission(uuid, text, uuid, uuid, uuid, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_has_effective_permission(uuid, text, uuid, uuid, uuid, text) TO lims_app;

-- ============================================================================
-- 21.5 Upgrade Activity Bootstrap & Membership Functions (019 -> 021)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_laboratory_activity_with_lead(
  p_lab_id uuid,
  p_project_id uuid,
  p_activity_code text,
  p_title text,
  p_activity_type text,
  p_access_level text DEFAULT 'lab',
  p_responsible_user_id uuid DEFAULT NULL,
  p_discipline_key text DEFAULT NULL,
  p_description text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_resp_id uuid;
  v_proj record;
  v_activity_id uuid;
  v_lock_uid uuid;
BEGIN
  -- Level 1: Lock and verify active actor session + lab membership
  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB_ACTIVITY' USING ERRCODE = '42501';
  END IF;

  v_resp_id := COALESCE(p_responsible_user_id, v_actor.user_id);

  -- Level 1 (deterministic order): Lock responsible user's lab_membership if distinct
  IF v_resp_id <> v_actor.user_id THEN
    FOR v_lock_uid IN
      SELECT lm.user_id
      FROM public.lab_memberships lm
      WHERE lm.lab_id = p_lab_id
        AND lm.user_id = v_resp_id
        AND lm.is_active = true
      ORDER BY lm.user_id ASC
      FOR SHARE OF lm
    LOOP
      NULL;
    END LOOP;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESPONSIBLE_USER_NOT_ACTIVE_LAB_MEMBER' USING ERRCODE = '23503';
    END IF;
  END IF;

  -- Level 2: Lock parent project if provided
  IF p_project_id IS NOT NULL THEN
    SELECT p.id, p.status INTO v_proj
    FROM public.projects p
    WHERE p.id = p_project_id AND p.lab_id = p_lab_id
    FOR SHARE OF p;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- Permission check via 21-key Deny-Wins intersection model ('activity.create')
  IF NOT public.app_has_effective_permission(p_lab_id, 'activity.create', p_project_id, NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_CREATE' USING ERRCODE = '42501';
  END IF;

  -- Level 3: Create activity
  INSERT INTO public.laboratory_activities (
    lab_id, project_id, activity_code, title, description,
    activity_type, discipline_key, access_level, status,
    responsible_user_id, created_by_user_id
  ) VALUES (
    p_lab_id, p_project_id, pg_catalog.btrim(p_activity_code), pg_catalog.btrim(p_title),
    p_description, p_activity_type, p_discipline_key, COALESCE(p_access_level, 'lab'),
    'planned', v_resp_id, v_actor.user_id
  )
  RETURNING id INTO v_activity_id;

  -- Level 4: Atomic initial activity_lead bootstrap
  INSERT INTO public.laboratory_activity_memberships (
    activity_id, lab_id, user_id, role, granted_by_user_id
  ) VALUES (
    v_activity_id, p_lab_id, v_actor.user_id, 'activity_lead', v_actor.user_id
  );

  INSERT INTO public.laboratory_activity_membership_history (
    activity_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes
  ) VALUES (
    v_activity_id, p_lab_id, v_actor.user_id, 'granted', NULL, 'activity_lead', v_actor.user_id,
    'Initial activity_lead assigned on activity creation'
  );

  IF v_resp_id <> v_actor.user_id THEN
    INSERT INTO public.laboratory_activity_memberships (
      activity_id, lab_id, user_id, role, granted_by_user_id
    ) VALUES (
      v_activity_id, p_lab_id, v_resp_id, 'activity_lead', v_actor.user_id
    );

    INSERT INTO public.laboratory_activity_membership_history (
      activity_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes
    ) VALUES (
      v_activity_id, p_lab_id, v_resp_id, 'granted', NULL, 'activity_lead', v_actor.user_id,
      'Responsible user assigned as activity_lead on creation'
    );
  END IF;

  RETURN v_activity_id;
END;
$$;

ALTER FUNCTION public.create_laboratory_activity_with_lead(uuid, uuid, text, text, text, text, uuid, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.create_laboratory_activity_with_lead(uuid, uuid, text, text, text, text, uuid, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.create_laboratory_activity_with_lead(uuid, uuid, text, text, text, text, uuid, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_grant_activity_access(
  p_lab_id uuid,
  p_activity_id uuid,
  p_user_id uuid,
  p_role text,
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_target_active boolean := false;
  v_activity record;
  v_existing record;
  v_other_leads int;
  v_membership_id uuid;
  v_lock_uid uuid;
BEGIN
  IF p_role NOT IN ('activity_lead', 'contributor', 'viewer') THEN
    RAISE EXCEPTION 'INVALID_ACTIVITY_ROLE' USING ERRCODE = '22023';
  END IF;

  -- Level 1: Lock actor + target lab_memberships
  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB_MEMBERSHIP' USING ERRCODE = '42501';
  END IF;

  IF p_user_id <> v_actor.user_id THEN
    FOR v_lock_uid IN
      SELECT lm.user_id
      FROM public.lab_memberships lm
      WHERE lm.lab_id = p_lab_id
        AND lm.user_id = p_user_id
        AND lm.is_active = true
      ORDER BY lm.user_id ASC
      FOR SHARE OF lm
    LOOP
      v_target_active := true;
    END LOOP;

    IF NOT v_target_active THEN
      RAISE EXCEPTION 'USER_NOT_ACTIVE_LAB_MEMBER' USING ERRCODE = '23503';
    END IF;
  END IF;

  -- Level 2 & 3: Lock parent project (if any), then laboratory_activity
  SELECT a.id, a.lab_id, a.project_id, a.status
    INTO v_activity
    FROM public.laboratory_activities a
   WHERE a.id = p_activity_id AND a.lab_id = p_lab_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVITY_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_activity.project_id IS NOT NULL THEN
    PERFORM 1 FROM public.projects p
    WHERE p.id = v_activity.project_id AND p.lab_id = p_lab_id
    FOR SHARE OF p;
  END IF;

  SELECT a.id, a.lab_id, a.project_id, a.status
    INTO v_activity
    FROM public.laboratory_activities a
   WHERE a.id = p_activity_id AND a.lab_id = p_lab_id
   FOR SHARE OF a;

  -- Permission check via 21-key Deny-Wins intersection model ('activity.members.manage')
  IF NOT public.app_has_effective_permission(p_lab_id, 'activity.members.manage', v_activity.project_id, p_activity_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_MEMBERS_MANAGE' USING ERRCODE = '42501';
  END IF;

  -- Level 4: Serialize activity-wide lead/membership transitions, then lock active row
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('act_members:' || p_activity_id::text));

  SELECT id, role INTO v_existing
  FROM public.laboratory_activity_memberships
  WHERE activity_id = p_activity_id AND lab_id = p_lab_id AND user_id = p_user_id AND revoked_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    v_membership_id := v_existing.id;

    -- Last active activity_lead guard on demotion
    IF v_existing.role = 'activity_lead' AND p_role <> 'activity_lead' THEN
      SELECT count(*)::int INTO v_other_leads
      FROM public.laboratory_activity_memberships
      WHERE activity_id = p_activity_id
        AND lab_id = p_lab_id
        AND role = 'activity_lead'
        AND revoked_at IS NULL
        AND id <> v_existing.id;

      IF v_other_leads = 0 THEN
        RAISE EXCEPTION 'LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF v_existing.role IS DISTINCT FROM p_role THEN
      UPDATE public.laboratory_activity_memberships
      SET role = p_role
      WHERE id = v_existing.id;

      INSERT INTO public.laboratory_activity_membership_history (
        activity_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes
      ) VALUES (
        p_activity_id, p_lab_id, p_user_id, 'role_changed', v_existing.role, p_role, v_actor.user_id, p_notes
      );
    END IF;
  ELSE
    INSERT INTO public.laboratory_activity_memberships (
      activity_id, lab_id, user_id, role, granted_by_user_id
    ) VALUES (
      p_activity_id, p_lab_id, p_user_id, p_role, v_actor.user_id
    )
    RETURNING id INTO v_membership_id;

    INSERT INTO public.laboratory_activity_membership_history (
      activity_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes
    ) VALUES (
      p_activity_id, p_lab_id, p_user_id, 'granted', NULL, p_role, v_actor.user_id, p_notes
    );
  END IF;

  RETURN v_membership_id;
END;
$$;

ALTER FUNCTION public.admin_grant_activity_access(uuid, uuid, uuid, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_grant_activity_access(uuid, uuid, uuid, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_grant_activity_access(uuid, uuid, uuid, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.admin_revoke_activity_access(
  p_lab_id uuid,
  p_activity_id uuid,
  p_user_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor record;
  v_activity record;
  v_existing record;
  v_other_leads int;
BEGIN
  -- Level 1: Lock actor lab_membership
  SELECT * INTO v_actor FROM public.assert_and_lock_active_lab_actor();
  IF v_actor.lab_id IS DISTINCT FROM p_lab_id THEN
    RAISE EXCEPTION 'FORBIDDEN_CROSS_LAB_MEMBERSHIP' USING ERRCODE = '42501';
  END IF;

  -- Level 2 & 3: Lock parent project (if any), then laboratory_activity
  SELECT a.id, a.lab_id, a.project_id
    INTO v_activity
    FROM public.laboratory_activities a
   WHERE a.id = p_activity_id AND a.lab_id = p_lab_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVITY_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_activity.project_id IS NOT NULL THEN
    PERFORM 1 FROM public.projects p
    WHERE p.id = v_activity.project_id AND p.lab_id = p_lab_id
    FOR SHARE OF p;
  END IF;

  SELECT a.id, a.lab_id, a.project_id
    INTO v_activity
    FROM public.laboratory_activities a
   WHERE a.id = p_activity_id AND a.lab_id = p_lab_id
   FOR SHARE OF a;

  -- Permission check via 21-key Deny-Wins intersection model ('activity.members.manage')
  IF NOT public.app_has_effective_permission(p_lab_id, 'activity.members.manage', v_activity.project_id, p_activity_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_MEMBERS_MANAGE' USING ERRCODE = '42501';
  END IF;

  -- Level 4: Serialize activity-wide lead/membership transitions, then lock active row
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('act_members:' || p_activity_id::text));

  SELECT id, role INTO v_existing
  FROM public.laboratory_activity_memberships
  WHERE activity_id = p_activity_id AND lab_id = p_lab_id AND user_id = p_user_id AND revoked_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVITY_MEMBERSHIP_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  -- Last active activity_lead guard
  IF v_existing.role = 'activity_lead' THEN
    SELECT count(*)::int INTO v_other_leads
    FROM public.laboratory_activity_memberships
    WHERE activity_id = p_activity_id
      AND lab_id = p_lab_id
      AND role = 'activity_lead'
      AND revoked_at IS NULL
      AND id <> v_existing.id;

    IF v_other_leads = 0 THEN
      RAISE EXCEPTION 'LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.laboratory_activity_memberships
  SET revoked_at = pg_catalog.clock_timestamp(),
      revoked_by_user_id = v_actor.user_id,
      revocation_reason = COALESCE(p_notes, 'revoked_by_admin')
  WHERE id = v_existing.id;

  INSERT INTO public.laboratory_activity_membership_history (
    activity_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes
  ) VALUES (
    p_activity_id, p_lab_id, p_user_id, 'revoked', v_existing.role, NULL, v_actor.user_id, p_notes
  );
END;
$$;

ALTER FUNCTION public.admin_revoke_activity_access(uuid, uuid, uuid, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.admin_revoke_activity_access(uuid, uuid, uuid, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.admin_revoke_activity_access(uuid, uuid, uuid, text) TO lims_app;

-- ============================================================================
-- 21.6 Atomic Lab Membership Deactivation (Correction F)
-- ============================================================================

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
  v_existing_id uuid := NULL;
  v_existing_role text;
  v_existing_is_active boolean;
  v_active_admin_count integer;
  v_membership_id uuid;
  v_action text;
  v_lock_rec record;
  v_act record;
  v_admin record;
  v_open_act_count integer := 0;
  v_revoked_act record;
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

  -- Level 1a: Lock actor & target lab_memberships in deterministic user_id ASC order
  FOR v_lock_rec IN
    SELECT id, user_id, role, is_active
    FROM public.lab_memberships
    WHERE lab_id = p_lab_id
      AND user_id IN (v_actor_id, p_user_id)
    ORDER BY user_id ASC
    FOR UPDATE
  LOOP
    IF v_lock_rec.user_id = p_user_id THEN
      v_existing_id := v_lock_rec.id;
      v_existing_role := v_lock_rec.role;
      v_existing_is_active := v_lock_rec.is_active;
    END IF;
  END LOOP;

  IF v_existing_id IS NOT NULL THEN
    -- Last active lab_admin guard
    IF v_existing_role = 'lab_admin' AND v_existing_is_active = true
       AND (p_role <> 'lab_admin' OR p_is_active = false) THEN
      SELECT count(*)::int INTO v_active_admin_count
      FROM public.lab_memberships
      WHERE lab_id = p_lab_id AND role = 'lab_admin' AND is_active = true AND id <> v_existing_id;

      IF v_active_admin_count = 0 THEN
        RAISE EXCEPTION 'LAST_LAB_ADMIN_CANNOT_BE_REMOVED' USING ERRCODE = '42501';
      END IF;
    END IF;

    UPDATE public.lab_memberships
    SET role = p_role, is_active = p_is_active
    WHERE id = v_existing_id;

    v_membership_id := v_existing_id;

    IF v_existing_is_active = true AND p_is_active = false THEN
      v_action := 'deactivated';

      -- Level 1b: Lock & revoke active sessions for user in this lab
      FOR v_lock_rec IN
        SELECT id FROM public.sessions
        WHERE user_id = p_user_id AND active_lab_id = p_lab_id AND revoked_at IS NULL
        ORDER BY id ASC
        FOR UPDATE
      LOOP
        UPDATE public.sessions
        SET revoked_at = pg_catalog.clock_timestamp()
        WHERE id = v_lock_rec.id;
      END LOOP;

      -- Level 3: Lock open laboratory_activities where deactivated user is responsible_user_id
      FOR v_act IN
        SELECT id, activity_code, title
        FROM public.laboratory_activities
        WHERE lab_id = p_lab_id
          AND responsible_user_id = p_user_id
          AND status NOT IN ('completed', 'archived', 'cancelled')
        ORDER BY id ASC
        FOR SHARE
      LOOP
        v_open_act_count := v_open_act_count + 1;
      END LOOP;

      -- Level 4a: Lock & close active laboratory_activity_memberships
      FOR v_revoked_act IN
        SELECT id, activity_id, role
        FROM public.laboratory_activity_memberships
        WHERE lab_id = p_lab_id
          AND user_id = p_user_id
          AND revoked_at IS NULL
        ORDER BY id ASC
        FOR UPDATE
      LOOP
        UPDATE public.laboratory_activity_memberships
        SET revoked_at = pg_catalog.clock_timestamp(),
            revoked_by_user_id = v_actor_id,
            revocation_reason = 'lab_membership_deactivated'
        WHERE id = v_revoked_act.id;

        INSERT INTO public.laboratory_activity_membership_history (
          activity_id, lab_id, user_id, action, previous_role, new_role, actor_user_id, notes
        ) VALUES (
          v_revoked_act.activity_id, p_lab_id, p_user_id, 'revoked_by_lab_deactivation',
          v_revoked_act.role, NULL, v_actor_id, p_notes
        );
      END LOOP;

      -- Level 4b: Notify active lab_admins if open activities lost their responsible user
      IF v_open_act_count > 0 THEN
        FOR v_admin IN
          SELECT user_id FROM public.lab_memberships
          WHERE lab_id = p_lab_id AND role = 'lab_admin' AND is_active = true
        LOOP
          INSERT INTO public.admin_notifications (
            lab_id, recipient_user_id, notification_type, title, message, entity_type, entity_id
          ) VALUES (
            p_lab_id,
            v_admin.user_id,
            'activity_responsible_deactivated',
            'Faaliyet sorumlusu pasifleştirildi',
            pg_catalog.format('%s açık laboratuvar faaliyetinin sorumlusu pasifleştirildi; yeni activity_lead atanmalıdır.', v_open_act_count),
            'laboratory_activity',
            NULL
          );
        END LOOP;
      END IF;
    ELSIF v_existing_is_active = false AND p_is_active = true THEN
      v_action := 'reactivated';
    ELSE
      v_action := 'role_changed';
    END IF;

    INSERT INTO public.membership_history (lab_id, user_id, action, previous_role, new_role, actor_user_id, notes)
    VALUES (p_lab_id, p_user_id, v_action, v_existing_role, p_role, v_actor_id, p_notes);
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
