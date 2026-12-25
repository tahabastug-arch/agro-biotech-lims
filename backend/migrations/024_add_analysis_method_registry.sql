-- ============================================================================
-- Migration 024: Scientific Analysis Method Registry (Y21.5)
-- ============================================================================
-- Implements:
--   1. analysis_engines (engine & adapter catalog, e.g. r_worker_v1)
--   2. analysis_method_definitions (global lab_id IS NULL or lab-custom)
--   3. analysis_method_disciplines (M:N normalized method <-> discipline links)
--   4. analysis_method_versions (immutable versioned schemas & assumptions)
--   5. analysis_method_templates (named execution templates per method)
--   6. analysis_template_versions (immutable template defaults & engine dispatch)
--   7. Extends statistical_analyses & analysis_runs with versioned provenance
--      and backfills existing records without breaking Y9-Y21.4 compatibility.
--
-- Security:
--   - ENABLE + FORCE ROW LEVEL SECURITY on all new tables
--   - Zero TO PUBLIC policies; explicit lims_owner & lims_app policies
--   - Global catalog (lab_id IS NULL) is read-only for lims_app
--   - Version tables are append-only (immutable via trigger)
-- ============================================================================

-- 1. Analysis Engines
CREATE TABLE IF NOT EXISTS public.analysis_engines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engine_key text NOT NULL UNIQUE CHECK (engine_key ~ '^[a-z0-9_]{2,64}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 1 AND 120),
  engine_type text NOT NULL CHECK (engine_type IN ('r_script', 'python_script', 'wasm', 'native')),
  adapter_key text NOT NULL CHECK (adapter_key ~ '^[a-z0-9_]{2,64}$'),
  engine_version text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Analysis Method Definitions
CREATE TABLE IF NOT EXISTS public.analysis_method_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  method_key text NOT NULL CHECK (method_key ~ '^[a-z0-9_]{2,64}$'),
  method_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(method_name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  category text NOT NULL CHECK (
    category IN (
      'descriptive',
      'assumption_check',
      'comparative',
      'correlation',
      'pca',
      'regression',
      'survival',
      'custom'
    )
  ),
  module_key text NULL REFERENCES public.module_definitions(module_key) ON DELETE RESTRICT,
  is_system boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deprecated', 'archived')),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_analysis_method_defs_global_key
  ON public.analysis_method_definitions (method_key)
  WHERE lab_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_analysis_method_defs_lab_key
  ON public.analysis_method_definitions (lab_id, method_key)
  WHERE lab_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_analysis_method_defs_lab_status
  ON public.analysis_method_definitions (lab_id, status, category);

-- 3. Analysis Method <-> Discipline Normalized Mapping
CREATE TABLE IF NOT EXISTS public.analysis_method_disciplines (
  method_definition_id uuid NOT NULL REFERENCES public.analysis_method_definitions(id) ON DELETE RESTRICT,
  discipline_key text NOT NULL REFERENCES public.discipline_definitions(discipline_key) ON DELETE RESTRICT,
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (method_definition_id, discipline_key)
);

CREATE INDEX IF NOT EXISTS idx_analysis_method_disciplines_disc
  ON public.analysis_method_disciplines (discipline_key, lab_id);

-- 4. Immutable Analysis Method Versions
CREATE TABLE IF NOT EXISTS public.analysis_method_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  method_definition_id uuid NOT NULL REFERENCES public.analysis_method_definitions(id) ON DELETE RESTRICT,
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version >= 1),
  engine_key text NOT NULL REFERENCES public.analysis_engines(engine_key) ON DELETE RESTRICT,
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  parameter_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  compatibility_requirements jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deprecated', 'archived')),
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (method_definition_id, version)
);

CREATE INDEX IF NOT EXISTS idx_analysis_method_versions_def
  ON public.analysis_method_versions (method_definition_id, version DESC);

