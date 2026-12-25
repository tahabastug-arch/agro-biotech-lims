import {
  registerProvenanceContributor,
  registerQualityRecordLabelContributor,
  registerQualitySuggestionContributor,
  registerWorkflowLinkEntityResolver,
  registerWorkflowTemplate,
} from '../platform/discipline-integration.js';
import type { ProvenanceChain, WorkflowStageTemplate } from '../workflows/workflows.types.js';

export const MAIZE_IN_VITRO_TEMPLATE_STAGES: WorkflowStageTemplate[] = [
  {
    stageOrder: 1,
    stageKey: 'project_creation',
    title: '1. Proje Oluşturma ve Araştırma Kapsamı',
    description: 'Mısırda in vitro rejenerasyon ve sentetik tohum çalışması için proje tanımı ve ekip yetkilendirmesi.',
    requiredRecordTypes: [],
    completionCriteria: 'Proje kaydı ve ekip üyelikleri aktif.',
  },
  {
    stageOrder: 2,
    stageKey: 'germplasm_and_seed_lot',
    title: '2. Mısır Genetik Materyali ve Tohum Lotu Kaydı',
    description: 'Zea mays genotiplerinin, ebeveyn hatlarının ve tohum lotlarının sisteme kaydedilmesi.',
    requiredRecordTypes: ['plant_material', 'seed_lot'],
    completionCriteria: 'En az bir mısır genetik materyali ve tohum lotu bağlandı.',
  },
  {
    stageOrder: 3,
    stageKey: 'surface_sterilization_protocol',
    title: '3. Yüzey Sterilizasyonu Protokolü Seçimi',
    description: 'Onaylı yüzey sterilizasyonu protokol sürümünün seçilmesi ve iş akışına bağlanması.',
    requiredRecordTypes: ['protocol_version'],
    completionCriteria: 'Aktif protokol sürümü ilişkilendirildi.',
  },
  {
    stageOrder: 4,
    stageKey: 'stock_and_media_prep',
    title: '4. Stok Kimyasal ve Besiyeri Bileşeni Çıkışı',
    description: 'MS tuzları, PGR (2,4-D, BAP), sodyum aljinat, CaCl2 ve agar lotlarının stoktan çıkışı.',
    requiredRecordTypes: ['inventory_lot'],
    completionCriteria: 'Kullanılan kimyasal/besiyeri lotları bağlandı.',
  },
  {
    stageOrder: 5,
    stageKey: 'equipment_reservation',
    title: '5. Cihaz Rezervasyonu ve Kalibrasyon Doğrulaması',
    description: 'Otoklav, laminar akış kabini ve iklimlendirme dolabının kalibrasyon kontrolü ve rezervasyonu.',
    requiredRecordTypes: ['equipment'],
    completionCriteria: 'Cihazlar ve kullanım/kalibrasyon uygunluğu doğrulandı.',
  },
  {
    stageOrder: 6,
    stageKey: 'experiment_design',
    title: '6. Deney Tasarımı (Gruplar ve Tekerrürler)',
    description: 'Farklı PGR konsantrasyonları ve aljinat matrisleri için deney gruplarının ve tekerrürlerin kurulması.',
    requiredRecordTypes: ['experiment', 'experiment_group', 'experiment_replicate'],
    completionCriteria: 'Deney, gruplar ve tekerrürler tanımlandı.',
  },
  {
    stageOrder: 7,
    stageKey: 'explant_isolation',
    title: '7. Eksplant İzolasyonu ve Numune Kaydı',
    description: 'Olgunlaşmamış embriyo / apikal meristem eksplantlarının izolasyonu ve numune barkodlanması.',
    requiredRecordTypes: ['sample', 'in_vitro_culture'],
    completionCriteria: 'Eksplant numuneleri ve kültür başlangıcı kaydedildi.',
  },
  {
    stageOrder: 8,
    stageKey: 'culture_initiation_eln',
    title: '8. İn Vitro Kültür Başlatma ve ELN Kaydı',
    description: 'Kültür başlatma adımlarının, ortam koşullarının ve gözlemlerin ELN defterine işlenmesi.',
    requiredRecordTypes: ['eln_entry', 'in_vitro_culture'],
    completionCriteria: 'Başlatma ELN kaydı oluşturuldu.',
  },
  {
    stageOrder: 9,
    stageKey: 'callus_induction_subculture',
    title: '9. Kallus İndüksiyonu ve Alt Kültürleme',
    description: 'Embriyojenik kallus gelişimi, alt kültür aktarımı ve kontaminasyon takibi.',
    requiredRecordTypes: ['in_vitro_culture', 'eln_entry'],
    completionCriteria: 'Alt kültür ve kallus kayıtları tamamlandı.',
  },
  {
    stageOrder: 10,
    stageKey: 'somatic_embryogenesis_regeneration',
    title: '10. Somatik Embriyogenez ve Rejenerasyon',
    description: 'Rejenerasyon ortamında sürgün/kök oluşumunun ve embriyo sayısının izlenmesi.',
    requiredRecordTypes: ['in_vitro_culture'],
    completionCriteria: 'Rejenerasyon verileri kaydedildi.',
  },
  {
    stageOrder: 11,
    stageKey: 'synthetic_seed_encapsulation',
    title: '11. Sentetik Tohum (Aljinat Kapsülleme) Üretimi',
    description: 'Somatik embriyoların sodyum aljinat + CaCl2 ile kapsüllenerek sentetik tohum üretilmesi.',
    requiredRecordTypes: ['plant_material', 'inventory_lot', 'eln_entry'],
    completionCriteria: 'Sentetik tohum partisi ve kapsülleme kaydı tamamlandı.',
  },
  {
    stageOrder: 12,
    stageKey: 'germination_conversion_test',
    title: '12. Çimlenme ve Bitkiciğe Dönüşüm Testi',
    description: 'Sentetik tohumların in vitro ve ex vitro çimlenme/dönüşüm oranlarının izlenmesi.',
    requiredRecordTypes: ['experiment', 'sample'],
    completionCriteria: 'Çimlenme/dönüşüm test gözlemleri alındı.',
  },
  {
    stageOrder: 13,
    stageKey: 'experiment_observations_capture',
    title: '13. Yapısal Deney Gözlemlerinin Kaydı',
    description: 'Eksik değer / sıfır ayrımı korunarak tüm tekerrür gözlemlerinin kaydedilmesi.',
    requiredRecordTypes: ['experiment'],
    completionCriteria: 'Gözlem kayıtları doğrulandı.',
  },
  {
    stageOrder: 14,
    stageKey: 'dataset_sync_and_revision',
    title: '14. Bilimsel Veri Setine Aktarım ve Revizyon Kesinleştirme',
    description: 'Deney gözlemlerinin bilimsel veri setine aktarılması ve analiz için revizyonun kilitlenmesi.',
    requiredRecordTypes: ['dataset', 'dataset_revision'],
    completionCriteria: 'Veri seti revizyonu kesinleştirildi.',
  },
  {
    stageOrder: 15,
    stageKey: 'statistical_analysis_r',
    title: '15. R Tabanlı İstatistiksel Analiz',
    description: 'ANOVA, post-hoc veya regresyon analizlerinin sabit veri seti revizyonu üzerinde çalıştırılması.',
    requiredRecordTypes: ['analysis', 'analysis_run'],
    completionCriteria: 'R analizi başarıyla tamamlandı.',
  },
  {
    stageOrder: 16,
    stageKey: 'quality_and_deviation_review',
    title: '16. Kalite Kontrol ve Sapma İncelemesi',
    description: 'Kontaminasyon, cihaz sapması veya CAPA kayıtlarının gözden geçirilmesi.',
    requiredRecordTypes: ['eln_entry'],
    completionCriteria: 'Kalite uygunluğu onaylandı.',
  },
  {
    stageOrder: 17,
    stageKey: 'provenance_verification',
    title: '17. Uçtan Uca İzlenebilirlik (Provenance) Doğrulaması',
    description: 'Analiz sonucundan genetik materyale, protokole ve ELN kayıtlarına kadar geri izlenebilirlik kontrolü.',
    requiredRecordTypes: ['analysis'],
    completionCriteria: 'İzlenebilirlik zinciri eksiksiz doğrulandı.',
  },
  {
    stageOrder: 18,
    stageKey: 'scientific_report_export',
    title: '18. Bilimsel Rapor Üretimi (PDF / DOCX)',
    description: 'Analiz sonuçları, veri seti revizyonu ve izlenebilirlik özetinin PDF/DOCX rapor olarak arşivlenmesi.',
    requiredRecordTypes: ['stored_file'],
    completionCriteria: 'Sürümlenmiş bilimsel rapor üretildi.',
  },
  {
    stageOrder: 19,
    stageKey: 'germplasm_conservation_closure',
    title: '19. Muhafaza ve Çalışma Kapanışı',
    description: 'Başarılı hatların muhafaza altına alınması ve araştırma iş akışının kapatılması.',
    requiredRecordTypes: ['plant_material'],
    completionCriteria: 'Çalışma tamamlandı ve arşivlendi.',
  },
];

