import React, { useCallback, useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { BulkCsvImportDrawer } from './BulkCsvImportDrawer.js';
import { LabelPrintDrawer } from './LabelPrintDrawer.js';
import { CONTAMINATION_AGENT_KEYS, MediaRecipesPanel } from './MediaRecipesPanel.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import { useI18n } from '../i18n/index.js';
import type { trPlantMaterials } from '../i18n/locales/tr/plantMaterials.js';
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
  deletePlantMaterialApi,
  listDatasetsApi,
  listMediaBatchesApi,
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
  unarchivePlantMaterialApi,
  updateInVitroCultureApi,
  updatePlantMaterialApi,
} from '../api/client.js';
import type {
  ContaminationAgent,
  DatasetSummaryItem,
  ElnEntryItem,
  ExperimentSummaryItem,
  LabRole,
  MediaBatchItem,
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

type PlantMaterialsKey = keyof typeof trPlantMaterials;

const MATERIAL_TYPE_KEYS: Record<string, PlantMaterialsKey> = {
  germplasm_accession: 'plantMaterials.materialType.germplasm_accession',
  breeding_line: 'plantMaterials.materialType.breeding_line',
  cultivar: 'plantMaterials.materialType.cultivar',
  hybrid: 'plantMaterials.materialType.hybrid',
  rootstock: 'plantMaterials.materialType.rootstock',
  donor_plant: 'plantMaterials.materialType.donor_plant',
  seed_material: 'plantMaterials.materialType.seed_material',
  tissue_culture_line: 'plantMaterials.materialType.tissue_culture_line',
  regenerant_plant: 'plantMaterials.materialType.regenerant_plant',
  other: 'plantMaterials.materialType.other',
};

const STATUS_KEYS: Record<PlantMaterialStatus, PlantMaterialsKey> = {
  active: 'plantMaterials.status.active',
  in_culture: 'plantMaterials.status.in_culture',
  regenerating: 'plantMaterials.status.regenerating',
  stored: 'plantMaterials.status.stored',
  depleted: 'plantMaterials.status.depleted',
  archived: 'plantMaterials.status.archived',
};

const RELATIONSHIP_KEYS: Record<PlantMaterialRelationshipType, PlantMaterialsKey> = {
  maternal_parent: 'plantMaterials.relationship.maternal_parent',
  paternal_parent: 'plantMaterials.relationship.paternal_parent',
  cross_progeny: 'plantMaterials.relationship.cross_progeny',
  selfing_progeny: 'plantMaterials.relationship.selfing_progeny',
  selection: 'plantMaterials.relationship.selection',
  mutation_or_transformation: 'plantMaterials.relationship.mutation_or_transformation',
  tissue_culture_derived: 'plantMaterials.relationship.tissue_culture_derived',
  regeneration_derived: 'plantMaterials.relationship.regeneration_derived',
  subculture_or_propagation: 'plantMaterials.relationship.subculture_or_propagation',
};

const EXPLANT_TYPE_KEYS: Record<string, PlantMaterialsKey> = {
  immature_embryo: 'plantMaterials.explantType.immature_embryo',
  mature_embryo: 'plantMaterials.explantType.mature_embryo',
  leaf: 'plantMaterials.explantType.leaf',
  shoot_tip: 'plantMaterials.explantType.shoot_tip',
  meristem: 'plantMaterials.explantType.meristem',
  root: 'plantMaterials.explantType.root',
  hypocotyl: 'plantMaterials.explantType.hypocotyl',
  cotyledon: 'plantMaterials.explantType.cotyledon',
  anther: 'plantMaterials.explantType.anther',
  pollen: 'plantMaterials.explantType.pollen',
  other: 'plantMaterials.explantType.other',
};

const CULTURE_TYPE_KEYS: Record<string, PlantMaterialsKey> = {
  callus: 'plantMaterials.cultureType.callus',
  shoot: 'plantMaterials.cultureType.shoot',
  root: 'plantMaterials.cultureType.root',
  embryo: 'plantMaterials.cultureType.embryo',
  somatic_embryogenesis: 'plantMaterials.cultureType.somatic_embryogenesis',
  organogenesis: 'plantMaterials.cultureType.organogenesis',
  other: 'plantMaterials.cultureType.other',
};

const CULTURE_STATUS_KEYS: Record<string, PlantMaterialsKey> = {
  active: 'plantMaterials.cultureStatus.active',
  developing: 'plantMaterials.cultureStatus.developing',
  contaminated: 'plantMaterials.cultureStatus.contaminated',
  necrotic: 'plantMaterials.cultureStatus.necrotic',
  ready_for_regeneration: 'plantMaterials.cultureStatus.ready_for_regeneration',
  terminated: 'plantMaterials.cultureStatus.terminated',
  archived: 'plantMaterials.cultureStatus.archived',
};

const STORAGE_TYPE_KEYS: Record<string, PlantMaterialsKey> = {
  room_temperature: 'plantMaterials.storageType.room_temperature',
  cold_storage: 'plantMaterials.storageType.cold_storage',
  controlled_temperature: 'plantMaterials.storageType.controlled_temperature',
  deep_freezer: 'plantMaterials.storageType.deep_freezer',
  cryogenic: 'plantMaterials.storageType.cryogenic',
  in_vitro_slow_growth: 'plantMaterials.storageType.in_vitro_slow_growth',
  other: 'plantMaterials.storageType.other',
};

const PLOIDY_TEST_KEYS: Record<string, PlantMaterialsKey> = {
  chromosome_count: 'plantMaterials.ploidyTest.chromosome_count',
  flow_cytometry: 'plantMaterials.ploidyTest.flow_cytometry',
  molecular_marker: 'plantMaterials.ploidyTest.molecular_marker',
  pcr_verification: 'plantMaterials.ploidyTest.pcr_verification',
  phenotypic: 'plantMaterials.ploidyTest.phenotypic',
  other: 'plantMaterials.ploidyTest.other',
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
  const { t } = useI18n();
  const translateMap = (
    map: Record<string, PlantMaterialsKey>,
    value: string,
    fallback?: string
  ): string => {
    const key = map[value];
    return key ? t(key) : (fallback ?? value);
  };

  const canWrite = WRITE_ROLES.has(userRole) && moduleWritable;
  const isLabAdmin = userRole === 'lab_admin';
  const [editMaterialOpen, setEditMaterialOpen] = useState(false);
  const [editMaterialSaving, setEditMaterialSaving] = useState(false);
  const [editMaterialForm, setEditMaterialForm] = useState({ name: '', genotype: '', notes: '' });
  const [deleteMaterialOpen, setDeleteMaterialOpen] = useState(false);

  const [sectionView, setSectionView] = useState<'materials' | 'media' | 'contamination'>('materials');
  const [mediaBatchesList, setMediaBatchesList] = useState<MediaBatchItem[]>([]);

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
  const [labelDrawerOpen, setLabelDrawerOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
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
  const [lotUnit, setLotUnit] = useState(() => t('plantMaterials.seedLots.defaultUnit'));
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
  const [cultMediaBatchId, setCultMediaBatchId] = useState('');
  const [cultContamAgent, setCultContamAgent] = useState<ContaminationAgent>('none');
  const [cultPgr, setCultPgr] = useState('');
  const [cultTemp, setCultTemp] = useState('25');
  const [cultPhoto, setCultPhoto] = useState(() => t('plantMaterials.cultures.defaultPhotoperiod'));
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
  const [regRooting, setRegRooting] = useState(() => t('plantMaterials.regenerations.defaultRooting'));
  const [regAcclim, setRegAcclim] = useState(() => t('plantMaterials.regenerations.defaultAcclimatization'));
  const [regPloidy, setRegPloidy] = useState('');

  const [synCode, setSynCode] = useState('');
  const [synMatrix, setSynMatrix] = useState(() => t('plantMaterials.syntheticSeeds.defaultMatrix'));
  const [synAlg, setSynAlg] = useState(() => t('plantMaterials.syntheticSeeds.defaultAlginate'));
  const [synCacl, setSynCacl] = useState('100 mM CaCl2');
  const [synHard, setSynHard] = useState(() => t('plantMaterials.syntheticSeeds.defaultHardening'));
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
  const [stUnit, setStUnit] = useState(() => t('plantMaterials.storage.defaultUnit'));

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
      setError(err instanceof Error ? err.message : t('plantMaterials.error.loadList'));
    } finally {
      setLoading(false);
    }
  }, [labId, search, materialTypeFilter, genotypeFilter, projectFilter, statusFilter, storageTypeFilter, page, t]);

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
      const [detRes, pedRes, smpRes, expRes, elnRes, dsRes, mbRes] = await Promise.all([
        fetchPlantMaterialDetailApi(id),
        fetchPlantMaterialPedigreeApi(id, depth),
        fetchSamples({ pageSize: 100 }),
        fetchExperiments({ pageSize: 100 }),
        fetchElnEntries({ pageSize: 100 }),
        listDatasetsApi({ pageSize: 100 }),
        listMediaBatchesApi().catch(() => ({ items: [] as MediaBatchItem[] })),
      ]);
      setDetail(detRes.material);
      setPedigree(pedRes);
      setSamplesList(smpRes.items);
      setExperimentsList(expRes.items);
      setElnList(elnRes.items);
      setDatasetsList(dsRes.items);
      setMediaBatchesList(mbRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('plantMaterials.error.loadDetail'));
    } finally {
      setDetailLoading(false);
    }
  }, [pedigreeDepth, t]);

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
            fieldErr instanceof Error
              ? fieldErr.message
              : t('plantMaterials.error.customFieldsSaveFailed');
          setError(
            t('plantMaterials.error.createdButFieldsFailed', {
              code: createdMaterial.code,
              message: msg,
            })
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
      setError(err instanceof Error ? err.message : t('plantMaterials.error.createFailed'));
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
            <div className="summary-field-label">{t('plantMaterials.pedigree.ancestorsHeading')}</div>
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
                    {t('plantMaterials.pedigree.depthAncestor', { depth: n.depth })}{' '}
                    {n.genotype ? `• ${n.genotype}` : ''} {n.ploidy ? `• ${n.ploidy}` : ''}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {root && (
          <div className="ui-notice-success pedigree-root-card">
            <strong className="mono-code">{root.materialCode}</strong> — {root.name}{' '}
            <span className="badge badge-success">{t('plantMaterials.pedigree.selectedBadge')}</span>
            <div className="small-text">
              {translateMap(MATERIAL_TYPE_KEYS, root.materialType)}{' '}
              {root.genotype ? t('plantMaterials.pedigree.genotypeLabel', { genotype: root.genotype }) : ''}{' '}
              {root.ploidy ? t('plantMaterials.pedigree.ploidyLabel', { ploidy: root.ploidy }) : ''}
            </div>
          </div>
        )}

        {descendants.length > 0 && (
          <div>
            <div className="summary-field-label">{t('plantMaterials.pedigree.descendantsHeading')}</div>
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
                    {t('plantMaterials.pedigree.depthDescendant', { depth: n.depth })}{' '}
                    {n.genotype ? `• ${n.genotype}` : ''} {n.ploidy ? `• ${n.ploidy}` : ''}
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
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('plantMaterials.title')}</h2>
          <p className="section-subtitle">
            {formatScientificText(t('plantMaterials.subtitle'))}
          </p>
        </div>
        <div className="section-actions">
          {detail && detail.cultures.length > 0 && (
            <button
              type="button"
              className="secondary-btn"
              data-testid="plant-cultures-label-print-btn"
              onClick={() => setLabelDrawerOpen(true)}
            >
              {t('plantMaterials.btn.printLabels')}
            </button>
          )}
          {canWrite && (
            <>
              <button
                type="button"
                className="secondary-btn"
                data-testid="plant-csv-import-btn"
                onClick={() => setCsvImportOpen(true)}
              >
                {t('plantMaterials.btn.csvImport')}
              </button>
              <button type="button" className="primary-btn" onClick={() => setShowCreateModal(true)}>
                {t('plantMaterials.btn.newMaterial')}
              </button>
            </>
          )}
        </div>
      </div>

      {alerts.length > 0 && (
        <div className="alert-banner warning ui-notice-warning">
          <strong>{t('plantMaterials.alerts.storageTitle', { count: alerts.length })}</strong>{' '}
          {alerts.slice(0, 3).map((a) => (
            <span key={a.storageRecordId} className="pm-alert-item">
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
              (
              {a.alertSeverity === 'overdue'
                ? t('plantMaterials.alerts.overdueDays', { days: Math.abs(a.daysUntilDue) })
                : t('plantMaterials.alerts.dueInDays', { days: a.daysUntilDue })}
              )
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="error-banner pm-error-banner">
          {error}
        </div>
      )}

      {/* Top Section View Switcher (Phase 3B) */}
      <div className="phase3b-top-tabs">
        <button
          type="button"
          className={`detail-subtab-btn ${sectionView === 'materials' ? 'active' : ''}`}
          data-testid="plant-tab-materials"
          onClick={() => setSectionView('materials')}
        >
          {t('plantMaterials.sectionTab.materials')}
        </button>
        <button
          type="button"
          className={`detail-subtab-btn ${sectionView === 'media' ? 'active' : ''}`}
          data-testid="plant-tab-media"
          onClick={() => setSectionView('media')}
        >
          {t('plantMaterials.sectionTab.media')}
        </button>
        <button
          type="button"
          className={`detail-subtab-btn ${sectionView === 'contamination' ? 'active' : ''}`}
          data-testid="plant-tab-contamination"
          onClick={() => setSectionView('contamination')}
        >
          {t('plantMaterials.sectionTab.contamination')}
        </button>
      </div>

      {sectionView === 'media' && (
        <MediaRecipesPanel
          key="media-recipes"
          labId={labId}
          canWrite={canWrite}
          isLabAdmin={isLabAdmin}
          initialSubView="recipes"
          onBatchesChanged={setMediaBatchesList}
        />
      )}

      {sectionView === 'contamination' && (
        <MediaRecipesPanel
          key="media-contamination"
          labId={labId}
          canWrite={canWrite}
          isLabAdmin={isLabAdmin}
          initialSubView="contamination"
          onBatchesChanged={setMediaBatchesList}
        />
      )}

      {/* Main List View */}
      {sectionView === 'materials' && !selectedId && (
        <div className="panel">
          <div className="filter-bar pm-filter-bar">
            <input
              type="text"
              placeholder={t('plantMaterials.filter.searchPlaceholder')}
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
            <select value={materialTypeFilter} onChange={(e) => { setMaterialTypeFilter(e.target.value); setPage(1); }}>
              <option value="">{t('plantMaterials.filter.allMaterialTypes')}</option>
              {Object.entries(MATERIAL_TYPE_KEYS).map(([k, key]) => (
                <option key={k} value={k}>{t(key)}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder={t('plantMaterials.filter.genotypePlaceholder')}
              value={genotypeFilter}
              onChange={(e) => { setGenotypeFilter(e.target.value); setPage(1); }}
            />
            <select value={projectFilter} onChange={(e) => { setProjectFilter(e.target.value); setPage(1); }}>
              <option value="">{t('plantMaterials.filter.allProjects')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
              ))}
            </select>
            <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value as PlantMaterialStatus | ''); setPage(1); }}>
              <option value="">{t('plantMaterials.filter.activeStatuses')}</option>
              {Object.entries(STATUS_KEYS).map(([k, key]) => (
                <option key={k} value={k}>{t(key)}</option>
              ))}
            </select>
            <select value={storageTypeFilter} onChange={(e) => { setStorageTypeFilter(e.target.value); setPage(1); }}>
              <option value="">{t('plantMaterials.filter.allStorageTypes')}</option>
              {Object.entries(STORAGE_TYPE_KEYS).map(([k, key]) => (
                <option key={k} value={k}>{t(key)}</option>
              ))}
            </select>
          </div>

          {loading ? (
            <p className="muted">{t('plantMaterials.loading')}</p>
          ) : items.length === 0 ? (
            <p className="muted">{t('plantMaterials.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('plantMaterials.table.code')}</th>
                    <th>{t('plantMaterials.table.name')}</th>
                    <th>{t('plantMaterials.table.type')}</th>
                    <th>{t('plantMaterials.table.scientificNameGenotype')}</th>
                    <th>{t('plantMaterials.table.ploidy')}</th>
                    <th>{t('plantMaterials.table.project')}</th>
                    <th>{t('plantMaterials.table.stats')}</th>
                    <th>{t('plantMaterials.table.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((m) => (
                    <tr key={m.id} onClick={() => setSelectedId(m.id)} className="pm-clickable-row">
                      <td className="mono-code"><strong>{m.materialCode}</strong></td>
                      <td>{m.name}</td>
                      <td>{translateMap(MATERIAL_TYPE_KEYS, m.materialType)}</td>
                      <td>
                        {m.scientificName ? formatScientificText(m.scientificName) : '-'}
                        {m.genotype ? (
                          <div className="muted pm-cell-meta">
                            {t('plantMaterials.table.genotypePrefix', { genotype: m.genotype })}
                          </div>
                        ) : null}
                      </td>
                      <td>{m.ploidy || '-'}</td>
                      <td className="mono-code">{m.projectCode || '-'}</td>
                      <td className="pm-cell-meta tabular-nums">
                        {t('plantMaterials.table.statsSummary', {
                          seedLots: m.seedLotCount,
                          explants: m.explantCount,
                          cultures: m.cultureCount,
                          regenerations: m.regenerationCount,
                          syntheticSeeds: m.syntheticSeedCount,
                        })}
                      </td>
                      <td><span className="badge">{translateMap(STATUS_KEYS, m.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {total > pageSize && (
            <div className="pagination-bar pm-pagination-bar">
              <span className="muted-text">{t('plantMaterials.pagination.total', { total })}</span>
              <div className="pagination-controls">
                <button type="button" className="secondary-btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  {t('plantMaterials.pagination.prev')}
                </button>
                <span className="muted-text">
                  {t('plantMaterials.pagination.pageInfo', {
                    page,
                    totalPages: Math.max(1, Math.ceil(total / pageSize)),
                  })}
                </span>
                <button type="button" className="secondary-btn btn-sm" disabled={page * pageSize >= total} onClick={() => setPage((p) => p + 1)}>
                  {t('plantMaterials.pagination.next')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Detail View (12 Tabs) */}
      {sectionView === 'materials' && selectedId && (
        <div className="panel">
          <div className="pm-detail-topbar">
            <button type="button" className="secondary-btn" onClick={() => setSelectedId(null)}>
              {t('plantMaterials.detail.backToList')}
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
                {t('plantMaterials.detail.archiveBtn')}
              </button>
            )}
            {detail && canWrite && (
              <button
                type="button"
                className="secondary-btn"
                data-testid="plant-material-edit-btn"
                onClick={() => {
                  setEditMaterialForm({
                    name: detail.name,
                    genotype: detail.genotype ?? '',
                    notes: detail.description ?? '',
                  });
                  setEditMaterialOpen(true);
                }}
              >
                {t('adminCrud.actions.edit')}
              </button>
            )}
            {detail && isLabAdmin && detail.status === 'archived' && (
              <button
                type="button"
                className="secondary-btn"
                data-testid="plant-material-unarchive-btn"
                onClick={async () => {
                  await unarchivePlantMaterialApi(detail.id);
                  await loadDetail(detail.id);
                  await loadList();
                }}
              >
                {t('adminCrud.actions.unarchive')}
              </button>
            )}
            {detail && isLabAdmin && (
              <button
                type="button"
                className="ui-btn-danger"
                data-testid="plant-material-delete-btn"
                onClick={() => setDeleteMaterialOpen(true)}
              >
                {t('adminCrud.actions.delete')}
              </button>
            )}
          </div>

          {detailLoading || !detail ? (
            <p className="muted">{t('plantMaterials.detail.loading')}</p>
          ) : (
            <>
              <div className="pm-detail-header">
                <h3 className="pm-detail-title"><span className="mono-code">{detail.materialCode}</span> — {detail.name}</h3>
                <div className="muted pm-detail-meta">
                  {translateMap(MATERIAL_TYPE_KEYS, detail.materialType)} •{' '}
                  {detail.scientificName
                    ? formatScientificText(detail.scientificName)
                    : t('plantMaterials.detail.noScientificName')}{' '}
                  • {t('plantMaterials.detail.metaGenotype', { genotype: detail.genotype || '-' })} •{' '}
                  {t('plantMaterials.detail.metaPloidy', { ploidy: detail.ploidy || '-' })} •{' '}
                  {t('plantMaterials.detail.metaStatus', { status: translateMap(STATUS_KEYS, detail.status) })}
                </div>
              </div>

              <div className="tab-row">
                {(
                  [
                    ['overview', t('plantMaterials.tab.overview')],
                    ['pedigree', t('plantMaterials.tab.pedigree')],
                    ['seed_lots', t('plantMaterials.tab.seedLots', { count: detail.seedLots.length })],
                    ['explants', t('plantMaterials.tab.explants', { count: detail.explants.length })],
                    ['cultures', t('plantMaterials.tab.cultures', { count: detail.cultures.length })],
                    ['regenerations', t('plantMaterials.tab.regenerations', { count: detail.regenerations.length })],
                    ['synthetic_seeds', t('plantMaterials.tab.syntheticSeeds', { count: detail.syntheticSeedBatches.length })],
                    ['storage', t('plantMaterials.tab.storage', { count: detail.storageRecords.length })],
                    ['ploidy', t('plantMaterials.tab.ploidy', { count: detail.ploidyVerifications.length })],
                    ['experiments', t('plantMaterials.tab.experiments', { count: detail.experimentLinks.length })],
                    ['eln', t('plantMaterials.tab.eln')],
                    ['datasets', t('plantMaterials.tab.datasets', { count: detail.datasetLinks.length })],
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
                <div className="pm-stack">
                  <div className="info-grid pm-info-grid">
                    <div><strong>{t('plantMaterials.overview.taxonomyLabel')}</strong> {formatScientificText([detail.genus, detail.species, detail.subspecies].filter(Boolean).join(' ')) || '-'}</div>
                    <div><strong>{t('plantMaterials.overview.cultivarLabel')}</strong> {detail.cultivarOrLine || '-'}</div>
                    <div><strong>{t('plantMaterials.overview.geneticSourceLabel')}</strong> {detail.geneticSource || '-'}</div>
                    <div><strong>{t('plantMaterials.overview.providerLabel')}</strong> {detail.providerInstitutionOrPerson || '-'}</div>
                    <div><strong>{t('plantMaterials.overview.datesLabel')}</strong> {detail.acquisitionDate || '-'} / {detail.labEntryDate || '-'}</div>
                    <div><strong>{t('plantMaterials.overview.researcherLabel')}</strong> {detail.responsibleResearcherName}</div>
                    <div><strong>{t('plantMaterials.overview.projectLabel')}</strong> {detail.projectCode ? `${detail.projectCode} — ${detail.projectTitle}` : '-'}</div>
                    <div><strong>{t('plantMaterials.overview.descriptionLabel')}</strong> {detail.description || '-'}</div>
                  </div>

                  <TypedFieldsForm
                    entityType="plant_material"
                    entityId={detail.id}
                    canEdit={canWrite}
                  />

                  <div>
                    <h4>{t('plantMaterials.overview.linkedSamplesHeading', { count: detail.linkedSamples.length })}</h4>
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
                      <div className="pm-inline-row pm-inline-row-top">
                        <select value={linkSampleId} onChange={(e) => setLinkSampleId(e.target.value)}>
                          <option value="">{t('plantMaterials.overview.selectSamplePlaceholder')}</option>
                          {samplesList.map((s) => (
                            <option key={s.id} value={s.id}>{s.sampleCode} — {s.name}</option>
                          ))}
                        </select>
                        <input
                          type="text"
                          placeholder={t('plantMaterials.overview.relationshipNotePlaceholder')}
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
                          {t('plantMaterials.overview.linkSampleBtn')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Tab 2: Pedigree */}
              {activeTab === 'pedigree' && (
                <div className="pm-stack">
                  <div className="pm-between-row">
                    <h4 className="pm-heading-reset">{t('plantMaterials.pedigree.visualHeading')}</h4>
                    <label>
                      {t('plantMaterials.pedigree.depthLabel')}{' '}
                      <select value={pedigreeDepth} onChange={(e) => setPedigreeDepth(Number(e.target.value))}>
                        <option value={2}>{t('plantMaterials.pedigree.depthOption', { count: 2 })}</option>
                        <option value={4}>{t('plantMaterials.pedigree.depthOption', { count: 4 })}</option>
                        <option value={6}>{t('plantMaterials.pedigree.depthOption', { count: 6 })}</option>
                        <option value={8}>{t('plantMaterials.pedigree.depthOption', { count: 8 })}</option>
                      </select>
                    </label>
                  </div>

                  {pedigree && renderPedigreeVisual(pedigree)}

                  <h4>{t('plantMaterials.pedigree.relationsListHeading', { count: pedigree?.edges.length ?? 0 })}</h4>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.pedigree.colSource')}</th>
                          <th>{t('plantMaterials.pedigree.colType')}</th>
                          <th>{t('plantMaterials.pedigree.colDerived')}</th>
                          <th>{t('plantMaterials.pedigree.colDate')}</th>
                          <th>{t('plantMaterials.pedigree.colExperimentEln')}</th>
                          <th>{t('plantMaterials.pedigree.colDescription')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(pedigree?.edges ?? []).map((edge) => (
                          <tr key={edge.id}>
                            <td>{edge.sourceMaterialCode} — {edge.sourceMaterialName}</td>
                            <td>{translateMap(RELATIONSHIP_KEYS, edge.relationshipType)}</td>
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
                      <h5>{t('plantMaterials.pedigree.addHeading', { code: detail.materialCode })}</h5>
                      <div className="pm-inline-row">
                        <select value={relSourceId} onChange={(e) => setRelSourceId(e.target.value)}>
                          <option value="">{t('plantMaterials.pedigree.selectSource')}</option>
                          {items.filter((i) => i.id !== detail.id).map((i) => (
                            <option key={i.id} value={i.id}>{i.materialCode} — {i.name}</option>
                          ))}
                        </select>
                        <select value={relType} onChange={(e) => setRelType(e.target.value as PlantMaterialRelationshipType)}>
                          {Object.entries(RELATIONSHIP_KEYS).map(([k, key]) => (
                            <option key={k} value={k}>{t(key)}</option>
                          ))}
                        </select>
                        <select value={relExpId} onChange={(e) => setRelExpId(e.target.value)}>
                          <option value="">{t('plantMaterials.common.experimentOptional')}</option>
                          {experimentsList.map((ex) => (
                            <option key={ex.id} value={ex.id}>{ex.experimentCode}</option>
                          ))}
                        </select>
                        <select value={relElnId} onChange={(e) => setRelElnId(e.target.value)}>
                          <option value="">{t('plantMaterials.common.elnOptional')}</option>
                          {elnList.map((el) => (
                            <option key={el.id} value={el.id}>{el.entryCode}</option>
                          ))}
                        </select>
                        <input type="text" placeholder={t('plantMaterials.common.descriptionPlaceholder')} value={relDesc} onChange={(e) => setRelDesc(e.target.value)} />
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
                              setError(err instanceof Error ? err.message : t('plantMaterials.error.relationshipFailed'));
                            }
                          }}
                        >
                          {t('plantMaterials.pedigree.addBtn')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 3: Seed Lots */}
              {activeTab === 'seed_lots' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.seedLots.colLotCode')}</th>
                          <th className="col-numeric">{t('plantMaterials.seedLots.colQuantity')}</th>
                          <th className="col-numeric">{t('plantMaterials.seedLots.colProductionYear')}</th>
                          <th>{t('plantMaterials.seedLots.colLocationTemp')}</th>
                          <th className="col-numeric">{t('plantMaterials.seedLots.colGermination')}</th>
                          <th>{t('plantMaterials.seedLots.colViability')}</th>
                          <th className="col-actions">{t('plantMaterials.seedLots.colAction')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.seedLots.map((sl) => (
                          <tr key={sl.id}>
                            <td className="mono-code"><strong>{sl.lotCode}</strong></td>
                            <td className="col-numeric">{sl.quantity} {sl.unit}</td>
                            <td className="col-numeric">{sl.productionYear ?? '-'}</td>
                            <td>{sl.storageLocationText || '-'} {sl.storageTemperature ? `(${sl.storageTemperature})` : ''}</td>
                            <td className="col-numeric">
                              {sl.germinationRate !== null
                                ? t('plantMaterials.common.percentValue', { value: sl.germinationRate })
                                : '-'}
                            </td>
                            <td>{sl.viabilityStatus}</td>
                            <td className="col-actions">
                              <button
                                type="button"
                                className="secondary-btn"
                                onClick={async () => {
                                  const res = await fetchSeedLotMovementsApi(sl.id);
                                  setSelectedLotMovements({ lotId: sl.id, lotCode: sl.lotCode, items: res.movements });
                                }}
                              >
                                {t('plantMaterials.seedLots.movementHistoryBtn')}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {selectedLotMovements && (
                    <div className="ui-subtle-panel">
                      <div className="pm-between-row">
                        <strong>{t('plantMaterials.seedLots.movementHistoryTitle', { lotCode: selectedLotMovements.lotCode })}</strong>
                        <button type="button" className="secondary-btn" onClick={() => setSelectedLotMovements(null)}>{t('plantMaterials.common.closeBtn')}</button>
                      </div>
                      <ul>
                        {selectedLotMovements.items.map((m) => (
                          <li key={m.id}>
                            [{m.occurredAt.slice(0, 10)}] <strong>{m.movementType}</strong>: {m.quantityBefore} → {m.quantityAfter} (Δ {m.quantityDelta})
                            {m.germinationRateRecorded !== null
                              ? t('plantMaterials.seedLots.germinationRecorded', { rate: m.germinationRateRecorded })
                              : ''}
                            {m.notes ? ` — ${m.notes}` : ''} ({m.performedByName})
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {canWrite && (
                    <div className="pm-two-col-grid">
                      <div className="ui-subcard">
                        <h5>{t('plantMaterials.seedLots.newHeading')}</h5>
                        <div className="pm-form-stack">
                          <input type="text" placeholder={t('plantMaterials.seedLots.lotCodePlaceholder')} value={lotCode} onChange={(e) => setLotCode(e.target.value)} />
                          <div className="pm-inline-row">
                            <input type="number" placeholder={t('plantMaterials.common.quantityPlaceholder')} value={lotQty} onChange={(e) => setLotQty(e.target.value)} />
                            <input type="text" placeholder={t('plantMaterials.common.unitPlaceholder')} value={lotUnit} onChange={(e) => setLotUnit(e.target.value)} />
                            <input type="number" placeholder={t('plantMaterials.seedLots.productionYearPlaceholder')} value={lotYear} onChange={(e) => setLotYear(e.target.value)} />
                          </div>
                          <div className="pm-inline-row">
                            <input type="text" placeholder={t('plantMaterials.seedLots.storageLocationPlaceholder')} value={lotLocText} onChange={(e) => setLotLocText(e.target.value)} />
                            <input type="text" placeholder={t('plantMaterials.seedLots.temperaturePlaceholder')} value={lotTemp} onChange={(e) => setLotTemp(e.target.value)} />
                            <input type="number" placeholder={t('plantMaterials.seedLots.humidityPlaceholder')} value={lotHumidity} onChange={(e) => setLotHumidity(e.target.value)} />
                            <input type="number" placeholder={t('plantMaterials.seedLots.germinationPlaceholder')} value={lotGermRate} onChange={(e) => setLotGermRate(e.target.value)} />
                          </div>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={!lotCode.trim()}
                            onClick={async () => {
                              await createSeedLotApi(detail.id, {
                                lotCode,
                                initialQuantity: Number(lotQty || 0),
                                unit: lotUnit || t('plantMaterials.seedLots.defaultUnit'),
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
                            {t('plantMaterials.seedLots.createBtn')}
                          </button>
                        </div>
                      </div>

                      <div className="ui-subcard">
                        <h5>{t('plantMaterials.seedLots.movementHeading')}</h5>
                        <div className="pm-form-stack">
                          <select value={movLotId} onChange={(e) => setMovLotId(e.target.value)}>
                            <option value="">{t('plantMaterials.seedLots.selectLot')}</option>
                            {detail.seedLots.map((sl) => (
                              <option key={sl.id} value={sl.id}>{sl.lotCode} ({sl.quantity} {sl.unit})</option>
                            ))}
                          </select>
                          <div className="pm-inline-row">
                            <select value={movType} onChange={(e) => setMovType(e.target.value)}>
                              <option value="usage">{t('plantMaterials.seedLots.movType.usage')}</option>
                              <option value="sowing">{t('plantMaterials.seedLots.movType.sowing')}</option>
                              <option value="transfer">{t('plantMaterials.seedLots.movType.transfer')}</option>
                              <option value="disposal">{t('plantMaterials.seedLots.movType.disposal')}</option>
                              <option value="loss">{t('plantMaterials.seedLots.movType.loss')}</option>
                              <option value="addition">{t('plantMaterials.seedLots.movType.addition')}</option>
                              <option value="germination_test">{t('plantMaterials.seedLots.movType.germination_test')}</option>
                            </select>
                            <input type="number" placeholder={t('plantMaterials.common.quantityPlaceholder')} value={movQty} onChange={(e) => setMovQty(e.target.value)} />
                            <input type="number" placeholder={t('plantMaterials.seedLots.germinationPlaceholder')} value={movGermRate} onChange={(e) => setMovGermRate(e.target.value)} />
                          </div>
                          <input type="text" placeholder={t('plantMaterials.seedLots.notePlaceholder')} value={movNotes} onChange={(e) => setMovNotes(e.target.value)} />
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
                                setError(err instanceof Error ? err.message : t('plantMaterials.error.seedMovementFailed'));
                              }
                            }}
                          >
                            {t('plantMaterials.seedLots.recordMovementBtn')}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 4: Explants */}
              {activeTab === 'explants' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.explants.colCode')}</th>
                          <th>{t('plantMaterials.explants.colType')}</th>
                          <th>{t('plantMaterials.explants.colSeedLot')}</th>
                          <th>{t('plantMaterials.explants.colSample')}</th>
                          <th className="col-numeric">{t('plantMaterials.explants.colCollectionDate')}</th>
                          <th>{t('plantMaterials.explants.colSterilization')}</th>
                          <th>{t('plantMaterials.explants.colExperimentEln')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.explants.map((ex) => (
                          <tr key={ex.id}>
                            <td className="mono-code"><strong>{ex.explantCode}</strong></td>
                            <td>{translateMap(EXPLANT_TYPE_KEYS, ex.explantType)}</td>
                            <td className="mono-code">{ex.seedLotCode || '-'}</td>
                            <td className="mono-code">{ex.sampleCode || '-'}</td>
                            <td className="col-numeric">{ex.collectionDate}</td>
                            <td>{ex.sterilizationMethod || '-'}</td>
                            <td className="mono-code">{ex.experimentCode || '-'} / {ex.elnEntryCode || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>{t('plantMaterials.explants.newHeading')}</h5>
                      <div className="pm-inline-row">
                        <input type="text" placeholder={t('plantMaterials.explants.codePlaceholder')} value={explantCode} onChange={(e) => setExplantCode(e.target.value)} />
                        <select value={explantType} onChange={(e) => setExplantType(e.target.value)}>
                          {Object.entries(EXPLANT_TYPE_KEYS).map(([k, key]) => (
                            <option key={k} value={k}>{t(key)}</option>
                          ))}
                        </select>
                        <select value={explantSeedLotId} onChange={(e) => setExplantSeedLotId(e.target.value)}>
                          <option value="">{t('plantMaterials.explants.seedLotOptional')}</option>
                          {detail.seedLots.map((sl) => (
                            <option key={sl.id} value={sl.id}>{sl.lotCode}</option>
                          ))}
                        </select>
                        <select value={explantSampleId} onChange={(e) => setExplantSampleId(e.target.value)}>
                          <option value="">{t('plantMaterials.explants.sampleOptional')}</option>
                          {samplesList.map((s) => (
                            <option key={s.id} value={s.id}>{s.sampleCode}</option>
                          ))}
                        </select>
                        <input type="text" placeholder={t('plantMaterials.explants.sterilizationPlaceholder')} value={explantSteril} onChange={(e) => setExplantSteril(e.target.value)} />
                        <select value={explantExpId} onChange={(e) => setExplantExpId(e.target.value)}>
                          <option value="">{t('plantMaterials.common.experimentOptional')}</option>
                          {experimentsList.map((ex) => (
                            <option key={ex.id} value={ex.id}>{ex.experimentCode}</option>
                          ))}
                        </select>
                        <select value={explantElnId} onChange={(e) => setExplantElnId(e.target.value)}>
                          <option value="">{t('plantMaterials.common.elnOptional')}</option>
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
                          {t('plantMaterials.explants.addBtn')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 5: In Vitro Cultures */}
              {activeTab === 'cultures' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.cultures.colCode')}</th>
                          <th>{t('plantMaterials.cultures.colType')}</th>
                          <th>{t('plantMaterials.cultures.colParent')}</th>
                          <th>{t('plantMaterials.cultures.colMediaLot')}</th>
                          <th className="col-numeric">{t('plantMaterials.cultures.colSubculture')}</th>
                          <th>{t('plantMaterials.cultures.colTempPhotoperiod')}</th>
                          <th>{t('plantMaterials.cultures.colStatus')}</th>
                          <th>{t('plantMaterials.cultures.colContaminationAgent')}</th>
                          <th className="col-actions">{t('plantMaterials.cultures.colAction')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.cultures.map((c) => (
                          <tr key={c.id}>
                            <td className="mono-code"><strong>{c.cultureCode}</strong></td>
                            <td>{translateMap(CULTURE_TYPE_KEYS, c.cultureType)}</td>
                            <td className="mono-code">{c.parentCultureCode || '-'}</td>
                            <td>
                              {c.mediaName} {c.plantGrowthRegulators ? `(${c.plantGrowthRegulators})` : ''}
                              {c.mediaBatchCode && (
                                <div className="small-text muted mono-code">
                                  {t('plantMaterials.cultures.lotPrefix', { code: c.mediaBatchCode })}
                                </div>
                              )}
                            </td>
                            <td className="col-numeric">{c.subcultureCount}</td>
                            <td className="tabular-nums">{c.temperatureC ?? '-'} °C / {c.photoperiod || '-'}</td>
                            <td>
                              {canWrite ? (
                                <select
                                  value={c.status}
                                  onChange={async (e) => {
                                    await updateInVitroCultureApi(c.id, { status: e.target.value });
                                    await loadDetail(detail.id);
                                  }}
                                >
                                  {Object.entries(CULTURE_STATUS_KEYS).map(([k, key]) => (
                                    <option key={k} value={k}>{t(key)}</option>
                                  ))}
                                </select>
                              ) : (
                                translateMap(CULTURE_STATUS_KEYS, c.status)
                              )}
                            </td>
                            <td>
                              {canWrite ? (
                                <select
                                  aria-label={t('plantMaterials.cultures.contaminationAgentAria', { code: c.cultureCode })}
                                  value={c.contaminationAgent ?? 'none'}
                                  onChange={async (e) => {
                                    const nextAgent = e.target.value as ContaminationAgent;
                                    await updateInVitroCultureApi(c.id, {
                                      contaminationAgent: nextAgent,
                                      status: nextAgent !== 'none' ? 'contaminated' : c.status,
                                    });
                                    await loadDetail(detail.id);
                                  }}
                                >
                                  {Object.entries(CONTAMINATION_AGENT_KEYS).map(([k, key]) => (
                                    <option key={k} value={k}>{t(key)}</option>
                                  ))}
                                </select>
                              ) : (
                                translateMap(
                                  CONTAMINATION_AGENT_KEYS,
                                  c.contaminationAgent ?? 'none',
                                  t('plantMaterials.cultures.cleanFallback')
                                )
                              )}
                            </td>
                            <td>
                              {canWrite && (
                                <button type="button" className="secondary-btn" onClick={() => setSubParentId(c.id)}>
                                  {t('plantMaterials.cultures.startSubcultureBtn')}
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
                      <h5>{t('plantMaterials.cultures.subcultureChainHeading', { count: detail.subcultureEvents.length })}</h5>
                      <ul>
                        {detail.subcultureEvents.map((se) => (
                          <li key={se.id}>
                            [{se.subcultureDate}] {se.previousCultureCode} → <strong>{se.newCultureCode}</strong> (
                            {t('plantMaterials.cultures.subcultureMediaLabel', { media: se.newMediaName })})
                            {se.transferredAmount
                              ? t('plantMaterials.cultures.subcultureAmountLabel', { amount: se.transferredAmount })
                              : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {canWrite && (
                    <div className="pm-two-col-grid">
                      <div className="ui-subcard">
                        <h5>{t('plantMaterials.cultures.newHeading')}</h5>
                        <div className="pm-form-stack">
                          <input type="text" placeholder={t('plantMaterials.cultures.codePlaceholder')} value={cultCode} onChange={(e) => setCultCode(e.target.value)} />
                          <select value={cultExplantId} onChange={(e) => setCultExplantId(e.target.value)}>
                            <option value="">{t('plantMaterials.cultures.explantOptional')}</option>
                            {detail.explants.map((ex) => (
                              <option key={ex.id} value={ex.id}>{ex.explantCode}</option>
                            ))}
                          </select>
                          <select value={cultType} onChange={(e) => setCultType(e.target.value)}>
                            {Object.entries(CULTURE_TYPE_KEYS).map(([k, key]) => (
                              <option key={k} value={k}>{t(key)}</option>
                            ))}
                          </select>
                          <input type="text" placeholder={t('plantMaterials.cultures.mediaPlaceholder')} value={cultMedia} onChange={(e) => setCultMedia(e.target.value)} />
                          <select
                            aria-label={t('plantMaterials.cultures.mediaBatchAria')}
                            data-testid="culture-media-batch-select"
                            value={cultMediaBatchId}
                            onChange={(e) => {
                              setCultMediaBatchId(e.target.value);
                              const chosen = mediaBatchesList.find((b) => b.id === e.target.value);
                              if (chosen) {
                                setCultMedia(chosen.recipeName);
                              }
                            }}
                          >
                            <option value="">{t('plantMaterials.cultures.mediaBatchOptional')}</option>
                            {mediaBatchesList.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.batchCode} — {b.recipeName} ({b.preparedVolumeMl} mL)
                              </option>
                            ))}
                          </select>
                          <select
                            aria-label={t('plantMaterials.cultures.contaminationAgentSelectAria')}
                            data-testid="culture-contamination-agent-select"
                            value={cultContamAgent}
                            onChange={(e) => setCultContamAgent(e.target.value as ContaminationAgent)}
                          >
                            {Object.entries(CONTAMINATION_AGENT_KEYS).map(([k, key]) => (
                              <option key={k} value={k}>{t(key)}</option>
                            ))}
                          </select>
                          <input type="text" placeholder={t('plantMaterials.cultures.pgrPlaceholder')} value={cultPgr} onChange={(e) => setCultPgr(e.target.value)} />
                          <div className="pm-inline-row">
                            <input type="number" placeholder={t('plantMaterials.cultures.tempPlaceholder')} value={cultTemp} onChange={(e) => setCultTemp(e.target.value)} />
                            <input type="text" placeholder={t('plantMaterials.cultures.photoperiodPlaceholder')} value={cultPhoto} onChange={(e) => setCultPhoto(e.target.value)} />
                          </div>
                          <div className="pm-inline-row">
                            <select value={cultExpId} onChange={(e) => setCultExpId(e.target.value)}>
                              <option value="">{t('plantMaterials.common.experimentOptional')}</option>
                              {experimentsList.map((ex) => (
                                <option key={ex.id} value={ex.id}>{ex.experimentCode}</option>
                              ))}
                            </select>
                            <select value={cultElnId} onChange={(e) => setCultElnId(e.target.value)}>
                              <option value="">{t('plantMaterials.common.elnOptional')}</option>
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
                                mediaBatchId: cultMediaBatchId || null,
                                contaminationAgent: cultContamAgent,
                                plantGrowthRegulators: cultPgr || null,
                                temperatureC: cultTemp ? Number(cultTemp) : null,
                                photoperiod: cultPhoto || null,
                                experimentId: cultExpId || null,
                                elnEntryId: cultElnId || null,
                              });
                              setCultCode('');
                              setCultMediaBatchId('');
                              setCultContamAgent('none');
                              await loadDetail(detail.id);
                            }}
                          >
                            {t('plantMaterials.cultures.startBtn')}
                          </button>
                        </div>
                      </div>

                      <div className="ui-subcard">
                        <h5>{t('plantMaterials.cultures.subcultureHeading')}</h5>
                        <div className="pm-form-stack">
                          <select value={subParentId} onChange={(e) => setSubParentId(e.target.value)}>
                            <option value="">{t('plantMaterials.cultures.selectParentCulture')}</option>
                            {detail.cultures.map((c) => (
                              <option key={c.id} value={c.id}>
                                {t('plantMaterials.cultures.parentCultureOption', {
                                  code: c.cultureCode,
                                  count: c.subcultureCount,
                                })}
                              </option>
                            ))}
                          </select>
                          <input type="text" placeholder={t('plantMaterials.cultures.newCodePlaceholder')} value={subNewCode} onChange={(e) => setSubNewCode(e.target.value)} />
                          <input type="text" placeholder={t('plantMaterials.cultures.newMediaPlaceholder')} value={subNewMedia} onChange={(e) => setSubNewMedia(e.target.value)} />
                          <input type="text" placeholder={t('plantMaterials.cultures.transferredAmountPlaceholder')} value={subAmount} onChange={(e) => setSubAmount(e.target.value)} />
                          <select value={subElnId} onChange={(e) => setSubElnId(e.target.value)}>
                            <option value="">{t('plantMaterials.common.elnOptional')}</option>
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
                            {t('plantMaterials.cultures.createSubcultureBtn')}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 6: Regenerations */}
              {activeTab === 'regenerations' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.regenerations.colCode')}</th>
                          <th>{t('plantMaterials.regenerations.colSourceCulture')}</th>
                          <th>{t('plantMaterials.regenerations.colIndependentMaterial')}</th>
                          <th className="col-numeric">{t('plantMaterials.regenerations.colDate')}</th>
                          <th className="col-numeric">{t('plantMaterials.regenerations.colShoots')}</th>
                          <th>{t('plantMaterials.regenerations.colRooting')}</th>
                          <th>{t('plantMaterials.regenerations.colAcclimatization')}</th>
                          <th>{t('plantMaterials.regenerations.colPloidy')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.regenerations.map((r) => (
                          <tr key={r.id}>
                            <td className="mono-code"><strong>{r.regenerantCode}</strong></td>
                            <td className="mono-code">{r.sourceCultureCode}</td>
                            <td>
                              {r.regenerantMaterialId ? (
                                <button type="button" className="link-btn" onClick={() => setSelectedId(r.regenerantMaterialId!)}>
                                  {r.regenerantMaterialCode}
                                </button>
                              ) : '-'}
                            </td>
                            <td className="col-numeric">{r.regenerationDate}</td>
                            <td className="col-numeric">{r.shootCount ?? '-'}</td>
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
                      <h5>{t('plantMaterials.regenerations.newHeading')}</h5>
                      <div className="pm-inline-row">
                        <input type="text" placeholder={t('plantMaterials.regenerations.codePlaceholder')} value={regCode} onChange={(e) => setRegCode(e.target.value)} />
                        <select value={regCultureId} onChange={(e) => setRegCultureId(e.target.value)}>
                          <option value="">{t('plantMaterials.regenerations.selectSourceCulture')}</option>
                          {detail.cultures.map((c) => (
                            <option key={c.id} value={c.id}>{c.cultureCode}</option>
                          ))}
                        </select>
                        <input type="text" placeholder={t('plantMaterials.regenerations.methodPlaceholder')} value={regMethod} onChange={(e) => setRegMethod(e.target.value)} />
                        <input type="number" placeholder={t('plantMaterials.regenerations.shootCountPlaceholder')} value={regShoots} onChange={(e) => setRegShoots(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.regenerations.rootingPlaceholder')} value={regRooting} onChange={(e) => setRegRooting(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.regenerations.acclimatizationPlaceholder')} value={regAcclim} onChange={(e) => setRegAcclim(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.regenerations.ploidyPlaceholder')} value={regPloidy} onChange={(e) => setRegPloidy(e.target.value)} />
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
                          {t('plantMaterials.regenerations.saveBtn')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 7: Synthetic Seeds */}
              {activeTab === 'synthetic_seeds' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.syntheticSeeds.colBatchCode')}</th>
                          <th>{t('plantMaterials.syntheticSeeds.colMatrix')}</th>
                          <th>{t('plantMaterials.syntheticSeeds.colAlginateCacl2')}</th>
                          <th>{t('plantMaterials.syntheticSeeds.colStorage')}</th>
                          <th className="col-numeric">{t('plantMaterials.syntheticSeeds.colQuantity')}</th>
                          <th>{t('plantMaterials.syntheticSeeds.colViabilityConversion')}</th>
                          <th className="col-actions">{t('plantMaterials.syntheticSeeds.colTests')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.syntheticSeedBatches.map((b) => (
                          <tr key={b.id}>
                            <td className="mono-code"><strong>{b.batchCode}</strong></td>
                            <td>{b.capsuleMatrix}</td>
                            <td>{b.sodiumAlginateConcentration || '-'} / {b.calciumChlorideConcentration || '-'}</td>
                            <td>{b.storageTemperature || '-'} ({b.storageDuration || '-'})</td>
                            <td className="col-numeric">{b.batchQuantity}</td>
                            <td>{b.viabilityStatus || '-'} / {b.conversionStatus || '-'}</td>
                            <td className="col-actions">
                              <button
                                type="button"
                                className="secondary-btn"
                                onClick={async () => {
                                  const res = await fetchSyntheticSeedTestsApi(b.id);
                                  setSelectedSynBatchTests({ batchId: b.id, batchCode: b.batchCode, items: res.tests });
                                }}
                              >
                                {t('plantMaterials.syntheticSeeds.testHistoryBtn')}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {selectedSynBatchTests && (
                    <div className="ui-subtle-panel">
                      <div className="pm-between-row">
                        <strong>
                          {t('plantMaterials.syntheticSeeds.testHistoryTitle', {
                            batchCode: selectedSynBatchTests.batchCode,
                          })}
                        </strong>
                        <button type="button" className="secondary-btn" onClick={() => setSelectedSynBatchTests(null)}>
                          {t('plantMaterials.common.closeBtn')}
                        </button>
                      </div>
                      <ul>
                        {selectedSynBatchTests.items.map((test) => (
                          <li key={test.id}>
                            [{test.testDate}]{' '}
                            {t('plantMaterials.syntheticSeeds.testRecordLine', {
                              viability: test.viabilityPercent ?? '-',
                              conversion: test.conversionPercent ?? '-',
                              integrity: test.capsuleIntegrity || '-',
                            })}{' '}
                            ({test.performedByName})
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {canWrite && (
                    <div className="pm-two-col-grid">
                      <div className="ui-subcard">
                        <h5>{t('plantMaterials.syntheticSeeds.newHeading')}</h5>
                        <div className="pm-form-stack">
                          <input type="text" placeholder={t('plantMaterials.syntheticSeeds.batchCodePlaceholder')} value={synCode} onChange={(e) => setSynCode(e.target.value)} />
                          <input type="text" placeholder={t('plantMaterials.syntheticSeeds.matrixPlaceholder')} value={synMatrix} onChange={(e) => setSynMatrix(e.target.value)} />
                          <div className="pm-inline-row">
                            <input type="text" placeholder={t('plantMaterials.syntheticSeeds.alginatePlaceholder')} value={synAlg} onChange={(e) => setSynAlg(e.target.value)} />
                            <input type="text" placeholder={t('plantMaterials.syntheticSeeds.cacl2Placeholder')} value={synCacl} onChange={(e) => setSynCacl(e.target.value)} />
                            <input type="text" placeholder={t('plantMaterials.syntheticSeeds.hardeningPlaceholder')} value={synHard} onChange={(e) => setSynHard(e.target.value)} />
                          </div>
                          <div className="pm-inline-row">
                            <input type="text" placeholder={t('plantMaterials.syntheticSeeds.storageTempPlaceholder')} value={synTemp} onChange={(e) => setSynTemp(e.target.value)} />
                            <input type="number" placeholder={t('plantMaterials.syntheticSeeds.batchQtyPlaceholder')} value={synQty} onChange={(e) => setSynQty(e.target.value)} />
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
                            {t('plantMaterials.syntheticSeeds.createBtn')}
                          </button>
                        </div>
                      </div>

                      <div className="ui-subcard">
                        <h5>{t('plantMaterials.syntheticSeeds.addTestHeading')}</h5>
                        <div className="pm-form-stack">
                          <select value={synTestBatchId} onChange={(e) => setSynTestBatchId(e.target.value)}>
                            <option value="">{t('plantMaterials.seedLots.selectLot')}</option>
                            {detail.syntheticSeedBatches.map((b) => (
                              <option key={b.id} value={b.id}>{b.batchCode}</option>
                            ))}
                          </select>
                          <div className="pm-inline-row">
                            <input type="number" placeholder={t('plantMaterials.syntheticSeeds.viabilityPlaceholder')} value={synTestViability} onChange={(e) => setSynTestViability(e.target.value)} />
                            <input type="number" placeholder={t('plantMaterials.syntheticSeeds.conversionPlaceholder')} value={synTestConversion} onChange={(e) => setSynTestConversion(e.target.value)} />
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
                            {t('plantMaterials.syntheticSeeds.saveTestBtn')}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 8: Storage & Conservation */}
              {activeTab === 'storage' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.storage.colType')}</th>
                          <th>{t('plantMaterials.storage.colLocationCryo')}</th>
                          <th className="col-numeric">{t('plantMaterials.storage.colTemp')}</th>
                          <th className="col-numeric">{t('plantMaterials.storage.colQuantity')}</th>
                          <th className="col-numeric">{t('plantMaterials.storage.colCheckDate')}</th>
                          <th>{t('plantMaterials.storage.colStatus')}</th>
                          <th className="col-actions">{t('plantMaterials.storage.colAction')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.storageRecords.map((sr) => (
                          <tr key={sr.id}>
                            <td>{translateMap(STORAGE_TYPE_KEYS, sr.storageType)}</td>
                            <td>
                              {sr.storageLocationText || '-'}
                              {sr.cryoTank ? (
                                <div className="muted pm-cell-meta">
                                  {t('plantMaterials.storage.cryoHierarchy', {
                                    tank: sr.cryoTank,
                                    rack: sr.cryoRack || '-',
                                    box: sr.cryoBox || '-',
                                    tube: sr.cryoTube || '-',
                                  })}
                                </div>
                              ) : null}
                            </td>
                            <td className="col-numeric">{sr.temperatureC !== null ? `${sr.temperatureC} °C` : '-'}</td>
                            <td className="col-numeric">{sr.quantity} {sr.unit || ''}</td>
                            <td className="col-numeric">{sr.nextCheckDate || '-'}</td>
                            <td>{sr.status}</td>
                            <td className="col-actions">
                              {canWrite && (
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  onClick={async () => {
                                    await recordMaterialStorageMovementApi(sr.id, {
                                      movementType: 'check',
                                      notes: t('plantMaterials.storage.periodicCheckNote'),
                                    });
                                    await loadDetail(detail.id);
                                  }}
                                >
                                  {t('plantMaterials.storage.checkBtn')}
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
                      <h5>{t('plantMaterials.storage.newHeading')}</h5>
                      <div className="pm-inline-row">
                        <select value={stType} onChange={(e) => setStType(e.target.value)}>
                          {Object.entries(STORAGE_TYPE_KEYS).map(([k, key]) => (
                            <option key={k} value={k}>{t(key)}</option>
                          ))}
                        </select>
                        <input type="text" placeholder={t('plantMaterials.storage.locationPlaceholder')} value={stLocText} onChange={(e) => setStLocText(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.storage.cryoTankPlaceholder')} value={stTank} onChange={(e) => setStTank(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.storage.rackPlaceholder')} value={stRack} onChange={(e) => setStRack(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.storage.boxPlaceholder')} value={stBox} onChange={(e) => setStBox(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.storage.tubePlaceholder')} value={stTube} onChange={(e) => setStTube(e.target.value)} />
                        <input type="number" placeholder={t('plantMaterials.cultures.tempPlaceholder')} value={stTemp} onChange={(e) => setStTemp(e.target.value)} />
                        <input type="date" title={t('plantMaterials.storage.nextCheckDateTitle')} value={stNextCheck} onChange={(e) => setStNextCheck(e.target.value)} />
                        <input type="number" placeholder={t('plantMaterials.common.quantityPlaceholder')} value={stQty} onChange={(e) => setStQty(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.common.unitPlaceholder')} value={stUnit} onChange={(e) => setStUnit(e.target.value)} />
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
                          {t('plantMaterials.storage.addBtn')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 9: Ploidy & Genetic Verification */}
              {activeTab === 'ploidy' && (
                <div className="pm-stack">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('plantMaterials.ploidy.colTestType')}</th>
                          <th className="col-numeric">{t('plantMaterials.ploidy.colDate')}</th>
                          <th>{t('plantMaterials.ploidy.colMethod')}</th>
                          <th>{t('plantMaterials.ploidy.colResult')}</th>
                          <th>{t('plantMaterials.ploidy.colPloidy')}</th>
                          <th>{t('plantMaterials.ploidy.colStatus')}</th>
                          <th>{t('plantMaterials.ploidy.colDataset')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.ploidyVerifications.map((pv) => (
                          <tr key={pv.id}>
                            <td>{translateMap(PLOIDY_TEST_KEYS, pv.testType)}</td>
                            <td className="col-numeric">{pv.testDate}</td>
                            <td>{pv.methodUsed || '-'}</td>
                            <td>{pv.resultSummary}</td>
                            <td><strong>{pv.ploidyResult || '-'}</strong></td>
                            <td>{pv.verificationStatus}</td>
                            <td className="mono-code">{pv.datasetCode || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="ui-subcard">
                      <h5>{t('plantMaterials.ploidy.newHeading')}</h5>
                      <div className="pm-inline-row">
                        <select value={plType} onChange={(e) => setPlType(e.target.value)}>
                          {Object.entries(PLOIDY_TEST_KEYS).map(([k, key]) => (
                            <option key={k} value={k}>{t(key)}</option>
                          ))}
                        </select>
                        <input type="text" placeholder={t('plantMaterials.ploidy.methodPlaceholder')} value={plMethod} onChange={(e) => setPlMethod(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.ploidy.resultSummaryPlaceholder')} value={plResult} onChange={(e) => setPlResult(e.target.value)} />
                        <input type="text" placeholder={t('plantMaterials.ploidy.ploidyPlaceholder')} value={plPloidy} onChange={(e) => setPlPloidy(e.target.value)} />
                        <select value={plDatasetId} onChange={(e) => setPlDatasetId(e.target.value)}>
                          <option value="">{t('plantMaterials.ploidy.datasetOptional')}</option>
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
                          {t('plantMaterials.ploidy.saveBtn')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 10: Experiments */}
              {activeTab === 'experiments' && (
                <div className="pm-stack">
                  <ul>
                    {detail.experimentLinks.map((el) => (
                      <li key={el.id}>
                        <button type="button" className="link-btn" onClick={() => onOpenExperiment?.(el.experimentId)}>
                          {el.experimentCode} — {el.experimentTitle}
                        </button>{' '}
                        ({el.roleInExperiment}){' '}
                        {el.seedLotCode ? t('plantMaterials.experiments.seedLotPrefix', { code: el.seedLotCode }) : ''}{' '}
                        {el.cultureCode ? t('plantMaterials.experiments.culturePrefix', { code: el.cultureCode }) : ''}
                      </li>
                    ))}
                  </ul>
                  {canWrite && (
                    <div className="pm-inline-row">
                      <select value={linkExpId} onChange={(e) => setLinkExpId(e.target.value)}>
                        <option value="">{t('plantMaterials.experiments.selectExperiment')}</option>
                        {experimentsList.map((ex) => (
                          <option key={ex.id} value={ex.id}>{ex.experimentCode} — {ex.title}</option>
                        ))}
                      </select>
                      <input type="text" placeholder={t('plantMaterials.experiments.rolePlaceholder')} value={linkExpRole} onChange={(e) => setLinkExpRole(e.target.value)} />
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
                        {t('plantMaterials.experiments.linkBtn')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 11: ELN Records */}
              {activeTab === 'eln' && (
                <div>
                  <p className="muted">{t('plantMaterials.eln.intro')}</p>
                  <ul>
                    {[
                      ...detail.ancestors
                        .filter((a) => a.elnEntryId)
                        .map((a) => ({
                          id: a.elnEntryId!,
                          code: a.elnEntryCode!,
                          ctx: t('plantMaterials.eln.ctxLineage', { type: a.relationshipType }),
                        })),
                      ...detail.explants
                        .filter((x) => x.elnEntryId)
                        .map((x) => ({
                          id: x.elnEntryId!,
                          code: x.elnEntryCode!,
                          ctx: t('plantMaterials.eln.ctxExplant', { code: x.explantCode }),
                        })),
                      ...detail.cultures
                        .filter((c) => c.elnEntryId)
                        .map((c) => ({
                          id: c.elnEntryId!,
                          code: c.elnEntryCode!,
                          ctx: t('plantMaterials.eln.ctxCulture', { code: c.cultureCode }),
                        })),
                      ...detail.regenerations
                        .filter((r) => r.elnEntryId)
                        .map((r) => ({
                          id: r.elnEntryId!,
                          code: r.elnEntryCode!,
                          ctx: t('plantMaterials.eln.ctxRegeneration', { code: r.regenerantCode }),
                        })),
                      ...detail.ploidyVerifications
                        .filter((p) => p.elnEntryId)
                        .map((p) => ({
                          id: p.elnEntryId!,
                          code: p.elnEntryCode!,
                          ctx: t('plantMaterials.eln.ctxPloidy', { type: p.testType }),
                        })),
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
                <div className="pm-stack">
                  <ul>
                    {detail.datasetLinks.map((dl) => (
                      <li key={dl.id}>
                        <button type="button" className="link-btn" onClick={() => onOpenDataset?.(dl.datasetId)}>
                          {dl.datasetCode} — {dl.datasetTitle}
                        </button>{' '}
                        ({dl.datasetStatus}){' '}
                        {dl.cultureStage ? t('plantMaterials.datasets.stagePrefix', { stage: dl.cultureStage }) : ''}
                      </li>
                    ))}
                  </ul>
                  {canWrite && (
                    <div className="pm-inline-row">
                      <select value={linkDsId} onChange={(e) => setLinkDsId(e.target.value)}>
                        <option value="">{t('plantMaterials.datasets.selectDataset')}</option>
                        {datasetsList.map((d) => (
                          <option key={d.id} value={d.id}>{d.datasetCode} — {d.title}</option>
                        ))}
                      </select>
                      <input type="text" placeholder={t('plantMaterials.datasets.cultureStagePlaceholder')} value={linkDsStage} onChange={(e) => setLinkDsStage(e.target.value)} />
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
                        {t('plantMaterials.datasets.linkBtn')}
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
          <div className="modal-card pm-modal-card">
            <h3>{t('plantMaterials.createModal.title')}</h3>
            {error && <div className="error-banner" role="alert">{error}</div>}
            <form onSubmit={handleCreateMaterial} className="pm-modal-form">
              <div className="pm-modal-row-1-2">
                <input type="text" required placeholder={t('plantMaterials.createModal.codePlaceholder')} value={newCode} onChange={(e) => setNewCode(e.target.value)} />
                <input type="text" required placeholder={t('plantMaterials.createModal.namePlaceholder')} value={newName} onChange={(e) => setNewName(e.target.value)} />
              </div>
              <div className="pm-modal-row-2">
                <select value={newType} onChange={(e) => setNewType(e.target.value)}>
                  {Object.entries(MATERIAL_TYPE_KEYS).map(([k, key]) => (
                    <option key={k} value={k}>{t(key)}</option>
                  ))}
                  <option value="__custom__">{t('plantMaterials.createModal.customTypeOption')}</option>
                </select>
                {newType === '__custom__' ? (
                  <input type="text" required placeholder={t('plantMaterials.createModal.customTypePlaceholder')} value={newCustomType} onChange={(e) => setNewCustomType(e.target.value)} />
                ) : (
                  <input type="text" placeholder={t('plantMaterials.createModal.scientificNamePlaceholder')} value={newScientificName} onChange={(e) => setNewScientificName(e.target.value)} />
                )}
              </div>
              <div className="pm-modal-row-3">
                <input type="text" placeholder={t('plantMaterials.createModal.genusPlaceholder')} value={newGenus} onChange={(e) => setNewGenus(e.target.value)} />
                <input type="text" placeholder={t('plantMaterials.createModal.speciesPlaceholder')} value={newSpecies} onChange={(e) => setNewSpecies(e.target.value)} />
                <input type="text" placeholder={t('plantMaterials.createModal.cultivarPlaceholder')} value={newCultivar} onChange={(e) => setNewCultivar(e.target.value)} />
              </div>
              <div className="pm-modal-row-2">
                <input type="text" placeholder={t('plantMaterials.createModal.genotypePlaceholder')} value={newGenotype} onChange={(e) => setNewGenotype(e.target.value)} />
                <input type="text" placeholder={t('plantMaterials.ploidy.ploidyPlaceholder')} value={newPloidy} onChange={(e) => setNewPloidy(e.target.value)} />
              </div>
              <div className="pm-modal-row-2">
                <input type="text" placeholder={t('plantMaterials.createModal.geneticSourcePlaceholder')} value={newSource} onChange={(e) => setNewSource(e.target.value)} />
                <input type="text" placeholder={t('plantMaterials.createModal.providerPlaceholder')} value={newProvider} onChange={(e) => setNewProvider(e.target.value)} />
              </div>
              <div className="pm-modal-row-2">
                <select value={newProjectId} onChange={(e) => setNewProjectId(e.target.value)}>
                  <option value="">{t('plantMaterials.createModal.projectOptional')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.code} — {p.title}</option>
                  ))}
                </select>
                <select value={newSampleId} onChange={(e) => setNewSampleId(e.target.value)}>
                  <option value="">{t('plantMaterials.createModal.primarySampleOptional')}</option>
                  {samplesList.map((s) => (
                    <option key={s.id} value={s.id}>{s.sampleCode} — {s.name}</option>
                  ))}
                </select>
              </div>
              <textarea rows={2} placeholder={t('plantMaterials.common.descriptionPlaceholder')} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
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
              <div className="pm-modal-actions">
                <button type="button" className="secondary-btn" onClick={handleCloseCreateModal}>{t('plantMaterials.common.cancelBtn')}</button>
                <button type="submit" className="primary-btn">
                  {pendingCreatedMaterial ? t('plantMaterials.createModal.retryFieldsBtn') : t('plantMaterials.createModal.createBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <LabelPrintDrawer
        open={labelDrawerOpen}
        onClose={() => setLabelDrawerOpen(false)}
        targetType="in_vitro_culture"
        targetTypeLabel={t('plantMaterials.drawer.inVitroCulturesLabel')}
        items={(detail?.cultures ?? []).map((c) => ({
          id: c.id,
          code: c.cultureCode,
          label: `${detail?.name ?? ''} — ${c.mediaName}`,
        }))}
      />

      <Drawer
        open={editMaterialOpen && Boolean(detail)}
        onClose={() => setEditMaterialOpen(false)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setEditMaterialOpen(false)}
              disabled={editMaterialSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="plant-material-edit-save-btn"
              disabled={editMaterialSaving || !detail || !editMaterialForm.name.trim()}
              onClick={async () => {
                if (!detail) return;
                setEditMaterialSaving(true);
                try {
                  await updatePlantMaterialApi(detail.id, {
                    name: editMaterialForm.name.trim(),
                    genotype: editMaterialForm.genotype.trim() || null,
                    description: editMaterialForm.notes.trim() || null,
                  });
                  setEditMaterialOpen(false);
                  await loadDetail(detail.id);
                  await loadList();
                } finally {
                  setEditMaterialSaving(false);
                }
              }}
            >
              {editMaterialSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        <div className="phase2-drawer-body">
          <label className="field-label">
            <span>{t('adminCrud.fields.name')}</span>
            <input
              type="text"
              className="ui-input"
              value={editMaterialForm.name}
              onChange={(e) => setEditMaterialForm((prev) => ({ ...prev, name: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.genotype')}</span>
            <input
              type="text"
              className="ui-input"
              value={editMaterialForm.genotype}
              onChange={(e) => setEditMaterialForm((prev) => ({ ...prev, genotype: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.notes')}</span>
            <textarea
              className="ui-textarea"
              rows={3}
              value={editMaterialForm.notes}
              onChange={(e) => setEditMaterialForm((prev) => ({ ...prev, notes: e.target.value }))}
            />
          </label>
        </div>
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={deleteMaterialOpen && Boolean(detail)}
        onClose={() => setDeleteMaterialOpen(false)}
        itemLabel={detail ? `${detail.materialCode} — ${detail.name}` : ''}
        testIdPrefix="plant-material"
        onConfirmDelete={async (force) => {
          if (!detail) return;
          await deletePlantMaterialApi(detail.id, force);
          setSelectedId(null);
          await loadList();
        }}
        onArchiveInstead={
          detail && detail.status !== 'archived'
            ? async () => {
                await archivePlantMaterialApi(detail.id);
                await loadDetail(detail.id);
                await loadList();
              }
            : undefined
        }
      />

      <BulkCsvImportDrawer
        open={csvImportOpen}
        onClose={() => setCsvImportOpen(false)}
        entity="plant_materials"
        entityLabel={t('plantMaterials.drawer.plantMaterialsLabel')}
        onImported={() => void loadList()}
      />
    </div>
  );
};
