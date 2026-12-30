import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiClientError,
  bulkAddWorklistItemsApi,
  bulkUpdateWorklistResultsApi,
  commitWorklistToDatasetApi,
  commitWorklistToRunApi,
  createWorklistApi,
  deleteWorklistApi,
  deleteWorklistItemApi,
  fetchAnalyticalMethodsApi,
  fetchAnalyticalRunsApi,
  fetchSamples,
  fetchUnitsApi,
  getWorklistDetailApi,
  listDatasetsApi,
  listEquipmentApi,
  listWorklistsApi,
  updateWorklistApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  BulkResultUpdateItemInput,
  DatasetSummaryItem,
  EquipmentSummaryItem,
  InlineSignaturePayload,
  ProjectSummaryItem,
  SampleItem,
  UnitDefinitionItem,
  WellRole,
  WorklistItemRecord,
  WorklistItemStatus,
  WorklistQcFlag,
  WorklistStatus,
  WorklistSummaryItem,
  WorklistType,
} from '../types/api.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import { ElectronicSignatureModal } from './ElectronicSignatureModal.js';
import { InstrumentParserDrawer } from './InstrumentParserDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { UiSelect } from './ui/UiSelect.js';
import { supportsSvgDom } from '../utils/domEnv.js';

export interface WorklistsSectionProps {
  activeLab: ActiveLabContext;
  projects: ProjectSummaryItem[];
  canWrite: boolean;
}

const WORKLIST_TYPE_KEYS: Record<WorklistType, TranslationKey> = {
  plate_96: 'worklists.type.plate_96',
  plate_384: 'worklists.type.plate_384',
  analytical_batch: 'worklists.type.analytical_batch',
  general_batch: 'worklists.type.general_batch',
};

const WORKLIST_STATUS_KEYS: Record<WorklistStatus, TranslationKey> = {
  draft: 'worklists.status.draft',
  in_progress: 'worklists.status.in_progress',
  completed: 'worklists.status.completed',
  approved: 'worklists.status.approved',
  cancelled: 'worklists.status.cancelled',
};

const WORKLIST_STATUS_BADGE: Record<WorklistStatus, string> = {
  draft: 'badge-slate',
  in_progress: 'badge-blue',
  completed: 'badge-purple',
  approved: 'badge-green',
  cancelled: 'badge-red',
};

const WELL_ROLE_KEYS: Record<WellRole, TranslationKey> = {
  sample: 'worklists.wellRole.sample',
  blank: 'worklists.wellRole.blank',
  standard: 'worklists.wellRole.standard',
  control: 'worklists.wellRole.control',
  duplicate: 'worklists.wellRole.duplicate',
};

const ITEM_STATUS_KEYS: Record<WorklistItemStatus, TranslationKey> = {
  pending: 'worklists.itemStatus.pending',
  measured: 'worklists.itemStatus.measured',
  verified: 'worklists.itemStatus.verified',
  rejected: 'worklists.itemStatus.rejected',
};

const QC_FLAG_KEYS: Record<WorklistQcFlag, TranslationKey> = {
  not_evaluated: 'worklists.qcFlag.not_evaluated',
  pass: 'worklists.qcFlag.pass',
  warn: 'worklists.qcFlag.warn',
  fail: 'worklists.qcFlag.fail',
};