let registered = false;

export function registerPlantMaterialsIntegration(): void {
  if (registered) {
    return;
  }

  registerWorkflowTemplate({
    templateKey: 'maize_in_vitro_synthetic_seed',
    moduleKey: 'plant_materials',
    moduleVersion: '1.0.0',
    displayName: 'Mısır İn Vitro Rejenerasyon ve Sentetik Tohum İş Akışı',
    stages: MAIZE_IN_VITRO_TEMPLATE_STAGES,
  });

  registerWorkflowLinkEntityResolver({
    entityType: 'plant_material',
    moduleKey: 'plant_materials',
    table: 'public.plant_materials',
    labelExpr: "material_code || ' — ' || name",
  });

  registerWorkflowLinkEntityResolver({
    entityType: 'seed_lot',
    moduleKey: 'plant_materials',
    table: 'public.seed_lots',
    labelExpr: 'lot_code',
  });

  registerWorkflowLinkEntityResolver({
    entityType: 'in_vitro_culture',
    moduleKey: 'plant_materials',
    table: 'public.in_vitro_cultures',
    labelExpr: 'culture_code',
  });

  registerProvenanceContributor({
    contributorKey: 'plant_materials',
    moduleKey: 'plant_materials',
    collect: async ({ client, labId, sampleIds, experimentIds }) => {
      if (experimentIds.length === 0 && sampleIds.length === 0) {
        return {
          moduleKey: 'plant_materials',
          key: 'plantMaterials',
          data: [] as ProvenanceChain['plantMaterials'],
        };
      }

      const res = await client.query<ProvenanceChain['plantMaterials'][number]>(
        `SELECT DISTINCT pm.id, pm.material_code AS "materialCode", pm.name AS "materialName",
                pm.material_type AS "materialType", COALESCE(pm.species, '') AS species, pm.genotype AS "genotypeName"
         FROM public.plant_materials pm
         WHERE pm.lab_id = $1
           AND (
             (cardinality($2::uuid[]) > 0 AND (
               EXISTS (SELECT 1 FROM public.plant_material_experiments pme WHERE pme.material_id = pm.id AND pme.experiment_id = ANY($2::uuid[]))
               OR EXISTS (SELECT 1 FROM public.experiment_observations eo WHERE eo.plant_material_id = pm.id AND eo.experiment_id = ANY($2::uuid[]))
             ))
             OR (cardinality($3::uuid[]) > 0 AND (
               pm.primary_sample_id = ANY($3::uuid[])
               OR EXISTS (SELECT 1 FROM public.plant_material_samples pms WHERE pms.material_id = pm.id AND pms.sample_id = ANY($3::uuid[]))
             ))
           )`,
        [labId, experimentIds, sampleIds]
      );

      return {
        moduleKey: 'plant_materials',
        key: 'plantMaterials',
        data: res.rows,
      };
    },
  });

  registerQualitySuggestionContributor({
    contributorKey: 'plant_materials_contaminated_cultures',
    moduleKey: 'plant_materials',
    async collect({ client, labId }) {
      const culRes = await client.query<{
        id: string;
        culture_code: string;
        material_code: string;
      }>(
        `SELECT ivc.id, ivc.culture_code, pm.material_code
         FROM public.in_vitro_cultures ivc
         JOIN public.plant_materials pm ON pm.id = ivc.material_id
         WHERE ivc.lab_id = $1
           AND ivc.status = 'contaminated'
           AND NOT EXISTS (
             SELECT 1 FROM public.quality_events qe
             WHERE qe.lab_id = $1 AND qe.source_event_key = 'culture_contaminated:' || ivc.id::text
           )
         LIMIT 10`,
        [labId]
      );

      return culRes.rows.map((cul) => ({
        sourceModule: 'plant_materials',
        sourceRecordType: 'in_vitro_culture',
        sourceRecordId: cul.id,
        sourceEventKey: `culture_contaminated:${cul.id}`,
        suggestedEventType: 'contamination',
        suggestedSeverity: 'high',
        title: `In Vitro Kültür Kontaminasyonu: ${cul.culture_code} (${cul.material_code})`,
        description: `Kültür kaydı kontamine olarak işaretlenmiştir.`,
      }));
    },
  });

  registerQualityRecordLabelContributor({
    contributorKey: 'plant_materials_quality_labels',
    moduleKey: 'plant_materials',
    async enrich(client, labId, items) {
      const materialIds = Array.from(
        new Set(items.map((i) => i.plantMaterialId).filter((v): v is string => Boolean(v)))
      );
      const cultureIds = Array.from(
        new Set(items.map((i) => i.cultureId).filter((v): v is string => Boolean(v)))
      );

      const matMap = new Map<string, string>();
      if (materialIds.length > 0) {
        const matRes = await client.query<{ id: string; material_code: string }>(
          `SELECT id, material_code FROM public.plant_materials WHERE lab_id = $1 AND id = ANY($2::uuid[])`,
          [labId, materialIds]
        );
        for (const r of matRes.rows) matMap.set(r.id, r.material_code);
      }

      const culMap = new Map<string, string>();
      if (cultureIds.length > 0) {
        const culRes = await client.query<{ id: string; culture_code: string }>(
          `SELECT id, culture_code FROM public.in_vitro_cultures WHERE lab_id = $1 AND id = ANY($2::uuid[])`,
          [labId, cultureIds]
        );
        for (const r of culRes.rows) culMap.set(r.id, r.culture_code);
      }

      for (const item of items) {
        if (item.plantMaterialId && !item.plantMaterialCode) {
          item.plantMaterialCode = matMap.get(item.plantMaterialId) ?? null;
        }
        if (item.cultureId && !item.cultureCode) {
          item.cultureCode = culMap.get(item.cultureId) ?? null;
        }
      }
    },
  });

  registered = true;
}

registerPlantMaterialsIntegration();
