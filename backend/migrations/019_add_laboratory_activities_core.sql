-- ============================================================================
-- Migration: 019_add_laboratory_activities_core.sql
-- Purpose: Y20.0 Work Context Authorization Foundation
--          - Core tables: laboratory_activities, laboratory_activity_memberships,
--            laboratory_activity_membership_history
--          - Canonical lock-order & active-actor lock helper
--          - Scalar-parameter work_context & activity RLS helper functions
--            (no references to 020 domain-table columns)
--          - Atomic activity creation (with initial activity_lead) and membership
--            management SECURITY DEFINER functions (owned by lims_owner)
--          - ENABLE + FORCE ROW LEVEL SECURITY with strict TO lims_owner / TO lims_app
--            role separation and least-privilege grants
-- ============================================================================

-- ============================================================================
-- 1. Core Tables
-- ============================================================================

CREATE TABLE public.laboratory_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  project_id uuid NULL,
  activity_code text NOT NULL CHECK (
    activity_code = pg_catalog.btrim(activity_code)
    AND pg_catalog.char_length(activity_code) BETWEEN 2 AND 64
  ),
  title text NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 2 AND 240
  ),
  description text CHECK (
    description IS NULL OR pg_catalog.char_length(description) <= 4000
  ),
  activity_type text NOT NULL CHECK (
    activity_type ~ '^[a-z0-9_]{2,64}$'
  ),
  discipline_key text NULL CHECK (
    discipline_key IS NULL OR discipline_key ~ '^[a-z0-9_]{2,64}$'
  ),
  access_level text NOT NULL DEFAULT 'lab' CHECK (
    access_level IN ('lab', 'restricted')
  ),
  status text NOT NULL DEFAULT 'planned' CHECK (
    status IN ('planned', 'active', 'on_hold', 'completed', 'archived', 'cancelled')
  ),
  responsible_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  start_date date NULL,
  end_date date NULL,
  archived_at timestamptz NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(metadata) = 'object'
  ),
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_laboratory_activities_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_laboratory_activities_lab_code UNIQUE (lab_id, activity_code),
  CONSTRAINT fk_lab_activities_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT chk_lab_activities_date_order CHECK (
    start_date IS NULL OR end_date IS NULL OR start_date <= end_date
  ),
  CONSTRAINT chk_lab_activities_archived_ts CHECK (
    (status = 'archived' AND archived_at IS NOT NULL)
    OR (status <> 'archived' AND archived_at IS NULL)
  )
);

CREATE UNIQUE INDEX idx_lab_activities_lab_upper_code
  ON public.laboratory_activities (lab_id, pg_catalog.upper(activity_code));

