-- ============================================================================
-- Migration: 039_add_api_tokens_webhooks_smtp_and_schedules.sql
-- Purpose: Phase 4A — Scoped Personal Access Tokens (PAT), Outgoing Webhooks
--          with Delivery Logs, Optional Lab SMTP Settings (disabled by default),
--          Scheduled Jobs & Run History, and Verified PAT RLS Context Support.
-- ============================================================================

-- ============================================================================
-- 0. Extend background_jobs.job_type and stored_files.entity_type CHECKs
-- ============================================================================

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'background_jobs'
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%job_type%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.background_jobs DROP CONSTRAINT %I', v_conname);
  END IF;
END;
$$;

ALTER TABLE public.background_jobs
  ADD CONSTRAINT chk_background_jobs_job_type CHECK (
    job_type IN (
      'r_analysis_execution',
      'csv_export',
      'csv_import',
      'report_generation',
      'file_integrity_check',
      'expired_invitations_cleanup',
      'notification_dispatch',
      'retention_policy_check',
      'webhook_delivery',
      'scheduled_job'
    )
  );

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'stored_files'
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%entity_type%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.stored_files DROP CONSTRAINT %I', v_conname);
  END IF;
END;
$$;

ALTER TABLE public.stored_files
  ADD CONSTRAINT chk_stored_files_entity_type CHECK (
    entity_type IN (
      'project', 'laboratory_activity', 'sample', 'experiment', 'eln_entry', 'protocol',
      'plant_material', 'analysis', 'quality_event', 'controlled_document',
      'worklist', 'dataset', 'analytical_run', 'instrument_import',
      'scheduled_report', 'system', 'other'
    )
  );

-- ============================================================================
-- 1. Personal Access Tokens (`public.api_tokens`)
-- ============================================================================

CREATE TABLE public.api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 120
  ),
  token_prefix text NOT NULL CHECK (
    pg_catalog.char_length(token_prefix) BETWEEN 8 AND 20
  ),
  token_hash text NOT NULL UNIQUE CHECK (
    token_hash ~ '^[0-9a-f]{64}$'
  ),
  scopes text[] NOT NULL CHECK (
    cardinality(scopes) >= 1
  ),
  expires_at timestamptz NULL,
  last_used_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX idx_api_tokens_lab_user_created
  ON public.api_tokens (lab_id, user_id, created_at DESC);

CREATE INDEX idx_api_tokens_lab_active
  ON public.api_tokens (lab_id, revoked_at, expires_at);

CREATE OR REPLACE FUNCTION public.fn_api_tokens_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.token_prefix IS DISTINCT FROM OLD.token_prefix
       OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
       OR NEW.scopes IS DISTINCT FROM OLD.scopes
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_API_TOKEN_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
      RAISE EXCEPTION 'API_TOKEN_ALREADY_REVOKED'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_api_tokens_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_api_tokens_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_api_tokens_before_write() TO lims_app;

CREATE TRIGGER trg_api_tokens_before_write
  BEFORE INSERT OR UPDATE ON public.api_tokens
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_api_tokens_before_write();

ALTER TABLE public.api_tokens OWNER TO lims_owner;
ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY api_tokens_owner_admin_policy ON public.api_tokens
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY api_tokens_select_policy ON public.api_tokens
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (
      user_id = (SELECT public.current_authenticated_user_id())
      OR (SELECT public.app_current_user_lab_role()) = 'lab_admin'
    )
  );

CREATE POLICY api_tokens_insert_policy ON public.api_tokens
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND user_id = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY api_tokens_update_policy ON public.api_tokens
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (
      user_id = (SELECT public.current_authenticated_user_id())
      OR (SELECT public.app_current_user_lab_role()) = 'lab_admin'
    )
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (
      user_id = (SELECT public.current_authenticated_user_id())
      OR (SELECT public.app_current_user_lab_role()) = 'lab_admin'
    )
  );

REVOKE ALL ON TABLE public.api_tokens FROM PUBLIC, lims_app;
GRANT SELECT (id, lab_id, user_id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at)
  ON TABLE public.api_tokens TO lims_app;
GRANT INSERT (lab_id, user_id, name, token_prefix, token_hash, scopes, expires_at)
  ON TABLE public.api_tokens TO lims_app;
GRANT UPDATE (revoked_at)
  ON TABLE public.api_tokens TO lims_app;

