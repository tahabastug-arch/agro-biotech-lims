import { useCallback, useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import { Drawer } from './ui/Drawer.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { ElectronicSignatureModal } from './ElectronicSignatureModal.js';
import {
  ApiClientError,
  archiveElnEntryApi,
  createElnCorrectionApi,
  createElnEntryApi,
  createProtocolApi,
  createProtocolVersionApi,
  deleteElnEntryApi,
  deleteProtocolApi,
  downloadElnEntryPdfApi,
  fetchElnEntries,
  fetchElnEntryById,
  fetchExperiments,
  fetchProtocolById,
  fetchProtocols,
  fetchSamples,
  finalizeElnEntryApi,
  listAnalysesApi,
  listDatasetsApi,
  listEquipmentUsageLogsApi,
  listStockMovementsApi,
  reopenElnEntryApi,
  triggerBrowserDownload,
  updateElnEntryApi,
  updateProtocolApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  AnalysisSummaryItem,
  DatasetSummaryItem,
  ElnEntryDetailItem,
  ElnEntryItem,
  ElnEntryStatus,
  ElnEntryType,
  ElnMeasurementItem,
  EquipmentUsageLogItem,
  ExperimentSummaryItem,
  LabResearcherOption,
  ProtocolDetailItem,
  ProtocolItem,
  ProtocolStatus,
  ProtocolStepItem,
  SampleItem,
  StockMovementItem,
} from '../types/api.js';

interface ElnSectionProps {
  activeLab: ActiveLabContext;
  initialExperimentId?: string | null;
  initialEntryId?: string | null;
  onClearInitialFilters?: () => void;
  onNavigateToExperiment?: (experimentId: string) => void;
  onNavigateToSample?: (sampleId: string) => void;
  onNavigateToInventory?: (itemId: string) => void;
  onNavigateToEquipment?: (equipmentId: string) => void;
  onNavigateToDataset?: (datasetId: string) => void;
  onCreateDatasetFromEln?: (elnEntryId: string, experimentId?: string) => void;
  onNavigateToAnalysis?: (analysisId: string) => void;
}

const ENTRY_TYPE_KEYS: Record<ElnEntryType, TranslationKey> = {
  experiment_prep: 'eln.entryType.experiment_prep',
  materials_methods: 'eln.entryType.materials_methods',
  procedure_log: 'eln.entryType.procedure_log',
  observation: 'eln.entryType.observation',
  measurement: 'eln.entryType.measurement',
  result: 'eln.entryType.result',
  protocol_deviation: 'eln.entryType.protocol_deviation',
  general_note: 'eln.entryType.general_note',
};

const ENTRY_STATUS_KEYS: Record<ElnEntryStatus, TranslationKey> = {
  draft: 'eln.entryStatus.draft',
  finalized: 'eln.entryStatus.finalized',
  archived: 'eln.entryStatus.archived',
};

const PROTOCOL_CATEGORY_KEYS: Record<string, TranslationKey> = {
  tissue_culture: 'eln.protocolCategory.tissue_culture',
  molecular_biology: 'eln.protocolCategory.molecular_biology',
  microbiology: 'eln.protocolCategory.microbiology',
  biochemistry: 'eln.protocolCategory.biochemistry',
  stress_tolerance: 'eln.protocolCategory.stress_tolerance',
  phenotyping: 'eln.protocolCategory.phenotyping',
  sample_prep: 'eln.protocolCategory.sample_prep',
  other: 'eln.protocolCategory.other',
};

const PROTOCOL_STATUS_KEYS: Record<ProtocolStatus, TranslationKey> = {
  draft: 'eln.protocolStatus.draft',
  active: 'eln.protocolStatus.active',
  archived: 'eln.protocolStatus.archived',
};

function toDatetimeLocalValue(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function ElnSection({
  activeLab,
  initialExperimentId,
  initialEntryId,
  onClearInitialFilters,
  onNavigateToExperiment,
  onNavigateToSample,
  onNavigateToInventory,
  onNavigateToEquipment,
  onNavigateToDataset,
  onCreateDatasetFromEln,
  onNavigateToAnalysis,
}: ElnSectionProps) {
  const { t, formatDate } = useI18n();
  const formatDateTime = (iso: string | null | undefined): string =>
    formatDate(iso, { dateStyle: 'short', timeStyle: 'short' });
  const getProtocolCategoryLabel = (category: string): string =>
    category in PROTOCOL_CATEGORY_KEYS ? t(PROTOCOL_CATEGORY_KEYS[category]!) : category;
  const canWrite = activeLab.role !== 'viewer';
  const isAdmin = activeLab.role === 'lab_admin';
  const [deletingEntry, setDeletingEntry] = useState<ElnEntryDetailItem | null>(null);
  const [deletingProtocol, setDeletingProtocol] = useState<{ id: string; protocolCode: string; title: string; status: string } | null>(null);
  const [reopeningEntry, setReopeningEntry] = useState(false);

  const [subView, setSubView] = useState<'entries' | 'protocols'>('entries');

  // Shared reference options
  const [experiments, setExperiments] = useState<ExperimentSummaryItem[]>([]);
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [protocols, setProtocols] = useState<ProtocolItem[]>([]);
  const [labMembers, setLabMembers] = useState<LabResearcherOption[]>([]);

  // Entries state
  const [entries, setEntries] = useState<ElnEntryItem[]>([]);
  const [entriesTotal, setEntriesTotal] = useState(0);
  const [entriesTotalPages, setEntriesTotalPages] = useState(1);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entriesError, setEntriesError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [experimentFilter, setExperimentFilter] = useState(initialExperimentId ?? '');
  const [entryTypeFilter, setEntryTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [creatorFilter, setCreatorFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  // Entry Detail & Form Modals
  const [detailEntry, setDetailEntry] = useState<ElnEntryDetailItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [entryMovements, setEntryMovements] = useState<StockMovementItem[]>([]);
  const [entryEquipmentLogs, setEntryEquipmentLogs] = useState<EquipmentUsageLogItem[]>([]);
  const [entryDatasets, setEntryDatasets] = useState<DatasetSummaryItem[]>([]);
  const [entryAnalyses, setEntryAnalyses] = useState<AnalysisSummaryItem[]>([]);

  const [showEntryModal, setShowEntryModal] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [correctionTarget, setCorrectionTarget] = useState<ElnEntryDetailItem | null>(null);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Entry Form Fields
  const [fExperimentId, setFExperimentId] = useState('');
  const [fEntryCode, setFEntryCode] = useState('');
  const [fTitle, setFTitle] = useState('');
  const [fEntryType, setFEntryType] = useState<ElnEntryType>('procedure_log');
  const [fRecordedAt, setFRecordedAt] = useState(toDatetimeLocalValue());
  const [fProtocolId, setFProtocolId] = useState('');
  const [fProtocolVersionId, setFProtocolVersionId] = useState('');
  const [fProtocolVersions, setFProtocolVersions] = useState<
    Array<{ id: string; versionNumber: number; changeSummary: string | null }>
  >([]);
  const [fContent, setFContent] = useState('');
  const [fMaterialsAndEquipment, setFMaterialsAndEquipment] = useState('');
  const [fObservationsAndResults, setFObservationsAndResults] = useState('');
  const [fMeasurements, setFMeasurements] = useState<ElnMeasurementItem[]>([]);
  const [fTagsText, setFTagsText] = useState('');
  const [fSampleIds, setFSampleIds] = useState<string[]>([]);
  const [fCorrectionReason, setFCorrectionReason] = useState('');

  // Archive Modal
  const [archiveTarget, setArchiveTarget] = useState<ElnEntryDetailItem | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [esignTarget, setEsignTarget] = useState<{
    entryId: string;
    label: string;
    forFinalize: boolean;
  } | null>(null);

  // Protocols state
  const [protoSearch, setProtoSearch] = useState('');
  const [protoCategoryFilter, setProtoCategoryFilter] = useState('');
  const [protoStatusFilter, setProtoStatusFilter] = useState('');
  const [protoLoading, setProtoLoading] = useState(false);
  const [protoError, setProtoError] = useState<string | null>(null);
  const [detailProtocol, setDetailProtocol] = useState<ProtocolDetailItem | null>(null);
  const [protoDetailLoading, setProtoDetailLoading] = useState(false);
  const [showCreateProtoModal, setShowCreateProtoModal] = useState(false);
  const [showNewVersionModal, setShowNewVersionModal] = useState(false);

  // Protocol Create Form
  const [pCode, setPCode] = useState('');
  const [pTitle, setPTitle] = useState('');
  const [pCategory, setPCategory] = useState('tissue_culture');
  const [pPurpose, setPPurpose] = useState('');
  const [pDescription, setPDescription] = useState('');
  const [pOrganism, setPOrganism] = useState('');
  const [pStatus, setPStatus] = useState<'draft' | 'active'>('active');
  const [pStepTitle, setPStepTitle] = useState('');
  const [pStepInstruction, setPStepInstruction] = useState('');
  const [pChemicalsText, setPChemicalsText] = useState('');
  const [pEquipmentText, setPEquipmentText] = useState('');

  // New Version Form
  const [vChangeSummary, setVChangeSummary] = useState('');
  const [vSteps, setVSteps] = useState<ProtocolStepItem[]>([
    { stepNumber: 1, title: '', instruction: '', durationMinutes: null, temperatureC: null },
  ]);
  const [vChemicalsText, setVChemicalsText] = useState('');
  const [vEquipmentText, setVEquipmentText] = useState('');
  const [vNotes, setVNotes] = useState('');
  const [vActivate, setVActivate] = useState(true);

  useEffect(() => {
    if (initialExperimentId) {
      setExperimentFilter(initialExperimentId);
      setSubView('entries');
      setPage(1);
    }
  }, [initialExperimentId]);

  const loadReferenceData = useCallback(async () => {
    try {
      const [expRes, smpRes, protoRes] = await Promise.all([
        fetchExperiments({ pageSize: 100 }),
        fetchSamples({ pageSize: 100 }),
        fetchProtocols({ pageSize: 100 }),
      ]);
      setExperiments(expRes.items);
      setSamples(smpRes.items);
      setProtocols(protoRes.items);
    } catch {
      // Non-fatal reference preload
    }
  }, []);

  const loadEntries = useCallback(async () => {
    setEntriesLoading(true);
    setEntriesError(null);
    try {
      const res = await fetchElnEntries({
        search: search || undefined,
        experimentId: experimentFilter || undefined,
        entryType: entryTypeFilter || undefined,
        status: statusFilter || undefined,
        createdByUserId: creatorFilter || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        page,
        pageSize: 15,
      });
      setEntries(res.items);
      setEntriesTotal(res.pagination.total);
      setEntriesTotalPages(res.pagination.totalPages);
      setLabMembers(res.labMembers);
    } catch (err) {
      setEntriesError(err instanceof Error ? err.message : t('eln.error.loadEntriesFailed'));
    } finally {
      setEntriesLoading(false);
    }
  }, [
    search,
    experimentFilter,
    entryTypeFilter,
    statusFilter,
    creatorFilter,
    dateFrom,
    dateTo,
    page,
    t,
  ]);

  const loadProtocolsList = useCallback(async () => {
    setProtoLoading(true);
    setProtoError(null);
    try {
      const res = await fetchProtocols({
        search: protoSearch || undefined,
        category: protoCategoryFilter || undefined,
        status: protoStatusFilter || undefined,
        pageSize: 50,
      });
      setProtocols(res.items);
    } catch (err) {
      setProtoError(err instanceof Error ? err.message : t('eln.error.loadProtocolsFailed'));
    } finally {
      setProtoLoading(false);
    }
  }, [protoSearch, protoCategoryFilter, protoStatusFilter, t]);

  useEffect(() => {
    void loadReferenceData();
  }, [activeLab.id, loadReferenceData]);

  useEffect(() => {
    void loadEntries();
  }, [activeLab.id, loadEntries]);

  useEffect(() => {
    if (subView === 'protocols') {
      void loadProtocolsList();
    }
  }, [subView, activeLab.id, loadProtocolsList]);

  useEffect(() => {
    if (initialEntryId) {
      void openEntryDetail(initialEntryId);
      onClearInitialFilters?.();
    }
  }, [initialEntryId, onClearInitialFilters]);

  // Auto-select first entry in split-view when list loads and nothing is active
  useEffect(() => {
    if (subView !== 'entries' || entriesLoading || initialEntryId) return;
    if (entries.length === 0) {
      setDetailEntry(null);
      return;
    }
    const stillVisible = detailEntry && entries.some((e) => e.id === detailEntry.id);
    if (!stillVisible) {
      void openEntryDetail(entries[0]!.id);
    }
  }, [subView, entries, entriesLoading, initialEntryId]);

  // Auto-select first protocol in split-view when protocol list loads
  useEffect(() => {
    if (subView !== 'protocols' || protoLoading) return;
    if (protocols.length === 0) {
      setDetailProtocol(null);
      return;
    }
    const stillVisible = detailProtocol && protocols.some((p) => p.id === detailProtocol.id);
    if (!stillVisible) {
      void openProtocolDetail(protocols[0]!.id);
    }
  }, [subView, protocols, protoLoading]);

  async function openProtocolDetail(protoId: string) {
    setProtoDetailLoading(true);
    try {
      const res = await fetchProtocolById(protoId);
      setDetailProtocol(res.protocol);
    } catch (err) {
      setProtoError(err instanceof Error ? err.message : t('eln.error.loadProtocolDetailFailed'));
    } finally {
      setProtoDetailLoading(false);
    }
  }

  useEffect(() => {
    if (!detailEntry?.id) {
      setEntryMovements([]);
      setEntryEquipmentLogs([]);
      setEntryDatasets([]);
      return;
    }
    let cancelled = false;
    listStockMovementsApi({ elnEntryId: detailEntry.id, pageSize: 50 })
      .then((res) => {
        if (!cancelled) setEntryMovements(res.items);
      })
      .catch(() => {
        if (!cancelled) setEntryMovements([]);
      });
    listEquipmentUsageLogsApi({ elnEntryId: detailEntry.id })
      .then((res) => {
        if (!cancelled) setEntryEquipmentLogs(res.items);
      })
      .catch(() => {
        if (!cancelled) setEntryEquipmentLogs([]);
      });
    listDatasetsApi({ elnEntryId: detailEntry.id, pageSize: 50 })
      .then((res) => {
        if (!cancelled) setEntryDatasets(res.items);
      })
      .catch(() => {
        if (!cancelled) setEntryDatasets([]);
      });
    if (detailEntry.experimentId) {
      listAnalysesApi({ experimentId: detailEntry.experimentId, pageSize: 20 })
        .then((res) => {
          if (!cancelled) setEntryAnalyses(res.items);
        })
        .catch(() => {
          if (!cancelled) setEntryAnalyses([]);
        });
    } else {
      setEntryAnalyses([]);
    }
    return () => {
      cancelled = true;
    };
  }, [detailEntry?.id]);

  useEffect(() => {
    if (!fProtocolId) {
      setFProtocolVersions([]);
      setFProtocolVersionId('');
      return;
    }
    let cancelled = false;
    fetchProtocolById(fProtocolId)
      .then((res) => {
        if (cancelled) return;
        const versions = res.protocol.versions.map((v) => ({
          id: v.id,
          versionNumber: v.versionNumber,
          changeSummary: v.changeSummary,
        }));
        setFProtocolVersions(versions);
        if (versions.length > 0 && !versions.some((v) => v.id === fProtocolVersionId)) {
          setFProtocolVersionId(versions[0]!.id);
        }
      })
      .catch(() => {
        if (!cancelled) setFProtocolVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [fProtocolId, fProtocolVersionId]);

  async function openEntryDetail(entryId: string) {
    setDetailLoading(true);
    try {
      const res = await fetchElnEntryById(entryId);
      setDetailEntry(res.entry);
    } catch (err) {
      setEntriesError(err instanceof Error ? err.message : t('eln.error.loadEntryDetailFailed'));
    } finally {
      setDetailLoading(false);
    }
  }

  function openCreateEntryModal(presetExperimentId?: string) {
    setEditingEntryId(null);
    setCorrectionTarget(null);
    setFormError(null);
    setFExperimentId(presetExperimentId || experimentFilter || experiments[0]?.id || '');
    setFEntryCode(`ELN-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`);
    setFTitle('');
    setFEntryType('procedure_log');
    setFRecordedAt(toDatetimeLocalValue());
    setFProtocolId('');
    setFProtocolVersionId('');
    setFContent('');
    setFMaterialsAndEquipment('');
    setFObservationsAndResults('');
    setFMeasurements([]);
    setFTagsText('');
    setFSampleIds([]);
    setFCorrectionReason('');
    setShowEntryModal(true);
  }

  function openEditDraftModal(entry: ElnEntryDetailItem) {
    setEditingEntryId(entry.id);
    setCorrectionTarget(null);
    setFormError(null);
    setFExperimentId(entry.experimentId);
    setFEntryCode(entry.entryCode);
    setFTitle(entry.title);
    setFEntryType(entry.entryType);
    setFRecordedAt(toDatetimeLocalValue(entry.recordedAt));
    setFProtocolId(entry.protocolId ?? '');
    setFProtocolVersionId(entry.protocolVersionId ?? '');
    setFContent(entry.content);
    setFMaterialsAndEquipment(entry.materialsAndEquipment ?? '');
    setFObservationsAndResults(entry.observationsAndResults ?? '');
    setFMeasurements(entry.measurements ?? []);
    setFTagsText((entry.tags ?? []).join(', '));
    setFSampleIds(entry.linkedSamples.map((s) => s.sampleId));
    setFCorrectionReason('');
    setShowEntryModal(true);
  }

  function openCorrectionModal(entry: ElnEntryDetailItem) {
    setEditingEntryId(null);
    setCorrectionTarget(entry);
    setFormError(null);
    setFExperimentId(entry.experimentId);
    setFEntryCode(`${entry.entryCode}-COR1`);
    setFTitle(t('eln.correction.titlePrefix', { title: entry.title }));
    setFEntryType(entry.entryType);
    setFRecordedAt(toDatetimeLocalValue());
    setFProtocolId(entry.protocolId ?? '');
    setFProtocolVersionId(entry.protocolVersionId ?? '');
    setFContent(entry.content);
    setFMaterialsAndEquipment(entry.materialsAndEquipment ?? '');
    setFObservationsAndResults(entry.observationsAndResults ?? '');
    setFMeasurements(entry.measurements ?? []);
    setFTagsText((entry.tags ?? []).join(', '));
    setFSampleIds(entry.linkedSamples.map((s) => s.sampleId));
    setFCorrectionReason('');
    setShowEntryModal(true);
  }

  async function handleSubmitEntry(finalizeImmediately: boolean) {
    setFormSaving(true);
    setFormError(null);
    const parsedTags = fTagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const cleanedMeasurements = fMeasurements.filter(
      (m) => m.parameterName.trim() && m.value.trim()
    );

    try {
      let savedEntry: ElnEntryDetailItem;
      if (correctionTarget) {
        const res = await createElnCorrectionApi(correctionTarget.id, {
          entryCode: fEntryCode.trim(),
          title: fTitle.trim(),
          entryType: fEntryType,
          content: fContent,
          recordedAt: new Date(fRecordedAt).toISOString(),
          correctionReason: fCorrectionReason.trim(),
          materialsAndEquipment: fMaterialsAndEquipment.trim() || null,
          observationsAndResults: fObservationsAndResults.trim() || null,
          measurements: cleanedMeasurements,
          tags: parsedTags,
          sampleIds: fSampleIds,
          finalizeImmediately,
        });
        savedEntry = res.entry;
      } else if (editingEntryId) {
        const res = await updateElnEntryApi(editingEntryId, {
          title: fTitle.trim(),
          entryType: fEntryType,
          content: fContent,
          recordedAt: new Date(fRecordedAt).toISOString(),
          protocolId: fProtocolId || null,
          protocolVersionId: fProtocolId && fProtocolVersionId ? fProtocolVersionId : null,
          materialsAndEquipment: fMaterialsAndEquipment.trim() || null,
          observationsAndResults: fObservationsAndResults.trim() || null,
          measurements: cleanedMeasurements,
          tags: parsedTags,
          sampleIds: fSampleIds,
        });
        savedEntry = res.entry;
        if (finalizeImmediately) {
          const finRes = await finalizeElnEntryApi(editingEntryId);
          savedEntry = finRes.entry;
        }
      } else {
        const res = await createElnEntryApi({
          experimentId: fExperimentId,
          entryCode: fEntryCode.trim(),
          title: fTitle.trim(),
          entryType: fEntryType,
          content: fContent,
          recordedAt: new Date(fRecordedAt).toISOString(),
          protocolId: fProtocolId || null,
          protocolVersionId: fProtocolId && fProtocolVersionId ? fProtocolVersionId : null,
          materialsAndEquipment: fMaterialsAndEquipment.trim() || null,
          observationsAndResults: fObservationsAndResults.trim() || null,
          measurements: cleanedMeasurements,
          tags: parsedTags,
          sampleIds: fSampleIds,
          finalizeImmediately,
        });
        savedEntry = res.entry;
      }

      setShowEntryModal(false);
      setDetailEntry(savedEntry);
      await loadEntries();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('eln.error.saveEntryFailed'));
    } finally {
      setFormSaving(false);
    }
  }

  async function handleFinalizeDetail(
    entryId: string,
    signature?: import('../types/api.js').InlineSignaturePayload
  ) {
    try {
      const res = await finalizeElnEntryApi(entryId, signature);
      setDetailEntry(res.entry);
      await loadEntries();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.statusCode === 428 || err.code === 'ELECTRONIC_SIGNATURE_REQUIRED')
      ) {
        setEsignTarget({
          entryId,
          label: detailEntry ? `${detailEntry.entryCode} — ${detailEntry.title}` : entryId,
          forFinalize: true,
        });
        return;
      }
      if (signature) throw err;
      setEntriesError(err instanceof Error ? err.message : t('eln.error.finalizeFailed'));
    }
  }

  async function handleExportElnPdf(entryId: string) {
    try {
      const { blob, fileName } = await downloadElnEntryPdfApi(entryId);
      triggerBrowserDownload(blob, fileName);
    } catch (err) {
      setEntriesError(err instanceof Error ? err.message : t('eln.error.exportPdfFailed'));
    }
  }

  async function handleConfirmArchive() {
    if (!archiveTarget) return;
    try {
      const res = await archiveElnEntryApi(archiveTarget.id, archiveReason.trim() || null);
      setArchiveTarget(null);
      setArchiveReason('');
      setDetailEntry(res.entry);
      await loadEntries();
    } catch (err) {
      setEntriesError(err instanceof Error ? err.message : t('eln.error.archiveFailed'));
    }
  }

  async function handleCreateProtocol() {
    setFormSaving(true);
    setFormError(null);
    try {
      const hasStep = pStepTitle.trim() && pStepInstruction.trim();
      const chemicals = pChemicalsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((name) => ({ name }));
      const equipment = pEquipmentText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((name) => ({ name }));

      const res = await createProtocolApi({
        protocolCode: pCode.trim(),
        title: pTitle.trim(),
        category: pCategory,
        purpose: pPurpose.trim() || null,
        description: pDescription.trim() || null,
        organismOrMaterial: pOrganism.trim() || null,
        status: pStatus,
        initialVersion: hasStep
          ? {
              changeSummary: t('eln.protocols.initialVersionSummary'),
              steps: [
                {
                  stepNumber: 1,
                  title: pStepTitle.trim(),
                  instruction: pStepInstruction.trim(),
                },
              ],
              chemicals,
              equipment,
            }
          : undefined,
      });

      setShowCreateProtoModal(false);
      setDetailProtocol(res.protocol);
      await loadProtocolsList();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('eln.error.createProtocolFailed'));
    } finally {
      setFormSaving(false);
    }
  }

  async function handleCreateProtocolVersion() {
    if (!detailProtocol) return;
    setFormSaving(true);
    setFormError(null);
    try {
      const validSteps = vSteps
        .filter((s) => s.title.trim() && s.instruction.trim())
        .map((s, idx) => ({ ...s, stepNumber: idx + 1 }));
      const chemicals = vChemicalsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((name) => ({ name }));
      const equipment = vEquipmentText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((name) => ({ name }));

      const res = await createProtocolVersionApi(detailProtocol.id, {
        changeSummary: vChangeSummary.trim() || null,
        steps: validSteps,
        chemicals,
        equipment,
        notes: vNotes.trim() || null,
        activateProtocol: vActivate,
      });
      setDetailProtocol(res.protocol);
      setShowNewVersionModal(false);
      await loadProtocolsList();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('eln.error.createVersionFailed'));
    } finally {
      setFormSaving(false);
    }
  }

  async function handleUpdateProtocolStatus(protoId: string, status: ProtocolStatus) {
    try {
      const res = await updateProtocolApi(protoId, { status });
      setDetailProtocol(res.protocol);
      await loadProtocolsList();
    } catch (err) {
      setProtoError(err instanceof Error ? err.message : t('eln.error.updateProtocolStatusFailed'));
    }
  }

  return (
    <section className="card eln-section">
      <div className="section-header-row eln-header-row">
        <div>
          <h2 className="section-title">{t('eln.heading')}</h2>
          <p className="muted-text">
            {t('eln.subtitle')}
          </p>
        </div>
        <div className="eln-header-actions">
          {subView === 'entries' && canWrite && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => openCreateEntryModal()}
            >
              {t('eln.actions.newEntry')}
            </button>
          )}
          {subView === 'protocols' && canWrite && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setFormError(null);
                setPCode(`PRT-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`);
                setPTitle('');
                setPPurpose('');
                setPDescription('');
                setPOrganism('');
                setPStepTitle('');
                setPStepInstruction('');
                setPChemicalsText('');
                setPEquipmentText('');
                setShowCreateProtoModal(true);
              }}
            >
              {t('eln.actions.newProtocol')}
            </button>
          )}
        </div>
      </div>

      <div className="eln-subnav" role="tablist" aria-label={t('eln.subnav.ariaLabel')}>
        <button
          type="button"
          className={`detail-subtab-btn ${subView === 'entries' ? 'active' : ''}`}
          onClick={() => setSubView('entries')}
        >
          {t('eln.subnav.entries', { count: entriesTotal })}
        </button>
        <button
          type="button"
          className={`detail-subtab-btn ${subView === 'protocols' ? 'active' : ''}`}
          onClick={() => setSubView('protocols')}
        >
          {t('eln.subnav.protocols', { count: protocols.length })}
        </button>
      </div>

      {subView === 'entries' ? (
        <>
          <div className="filter-bar eln-filter-bar">
            <input
              type="search"
              className="ui-input"
              placeholder={t('eln.entries.searchPlaceholder')}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <select
              className="ui-select"
              value={experimentFilter}
              onChange={(e) => {
                setExperimentFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('eln.entries.filter.allExperiments')}</option>
              {experiments.map((exp) => (
                <option key={exp.id} value={exp.id}>
                  {exp.experimentCode} — {exp.title}
                </option>
              ))}
            </select>
            <select
              className="ui-select"
              value={entryTypeFilter}
              onChange={(e) => {
                setEntryTypeFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('eln.entries.filter.allTypes')}</option>
              {(Object.entries(ENTRY_TYPE_KEYS) as Array<[ElnEntryType, TranslationKey]>).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
            <select
              className="ui-select"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('eln.entries.filter.allStatuses')}</option>
              <option value="draft">{t('eln.entryStatus.draft')}</option>
              <option value="finalized">{t('eln.entryStatus.finalized')}</option>
              <option value="archived">{t('eln.entryStatus.archived')}</option>
            </select>
            <select
              className="ui-select"
              value={creatorFilter}
              onChange={(e) => {
                setCreatorFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('eln.entries.filter.allUsers')}</option>
              {labMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.fullName}
                </option>
              ))}
            </select>
            <input
              type="date"
              className="ui-input"
              title={t('eln.entries.filter.dateFromTitle')}
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
            />
            <input
              type="date"
              className="ui-input"
              title={t('eln.entries.filter.dateToTitle')}
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
            />
          </div>

          {entriesError && <div className="alert alert-error">{entriesError}</div>}

          {entriesLoading ? (
            <p className="muted-text">{t('eln.entries.loading')}</p>
          ) : entries.length === 0 ? (
            <div className="empty-state">
              <p>{t('eln.entries.empty')}</p>
            </div>
          ) : (
            <div className="eln-split-layout" data-testid="eln-split-view">
              {/* Left Pane: Compact Entry List */}
              <div className="eln-split-list">
                <div className="eln-list-items">
                  {entries.map((entry) => {
                    const isActive = detailEntry?.id === entry.id;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`eln-list-item ${isActive ? 'active' : ''}`}
                        onClick={() => void openEntryDetail(entry.id)}
                      >
                        <div className="eln-list-item-top">
                          <code className="mono-code">{entry.entryCode}</code>
                          <div className="eln-list-item-badges">
                            {entry.isCorrection && (
                              <span className="badge badge-warning">{t('eln.entries.correctionBadge')}</span>
                            )}
                            <span className={`badge badge-eln-${entry.status}`}>
                              {t(ENTRY_STATUS_KEYS[entry.status])}
                            </span>
                          </div>
                        </div>
                        <div className="eln-list-item-title">{entry.title}</div>
                        <div className="eln-list-item-meta">
                          <span>{t(ENTRY_TYPE_KEYS[entry.entryType])}</span>
                          <span>·</span>
                          <span className="mono-code">{entry.experimentCode}</span>
                          {entry.protocolCode && (
                            <>
                              <span>·</span>
                              <span className="mono-code">
                                {entry.protocolCode} v{entry.protocolVersionNumber}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="eln-list-item-foot">
                          <span>{entry.createdByName}</span>
                          <span className="tabular-nums">{formatDateTime(entry.recordedAt)}</span>
                        </div>
                        {entry.linkedSamples.length > 0 && (
                          <div className="eln-list-item-samples">
                            <span className="badge badge-neutral tabular-nums">
                              {t('eln.entries.linkedSamplesCount', { count: entry.linkedSamples.length })}
                            </span>
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {entriesTotalPages > 1 && (
                  <div className="pagination-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      {t('eln.pagination.prev')}
                    </button>
                    <span className="muted-text tabular-nums">
                      {t('eln.pagination.pageInfo', { page, totalPages: entriesTotalPages })}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={page >= entriesTotalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      {t('eln.pagination.next')}
                    </button>
                  </div>
                )}
              </div>

              {/* Right Pane: Clean Document Reading / Editing Surface */}
              <div className="eln-split-detail">
                {detailLoading && !detailEntry ? (
                  <div className="eln-doc-placeholder">
                    <p className="muted-text">{t('eln.detail.loading')}</p>
                  </div>
                ) : !detailEntry ? (
                  <div className="eln-doc-placeholder">
                    <p className="muted-text">
                      {t('eln.detail.selectPrompt')}
                    </p>
                  </div>
                ) : (
                  <article className="eln-doc-surface">
                    <header className="eln-doc-header">
                      <div>
                        <div className="eln-badges-row">
                          <code className="mono-code">{detailEntry.entryCode}</code>
                          <span className={`badge badge-eln-${detailEntry.status}`}>
                            {t(ENTRY_STATUS_KEYS[detailEntry.status])}
                          </span>
                          <span className="badge badge-neutral">
                            {t(ENTRY_TYPE_KEYS[detailEntry.entryType])}
                          </span>
                          {detailEntry.isCorrection && (
                            <span className="badge badge-warning">{t('eln.detail.correctionBadge')}</span>
                          )}
                        </div>
                        <h3 className="eln-doc-title">{detailEntry.title}</h3>
                      </div>

                      <div className="ui-action-row">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          data-testid="eln-export-pdf-btn"
                          onClick={() => void handleExportElnPdf(detailEntry.id)}
                        >
                          {t('eln.detail.exportPdfBtn')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          data-testid="eln-esign-btn"
                          onClick={() =>
                            setEsignTarget({
                              entryId: detailEntry.id,
                              label: `${detailEntry.entryCode} — ${detailEntry.title}`,
                              forFinalize: false,
                            })
                          }
                        >
                          {t('eln.detail.esignBtn')}
                        </button>
                        {canWrite && detailEntry.status === 'draft' && (
                          <>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openEditDraftModal(detailEntry)}
                            >
                              {t('eln.detail.editDraftBtn')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void handleFinalizeDetail(detailEntry.id)}
                            >
                              {t('eln.detail.finalizeBtn')}
                            </button>
                          </>
                        )}
                        {canWrite && detailEntry.status === 'finalized' && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => openCorrectionModal(detailEntry)}
                          >
                            {t('eln.detail.createCorrectionBtn')}
                          </button>
                        )}
                        {canWrite && detailEntry.status !== 'archived' && (
                          <button
                            type="button"
                            className="ui-btn-danger-outline"
                            onClick={() => {
                              setArchiveTarget(detailEntry);
                              setArchiveReason('');
                            }}
                          >
                            {t('eln.detail.archiveBtn')}
                          </button>
                        )}
                        {isAdmin && detailEntry.status !== 'draft' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            data-testid="eln-reopen-btn"
                            disabled={reopeningEntry}
                            onClick={async () => {
                              setReopeningEntry(true);
                              setEntriesError(null);
                              try {
                                const res = await reopenElnEntryApi(detailEntry.id);
                                setDetailEntry(res.entry);
                                await loadEntries();
                              } catch (err) {
                                setEntriesError(
                                  err instanceof Error ? err.message : t('api.error.requestFailed')
                                );
                              } finally {
                                setReopeningEntry(false);
                              }
                            }}
                          >
                            {t('adminCrud.actions.reopenDraft')}
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            className="ui-btn-danger"
                            data-testid="eln-delete-btn"
                            onClick={() => setDeletingEntry(detailEntry)}
                          >
                            {t('adminCrud.actions.delete')}
                          </button>
                        )}
                      </div>
                    </header>

                    {detailEntry.status === 'finalized' && (
                      <div className="alert alert-info">
                        {t('eln.detail.finalizedBanner', {
                          date: formatDateTime(detailEntry.finalizedAt),
                          user: detailEntry.finalizedByName ?? '—',
                        })}
                      </div>
                    )}

                    {detailEntry.isCorrection && detailEntry.correctsEntryCode && (
                      <div className="alert alert-warning">
                        <strong>{t('eln.detail.correctedEntryLabel')}</strong>{' '}
                        <button
                          type="button"
                          className="link-button"
                          onClick={() =>
                            detailEntry.correctsEntryId &&
                            void openEntryDetail(detailEntry.correctsEntryId)
                          }
                        >
                          {detailEntry.correctsEntryCode} — {detailEntry.correctsEntryTitle}
                        </button>
                        <br />
                        <strong>{t('eln.detail.correctionReasonLabel')}</strong> {detailEntry.correctionReason}
                      </div>
                    )}

                    <div className="detail-grid">
                      <div>
                        <span className="detail-label">{t('eln.detail.experimentLabel')}</span>{' '}
                        {onNavigateToExperiment ? (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => onNavigateToExperiment(detailEntry.experimentId)}
                          >
                            <span className="mono-code">{detailEntry.experimentCode}</span> —{' '}
                            {detailEntry.experimentTitle}
                          </button>
                        ) : (
                          `${detailEntry.experimentCode} — ${detailEntry.experimentTitle}`
                        )}
                      </div>
                      <div>
                        <span className="detail-label">{t('eln.detail.recordedAtLabel')}</span>{' '}
                        <span className="tabular-nums">{formatDateTime(detailEntry.recordedAt)}</span>
                      </div>
                      <div>
                        <span className="detail-label">{t('eln.detail.protocolLabel')}</span>{' '}
                        {detailEntry.protocolCode
                          ? `${detailEntry.protocolCode} — ${detailEntry.protocolTitle} (v${detailEntry.protocolVersionNumber})`
                          : t('eln.detail.notSpecified')}
                      </div>
                      <div>
                        <span className="detail-label">{t('eln.detail.createdByLabel')}</span> {detailEntry.createdByName} (
                        <span className="tabular-nums">{formatDateTime(detailEntry.createdAt)}</span>)
                      </div>
                    </div>

                    {/* Linked Sample & Equipment Chips Summary Strip */}
                    {(detailEntry.linkedSamples.length > 0 || entryEquipmentLogs.length > 0) && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.linkedSamplesAndEquipment')}</h4>
                        <div className="eln-sample-chips">
                          {detailEntry.linkedSamples.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              className="chip-btn"
                              onClick={() => {
                                if (onNavigateToSample) {
                                  onNavigateToSample(s.sampleId);
                                }
                              }}
                            >
                              <span className="mono-code">{s.sampleCode}</span> · {s.sampleName}
                            </button>
                          ))}
                          {entryEquipmentLogs.map((u) => (
                            <button
                              key={u.id}
                              type="button"
                              className="chip-btn chip-btn-equipment"
                              onClick={() => {
                                if (onNavigateToEquipment) {
                                  onNavigateToEquipment(u.equipmentId);
                                }
                              }}
                            >
                              <span className="mono-code">{u.equipmentCode}</span> · {u.equipmentName}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="eln-detail-block">
                      <h4>{t('eln.detail.contentHeading')}</h4>
                      <pre className="eln-content-pre">{detailEntry.content || '—'}</pre>
                    </div>

                    {detailEntry.materialsAndEquipment && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.materialsHeading')}</h4>
                        <p>{detailEntry.materialsAndEquipment}</p>
                      </div>
                    )}

                    {detailEntry.observationsAndResults && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.observationsHeading')}</h4>
                        <p>{detailEntry.observationsAndResults}</p>
                      </div>
                    )}

                    {detailEntry.measurements.length > 0 && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.measurementsHeading')}</h4>
                        <div className="table-responsive">
                          <table className="data-table data-table-dense">
                            <thead>
                              <tr>
                                <th>{t('eln.detail.measurements.parameter')}</th>
                                <th className="text-right">{t('eln.detail.measurements.value')}</th>
                                <th>{t('eln.detail.measurements.unit')}</th>
                                <th>{t('eln.detail.measurements.notes')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {detailEntry.measurements.map((m, i) => (
                                <tr key={i}>
                                  <td>{m.parameterName}</td>
                                  <td className="text-right tabular-nums">
                                    <strong>{m.value}</strong>
                                  </td>
                                  <td>{m.unit ?? '—'}</td>
                                  <td>{m.notes ?? '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {detailEntry.tags.length > 0 && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.tagsHeading')}</h4>
                        <div className="eln-sample-chips">
                          {detailEntry.tags.map((tag) => (
                            <span key={tag} className="badge badge-neutral">
                              #{tag}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {detailEntry.corrections.length > 0 && (
                      <div className="eln-detail-block">
                        <h4>
                          {t('eln.detail.correctionsHeading', { count: detailEntry.corrections.length })}
                        </h4>
                        <ul className="eln-correction-list">
                          {detailEntry.corrections.map((c) => (
                            <li key={c.id}>
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => void openEntryDetail(c.id)}
                              >
                                <span className="mono-code">{c.entryCode}</span> — {c.title}
                              </button>{' '}
                              <span className={`badge badge-eln-${c.status}`}>
                                {t(ENTRY_STATUS_KEYS[c.status])}
                              </span>{' '}
                              <span className="muted-text">
                                ({c.createdByName}: {c.correctionReason})
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {entryMovements.length > 0 && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.stockMovementsHeading', { count: entryMovements.length })}</h4>
                        <ul className="eln-correction-list">
                          {entryMovements.map((m) => (
                            <li key={m.id}>
                              {onNavigateToInventory ? (
                                <button
                                  type="button"
                                  className="link-button"
                                  onClick={() => onNavigateToInventory(m.inventoryItemId)}
                                >
                                  {m.itemCode} — {m.itemName}
                                </button>
                              ) : (
                                `${m.itemCode} — ${m.itemName}`
                              )}{' '}
                              · {t('eln.detail.lotLabel')} <code className="mono-code">{m.lotNumber}</code> ·{' '}
                              <strong className="tabular-nums">
                                {m.direction === 1 ? '+' : '-'}
                                {m.quantity} {m.unit}
                              </strong>{' '}
                              <span className="muted-text">({m.performedByName})</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {entryEquipmentLogs.length > 0 && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.equipmentLogsHeading', { count: entryEquipmentLogs.length })}</h4>
                        <ul className="eln-correction-list">
                          {entryEquipmentLogs.map((u) => (
                            <li key={u.id}>
                              {onNavigateToEquipment ? (
                                <button
                                  type="button"
                                  className="link-button"
                                  onClick={() => onNavigateToEquipment(u.equipmentId)}
                                >
                                  {u.equipmentCode} — {u.equipmentName}
                                </button>
                              ) : (
                                `${u.equipmentCode} — ${u.equipmentName}`
                              )}{' '}
                              · {u.purpose} ·{' '}
                              <strong>
                                {u.status === 'completed'
                                  ? t('eln.detail.equipmentStatus.completed')
                                  : t('eln.detail.equipmentStatus.inUse')}
                              </strong>{' '}
                              <span className="muted-text">({u.userName})</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="eln-detail-block">
                      <div className="section-header-inline">
                        <h4>{t('eln.detail.datasetsHeading', { count: entryDatasets.length })}</h4>
                        {onCreateDatasetFromEln && activeLab.role !== 'viewer' && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => {
                              const entryId = detailEntry.id;
                              const expId = detailEntry.experimentId ?? undefined;
                              onCreateDatasetFromEln(entryId, expId);
                            }}
                          >
                            {t('eln.detail.createDatasetBtn')}
                          </button>
                        )}
                      </div>
                      {entryDatasets.length === 0 ? (
                        <p className="muted-text">{t('eln.detail.noDatasets')}</p>
                      ) : (
                        <ul className="eln-correction-list">
                          {entryDatasets.map((ds) => (
                            <li key={ds.id}>
                              {onNavigateToDataset ? (
                                <button
                                  type="button"
                                  className="link-button"
                                  onClick={() => onNavigateToDataset(ds.id)}
                                >
                                  <span className="mono-code">{ds.datasetCode}</span> — {ds.title}
                                </button>
                              ) : (
                                `${ds.datasetCode} — ${ds.title}`
                              )}{' '}
                              · {ds.status} · v{ds.revisionNumber}{' '}
                              <span className="muted-text tabular-nums">
                                {t('eln.detail.observationCount', { count: ds.observationCount })}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {entryAnalyses.length > 0 && (
                      <div className="eln-detail-block">
                        <h4>{t('eln.detail.analysesHeading', { count: entryAnalyses.length })}</h4>
                        <ul className="eln-correction-list">
                          {entryAnalyses.map((an) => (
                            <li key={an.id}>
                              {onNavigateToAnalysis ? (
                                <button
                                  type="button"
                                  className="link-button"
                                  onClick={() => onNavigateToAnalysis(an.id)}
                                >
                                  <span className="mono-code">{an.analysisCode}</span> — {an.title}
                                </button>
                              ) : (
                                `${an.analysisCode} — ${an.title}`
                              )}{' '}
                              · {an.analysisMethod} · <strong>{an.status}</strong>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </article>
                )}
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="filter-bar eln-protocol-filter-bar">
            <input
              type="search"
              className="ui-input"
              placeholder={t('eln.protocols.searchPlaceholder')}
              value={protoSearch}
              onChange={(e) => setProtoSearch(e.target.value)}
            />
            <select
              className="ui-select"
              value={protoCategoryFilter}
              onChange={(e) => setProtoCategoryFilter(e.target.value)}
            >
              <option value="">{t('eln.protocols.filter.allCategories')}</option>
              {Object.entries(PROTOCOL_CATEGORY_KEYS).map(([k, key]) => (
                <option key={k} value={k}>
                  {t(key)}
                </option>
              ))}
            </select>
            <select
              className="ui-select"
              value={protoStatusFilter}
              onChange={(e) => setProtoStatusFilter(e.target.value)}
            >
              <option value="">{t('eln.entries.filter.allStatuses')}</option>
              <option value="draft">{t('eln.protocolStatus.draft')}</option>
              <option value="active">{t('eln.protocolStatus.active')}</option>
              <option value="archived">{t('eln.protocolStatus.archived')}</option>
            </select>
          </div>

          {protoError && <div className="alert alert-error">{protoError}</div>}

          {protoLoading ? (
            <p className="muted-text">{t('eln.protocols.loading')}</p>
          ) : protocols.length === 0 ? (
            <div className="empty-state">
              <p>{t('eln.protocols.empty')}</p>
            </div>
          ) : (
            <div className="eln-split-layout" data-testid="eln-protocols-split-view">
              {/* Left Pane: Protocol List */}
              <div className="eln-split-list">
                <div className="eln-list-items">
                  {protocols.map((proto) => {
                    const isActive = detailProtocol?.id === proto.id;
                    return (
                      <button
                        key={proto.id}
                        type="button"
                        className={`eln-list-item ${isActive ? 'active' : ''}`}
                        onClick={() => void openProtocolDetail(proto.id)}
                      >
                        <div className="eln-list-item-top">
                          <code className="mono-code">{proto.protocolCode}</code>
                          <div className="eln-list-item-badges">
                            <span className="badge badge-neutral tabular-nums">
                              v{proto.currentVersionNumber}
                            </span>
                            <span className={`badge badge-proto-${proto.status}`}>
                              {t(PROTOCOL_STATUS_KEYS[proto.status])}
                            </span>
                          </div>
                        </div>
                        <div className="eln-list-item-title">{proto.title}</div>
                        <div className="eln-list-item-meta">
                          <span>{getProtocolCategoryLabel(proto.category)}</span>
                          {proto.organismOrMaterial && (
                            <>
                              <span>·</span>
                              <span>{formatScientificText(proto.organismOrMaterial)}</span>
                            </>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right Pane: Protocol Document & Versions */}
              <div className="eln-split-detail">
                {protoDetailLoading && !detailProtocol ? (
                  <div className="eln-doc-placeholder">
                    <p className="muted-text">{t('eln.protocols.detail.loading')}</p>
                  </div>
                ) : !detailProtocol ? (
                  <div className="eln-doc-placeholder">
                    <p className="muted-text">
                      {t('eln.protocols.detail.selectPrompt')}
                    </p>
                  </div>
                ) : (
                  <article className="eln-doc-surface">
                    <header className="eln-doc-header">
                      <div>
                        <div className="eln-badges-row">
                          <code className="mono-code">{detailProtocol.protocolCode}</code>
                          <span className={`badge badge-proto-${detailProtocol.status}`}>
                            {t(PROTOCOL_STATUS_KEYS[detailProtocol.status])}
                          </span>
                          <span className="badge badge-neutral tabular-nums">
                            v{detailProtocol.currentVersionNumber}
                          </span>
                        </div>
                        <h3 className="eln-doc-title">{detailProtocol.title}</h3>
                      </div>

                      {canWrite && (
                        <div className="ui-action-row">
                          {detailProtocol.status !== 'active' &&
                            detailProtocol.status !== 'archived' && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() =>
                                  void handleUpdateProtocolStatus(detailProtocol.id, 'active')
                                }
                              >
                                {t('eln.protocols.actions.activate')}
                              </button>
                            )}
                          {isAdmin && (
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid="protocol-delete-btn"
                              onClick={() =>
                                setDeletingProtocol({
                                  id: detailProtocol.id,
                                  protocolCode: detailProtocol.protocolCode,
                                  title: detailProtocol.title,
                                  status: detailProtocol.status,
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          )}
                          {detailProtocol.status !== 'archived' && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                  setFormError(null);
                                  setVChangeSummary('');
                                  setVSteps([
                                    {
                                      stepNumber: 1,
                                      title: '',
                                      instruction: '',
                                      durationMinutes: null,
                                      temperatureC: null,
                                    },
                                  ]);
                                  setVChemicalsText('');
                                  setVEquipmentText('');
                                  setVNotes('');
                                  setShowNewVersionModal(true);
                                }}
                              >
                                {t('eln.protocols.actions.newVersion')}
                              </button>
                              <button
                                type="button"
                                className="ui-btn-danger-outline"
                                onClick={() =>
                                  void handleUpdateProtocolStatus(detailProtocol.id, 'archived')
                                }
                              >
                                {t('eln.detail.archiveBtn')}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </header>

                    <div className="detail-grid">
                      <div>
                        <span className="detail-label">{t('eln.protocols.detail.categoryLabel')}</span>{' '}
                        {getProtocolCategoryLabel(detailProtocol.category)}
                      </div>
                      <div>
                        <span className="detail-label">{t('eln.protocols.detail.organismLabel')}</span>{' '}
                        {detailProtocol.organismOrMaterial
                          ? formatScientificText(detailProtocol.organismOrMaterial)
                          : '—'}
                      </div>
                      <div className="full-width">
                        <span className="detail-label">{t('eln.protocols.detail.purposeLabel')}</span> {detailProtocol.purpose ?? '—'}
                      </div>
                      <div className="full-width">
                        <span className="detail-label">{t('eln.protocols.detail.descriptionLabel')}</span>{' '}
                        {detailProtocol.description ?? '—'}
                      </div>
                    </div>

                    <div className="eln-detail-block">
                      <h4>{t('eln.protocols.detail.versionsHeading', { count: detailProtocol.versions.length })}</h4>
                      {detailProtocol.versions.length === 0 ? (
                        <p className="muted-text">{t('eln.protocols.detail.noVersions')}</p>
                      ) : (
                        <div className="eln-versions-list">
                          {detailProtocol.versions.map((v) => (
                            <div key={v.id} className="eln-version-card">
                              <div className="eln-version-header">
                                <strong>
                                  {t('eln.protocols.detail.versionTitle', {
                                    version: v.versionNumber,
                                    title: v.titleSnapshot,
                                  })}
                                </strong>
                                <span className="muted-text small-text tabular-nums">
                                  {v.createdByName} · {formatDateTime(v.createdAt)}
                                </span>
                              </div>
                              {v.changeSummary && (
                                <p className="small-text">
                                  <strong>{t('eln.protocols.detail.changeSummaryLabel')}</strong> {v.changeSummary}
                                </p>
                              )}
                              {v.steps.length > 0 && (
                                <ol className="eln-steps-list">
                                  {v.steps.map((s) => (
                                    <li key={s.stepNumber}>
                                      <strong>{s.title}:</strong> {s.instruction}
                                      {(s.durationMinutes || s.temperatureC !== null) && (
                                        <span className="muted-text tabular-nums">
                                          {' '}
                                          ({s.durationMinutes ? t('eln.protocols.detail.durationMinutes', { minutes: s.durationMinutes }) : ''}
                                          {s.durationMinutes && s.temperatureC !== null ? ', ' : ''}
                                          {s.temperatureC !== null && s.temperatureC !== undefined
                                            ? `${s.temperatureC}°C`
                                            : ''}
                                          )
                                        </span>
                                      )}
                                    </li>
                                  ))}
                                </ol>
                              )}
                              {v.chemicals.length > 0 && (
                                <p className="small-text">
                                  <strong>{t('eln.protocols.detail.chemicalsLabel')}</strong>{' '}
                                  {v.chemicals
                                    .map(
                                      (c) =>
                                        `${c.name}${c.concentration ? ` (${c.concentration})` : ''}`
                                    )
                                    .join(', ')}
                                </p>
                              )}
                              {v.equipment.length > 0 && (
                                <p className="small-text">
                                  <strong>{t('eln.protocols.detail.equipmentLabel')}</strong>{' '}
                                  {v.equipment
                                    .map((eq) => `${eq.name}${eq.settings ? ` [${eq.settings}]` : ''}`)
                                    .join(', ')}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Create / Edit / Correction Entry Drawer */}
      {showEntryModal && (
        <Drawer
          open
          onClose={() => setShowEntryModal(false)}
          size="lg"
          title={
            correctionTarget
              ? t('eln.entryDrawer.titleCorrection', { code: correctionTarget.entryCode })
              : editingEntryId
              ? t('eln.entryDrawer.titleEdit')
              : t('eln.entryDrawer.titleCreate')
          }
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={formSaving}
                onClick={() => setShowEntryModal(false)}
              >
                {t('eln.actions.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={formSaving}
                onClick={() => void handleSubmitEntry(false)}
              >
                {t('eln.entryDrawer.saveDraftBtn')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={formSaving}
                onClick={() => void handleSubmitEntry(true)}
              >
                {t('eln.entryDrawer.saveFinalizeBtn')}
              </button>
            </>
          }
        >
          <div className="drawer-section-stack">

            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="form-grid">
              {!editingEntryId && !correctionTarget && (
                <label>
                  {t('eln.entryDrawer.experimentLabel')}
                  <select
                    value={fExperimentId}
                    onChange={(e) => setFExperimentId(e.target.value)}
                    required
                  >
                    <option value="">{t('eln.entryDrawer.experimentPlaceholder')}</option>
                    {experiments.map((exp) => (
                      <option key={exp.id} value={exp.id}>
                        {exp.experimentCode} — {exp.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {!editingEntryId && (
                <label>
                  {t('eln.entryDrawer.entryCodeLabel')}
                  <input
                    type="text"
                    value={fEntryCode}
                    onChange={(e) => setFEntryCode(e.target.value)}
                    required
                  />
                </label>
              )}

              <label>
                {t('eln.entryDrawer.entryTypeLabel')}
                <select
                  value={fEntryType}
                  onChange={(e) => setFEntryType(e.target.value as ElnEntryType)}
                >
                  {(Object.entries(ENTRY_TYPE_KEYS) as Array<[ElnEntryType, TranslationKey]>).map(([k, key]) => (
                    <option key={k} value={k}>
                      {t(key)}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                {t('eln.entryDrawer.recordedAtLabel')}
                <input
                  type="datetime-local"
                  value={fRecordedAt}
                  onChange={(e) => setFRecordedAt(e.target.value)}
                />
              </label>

              <label className="full-width">
                {t('eln.entryDrawer.titleLabel')}
                <input
                  type="text"
                  value={fTitle}
                  onChange={(e) => setFTitle(e.target.value)}
                  required
                />
              </label>

              {correctionTarget && (
                <label className="full-width">
                  {t('eln.entryDrawer.correctionReasonLabel')}
                  <input
                    type="text"
                    placeholder={t('eln.entryDrawer.correctionReasonPlaceholder')}
                    value={fCorrectionReason}
                    onChange={(e) => setFCorrectionReason(e.target.value)}
                    required
                  />
                </label>
              )}

              {!correctionTarget && (
                <>
                  <label>
                    {t('eln.entryDrawer.protocolLabel')}
                    <select
                      value={fProtocolId}
                      onChange={(e) => setFProtocolId(e.target.value)}
                    >
                      <option value="">{t('eln.entryDrawer.protocolPlaceholder')}</option>
                      {protocols
                        .filter((p) => p.currentVersionNumber > 0)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.protocolCode} — {p.title}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    {t('eln.entryDrawer.protocolVersionLabel')}
                    <select
                      value={fProtocolVersionId}
                      onChange={(e) => setFProtocolVersionId(e.target.value)}
                      disabled={!fProtocolId || fProtocolVersions.length === 0}
                    >
                      <option value="">{t('eln.entryDrawer.protocolVersionPlaceholder')}</option>
                      {fProtocolVersions.map((v) => (
                        <option key={v.id} value={v.id}>
                          v{v.versionNumber} {v.changeSummary ? `— ${v.changeSummary}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}

              <label className="full-width">
                {t('eln.entryDrawer.contentLabel')}
                <textarea
                  rows={5}
                  value={fContent}
                  onChange={(e) => setFContent(e.target.value)}
                  placeholder={t('eln.entryDrawer.contentPlaceholder')}
                />
              </label>

              <label className="full-width">
                {t('eln.entryDrawer.materialsLabel')}
                <textarea
                  rows={2}
                  value={fMaterialsAndEquipment}
                  onChange={(e) => setFMaterialsAndEquipment(e.target.value)}
                />
              </label>

              <label className="full-width">
                {t('eln.entryDrawer.observationsLabel')}
                <textarea
                  rows={3}
                  value={fObservationsAndResults}
                  onChange={(e) => setFObservationsAndResults(e.target.value)}
                />
              </label>
            </div>

            <div className="eln-measurements-editor">
              <div className="section-header-row">
                <h4>{t('eln.detail.measurementsHeading')}</h4>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setFMeasurements((prev) => [
                      ...prev,
                      { parameterName: '', value: '', unit: '', notes: '' },
                    ])
                  }
                >
                  {t('eln.entryDrawer.addMeasurementBtn')}
                </button>
              </div>
              {fMeasurements.map((m, idx) => (
                <div key={idx} className="eln-measurement-row">
                  <input
                    type="text"
                    placeholder={t('eln.entryDrawer.measurementParamPlaceholder')}
                    value={m.parameterName}
                    onChange={(e) =>
                      setFMeasurements((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, parameterName: e.target.value } : row
                        )
                      )
                    }
                  />
                  <input
                    type="text"
                    placeholder={t('eln.entryDrawer.measurementValuePlaceholder')}
                    value={m.value}
                    onChange={(e) =>
                      setFMeasurements((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row))
                      )
                    }
                  />
                  <input
                    type="text"
                    placeholder={t('eln.entryDrawer.measurementUnitPlaceholder')}
                    value={m.unit ?? ''}
                    onChange={(e) =>
                      setFMeasurements((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, unit: e.target.value } : row))
                      )
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() =>
                      setFMeasurements((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    {t('eln.actions.delete')}
                  </button>
                </div>
              ))}
            </div>

            <div className="eln-detail-block">
              <h4>{t('eln.entryDrawer.linkedSamplesHeading')}</h4>
              <div className="eln-sample-checkboxes">
                {samples
                  .filter((s) => s.status !== 'archived')
                  .map((s) => {
                    const checked = fSampleIds.includes(s.id);
                    return (
                      <label key={s.id} className="checkbox-pill">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setFSampleIds((prev) => [...prev, s.id]);
                            } else {
                              setFSampleIds((prev) => prev.filter((id) => id !== s.id));
                            }
                          }}
                        />
                        <span>
                          {s.sampleCode} — {s.name}
                        </span>
                      </label>
                    );
                  })}
              </div>
            </div>

            <label className="full-width">
              {t('eln.entryDrawer.tagsLabel')}
              <input
                type="text"
                placeholder={t('eln.entryDrawer.tagsPlaceholder')}
                value={fTagsText}
                onChange={(e) => setFTagsText(e.target.value)}
              />
            </label>
          </div>
        </Drawer>
      )}

      {/* Archive Entry Modal */}
      {archiveTarget && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setArchiveTarget(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>{t('eln.archiveModal.title', { code: archiveTarget.entryCode })}</h3>
            <p className="muted-text">
              {t('eln.archiveModal.description')}
            </p>
            <label>
              {t('eln.archiveModal.reasonLabel')}
              <textarea
                rows={3}
                value={archiveReason}
                onChange={(e) => setArchiveReason(e.target.value)}
              />
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setArchiveTarget(null)}
              >
                {t('eln.archiveModal.dismissBtn')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmArchive()}
              >
                {t('eln.detail.archiveBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Protocol Drawer */}
      {showCreateProtoModal && (
        <Drawer
          open
          onClose={() => setShowCreateProtoModal(false)}
          size="lg"
          title={t('eln.protocolDrawer.title')}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowCreateProtoModal(false)}
              >
                {t('eln.actions.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={formSaving}
                onClick={() => void handleCreateProtocol()}
              >
                {t('eln.protocolDrawer.saveBtn')}
              </button>
            </>
          }
        >
          <div className="drawer-section-stack">
            {formError && <div className="alert alert-error">{formError}</div>}
            <div className="form-grid">
              <label>
                {t('eln.protocolDrawer.codeLabel')}
                <input type="text" value={pCode} onChange={(e) => setPCode(e.target.value)} />
              </label>
              <label>
                {t('eln.protocolDrawer.categoryLabel')}
                <select value={pCategory} onChange={(e) => setPCategory(e.target.value)}>
                  {Object.entries(PROTOCOL_CATEGORY_KEYS).map(([k, key]) => (
                    <option key={k} value={k}>
                      {t(key)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="full-width">
                {t('eln.protocolDrawer.titleLabel')}
                <input type="text" value={pTitle} onChange={(e) => setPTitle(e.target.value)} />
              </label>
              <label>
                {t('eln.protocolDrawer.organismLabel')}
                <input
                  type="text"
                  value={pOrganism}
                  onChange={(e) => setPOrganism(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.initialStatusLabel')}
                <select
                  value={pStatus}
                  onChange={(e) => setPStatus(e.target.value as 'draft' | 'active')}
                >
                  <option value="draft">{t('eln.protocolStatus.draft')}</option>
                  <option value="active">{t('eln.protocolStatus.active')}</option>
                </select>
              </label>
              <label className="full-width">
                {t('eln.protocolDrawer.purposeLabel')}
                <textarea rows={2} value={pPurpose} onChange={(e) => setPPurpose(e.target.value)} />
              </label>
              <label className="full-width">
                {t('eln.protocolDrawer.descriptionLabel')}
                <textarea
                  rows={2}
                  value={pDescription}
                  onChange={(e) => setPDescription(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.firstStepTitleLabel')}
                <input
                  type="text"
                  value={pStepTitle}
                  onChange={(e) => setPStepTitle(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.stepInstructionLabel')}
                <input
                  type="text"
                  value={pStepInstruction}
                  onChange={(e) => setPStepInstruction(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.chemicalsLabel')}
                <textarea
                  rows={2}
                  value={pChemicalsText}
                  onChange={(e) => setPChemicalsText(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.equipmentLabel')}
                <textarea
                  rows={2}
                  value={pEquipmentText}
                  onChange={(e) => setPEquipmentText(e.target.value)}
                />
              </label>
            </div>
          </div>
        </Drawer>
      )}

      {/* New Protocol Version Drawer */}
      {showNewVersionModal && detailProtocol && (
        <Drawer
          open
          onClose={() => setShowNewVersionModal(false)}
          size="lg"
          title={t('eln.versionDrawer.title', {
            code: detailProtocol.protocolCode,
            version: detailProtocol.currentVersionNumber + 1,
          })}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowNewVersionModal(false)}
              >
                {t('eln.actions.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={formSaving}
                onClick={() => void handleCreateProtocolVersion()}
              >
                {t('eln.versionDrawer.publishBtn')}
              </button>
            </>
          }
        >
          <div className="drawer-section-stack">
            {formError && <div className="alert alert-error">{formError}</div>}
            <p className="muted-text small-text">
              {t('eln.versionDrawer.immutabilityNote')}
            </p>
            <div className="form-grid">
              <label className="full-width">
                {t('eln.versionDrawer.changeSummaryLabel')}
                <input
                  type="text"
                  value={vChangeSummary}
                  onChange={(e) => setVChangeSummary(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.chemicalsLabel')}
                <textarea
                  rows={2}
                  value={vChemicalsText}
                  onChange={(e) => setVChemicalsText(e.target.value)}
                />
              </label>
              <label>
                {t('eln.protocolDrawer.equipmentLabel')}
                <textarea
                  rows={2}
                  value={vEquipmentText}
                  onChange={(e) => setVEquipmentText(e.target.value)}
                />
              </label>
              <label className="full-width">
                {t('eln.versionDrawer.notesLabel')}
                <textarea rows={2} value={vNotes} onChange={(e) => setVNotes(e.target.value)} />
              </label>
            </div>
            <div className="eln-measurements-editor">
              <div className="section-header-row">
                <h4>{t('eln.versionDrawer.stepsHeading')}</h4>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setVSteps((prev) => [
                      ...prev,
                      {
                        stepNumber: prev.length + 1,
                        title: '',
                        instruction: '',
                        durationMinutes: null,
                        temperatureC: null,
                      },
                    ])
                  }
                >
                  {t('eln.versionDrawer.addStepBtn')}
                </button>
              </div>
              {vSteps.map((s, idx) => (
                <div key={idx} className="eln-measurement-row">
                  <input
                    type="text"
                    placeholder={t('eln.versionDrawer.stepTitlePlaceholder')}
                    value={s.title}
                    onChange={(e) =>
                      setVSteps((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row))
                      )
                    }
                  />
                  <input
                    type="text"
                    placeholder={t('eln.versionDrawer.stepInstructionPlaceholder')}
                    value={s.instruction}
                    onChange={(e) =>
                      setVSteps((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, instruction: e.target.value } : row
                        )
                      )
                    }
                  />
                  <input
                    type="number"
                    placeholder={t('eln.versionDrawer.stepDurationPlaceholder')}
                    value={s.durationMinutes ?? ''}
                    onChange={(e) =>
                      setVSteps((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                durationMinutes: e.target.value ? Number(e.target.value) : null,
                              }
                            : row
                        )
                      )
                    }
                  />
                </div>
              ))}
            </div>
            <label className="checkbox-pill">
              <input
                type="checkbox"
                checked={vActivate}
                onChange={(e) => setVActivate(e.target.checked)}
              />
              <span>{t('eln.versionDrawer.activateLabel')}</span>
            </label>
          </div>
        </Drawer>
      )}

      <ElectronicSignatureModal
        open={Boolean(esignTarget)}
        onClose={() => setEsignTarget(null)}
        entityType="eln_entry"
        entityId={esignTarget?.entryId ?? ''}
        entityLabel={esignTarget?.label ?? ''}
        defaultMeaning="approved"
        onSubmitInline={
          esignTarget?.forFinalize
            ? async (sig) => {
                await handleFinalizeDetail(esignTarget.entryId, sig);
              }
            : undefined
        }
      />

      <AdminDeleteConfirmDrawer
        open={Boolean(deletingEntry)}
        onClose={() => setDeletingEntry(null)}
        itemLabel={
          deletingEntry ? `${deletingEntry.entryCode} — ${deletingEntry.title}` : ''
        }
        testIdPrefix="eln"
        onConfirmDelete={async (force) => {
          if (!deletingEntry) return;
          const target = deletingEntry;
          await deleteElnEntryApi(target.id, { force });
          if (detailEntry?.id === target.id) {
            setDetailEntry(null);
          }
          await loadEntries();
        }}
        onArchiveInstead={
          deletingEntry && deletingEntry.status !== 'archived'
            ? async () => {
                const target = deletingEntry;
                const res = await archiveElnEntryApi(target.id, null);
                setDetailEntry(res.entry);
                await loadEntries();
              }
            : undefined
        }
      />

      <AdminDeleteConfirmDrawer
        open={Boolean(deletingProtocol)}
        onClose={() => setDeletingProtocol(null)}
        itemLabel={
          deletingProtocol ? `${deletingProtocol.protocolCode} — ${deletingProtocol.title}` : ''
        }
        testIdPrefix="protocol"
        onConfirmDelete={async (force) => {
          if (!deletingProtocol) return;
          const target = deletingProtocol;
          await deleteProtocolApi(target.id, { force });
          if (detailProtocol?.id === target.id) {
            setDetailProtocol(null);
          }
          await loadProtocolsList();
        }}
        onArchiveInstead={
          deletingProtocol && deletingProtocol.status !== 'archived'
            ? async () => {
                await handleUpdateProtocolStatus(deletingProtocol.id, 'archived');
              }
            : undefined
        }
      />
    </section>
  );
}
