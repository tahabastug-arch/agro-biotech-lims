-- ============================================================================
-- Migration 029: Phase 1 Statistical Methods Expansion (6 Core R Methods)
-- ============================================================================
-- Adds 6 core scientific statistical methods to the global analysis registry
-- (lab_id IS NULL, engine_key = 'r_worker_v1', idempotent ON CONFLICT DO NOTHING):
--   1. student_t_test          (Independent 2-group Student t-test, var.equal = TRUE)
--   2. welch_t_test            (Independent 2-group Welch t-test, var.equal = FALSE)
--   3. paired_t_test           (Paired 2-condition t-test with pairingIdentifier)
--   4. repeated_measures_anova (Repeated measures ANOVA, 3+ conditions, Mauchly/GG/HF)
--   5. friedman_test           (Non-parametric Friedman repeated measures test + Kendall W)
--   6. kendall_correlation     (Non-parametric Kendall tau rank correlation + p.adjust)
--
-- Backward Compatibility & Security:
--   - Does NOT modify migrations 001–028 or any existing immutable version rows.
--   - All RLS policies and grants from migration 024 remain intact.
-- ============================================================================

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
        'student_t_test',
        'Student t-Testi (Bağımsız 2 Grup)',
        'Normallik ve varyans homojenliği varsayımlarını sağlayan tam olarak 2 bağımsız grup arasındaki ortalama farkını klasik Student t-testi (var.equal = TRUE), %95 güven aralığı ve Cohen''s d etki büyüklüğü ile değerlendirir.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"exactGroupCount":2,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise"]}]}'::jsonb,
        '{"tables":["studentTTest","shapiroWilk","homogeneityTests"],"plots":["student_t_boxplot","qq_plot","residuals_plot","histogram"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Parametrik bağımsız 2 grup testidir; grup içi normallik (Shapiro-Wilk) ve eşit varyans (Levene / Brown-Forsythe) varsayar.","Varyans homojenliği sağlanmazsa Welch t-Testi, normallik sağlanmazsa Mann-Whitney U tercih edilmelidir."],"exactGroupCount":2,"minPerGroup":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"exactGroupCount":2,"parametric":true,"equalVarianceRequired":true}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'welch_t_test',
        'Welch t-Testi (Bağımsız 2 Grup)',
        'Varyans homojenliği varsayımının sağlanmadığı tam olarak 2 bağımsız grupta ortalama farkını Welch düzeltmeli t-testi (var.equal = FALSE), %95 güven aralığı ve Cohen''s d etki büyüklüğü ile karşılaştırır.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"exactGroupCount":2,"type":"categorical"},"supportedDesigns":["crd","one_factor"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01},{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_listwise","options":["exclude_listwise"]}]}'::jsonb,
        '{"tables":["welchTTest","shapiroWilk","homogeneityTests"],"plots":["welch_t_boxplot","qq_plot","residuals_plot","histogram"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Parametrik bağımsız 2 grup testidir; grup içi yaklaşık normallik varsayar ancak eşit varyans gerektirmez.","Normallik ihlali durumunda Mann-Whitney U testi önerilir."],"exactGroupCount":2,"minPerGroup":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"exactGroupCount":2,"parametric":true,"equalVarianceRequired":false}'::jsonb,
        '{"confidenceLevel":0.95,"missingDataPolicy":"exclude_listwise"}'::jsonb
      ),
      (
        'paired_t_test',
        'Eşleştirilmiş t-Testi (İlişkili 2 Koşul)',
        'Aynı denek veya örnek üzerinde iki ilişkili koşul arasındaki ortalama farkı eşleştirme kimliği (pairingIdentifier) ile hizalayarak eşleştirilmiş t-testi, farkların Shapiro-Wilk normallik kontrolü, %95 güven aralığı ve Cohen''s d_z ile analiz eder.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"exactGroupCount":2,"type":"categorical"},"requiresPaired":true,"supportedDesigns":["one_factor","rcbd"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"isPaired","label":"Eşleştirilmiş / İlişkili Ölçüm","type":"boolean","default":true},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["pairedTTest","shapiroWilk"],"plots":["paired_t_plot","paired_diff_qq_plot"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Parametrik ilişkili 2 koşul testidir; eşleştirilmiş farkların (v1 - v2) normal dağılmasını varsayar.","Doğru eşleştirme için denek/örnek kimliği sütunu (pairingIdentifier) belirtilmesi önerilir."],"exactGroupCount":2,"requiresPaired":true,"minPairs":2}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"exactGroupCount":2,"requiresPaired":true,"parametric":true}'::jsonb,
        '{"isPaired":true,"confidenceLevel":0.95}'::jsonb
      ),
      (
        'repeated_measures_anova',
        'Tekrarlı Ölçümler ANOVA (3+ Koşul)',
        'Aynı denek/örnek kimliği (pairingIdentifier) üzerinde 3 veya daha fazla tekrarlı koşul/zaman noktasını Mauchly küresellik testi, Greenhouse-Geisser (GG) ve Huynh-Feldt (HF) düzeltmeleri, genel etki büyüklüğü (ges) ve eşleştirilmiş ikili t-testi post-hoc ile analiz eder.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"minGroupCount":3,"type":"categorical"},"requiresPaired":true,"requiresPairingIdentifier":true,"supportedDesigns":["one_factor","rcbd"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"isPaired","label":"Eşleştirilmiş / Tekrarlı Ölçüm","type":"boolean","default":true},{"key":"multipleComparisonAdjustment","label":"Post-hoc p-Değeri Düzeltmesi","type":"enum","default":"holm","options":["holm","bonferroni","bh","none"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["repeatedMeasuresAnova","mauchlySphericity","postHoc"],"plots":["rm_anova_profile"],"assumptionResults":true}'::jsonb,
        '{"assumptions":["Denek/örnek kimliği sütunu (pairingIdentifier) ve en az 3 koşul/zaman noktası gerektirir.","Dengeli tasarım gerektirir; her denek tüm koşullarda eksiksiz tek bir ölçüme sahip olmalıdır.","Küresellik ihlalinde Greenhouse-Geisser veya Huynh-Feldt düzeltilmiş p-değeri yorumlanmalıdır."],"minGroupCount":3,"minSubjects":3,"requiresPaired":true,"requiresPairingIdentifier":true}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"minGroupCount":3,"requiresPaired":true,"requiresPairingIdentifier":true,"parametric":true}'::jsonb,
        '{"isPaired":true,"multipleComparisonAdjustment":"holm","confidenceLevel":0.95}'::jsonb
      ),
      (
        'friedman_test',
        'Friedman Testi (Tekrarlı Ölçümler)',
        'Normallik varsayımının sağlanmadığı 3 veya daha fazla tekrarlı koşul/zaman noktasında denek kimliği (pairingIdentifier) bazlı parametrik olmayan Friedman testi, Kendall W etki büyüklüğü ve eşleştirilmiş Wilcoxon post-hoc karşılaştırmaları uygular.',
        'comparative',
        '{"dependentVariable":{"required":true,"type":"numeric"},"groupingFactors":{"required":true,"minCount":1,"maxCount":1,"minGroupCount":3,"type":"categorical"},"requiresPaired":true,"requiresPairingIdentifier":true,"supportedDesigns":["one_factor","rcbd"],"missingDataPolicies":["exclude_listwise"]}'::jsonb,
        '{"fields":[{"key":"isPaired","label":"Eşleştirilmiş / Tekrarlı Ölçüm","type":"boolean","default":true},{"key":"multipleComparisonAdjustment","label":"Post-hoc p-Değeri Düzeltmesi","type":"enum","default":"holm","options":["holm","bonferroni","bh","none"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["friedmanTest","postHoc"],"plots":["friedman_profile"]}'::jsonb,
        '{"assumptions":["Parametrik olmayan tekrarlı ölçümler testidir; normallik gerektirmez.","Denek/örnek kimliği sütunu (pairingIdentifier) ve en az 3 koşul gerektirir; eksik veya mükerrer hücre bulunmamalıdır."],"minGroupCount":3,"minSubjects":2,"requiresPaired":true,"requiresPairingIdentifier":true}'::jsonb,
        '{"requiresNumericVariable":true,"requiresGroupVariable":true,"minGroupCount":3,"requiresPaired":true,"requiresPairingIdentifier":true,"parametric":false}'::jsonb,
        '{"isPaired":true,"multipleComparisonAdjustment":"holm","confidenceLevel":0.95}'::jsonb
      ),
      (
        'kendall_correlation',
        'Kendall Tau Korelasyonu',
        'En az iki sayısal değişken arasındaki sıralı monotonik ilişkiyi bağlara ve küçük örneklemlere dayanıklı parametrik olmayan Kendall tau katsayısı, ham ve çoklu karşılaştırma düzeltmeli p-değerleri ile hesaplar.',
        'correlation',
        '{"selectedVariables":{"required":true,"minCount":2,"type":"numeric"},"supportedDesigns":["observational","crd"],"missingDataPolicies":["exclude_listwise","exclude_pairwise"]}'::jsonb,
        '{"fields":[{"key":"missingDataPolicy","label":"Eksik Veri Politikası","type":"enum","default":"exclude_pairwise","options":["exclude_listwise","exclude_pairwise"]},{"key":"multipleComparisonAdjustment","label":"Çoklu Karşılaştırma Düzeltmesi","type":"enum","default":"bh","options":["bh","holm","bonferroni","none"]},{"key":"confidenceLevel","label":"Güven Düzeyi","type":"number","default":0.95,"min":0.80,"max":0.999,"step":0.01}]}'::jsonb,
        '{"tables":["correlationPairs"],"plots":["correlation_heatmap"]}'::jsonb,
        '{"assumptions":["En az 2 sayısal değişken gerektirir.","Doğrusallık veya normallik varsaymaz; küçük örneklem ve bağ (tie) içeren sıralı verilerde Spearman''a güçlü bir alternatiftir."],"minNumericVars":2}'::jsonb,
        '{"requiresNumericVariable":true,"minNumericVars":2,"requiresGroupVariable":false,"parametric":false}'::jsonb,
        '{"missingDataPolicy":"exclude_pairwise","multipleComparisonAdjustment":"bh","confidenceLevel":0.95}'::jsonb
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
