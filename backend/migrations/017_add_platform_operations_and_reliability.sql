-- ============================================================================
-- Y13: Platform Operations, Centralized File Storage, Job Queue,
--      System Logs, Backup/Recovery Metadata & Reliability
-- ============================================================================

-- 1. Centralized File & Document Storage
CREATE TABLE IF NOT EXISTS public.stored_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  uploaded_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'project', 'sample', 'experiment', 'eln_entry', 'protocol',
      'plant_material', 'analysis', 'quality_event', 'controlled_document',
      'system', 'other'
    )
  ),
  entity_id uuid,
  original_filename text NOT NULL CHECK (char_length(original_filename) BETWEEN 1 AND 255),
  mime_type text NOT NULL CHECK (char_length(mime_type) BETWEEN 3 AND 150),
  detected_mime_type text NOT NULL CHECK (char_length(detected_mime_type) BETWEEN 3 AND 150),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 104857600),
  sha256_checksum text NOT NULL CHECK (char_length(sha256_checksum) = 64),
  storage_provider text NOT NULL DEFAULT 'local_fs' CHECK (storage_provider IN ('local_fs', 's3_compatible')),
  storage_key text NOT NULL UNIQUE CHECK (char_length(storage_key) BETWEEN 10 AND 512),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  retention_policy text NOT NULL DEFAULT 'standard' CHECK (retention_policy IN ('standard', 'regulatory_long_term', 'temporary')),
  retention_until timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'retention_flagged')),
  archived_at timestamptz,
  archived_by_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stored_files_lab_entity ON public.stored_files (lab_id, entity_type, entity_id, status);
CREATE INDEX IF NOT EXISTS idx_stored_files_lab_created ON public.stored_files (lab_id, created_at DESC);

-- Immutable File Version History
CREATE TABLE IF NOT EXISTS public.stored_file_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES public.stored_files(id) ON DELETE RESTRICT,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  version_number integer NOT NULL CHECK (version_number >= 1),
  original_filename text NOT NULL CHECK (char_length(original_filename) BETWEEN 1 AND 255),
  mime_type text NOT NULL CHECK (char_length(mime_type) BETWEEN 3 AND 150),
  detected_mime_type text NOT NULL CHECK (char_length(detected_mime_type) BETWEEN 3 AND 150),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 104857600),
  sha256_checksum text NOT NULL CHECK (char_length(sha256_checksum) = 64),
  storage_provider text NOT NULL DEFAULT 'local_fs' CHECK (storage_provider IN ('local_fs', 's3_compatible')),
  storage_key text NOT NULL UNIQUE CHECK (char_length(storage_key) BETWEEN 10 AND 512),
  uploaded_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_stored_file_versions_file ON public.stored_file_versions (file_id, version_number DESC);

-- 2. PostgreSQL-Backed Background Job Queue & Immutable Job Events
CREATE TABLE IF NOT EXISTS public.background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid REFERENCES public.labs(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  job_type text NOT NULL CHECK (
    job_type IN (
      'r_analysis_execution',
      'csv_export',
      'csv_import',
      'report_generation',
      'file_integrity_check',
      'expired_invitations_cleanup',
      'notification_dispatch',
      'retention_policy_check'
    )
  ),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  progress_percent integer NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  progress_message text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_summary jsonb,
  idempotency_key text CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 3 AND 160),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  timeout_ms integer NOT NULL DEFAULT 60000 CHECK (timeout_ms BETWEEN 100 AND 3600000),
  lock_token text,
  locked_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_background_jobs_queue ON public.background_jobs (status, next_run_at, created_at);
