import { useCallback, useEffect, useState } from 'react';
import { InstrumentParserDrawer } from './InstrumentParserDrawer.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { useI18n } from '../i18n/index.js';
import type { trDatasets } from '../i18n/locales/tr/datasets.js';
import {
  archiveDatasetApi,
  bulkUpsertDatasetMeasurementsApi,
  commitDatasetCsvImportApi,
  createDatasetApi,
  createDatasetObservationApi,
  createDatasetRevisionApi,
  createDatasetVariableApi,
  createDerivedVariableApi,
  deleteDatasetApi,
  fetchElnEntries,
  fetchExperimentById,
  fetchExperiments,
  fetchProjects,
  fetchSamples,
  finalizeDatasetApi,
  getDatasetByIdApi,
  getDatasetCsvExportUrl,
  listAnalysesApi,
  listDatasetObservationsApi,
  listDatasetsApi,
  listEquipmentUsageLogsApi,
  previewDatasetCsvImportApi,
  reopenDatasetApi,
  saveEntityFieldValuesApi,
  updateDatasetApi,
  validateDatasetApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  AnalysisSummaryItem,
  CsvColumnMappingInput,
  CsvImportPreviewResult,
  DatasetDataSource,
  DatasetDetailItem,
  DatasetMeasurementItem,
  DatasetObservationItem,
  DatasetStatus,
  DatasetSummaryItem,
  DatasetValidationReport,
  DatasetVariableItem,
  DerivedOperation,
  ElnEntryItem,
  EquipmentUsageLogItem,
  ExperimentDetailItem,
  ExperimentSummaryItem,
  ProjectSummaryItem,
  SampleItem,
  SaveEntityFieldValueInput,
  VariableDataType,
} from '../types/api.js';

interface DatasetsSectionProps {
  activeLab: ActiveLabContext;
  initialDatasetId?: string | undefined;
  initialExperimentId?: string | undefined;
  initialElnEntryId?: string | undefined;
  onClearInitialFilters?: () => void;
  onNavigateToExperiment?: (experimentId: string) => void;
  onNavigateToSample?: (sampleId: string) => void;
  onNavigateToEln?: (experimentId: string, entryId: string) => void;
  onNavigateToAnalysis?: (analysisId: string) => void;
  onCreateAnalysisFromDataset?: (datasetId: string) => void;
}

type DatasetTranslationKey = keyof typeof trDatasets;

const DATASET_STATUS_KEYS: Record<DatasetStatus, DatasetTranslationKey> = {
  draft: 'datasets.status.draft',
  validated: 'datasets.status.validated',
  finalized: 'datasets.status.finalized',
  archived: 'datasets.status.archived',
};

const DATASET_STATUS_COLORS: Record<DatasetStatus, string> = {
  draft: 'badge-neutral',
  validated: 'badge-info',
  finalized: 'badge-success',
  archived: 'badge-neutral',
};

const DATA_SOURCE_KEYS: Record<DatasetDataSource, DatasetTranslationKey> = {
  manual: 'datasets.source.manual',
  csv_import: 'datasets.source.csv_import',
  system_integration: 'datasets.source.system_integration',
};

const DATA_TYPE_KEYS: Record<VariableDataType, DatasetTranslationKey> = {
  integer: 'datasets.dataType.integer',
  decimal: 'datasets.dataType.decimal',
  text: 'datasets.dataType.text',
  boolean: 'datasets.dataType.boolean',
  date: 'datasets.dataType.date',
  categorical: 'datasets.dataType.categorical',
};

const DERIVED_OPERATION_KEYS: Record<DerivedOperation, DatasetTranslationKey> = {
  ratio: 'datasets.derivedOp.ratio',
  percent: 'datasets.derivedOp.percent',
  sum: 'datasets.derivedOp.sum',
  avg: 'datasets.derivedOp.avg',
  diff: 'datasets.derivedOp.diff',
  product: 'datasets.derivedOp.product',
  scale: 'datasets.derivedOp.scale',
};

function getMeasurementDisplayValue(
  m: DatasetMeasurementItem | undefined,
  v: DatasetVariableItem
): string {
  if (!m || m.isMissing) return '';
  if (v.dataType === 'integer') return m.valueInteger !== null ? String(m.valueInteger) : '';
  if (v.dataType === 'decimal') return m.valueNumeric !== null ? String(m.valueNumeric) : '';
  if (v.dataType === 'boolean') return m.valueBoolean !== null ? (m.valueBoolean ? 'true' : 'false') : '';
  if (v.dataType === 'date') return m.valueDate ?? '';
  if (v.dataType === 'categorical') return m.valueCategorical ?? '';
  return m.valueText ?? '';
}

