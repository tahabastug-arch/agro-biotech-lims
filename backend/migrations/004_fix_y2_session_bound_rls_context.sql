-- ============================================================================
-- Migration: 004_fix_y2_session_bound_rls_context.sql
-- Purpose: Remediate security audit finding Y2.
--          1. Replaces client-mutable `app.current_user_id` and `app.current_lab_id`
--             GUC trust in RLS with session-bound identity derived from
--             `app.current_session_token_hash` verified against `public.sessions`,
--             `public.users`, `public.lab_memberships`, and `public.labs` using
--             wall-clock time (`pg_catalog.clock_timestamp()`).
--          2. Revokes direct `INSERT`, `UPDATE`, `DELETE`, and secret-column
--             (`token_hash`, `csrf_token_hash`) `SELECT` privileges on
--             `public.sessions` from `lims_app`.
--          3. Introduces `SECURITY DEFINER` session lifecycle functions
--             (`auth_create_session`, `auth_revoke_session`, `auth_switch_session_lab`)
--             enforcing canonical lock ordering, 64-bit transaction-level
--             advisory locking on same-session switches, and fail-closed revocation
--             of expired or invalid current sessions.
-- ============================================================================

-- ============================================================================
-- 1. Session Token Hash GUC Reader & Verified RLS Identity Functions
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_current_session_token_hash()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN nullif(pg_catalog.current_setting('app.current_session_token_hash', true), '') ~ '^[0-9a-f]{64}$'
      THEN nullif(pg_catalog.current_setting('app.current_session_token_hash', true), '')
    ELSE NULL
  END;
$$;

ALTER FUNCTION public.app_current_session_token_hash() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_current_session_token_hash() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_current_session_token_hash() TO lims_app;

CREATE OR REPLACE FUNCTION public.current_authenticated_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.user_id
  FROM public.sessions s
  JOIN public.users u
    ON u.id = s.user_id
  JOIN public.lab_memberships lm
    ON lm.lab_id = s.active_lab_id
   AND lm.user_id = u.id
  JOIN public.labs l
    ON l.id = s.active_lab_id
  WHERE s.token_hash = public.app_current_session_token_hash()
    AND s.revoked_at IS NULL
    AND s.expires_at > pg_catalog.clock_timestamp()
    AND u.is_active = true
    AND lm.is_active = true
    AND l.is_active = true
  LIMIT 1;
$$;

ALTER FUNCTION public.current_authenticated_user_id() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.current_authenticated_user_id() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.current_authenticated_user_id() TO lims_app;

CREATE OR REPLACE FUNCTION public.current_authenticated_lab_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.active_lab_id
  FROM public.sessions s
  JOIN public.users u
    ON u.id = s.user_id
  JOIN public.lab_memberships lm
    ON lm.lab_id = s.active_lab_id
   AND lm.user_id = u.id
  JOIN public.labs l
    ON l.id = s.active_lab_id
  WHERE s.token_hash = public.app_current_session_token_hash()
    AND s.revoked_at IS NULL
    AND s.expires_at > pg_catalog.clock_timestamp()
    AND u.is_active = true
    AND lm.is_active = true
    AND l.is_active = true
  LIMIT 1;
$$;

ALTER FUNCTION public.current_authenticated_lab_id() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.current_authenticated_lab_id() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.current_authenticated_lab_id() TO lims_app;

-- Replace legacy GUC-reading functions so all RLS policies derive identity
-- exclusively from the verified session token hash and ignore client-set
-- `app.current_user_id` and `app.current_lab_id` GUCs.
CREATE OR REPLACE FUNCTION public.app_current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT public.current_authenticated_user_id();
$$;

ALTER FUNCTION public.app_current_user_id() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_current_user_id() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_current_user_id() TO lims_app;

CREATE OR REPLACE FUNCTION public.app_current_lab_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT public.current_authenticated_lab_id();
$$;

ALTER FUNCTION public.app_current_lab_id() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_current_lab_id() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_current_lab_id() TO lims_app;

-- Align search_path and ownership on existing SECURITY DEFINER helpers from 001
CREATE OR REPLACE FUNCTION public.app_is_active_member_of_current_lab()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.lab_memberships lm
    JOIN public.labs l
      ON l.id = lm.lab_id
    WHERE lm.lab_id = public.current_authenticated_lab_id()
      AND lm.user_id = public.current_authenticated_user_id()
      AND lm.is_active = true
      AND l.is_active = true
  );
$$;

ALTER FUNCTION public.app_is_active_member_of_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_is_active_member_of_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_is_active_member_of_current_lab() TO lims_app;

