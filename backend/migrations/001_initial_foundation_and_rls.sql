-- ============================================================================
-- Migration: 001_initial_foundation_and_rls.sql
-- Purpose: Core multi-lab foundation schema, least-privilege runtime grants,
--          SECURITY DEFINER authentication bootstrap functions, Row-Level
--          Security (RLS) policies, and immutable audit logging.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Ensure owner and runtime roles exist with strict non-privileged attributes
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_owner') THEN
    CREATE ROLE lims_owner WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      NOREPLICATION;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lims_app') THEN
    CREATE ROLE lims_app WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      NOREPLICATION;
  END IF;
END
$$;

-- ============================================================================
-- 1. Context Helper Functions (Transaction-local context via set_config)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN nullif(current_setting('app.current_user_id', true), '') IS NULL THEN NULL
    ELSE nullif(current_setting('app.current_user_id', true), '')::uuid
  END;
$$;

CREATE OR REPLACE FUNCTION public.app_current_lab_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN nullif(current_setting('app.current_lab_id', true), '') IS NULL THEN NULL
    ELSE nullif(current_setting('app.current_lab_id', true), '')::uuid
  END;
$$;

-- ============================================================================
-- 2. Core Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.labs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (char_length(code) BETWEEN 3 AND 64),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  department text NOT NULL CHECK (char_length(department) BETWEEN 2 AND 200),
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND char_length(email) BETWEEN 5 AND 254),
  full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 160),
  title text,
  password_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lab_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (
    role IN (
      'lab_admin',
      'principal_investigator',
      'researcher',
      'analyst',
      'technician',
      'viewer'
    )
  ),
  is_primary boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_lab_memberships_user_active
  ON public.lab_memberships (user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_lab_memberships_lab_active
  ON public.lab_memberships (lab_id, is_active);

CREATE TABLE IF NOT EXISTS public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  active_lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  csrf_token_hash text NOT NULL CHECK (char_length(csrf_token_hash) = 64),
  ip_address text,
  user_agent text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON public.sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_active_lookup
  ON public.sessions (token_hash)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (char_length(code) BETWEEN 3 AND 64),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 240),
  summary text,
  crop_species text,
  research_area text NOT NULL CHECK (char_length(research_area) BETWEEN 2 AND 200),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('planning', 'active', 'on_hold', 'completed', 'archived')
  ),
  access_level text NOT NULL DEFAULT 'lab_members' CHECK (
    access_level IN ('lab_members', 'restricted')
  ),
  lead_researcher_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  start_date date,
  target_end_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_id, code),
  UNIQUE (id, lab_id)
);

CREATE INDEX IF NOT EXISTS idx_projects_lab_status ON public.projects (lab_id, status);

