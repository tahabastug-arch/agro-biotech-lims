-- ============================================================================
-- Migration: 002_fix_y1_auth_lookup_no_hash_leak.sql
-- Purpose: Remediate security audit finding Y1.
--          Eliminates password_hash disclosure to lims_app via
--          public.auth_lookup_user_for_login by splitting pre-login KDF salt
--          retrieval from in-database constant-time verifier comparison.
-- ============================================================================

-- 1. Revoke and drop the 001 function signature that exposed users.password_hash
REVOKE ALL ON FUNCTION public.auth_lookup_user_for_login(text) FROM PUBLIC, lims_app;
DROP FUNCTION IF EXISTS public.auth_lookup_user_for_login(text);

-- 2. Recreate public.auth_lookup_user_for_login(p_email text)
--    Returns ONLY the non-secret KDF parameter + salt prefix:
--      $scrypt$n=<N>,r=<r>,p=<p>$<saltB64>
--    The 5th PHC segment (<derivedKeyB64> password verifier) is NEVER returned.
--    For unknown or inactive accounts, a deterministic per-email synthetic salt
--    is returned so callers cannot enumerate valid emails or bypass scrypt work.
CREATE FUNCTION public.auth_lookup_user_for_login(p_email text)
RETURNS TABLE (
  kdf_spec text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_normalized_email text := lower(trim(coalesce(p_email, '')));
  v_stored_hash text;
  v_synth_salt text;
BEGIN
  SELECT u.password_hash
    INTO v_stored_hash
    FROM public.users u
   WHERE u.email = v_normalized_email
     AND u.is_active = true
   LIMIT 1;

  IF v_stored_hash IS NOT NULL
     AND v_stored_hash ~ '^\$scrypt\$n=[0-9]+,r=[0-9]+,p=[0-9]+\$[A-Za-z0-9_-]{16,64}\$[A-Za-z0-9_-]{32,128}$'
  THEN
    kdf_spec := '$scrypt$'
      || split_part(v_stored_hash, '$', 3)
      || '$'
      || split_part(v_stored_hash, '$', 4);
    RETURN NEXT;
    RETURN;
  END IF;

  -- Deterministic 16-byte (22-char base64url) synthetic salt for unknown/inactive emails
  v_synth_salt := rtrim(
    translate(
      encode(
        substr(
          pg_catalog.sha256(
            convert_to(
              'agro_lims_y1_synth_salt_v1:' || current_database() || ':' || v_normalized_email,
              'UTF8'
            )
          ),
          1,
          16
        ),
        'base64'
      ),
      '+/',
      '-_'
    ),
    '='
  );

  kdf_spec := '$scrypt$n=16384,r=8,p=1$' || v_synth_salt;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION public.auth_lookup_user_for_login(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_lookup_user_for_login(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_lookup_user_for_login(text) TO lims_app;

-- 3. In-database constant-time password verifier comparison.
--    Compares the candidate PHC string derived by the application against
--    public.users.password_hash inside PostgreSQL without ever returning
--    password_hash to lims_app.
CREATE OR REPLACE FUNCTION public.auth_verify_password_for_login(
  p_email text,
  p_candidate_phc text
)
RETURNS TABLE (
  authenticated boolean,
  user_id uuid,
  email text,
  full_name text,
  title text,
  is_active boolean,
  failure_reason text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_normalized_email text := lower(trim(coalesce(p_email, '')));
  v_candidate text := coalesce(p_candidate_phc, '');
  v_user public.users%ROWTYPE;
  v_found boolean := false;
  v_stored_digest bytea;
  v_candidate_digest bytea;
  v_diff integer := 0;
  v_i integer;
  v_hash_matches boolean := false;
BEGIN
  SELECT u.*
    INTO v_user
    FROM public.users u
   WHERE u.email = v_normalized_email
   LIMIT 1;

  v_found := FOUND;

  v_stored_digest := pg_catalog.sha256(
    convert_to(
      CASE WHEN v_found THEN v_user.password_hash ELSE 'agro_lims_dummy_unmatched_verifier' END,
      'UTF8'
    )
  );
  v_candidate_digest := pg_catalog.sha256(convert_to(v_candidate, 'UTF8'));

  -- Constant-time 32-byte SHA-256 digest comparison (no early exit)
  FOR v_i IN 0..31 LOOP
    v_diff := v_diff | (get_byte(v_stored_digest, v_i) # get_byte(v_candidate_digest, v_i));
  END LOOP;

  IF v_found
     AND v_diff = 0
     AND char_length(v_user.password_hash) = char_length(v_candidate)
     AND v_user.password_hash = v_candidate
  THEN
    v_hash_matches := true;
  END IF;

  IF NOT v_found THEN
    authenticated := false;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    is_active := false;
    failure_reason := 'unknown_email';
    RETURN NEXT;
    RETURN;
  END IF;

  IF NOT v_user.is_active THEN
    authenticated := false;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    is_active := false;
    failure_reason := 'inactive_user';
    RETURN NEXT;
    RETURN;
  END IF;

  IF NOT v_hash_matches THEN
    authenticated := false;
    user_id := NULL;
    email := NULL;
    full_name := NULL;
    title := NULL;
    is_active := false;
    failure_reason := 'invalid_password';
    RETURN NEXT;
    RETURN;
  END IF;

  authenticated := true;
  user_id := v_user.id;
  email := v_user.email;
  full_name := v_user.full_name;
  title := v_user.title;
  is_active := v_user.is_active;
  failure_reason := NULL;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION public.auth_verify_password_for_login(text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_verify_password_for_login(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_verify_password_for_login(text, text) TO lims_app;
