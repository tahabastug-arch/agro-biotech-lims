-- ============================================================================
-- Migration: 006_fix_y2_password_race_and_verifier_hardening.sql
-- Purpose: Remediate three Y2 authentication and session creation findings:
--          1. Eliminates the direct text equality comparison
--             (`v_user.password_hash = v_candidate`) after the fixed 32-iteration
--             SHA-256 digest XOR loop in `public.auth_verify_password_for_login`,
--             relying strictly on fixed-length 32-byte SHA-256 digest equality
--             (`v_diff = 0`) and length verification while locking the matched
--             `public.users` row `FOR SHARE`.
--          2. Revokes direct `EXECUTE` privilege on
--             `public.auth_verify_password_for_login(text, text)` from `lims_app`
--             (keeping `PUBLIC` revoked and granting `EXECUTE` only to `lims_owner`),
--             so `lims_app` cannot invoke the password verifier directly and can
--             only trigger verification through `public.auth_create_session`
--             (`SECURITY DEFINER` owned by `lims_owner`).
--          3. Fixes the concurrent password-change vs. login race condition in
--             `public.auth_create_session` by acquiring the canonical locks
--             (`1. public.labs FOR SHARE -> 2. public.users FOR SHARE ->
--             3. public.lab_memberships FOR SHARE`) BEFORE verifying the password
--             against the locked, up-to-date `public.users` record.
-- ============================================================================

