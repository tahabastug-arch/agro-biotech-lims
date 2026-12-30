import React, { useCallback, useEffect, useState } from 'react';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import { formatScientificText } from '../utils/formatScientificText.js';
import { ExperimentSpatialMapPanel } from './ExperimentSpatialMapPanel.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import {
  archiveExperiment,
  createElnEntryApi,
  createExperiment,
  createExperimentGroupApi,
  createExperimentReplicateApi,
  deleteExperimentApi,
  deleteExperimentGroupApi,
  downloadExperimentSummaryPdfApi,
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
  triggerBrowserDownload,
  unarchiveExperimentApi,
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

const EXPERIMENT_TYPE_KEYS: Record<string, TranslationKey> = {
  tissue_culture: 'experiments.type.tissue_culture',
  stress_tolerance: 'experiments.type.stress_tolerance',
  molecular_assay: 'experiments.type.molecular_assay',
  transformation: 'experiments.type.transformation',
  field_trial: 'experiments.type.field_trial',
  pathogen_challenge: 'experiments.type.pathogen_challenge',
  seed_viability: 'experiments.type.seed_viability',
  other: 'experiments.type.other',
};

const EXPERIMENT_DESIGN_KEYS: Record<string, TranslationKey> = {
  completely_randomized: 'experiments.design.completely_randomized',
  randomized_complete_block: 'experiments.design.randomized_complete_block',
  full_factorial: 'experiments.design.full_factorial',
  split_plot: 'experiments.design.split_plot',
  latin_square: 'experiments.design.latin_square',
  dose_response: 'experiments.design.dose_response',
  custom: 'experiments.design.custom',
};

const EXPERIMENT_STATUS_KEYS: Record<ExperimentStatus, TranslationKey> = {
  planned: 'experiments.status.planned',
  active: 'experiments.status.active',
  on_hold: 'experiments.status.on_hold',
  completed: 'experiments.status.completed',
  archived: 'experiments.status.archived',
};

const GROUP_TYPE_KEYS: Record<ExperimentGroupType, TranslationKey> = {
  control: 'experiments.groupType.control',
  positive_control: 'experiments.groupType.positive_control',
  negative_control: 'experiments.groupType.negative_control',
  treatment: 'experiments.groupType.treatment',
};

const REPLICATE_STATUS_KEYS: Record<ExperimentReplicateStatus, TranslationKey> = {
  planned: 'experiments.replicateStatus.planned',
  in_progress: 'experiments.replicateStatus.in_progress',
  completed: 'experiments.replicateStatus.completed',
  excluded: 'experiments.replicateStatus.excluded',
};

const USAGE_ROLE_KEYS: Record<ExperimentSampleUsageRole, TranslationKey> = {
  source_material: 'experiments.usageRole.source_material',
  input_material: 'experiments.usageRole.input_material',
  treatment_sample: 'experiments.usageRole.treatment_sample',
  replicate_sample: 'experiments.usageRole.replicate_sample',
  output_sample: 'experiments.usageRole.output_sample',
  quality_control: 'experiments.usageRole.quality_control',
};

