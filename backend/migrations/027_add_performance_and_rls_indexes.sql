-- ============================================================================
-- Migration: 027_add_performance_and_rls_indexes.sql
-- Purpose: Add composite and partial B-tree indexes for high-volume
--          multi-lab RLS filtering, default list sorting, diagnostics,
--          and operational log escalation without altering 001..026 history.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_experiments_lab_created_at
  ON public.experiments (lab_id, created_at DESC, experiment_code ASC);

CREATE INDEX IF NOT EXISTS idx_scientific_datasets_lab_created_at
  ON public.scientific_datasets (lab_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_statistical_analyses_lab_created_at
  ON public.statistical_analyses (lab_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON public.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_lab_entity_created
  ON public.audit_logs (lab_id, entity_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_lab_actor_created
  ON public.audit_logs (lab_id, actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_background_job_events_lab_created
  ON public.background_job_events (lab_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_analysis_runs_completed_created
  ON public.analysis_runs (created_at DESC)
  WHERE status = 'completed' AND duration_ms IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_background_jobs_completed_at
  ON public.background_jobs (completed_at DESC)
  WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_background_jobs_failed_updated_at
  ON public.background_jobs (updated_at DESC)
  WHERE status = 'failed';

CREATE INDEX IF NOT EXISTS idx_system_logs_error_escalation
  ON public.system_logs (module, action, created_at DESC)
  WHERE level IN ('error', 'fatal');
