-- ============================================================================
-- Migration: 028_optimize_rls_hot_paths_and_indexes.sql
-- Purpose: Eliminate per-row session-verification explosions and index-order
--          mismatches on samples, experiments, and background_job_events
--          while preserving 100% equivalent FORCE RLS & multi-lab isolation.
-- ============================================================================

-- ============================================================================
-- 28.1 Order-Matching Composite Indexes & Global Job Events Timestamp Index
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_samples_lab_created_nl_code
  ON public.samples (lab_id, created_at DESC NULLS LAST, sample_code ASC);

CREATE INDEX IF NOT EXISTS idx_experiments_lab_created_nl_code
  ON public.experiments (lab_id, created_at DESC NULLS LAST, experiment_code ASC);

CREATE INDEX IF NOT EXISTS idx_background_job_events_created_at
  ON public.background_job_events (created_at DESC);

-- ============================================================================
-- 28.2 Single-Shot Set-Returning RLS Helpers (Hashed SubPlan / InitPlan)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_readable_project_ids_in_current_lab()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH actor AS (
    SELECT s.user_id, s.active_lab_id AS lab_id, lm.role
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
    SELECT s.user_id, s.active_lab_id AS lab_id, lm.role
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

CREATE OR REPLACE FUNCTION public.app_readable_linked_sample_ids_in_current_lab()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT DISTINCT sal.sample_id
  FROM public.sample_activity_links sal
  WHERE sal.lab_id = (SELECT public.current_authenticated_lab_id())
    AND sal.activity_id IN (SELECT public.app_readable_activity_ids_in_current_lab());
$$;

ALTER FUNCTION public.app_readable_linked_sample_ids_in_current_lab() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_readable_linked_sample_ids_in_current_lab() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_readable_linked_sample_ids_in_current_lab() TO lims_app;

-- ============================================================================
-- 28.3 Single-Session-CTE Optimization for app_can_read_work_context_in_current_lab
--      (100% semantically equivalent to 019; speeds up datasets, analyses, etc.)
-- ============================================================================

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
    SELECT s.user_id, s.active_lab_id AS lab_id, lm.role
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

-- ============================================================================
-- 28.4 InitPlan + Hashed SubPlan SELECT RLS Policies (TO lims_app ONLY)
--      Mathematically equivalent to 020 (experiments, samples) & 017 (events)
-- ============================================================================

DROP POLICY IF EXISTS experiments_select_policy ON public.experiments;
CREATE POLICY experiments_select_policy ON public.experiments
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (
      (SELECT public.app_current_user_lab_role()) = 'lab_admin'
      OR (
        scope_type = 'project'
        AND activity_id IS NULL
        AND project_id IN (SELECT public.app_readable_project_ids_in_current_lab())
      )
      OR (
        scope_type = 'activity'
        AND activity_id IN (SELECT public.app_readable_activity_ids_in_current_lab())
        AND (
          project_id IS NULL
          OR project_id IN (SELECT public.app_readable_project_ids_in_current_lab())
        )
      )
      OR (
        scope_type = 'legacy_unassigned'
        AND project_id IS NULL
        AND activity_id IS NULL
      )
    )
  );

DROP POLICY IF EXISTS samples_select_policy ON public.samples;
CREATE POLICY samples_select_policy ON public.samples
  FOR SELECT TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (
      (SELECT public.app_current_user_lab_role()) = 'lab_admin'
      OR (
        scope_type = 'project'
        AND activity_id IS NULL
        AND project_id IN (SELECT public.app_readable_project_ids_in_current_lab())
      )
      OR (
        scope_type = 'activity'
        AND activity_id IN (SELECT public.app_readable_activity_ids_in_current_lab())
        AND (
          project_id IS NULL
          OR project_id IN (SELECT public.app_readable_project_ids_in_current_lab())
        )
      )
      OR (
        scope_type IN ('lab_unassigned', 'legacy_unassigned')
        AND project_id IS NULL
        AND activity_id IS NULL
      )
      OR id IN (SELECT public.app_readable_linked_sample_ids_in_current_lab())
    )
  );

DROP POLICY IF EXISTS background_job_events_select_policy ON public.background_job_events;
CREATE POLICY background_job_events_select_policy ON public.background_job_events
  FOR SELECT TO lims_app
  USING (
    (SELECT public.app_is_platform_admin())
    OR (
      lab_id = (SELECT public.current_authenticated_lab_id())
      AND (SELECT public.app_is_active_member_of_current_lab())
    )
  );