-- SECURITY DEFINER API Token Resolver (updates last_used_at)
CREATE OR REPLACE FUNCTION public.auth_resolve_api_token(p_token_hash text)
RETURNS TABLE (
  token_id uuid,
  user_id uuid,
  lab_id uuid,
  scopes text[],
  email text,
  full_name text,
  title text,
  active_lab_role text,
  expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row record;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT
    t.id AS token_id,
    t.user_id,
    t.lab_id,
    t.scopes,
    u.email,
    u.full_name,
    u.title,
    lm.role AS active_lab_role,
    t.expires_at
  INTO v_row
  FROM public.api_tokens t
  JOIN public.users u
    ON u.id = t.user_id
  JOIN public.lab_memberships lm
    ON lm.lab_id = t.lab_id
   AND lm.user_id = u.id
  JOIN public.labs l
    ON l.id = t.lab_id
  WHERE t.token_hash = p_token_hash
    AND t.revoked_at IS NULL
    AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
    AND u.is_active = true
    AND lm.is_active = true
    AND l.is_active = true
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.api_tokens
  SET last_used_at = pg_catalog.clock_timestamp()
  WHERE id = v_row.token_id;

  RETURN QUERY SELECT
    v_row.token_id,
    v_row.user_id,
    v_row.lab_id,
    v_row.scopes,
    v_row.email,
    v_row.full_name,
    v_row.title,
    v_row.active_lab_role,
    v_row.expires_at;
END;
$$;

ALTER FUNCTION public.auth_resolve_api_token(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.auth_resolve_api_token(text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.auth_resolve_api_token(text) TO lims_app;

-- ============================================================================
-- 2. Extend Verified RLS Identity & Permission Functions for Scoped PATs
--    (Preserves fail-closed session-bound security; GUC spoofing remains blocked)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.current_authenticated_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT actor.user_id
  FROM (
    SELECT s.user_id
    FROM public.sessions s
    JOIN public.users u ON u.id = s.user_id
    JOIN public.lab_memberships lm ON lm.lab_id = s.active_lab_id AND lm.user_id = u.id
    JOIN public.labs l ON l.id = s.active_lab_id
    WHERE s.token_hash = public.app_current_session_token_hash()
      AND s.revoked_at IS NULL
      AND s.expires_at > pg_catalog.clock_timestamp()
      AND u.is_active = true
      AND lm.is_active = true
      AND l.is_active = true
    UNION ALL
    SELECT t.user_id
    FROM public.api_tokens t
    JOIN public.users u ON u.id = t.user_id
    JOIN public.lab_memberships lm ON lm.lab_id = t.lab_id AND lm.user_id = u.id
    JOIN public.labs l ON l.id = t.lab_id
    WHERE t.token_hash = public.app_current_session_token_hash()
      AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
      AND u.is_active = true
      AND lm.is_active = true
      AND l.is_active = true
  ) actor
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
  SELECT actor.lab_id
  FROM (
    SELECT s.active_lab_id AS lab_id
    FROM public.sessions s
    JOIN public.users u ON u.id = s.user_id
    JOIN public.lab_memberships lm ON lm.lab_id = s.active_lab_id AND lm.user_id = u.id
    JOIN public.labs l ON l.id = s.active_lab_id
    WHERE s.token_hash = public.app_current_session_token_hash()
      AND s.revoked_at IS NULL
      AND s.expires_at > pg_catalog.clock_timestamp()
      AND u.is_active = true
      AND lm.is_active = true
      AND l.is_active = true
    UNION ALL
    SELECT t.lab_id AS lab_id
    FROM public.api_tokens t
    JOIN public.users u ON u.id = t.user_id
    JOIN public.lab_memberships lm ON lm.lab_id = t.lab_id AND lm.user_id = u.id
    JOIN public.labs l ON l.id = t.lab_id
    WHERE t.token_hash = public.app_current_session_token_hash()
      AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
      AND u.is_active = true
      AND lm.is_active = true
      AND l.is_active = true
  ) actor
  LIMIT 1;
$$;

ALTER FUNCTION public.current_authenticated_lab_id() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.current_authenticated_lab_id() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.current_authenticated_lab_id() TO lims_app;

CREATE OR REPLACE FUNCTION public.app_readable_project_ids_in_current_lab()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH actor AS (
    SELECT a.user_id, a.lab_id, a.role
    FROM (
      SELECT s.user_id, s.active_lab_id AS lab_id, lm.role
      FROM public.sessions s
      JOIN public.users u ON u.id = s.user_id
      JOIN public.lab_memberships lm ON lm.lab_id = s.active_lab_id AND lm.user_id = u.id
      JOIN public.labs l ON l.id = s.active_lab_id
      WHERE s.token_hash = public.app_current_session_token_hash()
        AND s.revoked_at IS NULL
        AND s.expires_at > pg_catalog.clock_timestamp()
        AND u.is_active = true
        AND lm.is_active = true
        AND l.is_active = true
      UNION ALL
      SELECT t.user_id, t.lab_id, lm.role
      FROM public.api_tokens t
      JOIN public.users u ON u.id = t.user_id
      JOIN public.lab_memberships lm ON lm.lab_id = t.lab_id AND lm.user_id = u.id
      JOIN public.labs l ON l.id = t.lab_id
      WHERE t.token_hash = public.app_current_session_token_hash()
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
        AND u.is_active = true
        AND lm.is_active = true
        AND l.is_active = true
    ) a
    LIMIT 1
  )
  SELECT p.id
  FROM actor a
  JOIN public.projects p
    ON p.lab_id = a.lab_id
  WHERE a.role IN ('lab_admin', 'principal_investigator')
     OR p.access_level = 'lab_members'
     OR p.lead_researcher_id = a.user_id
     OR EXISTS (
       SELECT 1
       FROM public.project_memberships pm
       WHERE pm.project_id = p.id
         AND pm.lab_id = p.lab_id
         AND pm.user_id = a.user_id
     );
$$;

ALTER FUNCTION public.app_readable_project_ids_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_readable_project_ids_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_readable_project_ids_in_current_lab() TO lims_app;

CREATE OR REPLACE FUNCTION public.app_readable_activity_ids_in_current_lab()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH actor AS (
    SELECT a.user_id, a.lab_id, a.role
    FROM (
      SELECT s.user_id, s.active_lab_id AS lab_id, lm.role
      FROM public.sessions s
      JOIN public.users u ON u.id = s.user_id
      JOIN public.lab_memberships lm ON lm.lab_id = s.active_lab_id AND lm.user_id = u.id
      JOIN public.labs l ON l.id = s.active_lab_id
      WHERE s.token_hash = public.app_current_session_token_hash()
        AND s.revoked_at IS NULL
        AND s.expires_at > pg_catalog.clock_timestamp()
        AND u.is_active = true
        AND lm.is_active = true
        AND l.is_active = true
      UNION ALL
      SELECT t.user_id, t.lab_id, lm.role
      FROM public.api_tokens t
      JOIN public.users u ON u.id = t.user_id
      JOIN public.lab_memberships lm ON lm.lab_id = t.lab_id AND lm.user_id = u.id
      JOIN public.labs l ON l.id = t.lab_id
      WHERE t.token_hash = public.app_current_session_token_hash()
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
        AND u.is_active = true
        AND lm.is_active = true
        AND l.is_active = true
    ) a
    LIMIT 1
  )
  SELECT act.id
  FROM actor a
  JOIN public.laboratory_activities act
    ON act.lab_id = a.lab_id
  LEFT JOIN public.projects p
    ON p.id = act.project_id
   AND p.lab_id = act.lab_id
  WHERE (
      act.project_id IS NULL
      OR (
        p.id IS NOT NULL
        AND (
          a.role IN ('lab_admin', 'principal_investigator')
          OR p.access_level = 'lab_members'
          OR p.lead_researcher_id = a.user_id
          OR EXISTS (
            SELECT 1
            FROM public.project_memberships pm
            WHERE pm.project_id = p.id
              AND pm.lab_id = p.lab_id
              AND pm.user_id = a.user_id
          )
        )
      )
    )
    AND (
      act.access_level = 'lab'
      OR a.role IN ('lab_admin', 'quality_manager')
      OR EXISTS (
        SELECT 1
        FROM public.laboratory_activity_memberships lam
        WHERE lam.activity_id = act.id
          AND lam.lab_id = act.lab_id
          AND lam.user_id = a.user_id
          AND lam.revoked_at IS NULL
      )
    );
$$;

ALTER FUNCTION public.app_readable_activity_ids_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_readable_activity_ids_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_readable_activity_ids_in_current_lab() TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_read_work_context_in_current_lab(
  p_project_id uuid,
  p_activity_id uuid,
  p_scope_type text,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH actor AS (
    SELECT a.user_id, a.lab_id, a.role
    FROM (
      SELECT s.user_id, s.active_lab_id AS lab_id, lm.role
      FROM public.sessions s
      JOIN public.users u ON u.id = s.user_id
      JOIN public.lab_memberships lm ON lm.lab_id = s.active_lab_id AND lm.user_id = u.id
      JOIN public.labs l ON l.id = s.active_lab_id
      WHERE s.token_hash = public.app_current_session_token_hash()
        AND s.revoked_at IS NULL
        AND s.expires_at > pg_catalog.clock_timestamp()
        AND u.is_active = true
        AND lm.is_active = true
        AND l.is_active = true
      UNION ALL
      SELECT t.user_id, t.lab_id, lm.role
      FROM public.api_tokens t
      JOIN public.users u ON u.id = t.user_id
      JOIN public.lab_memberships lm ON lm.lab_id = t.lab_id AND lm.user_id = u.id
      JOIN public.labs l ON l.id = t.lab_id
      WHERE t.token_hash = public.app_current_session_token_hash()
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
        AND u.is_active = true
        AND lm.is_active = true
        AND l.is_active = true
    ) a
    LIMIT 1
  )
  SELECT EXISTS (
    SELECT 1
    FROM actor a
    WHERE p_lab_id IS NOT NULL
      AND p_scope_type IS NOT NULL
      AND p_lab_id = a.lab_id
      AND (
        (
          p_scope_type = 'project'
          AND p_project_id IS NOT NULL
          AND p_activity_id IS NULL
          AND EXISTS (
            SELECT 1
            FROM public.projects p
            WHERE p.id = p_project_id
              AND p.lab_id = p_lab_id
              AND (
                a.role IN ('lab_admin', 'principal_investigator')
                OR p.access_level = 'lab_members'
                OR p.lead_researcher_id = a.user_id
                OR EXISTS (
                  SELECT 1
                  FROM public.project_memberships pm
                  WHERE pm.project_id = p.id
                    AND pm.lab_id = p.lab_id
                    AND pm.user_id = a.user_id
                )
              )
          )
        )
        OR (
          p_scope_type = 'activity'
          AND p_activity_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.laboratory_activities act
            LEFT JOIN public.projects ap
              ON ap.id = act.project_id
             AND ap.lab_id = act.lab_id
            WHERE act.id = p_activity_id
              AND act.lab_id = p_lab_id
              AND (
                act.project_id IS NULL
                OR (
                  ap.id IS NOT NULL
                  AND (
                    a.role IN ('lab_admin', 'principal_investigator')
                    OR ap.access_level = 'lab_members'
                    OR ap.lead_researcher_id = a.user_id
                    OR EXISTS (
                      SELECT 1
                      FROM public.project_memberships pm
                      WHERE pm.project_id = ap.id
                        AND pm.lab_id = ap.lab_id
                        AND pm.user_id = a.user_id
                    )
                  )
                )
              )
              AND (
                act.access_level = 'lab'
                OR a.role IN ('lab_admin', 'quality_manager')
                OR EXISTS (
                  SELECT 1
                  FROM public.laboratory_activity_memberships lam
                  WHERE lam.activity_id = act.id
                    AND lam.lab_id = act.lab_id
                    AND lam.user_id = a.user_id
                    AND lam.revoked_at IS NULL
                )
              )
          )
          AND (
            p_project_id IS NULL
            OR EXISTS (
              SELECT 1
              FROM public.projects p2
              WHERE p2.id = p_project_id
                AND p2.lab_id = p_lab_id
                AND (
                  a.role IN ('lab_admin', 'principal_investigator')
                  OR p2.access_level = 'lab_members'
                  OR p2.lead_researcher_id = a.user_id
                  OR EXISTS (
                    SELECT 1
                    FROM public.project_memberships pm2
                    WHERE pm2.project_id = p2.id
                      AND pm2.lab_id = p2.lab_id
                      AND pm2.user_id = a.user_id
                  )
                )
            )
          )
        )
        OR (
          p_scope_type IN ('lab_unassigned', 'legacy_unassigned')
          AND p_project_id IS NULL
          AND p_activity_id IS NULL
        )
      )
  );
$$;

ALTER FUNCTION public.app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.assert_and_lock_active_lab_actor()
RETURNS TABLE (
  user_id uuid,
  lab_id uuid,
  lab_role text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_token_hash text;
  v_row record;
BEGIN
  v_token_hash := public.app_current_session_token_hash();
  IF v_token_hash IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT lm.user_id, lm.lab_id, lm.role
    INTO v_row
    FROM public.sessions s
    JOIN public.lab_memberships lm
      ON lm.user_id = s.user_id
     AND lm.lab_id = s.active_lab_id
    JOIN public.users u
      ON u.id = lm.user_id
    JOIN public.labs l
      ON l.id = lm.lab_id
   WHERE s.token_hash = v_token_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > pg_catalog.clock_timestamp()
     AND lm.is_active = true
     AND u.is_active = true
     AND l.is_active = true
   FOR SHARE OF lm;

  IF NOT FOUND THEN
    SELECT lm.user_id, lm.lab_id, lm.role
      INTO v_row
      FROM public.api_tokens t
      JOIN public.lab_memberships lm
        ON lm.user_id = t.user_id
       AND lm.lab_id = t.lab_id
      JOIN public.users u
        ON u.id = lm.user_id
      JOIN public.labs l
        ON l.id = lm.lab_id
     WHERE t.token_hash = v_token_hash
       AND t.revoked_at IS NULL
       AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
       AND lm.is_active = true
       AND u.is_active = true
       AND l.is_active = true
     FOR SHARE OF lm;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT v_row.user_id, v_row.lab_id, v_row.role;
END;
$$;

ALTER FUNCTION public.assert_and_lock_active_lab_actor() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.assert_and_lock_active_lab_actor() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.assert_and_lock_active_lab_actor() TO lims_app;

-- Upgrade app_has_effective_permission to enforce (user role permissions ∩ PAT scopes)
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
  v_api_token_scopes text[];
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

  -- PAT scope intersection check: if authenticated via api_tokens, permission_key MUST be in token.scopes
  SELECT t.scopes INTO v_api_token_scopes
  FROM public.api_tokens t
  WHERE t.token_hash = public.app_current_session_token_hash()
    AND t.revoked_at IS NULL
    AND (t.expires_at IS NULL OR t.expires_at > pg_catalog.clock_timestamp())
  LIMIT 1;

  IF FOUND THEN
    IF v_api_token_scopes IS NULL OR NOT (p_permission_key = ANY(v_api_token_scopes)) THEN
      RETURN false;
    END IF;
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
      IF NOT (
        v_lab_role = 'lab_admin'
        AND p_permission_key IN ('activity.members.manage', 'activity.access.manage', 'quality.close')
      ) THEN
        RETURN false;
      END IF;
    ELSE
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
      IF NOT (
        (v_lab_role = 'lab_admin' AND p_permission_key IN ('activity.members.manage', 'activity.access.manage', 'quality.close'))
        OR (v_proj_role = 'project_lead' AND p_permission_key IN ('activity.members.manage', 'activity.access.manage'))
      ) THEN
        RETURN false;
      END IF;
    ELSE
      IF v_lab_role IN ('lab_admin', 'quality_manager') THEN
        IF p_permission_key NOT IN (
          'analysis.view', 'file.download', 'quality.create', 'quality.review', 'quality.close',
          'activity.members.manage', 'activity.access.manage'
        ) THEN
          RETURN false;
        END IF;
      ELSIF v_proj_role = 'project_lead' THEN
        NULL;
      ELSE
        IF p_permission_key NOT IN ('analysis.view', 'file.download', 'quality.create') THEN
          RETURN false;
        END IF;
      END IF;
    END IF;
  END IF;

  -- 8. Context-lead requirement
  IF v_lab_perm.requires_context_lead AND NOT v_is_context_lead THEN
    RETURN false;
  END IF;

  -- 9. Ownership rule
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
-- 3. Outgoing Webhook Subscriptions & Deliveries
-- ============================================================================

CREATE TABLE public.webhook_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 160
  ),
  target_url text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(target_url)) BETWEEN 8 AND 1000
  ),
  secret_hmac text NOT NULL CHECK (
    pg_catalog.char_length(secret_hmac) BETWEEN 16 AND 256
  ),
  event_types text[] NOT NULL CHECK (
    cardinality(event_types) >= 1
  ),
  is_active boolean NOT NULL DEFAULT false,
  last_triggered_at timestamptz NULL,
  last_status_code integer NULL,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_webhook_subscriptions_id_lab UNIQUE (id, lab_id)
);