CREATE INDEX IF NOT EXISTS idx_background_jobs_lab_created ON public.background_jobs (lab_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_background_jobs_idempotency
  ON public.background_jobs (coalesce(lab_id, '00000000-0000-0000-0000-000000000000'::uuid), job_type, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status IN ('pending', 'running', 'completed');

CREATE TABLE IF NOT EXISTS public.background_job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.background_jobs(id) ON DELETE RESTRICT,
  lab_id uuid REFERENCES public.labs(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (
    event_type IN ('enqueued', 'started', 'progress', 'completed', 'failed', 'retry_scheduled', 'cancelled', 'recovered_stale', 'retried_manual')
  ),
  previous_status text,
  new_status text,
  attempt_number integer NOT NULL DEFAULT 0,
  message text,
  actor_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_background_job_events_job ON public.background_job_events (job_id, created_at DESC);

-- 3. Structured Operational System Logs (distinct from security audit_logs)
CREATE TABLE IF NOT EXISTS public.system_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid REFERENCES public.labs(id) ON DELETE RESTRICT,
  user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  request_id text,
  level text NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error', 'fatal')),
  module text NOT NULL CHECK (char_length(module) BETWEEN 2 AND 80),
  action text NOT NULL CHECK (char_length(action) BETWEEN 2 AND 120),
  error_code text,
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_system_logs_created ON public.system_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_logs_lab_level ON public.system_logs (lab_id, level, created_at DESC);

-- 4. Backup & Recovery History Metadata
CREATE TABLE IF NOT EXISTS public.backup_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  initiated_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  backup_type text NOT NULL CHECK (backup_type IN ('full_logical_and_storage', 'pg_dump_and_storage', 'storage_only')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'verified')),
  storage_target text NOT NULL DEFAULT 'local_backup_dir',
  external_target_configured boolean NOT NULL DEFAULT false,
  manifest_path text,
  db_artifact_path text,
  storage_artifact_path text,
  sha256_checksum text CHECK (sha256_checksum IS NULL OR char_length(sha256_checksum) = 64),
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  migration_version text,
  verified_at timestamptz,
  verified_db_name text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_backup_records_created ON public.backup_records (created_at DESC);

-- 5. Immutability Trigger for Append-Only Operational History Tables
CREATE OR REPLACE FUNCTION public.prevent_ops_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_OPS_HISTORY: % is append-only; UPDATE and DELETE are prohibited', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.prevent_ops_history_mutation() OWNER TO lims_owner;

DROP TRIGGER IF EXISTS trg_stored_file_versions_immutable ON public.stored_file_versions;
CREATE TRIGGER trg_stored_file_versions_immutable
  BEFORE UPDATE OR DELETE ON public.stored_file_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ops_history_mutation();

DROP TRIGGER IF EXISTS trg_background_job_events_immutable ON public.background_job_events;
CREATE TRIGGER trg_background_job_events_immutable
  BEFORE UPDATE OR DELETE ON public.background_job_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ops_history_mutation();

DROP TRIGGER IF EXISTS trg_system_logs_immutable ON public.system_logs;
CREATE TRIGGER trg_system_logs_immutable
  BEFORE UPDATE OR DELETE ON public.system_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ops_history_mutation();

-- 6. Ownership, ENABLE + FORCE RLS, Owner Policies, Tenant Policies & Least-Privilege Grants
ALTER TABLE public.stored_files OWNER TO lims_owner;
ALTER TABLE public.stored_file_versions OWNER TO lims_owner;
ALTER TABLE public.background_jobs OWNER TO lims_owner;
ALTER TABLE public.background_job_events OWNER TO lims_owner;
ALTER TABLE public.system_logs OWNER TO lims_owner;
ALTER TABLE public.backup_records OWNER TO lims_owner;

ALTER TABLE public.stored_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stored_files FORCE ROW LEVEL SECURITY;
ALTER TABLE public.stored_file_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stored_file_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.background_job_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_job_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.system_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.backup_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_records FORCE ROW LEVEL SECURITY;

-- lims_owner policies
DROP POLICY IF EXISTS stored_files_owner_admin_policy ON public.stored_files;
CREATE POLICY stored_files_owner_admin_policy ON public.stored_files FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS stored_file_versions_owner_admin_policy ON public.stored_file_versions;
CREATE POLICY stored_file_versions_owner_admin_policy ON public.stored_file_versions FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS background_jobs_owner_admin_policy ON public.background_jobs;
CREATE POLICY background_jobs_owner_admin_policy ON public.background_jobs FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS background_job_events_owner_admin_policy ON public.background_job_events;
CREATE POLICY background_job_events_owner_admin_policy ON public.background_job_events FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS system_logs_owner_admin_policy ON public.system_logs;
CREATE POLICY system_logs_owner_admin_policy ON public.system_logs FOR ALL TO lims_owner USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS backup_records_owner_admin_policy ON public.backup_records;
CREATE POLICY backup_records_owner_admin_policy ON public.backup_records FOR ALL TO lims_owner USING (true) WITH CHECK (true);

-- lims_app policies: stored_files & stored_file_versions
DROP POLICY IF EXISTS stored_files_select_policy ON public.stored_files;
CREATE POLICY stored_files_select_policy ON public.stored_files
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS stored_files_insert_policy ON public.stored_files;
CREATE POLICY stored_files_insert_policy ON public.stored_files
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND uploaded_by_user_id = public.app_current_user_id()
  );

DROP POLICY IF EXISTS stored_files_update_policy ON public.stored_files;
CREATE POLICY stored_files_update_policy ON public.stored_files
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() <> 'viewer'
    )
  );

