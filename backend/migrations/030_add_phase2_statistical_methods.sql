-- ============================================================================
-- Migration 030: Phase 2 Statistical Methods (ANCOVA, Split-Plot, GLM) &
--                Persistent Method Parameters Infrastructure
-- ============================================================================
-- Implements:
--   1. Adds `method_parameters jsonb NOT NULL DEFAULT '{}'::jsonb` to
--      `public.analysis_configurations` for persistent per-method configuration
--      (covariate, main/sub plot factors, GLM family/link/interaction, ssType).
--   2. Extends `experimental_design` CHECK constraint with `'split_plot'`.
--   3. Adds immutable v2 schema & template version for `two_way_anova` to
--      formally declare `ssType` without mutating immutable v1 rows.
--   4. Seeds 3 new global advanced methods (`lab_id IS NULL`, `r_worker_v1`):
--        - ancova
--        - split_plot_anova
--        - glm_analysis
--
-- Security & Compatibility:
--   - Does NOT modify migrations 001–029 or any existing immutable version rows.
--   - Preserves all RLS policies and least-privilege grants.
-- ============================================================================

ALTER TABLE public.analysis_configurations
  ADD COLUMN IF NOT EXISTS method_parameters jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.analysis_configurations
  DROP CONSTRAINT IF EXISTS analysis_configurations_experimental_design_check;

ALTER TABLE public.analysis_configurations
  ADD CONSTRAINT analysis_configurations_experimental_design_check CHECK (
    experimental_design IN (
      'crd',
      'rcbd',
      'factorial',
      'split_plot',
      'one_factor',
      'two_factor',
      'observational'
    )
  );

-- Add immutable v2 for two_way_anova (adds formal ssType parameter schema)
DO $$
DECLARE
  v_tw_id uuid;
  v_tw_v2_id uuid;
  v_tw_tpl_id uuid;
BEGIN
  SELECT id INTO v_tw_id
  FROM public.analysis_method_definitions
  WHERE lab_id IS NULL AND method_key = 'two_way_anova';

  IF v_tw_id IS NOT NULL THEN
    INSERT INTO public.analysis_method_versions (
      method_definition_id, lab_id, version, engine_key,
      input_schema, parameter_schema, output_schema, validation_rules, compatibility_requirements, status
    ) VALUES (
      v_tw_id,
      NULL,
      2,
      'r_worker_v1',
      '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":2,"maxCount":2,"type":"categorical"},"blockVariable":{"required":false,"type":"categorical"},"supportedDesigns":["factorial","two_factor","rcbd"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
      '{"fields":[{"key":"ssType","label":"Kareler Toplamı Tipi (SS)","type":"enum","default":"type3","options":["type3","type2","type1"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise"]}]}'::jsonb,
      '{"tables":["anovaTable","postHoc"],"plots":["two_way_interaction","qq_plot","residuals_plot"],"assumptionResults":true}'::jsonb,
      '{"assumptions":["İki ayrı kategorik faktör gerektirir.","Dengesiz hücrelerde varsayılan olarak Type III SS (contr.sum) kullanılır.","Model artıkları üzerinde Shapiro-Wilk ve varyans homojenliği denetlenir."],"minGroupCount":2,"requiredGroupingFactors":2}'::jsonb,
      '{"requiresNumericVariable":true,"requiresGroupVariable":true,"minGroupingFactors":2,"parametric":true}'::jsonb,
      'active'
    )
    ON CONFLICT (method_definition_id, version) DO NOTHING;

    SELECT id INTO v_tw_v2_id
    FROM public.analysis_method_versions
    WHERE method_definition_id = v_tw_id AND version = 2;

    UPDATE public.analysis_method_definitions
    SET current_version = GREATEST(current_version, 2)
    WHERE id = v_tw_id;

    SELECT id INTO v_tw_tpl_id
    FROM public.analysis_method_templates
    WHERE lab_id IS NULL AND method_definition_id = v_tw_id AND template_key = 'standard_v1';

    IF v_tw_tpl_id IS NOT NULL AND v_tw_v2_id IS NOT NULL THEN
      INSERT INTO public.analysis_template_versions (
        template_id, lab_id, version, method_version_id, engine_key, r_script_method_key,
        default_parameters, status
      ) VALUES (
        v_tw_tpl_id, NULL, 2, v_tw_v2_id, 'r_worker_v1', 'two_way_anova',
        '{"ssType":"type3","confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb,
        'active'
      )
      ON CONFLICT (template_id, version) DO NOTHING;

      UPDATE public.analysis_method_templates
      SET current_version = GREATEST(current_version, 2)
      WHERE id = v_tw_tpl_id;
    END IF;
  END IF;
END $$;