CREATE INDEX idx_webhook_subscriptions_lab_active
  ON public.webhook_subscriptions (lab_id, is_active, created_at DESC);

CREATE OR REPLACE FUNCTION public.fn_webhook_subscriptions_before_write()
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
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_WEBHOOK_SUBSCRIPTION_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_webhook_subscriptions_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_webhook_subscriptions_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_webhook_subscriptions_before_write() TO lims_app;

CREATE TRIGGER trg_webhook_subscriptions_before_write
  BEFORE INSERT OR UPDATE ON public.webhook_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_webhook_subscriptions_before_write();

ALTER TABLE public.webhook_subscriptions OWNER TO lims_owner;
ALTER TABLE public.webhook_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY webhook_subscriptions_owner_admin_policy ON public.webhook_subscriptions
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY webhook_subscriptions_select_policy ON public.webhook_subscriptions
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY webhook_subscriptions_insert_policy ON public.webhook_subscriptions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY webhook_subscriptions_update_policy ON public.webhook_subscriptions
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY webhook_subscriptions_delete_policy ON public.webhook_subscriptions
  FOR DELETE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

REVOKE ALL ON TABLE public.webhook_subscriptions FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.webhook_subscriptions TO lims_app;

CREATE TABLE public.webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL,
  event_type text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(event_type)) BETWEEN 2 AND 100
  ),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'delivered', 'failed')
  ),
  http_status integer NULL,
  response_excerpt text NULL CHECK (
    response_excerpt IS NULL OR pg_catalog.char_length(response_excerpt) <= 2000
  ),
  error_message text NULL CHECK (
    error_message IS NULL OR pg_catalog.char_length(error_message) <= 1000
  ),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  delivered_at timestamptz NULL,
  CONSTRAINT fk_webhook_deliveries_subscription_same_lab FOREIGN KEY (subscription_id, lab_id)
    REFERENCES public.webhook_subscriptions(id, lab_id) ON DELETE CASCADE
);