-- ============================================================================
-- 1. Harden public.auth_verify_password_for_login(p_email text, p_candidate_phc text)
--    - Marked VOLATILE and locks the matched `public.users` row `FOR SHARE OF u`
--      so that under READ COMMITTED isolation it waits for any concurrent
--      `UPDATE public.users` (e.g. password change or account deactivation) and
--      evaluates the latest committed row via PostgreSQL's EvalPlanQual engine
--      (and raises 40001 serialization failure under REPEATABLE READ / SERIALIZABLE).
--    - Removes `v_user.password_hash = v_candidate` direct text comparison.
--    - Note: PL/pgSQL is an interpreted language and does not provide hardware-level
--      constant-time execution guarantees; comparing fixed 32-byte SHA-256 digests
--      via a 32-iteration XOR loop avoids early-exit string prefix comparisons.
--    - Revokes EXECUTE from `PUBLIC` and `lims_app`; grants EXECUTE only to
--      `lims_owner` for internal invocation by `public.auth_create_session`.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.auth_verify_password_for_login(
  p_email text,
  p_candidate_phc text
)
RETURNS TABLE (
  authenticated boolean,
  user_id uuid,
  email text,
  full_name text,
  title text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_normalized_email text;
  v_candidate text;
  v_user public.users%ROWTYPE;
  v_found boolean := false;
  v_stored_digest bytea;
  v_candidate_digest bytea;
  v_diff integer := 0;
  v_i integer;
  v_hash_matches boolean := false;
BEGIN
  IF p_email IS NULL
     OR octet_length(p_email) > 320
     OR p_candidate_phc IS NULL
     OR octet_length(p_candidate_phc) < 70
     OR octet_length(p_candidate_phc) > 256
     OR p_candidate_phc !~ '^\$scrypt\$n=(1024|2048|4096|8192|16384|32768),r=([1-9]|1[0-6]),p=[1-4]\$[A-Za-z0-9_-]{22,86}\$[A-Za-z0-9_-]{43,86}$'
  THEN
    authenticated := false;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_normalized_email := lower(trim(p_email));
  IF v_normalized_email = '' THEN
    authenticated := false;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_candidate := p_candidate_phc;

  SELECT u.*
    INTO v_user
    FROM public.users u
   WHERE u.email = v_normalized_email
   LIMIT 1
   FOR SHARE OF u;

  v_found := FOUND;

  v_stored_digest := pg_catalog.sha256(
    convert_to(
      CASE WHEN v_found THEN v_user.password_hash ELSE 'agro_lims_dummy_unmatched_verifier' END,
      'UTF8'
    )
  );
  v_candidate_digest := pg_catalog.sha256(convert_to(v_candidate, 'UTF8'));

  -- Fixed 32-byte SHA-256 digest XOR loop to avoid early-exit prefix comparison
  -- on users.password_hash. Direct string equality on the raw PHC text is
  -- intentionally omitted; equality is determined strictly by the 32-byte SHA-256
  -- digest XOR accumulator (`v_diff = 0`) and exact length verification.
  -- Note: PL/pgSQL is an interpreted language and does not provide hardware-level
  -- constant-time execution guarantees.
  FOR v_i IN 0..31 LOOP
    v_diff := v_diff | (get_byte(v_stored_digest, v_i) # get_byte(v_candidate_digest, v_i));
  END LOOP;

  IF v_found
     AND v_diff = 0
     AND octet_length(v_user.password_hash) = octet_length(v_candidate)
     AND char_length(v_user.password_hash) = char_length(v_candidate)
  THEN
    v_hash_matches := true;
  END IF;

  IF NOT v_found OR NOT v_user.is_active OR NOT v_hash_matches THEN
    authenticated := false;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  authenticated := true;
  user_id := v_user.id;
  email := v_user.email;
  full_name := v_user.full_name;
  title := v_user.title;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION public.auth_verify_password_for_login(text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_verify_password_for_login(text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_verify_password_for_login(text, text) TO lims_owner;

-- ============================================================================
-- 2. Harden public.auth_create_session to verify password AFTER acquiring
--    canonical FOR SHARE locks (1. labs -> 2. users -> 3. lab_memberships -> 4. sessions)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.auth_create_session(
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
  v_normalized_email text;
  v_candidate_user_id uuid;
  v_primary_lab_id uuid;
  v_target_lab_id uuid;
  v_lab_active boolean := false;
  v_locked_user_id uuid;
  v_user_active boolean := false;
  v_auth record;
  v_membership_active boolean := false;
  v_has_any_active_membership boolean := false;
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

  IF p_email IS NOT NULL AND octet_length(p_email) <= 320 THEN
    v_normalized_email := lower(trim(p_email));
  ELSE
    v_normalized_email := '';
  END IF;

  -- Step 1: Unlocked pre-lookup of user_id and primary lab_id solely to determine
  -- lock targets for canonical lock ordering (1. labs -> 2. users -> 3. lab_memberships).
  IF v_normalized_email <> '' THEN
    SELECT u.id
      INTO v_candidate_user_id
    FROM public.users u
    WHERE u.email = v_normalized_email
    LIMIT 1;
  END IF;

  IF v_candidate_user_id IS NULL THEN
    -- Execute dummy digest verification path for unknown/malformed email before returning.
    PERFORM 1
    FROM public.auth_verify_password_for_login(p_email, p_candidate_phc);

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

  SELECT l.id
    INTO v_primary_lab_id
  FROM public.lab_memberships lm
  JOIN public.labs l ON l.id = lm.lab_id
  WHERE lm.user_id = v_candidate_user_id
    AND lm.is_active = true
    AND l.is_active = true
  ORDER BY lm.is_primary DESC, l.name ASC
  LIMIT 1;

  v_target_lab_id := coalesce(p_requested_lab_id, v_primary_lab_id);

  -- Step 2: Canonical Lock Order: 1. public.labs -> 2. public.users -> 3. public.lab_memberships
  -- Level 1 (public.labs): Lock target lab row FOR SHARE if a target lab exists.
  IF v_target_lab_id IS NOT NULL THEN
    SELECT l.is_active
      INTO v_lab_active
    FROM public.labs l
    WHERE l.id = v_target_lab_id
    FOR SHARE OF l;
  END IF;

  -- Level 2 (public.users): Lock the user row FOR SHARE BEFORE verifying the password.
  -- Any concurrent password update or account deactivation holding an exclusive lock on
  -- `public.users` will cause this statement to wait until that update commits; conversely,
  -- once this FOR SHARE lock is acquired, any concurrent password update on this user must
  -- wait until `auth_create_session` completes.
  SELECT u.id, u.is_active
    INTO v_locked_user_id, v_user_active
  FROM public.users u
  WHERE u.id = v_candidate_user_id
  FOR SHARE OF u;

  -- Verify password against the locked, latest committed `public.users` record.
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
     OR v_locked_user_id IS NULL
     OR v_auth.user_id IS DISTINCT FROM v_locked_user_id
     OR v_user_active IS DISTINCT FROM true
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

  -- Level 3 (public.lab_memberships): Lock target membership FOR SHARE and verify active membership.
  IF v_target_lab_id IS NOT NULL THEN
    SELECT lm.is_active
      INTO v_membership_active
    FROM public.lab_memberships lm
    WHERE lm.user_id = v_auth.user_id
      AND lm.lab_id = v_target_lab_id
    FOR SHARE OF lm;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.lab_memberships lm
    JOIN public.labs l ON l.id = lm.lab_id
    WHERE lm.user_id = v_auth.user_id
      AND lm.is_active = true
      AND l.is_active = true
  ) INTO v_has_any_active_membership;

  IF NOT v_has_any_active_membership OR v_target_lab_id IS NULL THEN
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

  -- Step 3 (Level 4 - public.sessions): Insert verified session row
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