CREATE OR REPLACE FUNCTION public.app_current_user_lab_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT lm.role
  FROM public.lab_memberships lm
  JOIN public.labs l
    ON l.id = lm.lab_id
  WHERE lm.lab_id = public.current_authenticated_lab_id()
    AND lm.user_id = public.current_authenticated_user_id()
    AND lm.is_active = true
    AND l.is_active = true
  LIMIT 1;
$$;

ALTER FUNCTION public.app_current_user_lab_role() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_current_user_lab_role() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_current_user_lab_role() TO lims_app;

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
SET search_path = pg_catalog, public, pg_temp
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

ALTER FUNCTION public.audit_record_PreAuth_event(text, text, text, jsonb) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.audit_record_PreAuth_event(text, text, text, jsonb) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.audit_record_PreAuth_event(text, text, text, jsonb) TO lims_app;

-- ============================================================================
-- 2. Session Verification & Lifecycle SECURITY DEFINER Functions
-- ============================================================================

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
SET search_path = pg_catalog, public, pg_temp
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
  WHERE p_token_hash ~ '^[0-9a-f]{64}$'
    AND s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > pg_catalog.clock_timestamp()
    AND u.is_active = true
    AND lm.is_active = true
    AND l.is_active = true
  LIMIT 1;
$$;