DROP POLICY IF EXISTS stored_file_versions_select_policy ON public.stored_file_versions;
CREATE POLICY stored_file_versions_select_policy ON public.stored_file_versions
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (lab_id = public.app_current_lab_id() AND public.app_is_active_member_of_current_lab())
  );

DROP POLICY IF EXISTS stored_file_versions_insert_policy ON public.stored_file_versions;
CREATE POLICY stored_file_versions_insert_policy ON public.stored_file_versions
  FOR INSERT TO lims_app
  WITH CHECK (
    lab_id = public.app_current_lab_id()
    AND public.app_is_active_member_of_current_lab()
    AND public.app_current_user_lab_role() <> 'viewer'
    AND uploaded_by_user_id = public.app_current_user_id()
  );

-- lims_app policies: background_jobs & background_job_events
DROP POLICY IF EXISTS background_jobs_select_policy ON public.background_jobs;
CREATE POLICY background_jobs_select_policy ON public.background_jobs
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND (
        public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator', 'quality_manager')
        OR created_by_user_id = public.app_current_user_id()
      )
    )
  );

DROP POLICY IF EXISTS background_jobs_insert_policy ON public.background_jobs;
CREATE POLICY background_jobs_insert_policy ON public.background_jobs
  FOR INSERT TO lims_app
  WITH CHECK (
    created_by_user_id = public.app_current_user_id()
    AND (
      public.app_is_platform_admin()
      OR (
        lab_id = public.app_current_lab_id()
        AND public.app_is_active_member_of_current_lab()
        AND public.app_current_user_lab_role() <> 'viewer'
      )
    )
  );

DROP POLICY IF EXISTS background_jobs_update_policy ON public.background_jobs;
CREATE POLICY background_jobs_update_policy ON public.background_jobs
  FOR UPDATE TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  )
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

DROP POLICY IF EXISTS background_job_events_select_policy ON public.background_job_events;
CREATE POLICY background_job_events_select_policy ON public.background_job_events
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
    )
  );

DROP POLICY IF EXISTS background_job_events_insert_policy ON public.background_job_events;
CREATE POLICY background_job_events_insert_policy ON public.background_job_events
  FOR INSERT TO lims_app
  WITH CHECK (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
    )
  );

-- lims_app policies: system_logs (append-only, admin-readable)
DROP POLICY IF EXISTS system_logs_insert_policy ON public.system_logs;
CREATE POLICY system_logs_insert_policy ON public.system_logs
  FOR INSERT TO lims_app
  WITH CHECK (true);

DROP POLICY IF EXISTS system_logs_select_policy ON public.system_logs;
CREATE POLICY system_logs_select_policy ON public.system_logs
  FOR SELECT TO lims_app
  USING (
    public.app_is_platform_admin()
    OR (
      lab_id = public.app_current_lab_id()
      AND public.app_is_active_member_of_current_lab()
      AND public.app_current_user_lab_role() IN ('lab_admin', 'principal_investigator')
    )
  );

-- lims_app policies: backup_records (platform_admin only)
DROP POLICY IF EXISTS backup_records_select_policy ON public.backup_records;
CREATE POLICY backup_records_select_policy ON public.backup_records
  FOR SELECT TO lims_app
  USING (public.app_is_platform_admin());

DROP POLICY IF EXISTS backup_records_write_policy ON public.backup_records;
CREATE POLICY backup_records_write_policy ON public.backup_records
  FOR ALL TO lims_app
  USING (public.app_is_platform_admin())
  WITH CHECK (public.app_is_platform_admin());

-- Least-privilege table grants (NO DELETE, NO TRUNCATE on lims_app!)
REVOKE ALL ON TABLE public.stored_files FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.stored_files TO lims_app;

REVOKE ALL ON TABLE public.stored_file_versions FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.stored_file_versions TO lims_app;

REVOKE ALL ON TABLE public.background_jobs FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.background_jobs TO lims_app;

REVOKE ALL ON TABLE public.background_job_events FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.background_job_events TO lims_app;

REVOKE ALL ON TABLE public.system_logs FROM PUBLIC, lims_app;
GRANT SELECT, INSERT ON TABLE public.system_logs TO lims_app;

REVOKE ALL ON TABLE public.backup_records FROM PUBLIC, lims_app;
GRANT SELECT, INSERT, UPDATE ON TABLE public.backup_records TO lims_app;