-- Seed 3 new global Phase 2 advanced statistical methods
DO $$
DECLARE
  rec record;
  v_method_id uuid;
  v_method_ver_id uuid;
  v_tpl_id uuid;
  v_disc text;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      (
        'ancova',
        'Kovaryans Analizi (ANCOVA)',
        'Sürekli bir kovaryat değişkenin etkisini kontrol ederek grup ortalamalarını (opsiyonel RCBD bloğu ile) Tip II/III SS, regresyon eğimi homojenliği testi, model artıkları denetimi ve kovaryat-düzeltilmiş grup ortalamaları (EMM) ile karşılaştırır.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"type":"categorical"},"covariateVariable":{"required":true,"type":"numeric"},"blockVariable":{"required":false,"type":"categorical"},"supportedDesigns":["crd","rcbd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"covariateVariable","label":"Sürekli Kovaryat Değişkeni","type":"string"},{"key":"ssType","label":"Kareler Toplamı Tipi (SS)","type":"enum","default":"type3","options":["type3","type2"]},{"key":"multipleComparisonAdjustment","label":"Çiftli Karşılaştırma Düzeltmesi","type":"enum","default":"holm","options":["holm","bonferroni","bh","none"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["anovaTable","slopeHomogeneity","adjustedMeans","postHoc"],"plots":["ancova_slopes","qq_plot","residuals_plot"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Bağımlı değişken ve kovaryat sayısal, gruplandırma faktörü kategorik olmalıdır.","Regresyon eğimlerinin homojenliği (grup x kovaryat etkileşimi) zorunlu olarak test edilir.","Artık normalliği (Shapiro-Wilk) ve varyans homojenliği (Levene / Brown-Forsythe) gerçek model artıkları üzerinden denetlenir."],"minGroupCount":2,"requiresCovariate":true}'::jsonb,
        '{"requiresNumericVariable":true,"minNumericVars":2,"requiresGroupVariable":true,"parametric":true}'::jsonb,
        '{"ssType":"type3","multipleComparisonAdjustment":"holm","confidenceLevel":0.95}'::jsonb
      ),
      (
        'split_plot_anova',
        'Bölünmüş Parseller ANOVA (Split-Plot)',
        'Blok, ana parsel ve alt parsel faktörlerini Error(block/main) çok katmanlı hata yapısıyla analiz eder; ana parsel etkisini Error(a) = block:main ve alt parsel ile etkileşimi Error(b) = Within hata terimine göre test eder.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"blockVariable":{"required":true,"type":"categorical"},"mainPlotVariable":{"required":true,"type":"categorical"},"subPlotVariable":{"required":true,"type":"categorical"},"supportedDesigns":["split_plot","rcbd","factorial"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"mainPlotVariable","label":"Ana Parsel Faktörü","type":"string"},{"key":"subPlotVariable","label":"Alt Parsel Faktörü","type":"string"},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["anovaTable","stratumSummary","cellMeans"],"plots":["split_plot_interaction","qq_plot","residuals_plot"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Blok, ana parsel ve alt parsel faktörlerinin her biri en az 2 seviyeli ve birbirinden farklı olmalıdır.","Klasik aov Error(block/main) analizi için tüm blok x ana parsel x alt parsel hücreleri dengeli olmalıdır.","Anlamlı ana x alt parsel etkileşiminde ana etki yorumları etkileşim bağlamında değerlendirilmelidir."],"requiresBlock":true,"requiresBalancedSplitPlot":true}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"parametric":true}'::jsonb,
        '{"confidenceLevel":0.95}'::jsonb
      ),
      (
        'glm_analysis',
        'Genelleştirilmiş Doğrusal Model (GLM)',
        'Normal olmayan yanıtlar (ikili/oran Binomial, sayım Poisson/Quasi-Poisson, pozitif çarpık Gamma ve Gaussian) için uygun bağ fonksiyonu, Tip-III Olasılık Oranı Ki-Kare (veya Quasi-Poisson F) testi, aşırı yayılım ve ayrışma (Hauck-Donner) tanı kalkanı ile GLM analizi yapar.',
        'regression',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":false,"maxCount":2,"type":"categorical"},"blockVariable":{"required":false,"type":"categorical"},"covariateVariable":{"required":false,"type":"numeric"},"supportedDesigns":["crd","rcbd","factorial","one_factor","two_factor","observational"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"glmFamily","label":"GLM Dağılım Ailesi","type":"enum","default":"gaussian","options":["gaussian","binomial","poisson","quasipoisson","gamma"]},{"key":"glmLink","label":"Bağ Fonksiyonu (Link)","type":"enum","default":"default","options":["default","identity","logit","probit","cloglog","log","sqrt","inverse"]},{"key":"includeInteraction","label":"Faktör Etkileşimini Dahil Et","type":"boolean","default":false},{"key":"covariateVariable","label":"Opsiyonel Sürekli Kovaryat","type":"string"},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["type3Anova","coefficients","modelFit"],"plots":["glm_diagnostics"]}'::jsonb,
        '{"assumptions":["Binomial için yanıt [0,1] aralığında, Poisson/Quasi-Poisson için negatif olmayan sayım, Gamma için kesin pozitif (> 0) olmalıdır.","Poisson modelde Pearson aşırı yayılım katsayısı > 1.5 ise Quasi-Poisson uyarısı verilir.","Binomial modelde yarı-tam/tam ayrışma (Hauck-Donner etkisi) tespitinde Tip-III LR Ki-Kare esas alınır."]}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":false}'::jsonb,
        '{"glmFamily":"gaussian","glmLink":"default","includeInteraction":false,"confidenceLevel":0.95}'::jsonb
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