-- 5. Analysis Method Templates
CREATE TABLE IF NOT EXISTS public.analysis_method_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  method_definition_id uuid NOT NULL REFERENCES public.analysis_method_definitions(id) ON DELETE RESTRICT,
  template_key text NOT NULL CHECK (template_key ~ '^[a-z0-9_]{2,64}$'),
  display_name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  module_key text NULL REFERENCES public.module_definitions(module_key) ON DELETE RESTRICT,
  is_default boolean NOT NULL DEFAULT false,
  is_system boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_analysis_templates_global_key
  ON public.analysis_method_templates (method_definition_id, template_key)
  WHERE lab_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_analysis_templates_lab_key
  ON public.analysis_method_templates (lab_id, method_definition_id, template_key)
  WHERE lab_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_analysis_templates_method
  ON public.analysis_method_templates (method_definition_id, status);

-- 6. Immutable Analysis Template Versions
CREATE TABLE IF NOT EXISTS public.analysis_template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.analysis_method_templates(id) ON DELETE RESTRICT,
  lab_id uuid NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version >= 1),
  method_version_id uuid NOT NULL REFERENCES public.analysis_method_versions(id) ON DELETE RESTRICT,
  engine_key text NOT NULL REFERENCES public.analysis_engines(engine_key) ON DELETE RESTRICT,
  r_script_method_key text NULL CHECK (
    r_script_method_key IS NULL OR r_script_method_key ~ '^[a-z0-9_]{2,64}$'
  ),
  default_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  input_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_expectations jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version)
);

CREATE INDEX IF NOT EXISTS idx_analysis_template_versions_tpl
  ON public.analysis_template_versions (template_id, version DESC);

-- ============================================================================
-- 7. Immutability & Integrity Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_guard_analysis_registry_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Analysis registry version records are immutable and cannot be modified or deleted.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_analysis_method_versions_immutable ON public.analysis_method_versions;
CREATE TRIGGER trg_guard_analysis_method_versions_immutable
  BEFORE UPDATE OR DELETE ON public.analysis_method_versions
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_analysis_registry_immutability();

DROP TRIGGER IF EXISTS trg_guard_analysis_template_versions_immutable ON public.analysis_template_versions;
CREATE TRIGGER trg_guard_analysis_template_versions_immutable
  BEFORE UPDATE OR DELETE ON public.analysis_template_versions
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_analysis_registry_immutability();

CREATE OR REPLACE FUNCTION public.fn_touch_analysis_registry_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_analysis_engines_updated_at ON public.analysis_engines;
CREATE TRIGGER trg_touch_analysis_engines_updated_at
  BEFORE UPDATE ON public.analysis_engines
  FOR EACH ROW EXECUTE FUNCTION public.fn_touch_analysis_registry_updated_at();

DROP TRIGGER IF EXISTS trg_touch_analysis_method_defs_updated_at ON public.analysis_method_definitions;
CREATE TRIGGER trg_touch_analysis_method_defs_updated_at
  BEFORE UPDATE ON public.analysis_method_definitions
  FOR EACH ROW EXECUTE FUNCTION public.fn_touch_analysis_registry_updated_at();

DROP TRIGGER IF EXISTS trg_touch_analysis_templates_updated_at ON public.analysis_method_templates;
CREATE TRIGGER trg_touch_analysis_templates_updated_at
  BEFORE UPDATE ON public.analysis_method_templates
  FOR EACH ROW EXECUTE FUNCTION public.fn_touch_analysis_registry_updated_at();

-- ============================================================================
-- 8. Row Level Security & Least-Privilege Grants (Zero TO PUBLIC)
-- ============================================================================

ALTER TABLE public.analysis_engines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_engines FORCE ROW LEVEL SECURITY;

ALTER TABLE public.analysis_method_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_method_definitions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.analysis_method_disciplines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_method_disciplines FORCE ROW LEVEL SECURITY;

ALTER TABLE public.analysis_method_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_method_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.analysis_method_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_method_templates FORCE ROW LEVEL SECURITY;

ALTER TABLE public.analysis_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_template_versions FORCE ROW LEVEL SECURITY;