CREATE INDEX idx_webhook_deliveries_lab_sub_created
  ON public.webhook_deliveries (lab_id, subscription_id, created_at DESC);

CREATE INDEX idx_webhook_deliveries_lab_status
  ON public.webhook_deliveries (lab_id, status, created_at DESC);

ALTER TABLE public.webhook_deliveries OWNER TO lims_owner;
ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY webhook_deliveries_owner_admin_policy ON public.webhook_deliveries
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY webhook_deliveries_select_policy ON public.webhook_deliveries
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY webhook_deliveries_insert_policy ON public.webhook_deliveries
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY webhook_deliveries_update_policy ON public.webhook_deliveries
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

REVOKE ALL ON TABLE public.webhook_deliveries FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.webhook_deliveries TO lims_app;

-- ============================================================================
-- 4. Optional Lab SMTP Settings (`public.lab_smtp_settings`, disabled by default)
-- ============================================================================

CREATE TABLE public.lab_smtp_settings (
  lab_id uuid PRIMARY KEY REFERENCES public.labs(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  host text NULL CHECK (
    host IS NULL OR pg_catalog.char_length(pg_catalog.btrim(host)) <= 255
  ),
  port integer NOT NULL DEFAULT 587 CHECK (port BETWEEN 1 AND 65535),
  secure boolean NOT NULL DEFAULT false,
  username text NULL CHECK (
    username IS NULL OR pg_catalog.char_length(username) <= 255
  ),
  password_encrypted text NULL CHECK (
    password_encrypted IS NULL OR pg_catalog.char_length(password_encrypted) <= 2000
  ),
  from_email text NULL CHECK (
    from_email IS NULL OR pg_catalog.char_length(from_email) <= 255
  ),
  from_name text NULL CHECK (
    from_name IS NULL OR pg_catalog.char_length(from_name) <= 160
  ),
  recipient_emails text[] NOT NULL DEFAULT ARRAY[]::text[],
  updated_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

ALTER TABLE public.lab_smtp_settings OWNER TO lims_owner;
ALTER TABLE public.lab_smtp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_smtp_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY lab_smtp_settings_owner_admin_policy ON public.lab_smtp_settings
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY lab_smtp_settings_select_policy ON public.lab_smtp_settings
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY lab_smtp_settings_insert_policy ON public.lab_smtp_settings
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

CREATE POLICY lab_smtp_settings_update_policy ON public.lab_smtp_settings
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

REVOKE ALL ON TABLE public.lab_smtp_settings FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.lab_smtp_settings TO lims_app;

-- ============================================================================
-- 5. Scheduled Jobs & Run History (`public.scheduled_jobs`, `public.scheduled_job_runs`)
-- ============================================================================

CREATE TABLE public.scheduled_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (
    code = pg_catalog.btrim(code)
    AND pg_catalog.char_length(code) BETWEEN 2 AND 64
  ),
  name text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 200
  ),
  job_type text NOT NULL CHECK (
    job_type IN (
      'alert_digest',
      'qms_summary_report',
      'inventory_expiry_report',
      'calibration_due_report'
    )
  ),
  interval_unit text NOT NULL CHECK (
    interval_unit IN ('hourly', 'daily', 'weekly', 'monthly')
  ),
  interval_value integer NOT NULL DEFAULT 1 CHECK (interval_value >= 1),
  run_hour_utc integer NOT NULL DEFAULT 8 CHECK (run_hour_utc BETWEEN 0 AND 23),
  run_day_of_week integer NULL CHECK (
    run_day_of_week IS NULL OR run_day_of_week BETWEEN 0 AND 6
  ),
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(config) = 'object'
  ),
  is_active boolean NOT NULL DEFAULT false,
  last_run_at timestamptz NULL,
  next_run_at timestamptz NULL,
  last_status text NOT NULL DEFAULT 'idle' CHECK (
    last_status IN ('idle', 'success', 'failed')
  ),
  last_error text NULL CHECK (
    last_error IS NULL OR pg_catalog.char_length(last_error) <= 1000
  ),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_scheduled_jobs_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_scheduled_jobs_lab_code UNIQUE (lab_id, code)
);

