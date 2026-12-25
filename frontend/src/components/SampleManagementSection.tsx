import React, { useCallback, useEffect, useState } from 'react';
import { formatScientificText } from '../utils/formatScientificText.js';
import { TypedFieldsForm } from './TypedFieldsForm.js';
import { Drawer } from './ui/Drawer.js';
import {
  archiveSample,
  createSample,
  fetchSampleById,
  fetchSamples,
  listDatasetsApi,
  saveEntityFieldValuesApi,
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

export const SAMPLE_TYPE_LABELS: Record<string, string> = {
  plant_tissue: 'Bitki Dokusu',
  seed: 'Tohum / Germplazm',
  dna_extract: 'Genomik / Plazmid DNA Ekstraktı',
  rna_extract: 'Total RNA / cDNA Ekstraktı',
  protein_extract: 'Protein / Enzim Ekstraktı',
  tissue_culture: 'Doku Kültürü / Kallus',
  soil: 'Toprak / Rizosfer Numunesi',
  microbial_culture: 'Mikrobiyal / Patojen İzolatı',
  water: 'Sulama / Besin Solüsyonu',
  other: 'Diğer Biyolojik Materyal',
};

export const SAMPLE_STATUS_LABELS: Record<SampleStatus, string> = {
  registered: 'Kayıtlı / Teslim Alındı',
  in_analysis: 'Analizde / İşlemde',
  stored: 'Depoda Saklanıyor',
  depleted: 'Tükendi',
  contaminated: 'Kontamine / Karantina',
  archived: 'Arşivlendi',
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
  const canWrite = session.activeLab.role !== 'viewer';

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
        err instanceof Error ? err.message : 'Numuneler yüklenirken hata oluştu.'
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
        err instanceof Error ? err.message : 'Numune detayı alınamadı.'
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
              fieldErr instanceof Error ? fieldErr.message : 'Özel alan değerleri kaydedilemedi.';
            setFormError(
              `Numune (${createdSample.code}) oluşturuldu, ancak özel alan değerleri kaydedilemedi: ${msg}. Alanları düzeltip tekrar deneyin; numune yeniden oluşturulmayacaktır.`
            );
            return;
          }
        }
        setSuccessMessage(
          `Numune başarıyla kaydedildi: ${createdSample.code} — ${createdSample.name}`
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
          `Numune bilgileri güncellendi: ${res.sample.sampleCode} — ${res.sample.name}`
        );
        setFormMode(null);
        if (detailSample && detailSample.id === res.sample.id) {
          setDetailSample(res.sample);
        }
        await loadSamples();
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Numune kaydedilirken hata oluştu.'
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
        `Numune arşivlendi: ${res.sample.sampleCode} (${res.sample.name})`
      );
      if (detailSample && detailSample.id === res.sample.id) {
        setDetailSample(res.sample);
      }
      setArchivingSample(null);
      await loadSamples();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : 'Numune arşivlenirken hata oluştu.'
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
          <h3>
            Numune Yönetimi ve Biyolojik Materyal Envanteri ({pagination.totalCount})
          </h3>
          <p className="section-subtitle">
            Aktif laboratuvarınızda (<code>{session.activeLab.code}</code>) yetkili
            olduğunuz araştırma numuneleri, saklama konumları ve izlenebilirlik kayıtları.
          </p>
        </div>

        <div className="section-actions">
          {canWrite ? (
            <button
              type="button"
              className="primary-btn"
              onClick={handleOpenCreateModal}
            >
              + Yeni Numune Kaydı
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

      <div className="samples-filter-panel">
        <div className="samples-filter-row">
          <div className="filter-field filter-field-grow">
            <label htmlFor="sample-search">Numune Ara</label>
            <input
              id="sample-search"
              type="search"
              placeholder="Numune kodu (örn. SMP-2026), numune adı, tür, genotip veya dolap/konum..."
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                setPage(1);
              }}
              className="search-input"
            />
          </div>

          <div className="filter-field">
            <label htmlFor="sample-type-filter">Numune Türü</label>
            <select
              id="sample-type-filter"
              value={sampleTypeFilter}
              onChange={(e) => {
                setSampleTypeFilter(e.target.value);
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">Tüm Numune Türleri</option>
              {Object.entries(SAMPLE_TYPE_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="sample-status-filter">Durum</label>
            <select
              id="sample-status-filter"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as SampleStatus | '');
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">Tüm Durumlar</option>
              {Object.entries(SAMPLE_STATUS_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="sample-project-filter">İlişkili Proje</label>
            <select
              id="sample-project-filter"
              value={projectFilter}
              onChange={(e) => {
                setProjectFilter(e.target.value);
                setPage(1);
              }}
              className="status-select"
            >
              <option value="">Tüm Projeler</option>
              <option value="unassigned">Projesiz (Genel Laboratuvar)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="samples-filter-row samples-filter-row-secondary">
          <div className="filter-field">
            <label htmlFor="collected-from">Toplanma Tarihi (Başlangıç)</label>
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
            <label htmlFor="collected-to">Toplanma Tarihi (Bitiş)</label>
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
            <label htmlFor="sample-sort-by">Sıralama Ölçütü</label>
            <select
              id="sample-sort-by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SampleSortBy)}
              className="status-select"
            >
              <option value="createdAt">Kayıt Tarihi</option>
              <option value="updatedAt">Son Güncelleme</option>
              <option value="sampleCode">Numune Kodu</option>
              <option value="name">Numune Adı</option>
              <option value="collectionDate">Toplanma Tarihi</option>
              <option value="status">Durum</option>
            </select>
          </div>

          <div className="filter-field">
            <label htmlFor="sample-sort-order">Yön</label>
            <select
              id="sample-sort-order"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as SortOrder)}
              className="status-select"
            >
              <option value="desc">Azalan (Yeni → Eski / Z → A)</option>
              <option value="asc">Artan (Eski → Yeni / A → Z)</option>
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

      {loading ? (
        <div className="empty-state">Numune envanteri yükleniyor...</div>
      ) : samples.length === 0 ? (
        <div className="empty-state">
          <p>
            Bu laboratuvar bağlamında veya seçili filtre kriterlerinde numune kaydı
            bulunamadı.
          </p>
          {canWrite && (
            <button
              type="button"
              className="primary-btn"
              onClick={handleOpenCreateModal}
            >
              + İlk Numuneyi Kaydet
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="samples-table-wrapper">
            <table className="samples-table">
              <thead>
                <tr>
                  <th>Numune Kodu</th>
                  <th>Numune Adı &amp; Biyolojik Materyal</th>
                  <th>Tür</th>
                  <th>Durum</th>
                  <th>İlişkili Proje</th>
                  <th>Saklama Yeri &amp; Koşulu</th>
                  <th>Sorumlu Araştırmacı</th>
                  <th>Toplanma Tarihi</th>
                  <th>İşlemler</th>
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
                            : 'Tür belirtilmedi'}
                          {sample.genotypeCultivar
                            ? ` • Genotip: ${sample.genotypeCultivar}`
                            : ''}
                          {sample.materialType ? ` • ${sample.materialType}` : ''}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="sample-type-pill">
                        {SAMPLE_TYPE_LABELS[sample.sampleType] ?? sample.sampleType}
                      </span>
                    </td>
                    <td>
                      <span className={`badge sample-status-${sample.status}`}>
                        {SAMPLE_STATUS_LABELS[sample.status]}
                      </span>
                    </td>
                    <td>
                      {sample.project ? (
                        <div className="sample-project-cell">
                          <span className="project-code">{sample.project.code}</span>
                          <span className="sample-submeta">{sample.project.title}</span>
                        </div>
                      ) : (
                        <span className="sample-submeta">Genel Laboratuvar</span>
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
                    <td>{sample.collectionDate ?? '—'}</td>
                    <td>
                      <div className="sample-row-actions">
                        <button
                          type="button"
                          className="table-action-btn"
                          disabled={loadingDetail}
                          onClick={() => void handleOpenDetail(sample.id)}
                        >
                          Detay
                        </button>
                        {canWrite && sample.status !== 'archived' && (
                          <>
                            <button
                              type="button"
                              className="table-action-btn"
                              onClick={() => handleOpenEditModal(sample)}
                            >
                              Düzenle
                            </button>
                            <button
                              type="button"
                              className="table-action-btn danger-action-btn"
                              onClick={() => handleOpenArchiveModal(sample)}
                            >
                              Arşivle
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

          <div className="pagination-bar">
            <div className="pagination-info">
              Toplam <strong>{pagination.totalCount}</strong> numune • Sayfa{' '}
              <strong>{pagination.page}</strong> /{' '}
              <strong>{pagination.totalPages}</strong>
            </div>

            <div className="pagination-controls">
              <label htmlFor="page-size-select" className="page-size-label">
                Sayfa Boyutu:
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
                {SAMPLE_TYPE_LABELS[detailSample.sampleType] ??
                  detailSample.sampleType}
              </span>
              <span className={`badge sample-status-${detailSample.status}`}>
                {SAMPLE_STATUS_LABELS[detailSample.status]}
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
                    onClick={() => handleOpenEditModal(detailSample)}
                  >
                    Numuneyi Düzenle
                  </button>
                  <button
                    type="button"
                    className="secondary-btn danger-action-btn"
                    onClick={() => handleOpenArchiveModal(detailSample)}
                  >
                    Numuneyi Arşivle
                  </button>
                </>
              )}
              <button
                type="button"
                className="primary-btn"
                onClick={() => setDetailSample(null)}
              >
                Tamam
              </button>
            </>
          }
        >
          <div className="drawer-section-stack">
              <dl className="sample-detail-grid">
                <div>
                  <dt>Laboratuvar</dt>
                  <dd>
                    {detailSample.labName} (<code>{detailSample.labCode}</code>)
                  </dd>
                </div>
                <div className="sample-detail-full">
                  <dt>İlişkili Araştırma Projesi</dt>
                  <dd>
                    {detailSample.project ? (
                      <>
                        <code>{detailSample.project.code}</code> —{' '}
                        {detailSample.project.title} (
                        {detailSample.project.accessLevel === 'restricted'
                          ? 'Kısıtlı Proje Ekibi'
                          : 'Laboratuvar Geneli'}
                        )
                      </>
                    ) : (
                      'Genel Laboratuvar Numunesi (Proje Bağımsız)'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Organizma / Bitki Türü</dt>
                  <dd>
                    {detailSample.organismSpecies
                      ? formatScientificText(detailSample.organismSpecies)
                      : 'Belirtilmedi'}
                  </dd>
                </div>
                <div>
                  <dt>Genotip / Çeşit / Hat</dt>
                  <dd>{detailSample.genotypeCultivar ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Doku / Materyal Tipi</dt>
                  <dd>{detailSample.materialType ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Numune Kaynağı / Köken</dt>
                  <dd>{detailSample.source ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Toplanma / Oluşturulma Tarihi</dt>
                  <dd>{detailSample.collectionDate ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Sorumlu Araştırmacı</dt>
                  <dd>
                    {detailSample.responsibleResearcher.fullName} (
                    {detailSample.responsibleResearcher.email})
                  </dd>
                </div>
                <div>
                  <dt>Saklama Koşulu</dt>
                  <dd>{detailSample.storageCondition ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Saklama Konumu (Dolap / Raf / Kutu)</dt>
                  <dd>{detailSample.storageLocation ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Kaydı Oluşturan</dt>
                  <dd>
                    {detailSample.createdBy.fullName} ({detailSample.createdBy.email})
                  </dd>
                </div>
                <div className="sample-detail-full">
                  <dt>Zaman Damgaları</dt>
                  <dd>
                    Kayıt: {formatDateTime(detailSample.createdAt)} • Güncelleme:{' '}
                    {formatDateTime(detailSample.updatedAt)}
                    {detailSample.archivedAt
                      ? ` • Arşiv: ${formatDateTime(detailSample.archivedAt)}`
                      : ''}
                  </dd>
                </div>
              </dl>

              {detailSample.description && (
                <div className="sample-detail-block">
                  <h4>Açıklama</h4>
                  <p>{detailSample.description}</p>
                </div>
              )}

              <TypedFieldsForm
                entityType="sample"
                entityId={detailSample.id}
                canEdit={session.activeLab.role !== 'viewer'}
              />

              {detailSample.notes && (
                <div className="sample-detail-block">
                  <h4>Laboratuvar Notları</h4>
                  <pre className="sample-notes-pre">{detailSample.notes}</pre>
                </div>
              )}

              {Object.keys(detailSample.metadata ?? {}).length > 0 && (
                <div className="sample-detail-block">
                  <h4>Analitik ve Teknik Ek Özellikler (Metadata)</h4>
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
                  İlişkili Deneyler ({detailSample.linkedExperiments?.length ?? 0})
                </h4>
                {!detailSample.linkedExperiments ||
                detailSample.linkedExperiments.length === 0 ? (
                  <p className="sample-submeta">
                    Bu numune henüz aktif bir deneyle ilişkilendirilmemiş.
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
                            Proje: {expLink.projectCode}
                            {expLink.groupCode ? ` • Grup: ${expLink.groupCode}` : ''}
                            {expLink.replicateCode
                              ? ` • Tekerrür: ${expLink.replicateCode}`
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
                  İlişkili Laboratuvar Defteri Kayıtları (
                  {detailSample.linkedElnEntries?.length ?? 0})
                </h4>
                {!detailSample.linkedElnEntries ||
                detailSample.linkedElnEntries.length === 0 ? (
                  <p className="sample-submeta">
                    Bu numune henüz bir elektronik laboratuvar defteri kaydına bağlanmamış.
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
                            Deney: {elnLink.experimentCode} •{' '}
                            {new Date(elnLink.recordedAt).toLocaleString('tr-TR', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })}
                          </div>
                        </div>
                        <span className={`badge badge-eln-${elnLink.status}`}>
                          {elnLink.status === 'finalized'
                            ? 'Kesinleştirilmiş'
                            : elnLink.status === 'archived'
                            ? 'Arşivlenmiş'
                            : 'Taslak'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="sample-detail-notes">
                <h4>İlişkili Bilimsel Veri Setleri ({sampleDatasets.length})</h4>
                {sampleDatasets.length === 0 ? (
                  <p className="empty-state-inline">Bu numuneye bağlı bilimsel veri seti bulunmuyor.</p>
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
              ? 'Yeni Biyolojik Numune Kaydı Oluştur'
              : 'Numune Bilgilerini Güncelle'
          }
          subtitle={
            <>
              Laboratuvar: <strong>{session.activeLab.name}</strong> (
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
                    Numune Kodu (Laboratuvar İçi Benzersiz) *
                  </label>
                  <input
                    id="form-sample-code"
                    type="text"
                    required
                    minLength={2}
                    maxLength={64}
                    placeholder="Örn: SMP-2026-WHEAT-010"
                    value={formState.sampleCode}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, sampleCode: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-name">Numune Adı *</label>
                  <input
                    id="form-sample-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={200}
                    placeholder="Örn: DREB2A T2 Kuraklık Stresi Kök Dokusu"
                    value={formState.name}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, name: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-type">Numune Türü *</label>
                  <select
                    id="form-sample-type"
                    value={formState.sampleType}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, sampleType: e.target.value }))
                    }
                    className="status-select"
                  >
                    {Object.entries(SAMPLE_TYPE_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label} ({key})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-status">Numune Durumu *</label>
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
                    <option value="registered">Kayıtlı / Teslim Alındı</option>
                    <option value="in_analysis">Analizde / İşlemde</option>
                    <option value="stored">Depoda Saklanıyor</option>
                    <option value="depleted">Tükendi</option>
                    <option value="contaminated">Kontamine / Karantina</option>
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-sample-project">İlişkili Araştırma Projesi</label>
                  <select
                    id="form-sample-project"
                    value={formState.projectId}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, projectId: e.target.value }))
                    }
                    className="status-select"
                  >
                    <option value="">
                      — Genel Laboratuvar Numunesi (Proje Bağımsız) —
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
                    Sorumlu Araştırmacı *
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
                          {m.fullName} — {LAB_ROLE_LABELS[m.role]} ({m.email})
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="form-organism-species">
                    Organizma / Bitki / Tür Bilgisi
                  </label>
                  <input
                    id="form-organism-species"
                    type="text"
                    maxLength={160}
                    placeholder="Örn: Triticum aestivum L. (Ekmeklik Buğday)"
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
                    Genotip / Çeşit / Hat
                  </label>
                  <input
                    id="form-genotype-cultivar"
                    type="text"
                    maxLength={160}
                    placeholder="Örn: Gerek-79 (T1 CRISPR-DREB2A Hat-4)"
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
                  <label htmlFor="form-material-type">Doku / Materyal Tipi</label>
                  <input
                    id="form-material-type"
                    type="text"
                    maxLength={160}
                    placeholder="Örn: Bayrak yaprağı meristem dokusu / Genomik DNA"
                    value={formState.materialType}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, materialType: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-collection-date">
                    Toplanma / Oluşturulma Tarihi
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
                  <label htmlFor="form-source">Numune Kaynağı / Köken</label>
                  <input
                    id="form-source"
                    type="text"
                    maxLength={240}
                    placeholder="Örn: Sera C-12 / İklimlendirme Kabini B-04 / Tarla Parsel 7"
                    value={formState.source}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, source: e.target.value }))
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="form-storage-condition">Saklama Koşulu</label>
                  <input
                    id="form-storage-condition"
                    type="text"
                    maxLength={160}
                    placeholder="Örn: -80°C Ultra Derin Dondurucu"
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
                  Saklama Yeri / Dolap / Raf / Kutu / Konum
                </label>
                <input
                  id="form-storage-location"
                  type="text"
                  maxLength={200}
                  placeholder="Örn: UFD-01 / Raf-2 / Kutu-A3 / Konum B04"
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
                <label htmlFor="form-description">Açıklama</label>
                <textarea
                  id="form-description"
                  rows={2}
                  maxLength={2000}
                  placeholder="Numune hazırlık protokolü, deneysel bağlam ve amaç..."
                  value={formState.description}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, description: e.target.value }))
                  }
                />
              </div>

              <div className="form-group">
                <label htmlFor="form-notes">Laboratuvar Notları</label>
                <textarea
                  id="form-notes"
                  rows={2}
                  maxLength={4000}
                  placeholder="Kalite kontrol gözlemleri, saflık oranları veya özel uyarılar..."
                  value={formState.notes}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, notes: e.target.value }))
                  }
                />
              </div>

              <div className="metadata-editor-block">
                <div className="metadata-editor-header">
                  <label>Esnek Teknik Özellikler (Metadata)</label>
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
                      placeholder="Özellik adı (örn. concentrationNgUl)"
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
                      placeholder="Değer (örn. 142.5)"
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
                  Vazgeç
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={submittingForm}
                >
                  {submittingForm
                    ? 'Kaydediliyor...'
                    : pendingCreatedSample
                      ? 'Özel Alanları Tekrar Kaydet'
                      : formMode === 'create'
                        ? 'Numuneyi Kaydet'
                        : 'Değişiklikleri Kaydet'}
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
              <h3 id="archive-modal-title">Numuneyi Arşivle</h3>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setArchivingSample(null)}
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
                  <code>{archivingSample.sampleCode}</code> kodlu{' '}
                  <strong>{archivingSample.name}</strong> numunesini arşivlemek
                  üzeresiniz. LIMS veri bütünlüğü kuralları gereği numune kaydı ve
                  denetim izi kalıcı olarak korunur; durum <strong>Arşivlendi</strong>{' '}
                  olarak işaretlenir.
                </p>

                <div className="form-group">
                  <label htmlFor="archive-reason-input">
                    Arşivleme Gerekçesi / Notu (İsteğe Bağlı)
                  </label>
                  <textarea
                    id="archive-reason-input"
                    rows={3}
                    maxLength={500}
                    placeholder="Örn: Sekans doğrulama çalışması tamamlandı, kalan ekstrakt uzun süreli arşive kaldırıldı."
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
