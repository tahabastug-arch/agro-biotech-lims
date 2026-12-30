import React, { useCallback, useEffect, useState } from 'react';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import { formatScientificText } from '../utils/formatScientificText.js';
import { BulkCsvImportDrawer } from './BulkCsvImportDrawer.js';
import { LabelPrintDrawer } from './LabelPrintDrawer.js';
import { SampleAliquotPoolDrawer } from './SampleAliquotPoolDrawer.js';
import { SampleLineagePanel } from './SampleLineagePanel.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import { Drawer } from './ui/Drawer.js';
import { UiSelect } from './ui/UiSelect.js';
import { supportsSvgDom } from '../utils/domEnv.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import {
  archiveSample,
  createSample,
  deleteSampleApi,
  fetchSampleById,
  fetchSamples,
  listDatasetsApi,
  saveEntityFieldValuesApi,
  unarchiveSampleApi,
  updateSample,
} from '../api/client.js';
import type {
  AuthSessionPayload,
  CreateSamplePayload,
  DatasetSummaryItem,
  LabResearcherOption,
  LabRole,
  ProjectSummaryItem,
  SampleItem,
  SampleMetadata,
  SampleSortBy,
  SampleStatus,
  SamplesPagination,
  SaveEntityFieldValueInput,
  SortOrder,
  UpdateSamplePayload,
} from '../types/api.js';

interface SampleManagementSectionProps {
  session: AuthSessionPayload;
  projects: ProjectSummaryItem[];
  initialProjectFilter?: string;
  initialSampleId?: string;
  onClearInitialProjectFilter?: () => void;
  onNavigateToExperiment?: (experimentId: string) => void;
  onNavigateToEln?: (experimentId: string, entryId?: string) => void;
  onNavigateToDataset?: (datasetId: string) => void;
}

const SAMPLE_TYPE_KEYS: Record<string, TranslationKey> = {
  plant_tissue: 'samples.type.plant_tissue',
  seed: 'samples.type.seed',
  dna_extract: 'samples.type.dna_extract',
  rna_extract: 'samples.type.rna_extract',
  protein_extract: 'samples.type.protein_extract',
  tissue_culture: 'samples.type.tissue_culture',
  soil: 'samples.type.soil',
  microbial_culture: 'samples.type.microbial_culture',
  water: 'samples.type.water',
  other: 'samples.type.other',
};

const SAMPLE_STATUS_KEYS: Record<SampleStatus, TranslationKey> = {
  registered: 'samples.status.registered',
  in_analysis: 'samples.status.in_analysis',
  stored: 'samples.status.stored',
  depleted: 'samples.status.depleted',
  contaminated: 'samples.status.contaminated',
  archived: 'samples.status.archived',
};

const LAB_ROLE_KEYS: Record<LabRole, TranslationKey> = {
  lab_admin: 'samples.role.lab_admin',
  principal_investigator: 'samples.role.principal_investigator',
  researcher: 'samples.role.researcher',
  analyst: 'samples.role.analyst',
  technician: 'samples.role.technician',
  quality_manager: 'samples.role.quality_manager',
  viewer: 'samples.role.viewer',
};

interface MetadataEntry {
  key: string;
  value: string;
}

interface SampleFormState {
  sampleCode: string;
  name: string;
  sampleType: string;
  projectId: string;
  source: string;
  organismSpecies: string;
  genotypeCultivar: string;
  materialType: string;
  collectionDate: string;
  responsibleResearcherId: string;
  status: Exclude<SampleStatus, 'archived'>;
  storageCondition: string;
  storageLocation: string;
  description: string;
  notes: string;
  metadataEntries: MetadataEntry[];
}

function createEmptyFormState(defaultResearcherId: string, defaultProjectId = ''): SampleFormState {
  const todayIso = new Date().toISOString().slice(0, 10);
  return {
    sampleCode: '',
    name: '',
    sampleType: 'plant_tissue',
    projectId: defaultProjectId,
    source: '',
    organismSpecies: '',
    genotypeCultivar: '',
    materialType: '',
    collectionDate: todayIso,
    responsibleResearcherId: defaultResearcherId,
    status: 'registered',
    storageCondition: '',
    storageLocation: '',
    description: '',
    notes: '',
    metadataEntries: [],
  };
}

function sampleToFormState(sample: SampleItem): SampleFormState {
  const metadataEntries: MetadataEntry[] = Object.entries(sample.metadata ?? {}).map(
    ([key, val]) => ({
      key,
      value: val === null ? '' : String(val),
    })
  );

  return {
    sampleCode: sample.sampleCode,
    name: sample.name,
    sampleType: sample.sampleType,
    projectId: sample.project?.id ?? '',
    source: sample.source ?? '',
    organismSpecies: sample.organismSpecies ?? '',
    genotypeCultivar: sample.genotypeCultivar ?? '',
    materialType: sample.materialType ?? '',
    collectionDate: sample.collectionDate ?? '',
    responsibleResearcherId: sample.responsibleResearcher.id,
    status:
      sample.status === 'archived'
        ? 'stored'
        : (sample.status as Exclude<SampleStatus, 'archived'>),
    storageCondition: sample.storageCondition ?? '',
    storageLocation: sample.storageLocation ?? '',
    description: sample.description ?? '',
    notes: sample.notes ?? '',
    metadataEntries,
  };
}