-- 7. SECURITY DEFINER Queue & Recovery Functions (owned by lims_owner)
-- Worker runs without an HTTP user session, so atomic claim/update/recovery
-- uses narrowly scoped SECURITY DEFINER functions owned by lims_owner.

CREATE OR REPLACE FUNCTION public.ops_claim_next_job(
  p_lock_token text
)
RETURNS TABLE (
  id uuid,
  lab_id uuid,
  created_by_user_id uuid,
  job_type text,
  payload jsonb,
  attempt_count integer,
  max_attempts integer,
  timeout_ms integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_job record;
BEGIN
  IF p_lock_token IS NULL OR char_length(p_lock_token) < 8 THEN
    RAISE EXCEPTION 'INVALID_LOCK_TOKEN' USING ERRCODE = '22023';
  END IF;

  SELECT bj.* INTO v_job
  FROM public.background_jobs bj
  WHERE bj.status = 'pending'
    AND bj.next_run_at <= pg_catalog.clock_timestamp()
  ORDER BY bj.next_run_at ASC, bj.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.background_jobs
  SET status = 'running',
      attempt_count = v_job.attempt_count + 1,
      lock_token = p_lock_token,
      locked_at = pg_catalog.clock_timestamp(),
      started_at = coalesce(v_job.started_at, pg_catalog.clock_timestamp()),
      progress_percent = 5,
      progress_message = 'Görev işleyici tarafından başlatıldı',
      updated_at = pg_catalog.clock_timestamp()
  WHERE public.background_jobs.id = v_job.id;

  INSERT INTO public.background_job_events (job_id, lab_id, event_type, previous_status, new_status, attempt_number, message)
  VALUES (v_job.id, v_job.lab_id, 'started', 'pending', 'running', v_job.attempt_count + 1, 'Görev çalıştırılıyor');

  RETURN QUERY
  SELECT v_job.id, v_job.lab_id, v_job.created_by_user_id, v_job.job_type, v_job.payload,
         v_job.attempt_count + 1, v_job.max_attempts, v_job.timeout_ms;
END;
$$;

ALTER FUNCTION public.ops_claim_next_job(text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.ops_claim_next_job(text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.ops_claim_next_job(text) TO lims_app;

CREATE OR REPLACE FUNCTION public.ops_update_job_progress(
  p_job_id uuid,
  p_lock_token text,
  p_progress_percent integer,
  p_progress_message text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.background_jobs
  SET progress_percent = least(99, greatest(0, p_progress_percent)),
      progress_message = p_progress_message,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_job_id AND status = 'running' AND lock_token = p_lock_token;
END;
$$;

ALTER FUNCTION public.ops_update_job_progress(uuid, text, integer, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.ops_update_job_progress(uuid, text, integer, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.ops_update_job_progress(uuid, text, integer, text) TO lims_app;

CREATE OR REPLACE FUNCTION public.ops_complete_job(
  p_job_id uuid,
  p_lock_token text,
  p_result_summary jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_lab_id uuid;
  v_attempt integer;
BEGIN
  UPDATE public.background_jobs
  SET status = 'completed',
      progress_percent = 100,
      progress_message = 'Tamamlandı',
      result_summary = coalesce(p_result_summary, '{}'::jsonb),
      lock_token = NULL,
      completed_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_job_id AND status = 'running' AND lock_token = p_lock_token
  RETURNING lab_id, attempt_count INTO v_lab_id, v_attempt;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_LOCK_MISMATCH_OR_NOT_RUNNING' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.background_job_events (job_id, lab_id, event_type, previous_status, new_status, attempt_number, message)
  VALUES (p_job_id, v_lab_id, 'completed', 'running', 'completed', v_attempt, 'Görev başarıyla tamamlandı');
END;
$$;

ALTER FUNCTION public.ops_complete_job(uuid, text, jsonb) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.ops_complete_job(uuid, text, jsonb) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.ops_complete_job(uuid, text, jsonb) TO lims_app;

CREATE OR REPLACE FUNCTION public.ops_fail_job(
  p_job_id uuid,
  p_lock_token text,
  p_error_code text,
  p_error_message text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_job record;
  v_next_status text;
  v_event_type text;
BEGIN
  SELECT id, lab_id, attempt_count, max_attempts INTO v_job
  FROM public.background_jobs
  WHERE id = p_job_id AND status = 'running' AND lock_token = p_lock_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_LOCK_MISMATCH_OR_NOT_RUNNING' USING ERRCODE = '42501';
  END IF;

  IF v_job.attempt_count < v_job.max_attempts THEN
    v_next_status := 'pending';
    v_event_type := 'retry_scheduled';
    UPDATE public.background_jobs
    SET status = 'pending',
        lock_token = NULL,
        error_code = p_error_code,
        error_message = left(coalesce(p_error_message, 'Bilinmeyen hata'), 500),
        next_run_at = pg_catalog.clock_timestamp() + make_interval(secs => least(60, v_job.attempt_count * 2)),
        progress_message = 'Yeniden deneme planlandı',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_job_id;
  ELSE
    v_next_status := 'failed';
    v_event_type := 'failed';
    UPDATE public.background_jobs
    SET status = 'failed',
        lock_token = NULL,
        error_code = p_error_code,
        error_message = left(coalesce(p_error_message, 'Bilinmeyen hata'), 500),
        completed_at = pg_catalog.clock_timestamp(),
        progress_message = 'Maksimum deneme sayısına ulaşıldı',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_job_id;
  END IF;

  INSERT INTO public.background_job_events (job_id, lab_id, event_type, previous_status, new_status, attempt_number, message)
  VALUES (p_job_id, v_job.lab_id, v_event_type, 'running', v_next_status, v_job.attempt_count, left(coalesce(p_error_message, ''), 300));

  RETURN v_next_status;
END;
$$;

ALTER FUNCTION public.ops_fail_job(uuid, text, text, text) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.ops_fail_job(uuid, text, text, text) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.ops_fail_job(uuid, text, text, text) TO lims_app;

-- Recover stale running jobs on server restart so interrupted jobs never remain stuck or falsely completed
CREATE OR REPLACE FUNCTION public.ops_recover_stale_running_jobs(
  p_stale_after_seconds integer DEFAULT 0
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row record;
  v_count integer := 0;
  v_next_status text;
BEGIN
  FOR v_row IN
    SELECT id, lab_id, attempt_count, max_attempts
    FROM public.background_jobs
    WHERE status = 'running'
      AND (
        p_stale_after_seconds <= 0
        OR locked_at <= pg_catalog.clock_timestamp() - make_interval(secs => p_stale_after_seconds)
      )
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_row.attempt_count < v_row.max_attempts THEN
      v_next_status := 'pending';
      UPDATE public.background_jobs
      SET status = 'pending',
          lock_token = NULL,
          error_code = 'WORKER_RESTART_INTERRUPTED',
          error_message = 'Uygulama yeniden başlatıldığı için yarım kalan görev yeniden kuyruğa alındı.',
          next_run_at = pg_catalog.clock_timestamp(),
          updated_at = pg_catalog.clock_timestamp()
      WHERE id = v_row.id;
    ELSE
      v_next_status := 'failed';
      UPDATE public.background_jobs
      SET status = 'failed',
          lock_token = NULL,
          error_code = 'WORKER_RESTART_INTERRUPTED',
          error_message = 'Uygulama yeniden başlatıldığı için görev başarısız olarak işaretlendi.',
          completed_at = pg_catalog.clock_timestamp(),
          updated_at = pg_catalog.clock_timestamp()
      WHERE id = v_row.id;
    END IF;

    INSERT INTO public.background_job_events (job_id, lab_id, event_type, previous_status, new_status, attempt_number, message)
    VALUES (v_row.id, v_row.lab_id, 'recovered_stale', 'running', v_next_status, v_row.attempt_count, 'Yeniden başlatma sonrası yarım kalan görev kurtarıldı');

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

ALTER FUNCTION public.ops_recover_stale_running_jobs(integer) OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.ops_recover_stale_running_jobs(integer) FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.ops_recover_stale_running_jobs(integer) TO lims_app;


-- 8. Allow lims_app read-only metadata access to schema_migrations for readiness/diagnostics
GRANT SELECT (version, filename, checksum_sha256, applied_at) ON TABLE public.schema_migrations TO lims_app;

-- 9. SECURITY DEFINER cleanup for expired invitations (preserves zero direct DML on lab_invitations by lims_app)
CREATE OR REPLACE FUNCTION public.ops_cleanup_expired_invitations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.lab_invitations
  SET status = 'expired', updated_at = now()
  WHERE status = 'pending' AND expires_at <= pg_catalog.clock_timestamp();

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.ops_cleanup_expired_invitations() OWNER TO lims_owner;
REVOKE ALL ON FUNCTION public.ops_cleanup_expired_invitations() FROM PUBLIC, lims_app;
GRANT EXECUTE ON FUNCTION public.ops_cleanup_expired_invitations() TO lims_app;