-- Owner full access policies
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'analysis_engines',
    'analysis_method_definitions',
    'analysis_method_disciplines',
    'analysis_method_versions',
    'analysis_method_templates',
    'analysis_template_versions'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS owner_all_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY owner_all_policy ON public.%I FOR ALL TO lims_owner USING (true) WITH CHECK (true)',
      tbl
    );
  END LOOP;
END $$;

-- analysis_engines: lims_app read-only
DROP POLICY IF EXISTS app_select_policy ON public.analysis_engines;
CREATE POLICY app_select_policy ON public.analysis_engines
  FOR SELECT TO lims_app
  USING (true);

-- analysis_method_definitions: lims_app reads global + active lab, writes ONLY active lab
DROP POLICY IF EXISTS app_select_policy ON public.analysis_method_definitions;
CREATE POLICY app_select_policy ON public.analysis_method_definitions
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_insert_policy ON public.analysis_method_definitions;
CREATE POLICY app_insert_policy ON public.analysis_method_definitions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_update_policy ON public.analysis_method_definitions;
CREATE POLICY app_update_policy ON public.analysis_method_definitions
  FOR UPDATE TO lims_app
  USING (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id())
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

-- analysis_method_disciplines: lims_app reads global + active lab, writes ONLY active lab
DROP POLICY IF EXISTS app_select_policy ON public.analysis_method_disciplines;
CREATE POLICY app_select_policy ON public.analysis_method_disciplines
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_insert_policy ON public.analysis_method_disciplines;
CREATE POLICY app_insert_policy ON public.analysis_method_disciplines
  FOR INSERT TO lims_app
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_delete_policy ON public.analysis_method_disciplines;
CREATE POLICY app_delete_policy ON public.analysis_method_disciplines
  FOR DELETE TO lims_app
  USING (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

-- analysis_method_versions: lims_app reads global + active lab, inserts ONLY active lab
DROP POLICY IF EXISTS app_select_policy ON public.analysis_method_versions;
CREATE POLICY app_select_policy ON public.analysis_method_versions
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_insert_policy ON public.analysis_method_versions;
CREATE POLICY app_insert_policy ON public.analysis_method_versions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

-- analysis_method_templates: lims_app reads global + active lab, writes ONLY active lab
DROP POLICY IF EXISTS app_select_policy ON public.analysis_method_templates;
CREATE POLICY app_select_policy ON public.analysis_method_templates
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_insert_policy ON public.analysis_method_templates;
CREATE POLICY app_insert_policy ON public.analysis_method_templates
  FOR INSERT TO lims_app
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_update_policy ON public.analysis_method_templates;
CREATE POLICY app_update_policy ON public.analysis_method_templates
  FOR UPDATE TO lims_app
  USING (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id())
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

-- analysis_template_versions: lims_app reads global + active lab, inserts ONLY active lab
DROP POLICY IF EXISTS app_select_policy ON public.analysis_template_versions;
CREATE POLICY app_select_policy ON public.analysis_template_versions
  FOR SELECT TO lims_app
  USING (lab_id IS NULL OR lab_id = public.app_current_lab_id());

DROP POLICY IF EXISTS app_insert_policy ON public.analysis_template_versions;
CREATE POLICY app_insert_policy ON public.analysis_template_versions
  FOR INSERT TO lims_app
  WITH CHECK (lab_id IS NOT NULL AND lab_id = public.app_current_lab_id());

GRANT SELECT ON public.analysis_engines TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.analysis_method_definitions TO lims_app;
GRANT SELECT, INSERT, DELETE ON public.analysis_method_disciplines TO lims_app;
GRANT SELECT, INSERT ON public.analysis_method_versions TO lims_app;
GRANT SELECT, INSERT, UPDATE ON public.analysis_method_templates TO lims_app;
GRANT SELECT, INSERT ON public.analysis_template_versions TO lims_app;

-- ============================================================================
-- 9. Extend statistical_analyses & analysis_runs for Versioned Registry Provenance
-- ============================================================================

ALTER TABLE public.statistical_analyses
  DROP CONSTRAINT IF EXISTS statistical_analyses_analysis_method_check;

ALTER TABLE public.statistical_analyses
  DROP CONSTRAINT IF EXISTS statistical_analyses_analysis_category_check;

ALTER TABLE public.statistical_analyses
  ADD CONSTRAINT statistical_analyses_analysis_category_check CHECK (
    analysis_category IN (
      'descriptive',
      'assumption_check',
      'comparative',
      'correlation',
      'pca',
      'regression',
      'survival',
      'custom'
    )
  );

ALTER TABLE public.statistical_analyses
  ADD COLUMN IF NOT EXISTS method_definition_id uuid NULL REFERENCES public.analysis_method_definitions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS method_version_id uuid NULL REFERENCES public.analysis_method_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS method_version integer NULL,
  ADD COLUMN IF NOT EXISTS template_id uuid NULL REFERENCES public.analysis_method_templates(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS template_version_id uuid NULL REFERENCES public.analysis_template_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS template_version integer NULL,
  ADD COLUMN IF NOT EXISTS engine_key text NULL REFERENCES public.analysis_engines(engine_key) ON DELETE RESTRICT;

ALTER TABLE public.analysis_runs
  ADD COLUMN IF NOT EXISTS method_version_id uuid NULL REFERENCES public.analysis_method_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS method_version integer NULL,
  ADD COLUMN IF NOT EXISTS template_version_id uuid NULL REFERENCES public.analysis_template_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS template_version integer NULL,
  ADD COLUMN IF NOT EXISTS engine_key text NULL,
  ADD COLUMN IF NOT EXISTS engine_version text NULL;

-- ============================================================================
-- 10. Seed Engine + All 14 Existing Scientific Methods, Versions & Templates
-- ============================================================================

INSERT INTO public.analysis_engines (
  engine_key, display_name, engine_type, adapter_key, engine_version, capabilities, is_active, is_system
) VALUES (
  'r_worker_v1',
  'İzole R İstatistik Motoru (Rscript Worker v1)',
  'r_script',
  'isolated_r_worker',
  '1.0.0',
  '{"allowlistedScriptOnly": true, "arbitraryCodeExecution": false, "maxTimeoutMs": 120000, "plotFormats": ["png"], "packages": ["stats", "car", "rstatix", "FactoMineR", "factoextra", "ggplot2"]}'::jsonb,
  true,
  true
)
ON CONFLICT (engine_key) DO NOTHING;

DO $$
DECLARE
  rec record;
  v_method_id uuid;
  v_method_ver_id uuid;
  v_tpl_id uuid;
  v_tpl_ver_id uuid;
  v_disc text;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      (
        'descriptive_stats',
        'Tanımlayıcı İstatistikler',
        'Seçili sayısal değişkenler için n, ortalama, standart sapma, standart hata, medyan, IQR, min ve maks değerlerini hesaplar; kutu grafiği üretir.',
        'descriptive',
        '{"dependentVariable":{"required":false,"type":"numeric"},"selectedVariables":{"required":false,"minCount":1,"type":"numeric"},"groupingFactors":{"required":false,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","rcbd","factorial","one_factor","two_factor","observational"],"missingDataPolicies":["exclude_listwise","exclude_pairwise","flag_only"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise","exclude_pairwise","flag_only"]}]}'::jsonb,
        '{"tables":["descriptive_table"],"plots":["boxplot"],"summaryMetrics":["observationCount","variableCount"]}'::jsonb,
        '{"assumptions":["En az bir sayısal değişken veya bağımlı değişken gerektirir."],"minSampleSize":1}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":false}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'assumption_suite',
        'Varsayım Kontrolleri (Normallik & Varyans)',
        'Grup bazlı Shapiro-Wilk normallik testi ile Levene (ortalama ve medyan merkezli) varyans homojenliği testlerini çalıştırır ve uygun test önerisi üretir.',
        'assumption_check',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","rcbd","one_factor"],"missingDataPolicies":["exclude_listwise","exclude_pairwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise","exclude_pairwise"]}]}'::jsonb,
        '{"tables":["shapiro_table","levene_table"],"plots":["qq_plot","residual_plot"],"assumptionResults":true,"recommendedMethod":true}'::jsonb,
        '{"assumptions":["Bağımlı değişken sayısal olmalıdır.","En az 2 grup bulunmalı ve her grupta Shapiro-Wilk için >= 3 gözlem olmalıdır."],"minGroupCount":2,"minPerGroup":3}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"minGroupCount":2}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'one_way_anova',
        'Tek Yönlü ANOVA',
        'Tek faktörlü deneylerde 2 veya daha fazla grup ortalaması arasındaki farkı parametrik F-testi ve kısmi eta-kare (eta2) etki büyüklüğü ile test eder.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","rcbd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise"]}]}'::jsonb,
        '{"tables":["anova_table","effect_size"],"plots":["group_boxplot"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Parametrik test: grup içi normallik (Shapiro-Wilk) ve varyans homojenliği (Levene) varsayar.","Varyans homojenliği sağlanmazsa Welch ANOVA tercih edilmelidir."],"minGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":true}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'two_way_anova',
        'İki Yönlü ANOVA',
        'İki gruplama faktörünün ana etkilerini ve faktörler arası etkileşimi (Faktör A x Faktör B) parametrik ANOVA ile değerlendirir.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":2,"maxCount":2,"type":"categorical"},"supportedDesigns":["factorial","two_factor","rcbd"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise"]}]}'::jsonb,
        '{"tables":["anova_table","effect_size"],"plots":["interaction_plot"]}'::jsonb,
        '{"assumptions":["İki ayrı kategorik faktör gerektirir.","Artıkların normal dağılımı ve varyans homojenliği varsayılır."],"minGroupCount":2,"requiredGroupingFactors":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"minGroupingFactors":2,"parametric":true}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'welch_anova',
        'Welch ANOVA',
        'Varyans homojenliği varsayımının ihlal edildiği durumlarda grup ortalamalarını Welch düzeltmeli F-testi ile karşılaştırır.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["welch_table"],"plots":["group_boxplot"]}'::jsonb,
        '{"assumptions":["Grup içi yaklaşık normallik varsayar, ancak eşit varyans gerektirmez."],"minGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":true,"equalVarianceRequired":false}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'tukey_hsd',
        'Tukey HSD Çoklu Karşılaştırma',
        'Parametrik ANOVA sonrasında tüm grup çiftleri arasında aile-içi hata oranını kontrol ederek ikili ortalama karşılaştırmaları yapar.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"multipleComparisonAdjustment","label":"Çoklu Karşılaştırma Düzeltmesi","type":"enum","default":"tukey","options":["tukey"]}]}'::jsonb,
        '{"tables":["posthoc_table"],"plots":["tukey_ci_plot"]}'::jsonb,
        '{"assumptions":["Parametrik post-hoc testtir; normallik ve eşit varyans varsayar."],"minGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":true,"isPostHoc":true}'::jsonb,
        '{"confidenceLevel":0.95,"multipleComparisonAdjustment":"tukey"}'::jsonb
      ),
      (
        'games_howell',
        'Games–Howell Çoklu Karşılaştırma',
        'Eşit varyans varsayımının sağlanmadığı gruplarda Welch ANOVA sonrası ikili çoklu karşılaştırma uygular.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["posthoc_table"],"plots":["group_boxplot"]}'::jsonb,
        '{"assumptions":["Eşit varyans veya eşit örneklem büyüklüğü gerektirmez."],"minGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":true,"equalVarianceRequired":false,"isPostHoc":true}'::jsonb,
        '{"confidenceLevel":0.95}'::jsonb
      ),
      (
        'kruskal_wallis',
        'Kruskal–Wallis Testi',
        'Normallik varsayımının sağlanmadığı >= 2 bağımsız grupta sıra toplamları üzerinden parametrik olmayan grup karşılaştırması ve eta2(H) etki büyüklüğü hesaplar.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["kruskal_table","effect_size"],"plots":["group_boxplot"]}'::jsonb,
        '{"assumptions":["Parametrik olmayan sıra tabanlı testtir; normallik gerektirmez.","Gözlemlerin bağımsızlığı ve benzer dağılım şekli varsayılır."],"minGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":false}'::jsonb,
        '{"confidenceLevel":0.95}'::jsonb
      ),
      (
        'dunn_test',
        'Dunn Çoklu Karşılaştırma',
        'Kruskal-Wallis testi sonrasında Holm, Bonferroni veya Benjamini-Hochberg p-değeri düzeltmesi ile parametrik olmayan ikili karşılaştırmalar yapar.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"multipleComparisonAdjustment","label":"Çoklu Karşılaştırma Düzeltmesi","type":"enum","default":"holm","options":["holm","bonferroni","bh","none"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["posthoc_table"],"plots":["group_boxplot"]}'::jsonb,
        '{"assumptions":["Parametrik olmayan post-hoc testtir; sıra tabanlıdır."],"minGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":false,"isPostHoc":true}'::jsonb,
        '{"multipleComparisonAdjustment":"holm","confidenceLevel":0.95}'::jsonb
      ),
      (
        'mann_whitney_u',
        'Mann–Whitney U Testi (Bağımsız 2 Grup)',
        'Tam olarak 2 bağımsız grup arasında medyan/sıra dağılımı farkını Wilcoxon rank-sum (Mann-Whitney U) testi ile değerlendirir.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"exactGroupCount":2,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["test_table"],"plots":["group_boxplot"]}'::jsonb,
        '{"assumptions":["Parametrik olmayan bağımsız 2 grup testidir.","Gruplama faktöründe tam olarak 2 grup bulunmalıdır."],"exactGroupCount":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"exactGroupCount":2,"parametric":false}'::jsonb,
        '{"confidenceLevel":0.95}'::jsonb
      ),
      (
        'wilcoxon_signed_rank',
        'Wilcoxon İşaretli Sıra Testi (İlişkili)',
        'İlişkili/eşleştirilmiş iki koşul (ör. öncesi-sonrası) arasındaki farkları parametrik olmayan Wilcoxon signed-rank testi ile analiz eder.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"exactGroupCount":2,"type":"categorical"},"requiresPaired":true,"supportedDesigns":["one_factor","rcbd"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"isPaired","label":"Eşleştirilmiş / İlişkili Ölçüm","type":"boolean","default":true},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["test_table"],"plots":["paired_plot"]}'::jsonb,
        '{"assumptions":["Parametrik olmayan ilişkili 2 koşul testidir.","Eşleştirilmiş gözlem sayısı her iki koşulda eşit olmalıdır."],"exactGroupCount":2,"requiresPaired":true}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"exactGroupCount":2,"requiresPaired":true,"parametric":false}'::jsonb,
        '{"isPaired":true,"confidenceLevel":0.95}'::jsonb
      ),
      (
        'pearson_correlation',
        'Pearson Korelasyonu',
        'En az iki sayısal değişken arasındaki doğrusal ilişkiyi Pearson r katsayısı, p-değeri matrisi ve ısı haritası ile hesaplar.',
        'correlation',
        '{"selectedVariables":{"required":true,"minCount":2,"type":"numeric"},"supportedDesigns":["observational","crd"],"missingDataPolicies":["exclude_listwise","exclude_pairwise"]}'::jsonb,
        '{"fields":[{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_pairwise","options":["exclude_listwise","exclude_pairwise"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["correlation_matrix","p_value_matrix"],"plots":["correlation_heatmap"]}'::jsonb,
        '{"assumptions":["En az 2 sayısal değişken gerektirir.","Doğrusal ilişki ve iki değişkenli normallik varsayar."],"minNumericVars":2}'::jsonb,
        '{"requiresNumericVariable":true,"minNumericVars":2,"requiresGroupVariable":false,"parametric":true}'::jsonb,
        '{"missingDataPolicy":"exclude_pairwise","confidenceLevel":0.95}'::jsonb
      ),
      (
        'spearman_correlation',
        'Spearman Korelasyonu',
        'En az iki sayısal değişken arasındaki monotonik ilişkiyi parametrik olmayan Spearman rho sıra korelasyonu ile hesaplar.',
        'correlation',
        '{"selectedVariables":{"required":true,"minCount":2,"type":"numeric"},"supportedDesigns":["observational","crd"],"missingDataPolicies":["exclude_listwise","exclude_pairwise"]}'::jsonb,
        '{"fields":[{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_pairwise","options":["exclude_listwise","exclude_pairwise"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["correlation_matrix","p_value_matrix"],"plots":["correlation_heatmap"]}'::jsonb,
        '{"assumptions":["En az 2 sayısal değişken gerektirir.","Doğrusallık veya normallik varsaymaz; monotonik ilişkiyi ölçer."],"minNumericVars":2}'::jsonb,
        '{"requiresNumericVariable":true,"minNumericVars":2,"requiresGroupVariable":false,"parametric":false}'::jsonb,
        '{"missingDataPolicy":"exclude_pairwise","confidenceLevel":0.95}'::jsonb
      ),
      (
        'pca',
        'Temel Bileşenler Analizi (PCA)',
        'Çok değişkenli sayısal veri setinde boyut indirgeme yapar; özdeğerler, açıklanan varyans yüzdeleri, değişken yükleri, scree plot ve biplot üretir.',
        'pca',
        '{"selectedVariables":{"required":true,"minCount":2,"type":"numeric"},"groupingFactors":{"required":false,"maxCount":1,"type":"categorical"},"supportedDesigns":["observational","crd","factorial"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"pcaCenter","label":"Veriyi Merkezle (Center)","type":"boolean","default":true},{"key":"pcaScale","label":"Birim Varyansa Ölçekle (Scale)","type":"boolean","default":true},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise"]}]}'::jsonb,
        '{"tables":["eigenvalues","loadings"],"plots":["scree_plot","biplot"]}'::jsonb,
        '{"assumptions":["En az 2 sayısal değişken gerektirir.","Eksik gözlemler listwise olarak dışlanır; sıfır varyanslı sabit sütunlar PCA dışı bırakılır."],"minNumericVars":2}'::jsonb,
        '{"requiresNumericVariable":true,"minNumericVars":2,"requiresGroupVariable":false}'::jsonb,
        '{"pcaCenter":true,"pcaScale":true,"missingDataPolicy":"exclude_listwise"}'::jsonb
      )
    ) AS t(
      method_key,
      method_name,
      description,
      category,
      input_schema,
      parameter_schema,
      output_schema,
      validation_rules,
      compatibility_requirements,
      default_parameters
    )
  LOOP
    INSERT INTO public.analysis_method_definitions (
      lab_id, method_key, method_name, description, category, module_key, is_system, status, current_version
    ) VALUES (
      NULL, rec.method_key, rec.method_name, rec.description, rec.category, NULL, true, 'active', 1
    )
    ON CONFLICT (method_key) WHERE lab_id IS NULL DO NOTHING;

    SELECT id INTO v_method_id
    FROM public.analysis_method_definitions
    WHERE lab_id IS NULL AND method_key = rec.method_key;

    INSERT INTO public.analysis_method_versions (
      method_definition_id, lab_id, version, engine_key,
      input_schema, parameter_schema, output_schema, validation_rules, compatibility_requirements, status
    ) VALUES (
      v_method_id, NULL, 1, 'r_worker_v1',
      rec.input_schema, rec.parameter_schema, rec.output_schema, rec.validation_rules, rec.compatibility_requirements, 'active'
    )
    ON CONFLICT (method_definition_id, version) DO NOTHING;

    SELECT id INTO v_method_ver_id
    FROM public.analysis_method_versions
    WHERE method_definition_id = v_method_id AND version = 1;

    INSERT INTO public.analysis_method_templates (
      lab_id, method_definition_id, template_key, display_name, description, module_key, is_default, is_system, status, current_version
    ) VALUES (
      NULL, v_method_id, 'standard_v1', rec.method_name || ' — Standart Şablon',
      'Sistem tarafından sağlanan doğrulanmış standart analiz şablonu.', NULL, true, true, 'active', 1
    )
    ON CONFLICT (method_definition_id, template_key) WHERE lab_id IS NULL DO NOTHING;

    SELECT id INTO v_tpl_id
    FROM public.analysis_method_templates
    WHERE lab_id IS NULL AND method_definition_id = v_method_id AND template_key = 'standard_v1';

    INSERT INTO public.analysis_template_versions (
      template_id, lab_id, version, method_version_id, engine_key, r_script_method_key,
      default_parameters, status
    ) VALUES (
      v_tpl_id, NULL, 1, v_method_ver_id, 'r_worker_v1', rec.method_key,
      rec.default_parameters, 'active'
    )
    ON CONFLICT (template_id, version) DO NOTHING;

    SELECT id INTO v_tpl_ver_id
    FROM public.analysis_template_versions
    WHERE template_id = v_tpl_id AND version = 1;

    -- Associate global statistical methods with core scientific disciplines
    FOREACH v_disc IN ARRAY ARRAY[
      'plant_biotech',
      'plant_tissue_culture',
      'plant_breeding',
      'molecular_biology',
      'microbiology',
      'biochemistry',
      'analytical_chemistry',
      'entomology',
      'plant_pathology',
      'soil_science',
      'environmental_science',
      'food_science',
      'veterinary_biomed',
      'materials_physics'
    ]
    LOOP
      INSERT INTO public.analysis_method_disciplines (method_definition_id, discipline_key, lab_id)
      SELECT v_method_id, d.discipline_key, NULL
      FROM public.discipline_definitions d
      WHERE d.discipline_key = v_disc
      ON CONFLICT (method_definition_id, discipline_key) DO NOTHING;
    END LOOP;
  END LOOP;
END $$;

-- Backfill existing statistical_analyses & analysis_runs to link to v1 registry records
UPDATE public.statistical_analyses sa
SET
  method_definition_id = amd.id,
  method_version_id = amv.id,
  method_version = amv.version,
  template_id = amt.id,
  template_version_id = atv.id,
  template_version = atv.version,
  engine_key = amv.engine_key
FROM public.analysis_method_definitions amd
JOIN public.analysis_method_versions amv
  ON amv.method_definition_id = amd.id AND amv.version = 1
JOIN public.analysis_method_templates amt
  ON amt.method_definition_id = amd.id AND amt.lab_id IS NULL AND amt.is_default = true
JOIN public.analysis_template_versions atv
  ON atv.template_id = amt.id AND atv.version = 1
WHERE amd.lab_id IS NULL
  AND amd.method_key = sa.analysis_method
  AND sa.method_definition_id IS NULL;

UPDATE public.analysis_runs ar
SET
  method_version_id = COALESCE(sa.method_version_id, amv.id),
  method_version = COALESCE(sa.method_version, amv.version),
  template_version_id = COALESCE(sa.template_version_id, atv.id),
  template_version = COALESCE(sa.template_version, atv.version),
  engine_key = COALESCE(sa.engine_key, amv.engine_key),
  engine_version = ae.engine_version
FROM public.statistical_analyses sa
JOIN public.analysis_method_definitions amd
  ON amd.lab_id IS NULL AND amd.method_key = sa.analysis_method
JOIN public.analysis_method_versions amv
  ON amv.method_definition_id = amd.id AND amv.version = 1
JOIN public.analysis_method_templates amt
  ON amt.method_definition_id = amd.id AND amt.lab_id IS NULL AND amt.is_default = true
JOIN public.analysis_template_versions atv
  ON atv.template_id = amt.id AND atv.version = 1
JOIN public.analysis_engines ae
  ON ae.engine_key = amv.engine_key
WHERE ar.analysis_id = sa.id
  AND ar.method_version_id IS NULL;