function rowIndexToAlpha(rowIndex: number): string {
  let n = rowIndex;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

interface ItemEditDraft {
  measuredValue: string;
  qcFlag: WorklistQcFlag;
  status: WorklistItemStatus;
  notes: string;
}

export const WorklistsSection: React.FC<WorklistsSectionProps> = ({
  activeLab,
  projects,
  canWrite,
}) => {
  const { t } = useI18n();
  const isAdmin = activeLab.role === 'lab_admin';
  const [worklists, setWorklists] = useState<WorklistSummaryItem[]>([]);
  const [selectedWorklistId, setSelectedWorklistId] = useState<string | null>(null);
  const [detailWorklist, setDetailWorklist] = useState<WorklistSummaryItem | null>(null);
  const [items, setItems] = useState<WorklistItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<WorklistStatus | ''>('');
  const [searchText, setSearchText] = useState('');

  // View mode: table vs plate
  const [viewMode, setViewMode] = useState<'table' | 'plate'>('table');
  const [selectedWellCoord, setSelectedWellCoord] = useState<{
    row: number;
    col: number;
    label: string;
  } | null>(null);

  // Dirty inline edits keyed by item.id
  const [draftEdits, setDraftEdits] = useState<Record<string, ItemEditDraft>>({});
  const [savingBulkResults, setSavingBulkResults] = useState(false);

  // Reference options
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [equipmentList, setEquipmentList] = useState<EquipmentSummaryItem[]>([]);
  const [datasets, setDatasets] = useState<DatasetSummaryItem[]>([]);
  const [analyticalMethods, setAnalyticalMethods] = useState<Array<Record<string, unknown>>>([]);
  const [analyticalRuns, setAnalyticalRuns] = useState<Array<Record<string, unknown>>>([]);
  const [units, setUnits] = useState<UnitDefinitionItem[]>([]);

  // Drawers & Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createForm, setCreateForm] = useState({
    code: '',
    title: '',
    worklistType: 'plate_96' as WorklistType,
    projectId: '',
    equipmentId: '',
    analyticalMethodId: '',
    notes: '',
  });

  const [bulkAddOpen, setBulkAddOpen] = useState(false);
  const [bulkAddSubmitting, setBulkAddSubmitting] = useState(false);
  const [selectedSampleIds, setSelectedSampleIds] = useState<string[]>([]);
  const [bulkAutoAssign, setBulkAutoAssign] = useState(true);
  const [bulkBlankCount, setBulkBlankCount] = useState('1');
  const [bulkStandardCount, setBulkStandardCount] = useState('1');
  const [bulkControlCount, setBulkControlCount] = useState('1');
  const [bulkAnalyteName, setBulkAnalyteName] = useState('');
  const [bulkUnitText, setBulkUnitText] = useState('');

  const [parserDrawerOpen, setParserDrawerOpen] = useState(false);

  const [commitDrawerOpen, setCommitDrawerOpen] = useState(false);
  const [commitTargetKind, setCommitTargetKind] = useState<'dataset' | 'run'>('dataset');
  const [commitDatasetId, setCommitDatasetId] = useState('');
  const [commitRunId, setCommitRunId] = useState('');
  const [commitMethodId, setCommitMethodId] = useState('');
  const [commitUnitId, setCommitUnitId] = useState('');
  const [commitApprove, setCommitApprove] = useState(false);
  const [commitSubmitting, setCommitSubmitting] = useState(false);

  const [esignAction, setEsignAction] = useState<{
    kind: 'commit_dataset' | 'commit_run' | 'approve_worklist';
    label: string;
  } | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editForm, setEditForm] = useState({
    title: '',
    projectId: '',
    equipmentId: '',
    analyticalMethodId: '',
    notes: '',
  });

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteForceConfirm, setDeleteForceConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);

  const [wellAddRole, setWellAddRole] = useState<WellRole>('sample');
  const [wellAddSampleId, setWellAddSampleId] = useState('');
  const [wellAddAnalyte, setWellAddAnalyte] = useState('');
  const [wellAddUnit, setWellAddUnit] = useState('');
  const [wellAddSubmitting, setWellAddSubmitting] = useState(false);

  const loadWorklists = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listWorklistsApi({
        status: statusFilter || undefined,
        search: searchText.trim() || undefined,
      });
      setWorklists(res.worklists);
      setSelectedWorklistId((prev) => {
        if (prev && res.worklists.some((w) => w.id === prev)) return prev;
        return res.worklists[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.loadList'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchText, t]);

  const loadDetail = useCallback(async (worklistId: string) => {
    setDetailLoading(true);
    setError(null);
    try {
      const res = await getWorklistDetailApi(worklistId);
      setDetailWorklist(res.worklist);
      setItems(res.items);
      const nextDrafts: Record<string, ItemEditDraft> = {};
      for (const it of res.items) {
        nextDrafts[it.id] = {
          measuredValue: it.measuredValue !== null ? String(it.measuredValue) : '',
          qcFlag: it.qcFlag,
          status: it.status,
          notes: it.notes ?? '',
        };
      }
      setDraftEdits(nextDrafts);
      if (res.worklist.plateRows && res.worklist.plateCols) {
        setViewMode((prev) => prev);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.loadDetail'));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  const loadReferences = useCallback(async () => {
    const [smpRes, eqRes, dsRes, uRes, mRes, rRes] = await Promise.allSettled([
      fetchSamples({ pageSize: 100 }),
      listEquipmentApi({ pageSize: 100 }),
      listDatasetsApi({ pageSize: 100 }),
      fetchUnitsApi(),
      fetchAnalyticalMethodsApi(),
      fetchAnalyticalRunsApi(),
    ]);
    if (smpRes.status === 'fulfilled') setSamples(smpRes.value.items ?? []);
    if (eqRes.status === 'fulfilled') setEquipmentList(eqRes.value.items ?? []);
    if (dsRes.status === 'fulfilled') setDatasets(dsRes.value.items ?? []);
    if (uRes.status === 'fulfilled') setUnits(uRes.value.units ?? []);
    if (mRes.status === 'fulfilled') setAnalyticalMethods(mRes.value.methods ?? []);
    if (rRes.status === 'fulfilled') setAnalyticalRuns(rRes.value.runs ?? []);
  }, []);

  useEffect(() => {
    void loadWorklists();
    void loadReferences();
  }, [activeLab.id, loadWorklists, loadReferences]);

  useEffect(() => {
    if (selectedWorklistId) {
      void loadDetail(selectedWorklistId);
    } else {
      setDetailWorklist(null);
      setItems([]);
      setDraftEdits({});
    }
  }, [selectedWorklistId, loadDetail]);

  const itemByWellKey = useMemo(() => {
    const map = new Map<string, WorklistItemRecord>();
    for (const it of items) {
      if (it.plateRow !== null && it.plateCol !== null) {
        map.set(`${it.plateRow}:${it.plateCol}`, it);
      }
    }
    return map;
  }, [items]);

  const dirtyItemIds = useMemo(() => {
    const dirty: string[] = [];
    for (const it of items) {
      const draft = draftEdits[it.id];
      if (!draft) continue;
      const origVal = it.measuredValue !== null ? String(it.measuredValue) : '';
      if (
        draft.measuredValue.trim() !== origVal ||
        draft.qcFlag !== it.qcFlag ||
        draft.status !== it.status ||
        draft.notes !== (it.notes ?? '')
      ) {
        dirty.push(it.id);
      }
    }
    return dirty;
  }, [items, draftEdits]);

  const isLocked =
    !canWrite ||
    detailWorklist?.status === 'approved' ||
    detailWorklist?.status === 'cancelled';

  const handleCreateWorklist = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createWorklistApi({
        code: createForm.code.trim(),
        title: createForm.title.trim(),
        worklistType: createForm.worklistType,
        projectId: createForm.projectId || null,
        equipmentId: createForm.equipmentId || null,
        analyticalMethodId: createForm.analyticalMethodId || null,
        notes: createForm.notes.trim() || null,
      });
      setCreateOpen(false);
      setCreateForm({
        code: '',
        title: '',
        worklistType: 'plate_96',
        projectId: '',
        equipmentId: '',
        analyticalMethodId: '',
        notes: '',
      });
      setNotice(t('worklists.notice.created', { code: res.worklist.code }));
      setStatusFilter('');
      setSearchText('');
      setDetailWorklist(res.worklist);
      setItems([]);
      setDraftEdits({});
      setSelectedWorklistId(res.worklist.id);
      const listRes = await listWorklistsApi({});
      setWorklists(listRes.worklists);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.create'));
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleBulkAddItems = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailWorklist) return;

    const payloadItems: Array<{
      sampleId?: string | null;
      wellRole: WellRole;
      analyteName?: string | null;
      unitText?: string | null;
    }> = [];

    const blanks = Math.max(0, Number.parseInt(bulkBlankCount, 10) || 0);
    const standards = Math.max(0, Number.parseInt(bulkStandardCount, 10) || 0);
    const controls = Math.max(0, Number.parseInt(bulkControlCount, 10) || 0);

    for (let i = 0; i < blanks; i += 1) {
      payloadItems.push({
        wellRole: 'blank',
        analyteName: bulkAnalyteName.trim() || null,
        unitText: bulkUnitText.trim() || null,
      });
    }
    for (let i = 0; i < standards; i += 1) {
      payloadItems.push({
        wellRole: 'standard',
        analyteName: bulkAnalyteName.trim() || null,
        unitText: bulkUnitText.trim() || null,
      });
    }
    for (let i = 0; i < controls; i += 1) {
      payloadItems.push({
        wellRole: 'control',
        analyteName: bulkAnalyteName.trim() || null,
        unitText: bulkUnitText.trim() || null,
      });
    }
    for (const sId of selectedSampleIds) {
      payloadItems.push({
        sampleId: sId,
        wellRole: 'sample',
        analyteName: bulkAnalyteName.trim() || null,
        unitText: bulkUnitText.trim() || null,
      });
    }

    if (payloadItems.length === 0) {
      setError(t('worklists.validation.selectAtLeastOneWell'));
      return;
    }

    setBulkAddSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await bulkAddWorklistItemsApi(detailWorklist.id, {
        autoAssignPlate: bulkAutoAssign,
        items: payloadItems,
      });
      setDetailWorklist(res.worklist);
      setItems(res.items);
      const nextDrafts: Record<string, ItemEditDraft> = {};
      for (const it of res.items) {
        nextDrafts[it.id] = {
          measuredValue: it.measuredValue !== null ? String(it.measuredValue) : '',
          qcFlag: it.qcFlag,
          status: it.status,
          notes: it.notes ?? '',
        };
      }
      setDraftEdits(nextDrafts);
      setSelectedSampleIds([]);
      setBulkAddOpen(false);
      setNotice(t('worklists.notice.itemsAdded', { count: res.addedItems.length }));
      void loadWorklists();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.bulkAdd'));
    } finally {
      setBulkAddSubmitting(false);
    }
  };

  const handleSaveBulkResults = async () => {
    if (!detailWorklist || dirtyItemIds.length === 0) return;
    setSavingBulkResults(true);
    setError(null);
    setNotice(null);
    try {
      const updates: BulkResultUpdateItemInput[] = dirtyItemIds.map((id) => {
        const draft = draftEdits[id]!;
        const rawNum = draft.measuredValue.trim().replace(',', '.');
        const parsedVal = rawNum === '' ? null : Number(rawNum);
        if (rawNum !== '' && !Number.isFinite(parsedVal)) {
          throw new Error(
            t('worklists.validation.invalidNumericValue', { value: draft.measuredValue })
          );
        }
        return {
          itemId: id,
          measuredValue: parsedVal,
          qcFlag: draft.qcFlag,
          status: draft.status,
          notes: draft.notes.trim() || null,
        };
      });

      const res = await bulkUpdateWorklistResultsApi(detailWorklist.id, updates);
      setDetailWorklist(res.worklist);
      setItems(res.items);
      const nextDrafts: Record<string, ItemEditDraft> = {};
      for (const it of res.items) {
        nextDrafts[it.id] = {
          measuredValue: it.measuredValue !== null ? String(it.measuredValue) : '',
          qcFlag: it.qcFlag,
          status: it.status,
          notes: it.notes ?? '',
        };
      }
      setDraftEdits(nextDrafts);
      setNotice(t('worklists.notice.resultsSaved', { count: res.updatedCount }));
      void loadWorklists();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.saveResults'));
    } finally {
      setSavingBulkResults(false);
    }
  };

  const handleDeleteItem = async (itemId: string) => {
    if (!detailWorklist) return;
    setError(null);
    try {
      const res = await deleteWorklistItemApi(detailWorklist.id, itemId);
      setDetailWorklist(res.worklist);
      setItems(res.items);
      setNotice(t('worklists.notice.itemDeleted'));
      void loadWorklists();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.deleteItem'));
    }
  };

  const executeCommit = async (signature?: InlineSignaturePayload) => {
    if (!detailWorklist) return;
    setCommitSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      if (commitTargetKind === 'dataset') {
        if (!commitDatasetId) {
          throw new Error(t('worklists.validation.selectTargetDataset'));
        }
        const res = await commitWorklistToDatasetApi(detailWorklist.id, {
          datasetId: commitDatasetId,
          autoCreateVariable: true,
          approveWorklist: commitApprove,
          signature: signature ?? null,
        });
        setDetailWorklist(res.worklist);
        setCommitDrawerOpen(false);
        setNotice(
          t('worklists.notice.committedToDataset', {
            committed: res.committedCount,
            skipped: res.skippedCount,
          })
        );
      } else {
        const res = await commitWorklistToRunApi(detailWorklist.id, {
          analyticalRunId: commitRunId || detailWorklist.analyticalRunId || null,
          analyticalMethodId: commitMethodId || detailWorklist.analyticalMethodId || null,
          unitId: commitUnitId || null,
          approveResults: commitApprove,
          signature: signature ?? null,
        });
        setDetailWorklist(res.worklist);
        setCommitDrawerOpen(false);
        setNotice(
          t('worklists.notice.committedToRun', {
            committed: res.committedCount,
            skipped: res.skippedCount,
          })
        );
      }
      await loadDetail(detailWorklist.id);
      await loadWorklists();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.statusCode === 428 || err.code === 'ELECTRONIC_SIGNATURE_REQUIRED')
      ) {
        setEsignAction({
          kind: commitTargetKind === 'dataset' ? 'commit_dataset' : 'commit_run',
          label: `${detailWorklist.code} — ${detailWorklist.title}`,
        });
        return;
      }
      if (signature) {
        throw err;
      }
      setError(err instanceof Error ? err.message : t('worklists.error.commit'));
    } finally {
      setCommitSubmitting(false);
    }
  };

  const handleApproveWorklist = async (signature?: InlineSignaturePayload) => {
    if (!detailWorklist) return;
    setError(null);
    setNotice(null);
    try {
      const res = await updateWorklistApi(detailWorklist.id, {
        status: 'approved',
        signature: signature ?? null,
      });
      setDetailWorklist(res.worklist);
      setNotice(t('worklists.notice.approved'));
      await loadWorklists();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.statusCode === 428 || err.code === 'ELECTRONIC_SIGNATURE_REQUIRED')
      ) {
        setEsignAction({
          kind: 'approve_worklist',
          label: `${detailWorklist.code} — ${detailWorklist.title}`,
        });
        return;
      }
      if (signature) throw err;
      setError(err instanceof Error ? err.message : t('worklists.error.approve'));
    }
  };

  const handleOpenEditWorklist = () => {
    if (!detailWorklist) return;
    setEditForm({
      title: detailWorklist.title,
      projectId: detailWorklist.projectId ?? '',
      equipmentId: detailWorklist.equipmentId ?? '',
      analyticalMethodId: detailWorklist.analyticalMethodId ?? '',
      notes: detailWorklist.notes ?? '',
    });
    setEditOpen(true);
  };

  const handleUpdateWorklist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailWorklist) return;
    setEditSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await updateWorklistApi(detailWorklist.id, {
        title: editForm.title.trim(),
        projectId: editForm.projectId || null,
        equipmentId: editForm.equipmentId || null,
        analyticalMethodId: editForm.analyticalMethodId || null,
        notes: editForm.notes.trim() || null,
      });
      setDetailWorklist(res.worklist);
      setEditOpen(false);
      setNotice(t('worklists.notice.updated'));
      await loadWorklists();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.update'));
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleReopenDraft = async () => {
    if (!detailWorklist) return;
    setReopening(true);
    setError(null);
    setNotice(null);
    try {
      const res = await updateWorklistApi(detailWorklist.id, { status: 'draft' });
      setDetailWorklist(res.worklist);
      setNotice(t('worklists.notice.reopened'));
      await loadWorklists();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.reopen'));
    } finally {
      setReopening(false);
    }
  };

  const handleDeleteWorklist = async () => {
    if (!detailWorklist) return;
    setDeleteSubmitting(true);
    setDeleteError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await deleteWorklistApi(detailWorklist.id, {
        force: deleteForceConfirm,
      });
      setDeleteOpen(false);
      setDeleteForceConfirm(false);
      setSelectedWorklistId(null);
      setDetailWorklist(null);
      setItems([]);
      setDraftEdits({});
      setNotice(t('worklists.notice.deleted', { code: res.code }));
      await loadWorklists();
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('worklists.error.delete');
      setDeleteError(msg);
      if (
        err instanceof ApiClientError &&
        (err.code === 'WORKLIST_APPROVED_DELETE_REQUIRES_FORCE' ||
          err.code === 'WORKLIST_HAS_LINKED_RESULTS')
      ) {
        return;
      }
      setError(msg);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleQuickAddToWell = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailWorklist || !selectedWellCoord) return;
    setWellAddSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await bulkAddWorklistItemsApi(detailWorklist.id, {
        autoAssignPlate: false,
        items: [
          {
            plateRow: selectedWellCoord.row,
            plateCol: selectedWellCoord.col,
            plateLabel: selectedWellCoord.label,
            wellRole: wellAddRole,
            sampleId: wellAddRole === 'sample' ? wellAddSampleId || null : null,
            analyteName: wellAddAnalyte.trim() || null,
            unitText: wellAddUnit.trim() || null,
          },
        ],
      });
      setDetailWorklist(res.worklist);
      setItems(res.items);
      const nextDrafts: Record<string, ItemEditDraft> = {};
      for (const it of res.items) {
        nextDrafts[it.id] = {
          measuredValue: it.measuredValue !== null ? String(it.measuredValue) : '',
          qcFlag: it.qcFlag,
          status: it.status,
          notes: it.notes ?? '',
        };
      }
      setDraftEdits(nextDrafts);
      setWellAddSampleId('');
      setNotice(t('worklists.notice.wellAdded', { label: selectedWellCoord.label }));
      void loadWorklists();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('worklists.error.bulkAdd'));
    } finally {
      setWellAddSubmitting(false);
    }
  };

  const plateRows = detailWorklist?.plateRows ?? 8;
  const plateCols = detailWorklist?.plateCols ?? 12;
  const selectedWellItem = selectedWellCoord
    ? itemByWellKey.get(`${selectedWellCoord.row}:${selectedWellCoord.col}`) ?? null
    : null;

  return (
    <section className="section-stack" data-testid="worklists-section">
      <div className="section-topbar">
        <div>
          <h2 className="section-title">{t('worklists.title')}</h2>
          <p className="section-desc">{t('worklists.subtitle')}</p>
        </div>
        <div className="ui-action-row">
          {canWrite && (
            <button
              type="button"
              className="primary-btn"
              data-testid="worklist-create-open-btn"
              onClick={() => setCreateOpen(true)}
            >
              {t('worklists.actions.newWorklist')}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="error-banner" role="alert" data-testid="worklist-error-banner">
          {error}
        </div>
      )}
      {notice && (
        <div className="success-banner" role="status" data-testid="worklist-notice-banner">
          {notice}
        </div>
      )}

      {/* Filter Bar */}
      <div className="filter-grid">
        <input
          type="text"
          className="ui-input filter-grid-search"
          placeholder={t('worklists.filters.searchPlaceholder')}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />
        <UiSelect
          className="ui-select"
          testId="worklists-status-filter"
          ariaLabel={t('worklists.filters.allStatuses')}
          value={statusFilter}
          onValueChange={(val) => setStatusFilter(val as WorklistStatus | '')}
          options={[
            { value: '', label: t('worklists.filters.allStatuses') },
            ...(Object.keys(WORKLIST_STATUS_KEYS) as WorklistStatus[]).map((st) => ({
              value: st,
              label: t(WORKLIST_STATUS_KEYS[st]),
            })),
          ]}
        />
      </div>

      <div className="worklists-split-layout">
        {/* Left List */}
        <div className="worklists-list-pane">
          <div className="worklists-pane-header">
            <strong>{t('worklists.list.header', { count: worklists.length })}</strong>
          </div>
          {loading ? (
            <div className="empty-state">{t('worklists.list.loading')}</div>
          ) : worklists.length === 0 ? (
            <div className="empty-state empty-state-compact">
              {supportsSvgDom() && (
                <div className="empty-state-icon" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="2" y="2" width="12" height="12" rx="1.6" />
                    <path d="M5 6h6M5 9.5h4" />
                  </svg>
                </div>
              )}
              <p className="empty-state-message">{t('worklists.list.empty')}</p>
            </div>
          ) : (
            <div className="worklists-card-list">
              {worklists.map((wl) => {
                const active = wl.id === selectedWorklistId;
                return (
                  <button
                    key={wl.id}
                    type="button"
                    data-testid={`worklist-card-${wl.code}`}
                    className={`worklist-list-card${active ? ' active' : ''}`}
                    onClick={() => setSelectedWorklistId(wl.id)}
                  >
                    <div className="worklist-card-top">
                      <span className="mono-code">{wl.code}</span>
                      <span className={`badge ${WORKLIST_STATUS_BADGE[wl.status]}`}>
                        {t(WORKLIST_STATUS_KEYS[wl.status])}
                      </span>
                    </div>
                    <div className="worklist-card-title">{wl.title}</div>
                    <div className="worklist-card-meta">
                      <span>{t(WORKLIST_TYPE_KEYS[wl.worklistType])}</span>
                      <span>
                        {t('worklists.list.measuredProgress', {
                          measured: wl.measuredCount,
                          total: wl.totalItems,
                        })}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail Workspace */}
        <div className="worklists-detail-pane">
          {!detailWorklist ? (
            <div className="empty-state">
              {supportsSvgDom() && (
                <div className="empty-state-icon" aria-hidden="true">
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="2" y="2" width="12" height="12" rx="1.6" />
                    <circle cx="5.2" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
                    <circle cx="8" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
                    <circle cx="10.8" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
                    <circle cx="5.2" cy="8.2" r="0.85" fill="currentColor" stroke="none" />
                    <circle cx="8" cy="8.2" r="0.85" fill="currentColor" stroke="none" />
                    <circle cx="10.8" cy="8.2" r="0.85" fill="currentColor" stroke="none" />
                  </svg>
                </div>
              )}
              <p className="empty-state-message">{t('worklists.detail.selectPrompt')}</p>
            </div>
          ) : detailLoading ? (
            <div className="empty-state">{t('worklists.detail.loading')}</div>
          ) : (
            <>
              <div className="worklist-detail-header">
                <div className="worklist-detail-heading-block">
                  <div className="worklist-card-top worklist-detail-badges-top">
                    <span className="mono-code">{detailWorklist.code}</span>
                    <span className={`badge ${WORKLIST_STATUS_BADGE[detailWorklist.status]}`}>
                      {t(WORKLIST_STATUS_KEYS[detailWorklist.status])}
                    </span>
                    <span className="badge badge-slate">
                      {t(WORKLIST_TYPE_KEYS[detailWorklist.worklistType])}
                    </span>
                  </div>
                  <h3 className="worklist-detail-title">{detailWorklist.title}</h3>
                  <div className="phase2-summary-badges worklist-detail-summary-badges">
                    <span className="badge badge-slate">
                      {t('worklists.detail.badgeWells', { count: detailWorklist.totalItems })}
                    </span>
                    <span className="badge badge-blue">
                      {t('worklists.detail.badgeMeasured', { count: detailWorklist.measuredCount })}
                    </span>
                    <span className="badge badge-green">
                      {t('worklists.detail.badgeVerified', { count: detailWorklist.verifiedCount })}
                    </span>
                    {detailWorklist.failedQcCount > 0 && (
                      <span className="badge badge-red">
                        {t('worklists.detail.badgeQcFail', { count: detailWorklist.failedQcCount })}
                      </span>
                    )}
                  </div>
                </div>

                {/* Mode Switch + Actions */}
                <div className="worklist-toolbar">
                  <div
                    className="worklist-mode-toggle"
                    role="tablist"
                    aria-label={t('worklists.viewMode.ariaLabel')}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === 'table'}
                      data-testid="worklist-view-table-btn"
                      className={`subtab-btn${viewMode === 'table' ? ' active' : ''}`}
                      onClick={() => setViewMode('table')}
                    >
                      {t('worklists.viewMode.table')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === 'plate'}
                      data-testid="worklist-view-plate-btn"
                      className={`subtab-btn${viewMode === 'plate' ? ' active' : ''}`}
                      onClick={() => setViewMode('plate')}
                    >
                      {t('worklists.viewMode.plate')}
                    </button>
                  </div>

                  {!isLocked && (
                    <div className="ui-action-row worklist-detail-actions-wrap">
                      <button
                        type="button"
                        className="secondary-btn btn-sm"
                        data-testid="worklist-bulk-add-btn"
                        onClick={() => setBulkAddOpen(true)}
                      >
                        {t('worklists.actions.bulkAdd')}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn btn-sm"
                        data-testid="worklist-open-parser-btn"
                        onClick={() => setParserDrawerOpen(true)}
                      >
                        {t('worklists.actions.parseInstrumentFile')}
                      </button>
                      <button
                        type="button"
                        className="primary-btn btn-sm"
                        data-testid="worklist-save-results-btn"
                        disabled={savingBulkResults || dirtyItemIds.length === 0}
                        onClick={() => void handleSaveBulkResults()}
                      >
                        {savingBulkResults
                          ? t('worklists.actions.savingResults')
                          : dirtyItemIds.length > 0
                            ? t('worklists.actions.saveResultsWithCount', {
                                count: dirtyItemIds.length,
                              })
                            : t('worklists.actions.saveResults')}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn btn-sm"
                        data-testid="worklist-commit-open-btn"
                        disabled={items.length === 0}
                        onClick={() => {
                          setCommitDatasetId((prev) => prev || datasets[0]?.id || '');
                          setCommitMethodId(detailWorklist.analyticalMethodId ?? '');
                          setCommitRunId(detailWorklist.analyticalRunId ?? '');
                          setCommitUnitId((prev) => prev || units[0]?.id || '');
                          setCommitDrawerOpen(true);
                        }}
                      >
                        {t('worklists.actions.commitTarget')}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn btn-sm"
                        data-testid="worklist-approve-btn"
                        disabled={items.length === 0}
                        title={
                          items.length === 0
                            ? t('worklists.actions.approveDisabledEmpty')
                            : undefined
                        }
                        onClick={() => void handleApproveWorklist()}
                      >
                        {t('worklists.actions.approveWorklist')}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn btn-sm"
                        data-testid="worklist-edit-open-btn"
                        onClick={handleOpenEditWorklist}
                      >
                        {t('worklists.actions.editWorklist')}
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          className="ui-btn-danger-outline btn-sm"
                          data-testid="worklist-delete-open-btn"
                          onClick={() => {
                            setDeleteForceConfirm(false);
                            setDeleteError(null);
                            setDeleteOpen(true);
                          }}
                        >
                          {t('worklists.actions.deleteWorklist')}
                        </button>
                      )}
                    </div>
                  )}

                  {isLocked &&
                    isAdmin &&
                    (detailWorklist.status === 'approved' ||
                      detailWorklist.status === 'cancelled') && (
                      <div className="ui-action-row worklist-detail-actions-wrap">
                        <button
                          type="button"
                          className="secondary-btn btn-sm"
                          data-testid="worklist-reopen-draft-btn"
                          disabled={reopening}
                          onClick={() => void handleReopenDraft()}
                        >
                          {t('worklists.actions.reopenDraft')}
                        </button>
                        <button
                          type="button"
                          className="ui-btn-danger-outline btn-sm"
                          data-testid="worklist-delete-open-btn"
                          onClick={() => {
                            setDeleteForceConfirm(false);
                            setDeleteError(null);
                            setDeleteOpen(true);
                          }}
                        >
                          {t('worklists.actions.deleteWorklist')}
                        </button>
                      </div>
                    )}
                </div>
              </div>

              {/* Table View Mode */}
              {viewMode === 'table' && (
                <div className="table-scroll-x" data-testid="worklist-table-view">
                  {items.length === 0 ? (
                    <div className="empty-state">
                      {isLocked
                        ? t('worklists.table.emptyLocked', {
                            status: t(WORKLIST_STATUS_KEYS[detailWorklist.status]),
                          })
                        : t('worklists.table.empty')}
                    </div>
                  ) : (
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>{t('worklists.table.colWell')}</th>
                          <th>{t('worklists.table.colRole')}</th>
                          <th>{t('worklists.table.colSample')}</th>
                          <th>{t('worklists.table.colAnalyte')}</th>
                          <th>{t('worklists.table.colMeasuredValue')}</th>
                          <th>{t('worklists.table.colUnit')}</th>
                          <th>{t('worklists.table.colQc')}</th>
                          <th>{t('worklists.table.colStatus')}</th>
                          <th>{t('worklists.table.colNotes')}</th>
                          {!isLocked && <th></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((it) => {
                          const draft = draftEdits[it.id] ?? {
                            measuredValue: it.measuredValue !== null ? String(it.measuredValue) : '',
                            qcFlag: it.qcFlag,
                            status: it.status,
                            notes: it.notes ?? '',
                          };
                          return (
                            <tr key={it.id} data-testid={`worklist-row-${it.plateLabel ?? it.sequenceNo}`}>
                              <td>{it.sequenceNo}</td>
                              <td className="mono-code">{it.plateLabel ?? '—'}</td>
                              <td>
                                <span className={`wl-role-pill wl-role-${it.wellRole}`}>
                                  {t(WELL_ROLE_KEYS[it.wellRole])}
                                </span>
                              </td>
                              <td>
                                <div className="mono-code">{it.sampleCode ?? '—'}</div>
                                {it.sampleName && (
                                  <div className="small-text muted-text">{it.sampleName}</div>
                                )}
                              </td>
                              <td>{it.analyteName ?? '—'}</td>
                              <td>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  className="ui-input wl-cell-input mono-code"
                                  data-testid={`wl-measured-input-${it.plateLabel ?? it.sequenceNo}`}
                                  disabled={isLocked}
                                  value={draft.measuredValue}
                                  placeholder="0.00"
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setDraftEdits((prev) => ({
                                      ...prev,
                                      [it.id]: {
                                        ...draft,
                                        measuredValue: val,
                                        status:
                                          val.trim() !== '' && draft.status === 'pending'
                                            ? 'measured'
                                            : draft.status,
                                      },
                                    }));
                                  }}
                                />
                              </td>
                              <td className="small-text">{it.unitSymbol ?? it.unitText ?? '—'}</td>
                              <td>
                                <select
                                  className="ui-select wl-cell-select"
                                  data-testid={`wl-qc-select-${it.plateLabel ?? it.sequenceNo}`}
                                  disabled={isLocked}
                                  value={draft.qcFlag}
                                  onChange={(e) =>
                                    setDraftEdits((prev) => ({
                                      ...prev,
                                      [it.id]: {
                                        ...draft,
                                        qcFlag: e.target.value as WorklistQcFlag,
                                      },
                                    }))
                                  }
                                >
                                  {(Object.keys(QC_FLAG_KEYS) as WorklistQcFlag[]).map((flag) => (
                                    <option key={flag} value={flag}>
                                      {t(QC_FLAG_KEYS[flag])}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td>
                                <select
                                  className="ui-select wl-cell-select"
                                  data-testid={`wl-status-select-${it.plateLabel ?? it.sequenceNo}`}
                                  disabled={isLocked}
                                  value={draft.status}
                                  onChange={(e) =>
                                    setDraftEdits((prev) => ({
                                      ...prev,
                                      [it.id]: {
                                        ...draft,
                                        status: e.target.value as WorklistItemStatus,
                                      },
                                    }))
                                  }
                                >
                                  {(Object.keys(ITEM_STATUS_KEYS) as WorklistItemStatus[]).map(
                                    (st) => (
                                      <option key={st} value={st}>
                                        {t(ITEM_STATUS_KEYS[st])}
                                      </option>
                                    )
                                  )}
                                </select>
                              </td>
                              <td>
                                <input
                                  type="text"
                                  className="ui-input wl-note-input"
                                  disabled={isLocked}
                                  value={draft.notes}
                                  placeholder={t('worklists.table.notePlaceholder')}
                                  onChange={(e) =>
                                    setDraftEdits((prev) => ({
                                      ...prev,
                                      [it.id]: { ...draft, notes: e.target.value },
                                    }))
                                  }
                                />
                              </td>
                              {!isLocked && (
                                <td>
                                  <button
                                    type="button"
                                    className="secondary-btn btn-sm"
                                    aria-label={t('worklists.table.deleteWellAria', {
                                      label: it.plateLabel ?? it.sequenceNo,
                                    })}
                                    onClick={() => void handleDeleteItem(it.id)}
                                  >
                                    ✕
                                  </button>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* 96-Well / 384-Well Plate Map View Mode */}
              {viewMode === 'plate' && (
                <div className="wl-plate-workspace" data-testid="worklist-plate-view">
                  <div className="wl-plate-legend">
                    {(Object.keys(WELL_ROLE_KEYS) as WellRole[]).map((role) => (
                      <span key={role} className={`wl-role-pill wl-role-${role}`}>
                        {t(WELL_ROLE_KEYS[role])}
                      </span>
                    ))}
                  </div>

                  <div className="table-scroll-x">
                    <div
                      className="wl-plate-grid"
                      data-testid="worklist-plate-grid"
                      style={{
                        gridTemplateColumns: `32px repeat(${plateCols}, minmax(64px, 1fr))`,
                      }}
                    >
                      <div className="wl-plate-corner" />
                      {Array.from({ length: plateCols }, (_, cIdx) => (
                        <div key={`col-${cIdx + 1}`} className="wl-plate-col-head">
                          {cIdx + 1}
                        </div>
                      ))}

                      {Array.from({ length: plateRows }, (_, rIdx) => {
                        const rowNum = rIdx + 1;
                        const rowLetter = rowIndexToAlpha(rowNum);
                        return (
                          <React.Fragment key={`row-${rowNum}`}>
                            <div className="wl-plate-row-head">{rowLetter}</div>
                            {Array.from({ length: plateCols }, (_, cIdx) => {
                              const colNum = cIdx + 1;
                              const label = `${rowLetter}${colNum}`;
                              const item = itemByWellKey.get(`${rowNum}:${colNum}`);
                              const draft = item ? draftEdits[item.id] : undefined;
                              const isSelected =
                                selectedWellCoord?.row === rowNum &&
                                selectedWellCoord?.col === colNum;
                              const roleClass = item ? `wl-well-${item.wellRole}` : 'wl-well-empty';
                              const qcClass =
                                draft?.qcFlag === 'fail'
                                  ? ' wl-well-qc-fail'
                                  : draft?.qcFlag === 'warn'
                                    ? ' wl-well-qc-warn'
                                    : draft?.qcFlag === 'pass'
                                      ? ' wl-well-qc-pass'
                                      : '';
                              return (
                                <button
                                  key={label}
                                  type="button"
                                  data-testid={`wl-well-${label}`}
                                  className={`wl-plate-well ${roleClass}${qcClass}${isSelected ? ' selected' : ''}`}
                                  onClick={() =>
                                    setSelectedWellCoord({ row: rowNum, col: colNum, label })
                                  }
                                >
                                  <span className="wl-well-coord">{label}</span>
                                  {item ? (
                                    <>
                                      <span className="wl-well-code">
                                        {item.sampleCode ?? t(WELL_ROLE_KEYS[item.wellRole])}
                                      </span>
                                      <span className="wl-well-val">
                                        {draft?.measuredValue !== undefined && draft.measuredValue !== ''
                                          ? draft.measuredValue
                                          : '—'}
                                      </span>
                                    </>
                                  ) : (
                                    <span className="wl-well-empty-dot">
                                      {t('worklists.plate.emptyWell')}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>

                  {/* Selected Well Inspector / Quick Result Entry */}
                  {selectedWellCoord && (
                    <div className="phase2-subpanel" data-testid="worklist-well-inspector">
                      <div className="phase2-subpanel-header">
                        <strong>
                          {t('worklists.inspector.titlePrefix')}{' '}
                          <span className="mono-code">{selectedWellCoord.label}</span>
                        </strong>
                        <button
                          type="button"
                          className="secondary-btn btn-sm"
                          onClick={() => setSelectedWellCoord(null)}
                        >
                          {t('worklists.inspector.close')}
                        </button>
                      </div>
                      {selectedWellItem ? (
                        <div className="phase2-form-grid">
                          <div>
                            <div className="small-text muted-text">
                              {t('worklists.inspector.roleSample')}
                            </div>
                            <div>
                              <span className={`wl-role-pill wl-role-${selectedWellItem.wellRole}`}>
                                {t(WELL_ROLE_KEYS[selectedWellItem.wellRole])}
                              </span>{' '}
                              <span className="mono-code">
                                {selectedWellItem.sampleCode ??
                                  t('worklists.inspector.controlWell')}
                              </span>
                            </div>
                          </div>
                          <label>
                            {t('worklists.inspector.measuredValueLabel', {
                              unit:
                                selectedWellItem.unitSymbol ??
                                selectedWellItem.unitText ??
                                t('worklists.inspector.unitFallback'),
                            })}
                            <input
                              type="text"
                              inputMode="decimal"
                              data-testid="wl-inspector-measured-input"
                              disabled={isLocked}
                              value={draftEdits[selectedWellItem.id]?.measuredValue ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                const cur = draftEdits[selectedWellItem.id] ?? {
                                  measuredValue: '',
                                  qcFlag: selectedWellItem.qcFlag,
                                  status: selectedWellItem.status,
                                  notes: selectedWellItem.notes ?? '',
                                };
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [selectedWellItem.id]: {
                                    ...cur,
                                    measuredValue: val,
                                    status:
                                      val.trim() !== '' && cur.status === 'pending'
                                        ? 'measured'
                                        : cur.status,
                                  },
                                }));
                              }}
                            />
                          </label>
                          <label>
                            {t('worklists.inspector.qcFlag')}
                            <select
                              disabled={isLocked}
                              value={draftEdits[selectedWellItem.id]?.qcFlag ?? selectedWellItem.qcFlag}
                              onChange={(e) => {
                                const cur = draftEdits[selectedWellItem.id] ?? {
                                  measuredValue:
                                    selectedWellItem.measuredValue !== null
                                      ? String(selectedWellItem.measuredValue)
                                      : '',
                                  qcFlag: selectedWellItem.qcFlag,
                                  status: selectedWellItem.status,
                                  notes: selectedWellItem.notes ?? '',
                                };
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [selectedWellItem.id]: {
                                    ...cur,
                                    qcFlag: e.target.value as WorklistQcFlag,
                                  },
                                }));
                              }}
                            >
                              {(Object.keys(QC_FLAG_KEYS) as WorklistQcFlag[]).map((flag) => (
                                <option key={flag} value={flag}>
                                  {t(QC_FLAG_KEYS[flag])}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            {t('worklists.inspector.status')}
                            <select
                              disabled={isLocked}
                              value={draftEdits[selectedWellItem.id]?.status ?? selectedWellItem.status}
                              onChange={(e) => {
                                const cur = draftEdits[selectedWellItem.id] ?? {
                                  measuredValue:
                                    selectedWellItem.measuredValue !== null
                                      ? String(selectedWellItem.measuredValue)
                                      : '',
                                  qcFlag: selectedWellItem.qcFlag,
                                  status: selectedWellItem.status,
                                  notes: selectedWellItem.notes ?? '',
                                };
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [selectedWellItem.id]: {
                                    ...cur,
                                    status: e.target.value as WorklistItemStatus,
                                  },
                                }));
                              }}
                            >
                              {(Object.keys(ITEM_STATUS_KEYS) as WorklistItemStatus[]).map((st) => (
                                <option key={st} value={st}>
                                  {t(ITEM_STATUS_KEYS[st])}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      ) : isLocked ? (
                        <p className="muted-text small-text worklist-inspector-empty">
                          {t('worklists.inspector.emptyLockedPrompt', {
                            label: selectedWellCoord.label,
                          })}
                        </p>
                      ) : (
                        <form
                          className="phase2-drawer-body"
                          data-testid="worklist-well-quick-add-form"
                          onSubmit={(e) => void handleQuickAddToWell(e)}
                        >
                          <p className="muted-text small-text worklist-inspector-empty">
                            {t('worklists.inspector.emptyPrompt', {
                              label: selectedWellCoord.label,
                            })}
                          </p>
                          <div className="phase2-form-grid">
                            <label>
                              {t('worklists.inspector.wellRoleLabel')}
                              <select
                                data-testid="wl-quick-add-role-select"
                                value={wellAddRole}
                                onChange={(e) => setWellAddRole(e.target.value as WellRole)}
                              >
                                {(Object.keys(WELL_ROLE_KEYS) as WellRole[]).map((role) => (
                                  <option key={role} value={role}>
                                    {t(WELL_ROLE_KEYS[role])}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {wellAddRole === 'sample' && (
                              <label>
                                {t('worklists.inspector.sampleLabel')}
                                <select
                                  data-testid="wl-quick-add-sample-select"
                                  value={wellAddSampleId}
                                  onChange={(e) => setWellAddSampleId(e.target.value)}
                                >
                                  <option value="">{t('worklists.inspector.sampleNone')}</option>
                                  {samples.map((smp) => (
                                    <option key={smp.id} value={smp.id}>
                                      {smp.sampleCode} — {smp.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                            <label>
                              {t('worklists.inspector.analyteLabel')}
                              <input
                                value={wellAddAnalyte}
                                onChange={(e) => setWellAddAnalyte(e.target.value)}
                                placeholder={t('worklists.bulkAddDrawer.analyteNamePlaceholder')}
                              />
                            </label>
                            <label>
                              {t('worklists.inspector.unitLabel')}
                              <input
                                value={wellAddUnit}
                                onChange={(e) => setWellAddUnit(e.target.value)}
                                placeholder={t('worklists.bulkAddDrawer.unitTextPlaceholder')}
                              />
                            </label>
                          </div>
                          <div className="ui-action-row">
                            <button
                              type="submit"
                              className="primary-btn btn-sm"
                              data-testid="worklist-well-quick-add-btn"
                              disabled={wellAddSubmitting}
                            >
                              {wellAddSubmitting
                                ? t('worklists.inspector.addingWellBtn')
                                : t('worklists.inspector.addWellBtn')}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Create Worklist Drawer */}
      <Drawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('worklists.createDrawer.title')}
        subtitle={t('worklists.createDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button type="button" className="secondary-btn" onClick={() => setCreateOpen(false)}>
              {t('worklists.actions.cancel')}
            </button>
            <button
              type="submit"
              form="worklist-create-form"
              className="primary-btn"
              disabled={createSubmitting}
            >
              {createSubmitting
                ? t('worklists.createDrawer.submitting')
                : t('worklists.createDrawer.submit')}
            </button>
          </div>
        }
      >
        <form
          id="worklist-create-form"
          className="phase2-drawer-body"
          onSubmit={(e) => void handleCreateWorklist(e)}
        >
          <div className="phase2-form-grid">
            <label>
              {t('worklists.createDrawer.codeLabel')}
              <input
                required
                value={createForm.code}
                onChange={(e) => setCreateForm((p) => ({ ...p, code: e.target.value }))}
                placeholder={t('worklists.createDrawer.codePlaceholder')}
              />
            </label>
            <label>
              {t('worklists.createDrawer.typeLabel')}
              <select
                value={createForm.worklistType}
                onChange={(e) =>
                  setCreateForm((p) => ({ ...p, worklistType: e.target.value as WorklistType }))
                }
              >
                {(Object.keys(WORKLIST_TYPE_KEYS) as WorklistType[]).map((wt) => (
                  <option key={wt} value={wt}>
                    {t(WORKLIST_TYPE_KEYS[wt])}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="phase2-full-label">
            {t('worklists.createDrawer.titleLabel')}
            <input
              required
              value={createForm.title}
              onChange={(e) => setCreateForm((p) => ({ ...p, title: e.target.value }))}
              placeholder={t('worklists.createDrawer.titlePlaceholder')}
            />
          </label>
          <div className="phase2-form-grid">
            <label>
              {t('worklists.createDrawer.projectLabel')}
              <select
                value={createForm.projectId}
                onChange={(e) => setCreateForm((p) => ({ ...p, projectId: e.target.value }))}
              >
                <option value="">{t('worklists.createDrawer.notSelected')}</option>
                {projects.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.code} — {pr.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('worklists.createDrawer.equipmentLabel')}
              <select
                value={createForm.equipmentId}
                onChange={(e) => setCreateForm((p) => ({ ...p, equipmentId: e.target.value }))}
              >
                <option value="">{t('worklists.createDrawer.notSelected')}</option>
                {equipmentList.map((eq) => (
                  <option key={eq.id} value={eq.id}>
                    {eq.equipmentCode} — {eq.name}
                  </option>
                ))}
              </select>
            </label>
            {analyticalMethods.length > 0 && (
              <label>
                {t('worklists.createDrawer.methodLabel')}
                <select
                  value={createForm.analyticalMethodId}
                  onChange={(e) =>
                    setCreateForm((p) => ({ ...p, analyticalMethodId: e.target.value }))
                  }
                >
                  <option value="">{t('worklists.createDrawer.notSelected')}</option>
                  {analyticalMethods.map((m) => (
                    <option key={String(m.id)} value={String(m.id)}>
                      {String(m.methodCode)} — {String(m.name)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <label className="phase2-full-label">
            {t('worklists.createDrawer.notesLabel')}
            <textarea
              rows={3}
              value={createForm.notes}
              onChange={(e) => setCreateForm((p) => ({ ...p, notes: e.target.value }))}
            />
          </label>
        </form>
      </Drawer>

      {/* Bulk Add Samples & Controls Drawer */}
      <Drawer
        open={bulkAddOpen}
        onClose={() => setBulkAddOpen(false)}
        title={t('worklists.bulkAddDrawer.title')}
        subtitle={t('worklists.bulkAddDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button type="button" className="secondary-btn" onClick={() => setBulkAddOpen(false)}>
              {t('worklists.actions.cancel')}
            </button>
            <button
              type="submit"
              form="worklist-bulk-add-form"
              className="primary-btn"
              disabled={bulkAddSubmitting}
            >
              {bulkAddSubmitting
                ? t('worklists.bulkAddDrawer.submitting')
                : t('worklists.bulkAddDrawer.submit')}
            </button>
          </div>
        }
      >
        <form
          id="worklist-bulk-add-form"
          className="phase2-drawer-body"
          onSubmit={(e) => void handleBulkAddItems(e)}
        >
          <div className="phase2-form-grid">
            <label>
              {t('worklists.bulkAddDrawer.blankCountLabel')}
              <input
                type="number"
                min={0}
                max={24}
                value={bulkBlankCount}
                onChange={(e) => setBulkBlankCount(e.target.value)}
              />
            </label>
            <label>
              {t('worklists.bulkAddDrawer.standardCountLabel')}
              <input
                type="number"
                min={0}
                max={24}
                value={bulkStandardCount}
                onChange={(e) => setBulkStandardCount(e.target.value)}
              />
            </label>
            <label>
              {t('worklists.bulkAddDrawer.controlCountLabel')}
              <input
                type="number"
                min={0}
                max={24}
                value={bulkControlCount}
                onChange={(e) => setBulkControlCount(e.target.value)}
              />
            </label>
          </div>

          <div className="phase2-form-grid">
            <label>
              {t('worklists.bulkAddDrawer.analyteNameLabel')}
              <input
                value={bulkAnalyteName}
                onChange={(e) => setBulkAnalyteName(e.target.value)}
                placeholder={t('worklists.bulkAddDrawer.analyteNamePlaceholder')}
              />
            </label>
            <label>
              {t('worklists.bulkAddDrawer.unitTextLabel')}
              <input
                value={bulkUnitText}
                onChange={(e) => setBulkUnitText(e.target.value)}
                placeholder={t('worklists.bulkAddDrawer.unitTextPlaceholder')}
              />
            </label>
          </div>

          <label className="phase2-checkbox-row">
            <input
              type="checkbox"
              checked={bulkAutoAssign}
              onChange={(e) => setBulkAutoAssign(e.target.checked)}
            />
            {t('worklists.bulkAddDrawer.autoAssignLabel')}
          </label>

          <div className="phase2-subpanel">
            <strong>
              {t('worklists.bulkAddDrawer.sampleSelection', { count: selectedSampleIds.length })}
            </strong>
            <div className="phase2-checklist">
              {samples.map((smp) => {
                const checked = selectedSampleIds.includes(smp.id);
                return (
                  <label key={smp.id} className="phase2-check-item">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedSampleIds((prev) =>
                          e.target.checked
                            ? [...prev, smp.id]
                            : prev.filter((id) => id !== smp.id)
                        );
                      }}
                    />
                    <span className="mono-code">{smp.sampleCode}</span> — {smp.name}
                  </label>
                );
              })}
            </div>
          </div>
        </form>
      </Drawer>

      {/* Commit to Dataset / Analytical Run Drawer */}
      <Drawer
        open={commitDrawerOpen}
        onClose={() => setCommitDrawerOpen(false)}
        title={t('worklists.commitDrawer.title')}
        subtitle={t('worklists.commitDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setCommitDrawerOpen(false)}
            >
              {t('worklists.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="worklist-commit-submit-btn"
              disabled={commitSubmitting}
              onClick={() => void executeCommit()}
            >
              {commitSubmitting
                ? t('worklists.commitDrawer.submitting')
                : t('worklists.commitDrawer.submit')}
            </button>
          </div>
        }
      >
        <div className="phase2-drawer-body">
          <div className="subtabs-bar">
            <button
              type="button"
              className={`subtab-btn${commitTargetKind === 'dataset' ? ' active' : ''}`}
              onClick={() => setCommitTargetKind('dataset')}
            >
              {t('worklists.commitDrawer.tabDataset')}
            </button>
            <button
              type="button"
              className={`subtab-btn${commitTargetKind === 'run' ? ' active' : ''}`}
              onClick={() => setCommitTargetKind('run')}
            >
              {t('worklists.commitDrawer.tabRun')}
            </button>
          </div>

          {commitTargetKind === 'dataset' ? (
            <label className="phase2-full-label">
              {t('worklists.commitDrawer.targetDatasetLabel')}
              <select
                value={commitDatasetId}
                onChange={(e) => setCommitDatasetId(e.target.value)}
              >
                <option value="">{t('worklists.commitDrawer.selectDatasetOption')}</option>
                {datasets
                  .filter((d) => d.status !== 'finalized' && d.status !== 'archived')
                  .map((ds) => (
                    <option key={ds.id} value={ds.id}>
                      {ds.datasetCode} — {ds.title}
                    </option>
                  ))}
              </select>
            </label>
          ) : (
            <div className="phase2-form-grid">
              <label>
                {t('worklists.commitDrawer.analyticalRunLabel')}
                <select value={commitRunId} onChange={(e) => setCommitRunId(e.target.value)}>
                  <option value="">{t('worklists.commitDrawer.createNewRunPerSample')}</option>
                  {analyticalRuns.map((r) => (
                    <option key={String(r.id)} value={String(r.id)}>
                      {String(r.runCode)} ({String(r.sampleCode ?? '')})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('worklists.commitDrawer.analyticalMethodLabel')}
                <select value={commitMethodId} onChange={(e) => setCommitMethodId(e.target.value)}>
                  <option value="">{t('worklists.commitDrawer.selectOption')}</option>
                  {analyticalMethods.map((m) => (
                    <option key={String(m.id)} value={String(m.id)}>
                      {String(m.methodCode)} — {String(m.name)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('worklists.commitDrawer.unitLabel')}
                <select value={commitUnitId} onChange={(e) => setCommitUnitId(e.target.value)}>
                  <option value="">{t('worklists.commitDrawer.defaultUnit')}</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.symbol} — {u.displayName}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <label className="phase2-checkbox-row">
            <input
              type="checkbox"
              checked={commitApprove}
              onChange={(e) => setCommitApprove(e.target.checked)}
            />
            {t('worklists.commitDrawer.approveAfterCommit')}
          </label>
        </div>
      </Drawer>

      {/* Shared Instrument File Parser Drawer */}
      {detailWorklist && (
        <InstrumentParserDrawer
          open={parserDrawerOpen}
          onClose={() => setParserDrawerOpen(false)}
          targetType="worklist"
          targetId={detailWorklist.id}
          targetLabel={t('worklists.parser.targetLabel', {
            code: detailWorklist.code,
            title: detailWorklist.title,
          })}
          onImported={async () => {
            await loadDetail(detailWorklist.id);
            await loadWorklists();
          }}
        />
      )}

      {/* Edit Worklist Drawer */}
      {detailWorklist && (
        <Drawer
          open={editOpen}
          onClose={() => setEditOpen(false)}
          title={t('worklists.editDrawer.title')}
          subtitle={t('worklists.editDrawer.subtitle')}
          footer={
            <div className="drawer-footer-actions">
              <button type="button" className="secondary-btn" onClick={() => setEditOpen(false)}>
                {t('worklists.actions.cancel')}
              </button>
              <button
                type="submit"
                form="worklist-edit-form"
                className="primary-btn"
                data-testid="worklist-edit-submit-btn"
                disabled={editSubmitting}
              >
                {editSubmitting
                  ? t('worklists.editDrawer.submitting')
                  : t('worklists.editDrawer.submit')}
              </button>
            </div>
          }
        >
          <form
            id="worklist-edit-form"
            className="phase2-drawer-body"
            onSubmit={(e) => void handleUpdateWorklist(e)}
          >
            <label className="phase2-full-label">
              {t('worklists.createDrawer.titleLabel')}
              <input
                required
                value={editForm.title}
                onChange={(e) => setEditForm((p) => ({ ...p, title: e.target.value }))}
              />
            </label>
            <div className="phase2-form-grid">
              <label>
                {t('worklists.createDrawer.projectLabel')}
                <select
                  value={editForm.projectId}
                  onChange={(e) => setEditForm((p) => ({ ...p, projectId: e.target.value }))}
                >
                  <option value="">{t('worklists.createDrawer.notSelected')}</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.code} — {pr.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('worklists.createDrawer.equipmentLabel')}
                <select
                  value={editForm.equipmentId}
                  onChange={(e) => setEditForm((p) => ({ ...p, equipmentId: e.target.value }))}
                >
                  <option value="">{t('worklists.createDrawer.notSelected')}</option>
                  {equipmentList.map((eq) => (
                    <option key={eq.id} value={eq.id}>
                      {eq.equipmentCode} — {eq.name}
                    </option>
                  ))}
                </select>
              </label>
              {analyticalMethods.length > 0 && (
                <label>
                  {t('worklists.createDrawer.methodLabel')}
                  <select
                    value={editForm.analyticalMethodId}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, analyticalMethodId: e.target.value }))
                    }
                  >
                    <option value="">{t('worklists.createDrawer.notSelected')}</option>
                    {analyticalMethods.map((m) => (
                      <option key={String(m.id)} value={String(m.id)}>
                        {String(m.methodCode)} — {String(m.name)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <label className="phase2-full-label">
              {t('worklists.createDrawer.notesLabel')}
              <textarea
                rows={3}
                value={editForm.notes}
                onChange={(e) => setEditForm((p) => ({ ...p, notes: e.target.value }))}
              />
            </label>
          </form>
        </Drawer>
      )}

      {/* Delete Worklist Confirmation Drawer */}
      {detailWorklist && (
        <Drawer
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          title={t('worklists.deleteDrawer.title')}
          subtitle={t('worklists.deleteDrawer.subtitle')}
          footer={
            <div className="drawer-footer-actions">
              <button type="button" className="secondary-btn" onClick={() => setDeleteOpen(false)}>
                {t('worklists.actions.cancel')}
              </button>
              <button
                type="button"
                className="ui-btn-danger"
                data-testid="worklist-delete-confirm-btn"
                disabled={
                  deleteSubmitting ||
                  ((detailWorklist.status === 'approved' || Boolean(deleteError)) &&
                    !deleteForceConfirm)
                }
                onClick={() => void handleDeleteWorklist()}
              >
                {deleteSubmitting
                  ? t('worklists.deleteDrawer.submitting')
                  : t('worklists.deleteDrawer.submit')}
              </button>
            </div>
          }
        >
          <div className="phase2-drawer-body">
            <p>
              {t('worklists.deleteDrawer.confirmText', {
                code: detailWorklist.code,
                title: detailWorklist.title,
                count: detailWorklist.totalItems,
              })}
            </p>
            {(detailWorklist.status === 'approved' || deleteError) && (
              <div className="warning-banner" role="alert">
                {deleteError ??
                  t('worklists.deleteDrawer.lockedWarning', {
                    status: t(WORKLIST_STATUS_KEYS[detailWorklist.status]),
                  })}
              </div>
            )}
            {(detailWorklist.status === 'approved' || deleteError) && (
              <label className="phase2-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="worklist-delete-force-checkbox"
                  checked={deleteForceConfirm}
                  onChange={(e) => setDeleteForceConfirm(e.target.checked)}
                />
                {t('worklists.deleteDrawer.forceConfirmLabel')}
              </label>
            )}
          </div>
        </Drawer>
      )}

      {/* Optional ISO/IEC 17025 E-Signature Modal */}
      {detailWorklist && esignAction && (
        <ElectronicSignatureModal
          open={Boolean(esignAction)}
          onClose={() => setEsignAction(null)}
          entityType="worklist"
          entityId={detailWorklist.id}
          entityLabel={esignAction.label}
          defaultMeaning="approved"
          onSubmitInline={async (sig) => {
            if (esignAction.kind === 'approve_worklist') {
              await handleApproveWorklist(sig);
            } else {
              await executeCommit(sig);
            }
            setEsignAction(null);
          }}
        />
      )}
    </section>
  );
};