const LAB_ROLE_KEYS: Record<LabRole, TranslationKey> = {
  lab_admin: 'experiments.labRole.lab_admin',
  principal_investigator: 'experiments.labRole.principal_investigator',
  researcher: 'experiments.labRole.researcher',
  analyst: 'experiments.labRole.analyst',
  technician: 'experiments.labRole.technician',
  quality_manager: 'experiments.labRole.quality_manager',
  viewer: 'experiments.labRole.viewer',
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
  const { t, formatDate } = useI18n();
  const canWrite = session.activeLab.role !== 'viewer';
  const isAdmin = session.activeLab.role === 'lab_admin';
  const [deletingExperiment, setDeletingExperiment] = useState<ExperimentSummaryItem | null>(null);
  const [unarchivingExpId, setUnarchivingExpId] = useState<string | null>(null);

  const formatDateTime = useCallback(
    (iso: string | null): string =>
      formatDate(iso, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [formatDate]
  );

  const getExperimentTypeLabel = (type: string): string => {
    const key = EXPERIMENT_TYPE_KEYS[type];
    return key ? t(key) : type;
  };

  const getExperimentDesignLabel = (design: string): string => {
    const key = EXPERIMENT_DESIGN_KEYS[design];
    return key ? t(key) : design;
  };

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
    'overview' | 'groups' | 'replicates' | 'spatial' | 'samples' | 'eln' | 'inventory' | 'equipment' | 'datasets'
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
        err instanceof Error ? err.message : t('experiments.error.loadList')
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
    t,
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
          err instanceof Error ? err.message : t('experiments.error.loadDetail')
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [loadLinkableSamplesForProject, t]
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
          setFormError(t('experiments.error.projectRequired'));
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
              fieldErr instanceof Error
                ? fieldErr.message
                : t('experiments.error.customFieldsSaveFallback');
            setFormError(
              t('experiments.error.createdButCustomFieldsFailed', {
                code: createdExp.experimentCode,
                msg,
              })
            );
            return;
          }
        }
        setSuccessMessage(
          t('experiments.success.created', {
            code: createdExp.experimentCode,
            title: createdExp.title,
          })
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
          t('experiments.success.updated', {
            code: res.experiment.experimentCode,
            title: res.experiment.title,
          })
        );
        setFormMode(null);
        if (detailExperiment && detailExperiment.id === res.experiment.id) {
          setDetailExperiment(res.experiment);
        }
        await loadExperiments();
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : t('experiments.error.save')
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
        t('experiments.success.archived', {
          code: res.experiment.experimentCode,
          title: res.experiment.title,
        })
      );
      if (detailExperiment && detailExperiment.id === res.experiment.id) {
        setDetailExperiment(res.experiment);
      }
      setArchivingExperiment(null);
      await loadExperiments();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : t('experiments.error.archive')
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
        setSuccessMessage(t('experiments.success.groupUpdated'));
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
        setSuccessMessage(t('experiments.success.groupCreated'));
      }
      setGroupFormOpen(false);
      await loadExperiments();
    } catch (err) {
      setGroupFormError(
        err instanceof Error ? err.message : t('experiments.error.groupSave')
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
      setSuccessMessage(t('experiments.success.groupDeactivated'));
      await loadExperiments();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('experiments.error.groupDeactivate')
      );
    }
  };

  const handleGenerateReplicates = async (groupId: string) => {
    if (!detailExperiment) return;
    setErrorMessage(null);
    try {
      const res = await generateReplicatesForGroupApi(detailExperiment.id, groupId);
      setDetailExperiment(res.experiment);
      setSuccessMessage(t('experiments.success.replicatesGenerated'));
      await loadExperiments();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('experiments.error.replicatesGenerate')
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
      setSuccessMessage(t('experiments.success.replicateCreated'));
      await loadExperiments();
    } catch (err) {
      setRepFormError(
        err instanceof Error ? err.message : t('experiments.error.replicateCreate')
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
      setSuccessMessage(
        t('experiments.success.replicateStatusUpdated', { code: rep.replicateCode })
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : t('experiments.error.replicateStatusUpdate')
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
      setSuccessMessage(t('experiments.success.sampleLinked'));
      await loadExperiments();
    } catch (err) {
      setLinkError(
        err instanceof Error ? err.message : t('experiments.error.sampleLink')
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
        t('experiments.sampleUnlinkReason')
      );
      setDetailExperiment(res.experiment);
      setSuccessMessage(
        t('experiments.success.sampleUnlinked', { code: sampleCode })
      );
      await loadExperiments();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('experiments.error.sampleUnlink')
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
          <h2 className="section-title">{t('experiments.header.title', { count: pagination.totalCount })}</h2>
          <p className="section-subtitle">
            {t('experiments.header.subtitlePrefix')}
            <code>{session.activeLab.code}</code>
            {t('experiments.header.subtitleSuffix')}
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
              {t('experiments.action.newExperiment')}
            </button>
          ) : (
            <span className="readonly-role-pill">
              {t('experiments.badge.readonlyRole')}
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
            aria-label={t('experiments.action.dismissBannerAria')}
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
            <label htmlFor="exp-search">{t('experiments.filter.searchLabel')}</label>
            <input
              id="exp-search"
              type="search"
              placeholder={t('experiments.filter.searchPlaceholder')}
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                setPage(1);
              }}
              className="search-input"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="exp-project-filter">{t('experiments.filter.projectLabel')}</label>
            <select
              id="exp-project-filter"
              value={projectFilter}
              onChange={(e) => {
                setProjectFilter(e.target.value);
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">{t('experiments.filter.allProjects')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="exp-type-filter">{t('experiments.filter.typeLabel')}</label>
            <select
              id="exp-type-filter"
              value={experimentTypeFilter}
              onChange={(e) => {
                setExperimentTypeFilter(e.target.value);
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">{t('experiments.filter.allTypes')}</option>
              {Object.entries(EXPERIMENT_TYPE_KEYS).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="exp-status-filter">{t('experiments.filter.statusLabel')}</label>
            <select
              id="exp-status-filter"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as ExperimentStatus | '');
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">{t('experiments.filter.allStatuses')}</option>
              {(Object.entries(EXPERIMENT_STATUS_KEYS) as Array<[ExperimentStatus, TranslationKey]>).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="samples-filter-row samples-filter-row-secondary">
          <div className="filter-field">
            <label htmlFor="exp-date-from">{t('experiments.filter.dateFromLabel')}</label>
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
            <label htmlFor="exp-date-to">{t('experiments.filter.dateToLabel')}</label>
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
            <label htmlFor="exp-sort-by">{t('experiments.filter.sortByLabel')}</label>
            <select
              id="exp-sort-by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ExperimentSortBy)}
              className="status-select"
            >
              <option value="createdAt">{t('experiments.filter.sortBy.createdAt')}</option>
              <option value="updatedAt">{t('experiments.filter.sortBy.updatedAt')}</option>
              <option value="experimentCode">{t('experiments.filter.sortBy.experimentCode')}</option>
              <option value="title">{t('experiments.filter.sortBy.title')}</option>
              <option value="startDate">{t('experiments.filter.sortBy.startDate')}</option>
              <option value="status">{t('experiments.filter.sortBy.status')}</option>
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="exp-sort-order">{t('experiments.filter.sortOrderLabel')}</label>
            <select
              id="exp-sort-order"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as SortOrder)}
              className="status-select"
            >
              <option value="desc">{t('experiments.filter.sortOrder.desc')}</option>
              <option value="asc">{t('experiments.filter.sortOrder.asc')}</option>
            </select>
          </div>

          <div className="filter-field filter-field-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={handleResetFilters}
            >
              {t('experiments.filter.reset')}
            </button>
          </div>
        </div>
      </div>

      {/* Experiments Table */}
      {loading ? (
        <div className="empty-state">{t('experiments.list.loading')}</div>
      ) : experiments.length === 0 ? (
        <div className="empty-state">
          <p>{t('experiments.list.empty')}</p>
          {canWrite && writableProjects.length > 0 && (
            <button
              type="button"
              className="primary-btn"
              onClick={handleOpenCreateModal}
            >
              {t('experiments.list.createFirst')}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="samples-table-wrapper">
            <table className="samples-table">
              <thead>
                <tr>
                  <th>{t('experiments.table.code')}</th>
                  <th>{t('experiments.table.titleOrganism')}</th>
                  <th>{t('experiments.table.project')}</th>
                  <th>{t('experiments.table.typeDesign')}</th>
                  <th>{t('experiments.table.counts')}</th>
                  <th>{t('experiments.table.status')}</th>
                  <th>{t('experiments.table.date')}</th>
                  <th>{t('experiments.table.lead')}</th>
                  <th>{t('experiments.table.actions')}</th>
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
                            : t('experiments.list.speciesNotSpecified')}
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
                          {getExperimentTypeLabel(exp.experimentType)}
                        </span>
                        <span className="sample-submeta">
                          {getExperimentDesignLabel(exp.designType)}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="exp-counts-cell">
                        <span>{t('experiments.list.groupCount', { count: exp.groupCount })}</span>
                        <span>{t('experiments.list.replicateCount', { count: exp.replicateCount })}</span>
                        <span>{t('experiments.list.sampleCount', { count: exp.linkedSampleCount })}</span>
                      </div>
                    </td>
                    <td>
                      <span className={`badge exp-status-${exp.status}`}>
                        {t(EXPERIMENT_STATUS_KEYS[exp.status])}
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
                          {t('experiments.action.manageDetail')}
                        </button>
                        <button
                          type="button"
                          className="table-action-btn"
                          data-testid={`exp-export-pdf-btn-${exp.id}`}
                          onClick={async () => {
                            try {
                              const { blob, fileName } = await downloadExperimentSummaryPdfApi(exp.id);
                              triggerBrowserDownload(blob, fileName);
                            } catch (err) {
                              setErrorMessage(
                                err instanceof Error
                                  ? err.message
                                  : t('experiments.error.pdfExport')
                              );
                            }
                          }}
                        >
                          {t('experiments.action.exportPdf')}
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
                            {t('experiments.action.archive')}
                          </button>
                        )}
                        {isAdmin && exp.status === 'archived' && (
                          <button
                            type="button"
                            className="table-action-btn"
                            data-testid={`experiment-unarchive-btn-${exp.id}`}
                            disabled={unarchivingExpId === exp.id}
                            onClick={async () => {
                              setUnarchivingExpId(exp.id);
                              setErrorMessage(null);
                              try {
                                const res = await unarchiveExperimentApi(exp.id, 'planned');
                                setSuccessMessage(
                                  t('adminCrud.feedback.unarchived', {
                                    label: `${exp.experimentCode} — ${exp.title}`,
                                  })
                                );
                                if (detailExperiment?.id === exp.id) {
                                  setDetailExperiment(res.experiment);
                                }
                                await loadExperiments();
                              } catch (err) {
                                setErrorMessage(
                                  err instanceof Error
                                    ? err.message
                                    : t('api.error.requestFailed')
                                );
                              } finally {
                                setUnarchivingExpId(null);
                              }
                            }}
                          >
                            {t('adminCrud.actions.unarchive')}
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            className="table-action-btn danger-action-btn"
                            data-testid={`experiment-delete-btn-${exp.id}`}
                            onClick={() => setDeletingExperiment(exp)}
                          >
                            {t('adminCrud.actions.delete')}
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
              {t('experiments.pagination.totalPrefix')}{' '}
              <strong>{pagination.totalCount}</strong>{' '}
              {t('experiments.pagination.unitAndPage')}{' '}
              <strong>{pagination.page}</strong> /{' '}
              <strong>{pagination.totalPages}</strong>
            </div>

            <div className="pagination-controls">
              <label htmlFor="exp-page-size" className="page-size-label">
                {t('experiments.pagination.pageSizeLabel')}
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
                    {t('experiments.pagination.prev')}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() =>
                      setPage((p) => Math.min(pagination.totalPages, p + 1))
                    }
                  >
                    {t('experiments.pagination.next')}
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
                    {getExperimentTypeLabel(detailExperiment.experimentType)}
                  </span>
                  <span className="sample-type-pill">
                    {getExperimentDesignLabel(detailExperiment.designType)}
                  </span>
                  <span className={`badge exp-status-${detailExperiment.status}`}>
                    {t(EXPERIMENT_STATUS_KEYS[detailExperiment.status])}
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
                    {t('experiments.detail.editBtn')}
                  </button>
                )}
                {isAdmin && detailExperiment.status === 'archived' && (
                  <button
                    type="button"
                    className="secondary-btn"
                    data-testid="experiment-detail-unarchive-btn"
                    disabled={unarchivingExpId === detailExperiment.id}
                    onClick={async () => {
                      setUnarchivingExpId(detailExperiment.id);
                      setErrorMessage(null);
                      try {
                        const res = await unarchiveExperimentApi(detailExperiment.id, 'planned');
                        setDetailExperiment(res.experiment);
                        setSuccessMessage(
                          t('adminCrud.feedback.unarchived', {
                            label: `${detailExperiment.experimentCode} — ${detailExperiment.title}`,
                          })
                        );
                        await loadExperiments();
                      } catch (err) {
                        setErrorMessage(
                          err instanceof Error ? err.message : t('api.error.requestFailed')
                        );
                      } finally {
                        setUnarchivingExpId(null);
                      }
                    }}
                  >
                    {t('adminCrud.actions.unarchive')}
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    className="ui-btn-danger"
                    data-testid="experiment-detail-delete-btn"
                    onClick={() => setDeletingExperiment(detailExperiment)}
                  >
                    {t('adminCrud.actions.delete')}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => setDetailExperiment(null)}
                >
                  {t('experiments.detail.closeBtn')}
                </button>
              </div>
            </div>

            <div className="detail-subtabs">
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'overview' ? 'active' : ''}`}
                onClick={() => setDetailTab('overview')}
              >
                {t('experiments.tab.overview')}
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'groups' ? 'active' : ''}`}
                onClick={() => setDetailTab('groups')}
              >
                {t('experiments.tab.groups', { count: detailExperiment.groups.length })}
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'replicates' ? 'active' : ''}`}
                onClick={() => setDetailTab('replicates')}
              >
                {t('experiments.tab.replicates', { count: detailExperiment.replicates.length })}
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'spatial' ? 'active' : ''}`}
                data-testid="experiment-tab-spatial"
                onClick={() => setDetailTab('spatial')}
              >
                {t('experiments.tab.spatial')}
              </button>
              <button
                type="button"
                className={`detail-subtab-btn ${detailTab === 'samples' ? 'active' : ''}`}
                onClick={() => setDetailTab('samples')}
              >
                {t('experiments.tab.samples', { count: detailExperiment.linkedSamples.length })}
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
                {t('experiments.tab.eln', { count: expElnEntries.length })}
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
                {t('experiments.tab.inventory')}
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
                {t('experiments.tab.equipment')}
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
                {t('experiments.tab.datasets')}
              </button>
            </div>

            <div className="modal-body">
              {detailTab === 'overview' && (
                <>
                  <dl className="sample-detail-grid">
                    <div>
                      <dt>{t('experiments.overview.linkedProject')}</dt>
                      <dd>
                        <code>{detailExperiment.project.code}</code> —{' '}
                        {detailExperiment.project.title}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.leadResearcher')}</dt>
                      <dd>
                        {detailExperiment.leadResearcher.fullName} (
                        {detailExperiment.leadResearcher.email})
                      </dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.organismSpecies')}</dt>
                      <dd>
                        {detailExperiment.organismSpecies
                          ? formatScientificText(detailExperiment.organismSpecies)
                          : t('experiments.overview.notSpecified')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.genotypeCultivar')}</dt>
                      <dd>{detailExperiment.genotypeCultivar ?? t('experiments.overview.notSpecified')}</dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.experimentalMaterial')}</dt>
                      <dd>
                        {detailExperiment.experimentalMaterial ?? t('experiments.overview.notSpecified')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.experimentalUnit')}</dt>
                      <dd>{detailExperiment.experimentalUnit ?? t('experiments.overview.notSpecified')}</dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.treatmentSummary')}</dt>
                      <dd>{detailExperiment.treatmentSummary ?? t('experiments.overview.notSpecified')}</dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.plannedReplicates')}</dt>
                      <dd>{detailExperiment.plannedReplicatesPerGroup}</dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.dateRange')}</dt>
                      <dd>
                        {detailExperiment.startDate ?? '—'} →{' '}
                        {detailExperiment.endDate ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('experiments.overview.timestamps')}</dt>
                      <dd>
                        {t('experiments.overview.timestampsValue', {
                          created: formatDateTime(detailExperiment.createdAt),
                          updated: formatDateTime(detailExperiment.updatedAt),
                        })}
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
                      <h4>{t('experiments.overview.objective')}</h4>
                      <p>{detailExperiment.objective}</p>
                    </div>
                  )}

                  {detailExperiment.description && (
                    <div className="sample-detail-block">
                      <h4>{t('experiments.overview.description')}</h4>
                      <p>{detailExperiment.description}</p>
                    </div>
                  )}

                  {detailExperiment.notes && (
                    <div className="sample-detail-block">
                      <h4>{t('experiments.overview.notes')}</h4>
                      <pre className="sample-notes-pre">
                        {detailExperiment.notes}
                      </pre>
                    </div>
                  )}

                  {Object.keys(detailExperiment.metadata ?? {}).length > 0 && (
                    <div className="sample-detail-block">
                      <h4>{t('experiments.overview.metadata')}</h4>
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
                      {t('experiments.groups.subtitle')}
                    </p>
                    {canWrite && detailExperiment.status !== 'archived' && (
                      <button
                        type="button"
                        className="primary-btn"
                        onClick={handleOpenNewGroupForm}
                      >
                        {t('experiments.groups.addBtn')}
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
                          ? t('experiments.groups.formEditTitle')
                          : t('experiments.groups.formCreateTitle')}
                      </h4>
                      {groupFormError && (
                        <div className="error-banner" role="alert">
                          {groupFormError}
                        </div>
                      )}
                      <div className="form-grid-2">
                        <div className="form-group">
                          <label>{t('experiments.groups.codeLabel')}</label>
                          <input
                            type="text"
                            required
                            value={groupCode}
                            onChange={(e) => setGroupCode(e.target.value)}
                            placeholder={t('experiments.groups.codePlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.nameLabel')}</label>
                          <input
                            type="text"
                            required
                            value={groupName}
                            onChange={(e) => setGroupName(e.target.value)}
                            placeholder={t('experiments.groups.namePlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.typeLabel')}</label>
                          <select
                            value={groupType}
                            onChange={(e) =>
                              setGroupType(e.target.value as ExperimentGroupType)
                            }
                            className="status-select"
                          >
                            {(Object.entries(GROUP_TYPE_KEYS) as Array<[ExperimentGroupType, TranslationKey]>).map(([k, key]) => (
                              <option key={k} value={k}>
                                {t(key)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.treatmentNameLabel')}</label>
                          <input
                            type="text"
                            required
                            value={treatmentName}
                            onChange={(e) => setTreatmentName(e.target.value)}
                            placeholder={t('experiments.groups.treatmentNamePlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.doseLabel')}</label>
                          <input
                            type="number"
                            step="any"
                            min={0}
                            value={treatmentDose}
                            onChange={(e) => setTreatmentDose(e.target.value)}
                            placeholder={t('experiments.groups.dosePlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.doseUnitLabel')}</label>
                          <input
                            type="text"
                            value={treatmentUnit}
                            onChange={(e) => setTreatmentUnit(e.target.value)}
                            placeholder={t('experiments.groups.doseUnitPlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.replicateCountLabel')}</label>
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
                          <label>{t('experiments.groups.experimentalUnitLabel')}</label>
                          <input
                            type="text"
                            value={groupExperimentalUnit}
                            onChange={(e) =>
                              setGroupExperimentalUnit(e.target.value)
                            }
                            placeholder={t('experiments.groups.experimentalUnitPlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.blockLabel')}</label>
                          <input
                            type="text"
                            value={groupBlockLabel}
                            onChange={(e) => setGroupBlockLabel(e.target.value)}
                            placeholder={t('experiments.groups.blockPlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.groups.descriptionLabel')}</label>
                          <input
                            type="text"
                            value={groupDescription}
                            onChange={(e) => setGroupDescription(e.target.value)}
                            placeholder={t('experiments.groups.descriptionPlaceholder')}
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
                          {t('experiments.groups.autoGenReplicates')}
                        </label>
                      )}

                      <div className="inline-subform-actions">
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => setGroupFormOpen(false)}
                        >
                          {t('experiments.groups.cancelBtn')}
                        </button>
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingGroup}
                        >
                          {submittingGroup
                            ? t('experiments.groups.savingBtn')
                            : t('experiments.groups.saveBtn')}
                        </button>
                      </div>
                    </form>
                  )}

                  {detailExperiment.groups.length === 0 ? (
                    <div className="empty-state">
                      {t('experiments.groups.empty')}
                    </div>
                  ) : (
                    <div className="samples-table-wrapper">
                      <table className="samples-table">
                        <thead>
                          <tr>
                            <th>{t('experiments.groups.colCode')}</th>
                            <th>{t('experiments.groups.colNameType')}</th>
                            <th>{t('experiments.groups.colTreatmentDose')}</th>
                            <th>{t('experiments.groups.colUnit')}</th>
                            <th>{t('experiments.groups.colPlannedReps')}</th>
                            <th>{t('experiments.groups.colActions')}</th>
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
                                    {t(GROUP_TYPE_KEYS[g.groupType])}
                                    {g.blockLabel ? ` • ${g.blockLabel}` : ''}
                                  </span>
                                </div>
                              </td>
                              <td>
                                <div className="sample-primary-cell">
                                  <span>{g.treatmentName}</span>
                                  {g.treatmentDose !== null && (
                                    <span className="sample-submeta">
                                      {t('experiments.groups.doseDisplay', {
                                        dose: g.treatmentDose,
                                        unit: g.treatmentUnit ?? '',
                                      }).trim()}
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
                                          {t('experiments.groups.generateRepsBtn')}
                                        </button>
                                        <button
                                          type="button"
                                          className="table-action-btn"
                                          onClick={() => handleOpenEditGroupForm(g)}
                                        >
                                          {t('experiments.groups.editBtn')}
                                        </button>
                                        <button
                                          type="button"
                                          className="table-action-btn danger-action-btn"
                                          onClick={() =>
                                            void handleDeactivateGroup(g.id)
                                          }
                                        >
                                          {t('experiments.groups.deactivateBtn')}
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

                  <h4 className="exp-analyses-heading">
                    {t('experiments.analyses.heading', { count: expAnalyses.length })}
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">{t('experiments.analyses.empty')}</p>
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
                      {t('experiments.replicates.subtitle')}
                    </p>
                    {canWrite &&
                      detailExperiment.status !== 'archived' &&
                      detailExperiment.groups.length > 0 && (
                        <button
                          type="button"
                          className="primary-btn"
                          onClick={handleOpenNewReplicateForm}
                        >
                          {t('experiments.replicates.addBtn')}
                        </button>
                      )}
                  </div>

                  {repFormOpen && (
                    <form
                      onSubmit={(e) => void handleReplicateSubmit(e)}
                      className="inline-subform"
                    >
                      <h4>{t('experiments.replicates.formTitle')}</h4>
                      {repFormError && (
                        <div className="error-banner" role="alert">
                          {repFormError}
                        </div>
                      )}
                      <div className="form-grid-2">
                        <div className="form-group">
                          <label>{t('experiments.replicates.groupLabel')}</label>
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
                          <label>{t('experiments.replicates.numberLabel')}</label>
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
                          <label>{t('experiments.replicates.codeLabel')}</label>
                          <input
                            type="text"
                            required
                            value={repCode}
                            onChange={(e) => setRepCode(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.replicates.unitLabel')}</label>
                          <input
                            type="text"
                            value={repUnitLabel}
                            onChange={(e) => setRepUnitLabel(e.target.value)}
                            placeholder={t('experiments.replicates.unitPlaceholder')}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.replicates.blockLabel')}</label>
                          <input
                            type="number"
                            min={1}
                            value={repBlockNumber}
                            onChange={(e) => setRepBlockNumber(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.replicates.sampleLabel')}</label>
                          <select
                            value={repSampleId}
                            onChange={(e) => setRepSampleId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">{t('experiments.replicates.notSelected')}</option>
                            {linkableSamples.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sampleCode} — {s.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.replicates.statusLabel')}</label>
                          <select
                            value={repStatus}
                            onChange={(e) =>
                              setRepStatus(
                                e.target.value as ExperimentReplicateStatus
                              )
                            }
                            className="status-select"
                          >
                            {(Object.entries(REPLICATE_STATUS_KEYS) as Array<[ExperimentReplicateStatus, TranslationKey]>).map(
                              ([k, key]) => (
                                <option key={k} value={k}>
                                  {t(key)}
                                </option>
                              )
                            )}
                          </select>
                        </div>
                        <div className="form-group">
                          <label>{t('experiments.replicates.notesLabel')}</label>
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
                          {t('experiments.groups.cancelBtn')}
                        </button>
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingRep}
                        >
                          {submittingRep
                            ? t('experiments.replicates.addingBtn')
                            : t('experiments.replicates.submitBtn')}
                        </button>
                      </div>
                    </form>
                  )}

                  {detailExperiment.replicates.length === 0 ? (
                    <div className="empty-state">
                      {t('experiments.replicates.empty')}
                    </div>
                  ) : (
                    <div className="samples-table-wrapper">
                      <table className="samples-table">
                        <thead>
                          <tr>
                            <th>{t('experiments.replicates.colCode')}</th>
                            <th>{t('experiments.replicates.colGroup')}</th>
                            <th>{t('experiments.replicates.colNumber')}</th>
                            <th>{t('experiments.replicates.colUnit')}</th>
                            <th>{t('experiments.replicates.colSample')}</th>
                            <th>{t('experiments.replicates.colStatus')}</th>
                            <th>{t('experiments.replicates.colActions')}</th>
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
                                  {t(REPLICATE_STATUS_KEYS[rep.status])}
                                </span>
                              </td>
                              <td>
                                {canWrite &&
                                  detailExperiment.status !== 'archived' && (
                                    <select
                                      aria-label={t('experiments.replicates.statusSelectAria', {
                                        code: rep.replicateCode,
                                      })}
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
                                      {(Object.entries(
                                        REPLICATE_STATUS_KEYS
                                      ) as Array<[ExperimentReplicateStatus, TranslationKey]>).map(([k, key]) => (
                                        <option key={k} value={k}>
                                          {t(key)}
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

                  <h4 className="exp-analyses-heading">
                    {t('experiments.analyses.heading', { count: expAnalyses.length })}
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">{t('experiments.analyses.empty')}</p>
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
                      <h4>{t('experiments.samples.formTitle')}</h4>
                      {linkError && (
                        <div className="error-banner" role="alert">
                          {linkError}
                        </div>
                      )}
                      <div className="form-grid-2">
                        <div className="form-group">
                          <label>{t('experiments.samples.selectLabel')}</label>
                          <select
                            required
                            value={linkSampleId}
                            disabled={loadingLinkableSamples}
                            onChange={(e) => setLinkSampleId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">
                              {loadingLinkableSamples
                                ? t('experiments.samples.loadingOptions')
                                : t('experiments.samples.selectPlaceholder')}
                            </option>
                            {availableSamplesToLink.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sampleCode} — {s.name} (
                                {s.project ? s.project.code : t('experiments.samples.generalLab')})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="form-group">
                          <label>{t('experiments.samples.usageRoleLabel')}</label>
                          <select
                            value={linkUsageRole}
                            onChange={(e) =>
                              setLinkUsageRole(
                                e.target.value as ExperimentSampleUsageRole
                              )
                            }
                            className="status-select"
                          >
                            {(Object.entries(USAGE_ROLE_KEYS) as Array<[ExperimentSampleUsageRole, TranslationKey]>).map(
                              ([k, key]) => (
                                <option key={k} value={k}>
                                  {t(key)}
                                </option>
                              )
                            )}
                          </select>
                        </div>

                        <div className="form-group">
                          <label>{t('experiments.samples.groupLabel')}</label>
                          <select
                            value={linkGroupId}
                            onChange={(e) => setLinkGroupId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">{t('experiments.samples.allExperimentOption')}</option>
                            {detailExperiment.groups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.groupCode} — {g.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="form-group">
                          <label>{t('experiments.samples.replicateLabel')}</label>
                          <select
                            value={linkReplicateId}
                            onChange={(e) => setLinkReplicateId(e.target.value)}
                            className="status-select"
                          >
                            <option value="">{t('experiments.samples.notSpecifiedOption')}</option>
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
                        <label>{t('experiments.samples.notesLabel')}</label>
                        <input
                          type="text"
                          value={linkNotes}
                          onChange={(e) => setLinkNotes(e.target.value)}
                          placeholder={t('experiments.samples.notesPlaceholder')}
                        />
                      </div>

                      <div className="inline-subform-actions">
                        <button
                          type="submit"
                          className="primary-btn"
                          disabled={submittingLink || !linkSampleId}
                        >
                          {submittingLink
                            ? t('experiments.samples.linkingBtn')
                            : t('experiments.samples.linkBtn')}
                        </button>
                      </div>
                    </form>
                  )}

                  <div>
                    <h4 className="subblock-heading">
                      {t('experiments.samples.activeHeading', {
                        count: detailExperiment.linkedSamples.length,
                      })}
                    </h4>
                    {detailExperiment.linkedSamples.length === 0 ? (
                      <div className="empty-state">
                        {t('experiments.samples.empty')}
                      </div>
                    ) : (
                      <div className="samples-table-wrapper">
                        <table className="samples-table">
                          <thead>
                            <tr>
                              <th>{t('experiments.samples.colCode')}</th>
                              <th>{t('experiments.samples.colName')}</th>
                              <th>{t('experiments.samples.colRole')}</th>
                              <th>{t('experiments.samples.colGroupRep')}</th>
                              <th>{t('experiments.samples.colLinkedAt')}</th>
                              <th>{t('experiments.samples.colActions')}</th>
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
                                <td>{t(USAGE_ROLE_KEYS[link.usageRole])}</td>
                                <td>
                                  {link.groupCode ? (
                                    <span>
                                      {link.groupCode}
                                      {link.replicateCode
                                        ? ` / ${link.replicateCode}`
                                        : ''}
                                    </span>
                                  ) : (
                                    t('experiments.samples.generalExperiment')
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
                                          {t('experiments.samples.unlinkBtn')}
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
                        {t('experiments.samples.historyHeading')}
                      </h4>
                      <div className="samples-table-wrapper">
                        <table className="samples-table">
                          <thead>
                            <tr>
                              <th>{t('experiments.samples.historyColSample')}</th>
                              <th>{t('experiments.samples.historyColRole')}</th>
                              <th>{t('experiments.samples.historyColStatus')}</th>
                              <th>{t('experiments.samples.historyColDates')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detailExperiment.sampleLinkHistory.map((h) => (
                              <tr key={h.linkId}>
                                <td>
                                  <code>{h.sampleCode}</code> — {h.sampleName}
                                </td>
                                <td>{t(USAGE_ROLE_KEYS[h.usageRole])}</td>
                                <td>
                                  {h.isActive
                                    ? t('experiments.samples.historyActive')
                                    : t('experiments.samples.historyUnlinked')}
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
                              err instanceof Error
                                ? err.message
                                : t('experiments.error.quickElnCreate')
                            );
                          })
                          .finally(() => setSubmittingQuickEln(false));
                      }}
                    >
                      <h4 className="subblock-heading">{t('experiments.eln.quickFormTitle')}</h4>
                      {quickElnError && <div className="error-banner">{quickElnError}</div>}
                      <div className="form-grid">
                        <label>
                          {t('experiments.eln.codeLabel')}
                          <input
                            type="text"
                            placeholder={t('experiments.eln.codePlaceholder')}
                            value={quickElnCode}
                            onChange={(e) => setQuickElnCode(e.target.value)}
                          />
                        </label>
                        <label>
                          {t('experiments.eln.typeLabel')}
                          <select
                            value={quickElnType}
                            onChange={(e) => setQuickElnType(e.target.value as ElnEntryType)}
                          >
                            <option value="experiment_prep">{t('experiments.elnType.experiment_prep')}</option>
                            <option value="materials_methods">{t('experiments.elnType.materials_methods')}</option>
                            <option value="procedure_log">{t('experiments.elnType.procedure_log')}</option>
                            <option value="observation">{t('experiments.elnType.observation')}</option>
                            <option value="measurement">{t('experiments.elnType.measurement')}</option>
                            <option value="result">{t('experiments.elnType.result')}</option>
                            <option value="protocol_deviation">{t('experiments.elnType.protocol_deviation')}</option>
                            <option value="general_note">{t('experiments.elnType.general_note')}</option>
                          </select>
                        </label>
                        <label className="full-width">
                          {t('experiments.eln.titleLabel')}
                          <input
                            type="text"
                            required
                            value={quickElnTitle}
                            onChange={(e) => setQuickElnTitle(e.target.value)}
                          />
                        </label>
                        <label className="full-width">
                          {t('experiments.eln.contentLabel')}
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
                          {submittingQuickEln
                            ? t('experiments.groups.savingBtn')
                            : t('experiments.eln.saveDraftBtn')}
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
                            {t('experiments.eln.openFullElnBtn')}
                          </button>
                        )}
                      </div>
                    </form>
                  )}

                  <div>
                    <h4 className="subblock-heading">
                      {t('experiments.eln.listHeading', { count: expElnEntries.length })}
                    </h4>
                    {loadingExpEln ? (
                      <p className="muted-text">{t('experiments.eln.loading')}</p>
                    ) : expElnEntries.length === 0 ? (
                      <div className="empty-state">
                        {t('experiments.eln.empty')}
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
                                    ? t('experiments.elnStatus.finalized')
                                    : entry.status === 'archived'
                                    ? t('experiments.elnStatus.archived')
                                    : t('experiments.elnStatus.draft')}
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
                                {t('experiments.eln.inspectFinalizeBtn')}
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
                  <h4>{t('experiments.inventory.heading')}</h4>
                  {loadingExpInventory ? (
                    <p className="muted-text">{t('experiments.inventory.loading')}</p>
                  ) : expInventoryMovements.length === 0 ? (
                    <p className="muted-text">
                      {t('experiments.inventory.empty')}
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>{t('experiments.inventory.colDate')}</th>
                            <th>{t('experiments.inventory.colItem')}</th>
                            <th>{t('experiments.inventory.colLot')}</th>
                            <th>{t('experiments.inventory.colQty')}</th>
                            <th>{t('experiments.inventory.colEln')}</th>
                            <th>{t('experiments.inventory.colPerformedBy')}</th>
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

                  <h4 className="exp-analyses-heading">
                    {t('experiments.analyses.heading', { count: expAnalyses.length })}
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">{t('experiments.analyses.empty')}</p>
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
                  <h4>{t('experiments.equipment.heading')}</h4>
                  {loadingExpEquipment ? (
                    <p className="muted-text">{t('experiments.equipment.loading')}</p>
                  ) : expEquipmentLogs.length === 0 ? (
                    <p className="muted-text">
                      {t('experiments.equipment.empty')}
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>{t('experiments.equipment.colStart')}</th>
                            <th>{t('experiments.equipment.colEnd')}</th>
                            <th>{t('experiments.equipment.colEquipment')}</th>
                            <th>{t('experiments.equipment.colPurpose')}</th>
                            <th>{t('experiments.equipment.colStatus')}</th>
                            <th>{t('experiments.equipment.colUser')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {expEquipmentLogs.map((u) => (
                            <tr key={u.id}>
                              <td>{formatDateTime(u.startedAt)}</td>
                              <td>
                                {u.endedAt
                                  ? formatDateTime(u.endedAt)
                                  : t('experiments.equipmentStatus.ongoing')}
                              </td>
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
                              <td>
                                {u.status === 'completed'
                                  ? t('experiments.equipmentStatus.completed')
                                  : t('experiments.equipmentStatus.inUse')}
                              </td>
                              <td>{u.userName}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <h4 className="exp-analyses-heading">
                    {t('experiments.analyses.heading', { count: expAnalyses.length })}
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">{t('experiments.analyses.empty')}</p>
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

              {detailTab === 'spatial' && (
                <div className="detail-tab-section">
                  <ExperimentSpatialMapPanel
                    experiment={detailExperiment}
                    canWrite={canWrite}
                  />
                </div>
              )}

              {detailTab === 'datasets' && (
                <div className="detail-tab-section">
                  <h4>{t('experiments.datasets.heading')}</h4>
                  {loadingExpDatasets ? (
                    <p className="muted-text">{t('experiments.datasets.loading')}</p>
                  ) : expDatasets.length === 0 ? (
                    <p className="muted-text">
                      {t('experiments.datasets.empty')}
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>{t('experiments.datasets.colCode')}</th>
                            <th>{t('experiments.datasets.colTitle')}</th>
                            <th>{t('experiments.datasets.colType')}</th>
                            <th>{t('experiments.datasets.colVarObs')}</th>
                            <th>{t('experiments.datasets.colStatus')}</th>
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

                  <h4 className="exp-analyses-heading">
                    {t('experiments.analyses.heading', { count: expAnalyses.length })}
                  </h4>
                  {expAnalyses.length === 0 ? (
                    <p className="muted-text">{t('experiments.analyses.empty')}</p>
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
                    ? t('experiments.form.createTitle')
                    : t('experiments.form.editTitle')}
                </h3>
                <p className="section-subtitle">
                  {t('experiments.form.labPrefix')}{' '}
                  <strong>{session.activeLab.name}</strong> (
                  <code>{session.activeLab.code}</code>)
                </p>
              </div>
              <button
                type="button"
                className="secondary-btn"
                onClick={handleCloseFormModal}
              >
                {t('experiments.form.cancelBtn')}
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
                    {t('experiments.form.codeLabel')}
                  </label>
                  <input
                    id="exp-form-code"
                    type="text"
                    required
                    minLength={2}
                    maxLength={64}
                    placeholder={t('experiments.form.codePlaceholder')}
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
                  <label htmlFor="exp-form-title-input">
                    {t('experiments.form.titleLabel')}
                  </label>
                  <input
                    id="exp-form-title-input"
                    type="text"
                    required
                    minLength={2}
                    maxLength={240}
                    placeholder={t('experiments.form.titlePlaceholder')}
                    value={formState.title}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, title: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-project">
                    {t('experiments.form.projectLabel')}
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
                    <option value="">{t('experiments.form.projectPlaceholder')}</option>
                    {writableProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-lead">
                    {t('experiments.form.leadLabel')}
                  </label>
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
                          {m.fullName} — {t(LAB_ROLE_KEYS[m.role])}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-type">
                    {t('experiments.form.typeLabel')}
                  </label>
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
                    {Object.entries(EXPERIMENT_TYPE_KEYS).map(
                      ([k, key]) => (
                        <option key={k} value={k}>
                          {t(key)}
                        </option>
                      )
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-design">
                    {t('experiments.form.designLabel')}
                  </label>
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
                    {Object.entries(EXPERIMENT_DESIGN_KEYS).map(
                      ([k, key]) => (
                        <option key={k} value={k}>
                          {t(key)}
                        </option>
                      )
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-organism">
                    {t('experiments.form.organismLabel')}
                  </label>
                  <input
                    id="exp-form-organism"
                    type="text"
                    maxLength={160}
                    placeholder={t('experiments.form.organismPlaceholder')}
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
                  <label htmlFor="exp-form-genotype">
                    {t('experiments.form.genotypeLabel')}
                  </label>
                  <input
                    id="exp-form-genotype"
                    type="text"
                    maxLength={160}
                    placeholder={t('experiments.form.genotypePlaceholder')}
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
                  <label htmlFor="exp-form-material">
                    {t('experiments.form.materialLabel')}
                  </label>
                  <input
                    id="exp-form-material"
                    type="text"
                    maxLength={200}
                    placeholder={t('experiments.form.materialPlaceholder')}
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
                  <label htmlFor="exp-form-unit">
                    {t('experiments.form.unitLabel')}
                  </label>
                  <input
                    id="exp-form-unit"
                    type="text"
                    maxLength={200}
                    placeholder={t('experiments.form.unitPlaceholder')}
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
                    {t('experiments.form.plannedRepsLabel')}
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
                  <label htmlFor="exp-form-status">
                    {t('experiments.form.statusLabel')}
                  </label>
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
                    <option value="planned">{t('experiments.status.planned')}</option>
                    <option value="active">{t('experiments.status.active')}</option>
                    <option value="on_hold">{t('experiments.status.on_hold')}</option>
                    <option value="completed">{t('experiments.status.completed')}</option>
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="exp-form-start">
                    {t('experiments.form.startDateLabel')}
                  </label>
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
                  <label htmlFor="exp-form-end">
                    {t('experiments.form.endDateLabel')}
                  </label>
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
                  {t('experiments.form.treatmentSummaryLabel')}
                </label>
                <input
                  id="exp-form-treatment-summary"
                  type="text"
                  maxLength={1000}
                  placeholder={t('experiments.form.treatmentSummaryPlaceholder')}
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
                <label htmlFor="exp-form-objective">
                  {t('experiments.form.objectiveLabel')}
                </label>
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
                <label htmlFor="exp-form-desc">
                  {t('experiments.form.descriptionLabel')}
                </label>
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
                  <label>{t('experiments.form.metadataLabel')}</label>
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
                    {t('experiments.form.addMetadataBtn')}
                  </button>
                </div>
                {formState.metadataEntries.map((entry, idx) => (
                  <div key={idx} className="metadata-editor-row">
                    <input
                      type="text"
                      placeholder={t('experiments.form.metadataKeyPlaceholder')}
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
                      placeholder={t('experiments.form.metadataValuePlaceholder')}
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
                      {t('experiments.form.deleteMetadataBtn')}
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
                  {t('experiments.form.discardBtn')}
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={submittingForm}
                >
                  {submittingForm
                    ? t('experiments.groups.savingBtn')
                    : pendingCreatedExperiment
                      ? t('experiments.form.retryCustomFieldsBtn')
                      : formMode === 'create'
                        ? t('experiments.form.createSubmitBtn')
                        : t('experiments.form.editSubmitBtn')}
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
              <h3 id="archive-exp-title">{t('experiments.archive.title')}</h3>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setArchivingExperiment(null)}
              >
                {t('experiments.detail.closeBtn')}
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
                  {t('experiments.archive.confirmMessage', {
                    code: archivingExperiment.experimentCode,
                    title: archivingExperiment.title,
                  })}
                </p>
                <div className="form-group">
                  <label htmlFor="archive-exp-reason">
                    {t('experiments.archive.reasonLabel')}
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
                  {t('experiments.form.discardBtn')}
                </button>
                <button
                  type="submit"
                  className="primary-btn danger-primary-btn"
                  disabled={submittingArchive}
                >
                  {submittingArchive
                    ? t('experiments.archive.archivingBtn')
                    : t('experiments.archive.confirmBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <AdminDeleteConfirmDrawer
        open={Boolean(deletingExperiment)}
        onClose={() => setDeletingExperiment(null)}
        itemLabel={
          deletingExperiment
            ? `${deletingExperiment.experimentCode} — ${deletingExperiment.title}`
            : ''
        }
        testIdPrefix="experiment"
        onConfirmDelete={async (force) => {
          if (!deletingExperiment) return;
          const target = deletingExperiment;
          await deleteExperimentApi(target.id, { force });
          setSuccessMessage(
            t('adminCrud.feedback.deleted', {
              label: `${target.experimentCode} — ${target.title}`,
            })
          );
          if (detailExperiment?.id === target.id) {
            setDetailExperiment(null);
          }
          await loadExperiments();
        }}
        onArchiveInstead={
          deletingExperiment && deletingExperiment.status !== 'archived'
            ? async () => {
                const target = deletingExperiment;
                const res = await archiveExperiment(target.id);
                setSuccessMessage(
                  t('adminCrud.feedback.archived', {
                    label: `${target.experimentCode} — ${target.title}`,
                  })
                );
                if (detailExperiment?.id === target.id) {
                  setDetailExperiment(res.experiment);
                }
                await loadExperiments();
              }
            : undefined
        }
      />
    </section>
  );
};