export function DatasetsSection({
  activeLab,
  initialDatasetId,
  initialExperimentId,
  initialElnEntryId,
  onClearInitialFilters,
  onNavigateToExperiment,
  onNavigateToSample,
  onNavigateToEln,
  onNavigateToAnalysis,
  onCreateAnalysisFromDataset,
}: DatasetsSectionProps) {
  const { t, formatDate } = useI18n();
  const formatDateTime = (iso: string | null | undefined): string =>
    formatDate(iso, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });

  const canWrite = activeLab.role !== 'viewer';
  const canFinalize =
    activeLab.role === 'lab_admin' ||
    activeLab.role === 'principal_investigator' ||
    activeLab.role === 'researcher';
  const isLabAdmin = activeLab.role === 'lab_admin';
  const [editDatasetOpen, setEditDatasetOpen] = useState(false);
  const [editDatasetSaving, setEditDatasetSaving] = useState(false);
  const [editDatasetForm, setEditDatasetForm] = useState({ title: '', description: '' });
  const [deleteDatasetOpen, setDeleteDatasetOpen] = useState(false);

  // List state
  const [items, setItems] = useState<DatasetSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters & sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [experimentFilter, setExperimentFilter] = useState(initialExperimentId ?? '');
  const [statusFilter, setStatusFilter] = useState<DatasetStatus | ''>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<'datasetCode' | 'title' | 'status' | 'createdAt'>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Lookups
  const [projects, setProjects] = useState<ProjectSummaryItem[]>([]);
  const [experiments, setExperiments] = useState<ExperimentSummaryItem[]>([]);
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [elnEntries, setElnEntries] = useState<ElnEntryItem[]>([]);
  const [equipmentLogs, setEquipmentLogs] = useState<EquipmentUsageLogItem[]>([]);
  const [selectedExpDetail, setSelectedExpDetail] = useState<ExperimentDetailItem | null>(null);

  // Detail modal
  const [detailDataset, setDetailDataset] = useState<DatasetDetailItem | null>(null);
  const [datasetAnalyses, setDatasetAnalyses] = useState<AnalysisSummaryItem[]>([]);
  const [detailTab, setDetailTab] = useState<
    'overview' | 'observations' | 'variables' | 'validation' | 'imports' | 'revisions'
  >('overview');
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Observations & tabular grid editing
  const [observations, setObservations] = useState<DatasetObservationItem[]>([]);
  const [obsPage, setObsPage] = useState(1);
  const [obsTotalPages, setObsTotalPages] = useState(1);
  const [obsSearch, setObsSearch] = useState('');
  const [obsLoading, setObsLoading] = useState(false);
  const [editedCells, setEditedCells] = useState<Record<string, string>>({});
  const [cellErrors, setCellErrors] = useState<Record<string, string>>({});

  // Validation report
  const [validationReport, setValidationReport] = useState<DatasetValidationReport | null>(null);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createFieldDrafts, setCreateFieldDrafts] = useState<SaveEntityFieldValueInput[]>([]);
  const [createFieldError, setCreateFieldError] = useState<string | null>(null);
  const [pendingCreatedDataset, setPendingCreatedDataset] = useState<{
    id: string;
    code: string;
  } | null>(null);
  const [createForm, setCreateForm] = useState({
    datasetCode: '',
    title: '',
    description: '',
    projectId: '',
    experimentId: initialExperimentId ?? '',
    elnEntryId: initialElnEntryId ?? '',
    datasetType: 'morphometric',
    tagsText: '',
  });

  const [showVarModal, setShowVarModal] = useState(false);
  const [varForm, setVarForm] = useState({
    variableCode: '',
    name: '',
    description: '',
    dataType: 'decimal' as VariableDataType,
    unit: '',
    minValue: '',
    maxValue: '',
    allowedCategoriesText: '',
    decimalPrecision: '2',
    isRequired: false,
    measurementMethod: '',
    protocolReference: '',
  });

  const [showDerivedModal, setShowDerivedModal] = useState(false);
  const [derivedForm, setDerivedForm] = useState({
    variableCode: '',
    name: '',
    unit: '',
    operation: 'ratio' as DerivedOperation,
    sourceCodesText: '',
    factor: '1',
    offset: '0',
    description: '',
  });

  const [showObsModal, setShowObsModal] = useState(false);
  const [obsForm, setObsForm] = useState({
    observationCode: '',
    experimentId: '',
    experimentGroupId: '',
    experimentReplicateId: '',
    sampleId: '',
    equipmentUsageLogId: '',
    elnEntryId: '',
    notes: '',
  });

  const [showRevisionModal, setShowRevisionModal] = useState(false);
  const [revisionReason, setRevisionReason] = useState('');

  // CSV Import Wizard state
  const [showImportModal, setShowImportModal] = useState(false);
  const [showInstrumentParserDrawer, setShowInstrumentParserDrawer] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const [importCsvContent, setImportCsvContent] = useState('');
  const [importDelimiter, setImportDelimiter] = useState<',' | ';'>(',');
  const [importDecimalSep, setImportDecimalSep] = useState<'.' | ','>('.');
  const [importPreview, setImportPreview] = useState<CsvImportPreviewResult | null>(null);
  const [importMappings, setImportMappings] = useState<CsvColumnMappingInput[]>([]);

  // Export settings
  const [exportDelimiter, setExportDelimiter] = useState<',' | ';'>(',');
  const [exportDecimalSep, setExportDecimalSep] = useState<'.' | ','>('.');

  const loadDatasets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listDatasetsApi({
        search: searchQuery.trim() || undefined,
        projectId: projectFilter || undefined,
        experimentId: experimentFilter || undefined,
        status: statusFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        sortBy,
        sortDir,
        page,
        pageSize: 15,
      });
      setItems(res.items);
      setTotal(res.pagination.total);
      setTotalPages(Math.max(1, res.pagination.totalPages));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('datasets.error.loadList'));
    } finally {
      setLoading(false);
    }
  }, [
    searchQuery,
    projectFilter,
    experimentFilter,
    statusFilter,
    dateFrom,
    dateTo,
    sortBy,
    sortDir,
    page,
    t,
  ]);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets, activeLab.id]);

  useEffect(() => {
    Promise.all([
      fetchProjects(),
      fetchExperiments({ pageSize: 50 }),
      fetchSamples({ pageSize: 50 }),
      fetchElnEntries({ pageSize: 50 }),
      listEquipmentUsageLogsApi(),
    ])
      .then(([pRes, eRes, sRes, elnRes, eqRes]) => {
        setProjects(pRes.projects);
        setExperiments(eRes.items);
        setSamples(sRes.items);
        setElnEntries(elnRes.items);
        setEquipmentLogs(eqRes.items);
      })
      .catch(() => undefined);
  }, [activeLab.id]);

  const loadObservations = useCallback(
    async (datasetId: string, pageNum = obsPage) => {
      setObsLoading(true);
      try {
        const res = await listDatasetObservationsApi(datasetId, {
          search: obsSearch.trim() || undefined,
          page: pageNum,
          pageSize: 30,
        });
        setObservations(res.items);
        setObsTotalPages(Math.max(1, res.pagination.totalPages));
        setEditedCells({});
        setCellErrors({});
      } catch (err) {
        setActionError(err instanceof Error ? err.message : t('datasets.error.loadObservations'));
      } finally {
        setObsLoading(false);
      }
    },
    [obsPage, obsSearch, t]
  );

  const openDetail = useCallback(
    async (datasetId: string) => {
      setActionMessage(null);
      setActionError(null);
      setValidationReport(null);
      try {
        const res = await getDatasetByIdApi(datasetId);
        setDetailDataset(res.dataset);
        setObsPage(1);
        await loadObservations(datasetId, 1);
        void listAnalysesApi({ datasetId, pageSize: 20 })
          .then((aRes) => setDatasetAnalyses(aRes.items))
          .catch(() => setDatasetAnalyses([]));
      } catch (err) {
        setActionError(err instanceof Error ? err.message : t('datasets.error.loadDetail'));
      }
    },
    [loadObservations, t]
  );

  useEffect(() => {
    if (initialDatasetId) {
      void openDetail(initialDatasetId);
      onClearInitialFilters?.();
    } else if (initialElnEntryId) {
      setCreateForm((prev) => ({
        ...prev,
        experimentId: initialExperimentId ?? prev.experimentId,
        elnEntryId: initialElnEntryId,
      }));
      setShowCreateModal(true);
      onClearInitialFilters?.();
    }
  }, [initialDatasetId, initialElnEntryId, initialExperimentId, onClearInitialFilters, openDetail]);

  useEffect(() => {
    if (!obsForm.experimentId) {
      setSelectedExpDetail(null);
      return;
    }
    fetchExperimentById(obsForm.experimentId)
      .then((res) => setSelectedExpDetail(res.experiment))
      .catch(() => setSelectedExpDetail(null));
  }, [obsForm.experimentId]);

  const handleCloseCreateModal = () => {
    setShowCreateModal(false);
    setPendingCreatedDataset(null);
    setCreateFieldDrafts([]);
    setCreateFieldError(null);
    setActionError(null);
  };

  const handleCreateDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    if (createFieldError) {
      setActionError(createFieldError);
      return;
    }
    try {
      let createdDataset = pendingCreatedDataset;
      if (!createdDataset) {
        const res = await createDatasetApi({
          datasetCode: createForm.datasetCode.trim(),
          title: createForm.title.trim(),
          description: createForm.description.trim() || null,
          projectId: createForm.projectId || null,
          experimentId: createForm.experimentId || null,
          elnEntryId: createForm.elnEntryId || null,
          datasetType: createForm.datasetType.trim(),
          tags: createForm.tagsText
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        });
        createdDataset = { id: res.dataset.id, code: res.dataset.datasetCode };
        setPendingCreatedDataset(createdDataset);
        await loadDatasets();
      }
      if (createFieldDrafts.length > 0) {
        try {
          await saveEntityFieldValuesApi('dataset', createdDataset.id, createFieldDrafts);
        } catch (fieldErr) {
          const msg =
            fieldErr instanceof Error
              ? fieldErr.message
              : t('datasets.error.customFieldsFallback');
          setActionError(
            t('datasets.error.createdButCustomFieldsFailed', {
              code: createdDataset.code,
              error: msg,
            })
          );
          return;
        }
      }
      setShowCreateModal(false);
      setPendingCreatedDataset(null);
      setCreateFieldDrafts([]);
      setCreateFieldError(null);
      setCreateForm({
        datasetCode: '',
        title: '',
        description: '',
        projectId: '',
        experimentId: '',
        elnEntryId: '',
        datasetType: 'morphometric',
        tagsText: '',
      });
      await openDetail(createdDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.createDataset'));
    }
  };

  const handleCreateVariable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailDataset) return;
    setActionError(null);
    try {
      await createDatasetVariableApi(detailDataset.id, {
        variableCode: varForm.variableCode.trim(),
        name: varForm.name.trim(),
        description: varForm.description.trim() || null,
        dataType: varForm.dataType,
        unit: varForm.unit.trim() || null,
        minValue: varForm.minValue ? Number(varForm.minValue) : null,
        maxValue: varForm.maxValue ? Number(varForm.maxValue) : null,
        allowedCategories:
          varForm.dataType === 'categorical'
            ? varForm.allowedCategoriesText
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : null,
        decimalPrecision:
          varForm.dataType === 'decimal' && varForm.decimalPrecision
            ? Number(varForm.decimalPrecision)
            : null,
        isRequired: varForm.isRequired,
        measurementMethod: varForm.measurementMethod.trim() || null,
        protocolReference: varForm.protocolReference.trim() || null,
      });
      setShowVarModal(false);
      setActionMessage(t('datasets.msg.variableAdded'));
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.createVariable'));
    }
  };

  const handleCreateDerivedVariable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailDataset) return;
    setActionError(null);
    try {
      const sourceCodes = derivedForm.sourceCodesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await createDerivedVariableApi(detailDataset.id, {
        variableCode: derivedForm.variableCode.trim(),
        name: derivedForm.name.trim(),
        unit: derivedForm.unit.trim() || null,
        formula: {
          operation: derivedForm.operation,
          sourceVariableCodes: sourceCodes,
          factor: derivedForm.operation === 'scale' ? Number(derivedForm.factor) : undefined,
          offset: derivedForm.operation === 'scale' ? Number(derivedForm.offset) : undefined,
          description: derivedForm.description.trim(),
        },
      });
      setShowDerivedModal(false);
      setActionMessage(
        t('datasets.msg.derivedVariableCreated', { count: res.computedCount })
      );
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t('datasets.error.createDerivedVariable')
      );
    }
  };

  const handleCreateObservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailDataset) return;
    setActionError(null);
    try {
      await createDatasetObservationApi(detailDataset.id, {
        observationCode: obsForm.observationCode.trim() || null,
        experimentId: obsForm.experimentId || detailDataset.experimentId || null,
        experimentGroupId: obsForm.experimentGroupId || null,
        experimentReplicateId: obsForm.experimentReplicateId || null,
        sampleId: obsForm.sampleId || null,
        equipmentUsageLogId: obsForm.equipmentUsageLogId || null,
        elnEntryId: obsForm.elnEntryId || null,
        notes: obsForm.notes.trim() || null,
      });
      setShowObsModal(false);
      setActionMessage(t('datasets.msg.observationAdded'));
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.createObservation'));
    }
  };

  const handleCellChange = (obsId: string, variable: DatasetVariableItem, rawVal: string) => {
    const key = `${obsId}:${variable.id}`;
    setEditedCells((prev) => ({ ...prev, [key]: rawVal }));
    // Client-side immediate validation feedback
    let errMsg = '';
    const trimmed = rawVal.trim();
    if (trimmed === '') {
      if (variable.isRequired) errMsg = t('datasets.cellError.required');
    } else if (variable.dataType === 'integer') {
      if (!/^-?\d+$/.test(trimmed)) errMsg = t('datasets.cellError.integer');
      else {
        const n = Number(trimmed);
        if (variable.minValue !== null && n < variable.minValue) {
          errMsg = t('datasets.cellError.min', { value: variable.minValue });
        }
        if (variable.maxValue !== null && n > variable.maxValue) {
          errMsg = t('datasets.cellError.max', { value: variable.maxValue });
        }
      }
    } else if (variable.dataType === 'decimal') {
      if (!/^-?\d+([.,]\d+)?$/.test(trimmed)) errMsg = t('datasets.cellError.number');
      else {
        const n = Number(trimmed.replace(',', '.'));
        if (variable.minValue !== null && n < variable.minValue) {
          errMsg = t('datasets.cellError.min', { value: variable.minValue });
        }
        if (variable.maxValue !== null && n > variable.maxValue) {
          errMsg = t('datasets.cellError.max', { value: variable.maxValue });
        }
      }
    } else if (variable.dataType === 'categorical' && variable.allowedCategories?.length) {
      if (!variable.allowedCategories.includes(trimmed)) {
        errMsg = t('datasets.cellError.invalidCategory');
      }
    }
    setCellErrors((prev) => {
      const next = { ...prev };
      if (errMsg) next[key] = errMsg;
      else delete next[key];
      return next;
    });
  };

  const handleBulkSaveCells = async () => {
    if (!detailDataset) return;
    const keys = Object.keys(editedCells);
    if (keys.length === 0) return;
    if (Object.keys(cellErrors).length > 0) {
      setActionError(t('datasets.error.fixCellValidation'));
      return;
    }
    setActionError(null);
    try {
      const entries = keys.map((k) => {
        const [observationId, variableId] = k.split(':') as [string, string];
        const val = editedCells[k]!.trim();
        return {
          observationId,
          variableId,
          value: val === '' ? null : val,
          isMissing: val === '',
        };
      });
      const res = await bulkUpsertDatasetMeasurementsApi(detailDataset.id, entries);
      setActionMessage(t('datasets.msg.measurementsSaved', { count: res.updatedCount }));
      await loadObservations(detailDataset.id, obsPage);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.saveMeasurements'));
    }
  };

  const handleValidate = async () => {
    if (!detailDataset) return;
    setActionError(null);
    try {
      const res = await validateDatasetApi(detailDataset.id);
      setValidationReport(res.report);
      setDetailTab('validation');
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.validate'));
    }
  };

  const handleFinalize = async () => {
    if (!detailDataset) return;
    setActionError(null);
    try {
      const res = await finalizeDatasetApi(detailDataset.id);
      setValidationReport(res.validation);
      setActionMessage(t('datasets.msg.finalized'));
      await openDetail(detailDataset.id);
      await loadDatasets();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.finalize'));
    }
  };

  const handleCreateRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailDataset) return;
    setActionError(null);
    try {
      const res = await createDatasetRevisionApi(detailDataset.id, revisionReason.trim());
      setShowRevisionModal(false);
      setRevisionReason('');
      setActionMessage(
        t('datasets.msg.revisionCreated', { code: res.dataset.datasetCode })
      );
      await loadDatasets();
      await openDetail(res.dataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.createRevision'));
    }
  };

  const handleArchive = async () => {
    if (!detailDataset) return;
    setActionError(null);
    try {
      await archiveDatasetApi(detailDataset.id);
      setActionMessage(t('datasets.msg.archived'));
      await openDetail(detailDataset.id);
      await loadDatasets();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.archive'));
    }
  };

  const handleCsvFileUpload = async (file: File) => {
    if (!detailDataset) return;
    const text = await file.text();
    setImportFileName(file.name);
    setImportCsvContent(text);
    setActionError(null);
    try {
      const res = await previewDatasetCsvImportApi(detailDataset.id, {
        fileName: file.name,
        csvContent: text,
      });
      setImportPreview(res.preview);
      setImportDelimiter(res.preview.detectedDelimiter);
      setImportDecimalSep(res.preview.detectedDecimalSeparator);
      // Auto-suggest mappings by matching header against variableCode or variable name
      const defaultMaps: CsvColumnMappingInput[] = res.preview.headers.map((h) => {
        const lower = h.toLowerCase();
        if (lower === 'observation_code' || lower === 'gozlem_kodu') {
          return { csvColumn: h, targetType: 'observationCode' };
        }
        if (lower === 'sample_code' || lower === 'numune_kodu') {
          return { csvColumn: h, targetType: 'sampleCode' };
        }
        if (lower === 'observed_at' || lower === 'tarih') {
          return { csvColumn: h, targetType: 'observedAt' };
        }
        const matchedVar = detailDataset.variables.find(
          (v) => v.variableCode.toLowerCase() === lower || v.name.toLowerCase() === lower
        );
        if (matchedVar) {
          return { csvColumn: h, targetType: 'variable', variableId: matchedVar.id };
        }
        return { csvColumn: h, targetType: 'ignore' };
      });
      setImportMappings(defaultMaps);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.csvPreview'));
    }
  };

  const handleRePreviewImport = async () => {
    if (!detailDataset || !importCsvContent) return;
    setActionError(null);
    try {
      const res = await previewDatasetCsvImportApi(detailDataset.id, {
        fileName: importFileName,
        csvContent: importCsvContent,
        delimiter: importDelimiter,
        decimalSeparator: importDecimalSep,
        mappings: importMappings,
      });
      setImportPreview(res.preview);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.csvPreviewUpdate'));
    }
  };

  const handleCommitImport = async () => {
    if (!detailDataset || !importCsvContent) return;
    setActionError(null);
    try {
      const res = await commitDatasetCsvImportApi(detailDataset.id, {
        fileName: importFileName,
        csvContent: importCsvContent,
        delimiter: importDelimiter,
        decimalSeparator: importDecimalSep,
        mappings: importMappings,
      });
      setShowImportModal(false);
      setImportPreview(null);
      setActionMessage(t('datasets.msg.csvImported', { count: res.importedObservations }));
      await openDetail(detailDataset.id);
      await loadDatasets();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('datasets.error.csvImport'));
    }
  };

  const isReadOnly =
    !canWrite ||
    detailDataset?.status === 'finalized' ||
    detailDataset?.status === 'archived';

  return (
    <section className="module-section datasets-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">
            {t('datasets.title')}
          </h2>
          <p className="section-subtitle">
            {t('datasets.subtitle')}
          </p>
        </div>
        {canWrite && (
          <div className="section-actions">
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="btn-primary"
            >
              {t('datasets.action.newDataset')}
            </button>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="filter-grid">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder={t('datasets.filter.searchPlaceholder')}
          className="ui-input filter-grid-search"
        />
        <select
          value={projectFilter}
          onChange={(e) => {
            setProjectFilter(e.target.value);
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">{t('datasets.filter.allProjects')}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} — {p.title}
            </option>
          ))}
        </select>
        <select
          value={experimentFilter}
          onChange={(e) => {
            setExperimentFilter(e.target.value);
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">{t('datasets.filter.allExperiments')}</option>
          {experiments.map((exp) => (
            <option key={exp.id} value={exp.id}>
              {exp.experimentCode} — {exp.title}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as DatasetStatus | '');
            setPage(1);
          }}
          className="ui-select"
        >
          <option value="">{t('datasets.filter.allStatuses')}</option>
          {(
            Object.entries(DATASET_STATUS_KEYS) as Array<[DatasetStatus, DatasetTranslationKey]>
          ).map(([k, key]) => (
            <option key={k} value={k}>
              {t(key)}
            </option>
          ))}
        </select>
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => {
            setDateFrom(e.target.value);
            setPage(1);
          }}
          className="ui-input"
          title={t('datasets.filter.dateFromTitle')}
        />
        <input
          type="date"
          value={dateTo}
          onChange={(e) => {
            setDateTo(e.target.value);
            setPage(1);
          }}
          className="ui-input"
          title={t('datasets.filter.dateToTitle')}
        />
      </div>

      {error && (
        <div className="error-banner">
          {error}
        </div>
      )}

      {/* Dataset List Table */}
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th
                className="sortable-th"
                onClick={() => {
                  setSortBy('datasetCode');
                  setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                }}
              >
                {t('datasets.table.code')}
              </th>
              <th
                className="sortable-th"
                onClick={() => {
                  setSortBy('title');
                  setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                }}
              >
                {t('datasets.table.name')}
              </th>
              <th>{t('datasets.table.experimentProject')}</th>
              <th>{t('datasets.table.typeSource')}</th>
              <th className="col-numeric">{t('datasets.table.variablesObservations')}</th>
              <th>{t('datasets.table.status')}</th>
              <th className="col-actions">{t('datasets.table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="text-center text-muted">
                  {t('datasets.loading')}
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={7} className="text-center text-muted">
                  {t('datasets.empty')}
                </td>
              </tr>
            ) : (
              items.map((ds) => (
                <tr key={ds.id}>
                  <td className="mono-code small-text">
                    <strong>{ds.datasetCode}</strong>
                    <div className="text-muted">
                      {t('datasets.revisionShort', { revision: ds.revisionNumber })}
                    </div>
                  </td>
                  <td className="datasets-cell-text">
                    <button
                      type="button"
                      onClick={() => {
                        setDetailTab('observations');
                        void openDetail(ds.id);
                      }}
                      className="link-button"
                    >
                      {ds.title}
                    </button>
                  </td>
                  <td className="small-text text-muted datasets-cell-text">
                    <div>{ds.experimentCode || t('datasets.standalone')}</div>
                    {ds.projectCode && <div className="mono-code">{ds.projectCode}</div>}
                  </td>
                  <td className="small-text text-muted">
                    <div>{ds.datasetType}</div>
                    <div>{t(DATA_SOURCE_KEYS[ds.dataSource])}</div>
                  </td>
                  <td className="small-text col-numeric">
                    {t('datasets.table.counts', {
                      variables: ds.variableCount,
                      observations: ds.observationCount,
                    })}
                  </td>
                  <td>
                    <span className={`badge ${DATASET_STATUS_COLORS[ds.status]}`}>
                      {t(DATASET_STATUS_KEYS[ds.status])}
                    </span>
                  </td>
                  <td className="col-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setDetailTab('overview');
                        void openDetail(ds.id);
                      }}
                      className="btn-secondary btn-sm"
                    >
                      {t('datasets.action.open')}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {total > 0 && totalPages > 1 && (
        <div className="pagination-bar">
          <span>{t('datasets.pagination.total', { total })}</span>
          <div className="pagination-controls">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="btn-secondary btn-sm"
            >
              {t('datasets.pagination.previous')}
            </button>
            <span>
              {t('datasets.pagination.pageOf', { page, total: totalPages })}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="btn-secondary btn-sm"
            >
              {t('datasets.pagination.next')}
            </button>
          </div>
        </div>
      )}

      {/* Dataset Detail Modal (Wide Observation Matrix Editor) */}
      {detailDataset && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-panel modal-panel-2xl modal-panel-padded">
            <div className="ui-toolbar-row datasets-modal-header">
              <div>
                <div className="modal-code-row">
                  <span className="mono-code small-text text-muted">
                    {t('datasets.detail.codeWithRev', {
                      code: detailDataset.datasetCode,
                      revision: detailDataset.revisionNumber,
                    })}
                  </span>
                  <span className={`badge ${DATASET_STATUS_COLORS[detailDataset.status]}`}>
                    {t(DATASET_STATUS_KEYS[detailDataset.status])}
                  </span>
                </div>
                <h3 className="datasets-modal-title">{detailDataset.title}</h3>
              </div>
              <div className="ui-action-row datasets-modal-actions">
                <select
                  value={exportDelimiter}
                  onChange={(e) => setExportDelimiter(e.target.value as ',' | ';')}
                  className="ui-select ui-select-sm datasets-select-auto"
                  title={t('datasets.export.delimiterTitle')}
                >
                  <option value=",">{t('datasets.export.delimiterComma')}</option>
                  <option value=";">{t('datasets.export.delimiterSemicolon')}</option>
                </select>
                <select
                  value={exportDecimalSep}
                  onChange={(e) => setExportDecimalSep(e.target.value as '.' | ',')}
                  className="ui-select ui-select-sm datasets-select-auto"
                  title={t('datasets.export.decimalTitle')}
                >
                  <option value=".">{t('datasets.export.decimalDot')}</option>
                  <option value=",">{t('datasets.export.decimalComma')}</option>
                </select>
                <a
                  href={getDatasetCsvExportUrl(detailDataset.id, 'csv', exportDelimiter, exportDecimalSep)}
                  className="btn-secondary btn-sm"
                >
                  {t('datasets.action.downloadCsv')}
                </a>
                <a
                  href={getDatasetCsvExportUrl(detailDataset.id, 'dictionary', exportDelimiter)}
                  className="btn-secondary btn-sm"
                >
                  {t('datasets.action.downloadDictionary')}
                </a>
                {!isReadOnly && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowImportModal(true)}
                      className="ui-btn-info"
                    >
                      {t('datasets.action.importCsv')}
                    </button>
                    <button
                      type="button"
                      data-testid="dataset-open-parser-btn"
                      onClick={() => setShowInstrumentParserDrawer(true)}
                      className="btn-secondary btn-sm"
                    >
                      {t('datasets.action.parseInstrument')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleValidate()}
                      className="ui-btn-warning"
                    >
                      {t('datasets.action.validate')}
                    </button>
                    {canFinalize && (
                      <button
                        type="button"
                        onClick={() => void handleFinalize()}
                        className="btn-primary btn-sm"
                      >
                        {t('datasets.action.finalize')}
                      </button>
                    )}
                  </>
                )}
                {canWrite &&
                  (detailDataset.status === 'finalized' || detailDataset.status === 'archived') && (
                    <button
                      type="button"
                      onClick={() => setShowRevisionModal(true)}
                      className="ui-btn-indigo"
                    >
                      {t('datasets.action.createRevision')}
                    </button>
                  )}
                {canWrite && detailDataset.status === 'draft' && (
                  <button
                    type="button"
                    className="secondary-btn"
                    data-testid="dataset-edit-btn"
                    onClick={() => {
                      setEditDatasetForm({
                        title: detailDataset.title,
                        description: detailDataset.description ?? '',
                      });
                      setEditDatasetOpen(true);
                    }}
                  >
                    {t('adminCrud.actions.edit')}
                  </button>
                )}
                {isLabAdmin &&
                  (detailDataset.status === 'finalized' || detailDataset.status === 'archived') && (
                    <button
                      type="button"
                      className="secondary-btn"
                      data-testid="dataset-reopen-btn"
                      onClick={() => {
                        setActionError(null);
                        void reopenDatasetApi(detailDataset.id)
                          .then(async () => {
                            setActionMessage(t('adminCrud.feedback.reopened', { label: detailDataset.datasetCode }));
                            await openDetail(detailDataset.id);
                            await loadDatasets();
                          })
                          .catch((err) => setActionError(err instanceof Error ? err.message : t('api.error.requestFailed')));
                      }}
                    >
                      {t('adminCrud.actions.reopenDraft')}
                    </button>
                  )}
                {canFinalize &&
                  detailDataset.status !== 'finalized' &&
                  detailDataset.status !== 'archived' && (
                    <button
                      type="button"
                      onClick={() => void handleArchive()}
                      className="ui-btn-danger-outline"
                    >
                      {t('datasets.action.archive')}
                    </button>
                  )}
                {isLabAdmin && (
                  <button
                    type="button"
                    className="ui-btn-danger"
                    data-testid="dataset-delete-btn"
                    onClick={() => setDeleteDatasetOpen(true)}
                  >
                    {t('adminCrud.actions.delete')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailDataset(null)}
                  className="btn-secondary btn-sm"
                >
                  {t('datasets.action.close')}
                </button>
              </div>
            </div>

            {actionMessage && (
              <div className="alert-success small-text">
                {actionMessage}
              </div>
            )}
            {actionError && (
              <div className="alert-error small-text">
                {actionError}
              </div>
            )}

            {/* 6 Detail Tabs */}
            <div className="tab-row">
              {(
                [
                  ['overview', t('datasets.tab.overview')],
                  [
                    'observations',
                    t('datasets.tab.observations', { count: detailDataset.observationCount }),
                  ],
                  [
                    'variables',
                    t('datasets.tab.variables', { count: detailDataset.variables.length }),
                  ],
                  ['validation', t('datasets.tab.validation')],
                  [
                    'imports',
                    t('datasets.tab.imports', { count: detailDataset.importBatches.length }),
                  ],
                  [
                    'revisions',
                    t('datasets.tab.revisions', { count: detailDataset.revisions.length }),
                  ],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setDetailTab(tabKey)}
                  className={`tab-btn ${detailTab === tabKey ? 'active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {detailTab === 'overview' && (
              <div className="ui-detail-grid-2">
                <div className="ui-subcard">
                  <h4>{t('datasets.overview.infoTitle')}</h4>
                  <p><span className="text-muted">{t('datasets.overview.type')}</span> {detailDataset.datasetType}</p>
                  <p><span className="text-muted">{t('datasets.overview.source')}</span> {t(DATA_SOURCE_KEYS[detailDataset.dataSource])}</p>
                  <p><span className="text-muted">{t('datasets.overview.createdBy')}</span> {detailDataset.createdByName}</p>
                  <p><span className="text-muted">{t('datasets.overview.createdAt')}</span> {formatDateTime(detailDataset.createdAt)}</p>
                  <p><span className="text-muted">{t('datasets.overview.finalizedBy')}</span> {detailDataset.finalizedByName || '—'}</p>
                  <p><span className="text-muted">{t('datasets.overview.description')}</span> {detailDataset.description || '—'}</p>
                  {detailDataset.revisionReason && (
                    <p><span className="text-muted">{t('datasets.overview.revisionReason')}</span> {detailDataset.revisionReason}</p>
                  )}
                </div>
                <div className="ui-detail-span-full">
                  <TypedFieldsForm
                    entityType="dataset"
                    entityId={detailDataset.id}
                    canEdit={activeLab.role !== 'viewer'}
                  />
                </div>
                <div className="ui-subcard">
                  <h4>{t('datasets.overview.linksTitle')}</h4>
                  <p><span className="text-muted">{t('datasets.overview.project')}</span> {detailDataset.projectCode || '—'}</p>
                  <p>
                    <span className="text-muted">{t('datasets.overview.experiment')}</span>{' '}
                    {detailDataset.experimentId ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDetailDataset(null);
                          onNavigateToExperiment?.(detailDataset.experimentId!);
                        }}
                        className="link-button"
                      >
                        {detailDataset.experimentCode} — {detailDataset.experimentTitle}
                      </button>
                    ) : (
                      t('datasets.standalone')
                    )}
                  </p>
                  <p>
                    <span className="text-muted">{t('datasets.overview.elnEntry')}</span>{' '}
                    {detailDataset.elnEntryId && detailDataset.experimentId ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDetailDataset(null);
                          onNavigateToEln?.(detailDataset.experimentId!, detailDataset.elnEntryId!);
                        }}
                        className="link-button link-button-info"
                      >
                        {detailDataset.elnEntryCode}
                      </button>
                    ) : (
                      detailDataset.elnEntryCode || '—'
                    )}
                  </p>
                  <p><span className="text-muted">{t('datasets.overview.tags')}</span> {detailDataset.tags.join(', ') || '—'}</p>
                  <div className="eln-detail-block">
                    <div className="ui-toolbar-row">
                      <strong>
                        {t('datasets.overview.analysesHeading', { count: datasetAnalyses.length })}
                      </strong>
                      {onCreateAnalysisFromDataset && (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => {
                            const dsId = detailDataset.id;
                            setDetailDataset(null);
                            onCreateAnalysisFromDataset(dsId);
                          }}
                        >
                          {t('datasets.overview.openDataSummary')}
                        </button>
                      )}
                    </div>
                    {datasetAnalyses.length === 0 ? (
                      <p className="text-muted small-text">{t('datasets.overview.noArchivedAnalyses')}</p>
                    ) : (
                      <ul className="eln-steps-list">
                        {datasetAnalyses.map((an) => (
                          <li key={an.id} className="small-text">
                            {onNavigateToAnalysis ? (
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => {
                                  setDetailDataset(null);
                                  onNavigateToAnalysis(an.id);
                                }}
                              >
                                {an.analysisCode} — {an.title}
                              </button>
                            ) : (
                              `${an.analysisCode} — ${an.title}`
                            )}{' '}
                            ({an.status})
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}

            {detailTab === 'observations' && (
              <div className="section-stack datasets-tab-body">
                <div className="ui-toolbar-row">
                  <div className="ui-action-row">
                    <input
                      type="text"
                      value={obsSearch}
                      onChange={(e) => setObsSearch(e.target.value)}
                      placeholder={t('datasets.observations.searchPlaceholder')}
                      className="ui-input ui-input-sm datasets-obs-search"
                    />
                    <button
                      type="button"
                      onClick={() => void loadObservations(detailDataset.id, 1)}
                      className="btn-secondary btn-sm"
                    >
                      {t('datasets.action.search')}
                    </button>
                  </div>
                  <div className="ui-action-row">
                    {!isReadOnly && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowObsModal(true)}
                          className="ui-btn-neutral"
                        >
                          {t('datasets.observations.addRow')}
                        </button>
                        {Object.keys(editedCells).length > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleBulkSaveCells()}
                            className="btn-primary btn-sm"
                          >
                            {t('datasets.observations.saveChanges', {
                              count: Object.keys(editedCells).length,
                            })}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="table-wrap">
                  <table className="data-table small-text">
                    <thead>
                      <tr>
                        <th>{t('datasets.observations.col.observation')}</th>
                        <th>{t('datasets.observations.col.groupReplicate')}</th>
                        <th>{t('datasets.observations.col.sample')}</th>
                        <th>{t('datasets.observations.col.equipment')}</th>
                        {detailDataset.variables.map((v) => (
                          <th key={v.id}>
                            {v.name} {v.unit ? `(${v.unit})` : ''}
                            {v.isDerived && (
                              <span className="eln-inline-badge">
                                {t('datasets.observations.derivedBadge')}
                              </span>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {obsLoading ? (
                        <tr>
                          <td colSpan={4 + detailDataset.variables.length} className="text-center text-muted">
                            {t('datasets.loading')}
                          </td>
                        </tr>
                      ) : observations.length === 0 ? (
                        <tr>
                          <td colSpan={4 + detailDataset.variables.length} className="text-center text-muted">
                            {t('datasets.observations.empty')}
                          </td>
                        </tr>
                      ) : (
                        observations.map((obs) => (
                          <tr key={obs.id}>
                            <td className="mono-code">
                              {obs.observationCode || obs.id.slice(0, 8)}
                              <div className="text-muted">
                                {formatDateTime(obs.observedAt)}
                              </div>
                            </td>
                            <td>
                              {obs.experimentGroupName || '—'}
                              {obs.replicateNumber
                                ? t('datasets.observations.replicateShort', {
                                    number: obs.replicateNumber,
                                  })
                                : ''}
                            </td>
                            <td>
                              {obs.sampleId ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDetailDataset(null);
                                    onNavigateToSample?.(obs.sampleId!);
                                  }}
                                  className="link-button"
                                >
                                  {obs.sampleCode}
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="mono-code">{obs.equipmentCode || '—'}</td>
                            {detailDataset.variables.map((v) => {
                              const key = `${obs.id}:${v.id}`;
                              const meas = obs.measurements.find((m) => m.variableId === v.id);
                              const currentVal =
                                key in editedCells
                                  ? editedCells[key]!
                                  : getMeasurementDisplayValue(meas, v);
                              const cellErr = cellErrors[key];
                              return (
                                <td key={v.id}>
                                  <input
                                    type="text"
                                    disabled={isReadOnly || v.isDerived}
                                    value={currentVal}
                                    placeholder={
                                      meas?.isMissing
                                        ? t('datasets.observations.missingPlaceholder')
                                        : ''
                                    }
                                    onChange={(e) => handleCellChange(obs.id, v, e.target.value)}
                                    className={`ui-cell-input ${cellErr ? 'ui-cell-input-error' : ''}`}
                                  />
                                  {cellErr && (
                                    <div className="ui-cell-error">{cellErr}</div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="pagination-bar">
                  <span>{t('datasets.observations.missingHint')}</span>
                  {obsTotalPages > 1 && (
                    <div className="pagination-controls">
                      <button
                        type="button"
                        disabled={obsPage <= 1}
                        onClick={() => {
                          const next = Math.max(1, obsPage - 1);
                          setObsPage(next);
                          void loadObservations(detailDataset.id, next);
                        }}
                        className="btn-secondary btn-sm"
                      >
                        {t('datasets.pagination.previous')}
                      </button>
                      <span>
                        {t('datasets.pagination.pageOf', { page: obsPage, total: obsTotalPages })}
                      </span>
                      <button
                        type="button"
                        disabled={obsPage >= obsTotalPages}
                        onClick={() => {
                          const next = Math.min(obsTotalPages, obsPage + 1);
                          setObsPage(next);
                          void loadObservations(detailDataset.id, next);
                        }}
                        className="btn-secondary btn-sm"
                      >
                        {t('datasets.pagination.next')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {detailTab === 'variables' && (
              <div className="section-stack datasets-tab-body">
                {!isReadOnly && (
                  <div className="ui-action-row">
                    <button
                      type="button"
                      onClick={() => setShowVarModal(true)}
                      className="btn-primary btn-sm"
                    >
                      {t('datasets.variables.define')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDerivedModal(true)}
                      className="ui-btn-indigo"
                    >
                      {t('datasets.variables.computeDerived')}
                    </button>
                  </div>
                )}
                <div className="table-wrap">
                  <table className="data-table small-text">
                    <thead>
                      <tr>
                        <th>{t('datasets.table.code')}</th>
                        <th>{t('datasets.variables.col.name')}</th>
                        <th>{t('datasets.variables.col.typeUnit')}</th>
                        <th>{t('datasets.variables.col.rangeCategories')}</th>
                        <th>{t('datasets.variables.col.required')}</th>
                        <th>{t('datasets.variables.col.methodDerivation')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailDataset.variables.map((v) => (
                        <tr key={v.id}>
                          <td className="mono-code">{v.variableCode}</td>
                          <td><strong>{v.name}</strong></td>
                          <td>
                            {t(DATA_TYPE_KEYS[v.dataType])} {v.unit ? `(${v.unit})` : ''}
                          </td>
                          <td>
                            {v.allowedCategories?.length
                              ? v.allowedCategories.join(', ')
                              : v.minValue !== null || v.maxValue !== null
                                ? `${v.minValue ?? '-∞'} .. ${v.maxValue ?? '+∞'}`
                                : '—'}
                          </td>
                          <td>{v.isRequired ? t('datasets.common.yes') : t('datasets.common.no')}</td>
                          <td>
                            {v.isDerived && v.derivationFormula
                              ? t('datasets.variables.derivedFormat', {
                                  operation: v.derivationFormula.operation,
                                  description: v.derivationFormula.description,
                                })
                              : v.measurementMethod || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {detailTab === 'validation' && (
              <div className="ui-list-stack small-text datasets-tab-body">
                {!validationReport ? (
                  <p className="text-muted">
                    {t('datasets.validation.emptyPrompt')}
                  </p>
                ) : (
                  <>
                    <div
                      className={validationReport.isValid ? 'alert-success' : 'alert-error'}
                    >
                      {validationReport.isValid
                        ? t('datasets.validation.passed')
                        : t('datasets.validation.failedSummary', {
                            errors: validationReport.errorCount,
                            warnings: validationReport.warningCount,
                          })}
                    </div>
                    {validationReport.errors.length > 0 && (
                      <div className="ui-list-stack">
                        <h4 className="text-danger">
                          {t('datasets.validation.errorsHeading', {
                            count: validationReport.errors.length,
                          })}
                        </h4>
                        {validationReport.errors.map((err, idx) => (
                          <div key={idx} className="alert-error">
                            <strong>[{err.code}]</strong> {err.message}
                            {err.observationCode &&
                              t('datasets.validation.observationRef', {
                                code: err.observationCode,
                              })}
                          </div>
                        ))}
                      </div>
                    )}
                    {validationReport.warnings.length > 0 && (
                      <div className="ui-list-stack">
                        <h4 className="text-warning">
                          {t('datasets.validation.warningsHeading', {
                            count: validationReport.warnings.length,
                          })}
                        </h4>
                        {validationReport.warnings.map((w, idx) => (
                          <div key={idx} className="alert-warning">
                            <strong>[{w.code}]</strong> {w.message}
                            {w.observationCode &&
                              t('datasets.validation.observationRef', {
                                code: w.observationCode,
                              })}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {detailTab === 'imports' && (
              <div className="ui-list-stack small-text datasets-tab-body">
                {detailDataset.importBatches.length === 0 ? (
                  <p className="text-muted">{t('datasets.imports.empty')}</p>
                ) : (
                  detailDataset.importBatches.map((b) => (
                    <div key={b.id} className="ui-list-row">
                      <div>
                        <strong>{b.fileName}</strong> — {b.status}
                        <div className="text-muted">
                          {t('datasets.imports.rowCounts', {
                            total: b.totalRows,
                            success: b.successRows,
                            errors: b.errorRows,
                          })}
                        </div>
                      </div>
                      <div className="text-right text-muted">
                        <div>{b.importedByName}</div>
                        <div>{formatDateTime(b.createdAt)}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {detailTab === 'revisions' && (
              <div className="ui-list-stack small-text datasets-tab-body">
                {detailDataset.revisions.length === 0 ? (
                  <p className="text-muted">{t('datasets.revisions.empty')}</p>
                ) : (
                  detailDataset.revisions.map((r) => (
                    <div key={r.id} className="ui-list-row">
                      <div>
                        <button
                          type="button"
                          onClick={() => void openDetail(r.newDatasetId)}
                          className="link-button"
                        >
                          {t('datasets.revisions.itemLabel', {
                            number: r.revisionNumber,
                            code: r.newDatasetCode,
                          })}
                        </button>
                        <div>{t('datasets.revisions.reason', { reason: r.reason })}</div>
                      </div>
                      <div className="text-right text-muted">
                        <div>{r.createdByName}</div>
                        <div>{formatDateTime(r.createdAt)}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create Dataset Drawer */}
      {showCreateModal && (
        <Drawer
          open
          onClose={handleCloseCreateModal}
          size="lg"
          title={t('datasets.createModal.title')}
        >
          <form onSubmit={handleCreateDataset} className="drawer-form-stack">
            {actionError && <div className="error-banner" role="alert">{actionError}</div>}
            <div className="ui-form-grid-2">
              <input
                required
                placeholder={t('datasets.createModal.codePlaceholder')}
                value={createForm.datasetCode}
                onChange={(e) => setCreateForm({ ...createForm, datasetCode: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder={t('datasets.createModal.typePlaceholder')}
                value={createForm.datasetType}
                onChange={(e) => setCreateForm({ ...createForm, datasetType: e.target.value })}
                className="ui-input"
              />
            </div>
            <input
              required
              placeholder={t('datasets.createModal.titlePlaceholder')}
              value={createForm.title}
              onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
              className="ui-input"
            />
            <select
              value={createForm.projectId}
              onChange={(e) => setCreateForm({ ...createForm, projectId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('datasets.createModal.projectOptional')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
            <select
              value={createForm.experimentId}
              onChange={(e) => setCreateForm({ ...createForm, experimentId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('datasets.createModal.experimentOptional')}</option>
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.experimentCode} — {exp.title}
                </option>
              ))}
            </select>
            <select
              value={createForm.elnEntryId}
              onChange={(e) => setCreateForm({ ...createForm, elnEntryId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('datasets.createModal.elnOptional')}</option>
              {elnEntries.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.entryCode} — {entry.title}
                </option>
              ))}
            </select>
            <textarea
              rows={2}
              placeholder={t('datasets.createModal.descriptionPlaceholder')}
              value={createForm.description}
              onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
              className="ui-textarea"
            />
            <TypedFieldsForm
              entityType="dataset"
              entityId={null}
              canEdit={activeLab.role !== 'viewer'}
              hideSubmitButton
              onDraftValuesChange={(values, err) => {
                setCreateFieldDrafts(values);
                setCreateFieldError(err);
              }}
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={handleCloseCreateModal} className="btn-secondary">
                {t('datasets.action.cancel')}
              </button>
              <button type="submit" className="btn-primary">
                {pendingCreatedDataset
                  ? t('datasets.createModal.retryCustomFields')
                  : t('datasets.action.create')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Create Variable Drawer */}
      {showVarModal && detailDataset && (
        <Drawer
          open
          onClose={() => setShowVarModal(false)}
          size="md"
          title={t('datasets.varModal.title')}
          subtitle={`${detailDataset.datasetCode} — ${detailDataset.title}`}
        >
          <form onSubmit={handleCreateVariable} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <input
                required
                placeholder={t('datasets.varModal.codePlaceholder')}
                value={varForm.variableCode}
                onChange={(e) => setVarForm({ ...varForm, variableCode: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder={t('datasets.varModal.namePlaceholder')}
                value={varForm.name}
                onChange={(e) => setVarForm({ ...varForm, name: e.target.value })}
                className="ui-input"
              />
              <select
                value={varForm.dataType}
                onChange={(e) => setVarForm({ ...varForm, dataType: e.target.value as VariableDataType })}
                className="ui-select"
              >
                {(
                  Object.entries(DATA_TYPE_KEYS) as Array<[VariableDataType, DatasetTranslationKey]>
                ).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
              <input
                placeholder={t('datasets.varModal.unitPlaceholder')}
                value={varForm.unit}
                onChange={(e) => setVarForm({ ...varForm, unit: e.target.value })}
                className="ui-input"
              />
              {(varForm.dataType === 'integer' || varForm.dataType === 'decimal') && (
                <>
                  <input
                    type="number"
                    step="any"
                    placeholder={t('datasets.varModal.minPlaceholder')}
                    value={varForm.minValue}
                    onChange={(e) => setVarForm({ ...varForm, minValue: e.target.value })}
                    className="ui-input"
                  />
                  <input
                    type="number"
                    step="any"
                    placeholder={t('datasets.varModal.maxPlaceholder')}
                    value={varForm.maxValue}
                    onChange={(e) => setVarForm({ ...varForm, maxValue: e.target.value })}
                    className="ui-input"
                  />
                </>
              )}
            </div>
            {varForm.dataType === 'categorical' && (
              <input
                placeholder={t('datasets.varModal.categoriesPlaceholder')}
                value={varForm.allowedCategoriesText}
                onChange={(e) => setVarForm({ ...varForm, allowedCategoriesText: e.target.value })}
                className="ui-input"
              />
            )}
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={varForm.isRequired}
                onChange={(e) => setVarForm({ ...varForm, isRequired: e.target.checked })}
              />
              {t('datasets.varModal.isRequired')}
            </label>
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowVarModal(false)} className="btn-secondary">
                {t('datasets.action.cancel')}
              </button>
              <button type="submit" className="btn-primary">
                {t('datasets.action.add')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Derived Variable Drawer */}
      {showDerivedModal && detailDataset && (
        <Drawer
          open
          onClose={() => setShowDerivedModal(false)}
          size="md"
          title={t('datasets.derivedModal.title')}
          subtitle={`${detailDataset.datasetCode} — ${detailDataset.title}`}
        >
          <form onSubmit={handleCreateDerivedVariable} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <input
                required
                placeholder={t('datasets.derivedModal.codePlaceholder')}
                value={derivedForm.variableCode}
                onChange={(e) => setDerivedForm({ ...derivedForm, variableCode: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder={t('datasets.varModal.namePlaceholder')}
                value={derivedForm.name}
                onChange={(e) => setDerivedForm({ ...derivedForm, name: e.target.value })}
                className="ui-input"
              />
              <select
                value={derivedForm.operation}
                onChange={(e) => setDerivedForm({ ...derivedForm, operation: e.target.value as DerivedOperation })}
                className="ui-select"
              >
                {(
                  Object.entries(DERIVED_OPERATION_KEYS) as Array<
                    [DerivedOperation, DatasetTranslationKey]
                  >
                ).map(([k, key]) => (
                  <option key={k} value={k}>
                    {t(key)}
                  </option>
                ))}
              </select>
              <input
                placeholder={t('datasets.derivedModal.unitPlaceholder')}
                value={derivedForm.unit}
                onChange={(e) => setDerivedForm({ ...derivedForm, unit: e.target.value })}
                className="ui-input"
              />
            </div>
            <input
              required
              placeholder={t('datasets.derivedModal.sourcesPlaceholder')}
              value={derivedForm.sourceCodesText}
              onChange={(e) => setDerivedForm({ ...derivedForm, sourceCodesText: e.target.value })}
              className="ui-input"
            />
            <input
              required
              placeholder={t('datasets.derivedModal.descriptionPlaceholder')}
              value={derivedForm.description}
              onChange={(e) => setDerivedForm({ ...derivedForm, description: e.target.value })}
              className="ui-input"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowDerivedModal(false)} className="btn-secondary">
                {t('datasets.action.cancel')}
              </button>
              <button type="submit" className="ui-btn-indigo">
                {t('datasets.derivedModal.submit')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Create Observation Drawer */}
      {showObsModal && detailDataset && (
        <Drawer
          open
          onClose={() => setShowObsModal(false)}
          size="md"
          title={t('datasets.obsModal.title')}
          subtitle={`${detailDataset.datasetCode} — ${detailDataset.title}`}
        >
          <form onSubmit={handleCreateObservation} className="drawer-form-stack">
            <input
              placeholder={t('datasets.obsModal.codePlaceholder')}
              value={obsForm.observationCode}
              onChange={(e) => setObsForm({ ...obsForm, observationCode: e.target.value })}
              className="ui-input"
            />
            <select
              value={obsForm.experimentId || detailDataset.experimentId || ''}
              onChange={(e) => setObsForm({ ...obsForm, experimentId: e.target.value, experimentGroupId: '', experimentReplicateId: '' })}
              className="ui-select"
            >
              <option value="">{t('datasets.obsModal.experimentOptional')}</option>
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.experimentCode} — {exp.title}
                </option>
              ))}
            </select>
            {selectedExpDetail && (
              <div className="ui-form-grid-2">
                <select
                  value={obsForm.experimentGroupId}
                  onChange={(e) => setObsForm({ ...obsForm, experimentGroupId: e.target.value })}
                  className="ui-select ui-select-sm"
                >
                  <option value="">{t('datasets.obsModal.experimentGroup')}</option>
                  {selectedExpDetail.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <select
                  value={obsForm.experimentReplicateId}
                  onChange={(e) => setObsForm({ ...obsForm, experimentReplicateId: e.target.value })}
                  className="ui-select ui-select-sm"
                >
                  <option value="">{t('datasets.obsModal.replicate')}</option>
                  {selectedExpDetail.replicates.map((r) => (
                    <option key={r.id} value={r.id}>
                      {t('datasets.obsModal.replicateOption', { number: r.replicateNumber })}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <select
              value={obsForm.sampleId}
              onChange={(e) => setObsForm({ ...obsForm, sampleId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('datasets.obsModal.sampleOptional')}</option>
              {samples.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.sampleCode} — {s.name}
                </option>
              ))}
            </select>
            <select
              value={obsForm.equipmentUsageLogId}
              onChange={(e) => setObsForm({ ...obsForm, equipmentUsageLogId: e.target.value })}
              className="ui-select"
            >
              <option value="">{t('datasets.obsModal.equipmentLogOptional')}</option>
              {equipmentLogs.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.equipmentCode} — {u.purpose}
                </option>
              ))}
            </select>
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowObsModal(false)} className="btn-secondary">
                {t('datasets.action.cancel')}
              </button>
              <button type="submit" className="btn-primary">
                {t('datasets.action.add')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* Create Revision Drawer */}
      {showRevisionModal && detailDataset && (
        <Drawer
          open
          onClose={() => setShowRevisionModal(false)}
          size="md"
          title={t('datasets.revisionModal.title')}
          subtitle={t('datasets.detail.codeWithRev', {
            code: detailDataset.datasetCode,
            revision: detailDataset.revisionNumber,
          })}
        >
          <form onSubmit={handleCreateRevision} className="drawer-form-stack">
            <p className="small-text text-muted">
              {t('datasets.revisionModal.description')}
            </p>
            <textarea
              required
              rows={3}
              placeholder={t('datasets.revisionModal.reasonPlaceholder')}
              value={revisionReason}
              onChange={(e) => setRevisionReason(e.target.value)}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowRevisionModal(false)} className="btn-secondary">
                {t('datasets.action.cancel')}
              </button>
              <button type="submit" className="ui-btn-indigo">
                {t('datasets.revisionModal.submit')}
              </button>
            </div>
          </form>
        </Drawer>
      )}

      {/* CSV Import Wizard Drawer */}
      {showImportModal && detailDataset && (
        <Drawer
          open
          onClose={() => setShowImportModal(false)}
          size="lg"
          title={t('datasets.importModal.title', { code: detailDataset.datasetCode })}
        >
          <div className="drawer-form-stack">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleCsvFileUpload(file);
              }}
              className="ui-input ui-input-sm"
            />
            {importPreview && (
              <div className="ui-list-stack small-text">
                <div className="ui-list-row datasets-import-options">
                  <label className="datasets-import-label">
                    {t('datasets.importModal.delimiterLabel')}
                    <select
                      value={importDelimiter}
                      onChange={(e) => setImportDelimiter(e.target.value as ',' | ';')}
                      className="ui-select ui-select-sm datasets-import-select"
                    >
                      <option value=",">{t('datasets.importModal.comma')}</option>
                      <option value=";">{t('datasets.importModal.semicolon')}</option>
                    </select>
                  </label>
                  <label className="datasets-import-label">
                    {t('datasets.importModal.decimalLabel')}
                    <select
                      value={importDecimalSep}
                      onChange={(e) => setImportDecimalSep(e.target.value as '.' | ',')}
                      className="ui-select ui-select-sm datasets-import-select"
                    >
                      <option value=".">{t('datasets.importModal.period')}</option>
                      <option value=",">{t('datasets.importModal.comma')}</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleRePreviewImport()}
                    className="btn-secondary btn-sm"
                  >
                    {t('datasets.importModal.refreshPreview')}
                  </button>
                </div>

                <div className="ui-list-stack">
                  <strong>{t('datasets.importModal.columnMapping')}</strong>
                  {importMappings.map((m, idx) => (
                    <div key={m.csvColumn} className="ui-action-row">
                      <span className="mono-code datasets-import-col-label">
                        {m.csvColumn}
                      </span>
                      <select
                        value={
                          m.targetType === 'variable' && m.variableId
                            ? `var:${m.variableId}`
                            : m.targetType
                        }
                        onChange={(e) => {
                          const v = e.target.value;
                          setImportMappings((prev) =>
                            prev.map((item, i) => {
                              if (i !== idx) return item;
                              if (v.startsWith('var:')) {
                                return { csvColumn: item.csvColumn, targetType: 'variable', variableId: v.slice(4) };
                              }
                              return { csvColumn: item.csvColumn, targetType: v as CsvColumnMappingInput['targetType'] };
                            })
                          );
                        }}
                        className="ui-select ui-select-sm datasets-select-auto"
                      >
                        <option value="ignore">{t('datasets.importModal.map.ignore')}</option>
                        <option value="observationCode">
                          {t('datasets.importModal.map.observationCode')}
                        </option>
                        <option value="sampleCode">
                          {t('datasets.importModal.map.sampleCode')}
                        </option>
                        <option value="observedAt">
                          {t('datasets.importModal.map.observedAt')}
                        </option>
                        <option value="notes">{t('datasets.importModal.map.notes')}</option>
                        {detailDataset.variables.map((v) => (
                          <option key={v.id} value={`var:${v.id}`}>
                            {t('datasets.importModal.map.variable', {
                              name: v.name,
                              code: v.variableCode,
                            })}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <div className="ui-list-row">
                  <span>
                    {t('datasets.importModal.totalRows')} <strong>{importPreview.totalRows}</strong> |{' '}
                    {t('datasets.importModal.validRows')}{' '}
                    <strong className="text-success">{importPreview.validRows}</strong> |{' '}
                    {t('datasets.importModal.errorRows')}{' '}
                    <strong className="text-danger">{importPreview.errorRows}</strong>
                  </span>
                </div>

                {importPreview.errors.length > 0 && (
                  <div className="alert-error datasets-import-errors">
                    {importPreview.errors.map((err, i) => (
                      <div key={i}>
                        {t('datasets.importModal.rowError', {
                          row: err.rowNumber,
                          column: err.columnName ?? '—',
                          message: err.errorMessage,
                        })}
                      </div>
                    ))}
                  </div>
                )}

                <div className="ui-action-row-end">
                  <button
                    type="button"
                    disabled={importPreview.errorRows > 0}
                    onClick={() => void handleCommitImport()}
                    className="btn-primary"
                  >
                    {t('datasets.importModal.commit')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </Drawer>
      )}

      {detailDataset && (
        <InstrumentParserDrawer
          open={showInstrumentParserDrawer}
          onClose={() => setShowInstrumentParserDrawer(false)}
          targetType="dataset"
          targetId={detailDataset.id}
          targetLabel={t('datasets.parser.targetLabel', {
            code: detailDataset.datasetCode,
            title: detailDataset.title,
          })}
          onImported={async (res) => {
            setActionMessage(
              t('datasets.msg.instrumentImported', { count: res.importedRowCount })
            );
            await openDetail(detailDataset.id);
            await loadDatasets();
          }}
        />
      )}
      <Drawer
        open={editDatasetOpen && Boolean(detailDataset)}
        onClose={() => setEditDatasetOpen(false)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setEditDatasetOpen(false)}
              disabled={editDatasetSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="dataset-edit-save-btn"
              disabled={editDatasetSaving || !detailDataset || !editDatasetForm.title.trim()}
              onClick={async () => {
                if (!detailDataset) return;
                setEditDatasetSaving(true);
                setActionError(null);
                try {
                  await updateDatasetApi(detailDataset.id, {
                    title: editDatasetForm.title.trim(),
                    description: editDatasetForm.description.trim() || null,
                  });
                  setActionMessage(t('adminCrud.feedback.updated', { label: detailDataset.datasetCode }));
                  setEditDatasetOpen(false);
                  await openDetail(detailDataset.id);
                  await loadDatasets();
                } catch (err) {
                  setActionError(err instanceof Error ? err.message : t('api.error.requestFailed'));
                } finally {
                  setEditDatasetSaving(false);
                }
              }}
            >
              {editDatasetSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        <div className="phase2-drawer-body">
          <label className="field-label">
            <span>{t('adminCrud.fields.title')}</span>
            <input
              type="text"
              className="ui-input"
              value={editDatasetForm.title}
              onChange={(e) => setEditDatasetForm((prev) => ({ ...prev, title: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.description')}</span>
            <textarea
              className="ui-textarea"
              rows={3}
              value={editDatasetForm.description}
              onChange={(e) => setEditDatasetForm((prev) => ({ ...prev, description: e.target.value }))}
            />
          </label>
        </div>
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={deleteDatasetOpen && Boolean(detailDataset)}
        onClose={() => setDeleteDatasetOpen(false)}
        itemLabel={detailDataset ? `${detailDataset.datasetCode} — ${detailDataset.title}` : ''}
        testIdPrefix="dataset"
        onConfirmDelete={async (force) => {
          if (!detailDataset) return;
          const label = `${detailDataset.datasetCode} — ${detailDataset.title}`;
          await deleteDatasetApi(detailDataset.id, force);
          setActionMessage(t('adminCrud.feedback.deleted', { label }));
          setDetailDataset(null);
          await loadDatasets();
        }}
        onArchiveInstead={
          detailDataset && detailDataset.status !== 'archived'
            ? async () => {
                await archiveDatasetApi(detailDataset.id);
                setActionMessage(t('adminCrud.feedback.archived', { label: detailDataset.datasetCode }));
                await openDetail(detailDataset.id);
                await loadDatasets();
              }
            : undefined
        }
      />
    </section>
  );
}