CREATE UNIQUE INDEX uq_scheduled_jobs_lab_upper_code
  ON public.scheduled_jobs (lab_id, pg_catalog.upper(code));

CREATE INDEX idx_scheduled_jobs_due
  ON public.scheduled_jobs (is_active, next_run_at)
  WHERE is_active = true;

CREATE OR REPLACE FUNCTION public.fn_scheduled_jobs_before_write()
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
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_SCHEDULED_JOB_COLUMN'
        USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_scheduled_jobs_before_write() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.fn_scheduled_jobs_before_write() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.fn_scheduled_jobs_before_write() TO lims_app;

CREATE TRIGGER trg_scheduled_jobs_before_write
  BEFORE INSERT OR UPDATE ON public.scheduled_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_scheduled_jobs_before_write();

ALTER TABLE public.scheduled_jobs OWNER TO lims_owner;
ALTER TABLE public.scheduled_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY scheduled_jobs_owner_admin_policy ON public.scheduled_jobs
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY scheduled_jobs_select_policy ON public.scheduled_jobs
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY scheduled_jobs_insert_policy ON public.scheduled_jobs
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND created_by = (SELECT public.current_authenticated_user_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin', 'principal_investigator', 'quality_manager'
    )
  );

CREATE POLICY scheduled_jobs_update_policy ON public.scheduled_jobs
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin', 'principal_investigator', 'quality_manager'
    )
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin', 'principal_investigator', 'quality_manager'
    )
  );

CREATE POLICY scheduled_jobs_delete_policy ON public.scheduled_jobs
  FOR DELETE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

REVOKE ALL ON TABLE public.scheduled_jobs FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scheduled_jobs TO lims_app;

CREATE TABLE public.scheduled_job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  scheduled_job_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (
    status IN ('running', 'success', 'failed')
  ),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  generated_file_id uuid NULL,
  error_message text NULL CHECK (
    error_message IS NULL OR pg_catalog.char_length(error_message) <= 1000
  ),
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  finished_at timestamptz NULL,
  CONSTRAINT fk_scheduled_job_runs_job_same_lab FOREIGN KEY (scheduled_job_id, lab_id)
    REFERENCES public.scheduled_jobs(id, lab_id) ON DELETE CASCADE,
  CONSTRAINT fk_scheduled_job_runs_file_same_lab FOREIGN KEY (generated_file_id, lab_id)
    REFERENCES public.stored_files(id, lab_id) ON DELETE SET NULL
);

CREATE INDEX idx_scheduled_job_runs_lab_job_started
  ON public.scheduled_job_runs (lab_id, scheduled_job_id, started_at DESC);

ALTER TABLE public.scheduled_job_runs OWNER TO lims_owner;
ALTER TABLE public.scheduled_job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_job_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY scheduled_job_runs_owner_admin_policy ON public.scheduled_job_runs
  FOR ALL TO lims_owner
  USING (true)
  WITH CHECK (true);

