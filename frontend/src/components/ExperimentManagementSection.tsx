import React, { useCallback, useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import {
  archiveExperiment,
  createElnEntryApi,
  createExperiment,
  createExperimentGroupApi,
  createExperimentReplicateApi,
  deleteExperimentGroupApi,
  fetchElnEntries,
  fetchExperimentById,
  fetchExperiments,
  fetchSamples,
  generateReplicatesForGroupApi,
  linkSampleToExperimentApi,
  listAnalysesApi,
  listDatasetsApi,
  listEquipmentUsageLogsApi,
  listStockMovementsApi,
  saveEntityFieldValuesApi,
  unlinkSampleFromExperimentApi,
  updateExperiment,
  updateExperimentGroupApi,
  updateExperimentReplicateApi,
} from '../api/client.js';
import type {
  AnalysisSummaryItem,
  AuthSessionPayload,
  CreateExperimentPayload,
  DatasetSummaryItem,
  ElnEntryItem,
  ElnEntryType,
  EquipmentUsageLogItem,
  ExperimentDetailItem,
  ExperimentGroupItem,
  ExperimentGroupType,
  ExperimentReplicateItem,
  ExperimentReplicateStatus,
  ExperimentSampleUsageRole,
  ExperimentSortBy,
  ExperimentStatus,
  ExperimentSummaryItem,
  LabResearcherOption,
  LabRole,
  ProjectSummaryItem,
  SampleItem,
  SaveEntityFieldValueInput,
  SortOrder,
  StockMovementItem,
  UpdateExperimentPayload,
} from '../types/api.js';

interface ExperimentManagementSectionProps {
  session: AuthSessionPayload;
  projects: ProjectSummaryItem[];
  initialProjectFilter?: string;
  initialExperimentId?: string;
  onClearInitialFilters?: () => void;
  onNavigateToSample?: (sampleId: string, sampleCode: string) => void;
  onNavigateToEln?: (experimentId: string, entryId?: string) => void;
  onNavigateToInventory?: (itemId: string) => void;
  onNavigateToEquipment?: (equipmentId: string) => void;
  onNavigateToDataset?: (datasetId: string) => void;
  onNavigateToAnalysis?: (analysisId: string) => void;
}

export const EXPERIMENT_TYPE_LABELS: Record<string, string> = {
  tissue_culture: 'Doku Kültürü / Sentetik Tohum',
  stress_tolerance: 'Abiyotik Stres Toleransı',
  molecular_assay: 'Moleküler Analiz / qPCR',
  transformation: 'Genetik Transformasyon / CRISPR',
  field_trial: 'Sera / Tarla Denemesi',
  pathogen_challenge: 'Patojen İnokülasyon / Dayanıklılık',
  seed_viability: 'Tohum Çimlenme & Canlılık Testi',
  other: 'Diğer Bilimsel Deney',
};

export const EXPERIMENT_DESIGN_LABELS: Record<string, string> = {
  completely_randomized: 'Tesadüf Parselleri (CRD)',
  randomized_complete_block: 'Tesadüf Blokları (RCBD)',
  full_factorial: 'Tam Faktöriyel Tasarım',
  split_plot: 'Bölünmüş Parseller (Split-Plot)',
  latin_square: 'Latin Kare Tasarımı',
  dose_response: 'Doz-Yanıt Eğrisi Tasarımı',
  custom: 'Özel Deney Tasarımı',
};

export const EXPERIMENT_STATUS_LABELS: Record<ExperimentStatus, string> = {
  planned: 'Planlandı',
  active: 'Aktif Yürütülüyor',
  on_hold: 'Askıda',
  completed: 'Tamamlandı',
  archived: 'Arşivlendi',
};

export const GROUP_TYPE_LABELS: Record<ExperimentGroupType, string> = {
  control: 'Kontrol Grubu',
  positive_control: 'Pozitif Kontrol',
  negative_control: 'Negatif Kontrol',
  treatment: 'Uygulama Grubu',
};

export const REPLICATE_STATUS_LABELS: Record<ExperimentReplicateStatus, string> = {
  planned: 'Planlandı',
  in_progress: 'Devam Ediyor',
  completed: 'Tamamlandı',
  excluded: 'Hariç Tutuldu',
};

export const USAGE_ROLE_LABELS: Record<ExperimentSampleUsageRole, string> = {
  source_material: 'Kaynak Materyal',
  input_material: 'Girdi Numunesi',
  treatment_sample: 'Uygulama Numunesi',
  replicate_sample: 'Tekerrür Numunesi',
  output_sample: 'Çıktı / Hasat Numunesi',
  quality_control: 'Kalite Kontrol (QC)',
};

const LAB_ROLE_LABELS: Record<LabRole, string> = {
  lab_admin: 'Laboratuvar Yöneticisi',
  principal_investigator: 'Baş Araştırmacı (PI)',
  researcher: 'Araştırmacı',
  analyst: 'Analist',
  technician: 'Teknisyen',
  quality_manager: 'Kalite Yöneticisi',
  viewer: 'Gözlemci',
};

interface MetadataEntry {
  key: string;
  value: string;
}

interface ExperimentFormState {
  experimentCode: string;
  title: string;
  projectId: string;
  leadResearcherId: string;
  experimentType: string;
  designType: string;
  organismSpecies: string;
  genotypeCultivar: string;
  experimentalMaterial: string;
  experimentalUnit: string;
  treatmentSummary: string;
  plannedReplicatesPerGroup: number;
  startDate: string;
  endDate: string;
  status: Exclude<ExperimentStatus, 'archived'>;
  objective: string;
  description: string;
  notes: string;
  metadataEntries: MetadataEntry[];
}

function createEmptyExperimentForm(
  defaultResearcherId: string,
  defaultProjectId = ''
): ExperimentFormState {
  return {
    experimentCode: '',
    title: '',
    projectId: defaultProjectId,
    leadResearcherId: defaultResearcherId,
    experimentType: 'tissue_culture',
    designType: 'completely_randomized',
    organismSpecies: '',
    genotypeCultivar: '',
    experimentalMaterial: '',
    experimentalUnit: '',
    treatmentSummary: '',
    plannedReplicatesPerGroup: 3,
    startDate: new Date().toISOString().slice(0, 10),
    endDate: '',
    status: 'planned',
    objective: '',
    description: '',
    notes: '',
    metadataEntries: [],
  };
}

function experimentToFormState(exp: ExperimentDetailItem): ExperimentFormState {
  const metadataEntries: MetadataEntry[] = Object.entries(exp.metadata ?? {}).map(
    ([key, val]) => ({
      key,
      value: val === null ? '' : String(val),
    })
  );

  return {
    experimentCode: exp.experimentCode,
    title: exp.title,
    projectId: exp.project.id,
    leadResearcherId: exp.leadResearcher.id,
    experimentType: exp.experimentType,
    designType: exp.designType,
    organismSpecies: exp.organismSpecies ?? '',
    genotypeCultivar: exp.genotypeCultivar ?? '',
    experimentalMaterial: exp.experimentalMaterial ?? '',
    experimentalUnit: exp.experimentalUnit ?? '',
    treatmentSummary: exp.treatmentSummary ?? '',
    plannedReplicatesPerGroup: exp.plannedReplicatesPerGroup,
    startDate: exp.startDate ?? '',
    endDate: exp.endDate ?? '',
    status:
      exp.status === 'archived'
        ? 'completed'
        : (exp.status as Exclude<ExperimentStatus, 'archived'>),
    objective: exp.objective ?? '',
    description: exp.description ?? '',
    notes: exp.notes ?? '',
    metadataEntries,
  };
}

function serializeMetadataEntries(entries: MetadataEntry[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const entry of entries) {
    const k = entry.key.trim();
    if (!k) continue;
    const rawVal = entry.value.trim();
    if (rawVal === '') {
      result[k] = null;
    } else if (rawVal === 'true') {
      result[k] = true;
    } else if (rawVal === 'false') {
      result[k] = false;
    } else if (/^-?\d+(\.\d+)?$/.test(rawVal)) {
      const num = Number(rawVal);
      result[k] = Number.isFinite(num) ? num : rawVal;
    } else {
      result[k] = rawVal;
    }
  }
  return result;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('tr-TR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const ExperimentManagementSection: React.FC<
  ExperimentManagementSectionProps
> = ({
  session,
  projects,
  initialProjectFilter,
  initialExperimentId,
  onClearInitialFilters,
  onNavigateToSample,
  onNavigateToEln,
  onNavigateToInventory,
  onNavigateToEquipment,
  onNavigateToDataset,
  onNavigateToAnalysis,
}) => {
  const canWrite = session.activeLab.role !== 'viewer';

  const [experiments, setExperiments] = useState<ExperimentSummaryItem[]>([]);
  const [labMembers, setLabMembers] = useState<LabResearcherOption[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10,
    totalCount: 0,
    totalPages: 1,
  });

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Filters & sorting
  const [searchText, setSearchText] = useState('');
  const [projectFilter, setProjectFilter] = useState(initialProjectFilter ?? '');
  const [experimentTypeFilter, setExperimentTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<ExperimentStatus | ''>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<ExperimentSortBy>('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Detail modal
  const [detailExperiment, setDetailExperiment] =
    useState<ExperimentDetailItem | null>(null);
  const [detailTab, setDetailTab] = useState<
    'overview' | 'groups' | 'replicates' | 'samples' | 'eln' | 'inventory' | 'equipment' | 'datasets'
  >('overview');
  const [expDatasets, setExpDatasets] = useState<DatasetSummaryItem[]>([]);
  const [loadingExpDatasets, setLoadingExpDatasets] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Inventory movements for detail experiment
  const [expInventoryMovements, setExpInventoryMovements] = useState<StockMovementItem[]>([]);
  const [loadingExpInventory, setLoadingExpInventory] = useState(false);

  // Equipment usage logs for detail experiment
  const [expEquipmentLogs, setExpEquipmentLogs] = useState<EquipmentUsageLogItem[]>([]);
  const [loadingExpEquipment, setLoadingExpEquipment] = useState(false);

  // ELN entries for detail experiment
  const [expElnEntries, setExpElnEntries] = useState<ElnEntryItem[]>([]);
  const [expAnalyses, setExpAnalyses] = useState<AnalysisSummaryItem[]>([]);
  const [loadingExpEln, setLoadingExpEln] = useState(false);
  const [quickElnCode, setQuickElnCode] = useState('');
  const [quickElnTitle, setQuickElnTitle] = useState('');
  const [quickElnType, setQuickElnType] = useState<ElnEntryType>('observation');
  const [quickElnContent, setQuickElnContent] = useState('');
  const [quickElnError, setQuickElnError] = useState<string | null>(null);
  const [submittingQuickEln, setSubmittingQuickEln] = useState(false);

  // Available samples for linking inside detail modal
  const [linkableSamples, setLinkableSamples] = useState<SampleItem[]>([]);
  const [loadingLinkableSamples, setLoadingLinkableSamples] = useState(false);

  // Create / Edit Experiment modal
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingExperimentId, setEditingExperimentId] = useState<string | null>(null);
  const [formState, setFormState] = useState<ExperimentFormState>(() =>
    createEmptyExperimentForm(session.user.id)
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submittingForm, setSubmittingForm] = useState(false);
  const [customFieldDrafts, setCustomFieldDrafts] = useState<SaveEntityFieldValueInput[]>([]);
  const [customFieldError, setCustomFieldError] = useState<string | null>(null);
  const [pendingCreatedExperiment, setPendingCreatedExperiment] = useState<ExperimentDetailItem | null>(null);

  // Archive Experiment modal
  const [archivingExperiment, setArchivingExperiment] =
    useState<ExperimentSummaryItem | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [submittingArchive, setSubmittingArchive] = useState(false);

  // Group Form state inside detail modal
  const [groupFormOpen, setGroupFormOpen] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupCode, setGroupCode] = useState('');
  const [groupName, setGroupName] = useState('');
  const [groupType, setGroupType] = useState<ExperimentGroupType>('treatment');
  const [treatmentName, setTreatmentName] = useState('');
  const [treatmentDose, setTreatmentDose] = useState('');
  const [treatmentUnit, setTreatmentUnit] = useState('');
  const [groupExperimentalUnit, setGroupExperimentalUnit] = useState('');
  const [groupReplicateCount, setGroupReplicateCount] = useState(3);
  const [groupBlockLabel, setGroupBlockLabel] = useState('');
  const [groupDescription, setGroupDescription] = useState('');
  const [autoGenReplicates, setAutoGenReplicates] = useState(true);
  const [groupFormError, setGroupFormError] = useState<string | null>(null);
  const [submittingGroup, setSubmittingGroup] = useState(false);

  // Replicate Form state inside detail modal
  const [repFormOpen, setRepFormOpen] = useState(false);
  const [repGroupId, setRepGroupId] = useState('');
  const [repNumber, setRepNumber] = useState(1);
  const [repCode, setRepCode] = useState('');
  const [repUnitLabel, setRepUnitLabel] = useState('');
  const [repBlockNumber, setRepBlockNumber] = useState('');
  const [repSampleId, setRepSampleId] = useState('');
  const [repStatus, setRepStatus] = useState<ExperimentReplicateStatus>('planned');
  const [repNotes, setRepNotes] = useState('');
  const [repFormError, setRepFormError] = useState<string | null>(null);
  const [submittingRep, setSubmittingRep] = useState(false);

  // Sample link form state inside detail modal
  const [linkSampleId, setLinkSampleId] = useState('');
  const [linkUsageRole, setLinkUsageRole] =
    useState<ExperimentSampleUsageRole>('input_material');
  const [linkGroupId, setLinkGroupId] = useState('');
  const [linkReplicateId, setLinkReplicateId] = useState('');
  const [linkNotes, setLinkNotes] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [submittingLink, setSubmittingLink] = useState(false);

  useEffect(() => {
    if (initialProjectFilter !== undefined) {
      setProjectFilter(initialProjectFilter);
      setPage(1);
    }
  }, [initialProjectFilter]);

  useEffect(() => {
    setPage(1);
    setDetailExperiment(null);
    setFormMode(null);
    setArchivingExperiment(null);
    setSuccessMessage(null);
  }, [session.activeLab.id]);

  const loadExperiments = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetchExperiments({
        search: searchText,
        projectId: projectFilter || undefined,
        experimentType: experimentTypeFilter || undefined,
        status: statusFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        sortBy,
        sortOrder,
        page,
        pageSize,
      });
      setExperiments(res.items);
      setPagination(res.pagination);
      setLabMembers(res.labMembers);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Deneyler yüklenirken hata oluştu.'
      );
    } finally {
      setLoading(false);
    }
  }, [
    searchText,
    projectFilter,
    experimentTypeFilter,
    statusFilter,
    dateFrom,
    dateTo,
    sortBy,
    sortOrder,
    page,
    pageSize,
    session.activeLab.id,
  ]);

  useEffect(() => {
    void loadExperiments();
  }, [loadExperiments]);

  const loadLinkableSamplesForProject = useCallback(async (projectId: string) => {
    setLoadingLinkableSamples(true);
    try {
      const [projSamplesRes, unassignedSamplesRes] = await Promise.all([
        fetchSamples({ projectId, pageSize: 100 }),
        fetchSamples({ projectId: 'unassigned', pageSize: 100 }),
      ]);
      const combined = [...projSamplesRes.items, ...unassignedSamplesRes.items].filter(
        (s) => s.status !== 'archived'
      );
      setLinkableSamples(combined);
    } catch {
      setLinkableSamples([]);
    } finally {
      setLoadingLinkableSamples(false);
    }
  }, []);

  const handleOpenDetail = useCallback(
    async (
      experimentId: string,
      targetTab: 'overview' | 'groups' | 'replicates' | 'samples' = 'overview'
    ) => {
      setLoadingDetail(true);
      setErrorMessage(null);
      try {
        const res = await fetchExperimentById(experimentId);
        setDetailExperiment(res.experiment);
        setDetailTab(targetTab);
        setGroupFormOpen(false);
        setRepFormOpen(false);
        setLinkError(null);
        void loadLinkableSamplesForProject(res.experiment.project.id);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Deney detayı yüklenemedi.'
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [loadLinkableSamplesForProject]
  );

  useEffect(() => {
    if (initialExperimentId) {
      void handleOpenDetail(initialExperimentId, 'overview');
    }
  }, [initialExperimentId, handleOpenDetail]);

  const handleResetFilters = () => {
    setSearchText('');
    setProjectFilter('');
    setExperimentTypeFilter('');
    setStatusFilter('');
    setDateFrom('');
    setDateTo('');
    setSortBy('createdAt');
    setSortOrder('desc');
    setPage(1);
    if (onClearInitialFilters) {
      onClearInitialFilters();
    }
  };

  const writableProjects = projects.filter(
    (p) => p.status === 'planning' || p.status === 'active' || p.status === 'on_hold'
  );

  const handleCloseFormModal = () => {
    setFormMode(null);
    setPendingCreatedExperiment(null);
    setCustomFieldDrafts([]);
    setCustomFieldError(null);
    setFormError(null);
  };

  const handleOpenCreateModal = () => {
    setFormError(null);
    setEditingExperimentId(null);
    setPendingCreatedExperiment(null);
    setCustomFieldDrafts([]);
    setCustomFieldError(null);
    const defaultProjId =
      projectFilter && writableProjects.some((p) => p.id === projectFilter)
        ? projectFilter
        : (writableProjects[0]?.id ?? '');
    setFormState(createEmptyExperimentForm(session.user.id, defaultProjId));
    setFormMode('create');
  };

  const handleOpenEditModal = (exp: ExperimentDetailItem) => {
    setFormError(null);
    setEditingExperimentId(exp.id);
    setFormState(experimentToFormState(exp));
    setFormMode('edit');
  };

  const handleExperimentFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmittingForm(true);

    try {
      const metadata = serializeMetadataEntries(formState.metadataEntries);
      if (formMode === 'create') {
        if (!formState.projectId) {
          setFormError('Her deney bir araştırma projesine bağlı olmalıdır.');
          setSubmittingForm(false);
          return;
        }
        if (customFieldError) {
          setFormError(customFieldError);
          setSubmittingForm(false);
          return;
        }
        let createdExp = pendingCreatedExperiment;
        if (!createdExp) {
          const payload: CreateExperimentPayload = {
            experimentCode: formState.experimentCode.trim().toUpperCase(),
            title: formState.title.trim(),
            projectId: formState.projectId,
            leadResearcherId: formState.leadResearcherId || session.user.id,
            experimentType: formState.experimentType,
            designType: formState.designType,
            organismSpecies: formState.organismSpecies.trim() || null,
            genotypeCultivar: formState.genotypeCultivar.trim() || null,
            experimentalMaterial: formState.experimentalMaterial.trim() || null,
            experimentalUnit: formState.experimentalUnit.trim() || null,
            treatmentSummary: formState.treatmentSummary.trim() || null,
            plannedReplicatesPerGroup: Number(formState.plannedReplicatesPerGroup) || 3,
            startDate: formState.startDate || null,
            endDate: formState.endDate || null,
            status: formState.status,
            objective: formState.objective.trim() || null,
            description: formState.description.trim() || null,
            notes: formState.notes.trim() || null,
            metadata,
          };
          const res = await createExperiment(payload);
          createdExp = res.experiment;
          setPendingCreatedExperiment(createdExp);
          setDetailExperiment(createdExp);
          setDetailTab('groups');
          void loadLinkableSamplesForProject(createdExp.project.id);
          await loadExperiments();
        }
        if (customFieldDrafts.length > 0) {
          try {
            await saveEntityFieldValuesApi('experiment', createdExp.id, customFieldDrafts);
          } catch (fieldErr) {
            const msg =
              fieldErr instanceof Error ? fieldErr.message : 'Özel alan değerleri kaydedilemedi.';
            setFormError(
              `Deney (${createdExp.experimentCode}) oluşturuldu, ancak özel alan değerleri kaydedilemedi: ${msg}. Alanları düzeltip tekrar deneyin; deney yeniden oluşturulmayacaktır.`
            );
            return;
          }
        }
        setSuccessMessage(
          `Deney oluşturuldu: ${createdExp.experimentCode} — ${createdExp.title}`
        );
        setPendingCreatedExperiment(null);
        setFormMode(null);
        setCustomFieldDrafts([]);
        setCustomFieldError(null);
      } else if (formMode === 'edit' && editingExperimentId) {
        const payload: UpdateExperimentPayload = {
          experimentCode: formState.experimentCode.trim().toUpperCase(),
          title: formState.title.trim(),
          leadResearcherId: formState.leadResearcherId || session.user.id,
          experimentType: formState.experimentType,
          designType: formState.designType,
          organismSpecies: formState.organismSpecies.trim() || null,
          genotypeCultivar: formState.genotypeCultivar.trim() || null,
          experimentalMaterial: formState.experimentalMaterial.trim() || null,
          experimentalUnit: formState.experimentalUnit.trim() || null,
          treatmentSummary: formState.treatmentSummary.trim() || null,
          plannedReplicatesPerGroup: Number(formState.plannedReplicatesPerGroup) || 3,
          startDate: formState.startDate || null,
          endDate: formState.endDate || null,
          status: formState.status,
          objective: formState.objective.trim() || null,
          description: formState.description.trim() || null,
          notes: formState.notes.trim() || null,
          metadata,
        };
        const res = await updateExperiment(editingExperimentId, payload);
        setSuccessMessage(
          `Deney güncellendi: ${res.experiment.experimentCode} — ${res.experiment.title}`
        );
        setFormMode(null);
        if (detailExperiment && detailExperiment.id === res.experiment.id) {
          setDetailExperiment(res.experiment);
        }
        await loadExperiments();
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Deney kaydedilirken hata oluştu.'
      );
    } finally {
      setSubmittingForm(false);
    }
  };

  const handleConfirmArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archivingExperiment) return;
    setSubmittingArchive(true);
    setArchiveError(null);
    try {
      const res = await archiveExperiment(
        archivingExperiment.id,
        archiveReason.trim() || null
      );
      setSuccessMessage(
        `Deney arşivlendi: ${res.experiment.experimentCode} (${res.experiment.title})`
      );
      if (detailExperiment && detailExperiment.id === res.experiment.id) {
        setDetailExperiment(res.experiment);
      }
      setArchivingExperiment(null);
      await loadExperiments();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : 'Deney arşivlenirken hata oluştu.'
      );
    } finally {
      setSubmittingArchive(false);
    }
  };

  // Group handlers
  const handleOpenNewGroupForm = () => {
    if (!detailExperiment) return;
    setEditingGroupId(null);
    setGroupCode(`G-${detailExperiment.groups.length + 1}`);
    setGroupName('');
    setGroupType(detailExperiment.groups.length === 0 ? 'control' : 'treatment');
    setTreatmentName('');
    setTreatmentDose('');
    setTreatmentUnit('');
    setGroupExperimentalUnit(detailExperiment.experimentalUnit ?? '');
    setGroupReplicateCount(detailExperiment.plannedReplicatesPerGroup || 3);
    setGroupBlockLabel('');
    setGroupDescription('');
    setAutoGenReplicates(true);
    setGroupFormError(null);
    setGroupFormOpen(true);
  };

  const handleOpenEditGroupForm = (g: ExperimentGroupItem) => {
    setEditingGroupId(g.id);
    setGroupCode(g.groupCode);
    setGroupName(g.name);
    setGroupType(g.groupType);
    setTreatmentName(g.treatmentName);
    setTreatmentDose(g.treatmentDose !== null ? String(g.treatmentDose) : '');
    setTreatmentUnit(g.treatmentUnit ?? '');
    setGroupExperimentalUnit(g.experimentalUnit ?? '');
    setGroupReplicateCount(g.replicateCount);
    setGroupBlockLabel(g.blockLabel ?? '');
    setGroupDescription(g.description ?? '');
    setGroupFormError(null);
    setGroupFormOpen(true);
  };

  const handleGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailExperiment) return;
    setGroupFormError(null);
    setSubmittingGroup(true);
    try {
      const doseNum =
        treatmentDose.trim() !== '' ? Number(treatmentDose.trim()) : null;
      if (editingGroupId) {
        const res = await updateExperimentGroupApi(
          detailExperiment.id,
          editingGroupId,
          {
            groupCode: groupCode.trim().toUpperCase(),
            name: groupName.trim(),
            groupType,
            treatmentName: treatmentName.trim(),
            treatmentDose: doseNum,
            treatmentUnit: treatmentUnit.trim() || null,
            experimentalUnit: groupExperimentalUnit.trim() || null,
            replicateCount: Number(groupReplicateCount) || 3,
            blockLabel: groupBlockLabel.trim() || null,
            description: groupDescription.trim() || null,
          }
        );
        setDetailExperiment(res.experiment);
        setSuccessMessage('Deney grubu güncellendi.');
      } else {
        const res = await createExperimentGroupApi(detailExperiment.id, {
          groupCode: groupCode.trim().toUpperCase(),
          name: groupName.trim(),
          groupType,
          treatmentName: treatmentName.trim(),
          treatmentDose: doseNum,
          treatmentUnit: treatmentUnit.trim() || null,
          experimentalUnit: groupExperimentalUnit.trim() || null,
          replicateCount: Number(groupReplicateCount) || 3,
          blockLabel: groupBlockLabel.trim() || null,
          description: groupDescription.trim() || null,
          displayOrder: detailExperiment.groups.length + 1,
          autoGenerateReplicates: autoGenReplicates,
        });
        setDetailExperiment(res.experiment);
        setSuccessMessage('Yeni deney grubu eklendi.');
      }
      setGroupFormOpen(false);
      await loadExperiments();
    } catch (err) {
      setGroupFormError(
        err instanceof Error ? err.message : 'Deney grubu kaydedilemedi.'
      );
    } finally {
      setSubmittingGroup(false);
    }
  };

  const handleDeactivateGroup = async (groupId: string) => {
    if (!detailExperiment) return;
    setErrorMessage(null);
    try {
      const res = await deleteExperimentGroupApi(detailExperiment.id, groupId);
      setDetailExperiment(res.experiment);
      setSuccessMessage('Deney grubu pasife alındı.');
      await loadExperiments();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Deney grubu pasife alınamadı.'
      );
    }
  };

  const handleGenerateReplicates = async (groupId: string) => {
    if (!detailExperiment) return;
    setErrorMessage(null);
    try {
      const res = await generateReplicatesForGroupApi(detailExperiment.id, groupId);
      setDetailExperiment(res.experiment);
      setSuccessMessage('Grup için eksik tekerrürler oluşturuldu.');
      await loadExperiments();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Tekerrürler oluşturulamadı.'
      );
    }
  };

  // Replicate handlers
  const handleOpenNewReplicateForm = () => {
    if (!detailExperiment || detailExperiment.groups.length === 0) return;
    const firstGroup = detailExperiment.groups[0]!;
    const groupReps = detailExperiment.replicates.filter(
      (r) => r.groupId === firstGroup.id
    );
    const nextNum = groupReps.length + 1;
    setRepGroupId(firstGroup.id);
    setRepNumber(nextNum);
    setRepCode(`${firstGroup.groupCode}-R${nextNum}`);
    setRepUnitLabel(firstGroup.experimentalUnit ?? '');
    setRepBlockNumber('');
    setRepSampleId('');
    setRepStatus('planned');
    setRepNotes('');
    setRepFormError(null);
    setRepFormOpen(true);
  };

  const handleReplicateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailExperiment) return;
    setRepFormError(null);
    setSubmittingRep(true);
    try {
      const res = await createExperimentReplicateApi(detailExperiment.id, {
        groupId: repGroupId,
        replicateNumber: Number(repNumber),
        replicateCode: repCode.trim().toUpperCase(),
        experimentalUnitLabel: repUnitLabel.trim() || null,
        blockNumber: repBlockNumber.trim() ? Number(repBlockNumber.trim()) : null,
        sampleId: repSampleId || null,
        status: repStatus,
        outcomeNotes: repNotes.trim() || null,
      });
      setDetailExperiment(res.experiment);
      setRepFormOpen(false);
      setSuccessMessage('Yeni tekerrür kaydı eklendi.');
      await loadExperiments();
    } catch (err) {
      setRepFormError(
        err instanceof Error ? err.message : 'Tekerrür eklenemedi.'
      );
    } finally {
      setSubmittingRep(false);
    }
  };

  const handleQuickReplicateStatus = async (
    rep: ExperimentReplicateItem,
    nextStatus: ExperimentReplicateStatus
  ) => {
    if (!detailExperiment) return;
    try {
      const res = await updateExperimentReplicateApi(detailExperiment.id, rep.id, {
        status: nextStatus,
      });
      setDetailExperiment(res.experiment);
      setSuccessMessage(`${rep.replicateCode} tekerrür durumu güncellendi.`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Tekerrür durumu güncellenemedi.'
      );
    }
  };

  // Sample link handlers
  const handleLinkSampleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailExperiment || !linkSampleId) return;
    setLinkError(null);
    setSubmittingLink(true);
    try {
      const res = await linkSampleToExperimentApi(detailExperiment.id, {
        sampleId: linkSampleId,
        groupId: linkGroupId || null,
        replicateId: linkReplicateId || null,
        usageRole: linkUsageRole,
        notes: linkNotes.trim() || null,
      });
      setDetailExperiment(res.experiment);
      setLinkSampleId('');
      setLinkGroupId('');
      setLinkReplicateId('');
      setLinkNotes('');
      setSuccessMessage('Numune deney ile başarıyla ilişkilendirildi.');
      await loadExperiments();
    } catch (err) {
      setLinkError(
        err instanceof Error ? err.message : 'Numune deneye bağlanamadı.'
      );
    } finally {
      setSubmittingLink(false);
    }
  };

  const handleUnlinkSample = async (sampleId: string, sampleCode: string) => {
    if (!detailExperiment) return;
    try {
      const res = await unlinkSampleFromExperimentApi(
        detailExperiment.id,
        sampleId,
        'Kullanıcı tarafından deney ilişkisinden çıkarıldı'
      );
      setDetailExperiment(res.experiment);
      setSuccessMessage(
        `${sampleCode} numunesinin aktif deney ilişkisi kaldırıldı (geçmiş korundu).`
      );
      await loadExperiments();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Numune ilişkisi kaldırılamadı.'
      );
    }
  };

  const activeLinkedSampleIds = new Set(
    detailExperiment?.linkedSamples.map((l) => l.sampleId) ?? []
  );
  const availableSamplesToLink = linkableSamples.filter(
    (s) => !activeLinkedSampleIds.has(s.id)
  );

  return (
    <section className="samples-section">
      <div className="section-header">
        <div>
          <h3>Deney Yönetimi ve Deneysel Tasarım ({pagination.totalCount})</h3>
          <p className="section-subtitle">
            Aktif laboratuvarınızdaki (<code>{session.activeLab.code}</code>) araştırma
            projelerine bağlı bilimsel deneyler, uygulama grupları, tekerrürler ve
            numune ilişkileri.
          </p>
        </div>

        <div className="section-actions">
          {canWrite ? (
            <button
              type="button"
              className="primary-btn"
              disabled={writableProjects.length === 0}
              onClick={handleOpenCreateModal}
            >
              + Yeni Deney Oluştur
            </button>
          ) : (
            <span className="readonly-role-pill">
              Gözlemci Rolü (Salt Okunur Erişim)
            </span>
          )}
        </div>
      </div>

      {successMessage && (
        <div className="success-banner" role="status">
          <span>{successMessage}</span>
          <button
            type="button"
            className="banner-close-btn"
            onClick={() => setSuccessMessage(null)}
          >
            ✕
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="error-banner" role="alert">
          {errorMessage}
        </div>
      )}

      {/* Filter Panel */}
      <div className="samples-filter-panel">
        <div className="samples-filter-row">
          <div className="filter-field filter-field-grow">
            <label htmlFor="exp-search">Deney Ara</label>
            <input
              id="exp-search"
              type="search"
              placeholder="Deney kodu (örn. EXP-2026), deney adı, organizma, genotip veya uygulama..."
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                setPage(1);
              }}
              className="search-input"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="exp-project-filter">Araştırma Projesi</label>
            <select
              id="exp-project-filter"
              value={projectFilter}
              onChange={(e) => {
                setProjectFilter(e.target.value);
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">Tüm Projeler</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="exp-type-filter">Deney Tipi</label>
            <select
              id="exp-type-filter"
              value={experimentTypeFilter}
              onChange={(e) => {
                setExperimentTypeFilter(e.target.value);
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">Tüm Deney Tipleri</option>
              {Object.entries(EXPERIMENT_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="exp-status-filter">Durum</label>
            <select
              id="exp-status-filter"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as ExperimentStatus | '');
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">Tüm Durumlar</option>
              {Object.entries(EXPERIMENT_STATUS_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="samples-filter-row samples-filter-row-secondary">
          <div className="filter-field">
            <label htmlFor="exp-date-from">Tarih Aralığı (Başlangıç)</label>
            <input
              id="exp-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="status-select"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="exp-date-to">Tarih Aralığı (Bitiş)</label>
            <input
              id="exp-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="status-select"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="exp-sort-by">Sıralama Ölçütü</label>
            <select
              id="exp-sort-by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ExperimentSortBy)}
              className="status-select"
            >
              <option value="createdAt">Oluşturulma Tarihi</option>
              <option value="updatedAt">Son Güncelleme</option>
              <option value="experimentCode">Deney Kodu</option>
              <option value="title">Deney Adı</option>
              <option value="startDate">Başlangıç Tarihi</option>
              <option value="status">Durum</option>
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="exp-sort-order">Yön</label>
            <select
              id="exp-sort-order"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as SortOrder)}
              className="status-select"
            >
              <option value="desc">Azalan</option>
              <option value="asc">Artan</option>
            </select>
          </div>

          <div className="filter-field filter-field-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={handleResetFilters}
            >
              Filtreleri Temizle
            </button>
          </div>
        </div>
      </div>

      {/* Experiments Table */}
      {loading ? (
        <div className="empty-state">Deney kayıtları yükleniyor...</div>
      ) : experiments.length === 0 ? (
        <div className="empty-state">
          <p>
            Bu laboratuvar bağlamında veya seçili filtrelerde deney kaydı bulunamadı.
          </p>
          {canWrite && writableProjects.length > 0 && (
            <button
              type="button"
              className="primary-btn"
              onClick={handleOpenCreateModal}
            >
              + İlk Deneyi Oluştur
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="samples-table-wrapper">
            <table className="samples-table">
              <thead>
                <tr>
                  <th>Deney Kodu</th>
                  <th>Deney Adı &amp; Organizma / Materyal</th>
                  <th>Bağlı Proje</th>
                  <th>Tip &amp; Tasarım</th>
                  <th>Gruplar / Tekerrür / Numune</th>
                  <th>Durum</th>
                  <th>Tarih</th>
                  <th>Sorumlu</th>
                  <th>İşlemler</th>
                </tr>
              </thead>
              <tbody>
                {experiments.map((exp) => (
                  <tr
                    key={exp.id}
                    className={
                      exp.status === 'archived' ? 'sample-row-archived' : undefined
                    }
                  >
                    <td>
                      <button
                        type="button"
                        className="sample-code-link"
                        onClick={() => void handleOpenDetail(exp.id, 'overview')}
                      >
                        {exp.experimentCode}
                      </button>
                    </td>
                    <td>
                      <div className="sample-primary-cell">
                        <strong>{exp.title}</strong>
                        <span className="sample-submeta">
                          {exp.organismSpecies
                            ? formatScientificText(exp.organismSpecies)
                            : 'Tür belirtilmedi'}
                          {exp.genotypeCultivar ? ` • ${exp.genotypeCultivar}` : ''}
                          {exp.experimentalMaterial
                            ? ` • ${exp.experimentalMaterial}`
                            : ''}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="sample-project-cell">
                        <span className="project-code">{exp.project.code}</span>
                        <span className="sample-submeta">{exp.project.title}</span>
                      </div>
                    </td>
                    <td>
                      <div className="sample-storage-cell">
                        <span className="sample-type-pill">
                          {EXPERIMENT_TYPE_LABELS[exp.experimentType] ??
                            exp.experimentType}
                        </span>
                        <span className="sample-submeta">
                          {EXPERIMENT_DESIGN_LABELS[exp.designType] ??
                            exp.designType}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="exp-counts-cell">
                        <span>{exp.groupCount} Grup</span>
                        <span>{exp.replicateCount} Tekerrür</span>
                        <span>{exp.linkedSampleCount} Numune</span>
                      </div>
                    </td>
                    <td>
                      <span className={`badge exp-status-${exp.status}`}>
                        {EXPERIMENT_STATUS_LABELS[exp.status]}
                      </span>
                    </td>
                    <td>
                      <div className="sample-storage-cell">
                        <span>{exp.startDate ?? '—'}</span>
                        {exp.endDate && (
                          <span className="sample-submeta">→ {exp.endDate}</span>
                        )}
                      </div>
                    </td>
                    <td>{exp.leadResearcher.fullName}</td>
                    <td>
                      <div className="sample-row-actions">
                        <button
                          type="button"
                          className="table-action-btn"
                          disabled={loadingDetail}
                          onClick={() => void handleOpenDetail(exp.id, 'overview')}
                        >
                          Yönet / Detay
                        </button>
                        {canWrite && exp.status !== 'archived' && (
                          <button
                            type="button"
                            className="table-action-btn danger-action-btn"
                            onClick={() => {
                              setArchivingExperiment(exp);
                              setArchiveReason('');
                              setArchiveError(null);
                            }}
                          >
                            Arşivle
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pagination-bar">
            <div className="pagination-info">
              Toplam <strong>{pagination.totalCount}</strong> deney • Sayfa{' '}
              <strong>{pagination.page}</strong> /{' '}
              <strong>{pagination.totalPages}</strong>
            </div>

            <div className="pagination-controls">
              <label htmlFor="exp-page-size" className="page-size-label">
                Sayfa Boyutu:
              </label>
              <select
                id="exp-page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="status-select"
              >
                <option value={5}>5</option>
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
              </select>

              {pagination.totalPages > 1 && (
                <>
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={pagination.page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    ← Önceki
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() =>
                      setPage((p) => Math.min(pagination.totalPages, p + 1))
                    }
                  >
                    Sonraki →
                  </button>
                </>
              )}
            </div>
          </div>
        </>
      )}

      {/* Experiment Detail & Management Modal */}
      {detailExperiment && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exp-detail-title"
        >
          <div className="modal-panel modal-panel-xl">
            <div className="modal-header">
              <div>
                <div className="modal-code-row">
                  <span className="project-code">
                    {detailExperiment.experimentCode}
                  </span>
                  <span className="sample-type-pill">
                    {EXPERIMENT_TYPE_LABELS[detailExperiment.experimentType] ??
                      detailExperiment.experimentType}
                  </span>
                  <span className="sample-type-pill">
                    {EXPERIMENT_DESIGN_LABELS[detailExperiment.designType] ??
                      detailExperiment.designType}
                  </span>
                  <span className={`badge exp-status-${detailExperiment.status}`}>
                    {EXPERIMENT_STATUS_LABELS[detailExperiment.status]}
                  </span>
                </div>
                <h3 id="exp-detail-title">{detailExperiment.title}</h3>
              </div>

              <div className="section-actions">
                {canWrite && detailExperiment.status !== 'archived' && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleOpenEditModal(detailExperiment)}
                  >
                    Deneyi Düzenle
                  </button>
                )}
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => setDetailExperiment(null)}
                >
                  Kapat
                </button>
              </div>
            </div>

            <div className="detail-subtabs">
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'overview' ? 'active' : ''}`}
                onClick={() => setDetailTab('overview')}
              >
                Genel Bilgiler
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'groups' ? 'active' : ''}`}
                onClick={() => setDetailTab('groups')}
              >
                Deney Grupları &amp; Uygulamalar ({detailExperiment.groups.length})
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'replicates' ? 'active' : ''}`}
                onClick={() => setDetailTab('replicates')}
              >
                Tekerrürler ({detailExperiment.replicates.length})
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'samples' ? 'active' : ''}`}
                onClick={() => setDetailTab('samples')}
              >
                İlişkili Numuneler ({detailExperiment.linkedSamples.length})
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'eln' ? 'active' : ''}`}
                onClick={() => {
                  setDetailTab('eln');
                  setLoadingExpEln(true);
                  void fetchElnEntries({
                    experimentId: detailExperiment.id,
                    sortBy: 'recordedAt',
                    sortOrder: 'asc',
                    pageSize: 50,
                  })
                    .then((res) => setExpElnEntries(res.items))
                    .finally(() => setLoadingExpEln(false));
                }}
              >
                Laboratuvar Defteri ({expElnEntries.length})
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'inventory' ? 'active' : ''}`}
                onClick={() => {
                  setDetailTab('inventory');
                  setLoadingExpInventory(true);
                  void listStockMovementsApi({
                    experimentId: detailExperiment.id,
                    pageSize: 50,
                  })
                    .then((res) => setExpInventoryMovements(res.items))
                    .finally(() => setLoadingExpInventory(false));
                }}
              >
                Kullanılan Stoklar
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'equipment' ? 'active' : ''}`}
                onClick={() => {
                  setDetailTab('equipment');
                  setLoadingExpEquipment(true);
                  void listEquipmentUsageLogsApi({
                    experimentId: detailExperiment.id,
                  })
                    .then((res) => setExpEquipmentLogs(res.items))
                    .finally(() => setLoadingExpEquipment(false));
                }}
              >
                Kullanılan Cihazlar
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'datasets' ? 'active' : ''}`}
                onClick={() => {
                  setDetailTab('datasets');
                  setLoadingExpDatasets(true);
                  void listDatasetsApi({
                    experimentId: detailExperiment.id,
                    pageSize: 50,
                  })
                    .then((res) => setExpDatasets(res.items))
                    .finally(() => setLoadingExpDatasets(false));
                  void listAnalysesApi({
                    experimentId: detailExperiment.id,
                    pageSize: 50,
                  })
                    .then((res) => setExpAnalyses(res.items))
                    .catch(() => setExpAnalyses([]));
                }}
              >
                Veri Setleri
              </button>
            </div>

            <div className="modal-body">
              {detailTab === 'overview' && (
                <>
                  <dl className="sample-detail-grid">
                    <div>
                      <dt>Bağlı Araştırma Projesi</dt>
                      <dd>
                        <code>{detailExperiment.project.code}</code> —{' '}
                        {detailExperiment.project.title}
                      </dd>
                    </div>
                    <div>
                      <dt>Deney Sorumlusu</dt>
                      <dd>
                        {detailExperiment.leadResearcher.fullName} (
                        {detailExperiment.leadResearcher.email})
                      </dd>
                    </div>
                    <div>
                      <dt>Organizma / Tür</dt>
                      <dd>
                        {detailExperiment.organismSpecies
                          ? formatScientificText(detailExperiment.organismSpecies)
                          : 'Belirtilmedi'}
                      </dd>
                    </div>
                    <div>
                      <dt>Genotip / Çeşit / Hat</dt>
                      <dd>{detailExperiment.genotypeCultivar ?? 'Belirtilmedi'}</dd>
                    </div>
                    <div>
                      <dt>Deney Materyali</dt>
                      <dd>
                        {detailExperiment.experimentalMaterial ?? 'Belirtilmedi'}
                      </dd>
                    </div>
                    <div>
                      <dt>Deneysel Birim Bilgisi</dt>
                      <dd>{detailExperiment.experimentalUnit ?? 'Belirtilmedi'}</dd>
                    </div>
                    <div>
                      <dt>Uygulama Özeti</dt>
                      <dd>{detailExperiment.treatmentSummary ?? 'Belirtilmedi'}</dd>
                    </div>
                    <div>
                      <dt>Planlanan Tekerrür Sayısı / Grup</dt>
                      <dd>{detailExperiment.plannedReplicatesPerGroup}</dd>
                    </div>
                    <div>
                      <dt>Başlangıç ve Bitiş Tarihleri</dt>
                      <dd>
                        {detailExperiment.startDate ?? '—'} →{' '}
                        {detailExperiment.endDate ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>Zaman Damgaları</dt>
                      <dd>
                        Oluşturma: {formatDateTime(detailExperiment.createdAt)} •
                        Güncelleme: {formatDateTime(detailExperiment.updatedAt)}
                      </dd>
                    </div>
                  </dl>
                  <TypedFieldsForm
                    entityType="experiment"
                    entityId={detailExperiment.id}
                    canEdit={session.activeLab.role !== 'viewer'}
                  />

                  {detailExperiment.objective && (
                    <div className="sample-detail-block">
                      <h4>Deney Amacı</h4>
                      <p>{detailExperiment.objective}</p>
                    </div>
                  )}

                  {detailExperiment.description && (
                    <div className="sample-detail-block">
                      <h4>Deney Açıklaması ve Protokol Özeti</h4>
                      <p>{detailExperiment.description}</p>
                    </div>
                  )}

                  {detailExperiment.notes && (
                    <div className="sample-detail-block">
                      <h4>Notlar</h4>
                      <pre className="sample-notes-pre">
                        {detailExperiment.notes}
                      </pre>
                    </div>
                  )}

                  {Object.keys(detailExperiment.metadata ?? {}).length > 0 && (
                    <div className="sample-detail-block">
                      <h4>Ek Metadata</h4>
                      <div className="metadata-kv-grid">
                        {Object.entries(detailExperiment.metadata).map(([k, v]) => (
                          <div key={k} className="metadata-kv-item">
                            <span className="metadata-key">{k}</span>
                            <span className="metadata-val">
                              {v === null ? '—' : String(v)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {detailTab === 'groups' && (
                <div className="detail-tab-stack">
                  <div className="detail-tab-toolbar">
                    <p className="section-subtitle">
                      Kontrol ve uygulama gruplarını, doz/birim bilgilerini ve grup
                      bazlı tekerrür sayısını yönetin.
                    </p>
                    {canWrite && detailExperiment.status !== 'archived' && (
                      <button
                        type="button"
                        className="primary-btn"
                        onClick={handleOpenNewGroupForm}
                      >
                        + Yeni Grup Ekle
                      </button>
                    )}
                  </div>

                  {groupFormOpen && (
                    <form
                      onSubmit={(e) => void handleGroupSubmit(e)}
                      className="inline-subform"
                    >
                      <h4>
                        {editingGroupId
                          ? 'Deney Grubunu Düzenle'
                          : 'Yeni Deney Grubu Oluştur'}
                      </h4>
                      {groupFormError && (
                        <div className="error-banner" role="alert">
                          {groupFormError}
                        </div>
                      )}
                      <div className="form-grid-2">
                        <div className="form-group">
                          <label>Grup Kodu *</label>
                          <input
                            type="text"
                            required
                            value={groupCode}
                            onChange={(e) => setGroupCode(e.target.value)}
                            placeholder="Örn: G-CTRL veya G-ALG2"
                          />
                        </div>
                        <div className="form-group">
                          <label>Grup Adı *</label>
                          <input
                            type="text"
                            required
                            value={groupName}
                            onChange={(e) => setGroupName(e.target.value)}
                            placeholder="Örn: %2 Sodyum Aljinat Grubu"
                          />
                        </div>
                        <div className="form-group">
                          <label>Grup Tipi *</label>
                          <select
                            value={groupType}
                            onChange={(e) =>
                              setGroupType(e.target.value as ExperimentGroupType)
                            }
                            className="status-select"
                          >
                            {Object.entries(GROUP_TYPE_LABELS).map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Uygulama Adı *</label>
                          <input
                            type="text"
                            required
                            value={treatmentName}
                            onChange={(e) => setTreatmentName(e.target.value)}
                            placeholder="Örn: Sodyum Aljinat + CaCl2"
                          />
                        </div>
                        <div className="form-group">
                          <label>Uygulama Dozu</label>
                          <input
                            type="number"
                            step="any"
                            min={0}
                            value={treatmentDose}
                            onChange={(e) => setTreatmentDose(e.target.value)}
                            placeholder="Örn: 2.5"
                          />
                        </div>
                        <div className="form-group">
                          <label>Doz Birimi</label>
                          <input
                            type="text"
                            value={treatmentUnit}
                            onChange={(e) => setTreatmentUnit(e.target.value)}
                            placeholder="Örn: % (w/v), mM, mg/L"
                          />
                        </div>
                        <div className="form-group">
                          <label>Tekerrür Sayısı *</label>
                          <input
                            type="number"
                            min={1}
                            max={500}
                            required
                            value={groupReplicateCount}
                            onChange={(e) =>
                              setGroupReplicateCount(Number(e.target.value))
                            }
                          />
                        </div>
                        <div className="form-group">
                          <label>Deneysel Birim</label>
                          <input
                            type="text"
                            value={groupExperimentalUnit}
                            onChange={(e) =>
                              setGroupExperimentalUnit(e.target.value)
                            }
                            placeholder="Örn: 25 kapsül içeren petri kabı"
                          />
                        </div>
                        <div className="form-group">
                          <label>Blok Etiketi (Opsiyonel)</label>
                          <input
                            type="text"
                            value={groupBlockLabel}
                            onChange={(e) => setGroupBlockLabel(e.target.value)}
                            placeholder="Örn: Blok-A"
                          />
                        </div>
                        <div className="form-group">
                          <label>Açıklama</label>
                          <input
                            type="text"
                            value={groupDescription}
                            onChange={(e) => setGroupDescription(e.target.value)}
                            placeholder="Grup protokolü ve uygulama detayları..."
                          />
                        </div>
                      </div>

                      {!editingGroupId && (
                        <label className="checkbox-inline">
                          <input
                            type="checkbox"
                            checked={autoGenReplicates}
                            onChange={(e) =>
                              setAutoGenReplicates(e.target.checked)
                            }
                          />
                          Grup oluşturulurken tekerrür kayıtlarını otomatik üret
                        </label>
                      )}

                      <div className="inline-subform-actions">
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => setGroupFormOpen(false)}
                        >
                          Vazgeç
                        </button>
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingGroup}
                        >
                          {submittingGroup ? 'Kaydediliyor...' : 'Grubu Kaydet'}
                        </button>
                      </div>
                    </form>
                  )}

                  {detailExperiment.groups.length === 0 ? (
                    <div className="empty-state">
                      Bu deney için henüz kontrol veya uygulama grubu tanımlanmadı.
                    </div>
                  ) : (
                    <div className="samples-table-wrapper">
                      <table className="samples-table">
                        <thead>
                          <tr>
                            <th>Kod</th>
                            <th>Grup Adı &amp; Tipi</th>
                            <th>Uygulama &amp; Doz</th>
                            <th>Deneysel Birim</th>
                            <th>Planlanan Tekerrür</th>
                            <th>İşlemler</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detailExperiment.groups.map((g) => (
                            <tr key={g.id}>
                              <td>
                                <code>{g.groupCode}</code>
                              </td>
                              <td>
                                <div className="sample-primary-cell">
                                  <strong>{g.name}</strong>
                                  <span className="sample-submeta">
                                    {GROUP_TYPE_LABELS[g.groupType]}
                                    {g.blockLabel ? ` • ${g.blockLabel}` : ''}
                                  </span>
                                </div>
                              </td>
                              <td>
                                <div className="sample-primary-cell">
                                  <span>{g.treatmentName}</span>
                                  {g.treatmentDose !== null && (
                                    <span className="sample-submeta">
                                      Doz: {g.treatmentDose}{' '}
                                      {g.treatmentUnit ?? ''}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>{g.experimentalUnit ?? '—'}</td>
                              <td>{g.replicateCount}</td>
                              <td>
                                <div className="sample-row-actions">
                                  {canWrite &&
                                    detailExperiment.status !== 'archived' && (
                                      <>
                                        <button
                                          type="button"
                                          className="table-action-btn"
                                          onClick={() =>
                                            void handleGenerateReplicates(g.id)
                                          }
                                        >
                                          Tekerrür Üret
                                        </button>
                                        <button
                                          type="button"
                                          className="table-action-btn"
                                          onClick={() => handleOpenEditGroupForm(g)}
                                        >
                                          Düzenle
                                        </button>
                                        <button
                                          type="button"
                                          className="table-action-btn danger-action-btn"
                                          onClick={() =>
                                            void handleDeactivateGroup(g.id)
                                          }
                                        >
                                          Pasife Al
                                        </button>
                                      </>
                                    )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h4 style={{ marginTop: '1.25rem' }}>
                    Geçmiş Arşiv Analizleri ({expAnalyses.length})
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">Bu deneye bağlı istatistiksel analiz bulunmuyor.</p>
                  ) : (
                    <ul className="eln-correction-list">
                      {expAnalyses.map((an) => (
                        <li key={an.id}>
                          {onNavigateToAnalysis ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => {
                                setDetailExperiment(null);
                                onNavigateToAnalysis(an.id);
                              }}
                            >
                              {an.analysisCode} — {an.title}
                            </button>
                          ) : (
                            `${an.analysisCode} — ${an.title}`
                          )}{' '}
                          · {an.analysisMethod} · <strong>{an.status}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {detailTab === 'replicates' && (
                <div className="detail-tab-stack">
                  <div className="detail-tab-toolbar">
                    <p className="section-subtitle">
                      Her deney grubunun tekerrürlerini, deneysel birim etiketlerini ve
                      durumlarını takip edin.
                    </p>
                    {canWrite &&
                      detailExperiment.status !== 'archived' &&
                      detailExperiment.groups.length > 0 && (
                        <button
                          type="button"
                          className="primary-btn"
                          onClick={handleOpenNewReplicateForm}
                        >
                          + Manuel Tekerrür Ekle
                        </button>
                      )}
                  </div>

                  {repFormOpen && (
                    <form
                      onSubmit={(e) => void handleReplicateSubmit(e)}
                      className="inline-subform"
                    >
                      <h4>Yeni Tekerrür Kaydı Ekle</h4>
                      {repFormError && (
                        <div className="error-banner" role="alert">
                          {repFormError}
                        </div>
                      )}
                      <div className="form-grid-2">
                        <div className="form-group">
                          <label>Deney Grubu *</label>
                          <select
                            value={repGroupId}
                            onChange={(e) => setRepGroupId(e.target.value)}
                            className="status-select"
                          >
                            {detailExperiment.groups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.groupCode} — {g.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Tekerrür No *</label>
                          <input
                            type="number"
                            min={1}
                            max={1000}
                            required
                            value={repNumber}
                            onChange={(e) => setRepNumber(Number(e.target.value))}
                          />
                        </div>
                        <div className="form-group">
                          <label>Tekerrür Kodu *</label>
                          <input
                            type="text"
                            required
                            value={repCode}
                            onChange={(e) => setRepCode(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>Deneysel Birim Etiketi</label>
                          <input
                            type="text"
                            value={repUnitLabel}
                            onChange={(e) => setRepUnitLabel(e.target.value)}
                            placeholder="Örn: Petri-4 / Saksı-B2"
                          />
                        </div>
                        <div className="form-group">
                          <label>Blok No (Opsiyonel)</label>
                          <input
                            type="number"
                            min={1}
                            value={repBlockNumber}
                            onChange={(e) => setRepBlockNumber(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>İlişkili Numune (Opsiyonel)</label>
                          <select
                            value={repSampleId}
                            onChange={(e) => setRepSampleId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">— Seçilmedi —</option>
                            {linkableSamples.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sampleCode} — {s.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Durum</label>
                          <select
                            value={repStatus}
                            onChange={(e) =>
                              setRepStatus(
                                e.target.value as ExperimentReplicateStatus
                              )
                            }
                            className="status-select"
                          >
                            {Object.entries(REPLICATE_STATUS_LABELS).map(
                              ([k, label]) => (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              )
                            )}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Gözlem / Sonuç Notu</label>
                          <input
                            type="text"
                            value={repNotes}
                            onChange={(e) => setRepNotes(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="inline-subform-actions">
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => setRepFormOpen(false)}
                        >
                          Vazgeç
                        </button>
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingRep}
                        >
                          {submittingRep ? 'Ekleniyor...' : 'Tekerrürü Ekle'}
                        </button>
                      </div>
                    </form>
                  )}

                  {detailExperiment.replicates.length === 0 ? (
                    <div className="empty-state">
                      Henüz tekerrür kaydı oluşturulmadı. Deney Grupları sekmesinden
                      &ldquo;Tekerrür Üret&rdquo; butonunu kullanabilirsiniz.
                    </div>
                  ) : (
                    <div className="samples-table-wrapper">
                      <table className="samples-table">
                        <thead>
                          <tr>
                            <th>Tekerrür Kodu</th>
                            <th>Grup</th>
                            <th>No</th>
                            <th>Deneysel Birim</th>
                            <th>İlişkili Numune</th>
                            <th>Durum</th>
                            <th>İşlemler</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detailExperiment.replicates.map((rep) => (
                            <tr key={rep.id}>
                              <td>
                                <code>{rep.replicateCode}</code>
                              </td>
                              <td>
                                {rep.groupCode} — {rep.groupName}
                              </td>
                              <td>R{rep.replicateNumber}</td>
                              <td>{rep.experimentalUnitLabel ?? '—'}</td>
                              <td>
                                {rep.sampleCode ? (
                                  <code>{rep.sampleCode}</code>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td>
                                <span
                                  className={`badge rep-status-${rep.status}`}
                                >
                                  {REPLICATE_STATUS_LABELS[rep.status]}
                                </span>
                              </td>
                              <td>
                                {canWrite &&
                                  detailExperiment.status !== 'archived' && (
                                    <select
                                      aria-label={`${rep.replicateCode} durumu`}
                                      value={rep.status}
                                      onChange={(e) =>
                                        void handleQuickReplicateStatus(
                                          rep,
                                          e.target
                                            .value as ExperimentReplicateStatus
                                        )
                                      }
                                      className="status-select"
                                    >
                                      {Object.entries(
                                        REPLICATE_STATUS_LABELS
                                      ).map(([k, label]) => (
                                        <option key={k} value={k}>
                                          {label}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h4 style={{ marginTop: '1.25rem' }}>
                    Geçmiş Arşiv Analizleri ({expAnalyses.length})
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">Bu deneye bağlı istatistiksel analiz bulunmuyor.</p>
                  ) : (
                    <ul className="eln-correction-list">
                      {expAnalyses.map((an) => (
                        <li key={an.id}>
                          {onNavigateToAnalysis ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => {
                                setDetailExperiment(null);
                                onNavigateToAnalysis(an.id);
                              }}
                            >
                              {an.analysisCode} — {an.title}
                            </button>
                          ) : (
                            `${an.analysisCode} — ${an.title}`
                          )}{' '}
                          · {an.analysisMethod} · <strong>{an.status}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {detailTab === 'samples' && (
                <div className="detail-tab-stack">
                  {canWrite && detailExperiment.status !== 'archived' && (
                    <form
                      onSubmit={(e) => void handleLinkSampleSubmit(e)}
                      className="inline-subform"
                    >
                      <h4>Mevcut Numuneyi Deneye Bağla</h4>
                      {linkError && (
                        <div className="error-banner" role="alert">
                          {linkError}
                        </div>
                      )}
                      <div className="form-grid-2">
                        <div className="form-group">
                          <label>Numune Seçin *</label>
                          <select
                            required
                            value={linkSampleId}
                            disabled={loadingLinkableSamples}
                            onChange={(e) => setLinkSampleId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">
                              {loadingLinkableSamples
                                ? 'Yetkili numuneler yükleniyor...'
                                : '— Numune Seçin —'}
                            </option>
                            {availableSamplesToLink.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sampleCode} — {s.name} (
                                {s.project ? s.project.code : 'Genel Lab'})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="form-group">
                          <label>Kullanım Rolü</label>
                          <select
                            value={linkUsageRole}
                            onChange={(e) =>
                              setLinkUsageRole(
                                e.target.value as ExperimentSampleUsageRole
                              )
                            }
                            className="status-select"
                          >
                            {Object.entries(USAGE_ROLE_LABELS).map(
                              ([k, label]) => (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              )
                            )}
                          </select>
                        </div>

                        <div className="form-group">
                          <label>Deney Grubu (Opsiyonel)</label>
                          <select
                            value={linkGroupId}
                            onChange={(e) => setLinkGroupId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">— Tüm Deney —</option>
                            {detailExperiment.groups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.groupCode} — {g.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="form-group">
                          <label>Tekerrür (Opsiyonel)</label>
                          <select
                            value={linkReplicateId}
                            onChange={(e) => setLinkReplicateId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">— Belirtilmedi —</option>
                            {detailExperiment.replicates
                              .filter(
                                (r) => !linkGroupId || r.groupId === linkGroupId
                              )
                              .map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.replicateCode}
                                </option>
                              ))}
                          </select>
                        </div>
                      </div>

                      <div className="form-group">
                        <label>İlişki Notu</label>
                        <input
                          type="text"
                          value={linkNotes}
                          onChange={(e) => setLinkNotes(e.target.value)}
                          placeholder="Örn: Başlangıç eksplant materyali olarak kullanıldı"
                        />
                      </div>

                      <div className="inline-subform-actions">
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingLink || !linkSampleId}
                        >
                          {submittingLink
                            ? 'Bağlanıyor...'
                            : 'Numuneyi Deneye Bağla'}
                        </button>
                      </div>
                    </form>
                  )}

                  <div>
                    <h4 className="subblock-heading">
                      Aktif İlişkili Numuneler (
                      {detailExperiment.linkedSamples.length})
                    </h4>
                    {detailExperiment.linkedSamples.length === 0 ? (
                      <div className="empty-state">
                        Bu deneyle aktif olarak ilişkilendirilmiş numune bulunmuyor.
                      </div>
                    ) : (
                      <div className="samples-table-wrapper">
                        <table className="samples-table">
                          <thead>
                            <tr>
                              <th>Numune Kodu</th>
                              <th>Numune Adı</th>
                              <th>Kullanım Rolü</th>
                              <th>Grup / Tekerrür</th>
                              <th>Bağlanma Tarihi</th>
                              <th>İşlemler</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detailExperiment.linkedSamples.map((link) => (
                              <tr key={link.linkId}>
                                <td>
                                  {onNavigateToSample ? (
                                    <button
                                      type="button"
                                      className="sample-code-link"
                                      onClick={() =>
                                        onNavigateToSample(
                                          link.sampleId,
                                          link.sampleCode
                                        )
                                      }
                                    >
                                      {link.sampleCode}
                                    </button>
                                  ) : (
                                    <code>{link.sampleCode}</code>
                                  )}
                                </td>
                                <td>
                                  <div className="sample-primary-cell">
                                    <strong>{link.sampleName}</strong>
                                    <span className="sample-submeta">
                                      {link.organismSpecies
                                        ? formatScientificText(link.organismSpecies)
                                        : '—'}
                                      {link.genotypeCultivar
                                        ? ` • ${link.genotypeCultivar}`
                                        : ''}
                                    </span>
                                  </div>
                                </td>
                                <td>{USAGE_ROLE_LABELS[link.usageRole]}</td>
                                <td>
                                  {link.groupCode ? (
                                    <span>
                                      {link.groupCode}
                                      {link.replicateCode
                                        ? ` / ${link.replicateCode}`
                                        : ''}
                                    </span>
                                  ) : (
                                    'Genel Deney'
                                  )}
                                </td>
                                <td>{formatDateTime(link.linkedAt)}</td>
                                <td>
                                  <div className="sample-row-actions">
                                    {canWrite &&
                                      detailExperiment.status !== 'archived' && (
                                        <button
                                          type="button"
                                          className="table-action-btn danger-action-btn"
                                          onClick={() =>
                                            void handleUnlinkSample(
                                              link.sampleId,
                                              link.sampleCode
                                            )
                                          }
                                        >
                                          İlişkiyi Kaldır
                                        </button>
                                      )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {detailExperiment.sampleLinkHistory.some((h) => !h.isActive) && (
                    <div>
                      <h4 className="subblock-heading">
                        Numune İlişki Geçmişi (Kaldırılanlar Dahil)
                      </h4>
                      <div className="samples-table-wrapper">
                        <table className="samples-table">
                          <thead>
                            <tr>
                              <th>Numune</th>
                              <th>Rol</th>
                              <th>Durum</th>
                              <th>Bağlanma / Kaldırılma</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detailExperiment.sampleLinkHistory.map((h) => (
                              <tr key={h.linkId}>
                                <td>
                                  <code>{h.sampleCode}</code> — {h.sampleName}
                                </td>
                                <td>{USAGE_ROLE_LABELS[h.usageRole]}</td>
                                <td>
                                  {h.isActive ? 'Aktif' : 'İlişki Kaldırıldı'}
                                </td>
                                <td>
                                  {formatDateTime(h.linkedAt)}
                                  {h.unlinkedAt
                                    ? ` → ${formatDateTime(h.unlinkedAt)} (${h.unlinkedByFullName ?? ''})`
                                    : ''}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {detailTab === 'eln' && (
                <div className="detail-tab-stack">
                  {canWrite && detailExperiment.status !== 'archived' && (
                    <form
                      className="inline-subform"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setSubmittingQuickEln(true);
                        setQuickElnError(null);
                        void createElnEntryApi({
                          experimentId: detailExperiment.id,
                          entryCode:
                            quickElnCode.trim() ||
                            `ELN-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`,
                          title: quickElnTitle.trim(),
                          entryType: quickElnType,
                          content: quickElnContent,
                        })
                          .then((res) => {
                            setExpElnEntries((prev) => [...prev, res.entry]);
                            setQuickElnCode('');
                            setQuickElnTitle('');
                            setQuickElnContent('');
                          })
                          .catch((err) => {
                            setQuickElnError(
                              err instanceof Error ? err.message : 'Defter kaydı eklenemedi.'
                            );
                          })
                          .finally(() => setSubmittingQuickEln(false));
                      }}
                    >
                      <h4 className="subblock-heading">Hızlı Defter Kaydı Oluştur (Taslak)</h4>
                      {quickElnError && <div className="error-banner">{quickElnError}</div>}
                      <div className="form-grid">
                        <label>
                          Kayıt Kodu
                          <input
                            type="text"
                            placeholder="Örn: ELN-2026-001"
                            value={quickElnCode}
                            onChange={(e) => setQuickElnCode(e.target.value)}
                          />
                        </label>
                        <label>
                          Kayıt Türü
                          <select
                            value={quickElnType}
                            onChange={(e) => setQuickElnType(e.target.value as ElnEntryType)}
                          >
                            <option value="experiment_prep">Deney Hazırlığı</option>
                            <option value="materials_methods">Materyal ve Yöntem</option>
                            <option value="procedure_log">Uygulama / İşlem Kaydı</option>
                            <option value="observation">Gözlem</option>
                            <option value="measurement">Ölçüm</option>
                            <option value="result">Sonuç</option>
                            <option value="protocol_deviation">Protokol Sapması</option>
                            <option value="general_note">Genel Laboratuvar Notu</option>
                          </select>
                        </label>
                        <label className="full-width">
                          Başlık *
                          <input
                            type="text"
                            required
                            value={quickElnTitle}
                            onChange={(e) => setQuickElnTitle(e.target.value)}
                          />
                        </label>
                        <label className="full-width">
                          İçerik / Gözlem *
                          <textarea
                            rows={3}
                            required
                            value={quickElnContent}
                            onChange={(e) => setQuickElnContent(e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="inline-subform-actions">
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingQuickEln}
                        >
                          {submittingQuickEln ? 'Kaydediliyor...' : 'Taslak Kaydet'}
                        </button>
                        {onNavigateToEln && (
                          <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => {
                              setDetailExperiment(null);
                              onNavigateToEln(detailExperiment.id);
                            }}
                          >
                            Tam ELN Ekranında Aç
                          </button>
                        )}
                      </div>
                    </form>
                  )}

                  <div>
                    <h4 className="subblock-heading">
                      Kronolojik Laboratuvar Defteri Kayıtları ({expElnEntries.length})
                    </h4>
                    {loadingExpEln ? (
                      <p className="muted-text">Defter kayıtları yükleniyor...</p>
                    ) : expElnEntries.length === 0 ? (
                      <div className="empty-state">
                        Bu deney için henüz laboratuvar defteri kaydı oluşturulmamış.
                      </div>
                    ) : (
                      <div className="eln-versions-list">
                        {expElnEntries.map((entry) => (
                          <div key={entry.id} className="eln-version-card">
                            <div className="eln-version-header">
                              <div>
                                <code>{entry.entryCode}</code>{' '}
                                <strong>{entry.title}</strong>{' '}
                                <span className={`badge badge-eln-${entry.status}`}>
                                  {entry.status === 'finalized'
                                    ? 'Kesinleştirilmiş'
                                    : entry.status === 'archived'
                                    ? 'Arşivlenmiş'
                                    : 'Taslak'}
                                </span>
                              </div>
                              <span className="muted-text small-text">
                                {formatDateTime(entry.recordedAt)} · {entry.createdByName}
                              </span>
                            </div>
                            <p className="small-text">{entry.content}</p>
                            {onNavigateToEln && (
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => {
                                  setDetailExperiment(null);
                                  onNavigateToEln(detailExperiment.id, entry.id);
                                }}
                              >
                                Kaydı İncele / Kesinleştir →
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {detailTab === 'inventory' && (
                <div className="detail-tab-section">
                  <h4>Deneyde Kullanılan Kimyasal ve Sarf Malzemeleri</h4>
                  {loadingExpInventory ? (
                    <p className="muted-text">Stok hareketleri yükleniyor...</p>
                  ) : expInventoryMovements.length === 0 ? (
                    <p className="muted-text">
                      Bu deneyle ilişkilendirilmiş stok hareketi henüz bulunmuyor.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Tarih</th>
                            <th>Stok Kalemi</th>
                            <th>Lot No</th>
                            <th>Miktar</th>
                            <th>ELN Kaydı</th>
                            <th>İşlemi Yapan</th>
                          </tr>
                        </thead>
                        <tbody>
                          {expInventoryMovements.map((m) => (
                            <tr key={m.id}>
                              <td>{formatDateTime(m.occurredAt)}</td>
                              <td>
                                {onNavigateToInventory ? (
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => {
                                      setDetailExperiment(null);
                                      onNavigateToInventory(m.inventoryItemId);
                                    }}
                                  >
                                    {m.itemCode} — {m.itemName}
                                  </button>
                                ) : (
                                  `${m.itemCode} — ${m.itemName}`
                                )}
                              </td>
                              <td>
                                <code>{m.lotNumber}</code>
                              </td>
                              <td>
                                {m.direction === 1 ? '+' : '-'}
                                {m.quantity} {m.unit}
                              </td>
                              <td>{m.elnEntryCode ?? '—'}</td>
                              <td>{m.performedByName}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h4 style={{ marginTop: '1.25rem' }}>
                    Geçmiş Arşiv Analizleri ({expAnalyses.length})
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">Bu deneye bağlı istatistiksel analiz bulunmuyor.</p>
                  ) : (
                    <ul className="eln-correction-list">
                      {expAnalyses.map((an) => (
                        <li key={an.id}>
                          {onNavigateToAnalysis ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => {
                                setDetailExperiment(null);
                                onNavigateToAnalysis(an.id);
                              }}
                            >
                              {an.analysisCode} — {an.title}
                            </button>
                          ) : (
                            `${an.analysisCode} — ${an.title}`
                          )}{' '}
                          · {an.analysisMethod} · <strong>{an.status}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {detailTab === 'equipment' && (
                <div className="detail-tab-section">
                  <h4>Deneyde Kullanılan Laboratuvar Cihazları</h4>
                  {loadingExpEquipment ? (
                    <p className="muted-text">Cihaz kullanım kayıtları yükleniyor...</p>
                  ) : expEquipmentLogs.length === 0 ? (
                    <p className="muted-text">
                      Bu deneyle ilişkilendirilmiş cihaz kullanım kaydı henüz bulunmuyor.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Başlangıç</th>
                            <th>Bitiş</th>
                            <th>Cihaz</th>
                            <th>Amaç</th>
                            <th>Durum</th>
                            <th>Kullanan</th>
                          </tr>
                        </thead>
                        <tbody>
                          {expEquipmentLogs.map((u) => (
                            <tr key={u.id}>
                              <td>{formatDateTime(u.startedAt)}</td>
                              <td>{u.endedAt ? formatDateTime(u.endedAt) : 'Devam Ediyor'}</td>
                              <td>
                                {onNavigateToEquipment ? (
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => {
                                      setDetailExperiment(null);
                                      onNavigateToEquipment(u.equipmentId);
                                    }}
                                  >
                                    {u.equipmentCode} — {u.equipmentName}
                                  </button>
                                ) : (
                                  `${u.equipmentCode} — ${u.equipmentName}`
                                )}
                              </td>
                              <td>{u.purpose}</td>
                              <td>{u.status === 'completed' ? 'Tamamlandı' : 'Kullanımda'}</td>
                              <td>{u.userName}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h4 style={{ marginTop: '1.25rem' }}>
                    Geçmiş Arşiv Analizleri ({expAnalyses.length})
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">Bu deneye bağlı istatistiksel analiz bulunmuyor.</p>
                  ) : (
                    <ul className="eln-correction-list">
                      {expAnalyses.map((an) => (
                        <li key={an.id}>
                          {onNavigateToAnalysis ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => {
                                setDetailExperiment(null);
                                onNavigateToAnalysis(an.id);
                              }}
                            >
                              {an.analysisCode} — {an.title}
                            </button>
                          ) : (
                            `${an.analysisCode} — ${an.title}`
                          )}{' '}
                          · {an.analysisMethod} · <strong>{an.status}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {detailTab === 'datasets' && (
                <div className="detail-tab-section">
                  <h4>Deneye Bağlı Bilimsel Veri Setleri</h4>
                  {loadingExpDatasets ? (
                    <p className="muted-text">Veri setleri yükleniyor...</p>
                  ) : expDatasets.length === 0 ? (
                    <p className="muted-text">
                      Bu deneyle ilişkilendirilmiş bilimsel veri seti henüz bulunmuyor.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Kod</th>
                            <th>Veri Seti Adı</th>
                            <th>Tür</th>
                            <th>Değişken / Gözlem</th>
                            <th>Durum</th>
                          </tr>
                        </thead>
                        <tbody>
                          {expDatasets.map((ds) => (
                            <tr key={ds.id}>
                              <td><code>{ds.datasetCode}</code></td>
                              <td>
                                {onNavigateToDataset ? (
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => {
                                      setDetailExperiment(null);
                                      onNavigateToDataset(ds.id);
                                    }}
                                  >
                                    {ds.title}
                                  </button>
                                ) : (
                                  ds.title
                                )}
                              </td>
                              <td>{ds.datasetType}</td>
                              <td>{ds.variableCount} / {ds.observationCount}</td>
                              <td>{ds.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h4 style={{ marginTop: '1.25rem' }}>
                    Geçmiş Arşiv Analizleri ({expAnalyses.length})
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">Bu deneye bağlı istatistiksel analiz bulunmuyor.</p>
                  ) : (
                    <ul className="eln-correction-list">
                      {expAnalyses.map((an) => (
                        <li key={an.id}>
                          {onNavigateToAnalysis ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => {
                                setDetailExperiment(null);
                                onNavigateToAnalysis(an.id);
                              }}
                            >
                              {an.analysisCode} — {an.title}
                            </button>
                          ) : (
                            `${an.analysisCode} — ${an.title}`
                          )}{' '}
                          · {an.analysisMethod} · <strong>{an.status}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Experiment Modal */}
      {formMode && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exp-form-title"
        >
          <div className="modal-panel modal-panel-wide">
            <div className="modal-header">
              <div>
                <h3 id="exp-form-title">
                  {formMode === 'create'
                    ? 'Yeni Bilimsel Deney Oluştur'
                    : 'Deney Bilgilerini Güncelle'}
                </h3>
                <p className="section-subtitle">
                  Laboratuvar: <strong>{session.activeLab.name}</strong> (
                  <code>{session.activeLab.code}</code>)
                </p>
              </div>
              <button
                type="button"
                className="secondary-btn"
                onClick={handleCloseFormModal}
              >
                İptal
              </button>
            </div>

            <form
              onSubmit={(e) => void handleExperimentFormSubmit(e)}
              className="sample-form"
            >
              {formError && (
                <div className="error-banner" role="alert">
                  {formError}
                </div>
              )}

              <div className="form-grid-2">
                <div className="form-group">
                  <label htmlFor="exp-form-code">
                    Deney Kodu (Laboratuvar İçi Benzersiz) *
                  </label>
                  <input
                    id="exp-form-code"
                    type="text"
                    required
                    minLength={2}
                    maxLength={64}
                    placeholder="Örn: EXP-2026-MAIZE-SYN01"
                    value={formState.experimentCode}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        experimentCode: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-title-input">Deney Adı *</label>
                  <input
                    id="exp-form-title-input"
                    type="text"
                    required
                    minLength={2}
                    maxLength={240}
                    placeholder="Örn: Mısır Embriyolarında Sentetik Tohum Uygulamaları"
                    value={formState.title}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, title: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-project">
                    Bağlı Araştırma Projesi *
                  </label>
                  <select
                    id="exp-form-project"
                    required
                    disabled={formMode === 'edit'}
                    value={formState.projectId}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, projectId: e.target.value }))
                    }
                    className="status-select"
                  >
                    <option value="">— Proje Seçin —</option>
                    {writableProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-lead">Deney Sorumlusu *</label>
                  <select
                    id="exp-form-lead"
                    value={formState.leadResearcherId}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        leadResearcherId: e.target.value,
                      }))
                    }
                    className="status-select"
                  >
                    {labMembers.length === 0 ? (
                      <option value={session.user.id}>
                        {session.user.fullName}
                      </option>
                    ) : (
                      labMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.fullName} — {LAB_ROLE_LABELS[m.role]}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-type">Deney Tipi *</label>
                  <select
                    id="exp-form-type"
                    value={formState.experimentType}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        experimentType: e.target.value,
                      }))
                    }
                    className="status-select"
                  >
                    {Object.entries(EXPERIMENT_TYPE_LABELS).map(
                      ([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      )
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-design">Deney Tasarımı *</label>
                  <select
                    id="exp-form-design"
                    value={formState.designType}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        designType: e.target.value,
                      }))
                    }
                    className="status-select"
                  >
                    {Object.entries(EXPERIMENT_DESIGN_LABELS).map(
                      ([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      )
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-organism">Organizma / Tür</label>
                  <input
                    id="exp-form-organism"
                    type="text"
                    maxLength={160}
                    placeholder="Örn: Zea mays L."
                    value={formState.organismSpecies}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        organismSpecies: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-genotype">Genotip / Çeşit</label>
                  <input
                    id="exp-form-genotype"
                    type="text"
                    maxLength={160}
                    placeholder="Örn: B73 / Hi-II"
                    value={formState.genotypeCultivar}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        genotypeCultivar: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-material">Deney Materyali</label>
                  <input
                    id="exp-form-material"
                    type="text"
                    maxLength={200}
                    placeholder="Örn: Olgunlaşmamış embriyo"
                    value={formState.experimentalMaterial}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        experimentalMaterial: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-unit">Deneysel Birim Bilgisi</label>
                  <input
                    id="exp-form-unit"
                    type="text"
                    maxLength={200}
                    placeholder="Örn: 25 sentetik tohum içeren petri kabı"
                    value={formState.experimentalUnit}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        experimentalUnit: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-reps">
                    Planlanan Tekerrür Sayısı / Grup *
                  </label>
                  <input
                    id="exp-form-reps"
                    type="number"
                    min={1}
                    max={500}
                    required
                    value={formState.plannedReplicatesPerGroup}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        plannedReplicatesPerGroup: Number(e.target.value),
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-status">Deney Durumu *</label>
                  <select
                    id="exp-form-status"
                    value={formState.status}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        status: e.target.value as Exclude<
                          ExperimentStatus,
                          'archived'
                        >,
                      }))
                    }
                    className="status-select"
                  >
                    <option value="planned">Planlandı</option>
                    <option value="active">Aktif Yürütülüyor</option>
                    <option value="on_hold">Askıda</option>
                    <option value="completed">Tamamlandı</option>
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-start">Başlangıç Tarihi</label>
                  <input
                    id="exp-form-start"
                    type="date"
                    value={formState.startDate}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, startDate: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-end">Bitiş Tarihi</label>
                  <input
                    id="exp-form-end"
                    type="date"
                    value={formState.endDate}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, endDate: e.target.value }))
                    }
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="exp-form-treatment-summary">
                  Uygulamalar ve Doz Özeti
                </label>
                <input
                  id="exp-form-treatment-summary"
                  type="text"
                  maxLength={1000}
                  placeholder="Örn: Sodyum Aljinat %2, %3, %4 + 100 mM CaCl2"
                  value={formState.treatmentSummary}
                  onChange={(e) =>
                    setFormState((s) => ({
                      ...s,
                      treatmentSummary: e.target.value,
                    }))
                  }
                />
              </div>

              <div className="form-group">
                <label htmlFor="exp-form-objective">Deney Amacı</label>
                <textarea
                  id="exp-form-objective"
                  rows={2}
                  maxLength={2000}
                  value={formState.objective}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, objective: e.target.value }))
                  }
                />
              </div>

              <div className="form-group">
                <label htmlFor="exp-form-desc">Deney Açıklaması</label>
                <textarea
                  id="exp-form-desc"
                  rows={2}
                  maxLength={4000}
                  value={formState.description}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, description: e.target.value }))
                  }
                />
              </div>

              <div className="metadata-editor-block">
                <div className="metadata-editor-header">
                  <label>Ek Teknik Özellikler (Metadata)</label>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() =>
                      setFormState((s) => ({
                        ...s,
                        metadataEntries: [
                          ...s.metadataEntries,
                          { key: '', value: '' },
                        ],
                      }))
                    }
                  >
                    + Ek Alan Ekle
                  </button>
                </div>
                {formState.metadataEntries.map((entry, idx) => (
                  <div key={idx} className="metadata-editor-row">
                    <input
                      type="text"
                      placeholder="Özellik adı"
                      value={entry.key}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormState((s) => ({
                          ...s,
                          metadataEntries: s.metadataEntries.map((item, i) =>
                            i === idx ? { ...item, key: val } : item
                          ),
                        }));
                      }}
                    />
                    <input
                      type="text"
                      placeholder="Değer"
                      value={entry.value}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormState((s) => ({
                          ...s,
                          metadataEntries: s.metadataEntries.map((item, i) =>
                            i === idx ? { ...item, value: val } : item
                          ),
                        }));
                      }}
                    />
                    <button
                      type="button"
                      className="table-action-btn danger-action-btn"
                      onClick={() =>
                        setFormState((s) => ({
                          ...s,
                          metadataEntries: s.metadataEntries.filter(
                            (_, i) => i !== idx
                          ),
                        }))
                      }
                    >
                      Sil
                    </button>
                  </div>
                ))}
              </div>

              {formMode === 'create' && (
                <TypedFieldsForm
                  entityType="experiment"
                  entityId={null}
                  canEdit={session.activeLab.role !== 'viewer'}
                  hideSubmitButton
                  onDraftValuesChange={(values, err) => {
                    setCustomFieldDrafts(values);
                    setCustomFieldError(err);
                  }}
                />
              )}

              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={submittingForm}
                  onClick={handleCloseFormModal}
                >
                  Vazgeç
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={submittingForm}
                >
                  {submittingForm
                    ? 'Kaydediliyor...'
                    : pendingCreatedExperiment
                      ? 'Özel Alanları Tekrar Kaydet'
                      : formMode === 'create'
                        ? 'Deneyi Oluştur'
                        : 'Değişiklikleri Kaydet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Archive Confirmation Modal */}
      {archivingExperiment && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="archive-exp-title"
        >
          <div className="modal-panel">
            <div className="modal-header">
              <h3 id="archive-exp-title">Deneyi Arşivle</h3>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setArchivingExperiment(null)}
              >
                Kapat
              </button>
            </div>
            <form onSubmit={(e) => void handleConfirmArchive(e)}>
              <div className="modal-body">
                {archiveError && (
                  <div className="error-banner" role="alert">
                    {archiveError}
                  </div>
                )}
                <p>
                  <code>{archivingExperiment.experimentCode}</code> kodlu{' '}
                  <strong>{archivingExperiment.title}</strong> deneyini arşivlemek
                  üzeresiniz. Tüm deney grupları, tekerrürler ve numune ilişkileri
                  denetim iziyle birlikte kalıcı olarak korunur.
                </p>
                <div className="form-group">
                  <label htmlFor="archive-exp-reason">
                    Arşivleme Gerekçesi (Opsiyonel)
                  </label>
                  <textarea
                    id="archive-exp-reason"
                    rows={3}
                    maxLength={500}
                    value={archiveReason}
                    onChange={(e) => setArchiveReason(e.target.value)}
                  />
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={submittingArchive}
                  onClick={() => setArchivingExperiment(null)}
                >
                  Vazgeç
                </button>
                <button
                  type="submit"
                  className="primary-btn danger-primary-btn"
                  disabled={submittingArchive}
                >
                  {submittingArchive ? 'Arşivleniyor...' : 'Onayla ve Arşivle'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