CREATE INDEX idx_lab_activities_lab_project
  ON public.laboratory_activities (lab_id, project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX idx_lab_activities_lab_status
  ON public.laboratory_activities (lab_id, status, created_at DESC);

CREATE TABLE public.laboratory_activity_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (
    role IN ('activity_lead', 'contributor', 'viewer')
  ),
  granted_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  revoked_at timestamptz NULL,
  revoked_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  revocation_reason text NULL CHECK (
    revocation_reason IS NULL OR pg_catalog.char_length(revocation_reason) <= 240
  ),
  CONSTRAINT fk_lam_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_lam_active_activity_user
  ON public.laboratory_activity_memberships (activity_id, user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX idx_lam_lab_user_active
  ON public.laboratory_activity_memberships (lab_id, user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE public.laboratory_activity_membership_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (
    action IN ('granted', 'role_changed', 'revoked', 'revoked_by_lab_deactivation')
  ),
  previous_role text NULL,
  new_role text NULL,
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT fk_lamh_activity_same_lab FOREIGN KEY (activity_id, lab_id)
    REFERENCES public.laboratory_activities(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_lamh_lab_activity_created
  ON public.laboratory_activity_membership_history (lab_id, activity_id, created_at DESC);

-- ============================================================================
-- 2. Ownership, FORCE ROW LEVEL SECURITY & Owner Policies
-- ============================================================================

ALTER TABLE public.laboratory_activities OWNER TO lims_owner;
ALTER TABLE public.laboratory_activity_memberships OWNER TO lims_owner;
ALTER TABLE public.laboratory_activity_membership_history OWNER TO lims_owner;

ALTER TABLE public.laboratory_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laboratory_activities FORCE ROW LEVEL SECURITY;

ALTER TABLE public.laboratory_activity_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laboratory_activity_memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.laboratory_activity_membership_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laboratory_activity_membership_history FORCE ROW LEVEL SECURITY;

CREATE POLICY laboratory_activities_owner_admin_policy ON public.laboratory_activities
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY laboratory_activity_memberships_owner_admin_policy ON public.laboratory_activity_memberships
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

CREATE POLICY laboratory_activity_membership_history_owner_admin_policy ON public.laboratory_activity_membership_history
  FOR ALL TO lims_owner USING (true) WITH CHECK (true);

-- ============================================================================
-- 3. Immutability & Maintenance Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.laboratory_activities_before_write_trigger_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'archived' AND NEW.archived_at IS NULL THEN
      NEW.archived_at := pg_catalog.clock_timestamp();
    ELSIF NEW.status <> 'archived' THEN
      NEW.archived_at := NULL;
    END IF;
    NEW.created_at := COALESCE(NEW.created_at, pg_catalog.clock_timestamp());
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lab_id IS DISTINCT FROM OLD.lab_id
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'IMMUTABLE_ACTIVITY_COLUMN'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status = 'archived' THEN
      NEW.archived_at := COALESCE(OLD.archived_at, NEW.archived_at, pg_catalog.clock_timestamp());
    ELSE
      NEW.archived_at := NULL;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.laboratory_activities_before_write_trigger_fn() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.laboratory_activities_before_write_trigger_fn() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.laboratory_activities_before_write_trigger_fn() TO lims_app;

CREATE TRIGGER trg_laboratory_activities_before_write
  BEFORE INSERT OR UPDATE ON public.laboratory_activities
  FOR EACH ROW
  EXECUTE FUNCTION public.laboratory_activities_before_write_trigger_fn();

CREATE TRIGGER trg_lam_history_immutable
  BEFORE UPDATE OR DELETE ON public.laboratory_activity_membership_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_governance_history_mutation();

-- ============================================================================
-- 4. Active-Actor Lock Helper (Level 1 Canonical Lock: FOR SHARE OF lm)
-- ============================================================================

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
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT v_row.user_id, v_row.lab_id, v_row.role;
END;
$$;

ALTER FUNCTION public.assert_and_lock_active_lab_actor() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.assert_and_lock_active_lab_actor() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.assert_and_lock_active_lab_actor() TO lims_app;

-- ============================================================================
-- 5. Scalar-Parameter RLS Authorization Helpers (019 Scope Only)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.app_can_read_activity_in_current_lab(
  p_activity_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN p_activity_id IS NULL OR p_lab_id IS NULL THEN false
    WHEN p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id() THEN false
    WHEN NOT public.app_is_active_member_of_current_lab() THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.laboratory_activities a
      WHERE a.id = p_activity_id
        AND a.lab_id = p_lab_id
        AND (
          a.project_id IS NULL
          OR public.app_can_read_project_in_current_lab(a.project_id, a.lab_id)
        )
        AND (
          a.access_level = 'lab'
          OR public.app_current_user_lab_role() IN ('lab_admin', 'quality_manager')
          OR EXISTS (
            SELECT 1
            FROM public.laboratory_activity_memberships lam
            WHERE lam.activity_id = a.id
              AND lam.lab_id = a.lab_id
              AND lam.user_id = public.current_authenticated_user_id()
              AND lam.revoked_at IS NULL
          )
        )
    )
  END;
$$;

ALTER FUNCTION public.app_can_read_activity_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_activity_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_activity_in_current_lab(uuid, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_activity_in_current_lab(
  p_activity_id uuid,
  p_lab_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN p_activity_id IS NULL OR p_lab_id IS NULL THEN false
    WHEN p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id() THEN false
    WHEN NOT public.app_is_active_member_of_current_lab() THEN false
    WHEN public.app_current_user_lab_role() = 'viewer' THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.laboratory_activities a
      WHERE a.id = p_activity_id
        AND a.lab_id = p_lab_id
        AND a.status NOT IN ('archived', 'cancelled')
        AND (
          a.project_id IS NULL
          OR public.app_can_write_project_in_current_lab(a.project_id, a.lab_id)
        )
        AND (
          EXISTS (
            SELECT 1
            FROM public.laboratory_activity_memberships lam
            WHERE lam.activity_id = a.id
              AND lam.lab_id = a.lab_id
              AND lam.user_id = public.current_authenticated_user_id()
              AND lam.revoked_at IS NULL
              AND lam.role IN ('activity_lead', 'contributor')
          )
          OR (
            a.access_level = 'lab'
            AND (
              public.app_current_user_lab_role() = 'lab_admin'
              OR (
                a.project_id IS NOT NULL
                AND EXISTS (
                  SELECT 1
                  FROM public.project_memberships pm
                  WHERE pm.project_id = a.project_id
                    AND pm.lab_id = a.lab_id
                    AND pm.user_id = public.current_authenticated_user_id()
                    AND pm.project_role = 'project_lead'
                )
              )
            )
          )
        )
    )
  END;
$$;

ALTER FUNCTION public.app_can_write_activity_in_current_lab(uuid, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_activity_in_current_lab(uuid, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_activity_in_current_lab(uuid, uuid) TO lims_app;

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
  SELECT CASE
    WHEN p_lab_id IS NULL OR p_scope_type IS NULL THEN false
    WHEN p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id() THEN false
    WHEN NOT public.app_is_active_member_of_current_lab() THEN false
    WHEN p_scope_type = 'project' THEN
      p_project_id IS NOT NULL
      AND p_activity_id IS NULL
      AND public.app_can_read_project_in_current_lab(p_project_id, p_lab_id)
    WHEN p_scope_type = 'activity' THEN
      p_activity_id IS NOT NULL
      AND public.app_can_read_activity_in_current_lab(p_activity_id, p_lab_id)
      AND (
        p_project_id IS NULL
        OR public.app_can_read_project_in_current_lab(p_project_id, p_lab_id)
      )
    WHEN p_scope_type IN ('lab_unassigned', 'legacy_unassigned') THEN
      p_project_id IS NULL
      AND p_activity_id IS NULL
    ELSE false
  END;
$$;

ALTER FUNCTION public.app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_read_work_context_in_current_lab(uuid, uuid, text, uuid) TO lims_app;

CREATE OR REPLACE FUNCTION public.app_can_write_work_context_in_current_lab(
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
  SELECT CASE
    WHEN p_lab_id IS NULL OR p_scope_type IS NULL THEN false
    WHEN p_lab_id IS DISTINCT FROM public.current_authenticated_lab_id() THEN false
    WHEN NOT public.app_is_active_member_of_current_lab() THEN false
    WHEN public.app_current_user_lab_role() = 'viewer' THEN false
    WHEN p_scope_type = 'project' THEN
      p_project_id IS NOT NULL
      AND p_activity_id IS NULL
      AND public.app_can_write_project_in_current_lab(p_project_id, p_lab_id)
    WHEN p_scope_type = 'activity' THEN
      p_activity_id IS NOT NULL
      AND public.app_can_write_activity_in_current_lab(p_activity_id, p_lab_id)
      AND (
        p_project_id IS NULL
        OR public.app_can_write_project_in_current_lab(p_project_id, p_lab_id)
      )
    WHEN p_scope_type IN ('lab_unassigned', 'legacy_unassigned') THEN
      p_project_id IS NULL
      AND p_activity_id IS NULL
    ELSE false
  END;
$$;

ALTER FUNCTION public.app_can_write_work_context_in_current_lab(uuid, uuid, text, uuid) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.app_can_write_work_context_in_current_lab(uuid, uuid, text, uuid) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.app_can_write_work_context_in_current_lab(uuid, uuid, text, uuid) TO lims_app;

-- ============================================================================
-- 6. Atomic Activity Creation & Membership Functions (Canonical Lock Order)
--    Lock Order: 1. lab_memberships (user_id ASC) -> 2. projects ->
--                3. laboratory_activities -> 4. laboratory_activity_memberships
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

  IF v_actor.lab_role = 'viewer' OR v_actor.lab_role = 'technician' THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_CREATE' USING ERRCODE = '42501';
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

  -- Level 2: Lock parent project if provided and verify write access
  IF p_project_id IS NOT NULL THEN
    SELECT p.id, p.status INTO v_proj
    FROM public.projects p
    WHERE p.id = p_project_id AND p.lab_id = p_lab_id
    FOR SHARE OF p;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.app_can_write_project_in_current_lab(p_project_id, p_lab_id) THEN
      RAISE EXCEPTION 'FORBIDDEN_PROJECT_ACTIVITY_CREATE' USING ERRCODE = '42501';
    END IF;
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

  -- Level 4: Bootstrap initial activity_lead membership(s)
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
  v_can_manage boolean := false;
  v_existing record;
  v_membership_id uuid;
  v_lock_uid uuid;
BEGIN
  IF p_role NOT IN ('activity_lead', 'contributor', 'viewer') THEN
    RAISE EXCEPTION 'INVALID_ACTIVITY_ROLE' USING ERRCODE = '22023';
  END IF;

  -- Level 1: Lock actor + target lab_memberships in deterministic user_id ASC order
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

  -- Verify actor can manage activity members
  v_can_manage := (
    v_actor.lab_role IN ('lab_admin', 'principal_investigator')
    OR (
      v_activity.project_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.project_memberships pm
        WHERE pm.project_id = v_activity.project_id
          AND pm.lab_id = p_lab_id
          AND pm.user_id = v_actor.user_id
          AND pm.project_role = 'project_lead'
      )
    )
    OR (
      v_actor.lab_role = 'researcher'
      AND EXISTS (
        SELECT 1 FROM public.laboratory_activity_memberships lam
        WHERE lam.activity_id = p_activity_id
          AND lam.lab_id = p_lab_id
          AND lam.user_id = v_actor.user_id
          AND lam.revoked_at IS NULL
          AND lam.role = 'activity_lead'
      )
    )
  );

  IF NOT v_can_manage THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_MEMBERS_MANAGE' USING ERRCODE = '42501';
  END IF;

  -- Level 4: Serialize per-(activity_id, user_id) membership transitions, then lock active row if present
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_activity_id::text),
    pg_catalog.hashtext(p_user_id::text)
  );

  SELECT id, role INTO v_existing
  FROM public.laboratory_activity_memberships
  WHERE activity_id = p_activity_id AND lab_id = p_lab_id AND user_id = p_user_id AND revoked_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    v_membership_id := v_existing.id;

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
  v_can_manage boolean := false;
  v_existing record;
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

  v_can_manage := (
    v_actor.lab_role IN ('lab_admin', 'principal_investigator')
    OR (
      v_activity.project_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.project_memberships pm
        WHERE pm.project_id = v_activity.project_id
          AND pm.lab_id = p_lab_id
          AND pm.user_id = v_actor.user_id
          AND pm.project_role = 'project_lead'
      )
    )
    OR (
      v_actor.lab_role = 'researcher'
      AND EXISTS (
        SELECT 1 FROM public.laboratory_activity_memberships lam
        WHERE lam.activity_id = p_activity_id
          AND lam.lab_id = p_lab_id
          AND lam.user_id = v_actor.user_id
          AND lam.revoked_at IS NULL
          AND lam.role = 'activity_lead'
      )
    )
  );

  IF NOT v_can_manage THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTIVITY_MEMBERS_MANAGE' USING ERRCODE = '42501';
  END IF;

  -- Level 4: Serialize per-(activity_id, user_id) membership transitions, then lock active row
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_activity_id::text),
    pg_catalog.hashtext(p_user_id::text)
  );

  SELECT id, role INTO v_existing
  FROM public.laboratory_activity_memberships
  WHERE activity_id = p_activity_id AND lab_id = p_lab_id AND user_id = p_user_id AND revoked_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVITY_MEMBERSHIP_NOT_FOUND' USING ERRCODE = 'P0002';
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
-- 7. Application RLS Policies (TO lims_app ONLY) & Least-Privilege Grants
-- ============================================================================

CREATE POLICY laboratory_activities_select_policy ON public.laboratory_activities
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_activity_in_current_lab(id, lab_id)
  );

CREATE POLICY laboratory_activities_insert_policy ON public.laboratory_activities
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND created_by_user_id = public.current_authenticated_user_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() NOT IN ('viewer', 'technician')
    AND (
      project_id IS NULL
      OR public.app_can_write_project_in_current_lab(project_id, lab_id)
    )
  );

