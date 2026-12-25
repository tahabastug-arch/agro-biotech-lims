-- ============================================================================
-- Migration 031: Deprecate Embedded R 4.3.3 Runtime & 25 Statistical Methods
-- ============================================================================
-- Forward-only cleanup for Phase 1 (Option A):
--   - Preserves all existing tables, foreign keys (quality_events,
--     workflow_provenance_snapshots), FORCE ROW LEVEL SECURITY policies,
--     immutability triggers, and historical analysis/artifact records so
--     pg_dump/pg_restore and read_only_export remain 100% compatible.
--   - Marks the embedded R engine (r_worker_v1) inactive.
--   - Marks all R-backed analysis_method_definitions as 'deprecated'.
--   - Marks all R-backed analysis_method_templates as 'archived'.
--   - Does NOT mutate immutable version tables (analysis_method_versions,
--     analysis_template_versions) so immutability triggers remain intact.
-- ============================================================================

UPDATE public.analysis_engines
SET
  is_active = false,
  updated_at = now()
WHERE engine_key = 'r_worker_v1'
  AND is_active = true;

UPDATE public.analysis_method_definitions
SET
  status = 'deprecated',
  updated_at = now()
WHERE status = 'active'
  AND id IN (
    SELECT DISTINCT method_definition_id
    FROM public.analysis_method_versions
    WHERE engine_key = 'r_worker_v1'
  );

UPDATE public.analysis_method_templates
SET
  status = 'archived',
  archived_at = coalesce(archived_at, now()),
  updated_at = now()
WHERE status = 'active'
  AND id IN (
    SELECT DISTINCT template_id
    FROM public.analysis_template_versions
    WHERE engine_key = 'r_worker_v1'
  );

COMMENT ON TABLE public.statistical_analyses IS
  'Historical statistical analysis records retained read-only for provenance, QMS foreign keys, and read_only_export compatibility after embedded R 4.3.3 removal (Migration 031).';
