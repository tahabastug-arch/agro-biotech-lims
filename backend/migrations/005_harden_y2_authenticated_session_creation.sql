-- ============================================================================
-- Migration: 005_harden_y2_authenticated_session_creation.sql
-- Purpose: Remediate unauthenticated session creation privilege in Y2:
--          1. Revokes and drops the 7-argument `public.auth_create_session(uuid, ...)`
--             function from Migration 004 so `lims_app` cannot mint a session for
--             an arbitrary `user_id` without proving knowledge of the user's password.
--          2. Replaces `public.auth_create_session` with an atomic, password-verified
--             8-argument `SECURITY DEFINER` function that validates `p_email` and
--             `p_candidate_phc` via `public.auth_verify_password_for_login`, acquires
--             canonical `FOR SHARE` locks (`1. labs -> 2. users -> 3. lab_memberships`),
--             and inserts into `public.sessions` only upon verified credentials.
-- ============================================================================

REVOKE ALL ON FUNCTION public.auth_create_session(uuid, uuid, text, text, text, text, timestamptz) FROM PUBLIC, lims_app;
DROP FUNCTION IF EXISTS public.auth_create_session(uuid, uuid, text, text, text, text, timestamptz);

CREATE FUNCTION public.auth_create_session(
  p_email text,
  p_candidate_phc text,
  p_requested_lab_id uuid,
  p_token_hash text,
  p_csrf_token_hash text,
  p_ip_address text,
  p_user_agent text,
  p_expires_at timestamptz
)
RETURNS TABLE (
  outcome text,
  session_id uuid,
  user_id uuid,
  email text,
  full_name text,
  title text,
  active_lab_id uuid,
  expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_auth record;
  v_primary_lab_id uuid;
  v_target_lab_id uuid;
  v_lab_active boolean := false;
  v_user_active boolean := false;
  v_membership_active boolean := false;
  v_inserted_id uuid;
  v_inserted_expires_at timestamptz;
BEGIN
  IF p_token_hash IS NULL
     OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_csrf_token_hash IS NULL
     OR p_csrf_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL
     OR p_expires_at <= pg_catalog.clock_timestamp()
  THEN
    RAISE EXCEPTION 'INVALID_SESSION_PARAMETERS'
      USING ERRCODE = '22023';
  END IF;

  -- Step 1: Verify password verifier in-database using the hardened Y1 function.
  -- Unknown email, inactive user, and wrong password all yield `authenticated = false`.
  SELECT
    v.authenticated,
    v.user_id,
    v.email,
    v.full_name,
    v.title
  INTO v_auth
  FROM public.auth_verify_password_for_login(p_email, p_candidate_phc) v
  LIMIT 1;

  IF NOT FOUND
     OR v_auth.authenticated IS DISTINCT FROM true
     OR v_auth.user_id IS NULL
  THEN
    outcome := 'INVALID_CREDENTIALS';
    session_id := NULL;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    active_lab_id := NULL;
    expires_at := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Step 2: Verify user has at least one active membership in an active lab
  SELECT l.id
    INTO v_primary_lab_id
  FROM public.lab_memberships lm
  JOIN public.labs l ON l.id = lm.lab_id
  WHERE lm.user_id = v_auth.user_id
    AND lm.is_active = true
    AND l.is_active = true
  ORDER BY lm.is_primary DESC, l.name ASC
  LIMIT 1;

  IF v_primary_lab_id IS NULL THEN
    outcome := 'NO_ACTIVE_LAB_MEMBERSHIP';
    session_id := NULL;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    active_lab_id := NULL;
    expires_at := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_target_lab_id := coalesce(p_requested_lab_id, v_primary_lab_id);

  -- Step 3: Canonical lock order: 1. labs -> 2. users -> 3. lab_memberships -> 4. sessions
  SELECT l.is_active
    INTO v_lab_active
  FROM public.labs l
  WHERE l.id = v_target_lab_id
  FOR SHARE OF l;

  SELECT u.is_active
    INTO v_user_active
  FROM public.users u
  WHERE u.id = v_auth.user_id
  FOR SHARE OF u;

  SELECT lm.is_active
    INTO v_membership_active
  FROM public.lab_memberships lm
  WHERE lm.user_id = v_auth.user_id
    AND lm.lab_id = v_target_lab_id
  FOR SHARE OF lm;

  IF v_user_active IS DISTINCT FROM true THEN
    outcome := 'INVALID_CREDENTIALS';
    session_id := NULL;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    active_lab_id := NULL;
    expires_at := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_lab_active IS DISTINCT FROM true OR v_membership_active IS DISTINCT FROM true THEN
    outcome := 'LAB_ACCESS_DENIED';
    session_id := NULL;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    active_lab_id := NULL;
    expires_at := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Step 4 (Level 4 - public.sessions): Insert verified session row
  INSERT INTO public.sessions (
    user_id,
    active_lab_id,
    token_hash,
    csrf_token_hash,
    ip_address,
    user_agent,
    expires_at
  ) VALUES (
    v_auth.user_id,
    v_target_lab_id,
    p_token_hash,
    p_csrf_token_hash,
    p_ip_address,
    CASE WHEN p_user_agent IS NULL THEN NULL ELSE left(p_user_agent, 500) END,
    p_expires_at
  )
  RETURNING id, public.sessions.expires_at
  INTO v_inserted_id, v_inserted_expires_at;

  outcome := 'OK';
  session_id := v_inserted_id;
  user_id := v_auth.user_id;
  email := v_auth.email;
  full_name := v_auth.full_name;
  title := v_auth.title;
  active_lab_id := v_target_lab_id;
  expires_at := v_inserted_expires_at;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION public.auth_create_session(text, text, uuid, text, text, text, text, timestamptz) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_create_session(text, text, uuid, text, text, text, text, timestamptz) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_create_session(text, text, uuid, text, text, text, text, timestamptz) TO lims_app;