ALTER FUNCTION public.auth_verify_session_token(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_verify_session_token(text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_verify_session_token(text) TO lims_app;

CREATE OR REPLACE FUNCTION public.auth_create_session(
  p_user_id uuid,
  p_active_lab_id uuid,
  p_token_hash text,
  p_csrf_token_hash text,
  p_ip_address text,
  p_user_agent text,
  p_expires_at timestamptz
)
RETURNS TABLE (
  session_id uuid,
  active_lab_id uuid,
  expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_target_lab_id uuid;
  v_lab_active boolean := false;
  v_user_active boolean := false;
  v_membership_active boolean := false;
  v_inserted_id uuid;
  v_inserted_expires_at timestamptz;
BEGIN
  IF p_user_id IS NULL
     OR p_token_hash IS NULL
     OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_csrf_token_hash IS NULL
     OR p_csrf_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL
     OR p_expires_at <= pg_catalog.clock_timestamp()
  THEN
    RAISE EXCEPTION 'INVALID_SESSION_PARAMETERS'
      USING ERRCODE = '22023';
  END IF;

  -- Verify user has at least one active membership in an active lab
  SELECT l.id
    INTO v_target_lab_id
  FROM public.lab_memberships lm
  JOIN public.labs l ON l.id = lm.lab_id
  WHERE lm.user_id = p_user_id
    AND lm.is_active = true
    AND l.is_active = true
  ORDER BY lm.is_primary DESC, l.name ASC
  LIMIT 1;

  IF v_target_lab_id IS NULL THEN
    RAISE EXCEPTION 'NO_ACTIVE_LAB_MEMBERSHIP'
      USING ERRCODE = '42501';
  END IF;

  IF p_active_lab_id IS NOT NULL THEN
    v_target_lab_id := p_active_lab_id;
  END IF;

  -- Canonical lock order: 1. labs -> 2. users -> 3. lab_memberships -> 4. sessions
  SELECT l.is_active
    INTO v_lab_active
  FROM public.labs l
  WHERE l.id = v_target_lab_id
  FOR SHARE OF l;

  SELECT u.is_active
    INTO v_user_active
  FROM public.users u
  WHERE u.id = p_user_id
  FOR SHARE OF u;

  SELECT lm.is_active
    INTO v_membership_active
  FROM public.lab_memberships lm
  WHERE lm.user_id = p_user_id
    AND lm.lab_id = v_target_lab_id
  FOR SHARE OF lm;

  IF v_user_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'UNAUTHENTICATED'
      USING ERRCODE = '42501';
  END IF;

  IF v_lab_active IS DISTINCT FROM true OR v_membership_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'LAB_ACCESS_DENIED'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.sessions (
    user_id,
    active_lab_id,
    token_hash,
    csrf_token_hash,
    ip_address,
    user_agent,
    expires_at
  ) VALUES (
    p_user_id,
    v_target_lab_id,
    p_token_hash,
    p_csrf_token_hash,
    p_ip_address,
    CASE WHEN p_user_agent IS NULL THEN NULL ELSE left(p_user_agent, 500) END,
    p_expires_at
  )
  RETURNING id, public.sessions.expires_at
  INTO v_inserted_id, v_inserted_expires_at;

  session_id := v_inserted_id;
  active_lab_id := v_target_lab_id;
  expires_at := v_inserted_expires_at;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION public.auth_create_session(uuid, uuid, text, text, text, text, timestamptz) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_create_session(uuid, uuid, text, text, text, text, timestamptz) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_create_session(uuid, uuid, text, text, text, text, timestamptz) TO lims_app;

CREATE OR REPLACE FUNCTION public.auth_revoke_session(p_token_hash text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;

  UPDATE public.sessions s
  SET revoked_at = pg_catalog.clock_timestamp(),
      last_seen_at = pg_catalog.clock_timestamp()
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

ALTER FUNCTION public.auth_revoke_session(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_revoke_session(text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_revoke_session(text) TO lims_app;

CREATE OR REPLACE FUNCTION public.auth_switch_session_lab(
  p_token_hash text,
  p_target_lab_id uuid
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_initial_session record;
  v_locked_session record;
  v_lab_row record;
  v_membership_row record;
  v_user_active boolean := false;
  v_current_lab_active boolean := false;
  v_target_lab_active boolean := false;
  v_current_membership_active boolean := false;
  v_target_membership_active boolean := false;
BEGIN
  IF p_token_hash IS NULL
     OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_target_lab_id IS NULL
  THEN
    RETURN 'UNAUTHENTICATED';
  END IF;

  -- Step 0: Unlocked lookup of unrevoked session to obtain session_id for Level 0 advisory lock.
  SELECT s.id, s.user_id, s.active_lab_id
    INTO v_initial_session
  FROM public.sessions s
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
  LIMIT 1;

  IF NOT FOUND OR v_initial_session.id IS NULL THEN
    RETURN 'UNAUTHENTICATED';
  END IF;

  -- Step 0a (Level 0 Lock): Serialize concurrent switch requests on the same session
  -- using a 64-bit transaction-level advisory lock before acquiring any table locks.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('agro_lims_session_switch:' || v_initial_session.id::text, 202604)
  );

  -- Step 0b: Re-read session after acquiring the Level 0 advisory lock so any prior
  -- same-session switch that committed while we waited is reflected in `v_initial_session`.
  SELECT s.id, s.user_id, s.active_lab_id
    INTO v_initial_session
  FROM public.sessions s
  WHERE s.id = v_initial_session.id
    AND s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
  LIMIT 1;

  IF NOT FOUND OR v_initial_session.id IS NULL THEN
    RETURN 'UNAUTHENTICATED';
  END IF;

  -- Step 1 (Level 1 Lock - public.labs): Lock only the current and target labs
  -- (at most 2 rows) in deterministic UUID order (ORDER BY l.id ASC) FOR SHARE,
  -- recording active status directly from the locked rows.
  FOR v_lab_row IN
    SELECT l.id, l.is_active
    FROM public.labs l
    WHERE l.id IN (v_initial_session.active_lab_id, p_target_lab_id)
    ORDER BY l.id ASC
    FOR SHARE OF l
  LOOP
    IF v_lab_row.id = v_initial_session.active_lab_id AND v_lab_row.is_active THEN
      v_current_lab_active := true;
    END IF;
    IF v_lab_row.id = p_target_lab_id AND v_lab_row.is_active THEN
      v_target_lab_active := true;
    END IF;
  END LOOP;

  -- Step 2 (Level 2 Lock - public.users): Lock the session user row FOR SHARE.
  SELECT u.is_active
    INTO v_user_active
  FROM public.users u
  WHERE u.id = v_initial_session.user_id
  FOR SHARE OF u;

  -- Step 3 (Level 3 Lock - public.lab_memberships): Lock the user's memberships
  -- for the current and target labs in deterministic UUID order (ORDER BY lm.id ASC)
  -- FOR SHARE, recording active status exclusively from the locked rows so unlocked
  -- concurrent membership inserts cannot grant access in the same transaction.
  FOR v_membership_row IN
    SELECT lm.id, lm.lab_id, lm.is_active
    FROM public.lab_memberships lm
    WHERE lm.user_id = v_initial_session.user_id
      AND lm.lab_id IN (v_initial_session.active_lab_id, p_target_lab_id)
    ORDER BY lm.id ASC
    FOR SHARE OF lm
  LOOP
    IF v_membership_row.lab_id = v_initial_session.active_lab_id AND v_membership_row.is_active THEN
      v_current_membership_active := true;
    END IF;
    IF v_membership_row.lab_id = p_target_lab_id AND v_membership_row.is_active THEN
      v_target_membership_active := true;
    END IF;
  END LOOP;

  -- Step 4 (Level 4 Lock - public.sessions): Lock the session row FOR UPDATE.
  SELECT s.id, s.user_id, s.active_lab_id, s.expires_at
    INTO v_locked_session
  FROM public.sessions s
  WHERE s.id = v_initial_session.id
    AND s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
  LIMIT 1
  FOR UPDATE OF s;

  IF NOT FOUND OR v_locked_session.id IS NULL THEN
    RETURN 'UNAUTHENTICATED';
  END IF;

  -- Defense-in-depth & validity verification under lock:
  -- If session attributes mutated unexpectedly, or the session expired (evaluated
  -- against wall-clock `clock_timestamp()`), or the user/current-lab/current-membership
  -- is inactive, permanently revoke the session and return UNAUTHENTICATED.
  IF v_locked_session.active_lab_id IS DISTINCT FROM v_initial_session.active_lab_id
     OR v_locked_session.user_id IS DISTINCT FROM v_initial_session.user_id
     OR v_locked_session.expires_at <= pg_catalog.clock_timestamp()
     OR v_user_active IS DISTINCT FROM true
     OR NOT v_current_lab_active
     OR NOT v_current_membership_active
  THEN
    UPDATE public.sessions s
    SET revoked_at = pg_catalog.clock_timestamp(),
        last_seen_at = pg_catalog.clock_timestamp()
    WHERE s.id = v_locked_session.id
      AND s.revoked_at IS NULL;
    RETURN 'UNAUTHENTICATED';
  END IF;

  -- Target lab authorization check:
  -- If only the target lab is inactive or the user has no locked active membership
  -- in the target lab, deny the switch WITHOUT revoking the valid current session.
  IF NOT v_target_lab_active OR NOT v_target_membership_active THEN
    RETURN 'LAB_ACCESS_DENIED';
  END IF;

  UPDATE public.sessions s
  SET active_lab_id = p_target_lab_id,
      last_seen_at = pg_catalog.clock_timestamp()
  WHERE s.id = v_locked_session.id;

  RETURN 'OK';
END;
$$;

ALTER FUNCTION public.auth_switch_session_lab(text, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_switch_session_lab(text, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_switch_session_lab(text, uuid) TO lims_app;

-- ============================================================================
-- 3. FORCE ROW LEVEL SECURITY & Policy Hardening on Core Auth Tables
-- ============================================================================

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS users_owner_admin_policy ON public.users;
CREATE POLICY users_owner_admin_policy ON public.users
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

ALTER TABLE public.lab_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_memberships FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lab_memberships_owner_admin_policy ON public.lab_memberships;
CREATE POLICY lab_memberships_owner_admin_policy ON public.lab_memberships
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sessions_owner_admin_policy ON public.sessions;
CREATE POLICY sessions_owner_admin_policy ON public.sessions
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

-- Remove direct INSERT and UPDATE policies for lims_app on public.sessions
-- and scope SELECT strictly to the current authenticated session row.
DROP POLICY IF EXISTS sessions_insert_own ON public.sessions;
DROP POLICY IF EXISTS sessions_update_own ON public.sessions;
DROP POLICY IF EXISTS sessions_select_own ON public.sessions;

CREATE POLICY sessions_select_own ON public.sessions
  FOR SELECT
  TO lims_app
  USING (
    token_hash = public.app_current_session_token_hash()
    AND revoked_at IS NULL
    AND expires_at > pg_catalog.clock_timestamp()
    AND user_id = public.current_authenticated_user_id()
  );

-- ============================================================================
-- 4. Table & Column-Level Privilege Hardening on public.sessions
-- ============================================================================

-- Explicitly revoke both table-level and column-level privileges from PUBLIC and lims_app
REVOKE ALL PRIVILEGES ON TABLE public.sessions FROM PUBLIC, lims_app;
REVOKE ALL PRIVILEGES (
  id,
  user_id,
  active_lab_id,
  token_hash,
  csrf_token_hash,
  ip_address,
  user_agent,
  expires_at,
  revoked_at,
  last_seen_at,
  created_at
) ON TABLE public.sessions FROM PUBLIC, lims_app;

-- Grant SELECT ONLY on non-secret session metadata columns to lims_app
-- (`token_hash` and `csrf_token_hash` are strictly excluded; no INSERT/UPDATE/DELETE granted)
GRANT SELECT (
  id,
  user_id,
  active_lab_id,
  ip_address,
  user_agent,
  expires_at,
  revoked_at,
  last_seen_at,
  created_at
) ON TABLE public.sessions TO lims_app;
