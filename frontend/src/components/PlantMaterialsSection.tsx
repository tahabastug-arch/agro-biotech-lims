import React, { useCallback, useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import {
  archivePlantMaterialApi,
  createInVitroCultureApi,
  createMaterialStorageRecordApi,
  createPlantExplantApi,
  createPlantMaterialApi,
  createPlantMaterialRelationshipApi,
  createPlantRegenerationApi,
  createPloidyVerificationApi,
  createSeedLotApi,
  createSubcultureApi,
  createSyntheticSeedBatchApi,
  createSyntheticSeedTestApi,
  listDatasetsApi,
  fetchElnEntries,
  fetchExperiments,
  fetchMaterialStorageAlertsApi,
  fetchPlantMaterialDetailApi,
  fetchPlantMaterialPedigreeApi,
  fetchPlantMaterialsApi,
  fetchSamples,
  fetchSeedLotMovementsApi,
  fetchSyntheticSeedTestsApi,
  linkMaterialToDatasetApi,
  linkMaterialToExperimentApi,
  linkSampleToPlantMaterialApi,
  recordMaterialStorageMovementApi,
  recordSeedLotMovementApi,
  saveEntityFieldValuesApi,
  updateInVitroCultureApi,
} from '../api/client.js';
import type {
  DatasetSummaryItem,
  ElnEntryItem,
  ExperimentSummaryItem,
  LabRole,
  PedigreeTreeResponse,
  PlantMaterialDetailItem,
  PlantMaterialRelationshipType,
  PlantMaterialStatus,
  PlantMaterialSummaryItem,
  ProjectSummaryItem,
  SampleItem,
  SaveEntityFieldValueInput,
  SeedLotMovementItem,
  StorageAlertItem,
  SyntheticSeedTestItem,
} from '../types/api.js';

interface PlantMaterialsSectionProps {
  labId: string;
  userRole: LabRole;
  moduleWritable?: boolean;
  projects: ProjectSummaryItem[];
  initialMaterialId?: string;
  onOpenSample?: (sampleId: string) => void;
  onOpenExperiment?: (experimentId: string) => void;
  onOpenElnEntry?: (entryId: string) => void;
  onOpenDataset?: (datasetId: string) => void;
}

const WRITE_ROLES: ReadonlySet<LabRole> = new Set([
  'lab_admin',
  'principal_investigator',
  'researcher',
  'analyst',
  'technician',
]);

const MATERIAL_TYPE_LABELS: Record<string, string> = {
  germplasm_accession: 'Germplazm Erişimi (Accession)',
  breeding_line: 'Islah Hattı',
  cultivar: 'Çeşit',
  hybrid: 'Hibrit',
  rootstock: 'Anaç',
  donor_plant: 'Donör Bitki',
  seed_material: 'Tohum Materyali',
  tissue_culture_line: 'Doku Kültürü Hattı',
  regenerant_plant: 'Rejenerant Bitki',
  other: 'Diğer',
};

const STATUS_LABELS: Record<PlantMaterialStatus, string> = {
  active: 'Aktif',
  in_culture: 'Kültürde',
  regenerating: 'Rejenerasyonda',
  stored: 'Muhafazada',
  depleted: 'Tükendi',
  archived: 'Arşivlendi',
};

const RELATIONSHIP_LABELS: Record<PlantMaterialRelationshipType, string> = {
  maternal_parent: 'Ana Ebeveyn',
  paternal_parent: 'Baba Ebeveyn',
  cross_progeny: 'Çaprazlama Sonucu',
  selfing_progeny: 'Kendileme Sonucu',
  selection: 'Seleksiyon Sonucu',
  mutation_or_transformation: 'Mutasyon / Transformasyon Sonucu',
  tissue_culture_derived: 'Doku Kültürü Kaynaklı',
  regeneration_derived: 'Rejenerasyon Sonucu',
  subculture_or_propagation: 'Alt Kültür / Çoğaltma Sonucu',
};

const EXPLANT_TYPE_LABELS: Record<string, string> = {
  immature_embryo: 'Olgunlaşmamış Embriyo',
  mature_embryo: 'Olgun Embriyo',
  leaf: 'Yaprak',
  shoot_tip: 'Sürgün Ucu',
  meristem: 'Meristem',
  root: 'Kök',
  hypocotyl: 'Hipokotil',
  cotyledon: 'Kotiledon',
  anther: 'Anter',
  pollen: 'Polen',
  other: 'Diğer',
};

const CULTURE_TYPE_LABELS: Record<string, string> = {
  callus: 'Kallus Kültürü',
  shoot: 'Sürgün Kültürü',
  root: 'Kök Kültürü',
  embryo: 'Embriyo Kültürü',
  somatic_embryogenesis: 'Somatik Embriyogenez',
  organogenesis: 'Organogenez',
  other: 'Diğer',
};

const CULTURE_STATUS_LABELS: Record<string, string> = {
  active: 'Aktif',
  developing: 'Gelişimde',
  contaminated: 'Kontamine',
  necrotic: 'Nekrotik',
  ready_for_regeneration: 'Rejenerasyona Hazır',
  terminated: 'Sonlandırılmış',
  archived: 'Arşivlenmiş',
};

const STORAGE_TYPE_LABELS: Record<string, string> = {
  room_temperature: 'Oda Sıcaklığı',
  cold_storage: 'Soğuk Saklama',
  controlled_temperature: 'Kontrollü Sıcaklık',
  deep_freezer: 'Derin Dondurucu',
  cryogenic: 'Kriyojenik Saklama',
  in_vitro_slow_growth: 'In Vitro Yavaş Büyüme',
  other: 'Diğer',
};

const PLOIDY_TEST_LABELS: Record<string, string> = {
  chromosome_count: 'Kromozom Sayımı',
  flow_cytometry: 'Flow Sitometri',
  molecular_marker: 'Moleküler Belirteç Analizi',
  pcr_verification: 'PCR Temelli Doğrulama',
  phenotypic: 'Fenotipik Doğrulama',
  other: 'Diğer',
};

type DetailTab =
  | 'overview'
  | 'pedigree'
  | 'seed_lots'
  | 'explants'
  | 'cultures'
  | 'regenerations'
  | 'synthetic_seeds'
  | 'storage'
  | 'ploidy'
  | 'experiments'
  | 'eln'
  | 'datasets';

export const PlantMaterialsSection: React.FC<PlantMaterialsSectionProps> = ({
  labId,
  userRole,
  moduleWritable = true,
  projects,
  initialMaterialId,
  onOpenSample,
  onOpenExperiment,
  onOpenElnEntry,
  onOpenDataset,
}) => {
  const canWrite = WRITE_ROLES.has(userRole) && moduleWritable;

  const [items, setItems] = useState<PlantMaterialSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<StorageAlertItem[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [materialTypeFilter, setMaterialTypeFilter] = useState('');
  const [genotypeFilter, setGenotypeFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<PlantMaterialStatus | ''>('');
  const [storageTypeFilter, setStorageTypeFilter] = useState('');

  // Detail & Reference lists
  const [selectedId, setSelectedId] = useState<string | null>(initialMaterialId ?? null);
  const [detail, setDetail] = useState<PlantMaterialDetailItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [pedigree, setPedigree] = useState<PedigreeTreeResponse | null>(null);
  const [pedigreeDepth, setPedigreeDepth] = useState(4);

  const [samplesList, setSamplesList] = useState<SampleItem[]>([]);
  const [experimentsList, setExperimentsList] = useState<ExperimentSummaryItem[]>([]);
  const [elnList, setElnList] = useState<ElnEntryItem[]>([]);
  const [datasetsList, setDatasetsList] = useState<DatasetSummaryItem[]>([]);

  // Create Material Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState('germplasm_accession');
  const [newCustomType, setNewCustomType] = useState('');
  const [newScientificName, setNewScientificName] = useState('');
  const [newGenus, setNewGenus] = useState('');
  const [newSpecies, setNewSpecies] = useState('');
  const [newCultivar, setNewCultivar] = useState('');
  const [newGenotype, setNewGenotype] = useState('');
  const [newPloidy, setNewPloidy] = useState('');
  const [newSource, setNewSource] = useState('');
  const [newProvider, setNewProvider] = useState('');
  const [newProjectId, setNewProjectId] = useState('');
  const [newSampleId, setNewSampleId] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [createFieldDrafts, setCreateFieldDrafts] = useState<SaveEntityFieldValueInput[]>([]);
  const [createFieldError, setCreateFieldError] = useState<string | null>(null);
  const [pendingCreatedMaterial, setPendingCreatedMaterial] = useState<{
    id: string;
    code: string;
  } | null>(null);

  // Sub-modals / inline forms state
  const [selectedLotMovements, setSelectedLotMovements] = useState<{ lotId: string; lotCode: string; items: SeedLotMovementItem[] } | null>(null);
  const [selectedSynBatchTests, setSelectedSynBatchTests] = useState<{ batchId: string; batchCode: string; items: SyntheticSeedTestItem[] } | null>(null);

  // Forms inside tabs
  const [relSourceId, setRelSourceId] = useState('');
  const [relType, setRelType] = useState<PlantMaterialRelationshipType>('cross_progeny');
  const [relExpId, setRelExpId] = useState('');
  const [relElnId, setRelElnId] = useState('');
  const [relDesc, setRelDesc] = useState('');

  const [linkSampleId, setLinkSampleId] = useState('');
  const [linkSampleNote, setLinkSampleNote] = useState('');

  const [lotCode, setLotCode] = useState('');
  const [lotQty, setLotQty] = useState('100');
  const [lotUnit, setLotUnit] = useState('tohum');
  const [lotYear, setLotYear] = useState('');
  const [lotLocText, setLotLocText] = useState('');
  const [lotTemp, setLotTemp] = useState('4 °C');
  const [lotHumidity, setLotHumidity] = useState('');
  const [lotGermRate, setLotGermRate] = useState('');

  const [movLotId, setMovLotId] = useState('');
  const [movType, setMovType] = useState('usage');
  const [movQty, setMovQty] = useState('10');
  const [movGermRate, setMovGermRate] = useState('');
  const [movNotes, setMovNotes] = useState('');

  const [explantCode, setExplantCode] = useState('');
  const [explantType, setExplantType] = useState('immature_embryo');
  const [explantSeedLotId, setExplantSeedLotId] = useState('');
  const [explantSampleId, setExplantSampleId] = useState('');
  const [explantSteril, setExplantSteril] = useState('');
  const [explantExpId, setExplantExpId] = useState('');
  const [explantElnId, setExplantElnId] = useState('');

  const [cultCode, setCultCode] = useState('');
  const [cultExplantId, setCultExplantId] = useState('');
  const [cultType, setCultType] = useState('callus');
  const [cultMedia, setCultMedia] = useState('MS + 2,4-D');
  const [cultPgr, setCultPgr] = useState('');
  const [cultTemp, setCultTemp] = useState('25');
  const [cultPhoto, setCultPhoto] = useState('16/8 saat');
  const [cultExpId, setCultExpId] = useState('');
  const [cultElnId, setCultElnId] = useState('');

  const [subParentId, setSubParentId] = useState('');
  const [subNewCode, setSubNewCode] = useState('');
  const [subNewMedia, setSubNewMedia] = useState('MS + BAP');
  const [subAmount, setSubAmount] = useState('');
  const [subElnId, setSubElnId] = useState('');

  const [regCode, setRegCode] = useState('');
  const [regCultureId, setRegCultureId] = useState('');
  const [regMethod, setRegMethod] = useState('');
  const [regShoots, setRegShoots] = useState('');
  const [regRooting, setRegRooting] = useState('Köklenmiş');
  const [regAcclim, setRegAcclim] = useState('Sera uyumu');
  const [regPloidy, setRegPloidy] = useState('');

  const [synCode, setSynCode] = useState('');
  const [synMatrix, setSynMatrix] = useState('Sodyum Aljinat');
  const [synAlg, setSynAlg] = useState('%3');
  const [synCacl, setSynCacl] = useState('100 mM CaCl2');
  const [synHard, setSynHard] = useState('30 dk');
  const [synTemp, setSynTemp] = useState('4 °C');
  const [synQty, setSynQty] = useState('50');

  const [synTestBatchId, setSynTestBatchId] = useState('');
  const [synTestViability, setSynTestViability] = useState('85');
  const [synTestConversion, setSynTestConversion] = useState('72');

  const [stType, setStType] = useState('cryogenic');
  const [stLocText, setStLocText] = useState('');
  const [stTank, setStTank] = useState('');
  const [stRack, setStRack] = useState('');
  const [stBox, setStBox] = useState('');
  const [stTube, setStTube] = useState('');
  const [stTemp, setStTemp] = useState('-196');
  const [stNextCheck, setStNextCheck] = useState('');
  const [stQty, setStQty] = useState('1');
  const [stUnit, setStUnit] = useState('tüp');

  const [plType, setPlType] = useState('flow_cytometry');
  const [plMethod, setPlMethod] = useState('');
  const [plResult, setPlResult] = useState('');
  const [plPloidy, setPlPloidy] = useState('2n = 2x');
  const [plDatasetId, setPlDatasetId] = useState('');

  const [linkExpId, setLinkExpId] = useState('');
  const [linkExpRole, setLinkExpRole] = useState('tested_material');
  const [linkDsId, setLinkDsId] = useState('');
  const [linkDsStage, setLinkDsStage] = useState('');

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, alertRes] = await Promise.all([
        fetchPlantMaterialsApi({
          search: search.trim() || undefined,
          materialType: materialTypeFilter || undefined,
          genotype: genotypeFilter.trim() || undefined,
          projectId: projectFilter || undefined,
          status: statusFilter || undefined,
          storageType: storageTypeFilter || undefined,
          page,
          pageSize,
        }),
        fetchMaterialStorageAlertsApi(14),
      ]);
      setItems(res.items);
      setTotal(res.total);
      setAlerts(alertRes.alerts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bitkisel materyaller yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [labId, search, materialTypeFilter, genotypeFilter, projectFilter, statusFilter, storageTypeFilter, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (initialMaterialId) {
      setSelectedId(initialMaterialId);
    }
  }, [initialMaterialId]);

  const loadDetail = useCallback(async (id: string, depth = pedigreeDepth) => {
    setDetailLoading(true);
    setError(null);
    try {
      const [detRes, pedRes, smpRes, expRes, elnRes, dsRes] = await Promise.all([
        fetchPlantMaterialDetailApi(id),
        fetchPlantMaterialPedigreeApi(id, depth),
        fetchSamples({ pageSize: 100 }),
        fetchExperiments({ pageSize: 100 }),
        fetchElnEntries({ pageSize: 100 }),
        listDatasetsApi({ pageSize: 100 }),
      ]);
      setDetail(detRes.material);
      setPedigree(pedRes);
      setSamplesList(smpRes.items);
      setExperimentsList(expRes.items);
      setElnList(elnRes.items);
      setDatasetsList(dsRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Materyal detayı yüklenemedi.');
    } finally {
      setDetailLoading(false);
    }
  }, [pedigreeDepth]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId, pedigreeDepth);
    } else {
      setDetail(null);
    }
  }, [selectedId, pedigreeDepth, loadDetail]);

  const handleCloseCreateModal = () => {
    setShowCreateModal(false);
    setPendingCreatedMaterial(null);
    setCreateFieldDrafts([]);
    setCreateFieldError(null);
  };

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (createFieldError) {
      setError(createFieldError);
      return;
    }
    try {
      let createdMaterial = pendingCreatedMaterial;
      if (!createdMaterial) {
        const finalType = newType === '__custom__' ? newCustomType.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_') : newType;
        const res = await createPlantMaterialApi({
          materialCode: newCode.trim(),
          name: newName.trim(),
          materialType: finalType,
          scientificName: newScientificName.trim() || null,
          genus: newGenus.trim() || null,
          species: newSpecies.trim() || null,
          cultivarOrLine: newCultivar.trim() || null,
          genotype: newGenotype.trim() || null,
          ploidy: newPloidy.trim() || null,
          geneticSource: newSource.trim() || null,
          providerInstitutionOrPerson: newProvider.trim() || null,
          projectId: newProjectId || null,
          primarySampleId: newSampleId || null,
          description: newDesc.trim() || null,
        });
        createdMaterial = { id: res.material.id, code: res.material.materialCode };
        setPendingCreatedMaterial(createdMaterial);
        await loadList();
      }
      if (createFieldDrafts.length > 0) {
        try {
          await saveEntityFieldValuesApi('plant_material', createdMaterial.id, createFieldDrafts);
        } catch (fieldErr) {
          const msg =
            fieldErr instanceof Error ? fieldErr.message : 'Özel alan değerleri kaydedilemedi.';
          setError(
            `Materyal (${createdMaterial.code}) oluşturuldu, ancak özel alan değerleri kaydedilemedi: ${msg}. Alanları düzeltip tekrar deneyin; materyal yeniden oluşturulmayacaktır.`
          );
          return;
        }
      }
      setShowCreateModal(false);
      setPendingCreatedMaterial(null);
      setNewCode('');
      setNewName('');
      setNewDesc('');
      setCreateFieldDrafts([]);
      setCreateFieldError(null);
      setSelectedId(createdMaterial.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Materyal oluşturulamadı.');
    }
  };

  const renderPedigreeVisual = (tree: PedigreeTreeResponse) => {
    const ancestors = tree.nodes.filter((n) => n.direction === 'ancestor').sort((a, b) => b.depth - a.depth);
    const root = tree.nodes.find((n) => n.direction === 'root');
    const descendants = tree.nodes.filter((n) => n.direction === 'descendant').sort((a, b) => a.depth - b.depth);

    return (
      <div className="pedigree-tree-box ui-subtle-panel ui-card-stack">
        {ancestors.length > 0 && (
          <div>
            <div className="summary-field-label">Atalar (Kaynak Materyaller)</div>
            <div className="ui-action-row">
              {ancestors.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="secondary-btn pedigree-node-btn"
                  onClick={() => setSelectedId(n.id)}
                >
                  <strong className="mono-code">{n.materialCode}</strong> — {n.name}
                  <div className="small-text muted-text">
                    Derinlik -{n.depth} {n.genotype ? `• ${n.genotype}` : ''} {n.ploidy ? `• ${n.ploidy}` : ''}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {root && (
          <div className="ui-notice-success pedigree-root-card">
            <strong className="mono-code">{root.materialCode}</strong> — {root.name}{' '}
            <span className="badge badge-success">Seçili Materyal</span>
            <div className="small-text">
              {MATERIAL_TYPE_LABELS[root.materialType] ?? root.materialType} {root.genotype ? `• Genotip: ${root.genotype}` : ''} {root.ploidy ? `• Ploidi: ${root.ploidy}` : ''}
            </div>
          </div>
        )}

        {descendants.length > 0 && (
          <div>
            <div className="summary-field-label">Türetilen Materyaller</div>
            <div className="ui-action-row">
              {descendants.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="secondary-btn pedigree-node-btn"
                  onClick={() => setSelectedId(n.id)}
                >
                  <strong className="mono-code">{n.materialCode}</strong> — {n.name}
                  <div className="small-text muted-text">
                    Derinlik +{n.depth} {n.genotype ? `• ${n.genotype}` : ''} {n.ploidy ? `• ${n.ploidy}` : ''}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="module-section">
      <div className="panel-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Bitkisel Genetik Materyal ve Germplazm Yönetimi</h2>
          <p className="muted" style={{ margin: '0.25rem 0 0' }}>
            {formatScientificText(
              'Germplazm erişimleri, soy ağacı, tohum partileri, eksplantlar, in vitro kültürler, rejenerantlar, sentetik tohum ve kriyojenik muhafaza'
            )}
          </p>
        </div>
        {canWrite && (
          <button type="button" className="primary-btn" onClick={() => setShowCreateModal(true)}>
            + Yeni Bitkisel Materyal
          </button>
        )}
      </div>

      {alerts.length > 0 && (
        <div className="alert-banner warning ui-notice-warning">
          <strong>Saklama Kontrol Uyarıları ({alerts.length}):</strong>{' '}
          {alerts.slice(0, 3).map((a) => (
            <span key={a.storageRecordId} style={{ marginRight: '1rem' }}>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setSelectedId(a.materialId);
                  setActiveTab('storage');
                }}
              >
                {a.materialCode}
              </button>{' '}
              ({a.alertSeverity === 'overdue' ? `${Math.abs(a.daysUntilDue)} gün gecikmiş` : `${a.daysUntilDue} gün kaldı`})
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="error-banner" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {/* Main List View */}
      {!selectedId && (
        <div className="panel">
          <div className="filter-bar" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.6rem', marginBottom: '1rem' }}>
            <input
              type="text"
              placeholder="Kod, ad, bilimsel ad, genotip ara..."
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
            <select value={materialTypeFilter} onChange={(e) => { setMaterialTypeFilter(e.target.value); setPage(1); }}>
              <option value="">Tüm Materyal Türleri</option>
              {Object.entries(MATERIAL_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Genotip filtresi..."
              value={genotypeFilter}
              onChange={(e) => { setGenotypeFilter(e.target.value); setPage(1); }}
            />
            <select value={projectFilter} onChange={(e) => { setProjectFilter(e.target.value); setPage(1); }}>
              <option value="">Tüm Projeler</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
              ))}
            </select>
            <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value as PlantMaterialStatus | ''); setPage(1); }}>
              <option value="">Aktif Durumlar</option>
              {Object.entries(STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <select value={storageTypeFilter} onChange={(e) => { setStorageTypeFilter(e.target.value); setPage(1); }}>
              <option value="">Tüm Saklama Türleri</option>
              {Object.entries(STORAGE_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>

          {loading ? (
            <p className="muted">Yükleniyor...</p>
          ) : items.length === 0 ? (
            <p className="muted">Kayıtlı bitkisel genetik materyal bulunamadı.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Materyal Kodu</th>
                    <th>Materyal Adı</th>
                    <th>Tür</th>
                    <th>Bilimsel Ad / Genotip</th>
                    <th>Ploidi</th>
                    <th>Proje</th>
                    <th>İstatistikler</th>
                    <th>Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((m) => (
                    <tr key={m.id} onClick={() => setSelectedId(m.id)} style={{ cursor: 'pointer' }}>
                      <td><strong>{m.materialCode}</strong></td>
                      <td>{m.name}</td>
                      <td>{MATERIAL_TYPE_LABELS[m.materialType] ?? m.materialType}</td>
                      <td>
                        {m.scientificName ? formatScientificText(m.scientificName) : '-'}
                        {m.genotype ? <div className="muted" style={{ fontSize: '0.8rem' }}>Genotip: {m.genotype}</div> : null}
                      </td>
                      <td>{m.ploidy || '-'}</td>
                      <td>{m.projectCode || '-'}</td>
                      <td style={{ fontSize: '0.8rem' }}>
                        Tohum: {m.seedLotCount} • Eksplant: {m.explantCount} • Kültür: {m.cultureCount} • Rej: {m.regenerationCount} • Sentetik: {m.syntheticSeedCount}
                      </td>
                      <td><span className="badge">{STATUS_LABELS[m.status] ?? m.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {total > pageSize && (
            <div className="pagination-bar" style={{ marginTop: '1rem' }}>
              <span className="muted-text">Toplam {total} kayıt</span>
              <div className="pagination-controls">
                <button type="button" className="secondary-btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Önceki
                </button>
                <span className="muted-text">Sayfa {page} / {Math.max(1, Math.ceil(total / pageSize))}</span>
                <button type="button" className="secondary-btn btn-sm" disabled={page * pageSize >= total} onClick={() => setPage((p) => p + 1)}>
                  Sonraki
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Detail View (12 Tabs) */}
      {selectedId && (
        <div className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <button type="button" className="secondary-btn" onClick={() => setSelectedId(null)}>
              ← Materyal Listesine Dön
            </button>
            {detail && canWrite && detail.status !== 'archived' && (
              <button
                type="button"
                className="secondary-btn"
                onClick={async () => {
                  await archivePlantMaterialApi(detail.id);
                  await loadDetail(detail.id);
                  await loadList();
                }}
              >
                Arşivle
              </button>
            )}
          </div>

          {detailLoading || !detail ? (
            <p className="muted">Materyal detayı yükleniyor...</p>
          ) : (
            <>
              <div style={{ marginBottom: '1rem' }}>
                <h3 style={{ margin: 0 }}>{detail.materialCode} — {detail.name}</h3>
                <div className="muted" style={{ marginTop: '0.25rem' }}>
                  {MATERIAL_TYPE_LABELS[detail.materialType] ?? detail.materialType} • {detail.scientificName ? formatScientificText(detail.scientificName) : 'Bilimsel ad belirtilmedi'} • Genotip: {detail.genotype || '-'} • Ploidi: {detail.ploidy || '-'} • Durum: {STATUS_LABELS[detail.status]}
                </div>
              </div>

              <div className="tab-row" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '1rem' }}>
                {(
                  [
                    ['overview', '1. Genel Bilgiler'],
                    ['pedigree', '2. Soy Ağacı'],
                    ['seed_lots', `3. Tohum Partileri (${detail.seedLots.length})`],
                    ['explants', `4. Eksplantlar (${detail.explants.length})`],
                    ['cultures', `5. In Vitro Kültürler (${detail.cultures.length})`],
                    ['regenerations', `6. Rejenerasyon (${detail.regenerations.length})`],
                    ['synthetic_seeds', `7. Sentetik Tohumlar (${detail.syntheticSeedBatches.length})`],
                    ['storage', `8. Saklama (${detail.storageRecords.length})`],
                    ['ploidy', `9. Ploidi & Doğrulama (${detail.ploidyVerifications.length})`],
                    ['experiments', `10. Deneyler (${detail.experimentLinks.length})`],
                    ['eln', '11. ELN Kayıtları'],
                    ['datasets', `12. Veri Setleri (${detail.datasetLinks.length})`],
                  ] as Array<[DetailTab, string]>
                ).map(([tabKey, label]) => (
                  <button
                    key={tabKey}
                    type="button"
                    className={`tab-btn ${activeTab === tabKey ? 'active' : ''}`}
                    onClick={() => setActiveTab(tabKey)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Tab 1: Overview & Samples */}
              {activeTab === 'overview' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="info-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
                    <div><strong>Cins / Tür / Alt Tür:</strong> {formatScientificText([detail.genus, detail.species, detail.subspecies].filter(Boolean).join(' ')) || '-'}</div>
                    <div><strong>Çeşit / Hat:</strong> {detail.cultivarOrLine || '-'}</div>
                    <div><strong>Genetik Kaynak:</strong> {detail.geneticSource || '-'}</div>
                    <div><strong>Temin Edilen Kurum/Kişi:</strong> {detail.providerInstitutionOrPerson || '-'}</div>
                    <div><strong>Temin / Giriş Tarihi:</strong> {detail.acquisitionDate || '-'} / {detail.labEntryDate || '-'}</div>
                    <div><strong>Sorumlu Araştırmacı:</strong> {detail.responsibleResearcherName}</div>
                    <div><strong>Proje:</strong> {detail.projectCode ? `${detail.projectCode} — ${detail.projectTitle}` : '-'}</div>
                    <div><strong>Açıklama:</strong> {detail.description || '-'}</div>
                  </div>

                  <TypedFieldsForm
                    entityType="plant_material"
                    entityId={detail.id}
                    canEdit={canWrite}
                  />

                  <div>
                    <h4>İlişkili Numuneler ({detail.linkedSamples.length})</h4>
                    {detail.linkedSamples.length > 0 && (
                      <ul>
                        {detail.linkedSamples.map((ls) => (
                          <li key={ls.id}>
                            <button type="button" className="link-btn" onClick={() => onOpenSample?.(ls.sampleId)}>
                              {ls.sampleCode} — {ls.sampleName}
                            </button>{' '}
                            ({ls.sampleStatus}) {ls.relationshipNote ? `— ${ls.relationshipNote}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                    {canWrite && (
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                        <select value={linkSampleId} onChange={(e) => setLinkSampleId(e.target.value)}>
                          <option value="">Numune seçin...</option>
                          {samplesList.map((s) => (
                            <option key={s.id} value={s.id}>{s.sampleCode} — {s.name}</option>
                          ))}
                        </select>
                        <input
                          type="text"
                          placeholder="İlişki notu..."
                          value={linkSampleNote}
                          onChange={(e) => setLinkSampleNote(e.target.value)}
                        />
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={!linkSampleId}
                          onClick={async () => {
                            await linkSampleToPlantMaterialApi(detail.id, { sampleId: linkSampleId, relationshipNote: linkSampleNote || null });
                            setLinkSampleId('');
                            setLinkSampleNote('');
                            await loadDetail(detail.id);
                          }}
                        >
                          Numune Bağla
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Tab 2: Pedigree */}
              {activeTab === 'pedigree' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h4 style={{ margin: 0 }}>Görsel Soy Ağacı</h4>
                    <label>
                      Kademeli Derinlik:{' '}
                      <select value={pedigreeDepth} onChange={(e) => setPedigreeDepth(Number(e.target.value))}>
                        <option value={2}>2 Seviye</option>
                        <option value={4}>4 Seviye</option>
                        <option value={6}>6 Seviye</option>
                        <option value={8}>8 Seviye</option>
                      </select>
                    </label>
                  </div>

                  {pedigree && renderPedigreeVisual(pedigree)}

                  <h4>Soy İlişkileri Listesi ({pedigree?.edges.length ?? 0})</h4>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Kaynak Materyal</th>
                          <th>İlişki Türü</th>
                          <th>Türetilen Materyal</th>
                          <th>Tarih</th>
                          <th>Deney / ELN</th>
                          <th>Açıklama</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(pedigree?.edges ?? []).map((edge) => (
                          <tr key={edge.id}>
                            <td>{edge.sourceMaterialCode} — {edge.sourceMaterialName}</td>
                            <td>{RELATIONSHIP_LABELS[edge.relationshipType]}</td>
                            <td>{edge.derivedMaterialCode} — {edge.derivedMaterialName}</td>
                            <td>{edge.operationDate}</td>
                            <td>{edge.experimentCode || '-'} / {edge.elnEntryCode || '-'}</td>
                            <td>{edge.description || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>Yeni Soy İlişkisi Ekle (Kaynak → {detail.materialCode})</h5>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <select value={relSourceId} onChange={(e) => setRelSourceId(e.target.value)}>
                          <option value="">Kaynak materyal seçin...</option>
                          {items.filter((i) => i.id !== detail.id).map((i) => (
                            <option key={i.id} value={i.id}>{i.materialCode} — {i.name}</option>
                          ))}
                        </select>
                        <select value={relType} onChange={(e) => setRelType(e.target.value as PlantMaterialRelationshipType)}>
                          {Object.entries(RELATIONSHIP_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>{v}</option>
                          ))}
                        </select>
                        <select value={relExpId} onChange={(e) => setRelExpId(e.target.value)}>
                          <option value="">Deney (opsiyonel)</option>
                          {experimentsList.map((ex) => (
                            <option key={ex.id} value={ex.id}>{ex.experimentCode}</option>
                          ))}
                        </select>
                        <select value={relElnId} onChange={(e) => setRelElnId(e.target.value)}>
                          <option value="">ELN (opsiyonel)</option>
                          {elnList.map((el) => (
                            <option key={el.id} value={el.id}>{el.entryCode}</option>
                          ))}
                        </select>
                        <input type="text" placeholder="Açıklama" value={relDesc} onChange={(e) => setRelDesc(e.target.value)} />
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={!relSourceId}
                          onClick={async () => {
                            try {
                              await createPlantMaterialRelationshipApi(detail.id, {
                                sourceMaterialId: relSourceId,
                                relationshipType: relType,
                                experimentId: relExpId || null,
                                elnEntryId: relElnId || null,
                                description: relDesc || null,
                              });
                              setRelSourceId('');
                              setRelDesc('');
                              await loadDetail(detail.id);
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Soy ilişkisi eklenemedi.');
                            }
                          }}
                        >
                          İlişki Ekle
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 3: Seed Lots */}
              {activeTab === 'seed_lots' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Parti Kodu</th>
                          <th>Miktar</th>
                          <th>Üretim Yılı</th>
                          <th>Konum / Sıcaklık</th>
                          <th>Çimlenme (%)</th>
                          <th>Canlılık</th>
                          <th>İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.seedLots.map((sl) => (
                          <tr key={sl.id}>
                            <td><strong>{sl.lotCode}</strong></td>
                            <td>{sl.quantity} {sl.unit}</td>
                            <td>{sl.productionYear ?? '-'}</td>
                            <td>{sl.storageLocationText || '-'} {sl.storageTemperature ? `(${sl.storageTemperature})` : ''}</td>
                            <td>{sl.germinationRate !== null ? `%${sl.germinationRate}` : '-'}</td>
                            <td>{sl.viabilityStatus}</td>
                            <td>
                              <button
                                type="button"
                                className="secondary-btn"
                                onClick={async () => {
                                  const res = await fetchSeedLotMovementsApi(sl.id);
                                  setSelectedLotMovements({ lotId: sl.id, lotCode: sl.lotCode, items: res.movements });
                                }}
                              >
                                Hareket Geçmişi
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {selectedLotMovements && (
                    <div className="ui-subtle-panel">
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong>{selectedLotMovements.lotCode} Hareket & Çimlenme Testi Geçmişi</strong>
                        <button type="button" className="secondary-btn" onClick={() => setSelectedLotMovements(null)}>Kapat</button>
                      </div>
                      <ul>
                        {selectedLotMovements.items.map((m) => (
                          <li key={m.id}>
                            [{m.occurredAt.slice(0, 10)}] <strong>{m.movementType}</strong>: {m.quantityBefore} → {m.quantityAfter} (Δ {m.quantityDelta})
                            {m.germinationRateRecorded !== null ? ` • Çimlenme: %${m.germinationRateRecorded}` : ''}
                            {m.notes ? ` — ${m.notes}` : ''} ({m.performedByName})
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {canWrite && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                      <div className="ui-subcard">
                        <h5>Yeni Tohum Partisi</h5>
                        <div style={{ display: 'grid', gap: '0.4rem' }}>
                          <input type="text" placeholder="Parti Kodu (örn. LOT-2026-01)" value={lotCode} onChange={(e) => setLotCode(e.target.value)} />
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <input type="number" placeholder="Miktar" value={lotQty} onChange={(e) => setLotQty(e.target.value)} />
                            <input type="text" placeholder="Birim" value={lotUnit} onChange={(e) => setLotUnit(e.target.value)} />
                            <input type="number" placeholder="Üretim Yılı" value={lotYear} onChange={(e) => setLotYear(e.target.value)} />
                          </div>
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <input type="text" placeholder="Depolama Konumu" value={lotLocText} onChange={(e) => setLotLocText(e.target.value)} />
                            <input type="text" placeholder="Sıcaklık" value={lotTemp} onChange={(e) => setLotTemp(e.target.value)} />
                            <input type="number" placeholder="Nem %" value={lotHumidity} onChange={(e) => setLotHumidity(e.target.value)} />
                            <input type="number" placeholder="Çimlenme %" value={lotGermRate} onChange={(e) => setLotGermRate(e.target.value)} />
                          </div>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!lotCode.trim()}
                            onClick={async () => {
                              await createSeedLotApi(detail.id, {
                                lotCode,
                                initialQuantity: Number(lotQty || 0),
                                unit: lotUnit || 'tohum',
                                productionYear: lotYear ? Number(lotYear) : null,
                                storageLocationText: lotLocText || null,
                                storageTemperature: lotTemp || null,
                                humidityPercent: lotHumidity ? Number(lotHumidity) : null,
                                germinationRate: lotGermRate ? Number(lotGermRate) : null,
                              });
                              setLotCode('');
                              await loadDetail(detail.id);
                            }}
                          >
                            Parti Oluştur
                          </button>
                        </div>
                      </div>

                      <div className="ui-subcard">
                        <h5>Tohum Hareketi / Çimlenme Testi Kaydet</h5>
                        <div style={{ display: 'grid', gap: '0.4rem' }}>
                          <select value={movLotId} onChange={(e) => setMovLotId(e.target.value)}>
                            <option value="">Parti seçin...</option>
                            {detail.seedLots.map((sl) => (
                              <option key={sl.id} value={sl.id}>{sl.lotCode} ({sl.quantity} {sl.unit})</option>
                            ))}
                          </select>
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <select value={movType} onChange={(e) => setMovType(e.target.value)}>
                              <option value="usage">Kullanım (-)</option>
                              <option value="sowing">Ekim (-)</option>
                              <option value="transfer">Transfer (-)</option>
                              <option value="disposal">İmha (-)</option>
                              <option value="loss">Kayıp (-)</option>
                              <option value="addition">Ekleme (+)</option>
                              <option value="germination_test">Çimlenme Testi</option>
                            </select>
                            <input type="number" placeholder="Miktar" value={movQty} onChange={(e) => setMovQty(e.target.value)} />
                            <input type="number" placeholder="Çimlenme %" value={movGermRate} onChange={(e) => setMovGermRate(e.target.value)} />
                          </div>
                          <input type="text" placeholder="Not" value={movNotes} onChange={(e) => setMovNotes(e.target.value)} />
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!movLotId}
                            onClick={async () => {
                              try {
                                await recordSeedLotMovementApi(movLotId, {
                                  movementType: movType,
                                  quantityChange: Number(movQty || 0),
                                  germinationRate: movGermRate ? Number(movGermRate) : null,
                                  notes: movNotes || null,
                                });
                                setMovNotes('');
                                await loadDetail(detail.id);
                              } catch (err) {
                                setError(err instanceof Error ? err.message : 'Tohum hareketi kaydedilemedi.');
                              }
                            }}
                          >
                            Hareket Kaydet
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 4: Explants */}
              {activeTab === 'explants' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Eksplant Kodu</th>
                          <th>Tür</th>
                          <th>Tohum Partisi</th>
                          <th>Numune</th>
                          <th>Alınma Tarihi</th>
                          <th>Sterilizasyon</th>
                          <th>Deney / ELN</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.explants.map((ex) => (
                          <tr key={ex.id}>
                            <td><strong>{ex.explantCode}</strong></td>
                            <td>{EXPLANT_TYPE_LABELS[ex.explantType] ?? ex.explantType}</td>
                            <td>{ex.seedLotCode || '-'}</td>
                            <td>{ex.sampleCode || '-'}</td>
                            <td>{ex.collectionDate}</td>
                            <td>{ex.sterilizationMethod || '-'}</td>
                            <td>{ex.experimentCode || '-'} / {ex.elnEntryCode || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>Yeni Eksplant Kaydı</h5>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <input type="text" placeholder="Eksplant Kodu" value={explantCode} onChange={(e) => setExplantCode(e.target.value)} />
                        <select value={explantType} onChange={(e) => setExplantType(e.target.value)}>
                          {Object.entries(EXPLANT_TYPE_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>{v}</option>
                          ))}
                        </select>
                        <select value={explantSeedLotId} onChange={(e) => setExplantSeedLotId(e.target.value)}>
                          <option value="">Tohum Partisi (opsiyonel)</option>
                          {detail.seedLots.map((sl) => (
                            <option key={sl.id} value={sl.id}>{sl.lotCode}</option>
                          ))}
                        </select>
                        <select value={explantSampleId} onChange={(e) => setExplantSampleId(e.target.value)}>
                          <option value="">Numune (opsiyonel)</option>
                          {samplesList.map((s) => (
                            <option key={s.id} value={s.id}>{s.sampleCode}</option>
                          ))}
                        </select>
                        <input type="text" placeholder="Sterilizasyon yöntemi" value={explantSteril} onChange={(e) => setExplantSteril(e.target.value)} />
                        <select value={explantExpId} onChange={(e) => setExplantExpId(e.target.value)}>
                          <option value="">Deney (opsiyonel)</option>
                          {experimentsList.map((ex) => (
                            <option key={ex.id} value={ex.id}>{ex.experimentCode}</option>
                          ))}
                        </select>
                        <select value={explantElnId} onChange={(e) => setExplantElnId(e.target.value)}>
                          <option value="">ELN (opsiyonel)</option>
                          {elnList.map((el) => (
                            <option key={el.id} value={el.id}>{el.entryCode}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={!explantCode.trim()}
                          onClick={async () => {
                            await createPlantExplantApi(detail.id, {
                              explantCode,
                              explantType,
                              seedLotId: explantSeedLotId || null,
                              sampleId: explantSampleId || null,
                              sterilizationMethod: explantSteril || null,
                              experimentId: explantExpId || null,
                              elnEntryId: explantElnId || null,
                            });
                            setExplantCode('');
                            await loadDetail(detail.id);
                          }}
                        >
                          Eksplant Ekle
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 5: In Vitro Cultures */}
              {activeTab === 'cultures' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Kültür Kodu</th>
                          <th>Tip</th>
                          <th>Önceki Kültür</th>
                          <th>Besi Ortamı & PGR</th>
                          <th>Alt Kültür</th>
                          <th>Sıcaklık / Fotoperiyot</th>
                          <th>Durum</th>
                          <th>İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.cultures.map((c) => (
                          <tr key={c.id}>
                            <td><strong>{c.cultureCode}</strong></td>
                            <td>{CULTURE_TYPE_LABELS[c.cultureType] ?? c.cultureType}</td>
                            <td>{c.parentCultureCode || '-'}</td>
                            <td>{c.mediaName} {c.plantGrowthRegulators ? `(${c.plantGrowthRegulators})` : ''}</td>
                            <td>{c.subcultureCount}</td>
                            <td>{c.temperatureC ?? '-'} °C / {c.photoperiod || '-'}</td>
                            <td>
                              {canWrite ? (
                                <select
                                  value={c.status}
                                  onChange={async (e) => {
                                    await updateInVitroCultureApi(c.id, { status: e.target.value });
                                    await loadDetail(detail.id);
                                  }}
                                >
                                  {Object.entries(CULTURE_STATUS_LABELS).map(([k, v]) => (
                                    <option key={k} value={k}>{v}</option>
                                  ))}
                                </select>
                              ) : (
                                CULTURE_STATUS_LABELS[c.status] ?? c.status
                              )}
                            </td>
                            <td>
                              {canWrite && (
                                <button type="button" className="secondary-btn" onClick={() => setSubParentId(c.id)}>
                                  Alt Kültür Başlat
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {detail.subcultureEvents.length > 0 && (
                    <div>
                      <h5>Alt Kültür Zinciri ({detail.subcultureEvents.length})</h5>
                      <ul>
                        {detail.subcultureEvents.map((se) => (
                          <li key={se.id}>
                            [{se.subcultureDate}] {se.previousCultureCode} → <strong>{se.newCultureCode}</strong> (Ortam: {se.newMediaName}) {se.transferredAmount ? `• Miktar: ${se.transferredAmount}` : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {canWrite && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                      <div className="ui-subcard">
                        <h5>Yeni In Vitro Kültür Başlat</h5>
                        <div style={{ display: 'grid', gap: '0.4rem' }}>
                          <input type="text" placeholder="Kültür Kodu" value={cultCode} onChange={(e) => setCultCode(e.target.value)} />
                          <select value={cultExplantId} onChange={(e) => setCultExplantId(e.target.value)}>
                            <option value="">Kaynak Eksplant (opsiyonel)</option>
                            {detail.explants.map((ex) => (
                              <option key={ex.id} value={ex.id}>{ex.explantCode}</option>
                            ))}
                          </select>
                          <select value={cultType} onChange={(e) => setCultType(e.target.value)}>
                            {Object.entries(CULTURE_TYPE_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>{v}</option>
                            ))}
                          </select>
                          <input type="text" placeholder="Besi ortamı" value={cultMedia} onChange={(e) => setCultMedia(e.target.value)} />
                          <input type="text" placeholder="Büyüme düzenleyiciler (PGR)" value={cultPgr} onChange={(e) => setCultPgr(e.target.value)} />
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <input type="number" placeholder="Sıcaklık °C" value={cultTemp} onChange={(e) => setCultTemp(e.target.value)} />
                            <input type="text" placeholder="Fotoperiyot" value={cultPhoto} onChange={(e) => setCultPhoto(e.target.value)} />
                          </div>
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <select value={cultExpId} onChange={(e) => setCultExpId(e.target.value)}>
                              <option value="">Deney (opsiyonel)</option>
                              {experimentsList.map((ex) => (
                                <option key={ex.id} value={ex.id}>{ex.experimentCode}</option>
                              ))}
                            </select>
                            <select value={cultElnId} onChange={(e) => setCultElnId(e.target.value)}>
                              <option value="">ELN (opsiyonel)</option>
                              {elnList.map((el) => (
                                <option key={el.id} value={el.id}>{el.entryCode}</option>
                              ))}
                            </select>
                          </div>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!cultCode.trim() || !cultMedia.trim()}
                            onClick={async () => {
                              await createInVitroCultureApi(detail.id, {
                                cultureCode: cultCode,
                                explantId: cultExplantId || null,
                                cultureType: cultType,
                                mediaName: cultMedia,
                                plantGrowthRegulators: cultPgr || null,
                                temperatureC: cultTemp ? Number(cultTemp) : null,
                                photoperiod: cultPhoto || null,
                                experimentId: cultExpId || null,
                                elnEntryId: cultElnId || null,
                              });
                              setCultCode('');
                              await loadDetail(detail.id);
                            }}
                          >
                            Kültür Başlat
                          </button>
                        </div>
                      </div>

                      <div className="ui-subcard">
                        <h5>Alt Kültür İşlemi</h5>
                        <div style={{ display: 'grid', gap: '0.4rem' }}>
                          <select value={subParentId} onChange={(e) => setSubParentId(e.target.value)}>
                            <option value="">Önceki kültürü seçin...</option>
                            {detail.cultures.map((c) => (
                              <option key={c.id} value={c.id}>{c.cultureCode} (Alt kültür: {c.subcultureCount})</option>
                            ))}
                          </select>
                          <input type="text" placeholder="Yeni Kültür Kodu" value={subNewCode} onChange={(e) => setSubNewCode(e.target.value)} />
                          <input type="text" placeholder="Yeni Besi Ortamı" value={subNewMedia} onChange={(e) => setSubNewMedia(e.target.value)} />
                          <input type="text" placeholder="Aktarılan Miktar" value={subAmount} onChange={(e) => setSubAmount(e.target.value)} />
                          <select value={subElnId} onChange={(e) => setSubElnId(e.target.value)}>
                            <option value="">ELN (opsiyonel)</option>
                            {elnList.map((el) => (
                              <option key={el.id} value={el.id}>{el.entryCode}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!subParentId || !subNewCode.trim()}
                            onClick={async () => {
                              await createSubcultureApi(subParentId, {
                                newCultureCode: subNewCode,
                                newMediaName: subNewMedia,
                                transferredAmount: subAmount || null,
                                elnEntryId: subElnId || null,
                              });
                              setSubNewCode('');
                              await loadDetail(detail.id);
                            }}
                          >
                            Alt Kültür Oluştur
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 6: Regenerations */}
              {activeTab === 'regenerations' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Rejenerant Kodu</th>
                          <th>Kaynak Kültür</th>
                          <th>Bağımsız Materyal</th>
                          <th>Tarih</th>
                          <th>Sürgün</th>
                          <th>Köklenme</th>
                          <th>Aklimatizasyon</th>
                          <th>Ploidi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.regenerations.map((r) => (
                          <tr key={r.id}>
                            <td><strong>{r.regenerantCode}</strong></td>
                            <td>{r.sourceCultureCode}</td>
                            <td>
                              {r.regenerantMaterialId ? (
                                <button type="button" className="link-btn" onClick={() => setSelectedId(r.regenerantMaterialId!)}>
                                  {r.regenerantMaterialCode}
                                </button>
                              ) : '-'}
                            </td>
                            <td>{r.regenerationDate}</td>
                            <td>{r.shootCount ?? '-'}</td>
                            <td>{r.rootingStatus || '-'}</td>
                            <td>{r.acclimatizationStatus || '-'}</td>
                            <td>{r.ploidy || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>Yeni Rejenerant Bitki Kaydet (Bağımsız Materyal Kimliğiyle)</h5>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <input type="text" placeholder="Rejenerant Kodu" value={regCode} onChange={(e) => setRegCode(e.target.value)} />
                        <select value={regCultureId} onChange={(e) => setRegCultureId(e.target.value)}>
                          <option value="">Kaynak Kültür seçin...</option>
                          {detail.cultures.map((c) => (
                            <option key={c.id} value={c.id}>{c.cultureCode}</option>
                          ))}
                        </select>
                        <input type="text" placeholder="Rejenerasyon Yöntemi" value={regMethod} onChange={(e) => setRegMethod(e.target.value)} />
                        <input type="number" placeholder="Sürgün Sayısı" value={regShoots} onChange={(e) => setRegShoots(e.target.value)} />
                        <input type="text" placeholder="Köklenme" value={regRooting} onChange={(e) => setRegRooting(e.target.value)} />
                        <input type="text" placeholder="Aklimatizasyon" value={regAcclim} onChange={(e) => setRegAcclim(e.target.value)} />
                        <input type="text" placeholder="Ploidi" value={regPloidy} onChange={(e) => setRegPloidy(e.target.value)} />
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={!regCode.trim() || !regCultureId}
                          onClick={async () => {
                            await createPlantRegenerationApi(detail.id, {
                              regenerantCode: regCode,
                              sourceCultureId: regCultureId,
                              regenerationMethod: regMethod || null,
                              shootCount: regShoots ? Number(regShoots) : null,
                              rootingStatus: regRooting || null,
                              acclimatizationStatus: regAcclim || null,
                              ploidy: regPloidy || null,
                              createIndependentMaterial: true,
                            });
                            setRegCode('');
                            await loadDetail(detail.id);
                          }}
                        >
                          Rejenerant Kaydet
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 7: Synthetic Seeds */}
              {activeTab === 'synthetic_seeds' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Parti Kodu</th>
                          <th>Kapsül Matriksi</th>
                          <th>Aljinat / CaCl2</th>
                          <th>Saklama</th>
                          <th>Miktar</th>
                          <th>Canlılık / Dönüşüm</th>
                          <th>Testler</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.syntheticSeedBatches.map((b) => (
                          <tr key={b.id}>
                            <td><strong>{b.batchCode}</strong></td>
                            <td>{b.capsuleMatrix}</td>
                            <td>{b.sodiumAlginateConcentration || '-'} / {b.calciumChlorideConcentration || '-'}</td>
                            <td>{b.storageTemperature || '-'} ({b.storageDuration || '-'})</td>
                            <td>{b.batchQuantity}</td>
                            <td>{b.viabilityStatus || '-'} / {b.conversionStatus || '-'}</td>
                            <td>
                              <button
                                type="button"
                                className="secondary-btn"
                                onClick={async () => {
                                  const res = await fetchSyntheticSeedTestsApi(b.id);
                                  setSelectedSynBatchTests({ batchId: b.id, batchCode: b.batchCode, items: res.tests });
                                }}
                              >
                                Test Geçmişi
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {selectedSynBatchTests && (
                    <div className="ui-subtle-panel">
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong>{selectedSynBatchTests.batchCode} Canlılık ve Dönüşüm Test Geçmişi</strong>
                        <button type="button" className="secondary-btn" onClick={() => setSelectedSynBatchTests(null)}>Kapat</button>
                      </div>
                      <ul>
                        {selectedSynBatchTests.items.map((t) => (
                          <li key={t.id}>
                            [{t.testDate}] Canlılık: %{t.viabilityPercent ?? '-'} • Dönüşüm: %{t.conversionPercent ?? '-'} • Bütünlük: {t.capsuleIntegrity || '-'} ({t.performedByName})
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {canWrite && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                      <div className="ui-subcard">
                        <h5>Yeni Sentetik Tohum Partisi</h5>
                        <div style={{ display: 'grid', gap: '0.4rem' }}>
                          <input type="text" placeholder="Parti Kodu" value={synCode} onChange={(e) => setSynCode(e.target.value)} />
                          <input type="text" placeholder="Kapsül Matriksi" value={synMatrix} onChange={(e) => setSynMatrix(e.target.value)} />
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <input type="text" placeholder="Sodyum Aljinat" value={synAlg} onChange={(e) => setSynAlg(e.target.value)} />
                            <input type="text" placeholder="CaCl2" value={synCacl} onChange={(e) => setSynCacl(e.target.value)} />
                            <input type="text" placeholder="Sertleştirme" value={synHard} onChange={(e) => setSynHard(e.target.value)} />
                          </div>
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <input type="text" placeholder="Saklama Sıcaklığı" value={synTemp} onChange={(e) => setSynTemp(e.target.value)} />
                            <input type="number" placeholder="Parti Miktarı" value={synQty} onChange={(e) => setSynQty(e.target.value)} />
                          </div>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!synCode.trim() || !synMatrix.trim()}
                            onClick={async () => {
                              await createSyntheticSeedBatchApi(detail.id, {
                                batchCode: synCode,
                                capsuleMatrix: synMatrix,
                                sodiumAlginateConcentration: synAlg || null,
                                calciumChlorideConcentration: synCacl || null,
                                hardeningDuration: synHard || null,
                                storageTemperature: synTemp || null,
                                batchQuantity: Number(synQty || 0),
                              });
                              setSynCode('');
                              await loadDetail(detail.id);
                            }}
                          >
                            Sentetik Tohum Partisi Oluştur
                          </button>
                        </div>
                      </div>

                      <div className="ui-subcard">
                        <h5>Canlılık / Dönüşüm Testi Ekle</h5>
                        <div style={{ display: 'grid', gap: '0.4rem' }}>
                          <select value={synTestBatchId} onChange={(e) => setSynTestBatchId(e.target.value)}>
                            <option value="">Parti seçin...</option>
                            {detail.syntheticSeedBatches.map((b) => (
                              <option key={b.id} value={b.id}>{b.batchCode}</option>
                            ))}
                          </select>
                          <div style={{ display: 'flex', gap: '0.4rem' }}>
                            <input type="number" placeholder="Canlılık %" value={synTestViability} onChange={(e) => setSynTestViability(e.target.value)} />
                            <input type="number" placeholder="Dönüşüm %" value={synTestConversion} onChange={(e) => setSynTestConversion(e.target.value)} />
                          </div>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!synTestBatchId}
                            onClick={async () => {
                              await createSyntheticSeedTestApi(synTestBatchId, {
                                viabilityPercent: synTestViability ? Number(synTestViability) : null,
                                conversionPercent: synTestConversion ? Number(synTestConversion) : null,
                              });
                              await loadDetail(detail.id);
                            }}
                          >
                            Test Sonucu Kaydet
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 8: Storage & Conservation */}
              {activeTab === 'storage' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Saklama Türü</th>
                          <th>Konum / Kriyo Hiyerarşisi</th>
                          <th>Sıcaklık</th>
                          <th>Miktar</th>
                          <th>Kontrol Tarihi</th>
                          <th>Durum</th>
                          <th>İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.storageRecords.map((sr) => (
                          <tr key={sr.id}>
                            <td>{STORAGE_TYPE_LABELS[sr.storageType] ?? sr.storageType}</td>
                            <td>
                              {sr.storageLocationText || '-'}
                              {sr.cryoTank ? (
                                <div className="muted" style={{ fontSize: '0.8rem' }}>
                                  Tank: {sr.cryoTank} / Raf: {sr.cryoRack || '-'} / Kutu: {sr.cryoBox || '-'} / Tüp: {sr.cryoTube || '-'}
                                </div>
                              ) : null}
                            </td>
                            <td>{sr.temperatureC !== null ? `${sr.temperatureC} °C` : '-'}</td>
                            <td>{sr.quantity} {sr.unit || ''}</td>
                            <td>{sr.nextCheckDate || '-'}</td>
                            <td>{sr.status}</td>
                            <td>
                              {canWrite && (
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  onClick={async () => {
                                    await recordMaterialStorageMovementApi(sr.id, {
                                      movementType: 'check',
                                      notes: 'Periyodik saklama kontrolü yapıldı',
                                    });
                                    await loadDetail(detail.id);
                                  }}
                                >
                                  Kontrol Et
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>Yeni Saklama / Muhafaza Kaydı</h5>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <select value={stType} onChange={(e) => setStType(e.target.value)}>
                          {Object.entries(STORAGE_TYPE_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>{v}</option>
                          ))}
                        </select>
                        <input type="text" placeholder="Konum" value={stLocText} onChange={(e) => setStLocText(e.target.value)} />
                        <input type="text" placeholder="Kriyo Tank" value={stTank} onChange={(e) => setStTank(e.target.value)} />
                        <input type="text" placeholder="Raf" value={stRack} onChange={(e) => setStRack(e.target.value)} />
                        <input type="text" placeholder="Kutu" value={stBox} onChange={(e) => setStBox(e.target.value)} />
                        <input type="text" placeholder="Tüp" value={stTube} onChange={(e) => setStTube(e.target.value)} />
                        <input type="number" placeholder="Sıcaklık °C" value={stTemp} onChange={(e) => setStTemp(e.target.value)} />
                        <input type="date" title="Sonraki kontrol tarihi" value={stNextCheck} onChange={(e) => setStNextCheck(e.target.value)} />
                        <input type="number" placeholder="Miktar" value={stQty} onChange={(e) => setStQty(e.target.value)} />
                        <input type="text" placeholder="Birim" value={stUnit} onChange={(e) => setStUnit(e.target.value)} />
                        <button
                          type="button"
                          className="primary-btn"
                          onClick={async () => {
                            await createMaterialStorageRecordApi(detail.id, {
                              storageType: stType,
                              storageLocationText: stLocText || null,
                              cryoTank: stTank || null,
                              cryoRack: stRack || null,
                              cryoBox: stBox || null,
                              cryoTube: stTube || null,
                              temperatureC: stTemp ? Number(stTemp) : null,
                              nextCheckDate: stNextCheck || null,
                              quantity: Number(stQty || 0),
                              unit: stUnit || null,
                            });
                            await loadDetail(detail.id);
                          }}
                        >
                          Saklama Kaydı Ekle
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 9: Ploidy & Genetic Verification */}
              {activeTab === 'ploidy' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Test Türü</th>
                          <th>Tarih</th>
                          <th>Yöntem</th>
                          <th>Sonuç</th>
                          <th>Ploidi</th>
                          <th>Durum</th>
                          <th>Veri Seti</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.ploidyVerifications.map((pv) => (
                          <tr key={pv.id}>
                            <td>{PLOIDY_TEST_LABELS[pv.testType] ?? pv.testType}</td>
                            <td>{pv.testDate}</td>
                            <td>{pv.methodUsed || '-'}</td>
                            <td>{pv.resultSummary}</td>
                            <td><strong>{pv.ploidyResult || '-'}</strong></td>
                            <td>{pv.verificationStatus}</td>
                            <td>{pv.datasetCode || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>Yeni Ploidi / Genetik Doğrulama Kaydı (Geçmiş Korunur)</h5>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <select value={plType} onChange={(e) => setPlType(e.target.value)}>
                          {Object.entries(PLOIDY_TEST_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>{v}</option>
                          ))}
                        </select>
                        <input type="text" placeholder="Yöntem" value={plMethod} onChange={(e) => setPlMethod(e.target.value)} />
                        <input type="text" placeholder="Sonuç Özeti" value={plResult} onChange={(e) => setPlResult(e.target.value)} />
                        <input type="text" placeholder="Ploidi (örn. 2n = 2x)" value={plPloidy} onChange={(e) => setPlPloidy(e.target.value)} />
                        <select value={plDatasetId} onChange={(e) => setPlDatasetId(e.target.value)}>
                          <option value="">Veri Seti (opsiyonel)</option>
                          {datasetsList.map((d) => (
                            <option key={d.id} value={d.id}>{d.datasetCode}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={!plResult.trim()}
                          onClick={async () => {
                            await createPloidyVerificationApi(detail.id, {
                              testType: plType,
                              methodUsed: plMethod || null,
                              resultSummary: plResult,
                              ploidyResult: plPloidy || null,
                              datasetId: plDatasetId || null,
                            });
                            setPlResult('');
                            await loadDetail(detail.id);
                          }}
                        >
                          Doğrulama Kaydet
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 10: Experiments */}
              {activeTab === 'experiments' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <ul>
                    {detail.experimentLinks.map((el) => (
                      <li key={el.id}>
                        <button type="button" className="link-btn" onClick={() => onOpenExperiment?.(el.experimentId)}>
                          {el.experimentCode} — {el.experimentTitle}
                        </button>{' '}
                        ({el.roleInExperiment}) {el.seedLotCode ? `• Tohum: ${el.seedLotCode}` : ''} {el.cultureCode ? `• Kültür: ${el.cultureCode}` : ''}
                      </li>
                    ))}
                  </ul>
                  {canWrite && (
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <select value={linkExpId} onChange={(e) => setLinkExpId(e.target.value)}>
                        <option value="">Deney seçin...</option>
                        {experimentsList.map((ex) => (
                          <option key={ex.id} value={ex.id}>{ex.experimentCode} — {ex.title}</option>
                        ))}
                      </select>
                      <input type="text" placeholder="Deneydeki rolü" value={linkExpRole} onChange={(e) => setLinkExpRole(e.target.value)} />
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={!linkExpId}
                        onClick={async () => {
                          await linkMaterialToExperimentApi(detail.id, {
                            experimentId: linkExpId,
                            roleInExperiment: linkExpRole || 'tested_material',
                          });
                          setLinkExpId('');
                          await loadDetail(detail.id);
                        }}
                      >
                        Deneye Bağla
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 11: ELN Records */}
              {activeTab === 'eln' && (
                <div>
                  <p className="muted">Soy ilişkileri, eksplantlar, kültürler, alt kültürler, rejenerasyon ve doğrulamalara bağlı ELN kayıtları:</p>
                  <ul>
                    {[
                      ...detail.ancestors.filter((a) => a.elnEntryId).map((a) => ({ id: a.elnEntryId!, code: a.elnEntryCode!, ctx: `Soy (${a.relationshipType})` })),
                      ...detail.explants.filter((x) => x.elnEntryId).map((x) => ({ id: x.elnEntryId!, code: x.elnEntryCode!, ctx: `Eksplant (${x.explantCode})` })),
                      ...detail.cultures.filter((c) => c.elnEntryId).map((c) => ({ id: c.elnEntryId!, code: c.elnEntryCode!, ctx: `Kültür (${c.cultureCode})` })),
                      ...detail.regenerations.filter((r) => r.elnEntryId).map((r) => ({ id: r.elnEntryId!, code: r.elnEntryCode!, ctx: `Rejenerasyon (${r.regenerantCode})` })),
                      ...detail.ploidyVerifications.filter((p) => p.elnEntryId).map((p) => ({ id: p.elnEntryId!, code: p.elnEntryCode!, ctx: `Ploidi (${p.testType})` })),
                    ].map((entry, idx) => (
                      <li key={`${entry.id}-${idx}`}>
                        <button type="button" className="link-btn" onClick={() => onOpenElnEntry?.(entry.id)}>
                          {entry.code}
                        </button>{' '}
                        — {entry.ctx}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Tab 12: Datasets */}
              {activeTab === 'datasets' && (
                <div style={{ display: 'grid', gap: '1rem' }}>
                  <ul>
                    {detail.datasetLinks.map((dl) => (
                      <li key={dl.id}>
                        <button type="button" className="link-btn" onClick={() => onOpenDataset?.(dl.datasetId)}>
                          {dl.datasetCode} — {dl.datasetTitle}
                        </button>{' '}
                        ({dl.datasetStatus}) {dl.cultureStage ? `• Aşama: ${dl.cultureStage}` : ''}
                      </li>
                    ))}
                  </ul>
                  {canWrite && (
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <select value={linkDsId} onChange={(e) => setLinkDsId(e.target.value)}>
                        <option value="">Veri seti seçin...</option>
                        {datasetsList.map((d) => (
                          <option key={d.id} value={d.id}>{d.datasetCode} — {d.title}</option>
                        ))}
                      </select>
                      <input type="text" placeholder="Kültür aşaması" value={linkDsStage} onChange={(e) => setLinkDsStage(e.target.value)} />
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={!linkDsId}
                        onClick={async () => {
                          await linkMaterialToDatasetApi(detail.id, {
                            datasetId: linkDsId,
                            cultureStage: linkDsStage || null,
                          });
                          setLinkDsId('');
                          setLinkDsStage('');
                          await loadDetail(detail.id);
                        }}
                      >
                        Veri Setine Bağla
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Create Material Modal */}
      {showCreateModal && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: '640px', width: '95%' }}>
            <h3>Yeni Bitkisel Genetik Materyal</h3>
            {error && <div className="error-banner" role="alert">{error}</div>}
            <form onSubmit={handleCreateMaterial} style={{ display: 'grid', gap: '0.75rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)', gap: '0.6rem' }}>
                <input type="text" required placeholder="Materyal Kodu (örn. KH570)" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
                <input type="text" required placeholder="Materyal Adı" value={newName} onChange={(e) => setNewName(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.6rem' }}>
                <select value={newType} onChange={(e) => setNewType(e.target.value)}>
                  {Object.entries(MATERIAL_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                  <option value="__custom__">+ Özel Tür Tanımla</option>
                </select>
                {newType === '__custom__' ? (
                  <input type="text" required placeholder="Özel tür kodu (örn. mutant_line)" value={newCustomType} onChange={(e) => setNewCustomType(e.target.value)} />
                ) : (
                  <input type="text" placeholder="Bilimsel Ad (örn. Zea mays L.)" value={newScientificName} onChange={(e) => setNewScientificName(e.target.value)} />
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.6rem' }}>
                <input type="text" placeholder="Cins" value={newGenus} onChange={(e) => setNewGenus(e.target.value)} />
                <input type="text" placeholder="Tür" value={newSpecies} onChange={(e) => setNewSpecies(e.target.value)} />
                <input type="text" placeholder="Çeşit / Hat" value={newCultivar} onChange={(e) => setNewCultivar(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.6rem' }}>
                <input type="text" placeholder="Genotip" value={newGenotype} onChange={(e) => setNewGenotype(e.target.value)} />
                <input type="text" placeholder="Ploidi (örn. 2n = 2x)" value={newPloidy} onChange={(e) => setNewPloidy(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.6rem' }}>
                <input type="text" placeholder="Genetik Kaynak" value={newSource} onChange={(e) => setNewSource(e.target.value)} />
                <input type="text" placeholder="Temin Edilen Kurum / Kişi" value={newProvider} onChange={(e) => setNewProvider(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.6rem' }}>
                <select value={newProjectId} onChange={(e) => setNewProjectId(e.target.value)}>
                  <option value="">Proje (opsiyonel)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
                  ))}
                </select>
                <select value={newSampleId} onChange={(e) => setNewSampleId(e.target.value)}>
                  <option value="">Birincil Numune (opsiyonel)</option>
                  {samplesList.map((s) => (
                    <option key={s.id} value={s.id}>{s.sampleCode} — {s.name}</option>
                  ))}
                </select>
              </div>
              <textarea rows={2} placeholder="Açıklama" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
              <TypedFieldsForm
                entityType="plant_material"
                entityId={null}
                canEdit={canWrite}
                hideSubmitButton
                onDraftValuesChange={(values, err) => {
                  setCreateFieldDrafts(values);
                  setCreateFieldError(err);
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="secondary-btn" onClick={handleCloseCreateModal}>İptal</button>
                <button type="submit" className="primary-btn">
                  {pendingCreatedMaterial ? 'Özel Alanları Tekrar Kaydet' : 'Oluştur'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
