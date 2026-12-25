-- ============================================================================
-- Migration: 003_harden_y1_auth_functions.sql
-- Purpose: Complete remediation of security audit finding Y1 by hardening
--          the pre-login KDF lookup and in-database verifier functions:
--          1. Removes the `is_active = true` filter from `auth_lookup_user_for_login`
--             so active and inactive existing accounts return the same stored
--             salt and cannot be distinguished via salt changes.
--          2. Replaces the unkeyed `current_database()` synthetic salt formula
--             with an HMAC-SHA256 derived from a 256-bit secret stored in a
--             `lims_owner`-only table (`public.auth_internal_secrets`), so
--             `lims_app` cannot precompute synthetic salts to test account existence.
--          3. Removes `failure_reason` and `is_active` from the return signature
--             of `auth_verify_password_for_login`, returning an identical generic
--             failure tuple for unknown emails, inactive accounts, and wrong passwords.
--          4. Enforces strict length and PHC format bounds on `p_email` and
--             `p_candidate_phc` before table lookup or SHA-256 digest computation.
-- ============================================================================

-- 1. Internal secret storage accessible exclusively to lims_owner
CREATE TABLE IF NOT EXISTS public.auth_internal_secrets (
  secret_name text PRIMARY KEY CHECK (char_length(secret_name) BETWEEN 1 AND 128),
  secret_bytes bytea NOT NULL CHECK (octet_length(secret_bytes) >= 32),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.auth_internal_secrets OWNER TO lims_owner;
ALTER TABLE public.auth_internal_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_internal_secrets FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_internal_secrets FROM PUBLIC, lims_app;
GRANT ALL ON TABLE public.auth_internal_secrets TO lims_owner;

DROP POLICY IF EXISTS auth_internal_secrets_owner_admin_policy ON public.auth_internal_secrets;
CREATE POLICY auth_internal_secrets_owner_admin_policy ON public.auth_internal_secrets
  FOR ALL
  TO lims_owner
  USING (true)
  WITH CHECK (true);

INSERT INTO public.auth_internal_secrets (secret_name, secret_bytes)
VALUES ('login_synthetic_salt_key_v1', public.gen_random_bytes(32))
ON CONFLICT (secret_name) DO NOTHING;

-- 2. Harden public.auth_lookup_user_for_login(p_email text)
--    - Looks up existing users regardless of `is_active` so deactivating or
--      reactivating an account never alters its returned KDF salt.
--    - Uses HMAC-SHA256 with the `lims_owner`-only secret key for unknown emails
--      so `lims_app` cannot compute or distinguish synthetic salts.
CREATE OR REPLACE FUNCTION public.auth_lookup_user_for_login(p_email text)
RETURNS TABLE (
  kdf_spec text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_normalized_email text;
  v_stored_hash text;
  v_secret_key bytea;
  v_synth_salt text;
BEGIN
  IF p_email IS NULL OR octet_length(p_email) > 320 THEN
    v_normalized_email := '';
  ELSE
    v_normalized_email := lower(trim(p_email));
  END IF;

  IF v_normalized_email <> '' THEN
    SELECT u.password_hash
      INTO v_stored_hash
      FROM public.users u
     WHERE u.email = v_normalized_email
     LIMIT 1;
  END IF;

  IF v_stored_hash IS NOT NULL
     AND v_stored_hash ~ '^\$scrypt\$n=(1024|2048|4096|8192|16384|32768),r=([1-9]|1[0-6]),p=[1-4]\$[A-Za-z0-9_-]{22,86}\$[A-Za-z0-9_-]{43,86}$'
  THEN
    kdf_spec := '$scrypt$'
      || split_part(v_stored_hash, '$', 3)
      || '$'
      || split_part(v_stored_hash, '$', 4);
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT s.secret_bytes
    INTO v_secret_key
    FROM public.auth_internal_secrets s
   WHERE s.secret_name = 'login_synthetic_salt_key_v1'
   LIMIT 1;

  IF v_secret_key IS NULL OR octet_length(v_secret_key) < 32 THEN
    RAISE EXCEPTION 'Missing internal authentication secret: login_synthetic_salt_key_v1'
      USING ERRCODE = 'internal_error';
  END IF;

  v_synth_salt := rtrim(
    translate(
      encode(
        substr(
          public.hmac(
            convert_to('agro_lims_y1_synth_salt_v2:' || v_normalized_email, 'UTF8'),
            v_secret_key,
            'sha256'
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

-- 3. Replace public.auth_verify_password_for_login(p_email text, p_candidate_phc text)
--    - Drops `is_active` and `failure_reason` from the output table so `lims_app`
--      cannot use this function as an email-existence or account-status oracle.
--    - Validates length and PHC format of `p_candidate_phc` before table lookup
--      or SHA-256 hashing.
--    - Compares 32-byte SHA-256 digests with a fixed 32-iteration XOR loop to
--      avoid early-exit prefix comparison on `users.password_hash` (note: PL/pgSQL
--      is an interpreted language and does not provide hardware-level constant-time
--      execution guarantees).
DROP FUNCTION IF EXISTS public.auth_verify_password_for_login(text, text);

CREATE FUNCTION public.auth_verify_password_for_login(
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
STABLE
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
   LIMIT 1;

  v_found := FOUND;

  v_stored_digest := pg_catalog.sha256(
    convert_to(
      CASE WHEN v_found THEN v_user.password_hash ELSE 'agro_lims_dummy_unmatched_verifier' END,
      'UTF8'
    )
  );
  v_candidate_digest := pg_catalog.sha256(convert_to(v_candidate, 'UTF8'));

  -- Fixed 32-byte SHA-256 digest XOR loop to avoid early-exit prefix comparison
  -- on users.password_hash. Note: PL/pgSQL is an interpreted language and does
  -- not provide hardware-level constant-time execution guarantees.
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
REVOKE ALL ON FUNCTION public.auth_verify_password_for_login(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_verify_password_for_login(text, text) TO lims_app;