CREATE POLICY laboratory_activities_update_policy ON public.laboratory_activities
  FOR UPDATE TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_activity_in_current_lab(id, lab_id)
  )
  WITH CHECK (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_write_activity_in_current_lab(id, lab_id)
  );

CREATE POLICY laboratory_activity_memberships_select_policy ON public.laboratory_activity_memberships
  FOR SELECT TO lims_app
  USING (
    lab_id = public.current_authenticated_lab_id()
    AND public.app_can_read_activity_in_current_lab(activity_id, lab_id)
  );

CREATE POLICY laboratory_activity_membership_history_select_policy ON public.laboratory_activity_membership_history
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.current_authenticated_lab_id()
      AND public.app_can_read_activity_in_current_lab(activity_id, lab_id)
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

-- Least-privilege table grants (NO DELETE, NO TRUNCATE; membership mutations via SECURITY DEFINER only)
REVOKE ALL ON TABLE
  public.laboratory_activities,
  public.laboratory_activity_memberships,
  public.laboratory_activity_membership_history
FROM PUBLIC, lims_app;

GRANT SELECT, INSERT, UPDATE ON TABLE public.laboratory_activities TO lims_app;
GRANT SELECT ON TABLE public.laboratory_activity_memberships TO lims_app;
GRANT SELECT ON TABLE public.laboratory_activity_membership_history TO lims_app;