CREATE POLICY scheduled_job_runs_select_policy ON public.scheduled_job_runs
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
  );

CREATE POLICY scheduled_job_runs_insert_policy ON public.scheduled_job_runs
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin', 'principal_investigator', 'quality_manager'
    )
  );

CREATE POLICY scheduled_job_runs_update_policy ON public.scheduled_job_runs
  FOR UPDATE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin', 'principal_investigator', 'quality_manager'
    )
  )
  WITH CHECK (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) IN (
      'lab_admin', 'principal_investigator', 'quality_manager'
    )
  );

REVOKE ALL ON TABLE public.scheduled_job_runs FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.scheduled_job_runs TO lims_app;

-- ============================================================================
-- 6. SECURITY DEFINER Background Worker Helpers (Integrations & Scheduler)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.integrations_get_webhook_delivery_for_worker(p_delivery_id uuid)
RETURNS TABLE (
  delivery_id uuid,
  lab_id uuid,
  subscription_id uuid,
  target_url text,
  secret_hmac text,
  is_active boolean,
  event_type text,
  payload jsonb,
  attempt_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    d.id AS delivery_id,
    d.lab_id,
    d.subscription_id,
    s.target_url,
    s.secret_hmac,
    s.is_active,
    d.event_type,
    d.payload,
    d.attempt_count
  FROM public.webhook_deliveries d
  JOIN public.webhook_subscriptions s
    ON s.id = d.subscription_id
   AND s.lab_id = d.lab_id
  WHERE d.id = p_delivery_id
  LIMIT 1;
$$;

ALTER FUNCTION public.integrations_get_webhook_delivery_for_worker(uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.integrations_get_webhook_delivery_for_worker(uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.integrations_get_webhook_delivery_for_worker(uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.integrations_record_webhook_delivery_result(
  p_delivery_id uuid,
  p_status text,
  p_attempt_count integer,
  p_http_status integer,
  p_response_excerpt text,
  p_error_message text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sub_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  UPDATE public.webhook_deliveries
  SET status = p_status,
      attempt_count = GREATEST(0, COALESCE(p_attempt_count, attempt_count + 1)),
      http_status = p_http_status,
      response_excerpt = LEFT(p_response_excerpt, 2000),
      error_message = LEFT(p_error_message, 1000),
      delivered_at = CASE WHEN p_status = 'delivered' THEN v_now ELSE delivered_at END
  WHERE id = p_delivery_id
  RETURNING subscription_id INTO v_sub_id;

  IF v_sub_id IS NOT NULL THEN
    UPDATE public.webhook_subscriptions
    SET last_triggered_at = v_now,
        last_status_code = p_http_status
    WHERE id = v_sub_id;
  END IF;
END;
$$;

ALTER FUNCTION public.integrations_record_webhook_delivery_result(uuid, text, integer, integer, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.integrations_record_webhook_delivery_result(uuid, text, integer, integer, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.integrations_record_webhook_delivery_result(uuid, text, integer, integer, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.integrations_enqueue_event_webhooks_for_worker(
  p_lab_id uuid,
  p_actor_user_id uuid,
  p_event_type text,
  p_payload jsonb
)
RETURNS TABLE (
  delivery_id uuid,
  subscription_id uuid,
  background_job_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_sub record;
  v_delivery_id uuid;
  v_job_id uuid;
BEGIN
  FOR v_sub IN
    SELECT s.id
    FROM public.webhook_subscriptions s
    WHERE s.lab_id = p_lab_id
      AND s.is_active = true
      AND (p_event_type = ANY(s.event_types) OR '*' = ANY(s.event_types))
  LOOP
    INSERT INTO public.webhook_deliveries (
      lab_id, subscription_id, event_type, payload, attempt_count, status
    ) VALUES (
      p_lab_id, v_sub.id, p_event_type, COALESCE(p_payload, '{}'::jsonb), 0, 'queued'
    )
    RETURNING id INTO v_delivery_id;

    INSERT INTO public.background_jobs (
      lab_id, created_by_user_id, job_type, payload, max_attempts, timeout_ms, progress_message
    ) VALUES (
      p_lab_id,
      p_actor_user_id,
      'webhook_delivery',
      jsonb_build_object('deliveryId', v_delivery_id, 'subscriptionId', v_sub.id, 'eventType', p_event_type),
      3,
      30000,
      'Webhook teslimatı kuyruğa alındı'
    )
    RETURNING id INTO v_job_id;

    RETURN QUERY SELECT v_delivery_id, v_sub.id, v_job_id;
  END LOOP;
END;
$$;

ALTER FUNCTION public.integrations_enqueue_event_webhooks_for_worker(uuid, uuid, text, jsonb) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.integrations_enqueue_event_webhooks_for_worker(uuid, uuid, text, jsonb) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.integrations_enqueue_event_webhooks_for_worker(uuid, uuid, text, jsonb) TO lims_app;

CREATE OR REPLACE FUNCTION public.integrations_get_smtp_settings_for_worker(p_lab_id uuid)
RETURNS TABLE (
  lab_id uuid,
  enabled boolean,
  host text,
  port integer,
  secure boolean,
  username text,
  password_encrypted text,
  from_email text,
  from_name text,
  recipient_emails text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    s.lab_id,
    s.enabled,
    s.host,
    s.port,
    s.secure,
    s.username,
    s.password_encrypted,
    s.from_email,
    s.from_name,
    s.recipient_emails
  FROM public.lab_smtp_settings s
  WHERE s.lab_id = p_lab_id
  LIMIT 1;
$$;

ALTER FUNCTION public.integrations_get_smtp_settings_for_worker(uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.integrations_get_smtp_settings_for_worker(uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.integrations_get_smtp_settings_for_worker(uuid) TO lims_app;

-- Claim due scheduled jobs safely with FOR UPDATE SKIP LOCKED
CREATE OR REPLACE FUNCTION public.scheduler_claim_due_jobs(p_limit integer DEFAULT 5)
RETURNS TABLE (
  job_id uuid,
  run_id uuid,
  lab_id uuid,
  code text,
  name text,
  job_type text,
  interval_unit text,
  interval_value integer,
  run_hour_utc integer,
  run_day_of_week integer,
  config jsonb,
  created_by uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_job record;
  v_run_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  FOR v_job IN
    SELECT j.*
    FROM public.scheduled_jobs j
    JOIN public.labs l ON l.id = j.lab_id AND l.is_active = true
    WHERE j.is_active = true
      AND j.next_run_at IS NOT NULL
      AND j.next_run_at <= v_now
    ORDER BY j.next_run_at ASC
    FOR UPDATE OF j SKIP LOCKED
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 5), 20))
  LOOP
    INSERT INTO public.scheduled_job_runs (
      lab_id, scheduled_job_id, status, summary, started_at
    ) VALUES (
      v_job.lab_id, v_job.id, 'running', '{}'::jsonb, v_now
    )
    RETURNING id INTO v_run_id;

    -- Temporarily push next_run_at forward by 15 minutes while executing so a concurrent tick won't re-claim
    UPDATE public.scheduled_jobs
    SET next_run_at = v_now + interval '15 minutes'
    WHERE id = v_job.id;

    RETURN QUERY SELECT
      v_job.id,
      v_run_id,
      v_job.lab_id,
      v_job.code,
      v_job.name,
      v_job.job_type,
      v_job.interval_unit,
      v_job.interval_value,
      v_job.run_hour_utc,
      v_job.run_day_of_week,
      v_job.config,
      v_job.created_by;
  END LOOP;
END;
$$;

ALTER FUNCTION public.scheduler_claim_due_jobs(integer) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.scheduler_claim_due_jobs(integer) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.scheduler_claim_due_jobs(integer) TO lims_app;

-- Collect lab data snapshot for scheduled digest & report handlers
CREATE OR REPLACE FUNCTION public.scheduler_collect_lab_metrics_for_worker(p_lab_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_lab record;
  v_low_stock jsonb;
  v_expiring_lots jsonb;
  v_cal_due jsonb;
  v_cryo_alerts jsonb;
  v_qms_events jsonb;
  v_qms_capas jsonb;
BEGIN
  SELECT id, code, name, department INTO v_lab
  FROM public.labs
  WHERE id = p_lab_id;

  IF NOT FOUND THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_low_stock
  FROM (
    SELECT
      i.id,
      i.item_code AS "itemCode",
      i.name,
      i.base_unit AS "baseUnit",
      i.critical_stock_level::float8 AS "criticalStockLevel",
      COALESCE(SUM(l.current_quantity) FILTER (WHERE l.status = 'active'), 0)::float8 AS "currentQuantity"
    FROM public.inventory_items i
    LEFT JOIN public.inventory_lots l
      ON l.inventory_item_id = i.id
     AND l.lab_id = i.lab_id
    WHERE i.lab_id = p_lab_id
      AND i.status = 'active'
      AND i.critical_stock_level > 0
    GROUP BY i.id, i.item_code, i.name, i.base_unit, i.critical_stock_level
    HAVING COALESCE(SUM(l.current_quantity) FILTER (WHERE l.status = 'active'), 0) <= i.critical_stock_level
    ORDER BY i.item_code ASC
    LIMIT 100
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_expiring_lots
  FROM (
    SELECT
      l.id,
      l.lot_number AS "lotNumber",
      i.item_code AS "itemCode",
      i.name AS "itemName",
      l.current_quantity::float8 AS "currentQuantity",
      l.unit,
      l.expiration_date::text AS "expirationDate",
      (l.expiration_date < CURRENT_DATE) AS "isExpired"
    FROM public.inventory_lots l
    JOIN public.inventory_items i
      ON i.id = l.inventory_item_id
     AND i.lab_id = l.lab_id
    WHERE l.lab_id = p_lab_id
      AND l.status = 'active'
      AND l.current_quantity > 0
      AND l.expiration_date IS NOT NULL
      AND l.expiration_date <= (CURRENT_DATE + interval '30 days')::date
    ORDER BY l.expiration_date ASC
    LIMIT 100
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_cal_due
  FROM (
    SELECT
      e.id,
      e.equipment_code AS "equipmentCode",
      e.name,
      e.category,
      e.status,
      latest_cal.next_calibration_date::text AS "nextCalibrationDate",
      latest_cal.acceptance_status AS "lastResult",
      (latest_cal.next_calibration_date IS NULL OR latest_cal.next_calibration_date < CURRENT_DATE) AS "isOverdue"
    FROM public.equipment e
    LEFT JOIN LATERAL (
      SELECT c.next_calibration_date, c.acceptance_status
      FROM public.equipment_calibration_records c
      WHERE c.equipment_id = e.id AND c.lab_id = e.lab_id
      ORDER BY c.calibration_date DESC, c.created_at DESC
      LIMIT 1
    ) latest_cal ON true
    WHERE e.lab_id = p_lab_id
      AND e.is_archived = false
      AND e.requires_calibration = true
      AND (
        latest_cal.next_calibration_date IS NULL
        OR latest_cal.next_calibration_date <= (CURRENT_DATE + interval '30 days')::date
        OR latest_cal.acceptance_status = 'failed'
      )
    ORDER BY latest_cal.next_calibration_date ASC NULLS FIRST
    LIMIT 100
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_cryo_alerts
  FROM (
    SELECT
      msr.id,
      pm.material_code AS "materialCode",
      pm.name AS "materialName",
      msr.storage_type AS "storageType",
      msr.next_check_date::text AS "nextCheckDate",
      (msr.next_check_date < CURRENT_DATE) AS "isOverdue"
    FROM public.material_storage_records msr
    JOIN public.plant_materials pm
      ON pm.id = msr.material_id
     AND pm.lab_id = msr.lab_id
    WHERE msr.lab_id = p_lab_id
      AND msr.status = 'active'
      AND msr.next_check_date IS NOT NULL
      AND msr.next_check_date <= (CURRENT_DATE + interval '30 days')::date
    ORDER BY msr.next_check_date ASC
    LIMIT 100
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_qms_events
  FROM (
    SELECT
      qe.id,
      qe.event_code AS "eventCode",
      qe.title,
      qe.event_type AS "eventType",
      qe.severity,
      qe.status,
      qe.created_at::text AS "createdAt"
    FROM public.quality_events qe
    WHERE qe.lab_id = p_lab_id
      AND qe.status NOT IN ('closed', 'rejected')
    ORDER BY qe.created_at DESC
    LIMIT 100
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_qms_capas
  FROM (
    SELECT
      ca.id,
      ca.capa_code AS "capaCode",
      LEFT(ca.description, 160) AS title,
      ca.action_type AS "actionType",
      ca.status,
      ca.target_due_date::text AS "targetDueDate",
      (ca.target_due_date < CURRENT_DATE) AS "isOverdue"
    FROM public.quality_capa_actions ca
    WHERE ca.lab_id = p_lab_id
      AND ca.status NOT IN ('verified', 'cancelled')
    ORDER BY ca.target_due_date ASC
    LIMIT 100
  ) t;

  RETURN jsonb_build_object(
    'lab', jsonb_build_object(
      'id', v_lab.id,
      'code', v_lab.code,
      'name', v_lab.name,
      'department', v_lab.department
    ),
    'lowStockItems', v_low_stock,
    'expiringLots', v_expiring_lots,
    'calibrationDue', v_cal_due,
    'cryoAlerts', v_cryo_alerts,
    'openQualityEvents', v_qms_events,
    'openCapas', v_qms_capas
  );
END;
$$;

ALTER FUNCTION public.scheduler_collect_lab_metrics_for_worker(uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.scheduler_collect_lab_metrics_for_worker(uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.scheduler_collect_lab_metrics_for_worker(uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.scheduler_insert_digest_notifications_for_worker(
  p_lab_id uuid,
  p_title text,
  p_message text,
  p_severity text,
  p_dedup_key text,
  p_entity_id text
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  WITH inserted AS (
    INSERT INTO public.user_notifications (
      lab_id, user_id, category, severity, title, message, entity_type, entity_id, dedup_key
    )
    SELECT
      lm.lab_id,
      lm.user_id,
      'system',
      CASE WHEN p_severity IN ('info', 'warning', 'critical') THEN p_severity ELSE 'info' END,
      LEFT(p_title, 240),
      LEFT(p_message, 2000),
      'scheduled_job',
      LEFT(p_entity_id, 120),
      LEFT(p_dedup_key, 200)
    FROM public.lab_memberships lm
    JOIN public.users u ON u.id = lm.user_id AND u.is_active = true
    WHERE lm.lab_id = p_lab_id
      AND lm.is_active = true
    ON CONFLICT (lab_id, user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_count FROM inserted;

  RETURN v_count;
END;
$$;

ALTER FUNCTION public.scheduler_insert_digest_notifications_for_worker(uuid, text, text, text, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.scheduler_insert_digest_notifications_for_worker(uuid, text, text, text, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.scheduler_insert_digest_notifications_for_worker(uuid, text, text, text, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.scheduler_save_generated_report_for_worker(
  p_lab_id uuid,
  p_actor_user_id uuid,
  p_scheduled_job_id uuid,
  p_filename text,
  p_size_bytes bigint,
  p_sha256_checksum text,
  p_storage_provider text,
  p_storage_key text,
  p_notes text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_file_id uuid;
BEGIN
  INSERT INTO public.stored_files (
    lab_id, owner_user_id, uploaded_by_user_id, entity_type, entity_id,
    project_id, activity_id, scope_type,
    original_filename, mime_type, detected_mime_type, size_bytes, sha256_checksum,
    storage_provider, storage_key, current_version, retention_policy
  ) VALUES (
    p_lab_id, p_actor_user_id, p_actor_user_id, 'scheduled_report', p_scheduled_job_id,
    NULL, NULL, 'lab_unassigned',
    LEFT(p_filename, 255), 'application/pdf', 'application/pdf', p_size_bytes, p_sha256_checksum,
    p_storage_provider, p_storage_key, 1, 'standard'
  )
  RETURNING id INTO v_file_id;

  INSERT INTO public.stored_file_versions (
    file_id, lab_id, version_number, original_filename, mime_type, detected_mime_type,
    size_bytes, sha256_checksum, storage_provider, storage_key, uploaded_by_user_id, notes
  ) VALUES (
    v_file_id, p_lab_id, 1, LEFT(p_filename, 255), 'application/pdf', 'application/pdf',
    p_size_bytes, p_sha256_checksum, p_storage_provider, p_storage_key, p_actor_user_id,
    COALESCE(p_notes, 'Zamanlanmış görev PDF raporu')
  );

  RETURN v_file_id;
END;
$$;

ALTER FUNCTION public.scheduler_save_generated_report_for_worker(uuid, uuid, uuid, text, bigint, text, text, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.scheduler_save_generated_report_for_worker(uuid, uuid, uuid, text, bigint, text, text, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.scheduler_save_generated_report_for_worker(uuid, uuid, uuid, text, bigint, text, text, text, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.scheduler_complete_job_run_for_worker(
  p_job_id uuid,
  p_run_id uuid,
  p_status text,
  p_summary jsonb,
  p_generated_file_id uuid,
  p_error_message text,
  p_next_run_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  UPDATE public.scheduled_job_runs
  SET status = p_status,
      summary = COALESCE(p_summary, '{}'::jsonb),
      generated_file_id = p_generated_file_id,
      error_message = LEFT(p_error_message, 1000),
      finished_at = v_now
  WHERE id = p_run_id;

  UPDATE public.scheduled_jobs
  SET last_run_at = v_now,
      next_run_at = COALESCE(p_next_run_at, next_run_at),
      last_status = CASE WHEN p_status IN ('success', 'failed') THEN p_status ELSE 'idle' END,
      last_error = CASE WHEN p_status = 'failed' THEN LEFT(p_error_message, 1000) ELSE NULL END
  WHERE id = p_job_id;
END;
$$;

ALTER FUNCTION public.scheduler_complete_job_run_for_worker(uuid, uuid, text, jsonb, uuid, text, timestamptz) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.scheduler_complete_job_run_for_worker(uuid, uuid, text, jsonb, uuid, text, timestamptz) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.scheduler_complete_job_run_for_worker(uuid, uuid, text, jsonb, uuid, text, timestamptz) TO lims_app;
