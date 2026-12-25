import { useCallback, useEffect, useState } from 'react';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import { Drawer } from './ui/Drawer.js';
import {
  archiveDatasetApi,
  bulkUpsertDatasetMeasurementsApi,
  commitDatasetCsvImportApi,
  createDatasetApi,
  createDatasetObservationApi,
  createDatasetRevisionApi,
  createDatasetVariableApi,
  createDerivedVariableApi,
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
  saveEntityFieldValuesApi,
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

const DATASET_STATUS_LABELS: Record<DatasetStatus, string> = {
  draft: 'Taslak',
  validated: 'Doğrulandı',
  finalized: 'Kesinleştirildi',
  archived: 'Arşivlendi',
};

const DATASET_STATUS_COLORS: Record<DatasetStatus, string> = {
  draft: 'badge-neutral',
  validated: 'badge-info',
  finalized: 'badge-success',
  archived: 'badge-neutral',
};

const DATA_SOURCE_LABELS: Record<DatasetDataSource, string> = {
  manual: 'Manuel Giriş',
  csv_import: 'CSV İçe Aktarma',
  system_integration: 'Sistem Entegrasyonu',
};

const DATA_TYPE_LABELS: Record<VariableDataType, string> = {
  integer: 'Tam Sayı',
  decimal: 'Ondalıklı',
  text: 'Metin',
  boolean: 'Mantıksal (Evet/Hayır)',
  date: 'Tarih',
  categorical: 'Kategorik',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('tr-TR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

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
  const canWrite = activeLab.role !== 'viewer';
  const canFinalize =
    activeLab.role === 'lab_admin' ||
    activeLab.role === 'principal_investigator' ||
    activeLab.role === 'researcher';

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
      setError(err instanceof Error ? err.message : 'Veri setleri yüklenemedi.');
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
        setActionError(err instanceof Error ? err.message : 'Gözlemler yüklenemedi.');
      } finally {
        setObsLoading(false);
      }
    },
    [obsPage, obsSearch]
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
        setActionError(err instanceof Error ? err.message : 'Veri seti detayı yüklenemedi.');
      }
    },
    [loadObservations]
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
            fieldErr instanceof Error ? fieldErr.message : 'Özel alan değerleri kaydedilemedi.';
          setActionError(
            `Veri seti (${createdDataset.code}) oluşturuldu, ancak özel alan değerleri kaydedilemedi: ${msg}. Alanları düzeltip tekrar deneyin; veri seti yeniden oluşturulmayacaktır.`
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
      setActionError(err instanceof Error ? err.message : 'Veri seti oluşturulamadı.');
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
      setActionMessage('Değişken eklendi.');
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Değişken eklenemedi.');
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
      setActionMessage(`Türetilmiş değişken oluşturuldu (${res.computedCount} gözlem hesaplandı).`);
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Türetilmiş değişken oluşturulamadı.');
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
      setActionMessage('Gözlem kaydı eklendi.');
      await openDetail(detailDataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Gözlem eklenemedi.');
    }
  };

  const handleCellChange = (obsId: string, variable: DatasetVariableItem, rawVal: string) => {
    const key = `${obsId}:${variable.id}`;
    setEditedCells((prev) => ({ ...prev, [key]: rawVal }));
    // Client-side immediate validation feedback
    let errMsg = '';
    const trimmed = rawVal.trim();
    if (trimmed === '') {
      if (variable.isRequired) errMsg = 'Zorunlu alan';
    } else if (variable.dataType === 'integer') {
      if (!/^-?\d+$/.test(trimmed)) errMsg = 'Tam sayı olmalı';
      else {
        const n = Number(trimmed);
        if (variable.minValue !== null && n < variable.minValue) errMsg = `Min: ${variable.minValue}`;
        if (variable.maxValue !== null && n > variable.maxValue) errMsg = `Max: ${variable.maxValue}`;
      }
    } else if (variable.dataType === 'decimal') {
      if (!/^-?\d+([.,]\d+)?$/.test(trimmed)) errMsg = 'Sayı olmalı';
      else {
        const n = Number(trimmed.replace(',', '.'));
        if (variable.minValue !== null && n < variable.minValue) errMsg = `Min: ${variable.minValue}`;
        if (variable.maxValue !== null && n > variable.maxValue) errMsg = `Max: ${variable.maxValue}`;
      }
    } else if (variable.dataType === 'categorical' && variable.allowedCategories?.length) {
      if (!variable.allowedCategories.includes(trimmed)) errMsg = 'Geçersiz kategori';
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
      setActionError('Lütfen tablodaki hücre doğrulama hatalarını düzeltin.');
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
      setActionMessage(`${res.updatedCount} ölçüm hücresi kaydedildi.`);
      await loadObservations(detailDataset.id, obsPage);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ölçümler kaydedilemedi.');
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
      setActionError(err instanceof Error ? err.message : 'Doğrulama başarısız.');
    }
  };

  const handleFinalize = async () => {
    if (!detailDataset) return;
    setActionError(null);
    try {
      const res = await finalizeDatasetApi(detailDataset.id);
      setValidationReport(res.validation);
      setActionMessage('Veri seti doğrulandı ve kesinleştirildi (salt-okunur).');
      await openDetail(detailDataset.id);
      await loadDatasets();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Kesinleştirme başarısız.');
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
      setActionMessage(`Yeni revizyon oluşturuldu: ${res.dataset.datasetCode}`);
      await loadDatasets();
      await openDetail(res.dataset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Revizyon oluşturulamadı.');
    }
  };

  const handleArchive = async () => {
    if (!detailDataset) return;
    setActionError(null);
    try {
      await archiveDatasetApi(detailDataset.id);
      setActionMessage('Veri seti arşivlendi.');
      await openDetail(detailDataset.id);
      await loadDatasets();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Arşivleme başarısız.');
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
      setActionError(err instanceof Error ? err.message : 'CSV ön izleme başarısız.');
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
      setActionError(err instanceof Error ? err.message : 'Ön izleme güncellenemedi.');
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
      setActionMessage(`${res.importedObservations} gözlem CSV'den içe aktarıldı.`);
      await openDetail(detailDataset.id);
      await loadDatasets();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'CSV içe aktarma başarısız.');
    }
  };

  const isReadOnly =
    !canWrite ||
    detailDataset?.status === 'finalized' ||
    detailDataset?.status === 'archived';

  return (
    <div className="section-stack">
      <div className="section-topbar">
        <div>
          <h2 className="section-title">
            Bilimsel Veri ve Ölçüm Yönetimi
          </h2>
          <p className="section-desc">
            Deneysel veri setleri, değişken sözlüğü, gözlem-ölçüm tablosu, CSV içe/dışa aktarma ve revizyon kontrolü
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="btn-primary"
          >
            + Yeni Veri Seti
          </button>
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
          placeholder="Veri seti kodu, ad, açıklama..."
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
          <option value="">Tüm Projeler</option>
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
          <option value="">Tüm Deneyler</option>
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
          <option value="">Tüm Durumlar</option>
          {Object.entries(DATASET_STATUS_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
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
          title="Başlangıç tarihi"
        />
        <input
          type="date"
          value={dateTo}
          onChange={(e) => {
            setDateTo(e.target.value);
            setPage(1);
          }}
          className="ui-input"
          title="Bitiş tarihi"
        />
      </div>

      {error && (
        <div className="error-banner">
          {error}
        </div>
      )}

      {/* Dataset List Table */}
      <div className="table-responsive">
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
                Kod
              </th>
              <th
                className="sortable-th"
                onClick={() => {
                  setSortBy('title');
                  setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                }}
              >
                Veri Seti Adı
              </th>
              <th>Deney / Proje</th>
              <th>Tür / Kaynak</th>
              <th>Değişken / Gözlem</th>
              <th>Durum</th>
              <th className="text-right">İşlem</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="text-center text-muted">
                  Yükleniyor...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={7} className="text-center text-muted">
                  Veri seti bulunamadı.
                </td>
              </tr>
            ) : (
              items.map((ds) => (
                <tr key={ds.id}>
                  <td className="mono-code small-text">
                    <strong>{ds.datasetCode}</strong>
                    <div className="text-muted">Rev. {ds.revisionNumber}</div>
                  </td>
                  <td>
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
                  <td className="small-text text-muted">
                    <div>{ds.experimentCode || 'Bağımsız Veri Seti'}</div>
                    {ds.projectCode && <div className="mono-code">{ds.projectCode}</div>}
                  </td>
                  <td className="small-text text-muted">
                    <div>{ds.datasetType}</div>
                    <div>{DATA_SOURCE_LABELS[ds.dataSource]}</div>
                  </td>
                  <td className="small-text">
                    {ds.variableCount} değişken / {ds.observationCount} gözlem
                  </td>
                  <td>
                    <span className={`badge ${DATASET_STATUS_COLORS[ds.status]}`}>
                      {DATASET_STATUS_LABELS[ds.status]}
                    </span>
                  </td>
                  <td className="text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setDetailTab('overview');
                        void openDetail(ds.id);
                      }}
                      className="btn-secondary btn-sm"
                    >
                      Aç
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
          <span>Toplam {total} veri seti</span>
          <div className="pagination-controls">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="btn-secondary btn-sm"
            >
              Önceki
            </button>
            <span>
              Sayfa {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="btn-secondary btn-sm"
            >
              Sonraki
            </button>
          </div>
        </div>
      )}

      {/* Dataset Detail Modal (Wide Observation Matrix Editor) */}
      {detailDataset && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-panel modal-panel-2xl modal-panel-padded">
            <div className="ui-toolbar-row" style={{ borderBottom: '1px solid var(--border-default)', paddingBottom: '0.75rem' }}>
              <div>
                <div className="modal-code-row">
                  <span className="mono-code small-text text-muted">
                    {detailDataset.datasetCode} (Rev. {detailDataset.revisionNumber})
                  </span>
                  <span className={`badge ${DATASET_STATUS_COLORS[detailDataset.status]}`}>
                    {DATASET_STATUS_LABELS[detailDataset.status]}
                  </span>
                </div>
                <h3 style={{ margin: '0.25rem 0 0' }}>{detailDataset.title}</h3>
              </div>
              <div className="ui-action-row">
                <select
                  value={exportDelimiter}
                  onChange={(e) => setExportDelimiter(e.target.value as ',' | ';')}
                  className="ui-select ui-select-sm"
                  style={{ width: 'auto' }}
                  title="CSV Sütun Ayırıcı"
                >
                  <option value=",">Ayırıcı: Virgül (,)</option>
                  <option value=";">Ayırıcı: Noktalı Virgül (;)</option>
                </select>
                <select
                  value={exportDecimalSep}
                  onChange={(e) => setExportDecimalSep(e.target.value as '.' | ',')}
                  className="ui-select ui-select-sm"
                  style={{ width: 'auto' }}
                  title="Ondalık Ayırıcı"
                >
                  <option value=".">Ondalık: Nokta (.)</option>
                  <option value=",">Ondalık: Virgül (,)</option>
                </select>
                <a
                  href={getDatasetCsvExportUrl(detailDataset.id, 'csv', exportDelimiter, exportDecimalSep)}
                  className="btn-secondary btn-sm"
                >
                  CSV İndir
                </a>
                <a
                  href={getDatasetCsvExportUrl(detailDataset.id, 'dictionary', exportDelimiter)}
                  className="btn-secondary btn-sm"
                >
                  Veri Sözlüğü İndir
                </a>
                {!isReadOnly && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowImportModal(true)}
                      className="ui-btn-info"
                    >
                      CSV İçe Aktar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleValidate()}
                      className="ui-btn-warning"
                    >
                      Doğrula
                    </button>
                    {canFinalize && (
                      <button
                        type="button"
                        onClick={() => void handleFinalize()}
                        className="btn-primary btn-sm"
                      >
                        Kesinleştir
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
                      + Yeni Revizyon Oluştur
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
                      Arşivle
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setDetailDataset(null)}
                  className="btn-secondary btn-sm"
                >
                  Kapat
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
            <div className="ui-tab-strip">
              {(
                [
                  ['overview', '1. Genel Bakış'],
                  ['observations', `2. Gözlemler ve Ölçümler (${detailDataset.observationCount})`],
                  ['variables', `3. Değişkenler / Veri Sözlüğü (${detailDataset.variables.length})`],
                  ['validation', '4. Veri Doğrulama'],
                  ['imports', `5. İçe Aktarma Geçmişi (${detailDataset.importBatches.length})`],
                  ['revisions', `6. Revizyonlar (${detailDataset.revisions.length})`],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setDetailTab(tabKey)}
                  className={`ui-tab-pill ${detailTab === tabKey ? 'active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {detailTab === 'overview' && (
              <div className="ui-detail-grid-2">
                <div className="ui-subcard">
                  <h4>Veri Seti Bilgileri</h4>
                  <p><span className="text-muted">Tür:</span> {detailDataset.datasetType}</p>
                  <p><span className="text-muted">Kaynak:</span> {DATA_SOURCE_LABELS[detailDataset.dataSource]}</p>
                  <p><span className="text-muted">Oluşturan:</span> {detailDataset.createdByName}</p>
                  <p><span className="text-muted">Oluşturulma:</span> {formatDateTime(detailDataset.createdAt)}</p>
                  <p><span className="text-muted">Kesinleştiren:</span> {detailDataset.finalizedByName || '—'}</p>
                  <p><span className="text-muted">Açıklama:</span> {detailDataset.description || '—'}</p>
                  {detailDataset.revisionReason && (
                    <p><span className="text-muted">Revizyon Gerekçesi:</span> {detailDataset.revisionReason}</p>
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
                  <h4>Bağlantılar</h4>
                  <p><span className="text-muted">Proje:</span> {detailDataset.projectCode || '—'}</p>
                  <p>
                    <span className="text-muted">Deney:</span>{' '}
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
                      'Bağımsız Veri Seti'
                    )}
                  </p>
                  <p>
                    <span className="text-muted">ELN Kaydı:</span>{' '}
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
                  <p><span className="text-muted">Etiketler:</span> {detailDataset.tags.join(', ') || '—'}</p>
                  <div className="eln-detail-block">
                    <div className="ui-toolbar-row">
                      <strong>
                        Veri Özeti & Geçmiş Arşiv Analizleri ({datasetAnalyses.length})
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
                          Veri Özeti & Tidy Dışa Aktarım
                        </button>
                      )}
                    </div>
                    {datasetAnalyses.length === 0 ? (
                      <p className="text-muted small-text">Bu veri setine bağlı geçmiş arşiv analizi yok.</p>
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
              <div className="section-stack" style={{ marginTop: '1rem' }}>
                <div className="ui-toolbar-row">
                  <div className="ui-action-row">
                    <input
                      type="text"
                      value={obsSearch}
                      onChange={(e) => setObsSearch(e.target.value)}
                      placeholder="Gözlem kodu / numune ara..."
                      className="ui-input ui-input-sm"
                      style={{ width: '220px' }}
                    />
                    <button
                      type="button"
                      onClick={() => void loadObservations(detailDataset.id, 1)}
                      className="btn-secondary btn-sm"
                    >
                      Ara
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
                          + Gözlem Satırı Ekle
                        </button>
                        {Object.keys(editedCells).length > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleBulkSaveCells()}
                            className="btn-primary btn-sm"
                          >
                            Değişiklikleri Kaydet ({Object.keys(editedCells).length})
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="table-responsive">
                  <table className="data-table small-text">
                    <thead>
                      <tr>
                        <th>Gözlem</th>
                        <th>Grup / Tekerrür</th>
                        <th>Numune</th>
                        <th>Cihaz</th>
                        {detailDataset.variables.map((v) => (
                          <th key={v.id}>
                            {v.name} {v.unit ? `(${v.unit})` : ''}
                            {v.isDerived && <span className="eln-inline-badge">[T]</span>}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {obsLoading ? (
                        <tr>
                          <td colSpan={4 + detailDataset.variables.length} className="text-center text-muted">
                            Yükleniyor...
                          </td>
                        </tr>
                      ) : observations.length === 0 ? (
                        <tr>
                          <td colSpan={4 + detailDataset.variables.length} className="text-center text-muted">
                            Gözlem kaydı bulunmuyor.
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
                              {obs.replicateNumber ? ` / T${obs.replicateNumber}` : ''}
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
                                    placeholder={meas?.isMissing ? 'Eksik' : ''}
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
                  <span>Boş hücre = ölçülmemiş (eksik); sıfır değeri için &quot;0&quot; girin.</span>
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
                        Önceki
                      </button>
                      <span>
                        Sayfa {obsPage} / {obsTotalPages}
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
                        Sonraki
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {detailTab === 'variables' && (
              <div className="section-stack" style={{ marginTop: '1rem' }}>
                {!isReadOnly && (
                  <div className="ui-action-row">
                    <button
                      type="button"
                      onClick={() => setShowVarModal(true)}
                      className="btn-primary btn-sm"
                    >
                      + Değişken Tanımla
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDerivedModal(true)}
                      className="ui-btn-indigo"
                    >
                      + Türetilmiş Değişken Hesapla
                    </button>
                  </div>
                )}
                <div className="table-responsive">
                  <table className="data-table small-text">
                    <thead>
                      <tr>
                        <th>Kod</th>
                        <th>Değişken Adı</th>
                        <th>Tip / Birim</th>
                        <th>Aralık / Kategoriler</th>
                        <th>Zorunlu</th>
                        <th>Yöntem / Türetme</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailDataset.variables.map((v) => (
                        <tr key={v.id}>
                          <td className="mono-code">{v.variableCode}</td>
                          <td><strong>{v.name}</strong></td>
                          <td>
                            {DATA_TYPE_LABELS[v.dataType]} {v.unit ? `(${v.unit})` : ''}
                          </td>
                          <td>
                            {v.allowedCategories?.length
                              ? v.allowedCategories.join(', ')
                              : v.minValue !== null || v.maxValue !== null
                                ? `${v.minValue ?? '-∞'} .. ${v.maxValue ?? '+∞'}`
                                : '—'}
                          </td>
                          <td>{v.isRequired ? 'Evet' : 'Hayır'}</td>
                          <td>
                            {v.isDerived && v.derivationFormula
                              ? `Türetilmiş (${v.derivationFormula.operation}): ${v.derivationFormula.description}`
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
              <div className="ui-list-stack small-text" style={{ marginTop: '1rem' }}>
                {!validationReport ? (
                  <p className="text-muted">
                    Doğrulama raporu oluşturmak için üstteki &quot;Doğrula&quot; düğmesine tıklayın.
                  </p>
                ) : (
                  <>
                    <div
                      className={validationReport.isValid ? 'alert-success' : 'alert-error'}
                    >
                      {validationReport.isValid
                        ? 'Veri seti doğrulamadan geçti (0 hata).'
                        : `${validationReport.errorCount} hata ve ${validationReport.warningCount} uyarı bulundu.`}
                    </div>
                    {validationReport.errors.length > 0 && (
                      <div className="ui-list-stack">
                        <h4 className="text-danger">Hatalar ({validationReport.errors.length})</h4>
                        {validationReport.errors.map((err, idx) => (
                          <div key={idx} className="alert-error">
                            <strong>[{err.code}]</strong> {err.message}
                            {err.observationCode && ` (Gözlem: ${err.observationCode})`}
                          </div>
                        ))}
                      </div>
                    )}
                    {validationReport.warnings.length > 0 && (
                      <div className="ui-list-stack">
                        <h4 className="text-warning">Uyarılar ({validationReport.warnings.length})</h4>
                        {validationReport.warnings.map((w, idx) => (
                          <div key={idx} className="alert-warning">
                            <strong>[{w.code}]</strong> {w.message}
                            {w.observationCode && ` (Gözlem: ${w.observationCode})`}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {detailTab === 'imports' && (
              <div className="ui-list-stack small-text" style={{ marginTop: '1rem' }}>
                {detailDataset.importBatches.length === 0 ? (
                  <p className="text-muted">CSV içe aktarma geçmişi bulunmuyor.</p>
                ) : (
                  detailDataset.importBatches.map((b) => (
                    <div key={b.id} className="ui-list-row">
                      <div>
                        <strong>{b.fileName}</strong> — {b.status}
                        <div className="text-muted">
                          Toplam: {b.totalRows} | Başarılı: {b.successRows} | Hatalı: {b.errorRows}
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
              <div className="ui-list-stack small-text" style={{ marginTop: '1rem' }}>
                {detailDataset.revisions.length === 0 ? (
                  <p className="text-muted">Bu veri seti için henüz revizyon oluşturulmamış.</p>
                ) : (
                  detailDataset.revisions.map((r) => (
                    <div key={r.id} className="ui-list-row">
                      <div>
                        <button
                          type="button"
                          onClick={() => void openDetail(r.newDatasetId)}
                          className="link-button"
                        >
                          Revizyon {r.revisionNumber} ({r.newDatasetCode})
                        </button>
                        <div>Gerekçe: {r.reason}</div>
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
          title="Yeni Bilimsel Veri Seti"
        >
          <form onSubmit={handleCreateDataset} className="drawer-form-stack">
            {actionError && <div className="error-banner" role="alert">{actionError}</div>}
            <div className="ui-form-grid-2">
              <input
                required
                placeholder="Veri Seti Kodu (örn. DS-2026-01)"
                value={createForm.datasetCode}
                onChange={(e) => setCreateForm({ ...createForm, datasetCode: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder="Tür (örn. morphometric, yield)"
                value={createForm.datasetType}
                onChange={(e) => setCreateForm({ ...createForm, datasetType: e.target.value })}
                className="ui-input"
              />
            </div>
            <input
              required
              placeholder="Veri Seti Başlığı"
              value={createForm.title}
              onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
              className="ui-input"
            />
            <select
              value={createForm.projectId}
              onChange={(e) => setCreateForm({ ...createForm, projectId: e.target.value })}
              className="ui-select"
            >
              <option value="">Bağlı Proje (Opsiyonel)</option>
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
              <option value="">Bağlı Deney (Opsiyonel / Bağımsız)</option>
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
              <option value="">Bağlı ELN Kaydı (Opsiyonel)</option>
              {elnEntries.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.entryCode} — {entry.title}
                </option>
              ))}
            </select>
            <textarea
              rows={2}
              placeholder="Açıklama"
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
                İptal
              </button>
              <button type="submit" className="btn-primary">
                {pendingCreatedDataset ? 'Özel Alanları Tekrar Kaydet' : 'Oluştur'}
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
          title="Yeni Değişken Tanımla"
          subtitle={`${detailDataset.datasetCode} — ${detailDataset.title}`}
        >
          <form onSubmit={handleCreateVariable} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <input
                required
                placeholder="Kısa Kod (örn. ROOT_LEN)"
                value={varForm.variableCode}
                onChange={(e) => setVarForm({ ...varForm, variableCode: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder="Değişken Adı"
                value={varForm.name}
                onChange={(e) => setVarForm({ ...varForm, name: e.target.value })}
                className="ui-input"
              />
              <select
                value={varForm.dataType}
                onChange={(e) => setVarForm({ ...varForm, dataType: e.target.value as VariableDataType })}
                className="ui-select"
              >
                {Object.entries(DATA_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                placeholder="Ölçü Birimi (örn. cm, g, adet)"
                value={varForm.unit}
                onChange={(e) => setVarForm({ ...varForm, unit: e.target.value })}
                className="ui-input"
              />
              {(varForm.dataType === 'integer' || varForm.dataType === 'decimal') && (
                <>
                  <input
                    type="number"
                    step="any"
                    placeholder="Min Değer"
                    value={varForm.minValue}
                    onChange={(e) => setVarForm({ ...varForm, minValue: e.target.value })}
                    className="ui-input"
                  />
                  <input
                    type="number"
                    step="any"
                    placeholder="Max Değer"
                    value={varForm.maxValue}
                    onChange={(e) => setVarForm({ ...varForm, maxValue: e.target.value })}
                    className="ui-input"
                  />
                </>
              )}
            </div>
            {varForm.dataType === 'categorical' && (
              <input
                placeholder="İzin verilen değerler (virgülle ayırın)"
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
              Zorunlu Değişken
            </label>
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowVarModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="btn-primary">
                Ekle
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
          title="Türetilmiş Değişken Oluştur"
          subtitle={`${detailDataset.datasetCode} — ${detailDataset.title}`}
        >
          <form onSubmit={handleCreateDerivedVariable} className="drawer-form-stack">
            <div className="ui-form-grid-2">
              <input
                required
                placeholder="Değişken Kodu (örn. ROOT_SHOOT_RATIO)"
                value={derivedForm.variableCode}
                onChange={(e) => setDerivedForm({ ...derivedForm, variableCode: e.target.value })}
                className="ui-input"
              />
              <input
                required
                placeholder="Değişken Adı"
                value={derivedForm.name}
                onChange={(e) => setDerivedForm({ ...derivedForm, name: e.target.value })}
                className="ui-input"
              />
              <select
                value={derivedForm.operation}
                onChange={(e) => setDerivedForm({ ...derivedForm, operation: e.target.value as DerivedOperation })}
                className="ui-select"
              >
                <option value="ratio">Oran (A / B)</option>
                <option value="percent">Yüzde ((A / B) * 100)</option>
                <option value="sum">Toplam (A + B + ...)</option>
                <option value="avg">Ortalama</option>
                <option value="diff">Fark (A - B)</option>
                <option value="product">Çarpım</option>
                <option value="scale">Doğrusal Ölçek (A * çarpan + sabit)</option>
              </select>
              <input
                placeholder="Birim (örn. oran, %)"
                value={derivedForm.unit}
                onChange={(e) => setDerivedForm({ ...derivedForm, unit: e.target.value })}
                className="ui-input"
              />
            </div>
            <input
              required
              placeholder="Kaynak Değişken Kodları (virgülle ayırın: ROOT_LEN, SHOOT_LEN)"
              value={derivedForm.sourceCodesText}
              onChange={(e) => setDerivedForm({ ...derivedForm, sourceCodesText: e.target.value })}
              className="ui-input"
            />
            <input
              required
              placeholder="Dönüşüm Açıklaması"
              value={derivedForm.description}
              onChange={(e) => setDerivedForm({ ...derivedForm, description: e.target.value })}
              className="ui-input"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowDerivedModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="ui-btn-indigo">
                Hesapla ve Oluştur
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
          title="Yeni Gözlem Kaydı"
          subtitle={`${detailDataset.datasetCode} — ${detailDataset.title}`}
        >
          <form onSubmit={handleCreateObservation} className="drawer-form-stack">
            <input
              placeholder="Gözlem Kodu (opsiyonel, örn. OBS-01)"
              value={obsForm.observationCode}
              onChange={(e) => setObsForm({ ...obsForm, observationCode: e.target.value })}
              className="ui-input"
            />
            <select
              value={obsForm.experimentId || detailDataset.experimentId || ''}
              onChange={(e) => setObsForm({ ...obsForm, experimentId: e.target.value, experimentGroupId: '', experimentReplicateId: '' })}
              className="ui-select"
            >
              <option value="">Deney (Opsiyonel)</option>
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
                  <option value="">Deney Grubu</option>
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
                  <option value="">Tekerrür</option>
                  {selectedExpDetail.replicates.map((r) => (
                    <option key={r.id} value={r.id}>
                      Tekerrür #{r.replicateNumber}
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
              <option value="">Numune (Opsiyonel)</option>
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
              <option value="">Cihaz Kullanım Kaydı (Opsiyonel)</option>
              {equipmentLogs.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.equipmentCode} — {u.purpose}
                </option>
              ))}
            </select>
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowObsModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="btn-primary">
                Ekle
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
          title="Yeni Revizyon Oluştur"
          subtitle={`${detailDataset.datasetCode} (Rev. ${detailDataset.revisionNumber})`}
        >
          <form onSubmit={handleCreateRevision} className="drawer-form-stack">
            <p className="small-text text-muted">
              Mevcut kesinleştirilmiş veri seti salt-okunur olarak korunacak ve taslak durumunda yeni bir revizyon oluşturulacaktır.
            </p>
            <textarea
              required
              rows={3}
              placeholder="Revizyon gerekçesi"
              value={revisionReason}
              onChange={(e) => setRevisionReason(e.target.value)}
              className="ui-textarea"
            />
            <div className="ui-action-row-end">
              <button type="button" onClick={() => setShowRevisionModal(false)} className="btn-secondary">
                İptal
              </button>
              <button type="submit" className="ui-btn-indigo">
                Revizyon Oluştur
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
          title={`CSV Veri İçe Aktarma — ${detailDataset.datasetCode}`}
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
                <div className="ui-list-row" style={{ background: 'var(--bg-subtle)' }}>
                  <label>
                    Sütun Ayırıcı:
                    <select
                      value={importDelimiter}
                      onChange={(e) => setImportDelimiter(e.target.value as ',' | ';')}
                      className="ui-select ui-select-sm"
                      style={{ width: 'auto', marginLeft: '0.4rem' }}
                    >
                      <option value=",">Virgül (,)</option>
                      <option value=";">Noktalı Virgül (;)</option>
                    </select>
                  </label>
                  <label>
                    Ondalık Ayırıcı:
                    <select
                      value={importDecimalSep}
                      onChange={(e) => setImportDecimalSep(e.target.value as '.' | ',')}
                      className="ui-select ui-select-sm"
                      style={{ width: 'auto', marginLeft: '0.4rem' }}
                    >
                      <option value=".">Nokta (.)</option>
                      <option value=",">Virgül (,)</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleRePreviewImport()}
                    className="btn-secondary btn-sm"
                  >
                    Ön İzlemeyi Güncelle
                  </button>
                </div>

                <div className="ui-list-stack">
                  <strong>Sütun Eşleştirme</strong>
                  {importMappings.map((m, idx) => (
                    <div key={m.csvColumn} className="ui-action-row">
                      <span className="mono-code" style={{ width: '160px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
                        className="ui-select ui-select-sm"
                        style={{ width: 'auto' }}
                      >
                        <option value="ignore">Yoksay</option>
                        <option value="observationCode">Gözlem Kodu</option>
                        <option value="sampleCode">Numune Kodu</option>
                        <option value="observedAt">Gözlem Tarihi</option>
                        <option value="notes">Notlar</option>
                        {detailDataset.variables.map((v) => (
                          <option key={v.id} value={`var:${v.id}`}>
                            Değişken: {v.name} ({v.variableCode})
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <div className="ui-list-row">
                  <span>
                    Toplam Satır: <strong>{importPreview.totalRows}</strong> | Geçerli:{' '}
                    <strong className="text-success">{importPreview.validRows}</strong> | Hatalı:{' '}
                    <strong className="text-danger">{importPreview.errorRows}</strong>
                  </span>
                </div>

                {importPreview.errors.length > 0 && (
                  <div className="alert-error" style={{ maxHeight: '160px', overflowY: 'auto' }}>
                    {importPreview.errors.map((err, i) => (
                      <div key={i}>
                        Satır {err.rowNumber} ({err.columnName}): {err.errorMessage}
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
                    İçe Aktarmayı Onayla ve Kaydet
                  </button>
                </div>
              </div>
            )}
          </div>
        </Drawer>
      )}
    </div>
  );
}