CREATE TABLE IF NOT EXISTS public.project_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  lab_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  project_role text NOT NULL CHECK (
    project_role IN ('project_lead', 'researcher', 'analyst', 'observer')
  ),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, user_id),
  FOREIGN KEY (project_id, lab_id) REFERENCES public.projects(id, lab_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_memberships_user_lab
  ON public.project_memberships (user_id, lab_id);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid REFERENCES public.labs(id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 3 AND 120),
  entity_type text NOT NULL CHECK (char_length(entity_type) BETWEEN 2 AND 80),
  entity_id text,
  ip_address text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_lab_created
  ON public.audit_logs (lab_id, created_at DESC);

-- ============================================================================
-- 3. Audit Log Immutability Trigger (Append-Only Enforcement)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs table is immutable; UPDATE and DELETE operations are prohibited'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 4. Narrowly Scoped SECURITY DEFINER Functions
--    Used ONLY where pre-authentication lookup or non-recursive membership
--    boolean verification is required.
--    Security controls:
--    - Owned by migration/schema owner (lims_owner)
--    - Explicit `SET search_path = pg_catalog, public`
--    - REVOKE ALL FROM PUBLIC; GRANT EXECUTE ONLY to lims_app
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_is_active_member_of_current_lab()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.lab_memberships lm
    WHERE lm.lab_id = public.app_current_lab_id()
      AND lm.user_id = public.app_current_user_id()
      AND lm.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.app_current_user_lab_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT lm.role
  FROM public.lab_memberships lm
  WHERE lm.lab_id = public.app_current_lab_id()
    AND lm.user_id = public.app_current_user_id()
    AND lm.is_active = true
  LIMIT 1;
$$;

-- Pre-login user credential lookup by normalized email.
-- Prevents granting lims_app direct SELECT on users.password_hash.
CREATE OR REPLACE FUNCTION public.auth_lookup_user_for_login(p_email text)
RETURNS TABLE (
  user_id uuid,
  email text,
  full_name text,
  title text,
  password_hash text,
  is_active boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    u.id AS user_id,
    u.email,
    u.full_name,
    u.title,
    u.password_hash,
    u.is_active
  FROM public.users u
  WHERE u.email = lower(trim(p_email))
  LIMIT 1;
$$;

-- Pre-request session verification by SHA-256 token_hash.
-- Validates session is not revoked, not expired, user is active, and active_lab membership is active.
CREATE OR REPLACE FUNCTION public.auth_verify_session_token(p_token_hash text)
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  email text,
  full_name text,
  title text,
  active_lab_id uuid,
  active_lab_role text,
  csrf_token_hash text,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id AS session_id,
    u.id AS user_id,
    u.email,
    u.full_name,
    u.title,
    s.active_lab_id,
    lm.role AS active_lab_role,
    s.csrf_token_hash,
    s.expires_at
  FROM public.sessions s
  JOIN public.users u
    ON u.id = s.user_id
  JOIN public.lab_memberships lm
    ON lm.lab_id = s.active_lab_id
   AND lm.user_id = u.id
  JOIN public.labs l
    ON l.id = s.active_lab_id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND u.is_active = true
    AND lm.is_active = true
    AND l.is_active = true
  LIMIT 1;
$$;

-- Record failed login attempt in audit_logs before an authenticated context exists
CREATE OR REPLACE FUNCTION public.audit_record_PreAuth_event(
  p_event_type text,
  p_entity_id text,
  p_ip_address text,
  p_metadata jsonb
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.audit_logs (
    lab_id,
    actor_user_id,
    event_type,
    entity_type,
    entity_id,
    ip_address,
    metadata
  ) VALUES (
    NULL,
    NULL,
    p_event_type,
    'auth',
    p_entity_id,
    p_ip_address,
    coalesce(p_metadata, '{}'::jsonb)
  );
$$;

-- ============================================================================
-- 5. Row-Level Security (RLS) Enablement & Policies
-- ============================================================================

-- Enable RLS on all application tables.
-- Force RLS on tenant/domain tables (labs, projects, project_memberships, audit_logs).
ALTER TABLE public.labs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.labs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.lab_memberships ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects FORCE ROW LEVEL SECURITY;

ALTER TABLE public.project_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

-- Schema owner (lims_owner) administrative policies for FORCE RLS tables
-- (Used only by migration/seed connection and narrowly-scoped SECURITY DEFINER functions;
--  runtime application connects exclusively as lims_app.)
DROP POLICY IF EXISTS labs_owner_admin_policy ON public.labs;
CREATE POLICY labs_owner_admin_policy ON public.labs
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS projects_owner_admin_policy ON public.projects;
CREATE POLICY projects_owner_admin_policy ON public.projects
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS project_memberships_owner_admin_policy ON public.project_memberships;
CREATE POLICY project_memberships_owner_admin_policy ON public.project_memberships
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS audit_logs_owner_admin_policy ON public.audit_logs;
CREATE POLICY audit_logs_owner_admin_policy ON public.audit_logs
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

-- 5.1 labs policies:
-- A user can only see active labs where they have an active membership.
DROP POLICY IF EXISTS labs_select_member_only ON public.labs;
CREATE POLICY labs_select_member_only ON public.labs
  FOR SELECT
  TO lims_app
  USING (
    is_active = true
    AND EXISTS (
      SELECT 1
      FROM public.lab_memberships lm
      WHERE lm.lab_id = labs.id
        AND lm.user_id = public.app_current_user_id()
        AND lm.is_active = true
    )
  );

-- 5.2 lab_memberships policies:
-- A user can see their own memberships across labs, or co-members within their active lab.
DROP POLICY IF EXISTS lab_memberships_select_policy ON public.lab_memberships;
CREATE POLICY lab_memberships_select_policy ON public.lab_memberships
  FOR SELECT
  TO lims_app
  USING (
    user_id = public.app_current_user_id()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
    )
  );

-- 5.3 users policies:
-- A user can read their own profile or profiles of active members in their active lab.
-- (Note: column-level privilege blocks password_hash from ever being read by lims_app)
DROP POLICY IF EXISTS users_select_policy ON public.users;
CREATE POLICY users_select_policy ON public.users
  FOR SELECT
  TO lims_app
  USING (
    id = public.app_current_user_id()
    OR (
      public.app_is_active_member_of_current_lab()
      AND EXISTS (
        SELECT 1
        FROM public.lab_memberships lm
        WHERE lm.lab_id = public.app_current_lab_id()
          AND lm.user_id = users.id
          AND lm.is_active = true
      )
    )
  );

-- 5.4 sessions policies:
-- A user can only select, insert, or update (revoke/switch lab) their own sessions,
-- and only when the session's active_lab_id is a lab they actively belong to.
DROP POLICY IF EXISTS sessions_select_own ON public.sessions;
CREATE POLICY sessions_select_own ON public.sessions
  FOR SELECT
  TO lims_app
  USING (user_id = public.app_current_user_id());

DROP POLICY IF EXISTS sessions_insert_own ON public.sessions;
CREATE POLICY sessions_insert_own ON public.sessions
  FOR INSERT
  TO lims_app
  WITH CHECK (
    user_id = public.app_current_user_id()
    AND active_lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
  );

DROP POLICY IF EXISTS sessions_update_own ON public.sessions;
CREATE POLICY sessions_update_own ON public.sessions
  FOR UPDATE
  TO lims_app
  USING (user_id = public.app_current_user_id())
  WITH CHECK (
    user_id = public.app_current_user_id()
    AND EXISTS (
      SELECT 1
      FROM public.lab_memberships lm
      WHERE lm.lab_id = sessions.active_lab_id
        AND lm.user_id = public.app_current_user_id()
        AND lm.is_active = true
    )
  );

-- 5.5 project_memberships policies:
-- Visible only within the active lab to the assigned user or lab leadership.
DROP POLICY IF EXISTS project_memberships_select_policy ON public.project_memberships;
CREATE POLICY project_memberships_select_policy ON public.project_memberships
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND (
      user_id = public.app_current_user_id()
      OR public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

-- 5.6 projects policies:
-- SELECT requires:
-- 1. Project belongs to active lab (`lab_id = app_current_lab_id()`)
-- 2. User is an active member of that lab
-- 3. Either:
--    a) User is `lab_admin` or `principal_investigator` in the lab, OR
--    b) Project `access_level = 'lab_members'`, OR
--    c) Project is `'restricted'` and user has an explicit `project_memberships` row or is `lead_researcher_id`
DROP POLICY IF EXISTS projects_select_policy ON public.projects;
CREATE POLICY projects_select_policy ON public.projects
  FOR SELECT
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND (
      public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
      OR access_level = 'lab_members'
      OR lead_researcher_id = public.app_current_user_id()
      OR EXISTS (
        SELECT 1
        FROM public.project_memberships pm
        WHERE pm.project_id = projects.id
          AND pm.lab_id = projects.lab_id
          AND pm.user_id = public.app_current_user_id()
      )
    )
  );