function serializeMetadataEntries(entries: MetadataEntry[]): SampleMetadata {
  const result: SampleMetadata = {};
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

export const SampleManagementSection: React.FC<SampleManagementSectionProps> = ({
  session,
  projects,
  initialProjectFilter,
  initialSampleId,
  onClearInitialProjectFilter,
  onNavigateToExperiment,
  onNavigateToEln,
  onNavigateToDataset,
}) => {
  const { locale, t, formatDate, formatNumber } = useI18n();
  const canWrite = session.activeLab.role !== 'viewer';
  const isAdmin = session.activeLab.role === 'lab_admin';
  const [deletingSample, setDeletingSample] = useState<SampleItem | null>(null);
  const [unarchivingSampleId, setUnarchivingSampleId] = useState<string | null>(null);

  const getSampleTypeLabel = (sampleType: string): string => {
    const key = SAMPLE_TYPE_KEYS[sampleType];
    return key ? t(key) : sampleType;
  };

  const formatDateTime = (iso: string | null): string =>
    formatDate(iso, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });

  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [labMembers, setLabMembers] = useState<LabResearcherOption[]>([]);
  const [pagination, setPagination] = useState<SamplesPagination>({
    page: 1,
    pageSize: 10,
    totalCount: 0,
    totalPages: 1,
  });

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Filter & sort states
  const [searchText, setSearchText] = useState('');
  const [sampleTypeFilter, setSampleTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<SampleStatus | ''>('');
  const [projectFilter, setProjectFilter] = useState(initialProjectFilter ?? '');
  const [collectedFrom, setCollectedFrom] = useState('');
  const [collectedTo, setCollectedTo] = useState('');
  const [sortBy, setSortBy] = useState<SampleSortBy>('createdAt');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const activeFilterCount = [
    searchText.trim(),
    sampleTypeFilter,
    statusFilter,
    projectFilter,
    collectedFrom,
    collectedTo,
  ].filter(Boolean).length;

  // Detail modal state
  const [detailSample, setDetailSample] = useState<SampleItem | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sampleDatasets, setSampleDatasets] = useState<DatasetSummaryItem[]>([]);

  useEffect(() => {
    if (!detailSample?.id) {
      setSampleDatasets([]);
      return;
    }
    let cancelled = false;
    listDatasetsApi({ sampleId: detailSample.id, pageSize: 20 })
      .then((res) => {
        if (!cancelled) setSampleDatasets(res.items);
      })
      .catch(() => {
        if (!cancelled) setSampleDatasets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [detailSample?.id]);

  // Create / Edit modal state
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingSampleId, setEditingSampleId] = useState<string | null>(null);
  const [formState, setFormState] = useState<SampleFormState>(() =>
    createEmptyFormState(session.user.id)
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submittingForm, setSubmittingForm] = useState(false);
  const [customFieldDrafts, setCustomFieldDrafts] = useState<SaveEntityFieldValueInput[]>([]);
  const [customFieldError, setCustomFieldError] = useState<string | null>(null);
  const [pendingCreatedSample, setPendingCreatedSample] = useState<{
    id: string;
    code: string;
    name: string;
  } | null>(null);

  // Archive modal state
  const [archivingSample, setArchivingSample] = useState<SampleItem | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [submittingArchive, setSubmittingArchive] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  // Aliquot / Pool drawer & Lineage refresh state
  const [aliquotPoolDrawer, setAliquotPoolDrawer] = useState<{
    mode: 'aliquot' | 'pool';
    parentSample: SampleItem | null;
  } | null>(null);
  const [labelDrawerOpen, setLabelDrawerOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [lineageRefreshKey, setLineageRefreshKey] = useState(0);

  useEffect(() => {
    if (initialProjectFilter !== undefined) {
      setProjectFilter(initialProjectFilter);
      setPage(1);
    }
  }, [initialProjectFilter]);

  useEffect(() => {
    if (initialSampleId) {
      void (async () => {
        setLoadingDetail(true);
        try {
          const res = await fetchSampleById(initialSampleId);
          setDetailSample(res.sample);
        } catch {
          // ignore if inaccessible
        } finally {
          setLoadingDetail(false);
        }
      })();
    }
  }, [initialSampleId]);

  // Reset pagination & modals when active lab changes
  useEffect(() => {
    setPage(1);
    setDetailSample(null);
    setFormMode(null);
    setArchivingSample(null);
    setSuccessMessage(null);
  }, [session.activeLab.id]);

  const loadSamples = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetchSamples({
        search: searchText,
        sampleType: sampleTypeFilter,
        status: statusFilter,
        projectId: projectFilter,
        collectedFrom: collectedFrom || undefined,
        collectedTo: collectedTo || undefined,
        sortBy,
        sortOrder,
        page,
        pageSize,
      });
      setSamples(res.items);
      setPagination(res.pagination);
      setLabMembers(res.labMembers);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('samples.error.loadList')
      );
    } finally {
      setLoading(false);
    }
  }, [
    searchText,
    sampleTypeFilter,
    statusFilter,
    projectFilter,
    collectedFrom,
    collectedTo,
    sortBy,
    sortOrder,
    page,
    pageSize,
    session.activeLab.id,
  ]);

  useEffect(() => {
    void loadSamples();
  }, [loadSamples]);

  const handleResetFilters = () => {
    setSearchText('');
    setSampleTypeFilter('');
    setStatusFilter('');
    setProjectFilter('');
    setCollectedFrom('');
    setCollectedTo('');
    setSortBy('createdAt');
    setSortOrder('desc');
    setPage(1);
    if (onClearInitialProjectFilter) {
      onClearInitialProjectFilter();
    }
  };

  const handleOpenDetail = async (sampleId: string) => {
    setLoadingDetail(true);
    setErrorMessage(null);
    try {
      const res = await fetchSampleById(sampleId);
      setDetailSample(res.sample);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t('samples.error.loadDetail')
      );
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleCloseFormModal = () => {
    setFormMode(null);
    setPendingCreatedSample(null);
    setCustomFieldDrafts([]);
    setCustomFieldError(null);
    setFormError(null);
  };

  const handleOpenCreateModal = () => {
    setFormError(null);
    setEditingSampleId(null);
    setPendingCreatedSample(null);
    setCustomFieldDrafts([]);
    setCustomFieldError(null);
    setFormState(
      createEmptyFormState(
        session.user.id,
        projectFilter && projectFilter !== 'unassigned' ? projectFilter : ''
      )
    );
    setFormMode('create');
  };

  const handleOpenEditModal = (sample: SampleItem) => {
    setFormError(null);
    setEditingSampleId(sample.id);
    setFormState(sampleToFormState(sample));
    setFormMode('edit');
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmittingForm(true);

    try {
      const metadata = serializeMetadataEntries(formState.metadataEntries);
      if (formMode === 'create') {
        if (customFieldError) {
          setFormError(customFieldError);
          setSubmittingForm(false);
          return;
        }
        let createdSample = pendingCreatedSample;
        if (!createdSample) {
          const payload: CreateSamplePayload = {
            sampleCode: formState.sampleCode.trim().toUpperCase(),
            name: formState.name.trim(),
            sampleType: formState.sampleType,
            projectId: formState.projectId ? formState.projectId : null,
            source: formState.source.trim() || null,
            organismSpecies: formState.organismSpecies.trim() || null,
            genotypeCultivar: formState.genotypeCultivar.trim() || null,
            materialType: formState.materialType.trim() || null,
            collectionDate: formState.collectionDate || null,
            responsibleResearcherId: formState.responsibleResearcherId || session.user.id,
            status: formState.status,
            storageCondition: formState.storageCondition.trim() || null,
            storageLocation: formState.storageLocation.trim() || null,
            description: formState.description.trim() || null,
            notes: formState.notes.trim() || null,
            metadata,
          };
          const res = await createSample(payload);
          createdSample = {
            id: res.sample.id,
            code: res.sample.sampleCode,
            name: res.sample.name,
          };
          setPendingCreatedSample(createdSample);
          setPage(1);
          await loadSamples();
        }
        if (customFieldDrafts.length > 0) {
          try {
            await saveEntityFieldValuesApi('sample', createdSample.id, customFieldDrafts);
          } catch (fieldErr) {
            const msg =
              fieldErr instanceof Error
                ? fieldErr.message
                : t('samples.error.customFieldsFallback');
            setFormError(
              t('samples.error.createdButCustomFieldsFailed', {
                code: createdSample.code,
                error: msg,
              })
            );
            return;
          }
        }
        setSuccessMessage(
          t('samples.success.created', {
            code: createdSample.code,
            name: createdSample.name,
          })
        );
        setPendingCreatedSample(null);
        setFormMode(null);
        setCustomFieldDrafts([]);
        setCustomFieldError(null);
      } else if (formMode === 'edit' && editingSampleId) {
        const payload: UpdateSamplePayload = {
          sampleCode: formState.sampleCode.trim().toUpperCase(),
          name: formState.name.trim(),
          sampleType: formState.sampleType,
          projectId: formState.projectId ? formState.projectId : null,
          source: formState.source.trim() || null,
          organismSpecies: formState.organismSpecies.trim() || null,
          genotypeCultivar: formState.genotypeCultivar.trim() || null,
          materialType: formState.materialType.trim() || null,
          collectionDate: formState.collectionDate || null,
          responsibleResearcherId: formState.responsibleResearcherId || session.user.id,
          status: formState.status,
          storageCondition: formState.storageCondition.trim() || null,
          storageLocation: formState.storageLocation.trim() || null,
          description: formState.description.trim() || null,
          notes: formState.notes.trim() || null,
          metadata,
        };
        const res = await updateSample(editingSampleId, payload);
        setSuccessMessage(
          t('samples.success.updated', {
            code: res.sample.sampleCode,
            name: res.sample.name,
          })
        );
        setFormMode(null);
        if (detailSample && detailSample.id === res.sample.id) {
          setDetailSample(res.sample);
        }
        await loadSamples();
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : t('samples.error.save')
      );
    } finally {
      setSubmittingForm(false);
    }
  };

  const handleOpenArchiveModal = (sample: SampleItem) => {
    setArchivingSample(sample);
    setArchiveReason('');
    setArchiveError(null);
  };

  const handleConfirmArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archivingSample) return;
    setSubmittingArchive(true);
    setArchiveError(null);

    try {
      const res = await archiveSample(archivingSample.id, archiveReason.trim() || null);
      setSuccessMessage(
        t('samples.success.archived', {
          code: res.sample.sampleCode,
          name: res.sample.name,
        })
      );
      if (detailSample && detailSample.id === res.sample.id) {
        setDetailSample(res.sample);
      }
      setArchivingSample(null);
      await loadSamples();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : t('samples.error.archive')
      );
    } finally {
      setSubmittingArchive(false);
    }
  };

  const writableProjects = projects.filter(
    (p) =>
      p.status === 'planning' || p.status === 'active' || p.status === 'on_hold'
  );

  return (
    <section className="samples-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">
            {t('samples.sectionTitle', { count: pagination.totalCount })}
          </h2>
          <p className="section-subtitle">
            {t('samples.sectionSubtitlePrefix')}
            <code>{session.activeLab.code}</code>
            {t('samples.sectionSubtitleSuffix')}
          </p>
        </div>

        <div className="section-actions">
          <button
            type="button"
            className="secondary-btn"
            data-testid="samples-label-print-btn"
            disabled={samples.length === 0}
            onClick={() => setLabelDrawerOpen(true)}
          >
            {t('samples.actions.printLabels')}
          </button>
          {canWrite ? (
            <>
              <button
                type="button"
                className="secondary-btn"
                data-testid="samples-csv-import-btn"
                onClick={() => setCsvImportOpen(true)}
              >
                {t('samples.actions.csvImport')}
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() =>
                  setAliquotPoolDrawer({
                    mode: 'pool',
                    parentSample: null,
                  })
                }
                data-testid="open-sample-pool-btn"
              >
                {t('samples.actions.pool')}
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={handleOpenCreateModal}
              >
                {t('samples.actions.newSample')}
              </button>
            </>
          ) : (
            <span className="readonly-role-pill">
              {t('samples.readonlyBadge')}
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
            aria-label={t('common.dismissNotification')}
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

      <div
        className={`samples-filter-panel${mobileFiltersOpen ? ' mobile-expanded' : ''}`}
      >
        <div className="samples-filter-mobile-bar">
          <button
            type="button"
            className="secondary-btn samples-filter-mobile-toggle"
            data-testid="samples-mobile-filter-toggle"
            aria-expanded={mobileFiltersOpen}
            onClick={() => setMobileFiltersOpen((prev) => !prev)}
          >
            <span>
              {mobileFiltersOpen
                ? locale === 'en'
                  ? 'Hide Filters'
                  : 'Filtreleri Gizle'
                : locale === 'en'
                  ? 'Show Filters'
                  : 'Filtreleri Göster'}
            </span>
            {activeFilterCount > 0 && (
              <span className="samples-filter-count-badge tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>

        <div className="samples-filter-rows">
          <div className="samples-filter-row">
          <div className="filter-field filter-field-grow">
            <label htmlFor="sample-search">{t('samples.filter.searchLabel')}</label>
            <input
              id="sample-search"
              type="search"
              placeholder={t('samples.filter.searchPlaceholder')}
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                setPage(1);
              }}
              className="search-input"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="sample-type-filter">{t('samples.filter.typeLabel')}</label>
            <UiSelect
              id="sample-type-filter"
              value={sampleTypeFilter}
              onValueChange={(val) => {
                setSampleTypeFilter(val);
                setPage(1);
              }}
              className="status-select"
              options={[
                { value: '', label: t('samples.filter.allTypes') },
                ...Object.entries(SAMPLE_TYPE_KEYS).map(([key, labelKey]) => ({
                  value: key,
                  label: t(labelKey),
                })),
              ]}
            />
          </div>

          <div className="filter-field">
            <label htmlFor="sample-status-filter">{t('samples.filter.statusLabel')}</label>
            <UiSelect
              id="sample-status-filter"
              value={statusFilter}
              onValueChange={(val) => {
                setStatusFilter(val as SampleStatus | '');
                setPage(1);
              }}
              className="status-select"
              options={[
                { value: '', label: t('samples.filter.allStatuses') },
                ...Object.entries(SAMPLE_STATUS_KEYS).map(([key, labelKey]) => ({
                  value: key,
                  label: t(labelKey),
                })),
              ]}
            />
          </div>

          <div className="filter-field">
            <label htmlFor="sample-project-filter">{t('samples.filter.projectLabel')}</label>
            <UiSelect
              id="sample-project-filter"
              value={projectFilter}
              onValueChange={(val) => {
                setProjectFilter(val);
                setPage(1);
              }}
              className="status-select"
              options={[
                { value: '', label: t('samples.filter.allProjects') },
                { value: 'unassigned', label: t('samples.filter.unassignedProject') },
                ...projects.map((p) => ({
                  value: p.id,
                  label: `${p.code} — ${p.title}`,
                })),
              ]}
            />
          </div>
        </div>

        <div className="samples-filter-row samples-filter-row-secondary">
          <div className="filter-field">
            <label htmlFor="collected-from">{t('samples.filter.collectedFromLabel')}</label>
            <input
              id="collected-from"
              type="date"
              value={collectedFrom}
              onChange={(e) => {
                setCollectedFrom(e.target.value);
                setPage(1);
              }}
              className="status-select"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="collected-to">{t('samples.filter.collectedToLabel')}</label>
            <input
              id="collected-to"
              type="date"
              value={collectedTo}
              onChange={(e) => {
                setCollectedTo(e.target.value);
                setPage(1);
              }}
              className="status-select"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="sample-sort-by">{t('samples.filter.sortByLabel')}</label>
            <UiSelect
              id="sample-sort-by"
              value={sortBy}
              onValueChange={(val) => setSortBy(val as SampleSortBy)}
              className="status-select"
              options={[
                { value: 'createdAt', label: t('samples.sort.createdAt') },
                { value: 'updatedAt', label: t('samples.sort.updatedAt') },
                { value: 'sampleCode', label: t('samples.sort.sampleCode') },
                { value: 'name', label: t('samples.sort.name') },
                { value: 'collectionDate', label: t('samples.sort.collectionDate') },
                { value: 'status', label: t('samples.sort.status') },
              ]}
            />
          </div>

          <div className="filter-field">
            <label htmlFor="sample-sort-order">{t('samples.filter.sortOrderLabel')}</label>
            <UiSelect
              id="sample-sort-order"
              value={sortOrder}
              onValueChange={(val) => setSortOrder(val as SortOrder)}
              className="status-select"
              options={[
                { value: 'desc', label: t('samples.sort.desc') },
                { value: 'asc', label: t('samples.sort.asc') },
              ]}
            />
          </div>

          <div className="filter-field filter-field-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={handleResetFilters}
            >
              {t('samples.filter.resetBtn')}
            </button>
          </div>
        </div>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">{t('samples.loading')}</div>
      ) : samples.length === 0 ? (
        <div className="empty-state empty-state-cta">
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
                <path d="M9.75 2.25 13.75 6.25M10.75 3.25l-6.6 6.6a2.12 2.12 0 1 0 3 3l6.6-6.6" />
                <path d="M6.25 7.75h3" />
              </svg>
            </div>
          )}
          <p className="empty-state-message">{t('samples.empty')}</p>
          {canWrite && (
            <button
              type="button"
              className="primary-btn"
              onClick={handleOpenCreateModal}
            >
              {t('samples.createFirstBtn')}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="samples-table-wrapper">
            <table className="samples-table">
              <thead>
                <tr>
                  <th>{t('samples.col.code')}</th>
                  <th>{t('samples.col.nameAndMaterial')}</th>
                  <th>{t('samples.col.type')}</th>
                  <th>{t('samples.col.status')}</th>
                  <th>{t('samples.col.project')}</th>
                  <th>{t('samples.col.storage')}</th>
                  <th>{t('samples.col.researcher')}</th>
                  <th className="col-numeric">{t('samples.col.collectionDate')}</th>
                  <th className="col-actions">{t('samples.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((sample) => (
                  <tr
                    key={sample.id}
                    className={
                      sample.status === 'archived' ? 'sample-row-archived' : undefined
                    }
                  >
                    <td>
                      <button
                        type="button"
                        className="sample-code-link"
                        onClick={() => void handleOpenDetail(sample.id)}
                      >
                        {sample.sampleCode}
                      </button>
                    </td>
                    <td>
                      <div className="sample-primary-cell">
                        <strong>{sample.name}</strong>
                        <span className="sample-submeta">
                          {sample.organismSpecies
                            ? formatScientificText(sample.organismSpecies)
                            : t('samples.table.speciesNotSpecified')}
                          {sample.genotypeCultivar
                            ? t('samples.table.genotypeSuffix', {
                                genotype: sample.genotypeCultivar,
                              })
                            : ''}
                          {sample.materialType ? ` • ${sample.materialType}` : ''}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="sample-type-pill">
                        {getSampleTypeLabel(sample.sampleType)}
                      </span>
                    </td>
                    <td>
                      <span className={`badge sample-status-${sample.status}`}>
                        {t(SAMPLE_STATUS_KEYS[sample.status])}
                      </span>
                    </td>
                    <td>
                      {sample.project ? (
                        <div className="sample-project-cell">
                          <span className="project-code">{sample.project.code}</span>
                          <span className="sample-submeta">{sample.project.title}</span>
                        </div>
                      ) : (
                        <span className="sample-submeta">
                          {t('samples.table.generalLab')}
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="sample-storage-cell">
                        <span>{sample.storageLocation ?? '—'}</span>
                        {sample.storageCondition && (
                          <span className="sample-submeta">
                            {sample.storageCondition}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="sample-researcher-cell">
                        <span>{sample.responsibleResearcher.fullName}</span>
                        {sample.responsibleResearcher.title && (
                          <span className="sample-submeta">
                            {sample.responsibleResearcher.title}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="col-numeric tabular-nums">{sample.collectionDate ?? '—'}</td>
                    <td className="col-actions">
                      <div className="sample-row-actions">
                        <button
                          type="button"
                          className="table-action-btn"
                          disabled={loadingDetail}
                          onClick={() => void handleOpenDetail(sample.id)}
                        >
                          {t('samples.table.detailBtn')}
                        </button>
                        {canWrite && sample.status !== 'archived' && (
                          <>
                            <button
                              type="button"
                              className="table-action-btn"
                              onClick={() => handleOpenEditModal(sample)}
                            >
                              {t('samples.table.editBtn')}
                            </button>
                            <button
                              type="button"
                              className="table-action-btn danger-action-btn"
                              onClick={() => handleOpenArchiveModal(sample)}
                            >
                              {t('samples.table.archiveBtn')}
                            </button>
                          </>
                        )}
                        {isAdmin && sample.status === 'archived' && (
                          <button
                            type="button"
                            className="table-action-btn"
                            data-testid={`sample-unarchive-btn-${sample.id}`}
                            disabled={unarchivingSampleId === sample.id}
                            onClick={async () => {
                              setUnarchivingSampleId(sample.id);
                              setErrorMessage(null);
                              try {
                                const res = await unarchiveSampleApi(sample.id);
                                setSuccessMessage(
                                  t('adminCrud.feedback.unarchived', {
                                    label: `${sample.sampleCode} — ${sample.name}`,
                                  })
                                );
                                if (detailSample?.id === sample.id) {
                                  setDetailSample(res.sample);
                                }
                                await loadSamples();
                              } catch (err) {
                                setErrorMessage(
                                  err instanceof Error ? err.message : t('api.error.requestFailed')
                                );
                              } finally {
                                setUnarchivingSampleId(null);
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
                            data-testid={`sample-delete-btn-${sample.id}`}
                            onClick={() => setDeletingSample(sample)}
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
              {t('samples.pagination.totalPrefix')}{' '}
              <strong>{formatNumber(pagination.totalCount)}</strong>{' '}
              {t('samples.pagination.totalMid')}{' '}
              <strong>{pagination.page}</strong> /{' '}
              <strong>{pagination.totalPages}</strong>
            </div>

            <div className="pagination-controls">
              <label htmlFor="page-size-select" className="page-size-label">
                {t('samples.pagination.pageSizeLabel')}
              </label>
              <select
                id="page-size-select"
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
                    {t('samples.pagination.prevBtn')}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() =>
                      setPage((p) => Math.min(pagination.totalPages, p + 1))
                    }
                  >
                    {t('samples.pagination.nextBtn')}
                  </button>
                </>
              )}
            </div>
          </div>
        </>
      )}

      {/* Sample Detail Drawer */}
      {detailSample && (
        <Drawer
          open
          onClose={() => setDetailSample(null)}
          size="lg"
          headerMeta={
            <>
              <span className="project-code mono-code">{detailSample.sampleCode}</span>
              <span className="sample-type-pill">
                {getSampleTypeLabel(detailSample.sampleType)}
              </span>
              <span className={`badge sample-status-${detailSample.status}`}>
                {t(SAMPLE_STATUS_KEYS[detailSample.status])}
              </span>
            </>
          }
          title={detailSample.name}
          footer={
            <>
              {canWrite && detailSample.status !== 'archived' && (
                <>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() =>
                      setAliquotPoolDrawer({
                        mode: 'aliquot',
                        parentSample: detailSample,
                      })
                    }
                    data-testid="detail-open-aliquot-btn"
                  >
                    {t('samples.detail.aliquotBtn')}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleOpenEditModal(detailSample)}
                  >
                    {t('samples.detail.editBtn')}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn danger-action-btn"
                    onClick={() => handleOpenArchiveModal(detailSample)}
                  >
                    {t('samples.detail.archiveBtn')}
                  </button>
                </>
              )}
              {isAdmin && detailSample.status === 'archived' && (
                <button
                  type="button"
                  className="secondary-btn"
                  data-testid="sample-detail-unarchive-btn"
                  disabled={unarchivingSampleId === detailSample.id}
                  onClick={async () => {
                    setUnarchivingSampleId(detailSample.id);
                    setErrorMessage(null);
                    try {
                      const res = await unarchiveSampleApi(detailSample.id);
                      setDetailSample(res.sample);
                      setSuccessMessage(
                        t('adminCrud.feedback.unarchived', {
                          label: `${detailSample.sampleCode} — ${detailSample.name}`,
                        })
                      );
                      await loadSamples();
                    } catch (err) {
                      setErrorMessage(
                        err instanceof Error ? err.message : t('api.error.requestFailed')
                      );
                    } finally {
                      setUnarchivingSampleId(null);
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
                  data-testid="sample-detail-delete-btn"
                  onClick={() => setDeletingSample(detailSample)}
                >
                  {t('adminCrud.actions.delete')}
                </button>
              )}
              <button
                type="button"
                className="primary-btn"
                onClick={() => setDetailSample(null)}
              >
                {t('samples.detail.doneBtn')}
              </button>
            </>
          }
        >
          <div className="drawer-section-stack">
              <dl className="sample-detail-grid">
                <div>
                  <dt>{t('samples.detail.lab')}</dt>
                  <dd>
                    {detailSample.labName} (<code>{detailSample.labCode}</code>)
                  </dd>
                </div>
                <div className="sample-detail-full">
                  <dt>{t('samples.detail.project')}</dt>
                  <dd>
                    {detailSample.project ? (
                      <>
                        <code>{detailSample.project.code}</code> —{' '}
                        {detailSample.project.title} (
                        {detailSample.project.accessLevel === 'restricted'
                          ? t('samples.detail.projectAccessRestricted')
                          : t('samples.detail.projectAccessLab')}
                        )
                      </>
                    ) : (
                      t('samples.detail.generalLabSample')
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('samples.detail.organismSpecies')}</dt>
                  <dd>
                    {detailSample.organismSpecies
                      ? formatScientificText(detailSample.organismSpecies)
                      : t('common.notSpecified')}
                  </dd>
                </div>
                <div>
                  <dt>{t('samples.detail.genotypeCultivar')}</dt>
                  <dd>{detailSample.genotypeCultivar ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('samples.detail.materialType')}</dt>
                  <dd>{detailSample.materialType ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('samples.detail.source')}</dt>
                  <dd>{detailSample.source ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('samples.detail.collectionDate')}</dt>
                  <dd>{detailSample.collectionDate ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('samples.detail.responsibleResearcher')}</dt>
                  <dd>
                    {detailSample.responsibleResearcher.fullName} (
                    {detailSample.responsibleResearcher.email})
                  </dd>
                </div>
                <div>
                  <dt>{t('samples.detail.storageCondition')}</dt>
                  <dd>{detailSample.storageCondition ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('samples.detail.storageLocation')}</dt>
                  <dd>{detailSample.storageLocation ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('samples.detail.quantity')}</dt>
                  <dd className="tabular-nums">
                    {detailSample.quantity !== null && detailSample.quantity !== undefined
                      ? `${formatNumber(detailSample.quantity)}${detailSample.unitSymbol ? ` ${detailSample.unitSymbol}` : ''}`
                      : t('common.notSpecified')}
                  </dd>
                </div>
                {detailSample.storagePlacements &&
                  detailSample.storagePlacements.length > 0 && (
                    <div className="sample-detail-full">
                      <dt>{t('samples.detail.activePlacements')}</dt>
                      <dd>
                        <div className="sample-placement-pills">
                          {detailSample.storagePlacements.map((p) => (
                            <span key={p.assignmentId} className="sample-placement-pill">
                              {p.containerCode} · {p.slotLabel}
                              {p.locationName ? ` (${p.locationName})` : ''}
                            </span>
                          ))}
                        </div>
                      </dd>
                    </div>
                  )}
                <div>
                  <dt>{t('samples.detail.createdBy')}</dt>
                  <dd>
                    {detailSample.createdBy.fullName} ({detailSample.createdBy.email})
                  </dd>
                </div>
                <div className="sample-detail-full">
                  <dt>{t('samples.detail.timestamps')}</dt>
                  <dd>
                    {t('samples.detail.timestampsValue', {
                      createdAt: formatDateTime(detailSample.createdAt),
                      updatedAt: formatDateTime(detailSample.updatedAt),
                    })}
                    {detailSample.archivedAt
                      ? t('samples.detail.timestampsArchivedSuffix', {
                          archivedAt: formatDateTime(detailSample.archivedAt),
                        })
                      : ''}
                  </dd>
                </div>
              </dl>

              {detailSample.description && (
                <div className="sample-detail-block">
                  <h4>{t('samples.detail.descriptionTitle')}</h4>
                  <p>{detailSample.description}</p>
                </div>
              )}

              <SampleLineagePanel
                sampleId={detailSample.id}
                canWrite={canWrite && detailSample.status !== 'archived'}
                refreshKey={lineageRefreshKey}
                onSelectSample={(id) => void handleOpenDetail(id)}
                onOpenAliquot={() =>
                  setAliquotPoolDrawer({
                    mode: 'aliquot',
                    parentSample: detailSample,
                  })
                }
              />

              <TypedFieldsForm
                entityType="sample"
                entityId={detailSample.id}
                canEdit={session.activeLab.role !== 'viewer'}
              />

              {detailSample.notes && (
                <div className="sample-detail-block">
                  <h4>{t('samples.detail.notesTitle')}</h4>
                  <pre className="sample-notes-pre">{detailSample.notes}</pre>
                </div>
              )}

              {Object.keys(detailSample.metadata ?? {}).length > 0 && (
                <div className="sample-detail-block">
                  <h4>{t('samples.detail.metadataTitle')}</h4>
                  <div className="metadata-kv-grid">
                    {Object.entries(detailSample.metadata).map(([k, v]) => (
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

              <div className="sample-detail-block">
                <h4>
                  {t('samples.detail.linkedExperimentsTitle', {
                    count: detailSample.linkedExperiments?.length ?? 0,
                  })}
                </h4>
                {!detailSample.linkedExperiments ||
                detailSample.linkedExperiments.length === 0 ? (
                  <p className="sample-submeta">
                    {t('samples.detail.linkedExperimentsEmpty')}
                  </p>
                ) : (
                  <div className="linked-experiments-list">
                    {detailSample.linkedExperiments.map((expLink) => (
                      <div key={expLink.linkId} className="linked-exp-card">
                        <div>
                          {onNavigateToExperiment ? (
                            <button
                              type="button"
                              className="sample-code-link"
                              onClick={() => {
                                setDetailSample(null);
                                onNavigateToExperiment(expLink.experimentId);
                              }}
                            >
                              {expLink.experimentCode}
                            </button>
                          ) : (
                            <code>{expLink.experimentCode}</code>
                          )}{' '}
                          <strong>{expLink.experimentTitle}</strong>
                          <div className="sample-submeta">
                            {t('samples.detail.expMetaProject', {
                              code: expLink.projectCode,
                            })}
                            {expLink.groupCode
                              ? t('samples.detail.expMetaGroup', {
                                  code: expLink.groupCode,
                                })
                              : ''}
                            {expLink.replicateCode
                              ? t('samples.detail.expMetaReplicate', {
                                  code: expLink.replicateCode,
                                })
                              : ''}
                          </div>
                        </div>
                        <span className="sample-type-pill">
                          {expLink.usageRole}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="sample-detail-block">
                <h4>
                  {t('samples.detail.linkedElnTitle', {
                    count: detailSample.linkedElnEntries?.length ?? 0,
                  })}
                </h4>
                {!detailSample.linkedElnEntries ||
                detailSample.linkedElnEntries.length === 0 ? (
                  <p className="sample-submeta">
                    {t('samples.detail.linkedElnEmpty')}
                  </p>
                ) : (
                  <div className="linked-experiments-list">
                    {detailSample.linkedElnEntries.map((elnLink) => (
                      <div key={elnLink.id} className="linked-exp-card">
                        <div>
                          {onNavigateToEln ? (
                            <button
                              type="button"
                              className="sample-code-link"
                              onClick={() => {
                                setDetailSample(null);
                                onNavigateToEln(elnLink.experimentId, elnLink.elnEntryId);
                              }}
                            >
                              {elnLink.entryCode}
                            </button>
                          ) : (
                            <code>{elnLink.entryCode}</code>
                          )}{' '}
                          <strong>{elnLink.title}</strong>
                          <div className="sample-submeta">
                            {t('samples.detail.elnMeta', {
                              code: elnLink.experimentCode,
                              date: formatDate(elnLink.recordedAt, {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              }),
                            })}
                          </div>
                        </div>
                        <span className={`badge badge-eln-${elnLink.status}`}>
                          {elnLink.status === 'finalized'
                            ? t('samples.detail.elnStatus.finalized')
                            : elnLink.status === 'archived'
                            ? t('samples.detail.elnStatus.archived')
                            : t('samples.detail.elnStatus.draft')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="sample-detail-notes">
                <h4>
                  {t('samples.detail.linkedDatasetsTitle', {
                    count: sampleDatasets.length,
                  })}
                </h4>
                {sampleDatasets.length === 0 ? (
                  <p className="empty-state-inline">
                    {t('samples.detail.linkedDatasetsEmpty')}
                  </p>
                ) : (
                  <div className="linked-experiments-list">
                    {sampleDatasets.map((ds) => (
                      <div key={ds.id} className="linked-experiment-row">
                        <div>
                          {onNavigateToDataset ? (
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => {
                                setDetailSample(null);
                                onNavigateToDataset(ds.id);
                              }}
                            >
                              <code>{ds.datasetCode}</code> — {ds.title}
                            </button>
                          ) : (
                            <>
                              <code>{ds.datasetCode}</code> — {ds.title}
                            </>
                          )}
                        </div>
                        <span className="badge">{ds.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
          </div>
        </Drawer>
      )}

      {/* Create / Edit Sample Drawer */}
      {formMode && (
        <Drawer
          open
          onClose={handleCloseFormModal}
          size="lg"
          title={
            formMode === 'create'
              ? t('samples.form.createTitle')
              : t('samples.form.editTitle')
          }
          subtitle={
            <>
              {t('samples.form.labLabel')} <strong>{session.activeLab.name}</strong> (
              <code className="mono-code">{session.activeLab.code}</code>)
            </>
          }
        >
            <form onSubmit={(e) => void handleFormSubmit(e)} className="sample-form">
              {formError && (
                <div className="error-banner" role="alert">
                  {formError}
                </div>
              )}

              <div className="form-grid-2">
                <div className="form-group">
                  <label htmlFor="form-sample-code">
                    {t('samples.form.codeLabel')}
                  </label>
                  <input
                    id="form-sample-code"
                    type="text"
                    required
                    minLength={2}
                    maxLength={64}
                    placeholder={t('samples.form.codePlaceholder')}
                    value={formState.sampleCode}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, sampleCode: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-name">{t('samples.form.nameLabel')}</label>
                  <input
                    id="form-sample-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={200}
                    placeholder={t('samples.form.namePlaceholder')}
                    value={formState.name}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, name: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-type">{t('samples.form.typeLabel')}</label>
                  <select
                    id="form-sample-type"
                    value={formState.sampleType}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, sampleType: e.target.value }))
                    }
                    className="status-select"
                  >
                    {Object.entries(SAMPLE_TYPE_KEYS).map(([key, labelKey]) => (
                      <option key={key} value={key}>
                        {t(labelKey)} ({key})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-status">{t('samples.form.statusLabel')}</label>
                  <select
                    id="form-sample-status"
                    value={formState.status}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        status: e.target.value as Exclude<SampleStatus, 'archived'>,
                      }))
                    }
                    className="status-select"
                  >
                    <option value="registered">{t('samples.status.registered')}</option>
                    <option value="in_analysis">{t('samples.status.in_analysis')}</option>
                    <option value="stored">{t('samples.status.stored')}</option>
                    <option value="depleted">{t('samples.status.depleted')}</option>
                    <option value="contaminated">{t('samples.status.contaminated')}</option>
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-project">{t('samples.form.projectLabel')}</label>
                  <select
                    id="form-sample-project"
                    value={formState.projectId}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, projectId: e.target.value }))
                    }
                    className="status-select"
                  >
                    <option value="">
                      {t('samples.form.projectUnassignedOption')}
                    </option>
                    {writableProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-responsible-researcher">
                    {t('samples.form.researcherLabel')}
                  </label>
                  <select
                    id="form-responsible-researcher"
                    value={formState.responsibleResearcherId}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        responsibleResearcherId: e.target.value,
                      }))
                    }
                    className="status-select"
                  >
                    {labMembers.length === 0 ? (
                      <option value={session.user.id}>
                        {session.user.fullName} ({session.user.email})
                      </option>
                    ) : (
                      labMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.fullName} — {t(LAB_ROLE_KEYS[m.role])} ({m.email})
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-organism-species">
                    {t('samples.form.organismLabel')}
                  </label>
                  <input
                    id="form-organism-species"
                    type="text"
                    maxLength={160}
                    placeholder={t('samples.form.organismPlaceholder')}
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
                  <label htmlFor="form-genotype-cultivar">
                    {t('samples.form.genotypeLabel')}
                  </label>
                  <input
                    id="form-genotype-cultivar"
                    type="text"
                    maxLength={160}
                    placeholder={t('samples.form.genotypePlaceholder')}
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
                  <label htmlFor="form-material-type">{t('samples.form.materialTypeLabel')}</label>
                  <input
                    id="form-material-type"
                    type="text"
                    maxLength={160}
                    placeholder={t('samples.form.materialTypePlaceholder')}
                    value={formState.materialType}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, materialType: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-collection-date">
                    {t('samples.form.collectionDateLabel')}
                  </label>
                  <input
                    id="form-collection-date"
                    type="date"
                    value={formState.collectionDate}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        collectionDate: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-source">{t('samples.form.sourceLabel')}</label>
                  <input
                    id="form-source"
                    type="text"
                    maxLength={240}
                    placeholder={t('samples.form.sourcePlaceholder')}
                    value={formState.source}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, source: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-storage-condition">
                    {t('samples.form.storageConditionLabel')}
                  </label>
                  <input
                    id="form-storage-condition"
                    type="text"
                    maxLength={160}
                    placeholder={t('samples.form.storageConditionPlaceholder')}
                    value={formState.storageCondition}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        storageCondition: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="form-storage-location">
                  {t('samples.form.storageLocationLabel')}
                </label>
                <input
                  id="form-storage-location"
                  type="text"
                  maxLength={200}
                  placeholder={t('samples.form.storageLocationPlaceholder')}
                  value={formState.storageLocation}
                  onChange={(e) =>
                    setFormState((s) => ({
                      ...s,
                      storageLocation: e.target.value,
                    }))
                  }
                />
              </div>

              <div className="form-group">
                <label htmlFor="form-description">{t('samples.form.descriptionLabel')}</label>
                <textarea
                  id="form-description"
                  rows={2}
                  maxLength={2000}
                  placeholder={t('samples.form.descriptionPlaceholder')}
                  value={formState.description}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, description: e.target.value }))
                  }
                />
              </div>

              <div className="form-group">
                <label htmlFor="form-notes">{t('samples.form.notesLabel')}</label>
                <textarea
                  id="form-notes"
                  rows={2}
                  maxLength={4000}
                  placeholder={t('samples.form.notesPlaceholder')}
                  value={formState.notes}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, notes: e.target.value }))
                  }
                />
              </div>

              <div className="metadata-editor-block">
                <div className="metadata-editor-header">
                  <label>{t('samples.form.metadataLabel')}</label>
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
                    {t('samples.form.metadataAddBtn')}
                  </button>
                </div>
                {formState.metadataEntries.map((entry, idx) => (
                  <div key={idx} className="metadata-editor-row">
                    <input
                      type="text"
                      placeholder={t('samples.form.metadataKeyPlaceholder')}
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
                      placeholder={t('samples.form.metadataValuePlaceholder')}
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
                      {t('samples.form.metadataRemoveBtn')}
                    </button>
                  </div>
                ))}
              </div>

              {formMode === 'create' && (
                <TypedFieldsForm
                  entityType="sample"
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
                  {t('samples.form.cancelBtn')}
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={submittingForm}
                >
                  {submittingForm
                    ? t('samples.form.submitting')
                    : pendingCreatedSample
                      ? t('samples.form.retryCustomFieldsBtn')
                      : formMode === 'create'
                        ? t('samples.form.submitCreateBtn')
                        : t('samples.form.submitEditBtn')}
                </button>
              </div>
            </form>
        </Drawer>
      )}

      {/* Archive Confirmation Modal */}
      {archivingSample && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="archive-modal-title"
        >
          <div className="modal-panel">
            <div className="modal-header">
              <h3 id="archive-modal-title">{t('samples.archive.title')}</h3>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setArchivingSample(null)}
              >
                {t('common.close')}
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
                  {t('samples.archive.confirmMessage', {
                    code: archivingSample.sampleCode,
                    name: archivingSample.name,
                  })}
                </p>

                <div className="form-group">
                  <label htmlFor="archive-reason-input">
                    {t('samples.archive.reasonLabel')}
                  </label>
                  <textarea
                    id="archive-reason-input"
                    rows={3}
                    maxLength={500}
                    placeholder={t('samples.archive.reasonPlaceholder')}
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
                  onClick={() => setArchivingSample(null)}
                >
                  {t('samples.form.cancelBtn')}
                </button>
                <button
                  type="submit"
                  className="primary-btn danger-primary-btn"
                  disabled={submittingArchive}
                >
                  {submittingArchive
                    ? t('samples.archive.submitting')
                    : t('samples.archive.confirmBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {aliquotPoolDrawer && (
        <SampleAliquotPoolDrawer
          open
          mode={aliquotPoolDrawer.mode}
          parentSample={aliquotPoolDrawer.parentSample}
          availableSamples={samples}
          onClose={() => setAliquotPoolDrawer(null)}
          onSuccess={(msg, focusId) => {
            setAliquotPoolDrawer(null);
            setSuccessMessage(msg);
            setLineageRefreshKey((k) => k + 1);
            void loadSamples();
            if (focusId) {
              void handleOpenDetail(focusId);
            }
          }}
        />
      )}
      <LabelPrintDrawer
        open={labelDrawerOpen}
        onClose={() => setLabelDrawerOpen(false)}
        targetType="sample"
        targetTypeLabel={t('samples.entityPlural')}
        items={samples.map((s) => ({ id: s.id, code: s.sampleCode, label: s.name }))}
      />

      <BulkCsvImportDrawer
        open={csvImportOpen}
        onClose={() => setCsvImportOpen(false)}
        entity="samples"
        entityLabel={t('samples.entityPlural')}
        onImported={() => void loadSamples()}
      />

      <AdminDeleteConfirmDrawer
        open={Boolean(deletingSample)}
        onClose={() => setDeletingSample(null)}
        itemLabel={
          deletingSample ? `${deletingSample.sampleCode} — ${deletingSample.name}` : ''
        }
        testIdPrefix="sample"
        onConfirmDelete={async (force) => {
          if (!deletingSample) return;
          const target = deletingSample;
          await deleteSampleApi(target.id, { force });
          setSuccessMessage(
            t('adminCrud.feedback.deleted', {
              label: `${target.sampleCode} — ${target.name}`,
            })
          );
          if (detailSample?.id === target.id) {
            setDetailSample(null);
          }
          await loadSamples();
        }}
        onArchiveInstead={
          deletingSample && deletingSample.status !== 'archived'
            ? async () => {
                const target = deletingSample;
                const res = await archiveSample(target.id, null);
                setSuccessMessage(
                  t('adminCrud.feedback.archived', {
                    label: `${target.sampleCode} — ${target.name}`,
                  })
                );
                if (detailSample?.id === target.id) {
                  setDetailSample(res.sample);
                }
                await loadSamples();
              }
            : undefined
        }
      />
    </section>
  );
};