-- INSERT/UPDATE on projects restricted to active lab_admin or principal_investigator in the active lab
DROP POLICY IF EXISTS projects_insert_policy ON public.projects;
CREATE POLICY projects_insert_policy ON public.projects
  FOR INSERT
  TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
  );

DROP POLICY IF EXISTS projects_update_policy ON public.projects;
CREATE POLICY projects_update_policy ON public.projects
  FOR UPDATE
  TO lims_app
  USING (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
  )
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
  );

-- 5.7 audit_logs policies:
-- Append-only INSERT for authenticated user in their active lab;
-- SELECT allowed for lab_admin or principal_investigator in their active lab.
DROP POLICY IF EXISTS audit_logs_insert_policy ON public.audit_logs;
CREATE POLICY audit_logs_insert_policy ON public.audit_logs
  FOR INSERT
  TO lims_app
  WITH CHECK (
    actor_user_id = public.app_current_user_id()
    AND (
      lab_id IS NULL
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
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
  );

-- ============================================================================
-- 6. Least-Privilege Grants for Runtime Role (lims_app)
-- ============================================================================

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO lims_app;

-- Revoke everything on application tables and sequences first to ensure deterministic privilege state
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, lims_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, lims_app;

-- Explicitly revoke PUBLIC execution on all application functions
REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.app_current_user_id() FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.app_current_lab_id() FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.app_is_active_member_of_current_lab() FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.app_current_user_lab_role() FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.auth_lookup_user_for_login(text) FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.auth_verify_session_token(text) FROM PUBLIC, lims_app;
REVOKE ALL ON FUNCTION public.audit_record_PreAuth_event(text, text, text, jsonb) FROM PUBLIC, lims_app;

-- Table grants (Note: users.password_hash is intentionally excluded from SELECT grant!)
GRANT SELECT ON TABLE public.labs TO lims_app;
GRANT SELECT (id, email, full_name, title, is_active, created_at, updated_at) ON TABLE public.users TO lims_app;
GRANT SELECT ON TABLE public.lab_memberships TO lims_app;
GRANT SELECT, INSERT, UPDATE (active_lab_id, revoked_at, last_seen_at) ON TABLE public.sessions TO lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.projects TO lims_app;
GRANT SELECT ON TABLE public.project_memberships TO lims_app;
GRANT SELECT, INSERT ON TABLE public.audit_logs TO lims_app;

-- Function execution grants
GRANT EXECUTE ON FUNCTION public.app_current_user_id() TO lims_app;
GRANT EXECUTE ON FUNCTION public.app_current_lab_id() TO lims_app;
GRANT EXECUTE ON FUNCTION public.app_is_active_member_of_current_lab() TO lims_app;
GRANT EXECUTE ON FUNCTION public.app_current_user_lab_role() TO lims_app;
GRANT EXECUTE ON FUNCTION public.auth_lookup_user_for_login(text) TO lims_app;
GRANT EXECUTE ON FUNCTION public.auth_verify_session_token(text) TO lims_app;
GRANT EXECUTE ON FUNCTION public.audit_record_PreAuth_event(text, text, text, jsonb) TO lims_app;
