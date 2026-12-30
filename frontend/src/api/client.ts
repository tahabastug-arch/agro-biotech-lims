import { getActiveLocale, translate } from '../i18n/I18nContext.js';
import type { Locale } from '../i18n/types.js';
import type {
  AnalysesListResponse,
  AnalysisCategory,
  AnalysisConfigurationItem,
  AnalysisDataPreviewResult,
  AnalysisDetailItem,
  AnalysisFilterRule,
  AnalysisMethod,
  AnalysisStatus,
  AnalysisSummaryItem,
  AuthSessionPayload,
  ExperimentalDesign,
  MissingDataPolicy,
  MultipleComparisonAdjustment,
  VariableTransformation,
  CompleteEquipmentUsagePayload,
  ComputedCalibrationStatus,
  CreateCalibrationPayload,
  CreateElnCorrectionPayload,
  CreateElnEntryPayload,
  CreateEquipmentPayload,
  CreateExperimentGroupPayload,
  CreateExperimentPayload,
  CreateExperimentReplicatePayload,
  CreateInventoryItemPayload,
  CreateInventoryLotPayload,
  CreateMaintenancePayload,
  CreateProtocolPayload,
  CreateProtocolVersionPayload,
  CreateReservationPayload,
  CreateSamplePayload,
  CreateStorageLocationPayload,
  CsvColumnMappingInput,
  CsvImportPreviewResult,
  DatasetDataSource,
  DatasetDetailItem,
  DatasetImportBatchItem,
  DatasetObservationItem,
  DatasetObservationsListResponse,
  DatasetStatus,
  DatasetSummaryItem,
  DatasetSummaryResponse,
  DatasetValidationReport,
  DatasetVariableItem,
  DatasetsListResponse,
  DerivationFormulaSpec,
  ElnEntriesListResponse,
  ElnEntryDetailItem,
  EquipmentAlertsSummary,
  EquipmentCalibrationItem,
  EquipmentDetailItem,
  EquipmentListResponse,
  EquipmentMaintenanceItem,
  EquipmentReservationItem,
  EquipmentStatus,
  EquipmentSummaryItem,
  EquipmentUsageLogItem,
  ExperimentDetailItem,
  ExperimentSortBy,
  ExperimentStatus,
  ExperimentsListResponse,
  HealthResponse,
  InventoryAlertsSummary,
  InventoryItemDetail,
  InventoryItemStatus,
  InventoryItemSummary,
  InventoryItemsListResponse,
  InventoryLotDetail,
  InventoryLotItem,
  InventoryLotStatus,
  InventoryMaterialType,
  LinkSampleToExperimentPayload,
  ProjectStatus,
  ProjectMutationResponse,
  ProjectsListResponse,
  CreateProjectRequest,
  UpdateProjectRequest,
  ProtocolDetailItem,
  ProtocolsListResponse,
  RecordStockMovementPayload,
  ReservationStatus,
  SampleItem,
  SampleSortBy,
  SampleStatus,
  SamplesListResponse,
  SortOrder,
  StartEquipmentUsagePayload,
  StockMovementItem,
  StockMovementType,
  StockMovementsListResponse,
  StorageLocationItem,
  UpdateElnEntryPayload,
  UpdateEquipmentPayload,
  UpdateExperimentGroupPayload,
  UpdateExperimentPayload,
  UpdateExperimentReplicatePayload,
  UpdateInventoryItemPayload,
  UpdateSamplePayload,
  VariableDataType,
} from '../types/api.js';

/**
 * API Base URL strategy:
 * - Development (default): Uses relative `/api/v1` path, proxied same-origin by
 *   Vite (`frontend/vite.config.ts`) to `http://127.0.0.1:4000/api/v1` while
 *   preserving Origin, HttpOnly SameSite=Lax cookies, and X-CSRF-Token headers.
 * - Direct local override: Set `VITE_API_BASE_URL=http://127.0.0.1:4000/api/v1`
 *   (or `http://127.0.0.1:4000`).
 * - Production: Leave unset/set to `/api/v1` behind a same-origin reverse proxy,
 *   or set to `https://api.<domain>/api/v1` when hosted on a dedicated API origin.
 */
const rawApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
const API_BASE_URL =
  rawApiBaseUrl && rawApiBaseUrl.length > 0
    ? rawApiBaseUrl.replace(/\/+$/, '')
    : '/api/v1';

export function appendLocaleQuery(path: string, locale: Locale = getActiveLocale()): string {
  const [beforeHash, hashPart] = path.split('#', 2);
  const [pathname, queryStr] = (beforeHash ?? '').split('?', 2);
  const params = new URLSearchParams(queryStr ?? '');
  if (!params.has('lang')) {
    params.set('lang', locale);
  }
  const rebuilt = `${pathname ?? ''}?${params.toString()}`;
  return hashPart !== undefined ? `${rebuilt}#${hashPart}` : rebuilt;
}

export function buildApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const pathWithoutQuery = normalized.split('?')[0] ?? normalized;
  const shouldAttachLang =
    pathWithoutQuery === '/docs' ||
    pathWithoutQuery.endsWith('.pdf') ||
    pathWithoutQuery.endsWith('/docs');
  const finalPath = shouldAttachLang ? appendLocaleQuery(normalized) : normalized;
  return `${API_BASE_URL}${finalPath}`;
}

let inMemoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export class ApiClientError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
  } = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const activeLocale = getActiveLocale();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': activeLocale,
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (method !== 'GET' && inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const code = data?.error?.code ?? 'API_ERROR';
    const message =
      data?.error?.message ?? translate(getActiveLocale(), 'api.error.requestFailed');
    throw new ApiClientError(response.status, code, message, data?.error?.details);
  }

  return data as T;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return apiRequest<HealthResponse>('/health');
}

export async function login(email: string, password: string): Promise<AuthSessionPayload> {
  const payload = await apiRequest<AuthSessionPayload>('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  setCsrfToken(payload.csrfToken);
  return payload;
}

export async function fetchCurrentSession(): Promise<AuthSessionPayload> {
  const payload = await apiRequest<AuthSessionPayload>('/me');
  setCsrfToken(payload.csrfToken);
  return payload;
}

export async function switchLab(labId: string): Promise<AuthSessionPayload> {
  const payload = await apiRequest<AuthSessionPayload>('/auth/switch-lab', {
    method: 'POST',
    body: { labId },
  });
  setCsrfToken(payload.csrfToken);
  return payload;
}

export async function logout(): Promise<void> {
  await apiRequest<{ ok: boolean }>('/auth/logout', {
    method: 'POST',
    body: {},
  });
  setCsrfToken(null);
}

export async function fetchProjects(params?: {
  status?: ProjectStatus | '';
  search?: string;
}): Promise<ProjectsListResponse> {
  const searchParams = new URLSearchParams();
  if (params?.status) {
    searchParams.set('status', params.status);
  }
  if (params?.search && params.search.trim().length > 0) {
    searchParams.set('search', params.search.trim());
  }
  const qs = searchParams.toString();
  return apiRequest<ProjectsListResponse>(qs ? `/projects?${qs}` : '/projects');
}

export async function createProjectApi(
  payload: CreateProjectRequest
): Promise<ProjectMutationResponse> {
  return apiRequest<ProjectMutationResponse>('/projects', {
    method: 'POST',
    body: payload,
  });
}

export async function updateProjectApi(
  projectId: string,
  payload: UpdateProjectRequest
): Promise<ProjectMutationResponse> {
  return apiRequest<ProjectMutationResponse>(`/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteProjectApi(
  projectId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/projects/${encodeURIComponent(projectId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function fetchSamples(params?: {
  search?: string;
  sampleType?: string;
  status?: SampleStatus | '';
  projectId?: string;
  collectedFrom?: string;
  collectedTo?: string;
  sortBy?: SampleSortBy;
  sortOrder?: SortOrder;
  page?: number;
  pageSize?: number;
}): Promise<SamplesListResponse> {
  const searchParams = new URLSearchParams();
  if (params?.search && params.search.trim().length > 0) {
    searchParams.set('search', params.search.trim());
  }
  if (params?.sampleType && params.sampleType.trim().length > 0) {
    searchParams.set('sampleType', params.sampleType.trim());
  }
  if (params?.status) {
    searchParams.set('status', params.status);
  }
  if (params?.projectId && params.projectId.trim().length > 0) {
    searchParams.set('projectId', params.projectId.trim());
  }
  if (params?.collectedFrom) {
    searchParams.set('collectedFrom', params.collectedFrom);
  }
  if (params?.collectedTo) {
    searchParams.set('collectedTo', params.collectedTo);
  }
  if (params?.sortBy) {
    searchParams.set('sortBy', params.sortBy);
  }
  if (params?.sortOrder) {
    searchParams.set('sortOrder', params.sortOrder);
  }
  if (params?.page) {
    searchParams.set('page', String(params.page));
  }
  if (params?.pageSize) {
    searchParams.set('pageSize', String(params.pageSize));
  }
  const qs = searchParams.toString();
  return apiRequest<SamplesListResponse>(qs ? `/samples?${qs}` : '/samples');
}

export async function fetchSampleById(sampleId: string): Promise<{ sample: SampleItem }> {
  return apiRequest<{ sample: SampleItem }>(`/samples/${encodeURIComponent(sampleId)}`);
}

export async function createSample(
  payload: CreateSamplePayload
): Promise<{ sample: SampleItem }> {
  return apiRequest<{ sample: SampleItem }>('/samples', {
    method: 'POST',
    body: payload,
  });
}

export async function updateSample(
  sampleId: string,
  payload: UpdateSamplePayload
): Promise<{ sample: SampleItem }> {
  return apiRequest<{ sample: SampleItem }>(`/samples/${encodeURIComponent(sampleId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function archiveSample(
  sampleId: string,
  reason?: string | null
): Promise<{ sample: SampleItem }> {
  return apiRequest<{ sample: SampleItem }>(
    `/samples/${encodeURIComponent(sampleId)}/archive`,
    {
      method: 'POST',
      body: reason ? { reason } : {},
    }
  );
}

export async function unarchiveSampleApi(
  sampleId: string
): Promise<{ sample: SampleItem }> {
  return apiRequest<{ sample: SampleItem }>(
    `/samples/${encodeURIComponent(sampleId)}/unarchive`,
    {
      method: 'POST',
      body: {},
    }
  );
}

export async function deleteSampleApi(
  sampleId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; sampleCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/samples/${encodeURIComponent(sampleId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function aliquotSampleApi(
  sampleId: string,
  payload: import('../types/api.js').AliquotSamplePayload
): Promise<import('../types/api.js').AliquotSampleResponse> {
  return apiRequest<import('../types/api.js').AliquotSampleResponse>(
    `/samples/${encodeURIComponent(sampleId)}/aliquot`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function poolSamplesApi(
  payload: import('../types/api.js').PoolSamplesPayload
): Promise<import('../types/api.js').PoolSamplesResponse> {
  return apiRequest<import('../types/api.js').PoolSamplesResponse>('/samples/pool', {
    method: 'POST',
    body: payload,
  });
}

export async function getSampleLineageApi(
  sampleId: string,
  maxDepth = 6
): Promise<import('../types/api.js').SampleLineageResponse> {
  return apiRequest<import('../types/api.js').SampleLineageResponse>(
    `/samples/${encodeURIComponent(sampleId)}/lineage?maxDepth=${encodeURIComponent(String(maxDepth))}`
  );
}

// Experiment Management API
export async function fetchExperiments(params?: {
  search?: string;
  projectId?: string;
  experimentType?: string;
  designType?: string;
  status?: ExperimentStatus | '';
  dateFrom?: string;
  dateTo?: string;
  sortBy?: ExperimentSortBy;
  sortOrder?: SortOrder;
  page?: number;
  pageSize?: number;
}): Promise<ExperimentsListResponse> {
  const searchParams = new URLSearchParams();
  if (params?.search && params.search.trim().length > 0) {
    searchParams.set('search', params.search.trim());
  }
  if (params?.projectId && params.projectId.trim().length > 0) {
    searchParams.set('projectId', params.projectId.trim());
  }
  if (params?.experimentType && params.experimentType.trim().length > 0) {
    searchParams.set('experimentType', params.experimentType.trim());
  }
  if (params?.designType && params.designType.trim().length > 0) {
    searchParams.set('designType', params.designType.trim());
  }
  if (params?.status) {
    searchParams.set('status', params.status);
  }
  if (params?.dateFrom) {
    searchParams.set('dateFrom', params.dateFrom);
  }
  if (params?.dateTo) {
    searchParams.set('dateTo', params.dateTo);
  }
  if (params?.sortBy) {
    searchParams.set('sortBy', params.sortBy);
  }
  if (params?.sortOrder) {
    searchParams.set('sortOrder', params.sortOrder);
  }
  if (params?.page) {
    searchParams.set('page', String(params.page));
  }
  if (params?.pageSize) {
    searchParams.set('pageSize', String(params.pageSize));
  }
  const qs = searchParams.toString();
  return apiRequest<ExperimentsListResponse>(qs ? `/experiments?${qs}` : '/experiments');
}

export async function fetchExperimentById(
  experimentId: string
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}`
  );
}

export async function createExperiment(
  payload: CreateExperimentPayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>('/experiments', {
    method: 'POST',
    body: payload,
  });
}

export async function updateExperiment(
  experimentId: string,
  payload: UpdateExperimentPayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export async function archiveExperiment(
  experimentId: string,
  reason?: string | null
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/archive`,
    {
      method: 'POST',
      body: reason ? { reason } : {},
    }
  );
}

export async function unarchiveExperimentApi(
  experimentId: string,
  targetStatus?: 'planned' | 'active'
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/unarchive`,
    {
      method: 'POST',
      body: targetStatus ? { targetStatus } : {},
    }
  );
}

export async function deleteExperimentApi(
  experimentId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; experimentCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/experiments/${encodeURIComponent(experimentId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function deleteSpatialLayoutApi(
  experimentId: string,
  layoutId: string
): Promise<{ deletedId: string; code: string }> {
  return apiRequest(
    `/experiments/${encodeURIComponent(experimentId)}/spatial-layouts/${encodeURIComponent(layoutId)}`,
    { method: 'DELETE' }
  );
}

export async function createExperimentGroupApi(
  experimentId: string,
  payload: CreateExperimentGroupPayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/groups`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function updateExperimentGroupApi(
  experimentId: string,
  groupId: string,
  payload: UpdateExperimentGroupPayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/groups/${encodeURIComponent(groupId)}`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export async function deleteExperimentGroupApi(
  experimentId: string,
  groupId: string
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/groups/${encodeURIComponent(groupId)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function generateReplicatesForGroupApi(
  experimentId: string,
  groupId: string
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/groups/${encodeURIComponent(groupId)}/replicates/generate`,
    {
      method: 'POST',
      body: {},
    }
  );
}

export async function createExperimentReplicateApi(
  experimentId: string,
  payload: CreateExperimentReplicatePayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/replicates`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function updateExperimentReplicateApi(
  experimentId: string,
  replicateId: string,
  payload: UpdateExperimentReplicatePayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/replicates/${encodeURIComponent(replicateId)}`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export async function linkSampleToExperimentApi(
  experimentId: string,
  payload: LinkSampleToExperimentPayload
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/samples`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function unlinkSampleFromExperimentApi(
  experimentId: string,
  sampleId: string,
  reason?: string | null
): Promise<{ experiment: ExperimentDetailItem }> {
  return apiRequest<{ experiment: ExperimentDetailItem }>(
    `/experiments/${encodeURIComponent(experimentId)}/samples/${encodeURIComponent(sampleId)}/unlink`,
    {
      method: 'POST',
      body: reason ? { reason } : {},
    }
  );
}

// ============================================================================
// ELN & Protocols API
// ============================================================================

export async function fetchProtocols(params: {
  search?: string;
  category?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
} = {}): Promise<ProtocolsListResponse> {
  const sp = new URLSearchParams();
  if (params.search) sp.set('search', params.search);
  if (params.category) sp.set('category', params.category);
  if (params.status) sp.set('status', params.status);
  if (params.sortBy) sp.set('sortBy', params.sortBy);
  if (params.sortOrder) sp.set('sortOrder', params.sortOrder);
  if (params.page) sp.set('page', String(params.page));
  if (params.pageSize) sp.set('pageSize', String(params.pageSize));
  const qs = sp.toString();
  return apiRequest<ProtocolsListResponse>(qs ? `/protocols?${qs}` : '/protocols');
}

export async function fetchProtocolById(id: string): Promise<{ protocol: ProtocolDetailItem }> {
  return apiRequest<{ protocol: ProtocolDetailItem }>(`/protocols/${encodeURIComponent(id)}`);
}

export async function createProtocolApi(
  payload: CreateProtocolPayload
): Promise<{ protocol: ProtocolDetailItem }> {
  return apiRequest<{ protocol: ProtocolDetailItem }>('/protocols', {
    method: 'POST',
    body: payload,
  });
}

export async function updateProtocolApi(
  id: string,
  payload: {
    title?: string;
    description?: string | null;
    purpose?: string | null;
    category?: string;
    organismOrMaterial?: string | null;
    status?: string;
  }
): Promise<{ protocol: ProtocolDetailItem }> {
  return apiRequest<{ protocol: ProtocolDetailItem }>(`/protocols/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function createProtocolVersionApi(
  protocolId: string,
  payload: CreateProtocolVersionPayload
): Promise<{ protocol: ProtocolDetailItem }> {
  return apiRequest<{ protocol: ProtocolDetailItem }>(
    `/protocols/${encodeURIComponent(protocolId)}/versions`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function fetchElnEntries(params: {
  search?: string;
  experimentId?: string;
  sampleId?: string;
  entryType?: string;
  status?: string;
  createdByUserId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
} = {}): Promise<ElnEntriesListResponse> {
  const sp = new URLSearchParams();
  if (params.search) sp.set('search', params.search);
  if (params.experimentId) sp.set('experimentId', params.experimentId);
  if (params.sampleId) sp.set('sampleId', params.sampleId);
  if (params.entryType) sp.set('entryType', params.entryType);
  if (params.status) sp.set('status', params.status);
  if (params.createdByUserId) sp.set('createdByUserId', params.createdByUserId);
  if (params.dateFrom) sp.set('dateFrom', params.dateFrom);
  if (params.dateTo) sp.set('dateTo', params.dateTo);
  if (params.sortBy) sp.set('sortBy', params.sortBy);
  if (params.sortOrder) sp.set('sortOrder', params.sortOrder);
  if (params.page) sp.set('page', String(params.page));
  if (params.pageSize) sp.set('pageSize', String(params.pageSize));
  const qs = sp.toString();
  return apiRequest<ElnEntriesListResponse>(qs ? `/eln/entries?${qs}` : '/eln/entries');
}

export async function fetchElnEntryById(id: string): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>(`/eln/entries/${encodeURIComponent(id)}`);
}

export async function createElnEntryApi(
  payload: CreateElnEntryPayload
): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>('/eln/entries', {
    method: 'POST',
    body: payload,
  });
}

export async function updateElnEntryApi(
  id: string,
  payload: UpdateElnEntryPayload
): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>(`/eln/entries/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function finalizeElnEntryApi(
  id: string,
  signature?: import('../types/api.js').InlineSignaturePayload | null
): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>(
    `/eln/entries/${encodeURIComponent(id)}/finalize`,
    {
      method: 'POST',
      body: signature ? { signature } : {},
    }
  );
}

export async function createElnCorrectionApi(
  targetEntryId: string,
  payload: CreateElnCorrectionPayload
): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>(
    `/eln/entries/${encodeURIComponent(targetEntryId)}/corrections`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function archiveElnEntryApi(
  id: string,
  reason?: string | null
): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>(
    `/eln/entries/${encodeURIComponent(id)}/archive`,
    {
      method: 'POST',
      body: reason ? { reason } : {},
    }
  );
}

export async function reopenElnEntryApi(
  id: string
): Promise<{ entry: ElnEntryDetailItem }> {
  return apiRequest<{ entry: ElnEntryDetailItem }>(
    `/eln/entries/${encodeURIComponent(id)}/reopen`,
    {
      method: 'POST',
      body: {},
    }
  );
}

export async function deleteElnEntryApi(
  id: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; entryCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/eln/entries/${encodeURIComponent(id)}${qs}`, {
    method: 'DELETE',
  });
}

export async function deleteProtocolApi(
  id: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; protocolCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/protocols/${encodeURIComponent(id)}${qs}`, {
    method: 'DELETE',
  });
}

// ============================================================================
// Y6: Laboratory Inventory & Consumables API
// ============================================================================

export async function listStorageLocationsApi(
  activeOnly = false
): Promise<{ items: StorageLocationItem[] }> {
  const qs = activeOnly ? '?activeOnly=true' : '';
  return apiRequest<{ items: StorageLocationItem[] }>(`/inventory/locations${qs}`);
}

export async function createStorageLocationApi(
  payload: CreateStorageLocationPayload
): Promise<{ location: StorageLocationItem }> {
  return apiRequest<{ location: StorageLocationItem }>('/inventory/locations', {
    method: 'POST',
    body: payload,
  });
}

export async function updateStorageLocationApi(
  id: string,
  payload: Partial<CreateStorageLocationPayload> & { isActive?: boolean }
): Promise<{ location: StorageLocationItem }> {
  return apiRequest<{ location: StorageLocationItem }>(
    `/inventory/locations/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export async function getInventoryAlertsApi(): Promise<InventoryAlertsSummary> {
  return apiRequest<InventoryAlertsSummary>('/inventory/alerts');
}

// ============================================================================
// Phase 1: Visual Storage Containers & Plate Maps API
// ============================================================================

export async function listStorageContainersApi(params?: {
  locationId?: string;
  containerType?: import('../types/api.js').StorageContainerType;
  activeOnly?: boolean;
  search?: string;
}): Promise<{
  items: import('../types/api.js').StorageContainerSummary[];
  occupancySummary: import('../types/api.js').StorageOccupancyOverview;
}> {
  const qs = new URLSearchParams();
  if (params?.locationId) qs.set('locationId', params.locationId);
  if (params?.containerType) qs.set('containerType', params.containerType);
  if (params?.activeOnly) qs.set('activeOnly', 'true');
  if (params?.search) qs.set('search', params.search);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/inventory/containers${suffix}`);
}

export async function getStorageContainerDetailApi(
  containerId: string,
  includeHistory = false
): Promise<{ container: import('../types/api.js').StorageContainerDetail }> {
  const qs = includeHistory ? '?includeHistory=true' : '';
  return apiRequest(`/inventory/containers/${encodeURIComponent(containerId)}${qs}`);
}

export async function createStorageContainerApi(
  payload: import('../types/api.js').CreateStorageContainerPayload
): Promise<{ container: import('../types/api.js').StorageContainerSummary }> {
  return apiRequest('/inventory/containers', {
    method: 'POST',
    body: payload,
  });
}

export async function updateStorageContainerApi(
  containerId: string,
  payload: Partial<import('../types/api.js').CreateStorageContainerPayload> & {
    isActive?: boolean;
  }
): Promise<{ container: import('../types/api.js').StorageContainerSummary }> {
  return apiRequest(`/inventory/containers/${encodeURIComponent(containerId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function assignStorageSlotApi(
  containerId: string,
  payload: import('../types/api.js').AssignStorageSlotPayload
): Promise<{ slot: import('../types/api.js').StorageSlotAssignmentItem }> {
  return apiRequest(`/inventory/containers/${encodeURIComponent(containerId)}/slots`, {
    method: 'POST',
    body: payload,
  });
}

export async function moveStorageSlotApi(
  containerId: string,
  assignmentId: string,
  payload: import('../types/api.js').MoveStorageSlotPayload
): Promise<{
  previousAssignment: import('../types/api.js').StorageSlotAssignmentItem;
  newAssignment: import('../types/api.js').StorageSlotAssignmentItem;
}> {
  return apiRequest(
    `/inventory/containers/${encodeURIComponent(containerId)}/slots/${encodeURIComponent(assignmentId)}/move`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function removeStorageSlotApi(
  containerId: string,
  assignmentId: string,
  notes?: string | null
): Promise<{ slot: import('../types/api.js').StorageSlotAssignmentItem }> {
  return apiRequest(
    `/inventory/containers/${encodeURIComponent(containerId)}/slots/${encodeURIComponent(assignmentId)}/remove`,
    {
      method: 'POST',
      body: notes ? { notes } : {},
    }
  );
}

export async function listInventoryItemsApi(params?: {
  search?: string;
  category?: string;
  materialType?: InventoryMaterialType;
  status?: InventoryItemStatus;
  criticalOnly?: boolean;
  expiringSoonOnly?: boolean;
  depletedOnly?: boolean;
  sortBy?: 'name' | 'itemCode' | 'totalQuantity' | 'createdAt';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}): Promise<InventoryItemsListResponse> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.category) qs.set('category', params.category);
  if (params?.materialType) qs.set('materialType', params.materialType);
  if (params?.status) qs.set('status', params.status);
  if (params?.criticalOnly) qs.set('criticalOnly', 'true');
  if (params?.expiringSoonOnly) qs.set('expiringSoonOnly', 'true');
  if (params?.depletedOnly) qs.set('depletedOnly', 'true');
  if (params?.sortBy) qs.set('sortBy', params.sortBy);
  if (params?.sortDir) qs.set('sortDir', params.sortDir);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const queryStr = qs.toString();
  return apiRequest<InventoryItemsListResponse>(
    `/inventory/items${queryStr ? `?${queryStr}` : ''}`
  );
}

export async function getInventoryItemApi(id: string): Promise<{ item: InventoryItemDetail }> {
  return apiRequest<{ item: InventoryItemDetail }>(`/inventory/items/${encodeURIComponent(id)}`);
}

export async function createInventoryItemApi(
  payload: CreateInventoryItemPayload
): Promise<{ item: InventoryItemSummary }> {
  return apiRequest<{ item: InventoryItemSummary }>('/inventory/items', {
    method: 'POST',
    body: payload,
  });
}

export async function updateInventoryItemApi(
  id: string,
  payload: UpdateInventoryItemPayload
): Promise<{ item: InventoryItemSummary }> {
  return apiRequest<{ item: InventoryItemSummary }>(`/inventory/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function archiveInventoryItemApi(
  id: string
): Promise<{ item: InventoryItemSummary }> {
  return apiRequest<{ item: InventoryItemSummary }>(
    `/inventory/items/${encodeURIComponent(id)}/archive`,
    {
      method: 'POST',
      body: {},
    }
  );
}

export async function deleteInventoryItemApi(
  id: string
): Promise<{ deletedId: string; itemCode: string }> {
  return apiRequest<{ deletedId: string; itemCode: string }>(
    `/inventory/items/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function createInventoryLotApi(
  payload: CreateInventoryLotPayload
): Promise<{ lot: InventoryLotItem }> {
  return apiRequest<{ lot: InventoryLotItem }>('/inventory/lots', {
    method: 'POST',
    body: payload,
  });
}

export async function getInventoryLotApi(id: string): Promise<{ lot: InventoryLotDetail }> {
  return apiRequest<{ lot: InventoryLotDetail }>(`/inventory/lots/${encodeURIComponent(id)}`);
}

export async function moveInventoryLotLocationApi(
  lotId: string,
  toLocationId: string | null,
  reason?: string | null
): Promise<{ lot: InventoryLotDetail }> {
  return apiRequest<{ lot: InventoryLotDetail }>(
    `/inventory/lots/${encodeURIComponent(lotId)}/move`,
    {
      method: 'POST',
      body: { toLocationId, reason: reason ?? null },
    }
  );
}

export async function updateInventoryLotStatusApi(
  lotId: string,
  payload: { status: InventoryLotStatus; openedDate?: string | null; notes?: string | null }
): Promise<{ lot: InventoryLotItem }> {
  return apiRequest<{ lot: InventoryLotItem }>(
    `/inventory/lots/${encodeURIComponent(lotId)}/status`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export async function listStockMovementsApi(params?: {
  inventoryItemId?: string;
  lotId?: string;
  experimentId?: string;
  elnEntryId?: string;
  movementType?: StockMovementType;
  page?: number;
  pageSize?: number;
}): Promise<StockMovementsListResponse> {
  const qs = new URLSearchParams();
  if (params?.inventoryItemId) qs.set('inventoryItemId', params.inventoryItemId);
  if (params?.lotId) qs.set('lotId', params.lotId);
  if (params?.experimentId) qs.set('experimentId', params.experimentId);
  if (params?.elnEntryId) qs.set('elnEntryId', params.elnEntryId);
  if (params?.movementType) qs.set('movementType', params.movementType);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const queryStr = qs.toString();
  return apiRequest<StockMovementsListResponse>(
    `/inventory/movements${queryStr ? `?${queryStr}` : ''}`
  );
}

export async function recordStockMovementApi(
  payload: RecordStockMovementPayload
): Promise<{ movement: StockMovementItem }> {
  return apiRequest<{ movement: StockMovementItem }>('/inventory/movements', {
    method: 'POST',
    body: payload,
  });
}

export async function reverseStockMovementApi(
  movementId: string,
  reason: string
): Promise<{ movement: StockMovementItem }> {
  return apiRequest<{ movement: StockMovementItem }>(
    `/inventory/movements/${encodeURIComponent(movementId)}/reverse`,
    {
      method: 'POST',
      body: { reason },
    }
  );
}

// ============================================================================
// Y7: Equipment & Instruments Management API
// ============================================================================

export async function listEquipmentApi(params?: {
  page?: number;
  pageSize?: number;
  q?: string;
  category?: string;
  status?: EquipmentStatus | '';
  calibrationStatus?: ComputedCalibrationStatus | '';
  maintenanceDue?: boolean;
  includeArchived?: boolean;
  sortBy?: 'equipmentCode' | 'name' | 'category' | 'status' | 'createdAt';
  sortOrder?: SortOrder;
}): Promise<EquipmentListResponse> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  if (params?.q) qs.set('q', params.q);
  if (params?.category) qs.set('category', params.category);
  if (params?.status) qs.set('status', params.status);
  if (params?.calibrationStatus) qs.set('calibrationStatus', params.calibrationStatus);
  if (params?.maintenanceDue !== undefined) qs.set('maintenanceDue', String(params.maintenanceDue));
  if (params?.includeArchived !== undefined) qs.set('includeArchived', String(params.includeArchived));
  if (params?.sortBy) qs.set('sortBy', params.sortBy);
  if (params?.sortOrder) qs.set('sortOrder', params.sortOrder);
  const query = qs.toString();
  return apiRequest<EquipmentListResponse>(`/equipment${query ? `?${query}` : ''}`);
}

export async function getEquipmentDetailApi(equipmentId: string): Promise<{ equipment: EquipmentDetailItem }> {
  return apiRequest<{ equipment: EquipmentDetailItem }>(`/equipment/${encodeURIComponent(equipmentId)}`);
}

export async function createEquipmentApi(payload: CreateEquipmentPayload): Promise<{ equipment: EquipmentSummaryItem }> {
  return apiRequest<{ equipment: EquipmentSummaryItem }>('/equipment', {
    method: 'POST',
    body: payload,
  });
}

export async function updateEquipmentApi(
  equipmentId: string,
  payload: UpdateEquipmentPayload
): Promise<{ equipment: EquipmentSummaryItem }> {
  return apiRequest<{ equipment: EquipmentSummaryItem }>(`/equipment/${encodeURIComponent(equipmentId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function archiveEquipmentApi(equipmentId: string): Promise<{ equipment: EquipmentSummaryItem }> {
  return apiRequest<{ equipment: EquipmentSummaryItem }>(`/equipment/${encodeURIComponent(equipmentId)}/archive`, {
    method: 'POST',
  });
}

export async function getEquipmentAlertsApi(windowDays = 30): Promise<EquipmentAlertsSummary> {
  return apiRequest<EquipmentAlertsSummary>(`/equipment/alerts?windowDays=${windowDays}`);
}

export async function listEquipmentReservationsApi(params?: {
  equipmentId?: string;
  experimentId?: string;
  status?: ReservationStatus | '';
  from?: string;
  to?: string;
}): Promise<{ items: EquipmentReservationItem[] }> {
  const qs = new URLSearchParams();
  if (params?.equipmentId) qs.set('equipmentId', params.equipmentId);
  if (params?.experimentId) qs.set('experimentId', params.experimentId);
  if (params?.status) qs.set('status', params.status);
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  const query = qs.toString();
  return apiRequest<{ items: EquipmentReservationItem[] }>(
    `/equipment/reservations${query ? `?${query}` : ''}`
  );
}

export async function createEquipmentReservationApi(
  payload: CreateReservationPayload
): Promise<{ reservation: EquipmentReservationItem }> {
  return apiRequest<{ reservation: EquipmentReservationItem }>('/equipment/reservations', {
    method: 'POST',
    body: payload,
  });
}

export async function approveEquipmentReservationApi(
  reservationId: string
): Promise<{ reservation: EquipmentReservationItem }> {
  return apiRequest<{ reservation: EquipmentReservationItem }>(
    `/equipment/reservations/${encodeURIComponent(reservationId)}/approve`,
    { method: 'POST' }
  );
}

export async function rejectEquipmentReservationApi(
  reservationId: string,
  rejectionReason: string
): Promise<{ reservation: EquipmentReservationItem }> {
  return apiRequest<{ reservation: EquipmentReservationItem }>(
    `/equipment/reservations/${encodeURIComponent(reservationId)}/reject`,
    {
      method: 'POST',
      body: { rejectionReason },
    }
  );
}

export async function cancelEquipmentReservationApi(
  reservationId: string
): Promise<{ reservation: EquipmentReservationItem }> {
  return apiRequest<{ reservation: EquipmentReservationItem }>(
    `/equipment/reservations/${encodeURIComponent(reservationId)}/cancel`,
    { method: 'POST' }
  );
}

export async function listEquipmentMaintenanceApi(
  equipmentId?: string
): Promise<{ items: EquipmentMaintenanceItem[] }> {
  const qs = equipmentId ? `?equipmentId=${encodeURIComponent(equipmentId)}` : '';
  return apiRequest<{ items: EquipmentMaintenanceItem[] }>(`/equipment/maintenance${qs}`);
}

export async function createEquipmentMaintenanceApi(
  payload: CreateMaintenancePayload
): Promise<{ record: EquipmentMaintenanceItem }> {
  return apiRequest<{ record: EquipmentMaintenanceItem }>('/equipment/maintenance', {
    method: 'POST',
    body: payload,
  });
}

export async function listEquipmentCalibrationsApi(
  equipmentId?: string
): Promise<{ items: EquipmentCalibrationItem[] }> {
  const qs = equipmentId ? `?equipmentId=${encodeURIComponent(equipmentId)}` : '';
  return apiRequest<{ items: EquipmentCalibrationItem[] }>(`/equipment/calibrations${qs}`);
}

export async function createEquipmentCalibrationApi(
  payload: CreateCalibrationPayload
): Promise<{ record: EquipmentCalibrationItem }> {
  return apiRequest<{ record: EquipmentCalibrationItem }>('/equipment/calibrations', {
    method: 'POST',
    body: payload,
  });
}

export async function listEquipmentUsageLogsApi(params?: {
  equipmentId?: string;
  experimentId?: string;
  elnEntryId?: string;
}): Promise<{ items: EquipmentUsageLogItem[] }> {
  const qs = new URLSearchParams();
  if (params?.equipmentId) qs.set('equipmentId', params.equipmentId);
  if (params?.experimentId) qs.set('experimentId', params.experimentId);
  if (params?.elnEntryId) qs.set('elnEntryId', params.elnEntryId);
  const query = qs.toString();
  return apiRequest<{ items: EquipmentUsageLogItem[] }>(`/equipment/usage-logs${query ? `?${query}` : ''}`);
}

export async function startEquipmentUsageApi(
  payload: StartEquipmentUsagePayload
): Promise<{ usageLog: EquipmentUsageLogItem }> {
  return apiRequest<{ usageLog: EquipmentUsageLogItem }>('/equipment/usage-logs/start', {
    method: 'POST',
    body: payload,
  });
}

export async function completeEquipmentUsageApi(
  usageLogId: string,
  payload: CompleteEquipmentUsagePayload
): Promise<{ usageLog: EquipmentUsageLogItem }> {
  return apiRequest<{ usageLog: EquipmentUsageLogItem }>(
    `/equipment/usage-logs/${encodeURIComponent(usageLogId)}/complete`,
    {
      method: 'POST',
      body: payload,
    }
  );
}

// ============================================================================
// Y8: Scientific Data & Measurements Management API
// ============================================================================

export async function listDatasetsApi(params?: {
  search?: string;
  projectId?: string;
  experimentId?: string;
  sampleId?: string;
  elnEntryId?: string;
  status?: DatasetStatus | '';
  dateFrom?: string;
  dateTo?: string;
  sortBy?: 'datasetCode' | 'title' | 'status' | 'createdAt';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}): Promise<DatasetsListResponse> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.projectId) qs.set('projectId', params.projectId);
  if (params?.experimentId) qs.set('experimentId', params.experimentId);
  if (params?.sampleId) qs.set('sampleId', params.sampleId);
  if (params?.elnEntryId) qs.set('elnEntryId', params.elnEntryId);
  if (params?.status) qs.set('status', params.status);
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  if (params?.sortBy) qs.set('sortBy', params.sortBy);
  if (params?.sortDir) qs.set('sortDir', params.sortDir);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const q = qs.toString();
  return apiRequest<DatasetsListResponse>(`/datasets${q ? `?${q}` : ''}`);
}

export async function getDatasetByIdApi(datasetId: string): Promise<{ dataset: DatasetDetailItem }> {
  return apiRequest<{ dataset: DatasetDetailItem }>(`/datasets/${encodeURIComponent(datasetId)}`);
}

export async function createDatasetApi(payload: {
  datasetCode: string;
  title: string;
  description?: string | null;
  projectId?: string | null;
  experimentId?: string | null;
  elnEntryId?: string | null;
  datasetType: string;
  dataSource?: DatasetDataSource;
  tags?: string[];
}): Promise<{ dataset: DatasetSummaryItem }> {
  return apiRequest<{ dataset: DatasetSummaryItem }>('/datasets', {
    method: 'POST',
    body: payload,
  });
}

export async function archiveDatasetApi(datasetId: string): Promise<{ dataset: DatasetSummaryItem }> {
  return apiRequest<{ dataset: DatasetSummaryItem }>(`/datasets/${encodeURIComponent(datasetId)}/archive`, {
    method: 'POST',
    body: {},
  });
}

export async function validateDatasetApi(datasetId: string): Promise<{ report: DatasetValidationReport }> {
  return apiRequest<{ report: DatasetValidationReport }>(`/datasets/${encodeURIComponent(datasetId)}/validate`, {
    method: 'POST',
    body: {},
  });
}

export async function finalizeDatasetApi(
  datasetId: string
): Promise<{ dataset: DatasetSummaryItem; validation: DatasetValidationReport }> {
  return apiRequest<{ dataset: DatasetSummaryItem; validation: DatasetValidationReport }>(
    `/datasets/${encodeURIComponent(datasetId)}/finalize`,
    { method: 'POST', body: {} }
  );
}

export async function createDatasetRevisionApi(
  datasetId: string,
  reason: string
): Promise<{ dataset: DatasetSummaryItem }> {
  return apiRequest<{ dataset: DatasetSummaryItem }>(
    `/datasets/${encodeURIComponent(datasetId)}/revisions`,
    { method: 'POST', body: { reason } }
  );
}

export async function createDatasetVariableApi(
  datasetId: string,
  payload: {
    variableCode: string;
    name: string;
    description?: string | null;
    dataType: VariableDataType;
    unit?: string | null;
    minValue?: number | null;
    maxValue?: number | null;
    allowedCategories?: string[] | null;
    decimalPrecision?: number | null;
    isRequired?: boolean;
    measurementMethod?: string | null;
    protocolReference?: string | null;
  }
): Promise<{ variable: DatasetVariableItem }> {
  return apiRequest<{ variable: DatasetVariableItem }>(
    `/datasets/${encodeURIComponent(datasetId)}/variables`,
    { method: 'POST', body: payload }
  );
}

export async function createDerivedVariableApi(
  datasetId: string,
  payload: {
    variableCode: string;
    name: string;
    description?: string | null;
    unit?: string | null;
    decimalPrecision?: number | null;
    formula: DerivationFormulaSpec;
  }
): Promise<{ variable: DatasetVariableItem; computedCount: number }> {
  return apiRequest<{ variable: DatasetVariableItem; computedCount: number }>(
    `/datasets/${encodeURIComponent(datasetId)}/derived-variables`,
    { method: 'POST', body: payload }
  );
}

export async function listDatasetObservationsApi(
  datasetId: string,
  params?: {
    search?: string;
    sampleId?: string;
    equipmentUsageLogId?: string;
    elnEntryId?: string;
    sortBy?: 'observedAt' | 'observationCode' | 'createdAt';
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }
): Promise<DatasetObservationsListResponse> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.sampleId) qs.set('sampleId', params.sampleId);
  if (params?.equipmentUsageLogId) qs.set('equipmentUsageLogId', params.equipmentUsageLogId);
  if (params?.elnEntryId) qs.set('elnEntryId', params.elnEntryId);
  if (params?.sortBy) qs.set('sortBy', params.sortBy);
  if (params?.sortDir) qs.set('sortDir', params.sortDir);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const q = qs.toString();
  return apiRequest<DatasetObservationsListResponse>(
    `/datasets/${encodeURIComponent(datasetId)}/observations${q ? `?${q}` : ''}`
  );
}

export async function createDatasetObservationApi(
  datasetId: string,
  payload: {
    observationCode?: string | null;
    experimentId?: string | null;
    experimentGroupId?: string | null;
    experimentReplicateId?: string | null;
    sampleId?: string | null;
    equipmentUsageLogId?: string | null;
    elnEntryId?: string | null;
    observedAt?: string;
    notes?: string | null;
    measurements?: Array<{
      variableId: string;
      value?: unknown;
      isMissing?: boolean;
      notes?: string | null;
    }>;
  }
): Promise<{ observation: DatasetObservationItem }> {
  return apiRequest<{ observation: DatasetObservationItem }>(
    `/datasets/${encodeURIComponent(datasetId)}/observations`,
    { method: 'POST', body: payload }
  );
}

export async function bulkUpsertDatasetMeasurementsApi(
  datasetId: string,
  entries: Array<{
    observationId: string;
    variableId: string;
    value?: unknown;
    isMissing?: boolean;
    notes?: string | null;
  }>
): Promise<{ updatedCount: number }> {
  return apiRequest<{ updatedCount: number }>(
    `/datasets/${encodeURIComponent(datasetId)}/measurements/bulk`,
    { method: 'POST', body: { entries } }
  );
}

export async function previewDatasetCsvImportApi(
  datasetId: string,
  payload: {
    fileName: string;
    csvContent: string;
    delimiter?: ',' | ';' | null;
    decimalSeparator?: '.' | ',' | null;
    mappings?: CsvColumnMappingInput[];
  }
): Promise<{ preview: CsvImportPreviewResult }> {
  return apiRequest<{ preview: CsvImportPreviewResult }>(
    `/datasets/${encodeURIComponent(datasetId)}/import/preview`,
    { method: 'POST', body: payload }
  );
}

export async function commitDatasetCsvImportApi(
  datasetId: string,
  payload: {
    fileName: string;
    csvContent: string;
    delimiter: ',' | ';';
    decimalSeparator: '.' | ',';
    mappings: CsvColumnMappingInput[];
  }
): Promise<{ batch: DatasetImportBatchItem; importedObservations: number }> {
  return apiRequest<{ batch: DatasetImportBatchItem; importedObservations: number }>(
    `/datasets/${encodeURIComponent(datasetId)}/import/commit`,
    { method: 'POST', body: payload }
  );
}

export function getDatasetCsvExportUrl(
  datasetId: string,
  kind: 'csv' | 'dictionary',
  delimiter: ',' | ';' = ',',
  decimalSeparator: '.' | ',' = '.'
): string {
  const qs = new URLSearchParams({ delimiter });
  if (kind === 'csv') {
    qs.set('decimalSeparator', decimalSeparator);
  }
  return `${API_BASE_URL}/datasets/${encodeURIComponent(datasetId)}/export/${kind}?${qs.toString()}`;
}

export async function fetchDatasetSummaryApi(
  datasetId: string,
  params?: {
    groupBy?: string | null;
    lowerBound?: number | null;
    upperBound?: number | null;
  }
): Promise<{ summary: DatasetSummaryResponse }> {
  const qs = new URLSearchParams();
  if (params?.groupBy) qs.set('groupBy', params.groupBy);
  if (params?.lowerBound !== undefined && params?.lowerBound !== null) {
    qs.set('lowerBound', String(params.lowerBound));
  }
  if (params?.upperBound !== undefined && params?.upperBound !== null) {
    qs.set('upperBound', String(params.upperBound));
  }
  const query = qs.toString();
  return apiRequest<{ summary: DatasetSummaryResponse }>(
    `/datasets/${encodeURIComponent(datasetId)}/summary${query ? `?${query}` : ''}`
  );
}

export function getDatasetTidyExportUrl(
  datasetId: string,
  params?: {
    format?: 'csv' | 'tsv' | 'summary_csv';
    delimiter?: ',' | ';';
    groupBy?: string | null;
    lowerBound?: number | null;
    upperBound?: number | null;
  }
): string {
  const qs = new URLSearchParams();
  qs.set('format', params?.format ?? 'csv');
  if (params?.delimiter) qs.set('delimiter', params.delimiter);
  if (params?.groupBy) qs.set('groupBy', params.groupBy);
  if (params?.lowerBound !== undefined && params?.lowerBound !== null) {
    qs.set('lowerBound', String(params.lowerBound));
  }
  if (params?.upperBound !== undefined && params?.upperBound !== null) {
    qs.set('upperBound', String(params.upperBound));
  }
  return `${API_BASE_URL}/datasets/${encodeURIComponent(datasetId)}/export-tidy?${qs.toString()}`;
}

// ============================================================================
// Historical Statistical Analysis Archive (Read-Only)
// ============================================================================

export async function listAnalysesApi(params?: {
  search?: string;
  projectId?: string;
  experimentId?: string;
  datasetId?: string;
  status?: AnalysisStatus | '';
  page?: number;
  pageSize?: number;
}): Promise<AnalysesListResponse> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.projectId) qs.set('projectId', params.projectId);
  if (params?.experimentId) qs.set('experimentId', params.experimentId);
  if (params?.datasetId) qs.set('datasetId', params.datasetId);
  if (params?.status) qs.set('status', params.status);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return apiRequest<AnalysesListResponse>(`/analyses${query ? `?${query}` : ''}`);
}

export async function getAnalysisByIdApi(analysisId: string): Promise<{ analysis: AnalysisDetailItem }> {
  return apiRequest<{ analysis: AnalysisDetailItem }>(`/analyses/${encodeURIComponent(analysisId)}`);
}

export function getAnalysisArtifactDownloadUrl(analysisId: string, artifactId: string): string {
  return `${API_BASE_URL}/analyses/${encodeURIComponent(analysisId)}/artifacts/${encodeURIComponent(artifactId)}/download`;
}


// ============================================================================
// Y10 – Plant Genetic Material & Germplasm API
// ============================================================================

export async function fetchPlantMaterialsApi(params?: {
  search?: string;
  materialType?: string;
  genotype?: string;
  projectId?: string;
  status?: string;
  storageType?: string;
  sortBy?: 'createdAt' | 'materialCode' | 'name' | 'updatedAt';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}): Promise<{
  items: import('../types/api.js').PlantMaterialSummaryItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.materialType) qs.set('materialType', params.materialType);
  if (params?.genotype) qs.set('genotype', params.genotype);
  if (params?.projectId) qs.set('projectId', params.projectId);
  if (params?.status) qs.set('status', params.status);
  if (params?.storageType) qs.set('storageType', params.storageType);
  if (params?.sortBy) qs.set('sortBy', params.sortBy);
  if (params?.sortDir) qs.set('sortDir', params.sortDir);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/plant-materials${suffix}`);
}

export async function fetchPlantMaterialDetailApi(
  id: string
): Promise<{ material: import('../types/api.js').PlantMaterialDetailItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(id)}`);
}

export async function createPlantMaterialApi(
  payload: Record<string, unknown>
): Promise<{ material: import('../types/api.js').PlantMaterialDetailItem }> {
  return apiRequest('/plant-materials', { method: 'POST', body: payload });
}

export async function updatePlantMaterialApi(
  id: string,
  payload: Record<string, unknown>
): Promise<{ material: import('../types/api.js').PlantMaterialDetailItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
}

export async function archivePlantMaterialApi(
  id: string
): Promise<{ material: import('../types/api.js').PlantMaterialDetailItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} });
}

export async function fetchPlantMaterialPedigreeApi(
  id: string,
  maxDepth = 4
): Promise<import('../types/api.js').PedigreeTreeResponse> {
  return apiRequest(`/plant-materials/${encodeURIComponent(id)}/pedigree?maxDepth=${maxDepth}`);
}

export async function createPlantMaterialRelationshipApi(
  id: string,
  payload: Record<string, unknown>
): Promise<{ relationship: import('../types/api.js').PlantMaterialRelationshipItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(id)}/relationships`, { method: 'POST', body: payload });
}

export async function linkSampleToPlantMaterialApi(
  id: string,
  payload: { sampleId: string; relationshipNote?: string | null }
): Promise<{ link: import('../types/api.js').PlantMaterialSampleLinkItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(id)}/samples`, { method: 'POST', body: payload });
}

export async function createSeedLotApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ seedLot: import('../types/api.js').SeedLotItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/seed-lots`, { method: 'POST', body: payload });
}

export async function recordSeedLotMovementApi(
  lotId: string,
  payload: Record<string, unknown>
): Promise<{
  seedLot: import('../types/api.js').SeedLotItem;
  movement: import('../types/api.js').SeedLotMovementItem;
}> {
  return apiRequest(`/plant-materials/seed-lots/${encodeURIComponent(lotId)}/movements`, { method: 'POST', body: payload });
}

export async function fetchSeedLotMovementsApi(
  lotId: string
): Promise<{ movements: import('../types/api.js').SeedLotMovementItem[] }> {
  return apiRequest(`/plant-materials/seed-lots/${encodeURIComponent(lotId)}/movements`);
}

export async function createPlantExplantApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ explant: import('../types/api.js').PlantExplantItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/explants`, { method: 'POST', body: payload });
}

export async function createInVitroCultureApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ culture: import('../types/api.js').InVitroCultureItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/cultures`, { method: 'POST', body: payload });
}

export async function updateInVitroCultureApi(
  cultureId: string,
  payload: Record<string, unknown>
): Promise<{ culture: import('../types/api.js').InVitroCultureItem }> {
  return apiRequest(`/plant-materials/cultures/${encodeURIComponent(cultureId)}`, { method: 'PATCH', body: payload });
}

export async function createSubcultureApi(
  cultureId: string,
  payload: Record<string, unknown>
): Promise<{
  newCulture: import('../types/api.js').InVitroCultureItem;
  subcultureEvent: import('../types/api.js').SubcultureEventItem;
}> {
  return apiRequest(`/plant-materials/cultures/${encodeURIComponent(cultureId)}/subcultures`, { method: 'POST', body: payload });
}

export async function createPlantRegenerationApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ regeneration: import('../types/api.js').PlantRegenerationItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/regenerations`, { method: 'POST', body: payload });
}

export async function createSyntheticSeedBatchApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ batch: import('../types/api.js').SyntheticSeedBatchItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/synthetic-seeds`, { method: 'POST', body: payload });
}

export async function createSyntheticSeedTestApi(
  batchId: string,
  payload: Record<string, unknown>
): Promise<{ test: import('../types/api.js').SyntheticSeedTestItem }> {
  return apiRequest(`/plant-materials/synthetic-seeds/${encodeURIComponent(batchId)}/tests`, { method: 'POST', body: payload });
}

export async function fetchSyntheticSeedTestsApi(
  batchId: string
): Promise<{ tests: import('../types/api.js').SyntheticSeedTestItem[] }> {
  return apiRequest(`/plant-materials/synthetic-seeds/${encodeURIComponent(batchId)}/tests`);
}

export async function createMaterialStorageRecordApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ storageRecord: import('../types/api.js').MaterialStorageRecordItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/storage`, { method: 'POST', body: payload });
}

export async function recordMaterialStorageMovementApi(
  storageId: string,
  payload: Record<string, unknown>
): Promise<{ storageRecord: import('../types/api.js').MaterialStorageRecordItem }> {
  return apiRequest(`/plant-materials/storage/${encodeURIComponent(storageId)}/movements`, { method: 'POST', body: payload });
}

export async function fetchMaterialStorageAlertsApi(
  withinDays = 14
): Promise<{ alerts: import('../types/api.js').StorageAlertItem[] }> {
  return apiRequest(`/plant-materials/storage-alerts?withinDays=${withinDays}`);
}

export async function createPloidyVerificationApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ verification: import('../types/api.js').PlantPloidyVerificationItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/ploidy-verifications`, { method: 'POST', body: payload });
}

export async function linkMaterialToExperimentApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ link: import('../types/api.js').PlantMaterialExperimentLinkItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/experiments`, { method: 'POST', body: payload });
}

export async function linkMaterialToDatasetApi(
  materialId: string,
  payload: Record<string, unknown>
): Promise<{ link: import('../types/api.js').PlantMaterialDatasetLinkItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/datasets`, { method: 'POST', body: payload });
}

export async function fetchPlantMaterialsBySampleApi(
  sampleId: string
): Promise<{
  items: Array<{
    materialId: string;
    materialCode: string;
    name: string;
    materialType: string;
    genotype: string | null;
    ploidy: string | null;
    relationshipNote: string | null;
  }>;
}> {
  return apiRequest(`/plant-materials/by-sample/${encodeURIComponent(sampleId)}`);
}

export async function fetchPlantMaterialsByExperimentApi(
  experimentId: string
): Promise<{ items: import('../types/api.js').PlantMaterialExperimentLinkItem[] }> {
  return apiRequest(`/plant-materials/by-experiment/${encodeURIComponent(experimentId)}`);
}

export async function fetchPlantMaterialsByDatasetApi(
  datasetId: string
): Promise<{
  items: Array<{
    materialId: string;
    materialCode: string;
    name: string;
    genotype: string | null;
    ploidy: string | null;
    cultureStage: string | null;
    treatmentNote: string | null;
  }>;
}> {
  return apiRequest(`/plant-materials/by-dataset/${encodeURIComponent(datasetId)}`);
}

// --- Y11: Kalite Yönetimi (QMS) API ---

export async function fetchQualityDashboardApi(): Promise<{
  summary: import('../types/api.js').QualityDashboardSummary;
}> {
  return apiRequest('/quality/dashboard');
}

export async function fetchQualitySuggestionsApi(): Promise<{
  suggestions: import('../types/api.js').QualitySuggestionItem[];
}> {
  return apiRequest('/quality/suggestions');
}

export async function fetchQualityNotificationsApi(): Promise<{
  notifications: import('../types/api.js').QualityNotificationItem[];
}> {
  return apiRequest('/quality/notifications');
}

export async function markQualityNotificationReadApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/quality/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', body: {} });
}

export async function fetchQualityEventsApi(params?: {
  search?: string;
  eventType?: string;
  status?: string;
  severity?: string;
  projectId?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: import('../types/api.js').QualityEventItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.eventType) qs.set('eventType', params.eventType);
  if (params?.status) qs.set('status', params.status);
  if (params?.severity) qs.set('severity', params.severity);
  if (params?.projectId) qs.set('projectId', params.projectId);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return apiRequest(`/quality/events${query ? `?${query}` : ''}`);
}

export async function createQualityEventApi(
  payload: Record<string, unknown>
): Promise<{ event: import('../types/api.js').QualityEventItem }> {
  return apiRequest('/quality/events', { method: 'POST', body: payload });
}

export async function fetchQualityEventDetailApi(
  id: string
): Promise<import('../types/api.js').QualityEventDetailResponse> {
  return apiRequest(`/quality/events/${encodeURIComponent(id)}`);
}

export async function transitionQualityEventApi(
  id: string,
  payload: { toStatus: string; notes?: string | null; responsibleUserId?: string | null }
): Promise<{ event: import('../types/api.js').QualityEventItem }> {
  return apiRequest(`/quality/events/${encodeURIComponent(id)}/transition`, { method: 'POST', body: payload });
}

export async function createQualityRiskAssessmentApi(
  eventId: string,
  payload: Record<string, unknown>
): Promise<{ assessment: import('../types/api.js').QualityRiskAssessmentItem }> {
  return apiRequest(`/quality/events/${encodeURIComponent(eventId)}/risk-assessments`, {
    method: 'POST',
    body: payload,
  });
}

export async function createQualityRootCauseApi(
  eventId: string,
  payload: Record<string, unknown>
): Promise<{ rootCause: import('../types/api.js').QualityRootCauseItem }> {
  return apiRequest(`/quality/events/${encodeURIComponent(eventId)}/root-causes`, {
    method: 'POST',
    body: payload,
  });
}

export async function fetchQualityCapasApi(params?: {
  status?: string;
  overdueOnly?: boolean;
}): Promise<{ items: import('../types/api.js').QualityCapaItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.overdueOnly) qs.set('overdueOnly', 'true');
  const query = qs.toString();
  return apiRequest(`/quality/capas${query ? `?${query}` : ''}`);
}

export async function createQualityCapaApi(
  eventId: string,
  payload: Record<string, unknown>
): Promise<{ capa: import('../types/api.js').QualityCapaItem }> {
  return apiRequest(`/quality/events/${encodeURIComponent(eventId)}/capas`, { method: 'POST', body: payload });
}

export async function transitionQualityCapaApi(
  capaId: string,
  payload: {
    toStatus: string;
    completionEvidence?: string | null;
    effectivenessEvaluation?: string | null;
    notes?: string | null;
  }
): Promise<{ capa: import('../types/api.js').QualityCapaItem }> {
  return apiRequest(`/quality/capas/${encodeURIComponent(capaId)}/transition`, { method: 'POST', body: payload });
}

export async function fetchChangeControlsApi(): Promise<{
  items: import('../types/api.js').QualityChangeControlItem[];
}> {
  return apiRequest('/quality/change-controls');
}

export async function createChangeControlApi(
  payload: Record<string, unknown>
): Promise<{ changeControl: import('../types/api.js').QualityChangeControlItem }> {
  return apiRequest('/quality/change-controls', { method: 'POST', body: payload });
}

export async function transitionChangeControlApi(
  id: string,
  payload: {
    toStatus: string;
    verificationResult?: string | null;
    implementationDate?: string | null;
    notes?: string | null;
  }
): Promise<{ changeControl: import('../types/api.js').QualityChangeControlItem }> {
  return apiRequest(`/quality/change-controls/${encodeURIComponent(id)}/transition`, {
    method: 'POST',
    body: payload,
  });
}

export async function fetchInternalAuditsApi(): Promise<{
  items: import('../types/api.js').QualityInternalAuditItem[];
}> {
  return apiRequest('/quality/audits');
}

export async function createInternalAuditApi(
  payload: Record<string, unknown>
): Promise<{ audit: import('../types/api.js').QualityInternalAuditItem }> {
  return apiRequest('/quality/audits', { method: 'POST', body: payload });
}

export async function completeInternalAuditApi(
  auditId: string,
  payload: { auditResult: string; reportSummary: string; actualDate?: string }
): Promise<{ audit: import('../types/api.js').QualityInternalAuditItem }> {
  return apiRequest(`/quality/audits/${encodeURIComponent(auditId)}/complete`, { method: 'POST', body: payload });
}

export async function fetchAuditFindingsApi(auditId: string): Promise<{
  findings: import('../types/api.js').QualityAuditFindingItem[];
}> {
  return apiRequest(`/quality/audits/${encodeURIComponent(auditId)}/findings`);
}

export async function createAuditFindingApi(
  auditId: string,
  payload: Record<string, unknown>
): Promise<{ finding: import('../types/api.js').QualityAuditFindingItem }> {
  return apiRequest(`/quality/audits/${encodeURIComponent(auditId)}/findings`, { method: 'POST', body: payload });
}

export async function fetchControlledDocumentsApi(): Promise<{
  items: import('../types/api.js').ControlledDocumentItem[];
}> {
  return apiRequest('/quality/documents');
}

export async function createControlledDocumentApi(payload: Record<string, unknown>): Promise<{
  document: import('../types/api.js').ControlledDocumentItem;
  initialVersion: import('../types/api.js').ControlledDocumentVersionItem;
}> {
  return apiRequest('/quality/documents', { method: 'POST', body: payload });
}

export async function fetchControlledDocumentVersionsApi(docId: string): Promise<{
  versions: import('../types/api.js').ControlledDocumentVersionItem[];
}> {
  return apiRequest(`/quality/documents/${encodeURIComponent(docId)}/versions`);
}

export async function createControlledDocumentVersionApi(
  docId: string,
  payload: Record<string, unknown>
): Promise<{ version: import('../types/api.js').ControlledDocumentVersionItem }> {
  return apiRequest(`/quality/documents/${encodeURIComponent(docId)}/versions`, { method: 'POST', body: payload });
}

export async function transitionControlledDocumentVersionApi(
  docId: string,
  versionNumber: number,
  payload: {
    toStatus: string;
    effectiveDate?: string | null;
    signature?: import('../types/api.js').InlineSignaturePayload | null;
  }
): Promise<{ version: import('../types/api.js').ControlledDocumentVersionItem }> {
  return apiRequest(
    `/quality/documents/${encodeURIComponent(docId)}/versions/${versionNumber}/transition`,
    { method: 'POST', body: payload }
  );
}

export async function downloadQualityEventsCsvApi(): Promise<string> {
  const response = await fetch('/quality/reports/events.csv', {
    method: 'GET',
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(translate(getActiveLocale(), 'api.error.qualityEventsCsvFailed'));
  }
  return response.text();
}

// --- Y12: Sistem Yönetimi ve Erişim Yönetişimi API ---

export async function fetchAdminCapabilitiesApi(): Promise<{
  capabilities: import('../types/api.js').AdminCapabilities;
}> {
  return apiRequest('/admin/capabilities');
}

export async function fetchAdminOverviewApi(): Promise<{
  overview: import('../types/api.js').AdminOverviewSummary;
}> {
  return apiRequest('/admin/overview');
}

export async function fetchAdminNotificationsApi(): Promise<{
  notifications: import('../types/api.js').AdminNotificationItem[];
}> {
  return apiRequest('/admin/notifications');
}

export async function markAdminNotificationReadApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/admin/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', body: {} });
}

export async function fetchAdminUsersApi(params?: {
  search?: string;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: import('../types/api.js').AdminUserItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (typeof params?.isActive === 'boolean') qs.set('isActive', String(params.isActive));
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return apiRequest(`/admin/users${query ? `?${query}` : ''}`);
}

export async function fetchAdminUserDetailApi(
  id: string
): Promise<import('../types/api.js').AdminUserDetail> {
  return apiRequest(`/admin/users/${encodeURIComponent(id)}`);
}

export async function createAdminUserApi(payload: {
  email: string;
  fullName: string;
  title?: string | null;
  password: string;
  isPlatformAdmin?: boolean;
}): Promise<{ user: import('../types/api.js').AdminUserItem }> {
  return apiRequest('/admin/users', { method: 'POST', body: payload });
}

export async function setAdminUserStatusApi(id: string, isActive: boolean): Promise<{ ok: boolean }> {
  return apiRequest(`/admin/users/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    body: { isActive },
  });
}

export async function fetchAdminLabsApi(): Promise<{
  items: import('../types/api.js').AdminLabItem[];
}> {
  return apiRequest('/admin/labs');
}

export async function createAdminLabApi(payload: {
  code: string;
  name: string;
  department: string;
  description?: string | null;
}): Promise<{ lab: import('../types/api.js').AdminLabItem }> {
  return apiRequest('/admin/labs', { method: 'POST', body: payload });
}

export async function updateAdminLabApi(
  id: string,
  payload: { name?: string; department?: string; description?: string | null; isActive?: boolean }
): Promise<{ ok: boolean }> {
  return apiRequest(`/admin/labs/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
}

export async function fetchAdminMembershipsApi(labId?: string): Promise<{
  items: import('../types/api.js').AdminLabMembershipItem[];
}> {
  const qs = labId ? `?labId=${encodeURIComponent(labId)}` : '';
  return apiRequest(`/admin/memberships${qs}`);
}

export async function upsertAdminMembershipApi(payload: {
  labId: string;
  userId: string;
  role: string;
  isActive: boolean;
  notes?: string | null;
}): Promise<{ membershipId: string }> {
  return apiRequest('/admin/memberships', { method: 'POST', body: payload });
}

export async function fetchAdminMembershipHistoryApi(labId?: string): Promise<{
  items: import('../types/api.js').MembershipHistoryItem[];
}> {
  const qs = labId ? `?labId=${encodeURIComponent(labId)}` : '';
  return apiRequest(`/admin/membership-history${qs}`);
}

export async function fetchAdminInvitationsApi(): Promise<{
  items: import('../types/api.js').AdminInvitationItem[];
}> {
  return apiRequest('/admin/invitations');
}

export async function createAdminInvitationApi(payload: {
  labId: string;
  email: string;
  fullName?: string | null;
  role: string;
  expiresInHours?: number;
}): Promise<{ invitationId: string; inviteToken: string; expiresAt: string }> {
  return apiRequest('/admin/invitations', { method: 'POST', body: payload });
}

export async function acceptAdminInvitationApi(
  token: string
): Promise<{ invitationId: string; labId: string; role: string }> {
  return apiRequest('/admin/invitations/accept', { method: 'POST', body: { token } });
}

export async function revokeAdminInvitationApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/admin/invitations/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} });
}

export async function declineAdminInvitationApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/admin/invitations/${encodeURIComponent(id)}/decline`, { method: 'POST', body: {} });
}

export async function fetchAdminRolesApi(): Promise<{
  items: import('../types/api.js').RolePermissionEntry[];
}> {
  return apiRequest('/admin/roles');
}

export async function updateAdminRolePermissionApi(
  roleKey: string,
  moduleKey: string,
  perms: {
    canRead: boolean;
    canCreate: boolean;
    canUpdate: boolean;
    canArchive: boolean;
    canApprove: boolean;
    canManage: boolean;
    canExport: boolean;
  }
): Promise<{ entry: import('../types/api.js').RolePermissionEntry }> {
  return apiRequest(
    `/admin/roles/${encodeURIComponent(roleKey)}/${encodeURIComponent(moduleKey)}`,
    { method: 'PUT', body: perms }
  );
}

export async function fetchAdminProjectAccessApi(projectId?: string): Promise<{
  items: import('../types/api.js').AdminProjectAccessItem[];
  history: import('../types/api.js').ProjectAccessHistoryItem[];
}> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  return apiRequest(`/admin/project-access${qs}`);
}

export async function grantAdminProjectAccessApi(payload: {
  projectId: string;
  userId: string;
  projectRole: 'project_lead' | 'researcher' | 'analyst' | 'observer';
  notes?: string | null;
}): Promise<{ membershipId: string }> {
  return apiRequest('/admin/project-access', { method: 'POST', body: payload });
}

export async function revokeAdminProjectAccessApi(payload: {
  projectId: string;
  userId: string;
  notes?: string | null;
}): Promise<{ ok: boolean }> {
  return apiRequest('/admin/project-access/revoke', { method: 'POST', body: payload });
}

export async function fetchAdminSessionsApi(params?: {
  mineOnly?: boolean;
  activeOnly?: boolean;
}): Promise<{ items: import('../types/api.js').AdminSessionItem[] }> {
  const qs = new URLSearchParams();
  if (params?.mineOnly) qs.set('mineOnly', 'true');
  if (params?.activeOnly) qs.set('activeOnly', 'true');
  const query = qs.toString();
  return apiRequest(`/admin/sessions${query ? `?${query}` : ''}`);
}

export async function revokeAdminSessionApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/admin/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} });
}

export async function revokeAdminUserSessionsApi(
  userId: string,
  exceptCurrent?: boolean
): Promise<{ revokedCount: number }> {
  return apiRequest(`/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, {
    method: 'POST',
    body: { exceptCurrent: exceptCurrent ?? false },
  });
}

export async function fetchAdminAuditLogsApi(params?: {
  entityType?: string;
  eventType?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: import('../types/api.js').AdminAuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const qs = new URLSearchParams();
  if (params?.entityType) qs.set('entityType', params.entityType);
  if (params?.eventType) qs.set('eventType', params.eventType);
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return apiRequest(`/admin/audit-logs${query ? `?${query}` : ''}`);
}

export async function downloadAdminAuditLogsCsvApi(): Promise<string> {
  const response = await fetch('/admin/audit-logs/export.csv', {
    method: 'GET',
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error('Audit log CSV raporu indirilemedi.');
  }
  return response.text();
}

export async function fetchAdminSettingsApi(): Promise<{
  systemSettings: import('../types/api.js').SystemSettingItem[];
  labSettings: import('../types/api.js').LabSettingItem[];
}> {
  return apiRequest('/admin/settings');
}

export async function updateAdminSystemSettingApi(
  settingKey: string,
  value: unknown
): Promise<{ setting: import('../types/api.js').SystemSettingItem }> {
  return apiRequest(`/admin/settings/system/${encodeURIComponent(settingKey)}`, {
    method: 'PUT',
    body: { value },
  });
}

export async function upsertAdminLabSettingApi(payload: {
  settingKey: string;
  settingValue: unknown;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  description: string;
}): Promise<{ setting: import('../types/api.js').LabSettingItem }> {
  return apiRequest('/admin/settings/lab', { method: 'PUT', body: payload });
}


// ============================================================================
// Y13 – Platform Operations & Reliability API
// ============================================================================

export async function fetchOpsDiagnosticsApi(): Promise<import('../types/api.js').SystemDiagnosticsReport> {
  return apiRequest('/ops/diagnostics');
}

export async function fetchOpsFilesApi(params?: {
  entityType?: import('../types/api.js').StoredFileEntityType;
  status?: 'active' | 'archived' | 'retention_flagged';
}): Promise<{ items: import('../types/api.js').StoredFileItem[] }> {
  const qs = new URLSearchParams();
  if (params?.entityType) qs.set('entityType', params.entityType);
  if (params?.status) qs.set('status', params.status);
  const query = qs.toString();
  return apiRequest(`/ops/files${query ? `?${query}` : ''}`);
}

export async function uploadOpsFileApi(payload: {
  filename: string;
  mimeType: string;
  contentBase64: string;
  entityType?: import('../types/api.js').StoredFileEntityType;
  entityId?: string | null;
  retentionPolicy?: 'standard' | 'regulatory_long_term' | 'temporary';
  notes?: string | null;
}): Promise<{ file: import('../types/api.js').StoredFileItem }> {
  return apiRequest('/ops/files', { method: 'POST', body: payload });
}

export async function fetchOpsFileVersionsApi(
  fileId: string
): Promise<{ items: import('../types/api.js').StoredFileVersionItem[] }> {
  return apiRequest(`/ops/files/${encodeURIComponent(fileId)}/versions`);
}

export async function archiveOpsFileApi(fileId: string): Promise<{ archived: boolean }> {
  return apiRequest(`/ops/files/${encodeURIComponent(fileId)}/archive`, { method: 'POST', body: {} });
}

export async function fetchOpsJobsApi(
  status?: import('../types/api.js').BackgroundJobStatus
): Promise<{ items: import('../types/api.js').BackgroundJobItem[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest(`/ops/jobs${qs}`);
}

export async function enqueueOpsJobApi(payload: {
  jobType: import('../types/api.js').BackgroundJobType;
  payload?: Record<string, unknown>;
  idempotencyKey?: string | null;
}): Promise<{ job: import('../types/api.js').BackgroundJobItem; deduplicated: boolean }> {
  return apiRequest('/ops/jobs', { method: 'POST', body: payload });
}

export async function fetchOpsJobEventsApi(
  jobId?: string
): Promise<{ items: import('../types/api.js').BackgroundJobEventItem[] }> {
  const qs = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
  return apiRequest(`/ops/job-events${qs}`);
}

export async function cancelOpsJobApi(jobId: string): Promise<{ cancelled: boolean }> {
  return apiRequest(`/ops/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} });
}

export async function retryOpsJobApi(jobId: string): Promise<{ retried: boolean }> {
  return apiRequest(`/ops/jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST', body: {} });
}

export async function runNextOpsJobApi(): Promise<{ processed: boolean; jobId?: string; status?: string }> {
  return apiRequest('/ops/jobs/run-next', { method: 'POST', body: {} });
}

export async function fetchOpsLogsApi(params?: {
  level?: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  module?: string;
}): Promise<{ items: import('../types/api.js').SystemLogItem[] }> {
  const qs = new URLSearchParams();
  if (params?.level) qs.set('level', params.level);
  if (params?.module) qs.set('module', params.module);
  const query = qs.toString();
  return apiRequest(`/ops/logs${query ? `?${query}` : ''}`);
}

export async function fetchOpsBackupsApi(): Promise<{
  items: import('../types/api.js').BackupRecordItem[];
  backupRootDir?: string;
}> {
  return apiRequest('/ops/backups');
}

export async function createOpsBackupApi(): Promise<{ backup: import('../types/api.js').BackupRecordItem }> {
  return apiRequest('/ops/backups', { method: 'POST', body: {} });
}

export async function verifyOpsBackupApi(
  backupId: string
): Promise<{ ok: boolean; expectedSha256: string | null; actualSha256: string | null; storageFilesChecked: number }> {
  return apiRequest(`/ops/backups/${encodeURIComponent(backupId)}/verify`, { method: 'POST', body: {} });
}

export async function preflightOpsBackupRestoreApi(
  backupId: string
): Promise<import('../types/api.js').BackupRestorePreflightReport> {
  return apiRequest(`/ops/backups/${encodeURIComponent(backupId)}/preflight`, {
    method: 'POST',
    body: {},
  });
}

export async function restoreOpsBackupApi(
  backupId: string,
  payload: {
    confirmOverwrite: true;
    createSafetyBackup?: boolean;
  }
): Promise<import('../types/api.js').BackupRestoreResult> {
  return apiRequest(`/ops/backups/${encodeURIComponent(backupId)}/restore`, {
    method: 'POST',
    body: payload,
  });
}

export async function fetchSetupStatus(): Promise<import('../types/api.js').SetupStatusResponse> {
  return apiRequest('/setup/status');
}

export async function initializeFirstRunSetup(
  payload: import('../types/api.js').InitialSetupPayload
): Promise<import('../types/api.js').InitialSetupResponse> {
  const res = await apiRequest<import('../types/api.js').InitialSetupResponse>(
    '/setup/initialize',
    {
      method: 'POST',
      body: payload,
    }
  );
  setCsrfToken(res.session.csrfToken ?? null);
  return res;
}


// ============================================================================
// Y14: Scientific Workflow Orchestration, Observations, Provenance & Reports
// ============================================================================

export async function fetchWorkflowsApi(params?: {
  projectId?: string;
  status?: import('../types/api.js').WorkflowStatus;
}): Promise<{ workflows: import('../types/api.js').ResearchWorkflowItem[] }> {
  const qs = new URLSearchParams();
  if (params?.projectId) qs.set('projectId', params.projectId);
  if (params?.status) qs.set('status', params.status);
  const query = qs.toString();
  return apiRequest(`/workflows${query ? `?${query}` : ''}`);
}

export async function createWorkflowApi(payload: {
  projectId: string;
  workflowCode: string;
  title: string;
  description?: string | null;
  templateKey?: 'maize_in_vitro_synthetic_seed' | 'custom' | null;
  enforceStageOrder?: boolean;
}): Promise<import('../types/api.js').WorkflowDetailResponse> {
  return apiRequest('/workflows', { method: 'POST', body: payload });
}

export async function fetchWorkflowDetailApi(
  workflowId: string
): Promise<import('../types/api.js').WorkflowDetailResponse> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}`);
}

export async function updateWorkflowApi(
  workflowId: string,
  payload: {
    title?: string;
    description?: string | null;
    targetEndDate?: string | null;
    enforceStageOrder?: boolean;
    notes?: string | null;
    status?: import('../types/api.js').WorkflowStatus;
  }
): Promise<{ workflow: import('../types/api.js').ResearchWorkflowItem }> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteWorkflowApi(
  workflowId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; workflowCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function updateWorkflowStageApi(
  workflowId: string,
  stageId: string,
  payload: {
    status: import('../types/api.js').WorkflowStageStatus;
    notes?: string | null;
    reason?: string | null;
    expectedVersion?: number;
  }
): Promise<{ stage: import('../types/api.js').ResearchWorkflowStageItem }> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/stages/${encodeURIComponent(stageId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function linkWorkflowRecordApi(
  workflowId: string,
  payload: {
    stageId?: string | null;
    entityType: import('../types/api.js').WorkflowLinkEntityType;
    entityId: string;
    linkRole?: 'primary' | 'input' | 'output' | 'reference' | 'attachment';
    notes?: string | null;
  }
): Promise<{ link: import('../types/api.js').ResearchWorkflowLinkItem }> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/links`, { method: 'POST', body: payload });
}

export async function fetchExperimentObservationsApi(params?: {
  experimentId?: string;
  workflowId?: string;
}): Promise<{ observations: import('../types/api.js').ExperimentObservationItem[] }> {
  const qs = new URLSearchParams();
  if (params?.experimentId) qs.set('experimentId', params.experimentId);
  if (params?.workflowId) qs.set('workflowId', params.workflowId);
  const query = qs.toString();
  return apiRequest(`/workflows/observations${query ? `?${query}` : ''}`);
}

export async function createExperimentObservationApi(payload: {
  experimentId: string;
  experimentGroupId?: string | null;
  experimentReplicateId?: string | null;
  sampleId?: string | null;
  plantMaterialId?: string | null;
  workflowId?: string | null;
  variableKey: string;
  variableName: string;
  unit?: string | null;
  dataType: 'numeric' | 'integer' | 'categorical' | 'boolean' | 'text';
  isMissing?: boolean;
  valueNumeric?: number | null;
  notes?: string | null;
}): Promise<{ observation: import('../types/api.js').ExperimentObservationItem }> {
  return apiRequest('/workflows/observations', { method: 'POST', body: payload });
}

export async function syncObservationsToDatasetApi(payload: {
  experimentId: string;
  datasetId: string;
  workflowId?: string | null;
}): Promise<{ syncedCount: number; datasetObservationIds: string[] }> {
  return apiRequest('/workflows/observations/sync-to-dataset', { method: 'POST', body: payload });
}

export async function fetchAnalysisProvenanceApi(
  analysisId: string
): Promise<{ provenance: import('../types/api.js').AnalysisProvenanceChain }> {
  return apiRequest(`/workflows/provenance/analyses/${encodeURIComponent(analysisId)}`);
}

export async function fetchScientificReportsApi(): Promise<{
  reports: import('../types/api.js').ScientificReportItem[];
}> {
  return apiRequest('/workflows/reports');
}

export async function createScientificReportApi(payload: {
  projectId: string;
  workflowId?: string | null;
  analysisId: string;
  reportCode: string;
  title: string;
  exportFormat: 'pdf' | 'docx';
}): Promise<{ report: import('../types/api.js').ScientificReportItem }> {
  return apiRequest('/workflows/reports', { method: 'POST', body: payload });
}

export async function fetchLabRegistryApi(): Promise<import('../types/api.js').LabRegistryResponse> {
  return apiRequest('/platform/lab-registry');
}

export async function setLabDisciplineApi(
  disciplineKey: string,
  isActive: boolean
): Promise<import('../types/api.js').LabRegistryResponse> {
  return apiRequest(`/platform/lab-disciplines/${encodeURIComponent(disciplineKey)}`, {
    method: 'PUT',
    body: { isActive },
  });
}

export async function setLabModuleLifecycleApi(
  moduleKey: string,
  lifecycleStatus: import('../types/api.js').ManagedModuleLifecycleStatus,
  reason?: string | null
): Promise<import('../types/api.js').LabRegistryResponse> {
  return apiRequest(`/platform/lab-modules/${encodeURIComponent(moduleKey)}/lifecycle`, {
    method: 'PUT',
    body: { lifecycleStatus, reason: reason ?? null },
  });
}

export async function fetchUnitDimensionsApi(): Promise<{
  dimensions: import('../types/api.js').UnitDimensionItem[];
}> {
  return apiRequest('/platform/unit-dimensions');
}

export async function fetchUnitsApi(params?: {
  dimensionId?: string;
  dimensionKey?: string;
  search?: string;
}): Promise<{ units: import('../types/api.js').UnitDefinitionItem[] }> {
  const qs = new URLSearchParams();
  if (params?.dimensionId) qs.set('dimensionId', params.dimensionId);
  if (params?.dimensionKey) qs.set('dimensionKey', params.dimensionKey);
  if (params?.search) qs.set('search', params.search);
  const query = qs.toString();
  return apiRequest(`/platform/units${query ? `?${query}` : ''}`);
}

export async function convertUnitValueApi(payload: {
  value: string | number;
  fromUnitId: string;
  toUnitId: string;
}): Promise<import('../types/api.js').UnitConversionResult> {
  return apiRequest('/platform/units/convert', { method: 'POST', body: payload });
}

export async function fetchFieldDefinitionsApi(params?: {
  entityType?: import('../types/api.js').FieldEntityType;
  includeInactive?: boolean;
}): Promise<{ fields: import('../types/api.js').FieldDefinitionItem[] }> {
  const qs = new URLSearchParams();
  if (params?.entityType) qs.set('entityType', params.entityType);
  if (params?.includeInactive) qs.set('includeInactive', 'true');
  const query = qs.toString();
  return apiRequest(`/platform/fields${query ? `?${query}` : ''}`);
}

export async function createFieldDefinitionApi(payload: {
  entityType: import('../types/api.js').FieldEntityType;
  fieldKey: string;
  displayName: string;
  description?: string;
  dataType: import('../types/api.js').FieldDataType;
  isRequired?: boolean;
  sortOrder?: number;
  validationRules?: Record<string, unknown>;
  unitDimensionId?: string | null;
  defaultUnitId?: string | null;
  allowedValues?: string[] | null;
}): Promise<{ field: import('../types/api.js').FieldDefinitionItem }> {
  return apiRequest('/platform/fields', { method: 'POST', body: payload });
}

export async function updateFieldDefinitionApi(
  fieldId: string,
  payload: {
    displayName?: string;
    description?: string;
    isRequired?: boolean;
    sortOrder?: number;
    validationRules?: Record<string, unknown>;
    allowedValues?: string[] | null;
  }
): Promise<{ field: import('../types/api.js').FieldDefinitionItem }> {
  return apiRequest(`/platform/fields/${encodeURIComponent(fieldId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function archiveFieldDefinitionApi(
  fieldId: string
): Promise<{ field: import('../types/api.js').FieldDefinitionItem }> {
  return apiRequest(`/platform/fields/${encodeURIComponent(fieldId)}/archive`, {
    method: 'POST',
  });
}

export async function fetchEntityFieldValuesApi(
  entityType: import('../types/api.js').FieldEntityType,
  entityId: string
): Promise<{ values: import('../types/api.js').EntityFieldValueItem[] }> {
  return apiRequest(
    `/platform/entity-fields/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`
  );
}

export async function saveEntityFieldValuesApi(
  entityType: import('../types/api.js').FieldEntityType,
  entityId: string,
  values: import('../types/api.js').SaveEntityFieldValueInput[]
): Promise<{ values: import('../types/api.js').EntityFieldValueItem[] }> {
  return apiRequest(
    `/platform/entity-fields/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
    { method: 'PUT', body: { values } }
  );
}

// ============================================================================
// Y21.5 Analysis Method Registry APIs
// ============================================================================
// Y21.6 Analytical Chemistry Discipline Module APIs
// ============================================================================

export async function fetchAnalyticalMethodsApi(): Promise<{ methods: Array<Record<string, unknown>> }> {
  return apiRequest('/analytical-chemistry/methods');
}

export async function createAnalyticalMethodApi(payload: Record<string, unknown>): Promise<{ method: Record<string, unknown> }> {
  return apiRequest('/analytical-chemistry/methods', { method: 'POST', body: payload });
}

export async function archiveAnalyticalMethodApi(id: string): Promise<{ method: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/methods/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} });
}

export async function fetchAnalyticalPrepsApi(): Promise<{ preparations: Array<Record<string, unknown>> }> {
  return apiRequest('/analytical-chemistry/preparations');
}

export async function createAnalyticalPrepApi(payload: Record<string, unknown>): Promise<{ preparation: Record<string, unknown> }> {
  return apiRequest('/analytical-chemistry/preparations', { method: 'POST', body: payload });
}

export async function fetchAnalyticalCalibrationsApi(): Promise<{ calibrations: Array<Record<string, unknown>> }> {
  return apiRequest('/analytical-chemistry/calibrations');
}

export async function createAnalyticalCalibrationApi(payload: Record<string, unknown>): Promise<{ calibration: Record<string, unknown> }> {
  return apiRequest('/analytical-chemistry/calibrations', { method: 'POST', body: payload });
}

export async function verifyAnalyticalCalibrationApi(
  id: string,
  status: 'verified' | 'failed'
): Promise<{ calibration: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/calibrations/${encodeURIComponent(id)}/verify`, { method: 'POST', body: { status } });
}

export async function fetchAnalyticalRunsApi(): Promise<{ runs: Array<Record<string, unknown>> }> {
  return apiRequest('/analytical-chemistry/runs');
}

export async function createAnalyticalRunApi(payload: Record<string, unknown>): Promise<{ run: Record<string, unknown> }> {
  return apiRequest('/analytical-chemistry/runs', { method: 'POST', body: payload });
}

export async function fetchAnalyticalResultsApi(): Promise<{ results: Array<Record<string, unknown>> }> {
  return apiRequest('/analytical-chemistry/results');
}

export async function recordAnalyticalResultApi(payload: Record<string, unknown>): Promise<{ result: Record<string, unknown> }> {
  return apiRequest('/analytical-chemistry/results', { method: 'POST', body: payload });
}

export async function approveAnalyticalResultApi(
  id: string,
  signature?: import('../types/api.js').InlineSignaturePayload | null
): Promise<{ result: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/results/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: signature ? { signature } : {},
  });
}

export async function fetchAnalyticalQcApi(): Promise<{ qcRecords: Array<Record<string, unknown>> }> {
  return apiRequest('/analytical-chemistry/qc');
}

export async function createAnalyticalQcApi(payload: Record<string, unknown>): Promise<{ qcRecord: Record<string, unknown> }> {
  return apiRequest('/analytical-chemistry/qc', { method: 'POST', body: payload });
}

export async function fetchProjectDisciplinesApi(projectId: string): Promise<{
  projectId: string;
  disciplines: Array<{
    disciplineKey: string;
    displayName: string;
    isPrimary: boolean;
    assignedAt: string;
  }>;
}> {
  return apiRequest(`/platform/projects/${encodeURIComponent(projectId)}/disciplines`);
}

export async function manageProjectDisciplineApi(
  projectId: string,
  payload: { action: 'add' | 'remove' | 'set_primary'; disciplineKey: string; isPrimary?: boolean }
): Promise<{
  projectId: string;
  disciplines: Array<{
    disciplineKey: string;
    displayName: string;
    isPrimary: boolean;
    assignedAt: string;
  }>;
}> {
  return apiRequest(`/platform/projects/${encodeURIComponent(projectId)}/disciplines`, {
    method: 'PUT',
    body: payload,
  });
}

export async function fetchActivityDisciplinesApi(activityId: string): Promise<{
  activityId: string;
  primaryDisciplineKey: string | null;
  disciplines: Array<{
    disciplineKey: string;
    displayName: string;
    isPrimary: boolean;
    assignedAt: string;
  }>;
}> {
  return apiRequest(`/platform/activities/${encodeURIComponent(activityId)}/disciplines`);
}

export async function manageActivityDisciplineApi(
  activityId: string,
  payload: { action: 'add' | 'remove' | 'set_primary'; disciplineKey: string; isPrimary?: boolean }
): Promise<{
  activityId: string;
  primaryDisciplineKey: string | null;
  disciplines: Array<{
    disciplineKey: string;
    displayName: string;
    isPrimary: boolean;
    assignedAt: string;
  }>;
}> {
  return apiRequest(`/platform/activities/${encodeURIComponent(activityId)}/disciplines`, {
    method: 'PUT',
    body: payload,
  });
}

export async function fetchActivitiesApi(filters?: {
  projectId?: string;
  standaloneOnly?: boolean;
}): Promise<{
  count: number;
  activities: import('../types/api.js').LaboratoryActivityItem[];
}> {
  const params = new URLSearchParams();
  if (filters?.projectId) params.set('projectId', filters.projectId);
  if (filters?.standaloneOnly) params.set('standaloneOnly', 'true');
  const qs = params.toString();
  return apiRequest(`/activities${qs ? `?${qs}` : ''}`);
}

export async function fetchActivityDetailApi(activityId: string): Promise<{
  activity: import('../types/api.js').LaboratoryActivityItem;
}> {
  return apiRequest(`/activities/${encodeURIComponent(activityId)}`);
}

export async function createActivityApi(
  payload: import('../types/api.js').CreateActivityPayload
): Promise<{
  activity: import('../types/api.js').LaboratoryActivityItem;
}> {
  return apiRequest('/activities', {
    method: 'POST',
    body: payload,
  });
}

export async function updateActivityApi(
  activityId: string,
  payload: import('../types/api.js').UpdateActivityPayload
): Promise<{
  activity: import('../types/api.js').LaboratoryActivityItem;
}> {
  return apiRequest(`/activities/${encodeURIComponent(activityId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteActivityApi(
  activityId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; activityCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/activities/${encodeURIComponent(activityId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function fetchActivityMembersApi(
  activityId: string
): Promise<import('../types/api.js').ActivityMembersResponse> {
  return apiRequest(`/activities/${encodeURIComponent(activityId)}/members`);
}

export async function grantActivityMemberApi(
  activityId: string,
  payload: {
    userId: string;
    role: import('../types/api.js').ActivityMemberRole;
    notes?: string | null;
  }
): Promise<import('../types/api.js').ActivityMembersResponse> {
  return apiRequest(`/activities/${encodeURIComponent(activityId)}/members`, {
    method: 'PUT',
    body: payload,
  });
}

export async function revokeActivityMemberApi(
  activityId: string,
  userId: string
): Promise<import('../types/api.js').ActivityMembersResponse> {
  return apiRequest(
    `/activities/${encodeURIComponent(activityId)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE' }
  );
}

// ============================================================================
// Open-Source License & Legal Notices API
// ============================================================================

export async function getLicenseStatus(): Promise<
  import('../types/api.js').OpenSourceLicenseInfo
> {
  return apiRequest<import('../types/api.js').OpenSourceLicenseInfo>('/license/status');
}

export async function getLegalNotices(): Promise<
  import('../types/api.js').LegalNoticesPayload
> {
  return apiRequest<import('../types/api.js').LegalNoticesPayload>('/license/legal');
}

// ============================================================================
// Phase 2 — Labels, Quick Scan, UTF-8 PDFs, Compliance/E-Signatures, Notifications & Bulk CSV
// ============================================================================

async function downloadBinaryFile(path: string, fallbackFilename: string): Promise<{ blob: Blob; fileName: string }> {
  const activeLocale = getActiveLocale();
  const localizedPath = appendLocaleQuery(path, activeLocale);
  const response = await fetch(`${API_BASE_URL}${localizedPath}`, {
    method: 'GET',
    headers: {
      'Accept-Language': activeLocale,
    },
    credentials: 'include',
  });
  if (!response.ok) {
    const err = await response.json().catch(() => null);
    throw new ApiClientError(
      response.status,
      err?.error?.code ?? 'DOWNLOAD_ERROR',
      err?.error?.message ?? 'Dosya indirilemedi.'
    );
  }
  const disp = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disp);
  const fileName = match?.[1] ?? fallbackFilename;
  const blob = await response.blob();
  return { blob, fileName };
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function fetchLabelTemplatesApi(params?: {
  targetType?: import('../types/api.js').LabelTargetType;
  format?: import('../types/api.js').LabelFormat;
}): Promise<{ templates: import('../types/api.js').LabelTemplateItem[] }> {
  const qs = new URLSearchParams();
  if (params?.targetType) qs.set('targetType', params.targetType);
  if (params?.format) qs.set('format', params.format);
  const query = qs.toString();
  return apiRequest(`/labels/templates${query ? `?${query}` : ''}`);
}

export async function createLabelTemplateApi(payload: {
  code: string;
  name: string;
  targetType: import('../types/api.js').LabelTargetType;
  format: import('../types/api.js').LabelFormat;
  barcodeType: import('../types/api.js').LabelBarcodeType;
  widthMm: number;
  heightMm: number;
  columnsPerRow?: number;
  isDefault?: boolean;
}): Promise<{ template: import('../types/api.js').LabelTemplateItem }> {
  return apiRequest('/labels/templates', { method: 'POST', body: payload });
}

export async function renderLabelsApi(payload: {
  targetType: import('../types/api.js').LabelTargetType;
  entityIds: string[];
  templateId?: string | null;
  format?: import('../types/api.js').LabelFormat;
  barcodeType?: import('../types/api.js').LabelBarcodeType;
  widthMm?: number;
  heightMm?: number;
  columnsPerRow?: number;
  copies?: number;
  thermalPage?: boolean;
  dpi?: number;
}): Promise<{
  format: import('../types/api.js').LabelFormat;
  fileName: string;
  labelCount: number;
  blob?: Blob;
  zplText?: string;
}> {
  const activeLocale = getActiveLocale();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Language': activeLocale,
  };
  if (inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }
  const response = await fetch(`${API_BASE_URL}${appendLocaleQuery('/labels/render', activeLocale)}`, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => null);
    throw new ApiClientError(
      response.status,
      err?.error?.code ?? 'LABEL_RENDER_ERROR',
      err?.error?.message ?? translate(getActiveLocale(), 'api.error.labelRenderFailed')
    );
  }
  const disp = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disp);
  const labelCount = Number(response.headers.get('X-Label-Count') ?? '0');
  const contentType = response.headers.get('Content-Type') ?? '';
  if (payload.format === 'zpl' || contentType.includes('text/plain')) {
    const zplText = await response.text();
    return {
      format: 'zpl',
      fileName: match?.[1] ?? 'etiketler.zpl',
      labelCount,
      zplText,
    };
  }
  const blob = await response.blob();
  return {
    format: 'pdf_a4',
    fileName: match?.[1] ?? 'etiketler.pdf',
    labelCount,
    blob,
  };
}

export async function resolveScanCodeApi(
  code: string
): Promise<import('../types/api.js').ScanResolveResponse> {
  return apiRequest(`/scan/resolve?code=${encodeURIComponent(code)}`);
}

export async function downloadCoaPdfApi(runId: string): Promise<{ blob: Blob; fileName: string }> {
  return downloadBinaryFile(`/analytical-chemistry/runs/${encodeURIComponent(runId)}/coa.pdf`, `CoA-${runId}.pdf`);
}

export async function downloadElnEntryPdfApi(entryId: string): Promise<{ blob: Blob; fileName: string }> {
  return downloadBinaryFile(`/eln/entries/${encodeURIComponent(entryId)}/export.pdf`, `ELN-${entryId}.pdf`);
}

export async function downloadExperimentSummaryPdfApi(
  experimentId: string
): Promise<{ blob: Blob; fileName: string }> {
  const prefix = getActiveLocale() === 'en' ? 'Experiment' : 'Deney';
  return downloadBinaryFile(
    `/experiments/${encodeURIComponent(experimentId)}/summary.pdf`,
    `${prefix}-${experimentId}.pdf`
  );
}

export async function fetchComplianceSettingsApi(): Promise<{
  settings: import('../types/api.js').LabComplianceSettings;
}> {
  return apiRequest('/compliance/settings');
}

export async function updateComplianceSettingsApi(payload: {
  iso17025StrictMode?: boolean;
  requireReauthForApproval?: boolean;
  requireSignatureReason?: boolean;
  coaHeaderText?: string | null;
  coaFooterText?: string | null;
}): Promise<{ settings: import('../types/api.js').LabComplianceSettings }> {
  return apiRequest('/compliance/settings', { method: 'PATCH', body: payload });
}

export async function fetchElectronicSignaturesApi(params?: {
  entityType?: import('../types/api.js').SignatureEntityType;
  entityId?: string;
}): Promise<{ signatures: import('../types/api.js').ElectronicSignatureItem[] }> {
  const qs = new URLSearchParams();
  if (params?.entityType) qs.set('entityType', params.entityType);
  if (params?.entityId) qs.set('entityId', params.entityId);
  const query = qs.toString();
  return apiRequest(`/signatures${query ? `?${query}` : ''}`);
}

export async function createElectronicSignatureApi(payload: {
  entityType: import('../types/api.js').SignatureEntityType;
  entityId: string;
  meaning: import('../types/api.js').SignatureMeaning;
  reason?: string | null;
  password: string;
}): Promise<{ signature: import('../types/api.js').ElectronicSignatureItem }> {
  return apiRequest('/signatures', { method: 'POST', body: payload });
}

export async function verifyElectronicSignatureApi(signatureId: string): Promise<{
  verification: import('../types/api.js').ElectronicSignatureVerificationResult;
}> {
  return apiRequest(`/signatures/${encodeURIComponent(signatureId)}/verify`, {
    method: 'POST',
    body: {},
  });
}

export async function fetchNotificationCenterApi(params?: {
  category?: import('../types/api.js').NotificationCategory;
  unreadOnly?: boolean;
  limit?: number;
}): Promise<import('../types/api.js').NotificationCenterResponse> {
  const qs = new URLSearchParams();
  if (params?.category) qs.set('category', params.category);
  if (params?.unreadOnly) qs.set('unreadOnly', 'true');
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiRequest(`/notifications/center${query ? `?${query}` : ''}`);
}

export async function markNotificationReadApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/notifications/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    body: {},
  });
}

export async function markAllNotificationsReadApi(
  category?: import('../types/api.js').NotificationCategory
): Promise<{ ok: boolean; markedCount: number }> {
  return apiRequest('/notifications/read-all', {
    method: 'POST',
    body: category ? { category } : {},
  });
}

export async function downloadBulkCsvTemplateApi(
  entity: import('../types/api.js').BulkImportEntity
): Promise<{ blob: Blob; fileName: string }> {
  return downloadBinaryFile(`/imports/${encodeURIComponent(entity)}/template.csv`, `${entity}-sablon.csv`);
}

export async function uploadBulkCsvImportApi(
  entity: import('../types/api.js').BulkImportEntity,
  payload: { csvContent: string; delimiter?: ',' | ';' | null; dryRun: boolean }
): Promise<import('../types/api.js').BulkCsvImportResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'Accept-Language': getActiveLocale(),
  };
  if (inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }
  const response = await fetch(
    `${API_BASE_URL}/imports/${encodeURIComponent(entity)}/csv?dryRun=${payload.dryRun ? 'true' : 'false'}`,
    {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(payload),
    }
  );
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (data && typeof data === 'object' && Array.isArray(data.errors)) {
      return data as import('../types/api.js').BulkCsvImportResult;
    }
    throw new ApiClientError(
      response.status,
      data?.error?.code ?? 'CSV_IMPORT_ERROR',
      data?.error?.message ?? translate(getActiveLocale(), 'api.error.csvImportFailed')
    );
  }
  return data as import('../types/api.js').BulkCsvImportResult;
}

// ============================================================================
// Phase 3A: Worklists & Instrument File Parsers API
// ============================================================================

export async function listWorklistsApi(params?: {
  status?: import('../types/api.js').WorklistStatus;
  worklistType?: import('../types/api.js').WorklistType;
  projectId?: string;
  search?: string;
}): Promise<{ worklists: import('../types/api.js').WorklistSummaryItem[] }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.worklistType) qs.set('worklistType', params.worklistType);
  if (params?.projectId) qs.set('projectId', params.projectId);
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  const query = qs.toString();
  return apiRequest(`/worklists${query ? `?${query}` : ''}`);
}

export async function getWorklistDetailApi(
  worklistId: string
): Promise<import('../types/api.js').WorklistDetailResponse> {
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}`);
}

export async function createWorklistApi(
  payload: import('../types/api.js').CreateWorklistPayload
): Promise<{ worklist: import('../types/api.js').WorklistSummaryItem }> {
  return apiRequest('/worklists', { method: 'POST', body: payload });
}

export async function updateWorklistApi(
  worklistId: string,
  payload: Partial<import('../types/api.js').CreateWorklistPayload> & {
    status?: import('../types/api.js').WorklistStatus;
    signature?: import('../types/api.js').InlineSignaturePayload | null;
  }
): Promise<{ worklist: import('../types/api.js').WorklistSummaryItem }> {
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function bulkAddWorklistItemsApi(
  worklistId: string,
  payload: {
    autoAssignPlate?: boolean;
    items: import('../types/api.js').BulkAddWorklistItemInput[];
  }
): Promise<{
  worklist: import('../types/api.js').WorklistSummaryItem;
  addedItems: import('../types/api.js').WorklistItemRecord[];
  items: import('../types/api.js').WorklistItemRecord[];
}> {
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}/items/bulk`, {
    method: 'POST',
    body: payload,
  });
}

export async function bulkUpdateWorklistResultsApi(
  worklistId: string,
  items: import('../types/api.js').BulkResultUpdateItemInput[]
): Promise<{
  worklist: import('../types/api.js').WorklistSummaryItem;
  updatedCount: number;
  items: import('../types/api.js').WorklistItemRecord[];
}> {
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}/items/bulk-results`, {
    method: 'PATCH',
    body: { items },
  });
}

export async function deleteWorklistApi(
  worklistId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; removedItemsCount: number }> {
  const qs = options?.force ? '?force=true' : '';
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function deleteWorklistItemApi(
  worklistId: string,
  itemId: string
): Promise<{
  worklist: import('../types/api.js').WorklistSummaryItem;
  items: import('../types/api.js').WorklistItemRecord[];
}> {
  return apiRequest(
    `/worklists/${encodeURIComponent(worklistId)}/items/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' }
  );
}

export async function commitWorklistToRunApi(
  worklistId: string,
  payload: {
    analyticalRunId?: string | null;
    analyticalMethodId?: string | null;
    unitId?: string | null;
    includeStatuses?: import('../types/api.js').WorklistItemStatus[];
    approveResults?: boolean;
    signature?: import('../types/api.js').InlineSignaturePayload | null;
  }
): Promise<{
  worklist: import('../types/api.js').WorklistSummaryItem;
  committedCount: number;
  skippedCount: number;
  createdRunIds: string[];
  createdResultIds: string[];
  signatureId: string | null;
}> {
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}/commit-to-run`, {
    method: 'POST',
    body: payload,
  });
}

export async function commitWorklistToDatasetApi(
  worklistId: string,
  payload: {
    datasetId: string;
    variableId?: string | null;
    autoCreateVariable?: boolean;
    includeStatuses?: import('../types/api.js').WorklistItemStatus[];
    approveWorklist?: boolean;
    signature?: import('../types/api.js').InlineSignaturePayload | null;
  }
): Promise<{
  worklist: import('../types/api.js').WorklistSummaryItem;
  datasetId: string;
  committedCount: number;
  skippedCount: number;
  createdObservationIds: string[];
  createdMeasurementIds: string[];
  createdVariableIds: string[];
  signatureId: string | null;
}> {
  return apiRequest(`/worklists/${encodeURIComponent(worklistId)}/commit-to-dataset`, {
    method: 'POST',
    body: payload,
  });
}

export async function listInstrumentParserPresetsApi(): Promise<{
  presets: import('../types/api.js').BuiltInInstrumentPreset[];
}> {
  return apiRequest('/instrument-parsers/presets');
}

export async function listInstrumentParserProfilesApi(params?: {
  activeOnly?: boolean;
  instrumentType?: import('../types/api.js').InstrumentType;
}): Promise<{ profiles: import('../types/api.js').InstrumentParserProfileItem[] }> {
  const qs = new URLSearchParams();
  if (params?.activeOnly) qs.set('activeOnly', 'true');
  if (params?.instrumentType) qs.set('instrumentType', params.instrumentType);
  const query = qs.toString();
  return apiRequest(`/instrument-parsers/profiles${query ? `?${query}` : ''}`);
}

export async function createInstrumentParserProfileApi(payload: {
  code: string;
  name: string;
  instrumentType?: import('../types/api.js').InstrumentType;
  equipmentId?: string | null;
  analyticalMethodId?: string | null;
  format: import('../types/api.js').ParserFormat;
  delimiter?: import('../types/api.js').ParserDelimiter;
  skipRows?: number;
  headerRowIndex?: number;
  sampleCodeColumn?: string | null;
  valueColumn?: string | null;
  analyteColumn?: string | null;
  unitColumn?: string | null;
  wellColumn?: string | null;
  columnMap?: Record<string, string>;
  valueTransform?: import('../types/api.js').ParserValueTransform;
  isActive?: boolean;
}): Promise<{ profile: import('../types/api.js').InstrumentParserProfileItem }> {
  return apiRequest('/instrument-parsers/profiles', { method: 'POST', body: payload });
}

export async function updateInstrumentParserProfileApi(
  profileId: string,
  payload: Partial<Parameters<typeof createInstrumentParserProfileApi>[0]>
): Promise<{ profile: import('../types/api.js').InstrumentParserProfileItem }> {
  return apiRequest(`/instrument-parsers/profiles/${encodeURIComponent(profileId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function listInstrumentImportLogsApi(params?: {
  targetType?: import('../types/api.js').InstrumentImportTargetType;
  targetId?: string;
}): Promise<{ logs: import('../types/api.js').InstrumentImportLogItem[] }> {
  const qs = new URLSearchParams();
  if (params?.targetType) qs.set('targetType', params.targetType);
  if (params?.targetId) qs.set('targetId', params.targetId);
  const query = qs.toString();
  return apiRequest(`/instrument-parsers/logs${query ? `?${query}` : ''}`);
}

export async function previewInstrumentImportApi(payload: {
  profileId?: string | null;
  presetCode?: string | null;
  profileConfig?: import('../types/api.js').ParserConfigSpec | null;
  fileName?: string;
  rawContent: string;
  targetType?: import('../types/api.js').InstrumentImportTargetType | null;
  targetId?: string | null;
}): Promise<import('../types/api.js').InstrumentImportPreviewResponse> {
  return apiRequest('/instrument-parsers/preview', { method: 'POST', body: payload });
}

export async function commitInstrumentImportApi(payload: {
  profileId?: string | null;
  presetCode?: string | null;
  profileConfig?: import('../types/api.js').ParserConfigSpec | null;
  targetType: import('../types/api.js').InstrumentImportTargetType;
  targetId: string;
  fileName: string;
  rawContent: string;
  variableId?: string | null;
  unitId?: string | null;
  createMissingWorklistItems?: boolean;
}): Promise<import('../types/api.js').InstrumentImportCommitResponse> {
  return apiRequest('/instrument-parsers/import', { method: 'POST', body: payload });
}

// ============================================================================
// Phase 3B: Media Recipes, Preparation Batches & Contamination Analytics API
// ============================================================================

export async function listMediaPresetsApi(): Promise<{
  presets: import('../types/api.js').MediaRecipePreset[];
}> {
  return apiRequest('/plant-materials/media-presets');
}

export async function listMediaRecipesApi(params?: {
  search?: string;
  baseFormula?: import('../types/api.js').MediaBaseFormula;
  isActive?: boolean;
}): Promise<{ items: import('../types/api.js').MediaRecipeItem[] }> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.baseFormula) qs.set('baseFormula', params.baseFormula);
  if (params?.isActive !== undefined) qs.set('isActive', String(params.isActive));
  const query = qs.toString();
  return apiRequest(`/plant-materials/media-recipes${query ? `?${query}` : ''}`);
}

export async function createMediaRecipeApi(payload: {
  code: string;
  name: string;
  baseFormula?: import('../types/api.js').MediaBaseFormula;
  referenceVolumeMl?: number;
  targetPh?: number | null;
  autoclaveTempC?: number;
  autoclaveDurationMin?: number;
  gellingAgent?: string | null;
  notes?: string | null;
  isActive?: boolean;
  ingredients?: import('../types/api.js').MediaRecipeIngredientInput[];
}): Promise<{ recipe: import('../types/api.js').MediaRecipeItem }> {
  return apiRequest('/plant-materials/media-recipes', { method: 'POST', body: payload });
}

export async function updateMediaRecipeApi(
  recipeId: string,
  payload: Partial<Parameters<typeof createMediaRecipeApi>[0]>
): Promise<{ recipe: import('../types/api.js').MediaRecipeItem }> {
  return apiRequest(`/plant-materials/media-recipes/${encodeURIComponent(recipeId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function scaleMediaRecipeApi(
  recipeId: string,
  volumeMl: number
): Promise<{ preview: import('../types/api.js').MediaRecipeScalePreview }> {
  return apiRequest(
    `/plant-materials/media-recipes/${encodeURIComponent(recipeId)}/scale?volumeMl=${encodeURIComponent(String(volumeMl))}`,
    { method: 'POST', body: { volumeMl } }
  );
}

export async function listMediaBatchesApi(params?: {
  recipeId?: string;
  status?: import('../types/api.js').MediaBatchStatus;
  search?: string;
}): Promise<{ items: import('../types/api.js').MediaBatchItem[] }> {
  const qs = new URLSearchParams();
  if (params?.recipeId) qs.set('recipeId', params.recipeId);
  if (params?.status) qs.set('status', params.status);
  if (params?.search) qs.set('search', params.search);
  const query = qs.toString();
  return apiRequest(`/plant-materials/media-batches${query ? `?${query}` : ''}`);
}

export async function createMediaBatchApi(payload: {
  batchCode: string;
  recipeId: string;
  preparedVolumeMl: number;
  measuredPh?: number | null;
  autoclaveTempC?: number | null;
  autoclaveDurationMin?: number | null;
  autoclaveCycleCode?: string | null;
  equipmentId?: string | null;
  preparedAt?: string | null;
  expiresAt?: string | null;
  status?: import('../types/api.js').MediaBatchStatus;
  notes?: string | null;
  stockDeductions?: Array<{
    inventoryLotId: string;
    quantity: number;
    unitText?: string | null;
    notes?: string | null;
  }>;
}): Promise<{ batch: import('../types/api.js').MediaBatchItem }> {
  return apiRequest('/plant-materials/media-batches', { method: 'POST', body: payload });
}

export async function updateMediaBatchApi(
  batchId: string,
  payload: Partial<{
    measuredPh: number | null;
    autoclaveTempC: number | null;
    autoclaveDurationMin: number | null;
    autoclaveCycleCode: string | null;
    equipmentId: string | null;
    expiresAt: string | null;
    status: import('../types/api.js').MediaBatchStatus;
    notes: string | null;
  }>
): Promise<{ batch: import('../types/api.js').MediaBatchItem }> {
  return apiRequest(`/plant-materials/media-batches/${encodeURIComponent(batchId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function getContaminationAnalyticsApi(params?: {
  dateFrom?: string;
  dateTo?: string;
  recipeId?: string;
  mediaBatchId?: string;
  contaminationAgent?: import('../types/api.js').ContaminationAgent;
  materialId?: string;
}): Promise<{ analytics: import('../types/api.js').ContaminationAnalyticsReport }> {
  const qs = new URLSearchParams();
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  if (params?.recipeId) qs.set('recipeId', params.recipeId);
  if (params?.mediaBatchId) qs.set('mediaBatchId', params.mediaBatchId);
  if (params?.contaminationAgent) qs.set('contaminationAgent', params.contaminationAgent);
  if (params?.materialId) qs.set('materialId', params.materialId);
  const query = qs.toString();
  return apiRequest(`/plant-materials/contamination-analytics${query ? `?${query}` : ''}`);
}

// ============================================================================
// Phase 3B: Experiment Spatial Layouts API
// ============================================================================

export async function listExperimentSpatialLayoutsApi(
  experimentId: string
): Promise<{ items: import('../types/api.js').SpatialLayoutSummary[] }> {
  return apiRequest(`/experiments/${encodeURIComponent(experimentId)}/spatial-layouts`);
}

export async function getExperimentSpatialLayoutApi(
  experimentId: string,
  layoutId: string
): Promise<{ layout: import('../types/api.js').SpatialLayoutDetail }> {
  return apiRequest(
    `/experiments/${encodeURIComponent(experimentId)}/spatial-layouts/${encodeURIComponent(layoutId)}`
  );
}

export async function createExperimentSpatialLayoutApi(
  experimentId: string,
  payload: {
    code: string;
    name: string;
    environmentType?: import('../types/api.js').SpatialEnvironmentType;
    designType?: import('../types/api.js').SpatialDesignType;
    rows: number;
    cols: number;
    blockCount?: number;
    locationId?: string | null;
    randomizationSeed?: string | null;
    metadata?: Record<string, unknown>;
    initializeCells?: boolean;
  }
): Promise<{ layout: import('../types/api.js').SpatialLayoutDetail }> {
  return apiRequest(`/experiments/${encodeURIComponent(experimentId)}/spatial-layouts`, {
    method: 'POST',
    body: payload,
  });
}

export async function updateExperimentSpatialLayoutApi(
  experimentId: string,
  layoutId: string,
  payload: Partial<Parameters<typeof createExperimentSpatialLayoutApi>[1]>
): Promise<{ layout: import('../types/api.js').SpatialLayoutDetail }> {
  return apiRequest(
    `/experiments/${encodeURIComponent(experimentId)}/spatial-layouts/${encodeURIComponent(layoutId)}`,
    { method: 'PATCH', body: payload }
  );
}

export async function upsertExperimentSpatialCellsApi(
  experimentId: string,
  layoutId: string,
  cells: Array<{
    rowIndex: number;
    colIndex: number;
    cellLabel?: string | null;
    blockNumber?: number | null;
    experimentGroupId?: string | null;
    experimentReplicateId?: string | null;
    sampleId?: string | null;
    plantMaterialId?: string | null;
    status?: import('../types/api.js').SpatialCellStatus;
    notes?: string | null;
  }>
): Promise<{ layout: import('../types/api.js').SpatialLayoutDetail }> {
  return apiRequest(
    `/experiments/${encodeURIComponent(experimentId)}/spatial-layouts/${encodeURIComponent(layoutId)}/cells`,
    { method: 'PUT', body: { cells } }
  );
}

export async function randomizeExperimentSpatialLayoutApi(
  experimentId: string,
  layoutId: string,
  payload?: {
    designType?: import('../types/api.js').SpatialDesignType;
    seed?: string;
    blockCount?: number;
    groupIds?: string[];
    preserveNonEmptyStatus?: boolean;
  }
): Promise<{ layout: import('../types/api.js').SpatialLayoutDetail }> {
  return apiRequest(
    `/experiments/${encodeURIComponent(experimentId)}/spatial-layouts/${encodeURIComponent(layoutId)}/randomize`,
    { method: 'POST', body: payload ?? {} }
  );
}

export async function recordSpatialCellObservationApi(
  experimentId: string,
  layoutId: string,
  cellId: string,
  payload: {
    variableKey: string;
    variableName: string;
    unit?: string | null;
    dataType: 'numeric' | 'integer' | 'categorical' | 'boolean' | 'text';
    isMissing?: boolean;
    valueNumeric?: number | null;
    valueInteger?: number | null;
    valueText?: string | null;
    valueBoolean?: boolean | null;
    valueCategorical?: string | null;
    validityStatus?: 'valid' | 'suspect' | 'invalid';
    observedAt?: string | null;
    notes?: string | null;
  }
): Promise<{
  observation: import('../types/api.js').SpatialCellLatestObservation & {
    experimentId: string;
    experimentGroupId: string | null;
    experimentReplicateId: string | null;
    sampleId: string | null;
    plantMaterialId: string | null;
    validityStatus: string;
    notes: string | null;
  };
  cellId: string;
  cellLabel: string;
}> {
  return apiRequest(
    `/experiments/${encodeURIComponent(experimentId)}/spatial-layouts/${encodeURIComponent(layoutId)}/cells/${encodeURIComponent(cellId)}/observations`,
    { method: 'POST', body: payload }
  );
}

// ============================================================================
// Phase 4A: API Tokens (PAT), Outgoing Webhooks, Optional SMTP & Scheduler
// ============================================================================

export async function fetchApiTokensApi(): Promise<{
  items: import('../types/api.js').ApiTokenItem[];
  availableScopes: import('../types/api.js').ApiTokenScopeDefinition[];
}> {
  return apiRequest('/api-tokens');
}

export async function createApiTokenApi(payload: {
  name: string;
  scopes: string[];
  expiresInDays?: number | null;
}): Promise<{
  token: import('../types/api.js').ApiTokenItem;
  rawToken: string;
}> {
  return apiRequest('/api-tokens', { method: 'POST', body: payload });
}

export async function revokeApiTokenApi(tokenId: string): Promise<{
  token: import('../types/api.js').ApiTokenItem;
}> {
  return apiRequest(`/api-tokens/${encodeURIComponent(tokenId)}/revoke`, {
    method: 'POST',
    body: {},
  });
}

export async function fetchWebhooksApi(): Promise<{
  items: import('../types/api.js').WebhookSubscriptionItem[];
  availableEvents: import('../types/api.js').WebhookEventOption[];
}> {
  return apiRequest('/integrations/webhooks');
}

export async function createWebhookApi(payload: {
  name: string;
  targetUrl: string;
  secretHmac?: string;
  eventTypes: string[];
  isActive?: boolean;
}): Promise<{
  webhook: import('../types/api.js').WebhookSubscriptionItem;
  secretHmac: string;
}> {
  return apiRequest('/integrations/webhooks', { method: 'POST', body: payload });
}

export async function updateWebhookApi(
  webhookId: string,
  payload: {
    name?: string;
    targetUrl?: string;
    secretHmac?: string;
    eventTypes?: string[];
    isActive?: boolean;
  }
): Promise<{ webhook: import('../types/api.js').WebhookSubscriptionItem }> {
  return apiRequest(`/integrations/webhooks/${encodeURIComponent(webhookId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteWebhookApi(webhookId: string): Promise<{ deleted: boolean }> {
  return apiRequest(`/integrations/webhooks/${encodeURIComponent(webhookId)}`, {
    method: 'DELETE',
  });
}

export async function fetchWebhookDeliveriesApi(webhookId: string): Promise<{
  items: import('../types/api.js').WebhookDeliveryItem[];
}> {
  return apiRequest(`/integrations/webhooks/${encodeURIComponent(webhookId)}/deliveries`);
}

export async function testWebhookApi(webhookId: string): Promise<{
  delivery: import('../types/api.js').WebhookDeliveryItem;
}> {
  return apiRequest(`/integrations/webhooks/${encodeURIComponent(webhookId)}/test`, {
    method: 'POST',
    body: {},
  });
}

export async function fetchSmtpSettingsApi(): Promise<{
  settings: import('../types/api.js').LabSmtpSettingsItem;
}> {
  return apiRequest('/integrations/smtp');
}

export async function updateSmtpSettingsApi(payload: {
  enabled?: boolean;
  host?: string | null;
  port?: number;
  secure?: boolean;
  username?: string | null;
  password?: string | null;
  clearPassword?: boolean;
  fromEmail?: string | null;
  fromName?: string | null;
  recipientEmails?: string[];
}): Promise<{ settings: import('../types/api.js').LabSmtpSettingsItem }> {
  return apiRequest('/integrations/smtp', { method: 'PATCH', body: payload });
}

export async function testSmtpSettingsApi(payload?: {
  recipientEmail?: string | null;
}): Promise<{ sent: boolean; result: { accepted: string[]; messageId: string; serverResponse: string } }> {
  return apiRequest('/integrations/smtp/test', { method: 'POST', body: payload ?? {} });
}

export async function fetchScheduledJobsApi(): Promise<{
  items: import('../types/api.js').ScheduledJobItem[];
  jobTypes: import('../types/api.js').ScheduledJobTypeOption[];
}> {
  return apiRequest('/scheduler/jobs');
}

export async function createScheduledJobApi(payload: {
  code: string;
  name: string;
  jobType: import('../types/api.js').ScheduledJobType;
  intervalUnit: import('../types/api.js').ScheduleIntervalUnit;
  intervalValue?: number;
  runHourUtc?: number;
  runDayOfWeek?: number | null;
  isActive?: boolean;
}): Promise<{ job: import('../types/api.js').ScheduledJobItem }> {
  return apiRequest('/scheduler/jobs', { method: 'POST', body: payload });
}

export async function updateScheduledJobApi(
  jobId: string,
  payload: {
    name?: string;
    intervalUnit?: import('../types/api.js').ScheduleIntervalUnit;
    intervalValue?: number;
    runHourUtc?: number;
    runDayOfWeek?: number | null;
    isActive?: boolean;
  }
): Promise<{ job: import('../types/api.js').ScheduledJobItem }> {
  return apiRequest(`/scheduler/jobs/${encodeURIComponent(jobId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function fetchScheduledJobRunsApi(jobId: string): Promise<{
  items: import('../types/api.js').ScheduledJobRunItem[];
}> {
  return apiRequest(`/scheduler/jobs/${encodeURIComponent(jobId)}/runs`);
}

export async function runScheduledJobNowApi(jobId: string): Promise<{
  job: import('../types/api.js').ScheduledJobItem;
  run: import('../types/api.js').ScheduledJobRunItem;
}> {
  return apiRequest(`/scheduler/jobs/${encodeURIComponent(jobId)}/run-now`, {
    method: 'POST',
    body: {},
  });
}

// ============================================================================
// Phase 4B – Bookable Resources, Recurring Schedules & .ics Export
// ============================================================================

export async function listBookableResourcesApi(params?: {
  resourceType?: import('../types/api.js').BookableResourceType;
  status?: import('../types/api.js').BookableResourceStatus;
  includeInactive?: boolean;
  search?: string;
}): Promise<{ items: import('../types/api.js').BookableResourceItem[] }> {
  const qs = new URLSearchParams();
  if (params?.resourceType) qs.set('resourceType', params.resourceType);
  if (params?.status) qs.set('status', params.status);
  if (params?.includeInactive) qs.set('includeInactive', 'true');
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/resources${suffix}`);
}

export async function createBookableResourceApi(payload: {
  code: string;
  name: string;
  resourceType: import('../types/api.js').BookableResourceType;
  locationId?: string | null;
  equipmentId?: string | null;
  capacity?: number | null;
  status?: import('../types/api.js').BookableResourceStatus;
  bookingNotes?: string | null;
}): Promise<{ resource: import('../types/api.js').BookableResourceItem }> {
  return apiRequest('/resources', { method: 'POST', body: payload });
}

export async function updateBookableResourceApi(
  resourceId: string,
  payload: {
    name?: string;
    resourceType?: import('../types/api.js').BookableResourceType;
    locationId?: string | null;
    equipmentId?: string | null;
    capacity?: number | null;
    status?: import('../types/api.js').BookableResourceStatus;
    bookingNotes?: string | null;
    isActive?: boolean;
  }
): Promise<{ resource: import('../types/api.js').BookableResourceItem }> {
  return apiRequest(`/resources/${encodeURIComponent(resourceId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function listResourceReservationsApi(
  resourceId: string,
  params?: {
    from?: string;
    to?: string;
    status?: import('../types/api.js').ResourceReservationStatus;
  }
): Promise<{ items: import('../types/api.js').ResourceReservationItem[] }> {
  const qs = new URLSearchParams();
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  if (params?.status) qs.set('status', params.status);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/resources/${encodeURIComponent(resourceId)}/reservations${suffix}`);
}

export async function createResourceReservationApi(
  resourceId: string,
  payload: {
    title: string;
    purpose: string;
    startsAt: string;
    endsAt: string;
    projectId?: string | null;
    notes?: string | null;
  }
): Promise<{ reservation: import('../types/api.js').ResourceReservationItem }> {
  return apiRequest(`/resources/${encodeURIComponent(resourceId)}/reservations`, {
    method: 'POST',
    body: payload,
  });
}

export async function cancelResourceReservationApi(
  reservationId: string
): Promise<{ reservation: import('../types/api.js').ResourceReservationItem }> {
  return apiRequest(`/resources/reservations/${encodeURIComponent(reservationId)}/cancel`, {
    method: 'POST',
    body: {},
  });
}

export async function createRecurringResourceReservationApi(payload: {
  resourceId: string;
  title: string;
  purpose: string;
  projectId?: string | null;
  recurrenceRule: import('../types/api.js').RecurrenceRule;
  intervalValue?: number;
  daysOfWeek?: number[] | null;
  seriesStartDate: string;
  seriesEndDate?: string | null;
  occurrenceCount?: number | null;
  startTimeLocal: string;
  endTimeLocal: string;
  timezoneOffsetMinutes?: number;
  notes?: string | null;
  skipConflicts?: boolean;
}): Promise<
  import('../types/api.js').RecurringReservationResponse<
    import('../types/api.js').ResourceReservationItem
  >
> {
  return apiRequest('/resources/reservations/recurring', { method: 'POST', body: payload });
}

export async function createRecurringEquipmentReservationApi(
  equipmentId: string,
  payload: {
    title: string;
    purpose: string;
    projectId?: string | null;
    recurrenceRule: import('../types/api.js').RecurrenceRule;
    intervalValue?: number;
    daysOfWeek?: number[] | null;
    seriesStartDate: string;
    seriesEndDate?: string | null;
    occurrenceCount?: number | null;
    startTimeLocal: string;
    endTimeLocal: string;
    timezoneOffsetMinutes?: number;
    notes?: string | null;
    skipConflicts?: boolean;
  }
): Promise<
  import('../types/api.js').RecurringReservationResponse<EquipmentReservationItem>
> {
  return apiRequest(`/equipment/${encodeURIComponent(equipmentId)}/reservations/recurring`, {
    method: 'POST',
    body: payload,
  });
}

export async function downloadReservationsCalendarIcsApi(params?: {
  scope?: 'mine' | 'lab';
  resourceId?: string;
  equipmentId?: string;
  from?: string;
  to?: string;
}): Promise<{ blob: Blob; fileName: string }> {
  const qs = new URLSearchParams();
  if (params?.scope) qs.set('scope', params.scope);
  if (params?.resourceId) qs.set('resourceId', params.resourceId);
  if (params?.equipmentId) qs.set('equipmentId', params.equipmentId);
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return downloadBinaryFile(`/reservations/calendar.ics${suffix}`, 'lims-reservations.ics');
}

// ============================================================================
// Phase 4B – Optional Molecular Biology Module
// ============================================================================

export async function listMolecularPrimersApi(params?: {
  search?: string;
  orientation?: import('../types/api.js').PrimerOrientation;
  projectId?: string;
}): Promise<{ items: import('../types/api.js').MolecularPrimerItem[] }> {
  const qs = new URLSearchParams();
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  if (params?.orientation) qs.set('orientation', params.orientation);
  if (params?.projectId) qs.set('projectId', params.projectId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/molecular/primers${suffix}`);
}

export async function createMolecularPrimerApi(payload: {
  code: string;
  name: string;
  sequence5To3: string;
  orientation?: import('../types/api.js').PrimerOrientation;
  targetGene?: string | null;
  modification5?: string | null;
  modification3?: string | null;
  concentrationUm?: number | null;
  storageLocationId?: string | null;
  inventoryLotId?: string | null;
  projectId?: string | null;
  notes?: string | null;
}): Promise<{ primer: import('../types/api.js').MolecularPrimerItem }> {
  return apiRequest('/molecular/primers', { method: 'POST', body: payload });
}

export async function updateMolecularPrimerApi(
  primerId: string,
  payload: Partial<{
    name: string;
    sequence5To3: string;
    orientation: import('../types/api.js').PrimerOrientation;
    targetGene: string | null;
    modification5: string | null;
    modification3: string | null;
    concentrationUm: number | null;
    storageLocationId: string | null;
    inventoryLotId: string | null;
    projectId: string | null;
    notes: string | null;
  }>
): Promise<{ primer: import('../types/api.js').MolecularPrimerItem }> {
  return apiRequest(`/molecular/primers/${encodeURIComponent(primerId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function listMolecularPlasmidsApi(params?: {
  search?: string;
  vectorType?: import('../types/api.js').PlasmidVectorType;
  projectId?: string;
}): Promise<{ items: import('../types/api.js').MolecularPlasmidItem[] }> {
  const qs = new URLSearchParams();
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  if (params?.vectorType) qs.set('vectorType', params.vectorType);
  if (params?.projectId) qs.set('projectId', params.projectId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/molecular/plasmids${suffix}`);
}

export async function parseMolecularPlasmidSequenceApi(payload: {
  content: string;
  filename?: string | null;
  formatHint?: import('../types/api.js').SequenceFormat | null;
  saveFile?: boolean;
  plasmidId?: string | null;
}): Promise<{ parsed: import('../types/api.js').ParsedSequencePreview }> {
  return apiRequest('/molecular/plasmids/parse-sequence', { method: 'POST', body: payload });
}

export async function createMolecularPlasmidApi(payload: {
  code: string;
  name: string;
  backbone?: string | null;
  vectorType?: import('../types/api.js').PlasmidVectorType;
  sizeBp?: number | null;
  resistanceMarkers?: string[];
  promoter?: string | null;
  insertName?: string | null;
  hostStrain?: string | null;
  sequenceText?: string | null;
  sequenceFormat?: import('../types/api.js').SequenceFormat | null;
  sequenceFileId?: string | null;
  isCircular?: boolean;
  projectId?: string | null;
  notes?: string | null;
}): Promise<{ plasmid: import('../types/api.js').MolecularPlasmidItem }> {
  return apiRequest('/molecular/plasmids', { method: 'POST', body: payload });
}

export async function updateMolecularPlasmidApi(
  plasmidId: string,
  payload: Partial<{
    name: string;
    backbone: string | null;
    vectorType: import('../types/api.js').PlasmidVectorType;
    sizeBp: number | null;
    resistanceMarkers: string[];
    promoter: string | null;
    insertName: string | null;
    hostStrain: string | null;
    sequenceText: string | null;
    sequenceFormat: import('../types/api.js').SequenceFormat | null;
    sequenceFileId: string | null;
    isCircular: boolean;
    projectId: string | null;
    notes: string | null;
  }>
): Promise<{ plasmid: import('../types/api.js').MolecularPlasmidItem }> {
  return apiRequest(`/molecular/plasmids/${encodeURIComponent(plasmidId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function downloadPlasmidFastaApi(
  plasmidId: string,
  fallbackCode?: string
): Promise<{ blob: Blob; fileName: string }> {
  return downloadBinaryFile(
    `/molecular/plasmids/${encodeURIComponent(plasmidId)}/export.fasta`,
    `${fallbackCode || plasmidId}.fasta`
  );
}

export async function listMolecularConstructsApi(params?: {
  search?: string;
  constructType?: import('../types/api.js').ConstructType;
  verificationStatus?: import('../types/api.js').ConstructVerificationStatus;
  projectId?: string;
}): Promise<{ items: import('../types/api.js').MolecularConstructItem[] }> {
  const qs = new URLSearchParams();
  if (params?.search?.trim()) qs.set('search', params.search.trim());
  if (params?.constructType) qs.set('constructType', params.constructType);
  if (params?.verificationStatus) qs.set('verificationStatus', params.verificationStatus);
  if (params?.projectId) qs.set('projectId', params.projectId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/molecular/constructs${suffix}`);
}

export async function createMolecularConstructApi(payload: {
  code: string;
  name: string;
  constructType?: import('../types/api.js').ConstructType;
  plasmidId?: string | null;
  forwardPrimerId?: string | null;
  reversePrimerId?: string | null;
  targetSpecies?: string | null;
  targetLocus?: string | null;
  expectedAmpliconBp?: number | null;
  verificationStatus?: import('../types/api.js').ConstructVerificationStatus;
  sequenceFileId?: string | null;
  projectId?: string | null;
  notes?: string | null;
}): Promise<{ construct: import('../types/api.js').MolecularConstructItem }> {
  return apiRequest('/molecular/constructs', { method: 'POST', body: payload });
}

export async function updateMolecularConstructApi(
  constructId: string,
  payload: Partial<{
    name: string;
    constructType: import('../types/api.js').ConstructType;
    plasmidId: string | null;
    forwardPrimerId: string | null;
    reversePrimerId: string | null;
    targetSpecies: string | null;
    targetLocus: string | null;
    expectedAmpliconBp: number | null;
    verificationStatus: import('../types/api.js').ConstructVerificationStatus;
    sequenceFileId: string | null;
    projectId: string | null;
    notes: string | null;
  }>
): Promise<{ construct: import('../types/api.js').MolecularConstructItem }> {
  return apiRequest(`/molecular/constructs/${encodeURIComponent(constructId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function listMolecularConstructLinksApi(
  constructId: string
): Promise<{ items: import('../types/api.js').MolecularEntityLinkItem[] }> {
  return apiRequest(`/molecular/constructs/${encodeURIComponent(constructId)}/links`);
}

export async function createMolecularConstructLinkApi(
  constructId: string,
  payload: {
    targetType: import('../types/api.js').MolecularLinkTargetType;
    targetId: string;
    linkRole: import('../types/api.js').MolecularLinkRole;
    notes?: string | null;
  }
): Promise<{ link: import('../types/api.js').MolecularEntityLinkItem }> {
  return apiRequest(`/molecular/constructs/${encodeURIComponent(constructId)}/links`, {
    method: 'POST',
    body: payload,
  });
}

export async function deleteMolecularConstructLinkApi(
  constructId: string,
  linkId: string
): Promise<{ deleted: true; id: string }> {
  return apiRequest(
    `/molecular/constructs/${encodeURIComponent(constructId)}/links/${encodeURIComponent(linkId)}`,
    { method: 'DELETE' }
  );
}

// ============================================================================
// Admin CRUD — Round 2 (Equipment, Resources, Datasets, Quality, Plant/Media,
// Molecular Biology, Analytical Chemistry, Storage Containers)
// ============================================================================

export async function unarchiveEquipmentApi(
  equipmentId: string
): Promise<{ equipment: EquipmentSummaryItem }> {
  return apiRequest(`/equipment/${encodeURIComponent(equipmentId)}/unarchive`, {
    method: 'POST',
    body: {},
  });
}

export async function deleteEquipmentApi(
  equipmentId: string,
  force = false
): Promise<{ deletedId: string; equipmentCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/equipment/${encodeURIComponent(equipmentId)}${qs}`, { method: 'DELETE' });
}

export async function deleteEquipmentReservationApi(
  reservationId: string
): Promise<{ deletedId: string }> {
  return apiRequest(`/equipment/reservations/${encodeURIComponent(reservationId)}`, {
    method: 'DELETE',
  });
}

export async function deleteBookableResourceApi(
  resourceId: string,
  force = false
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/resources/${encodeURIComponent(resourceId)}${qs}`, { method: 'DELETE' });
}

export async function deleteResourceReservationApi(
  reservationId: string
): Promise<{ deletedId: string }> {
  return apiRequest(`/resources/reservations/${encodeURIComponent(reservationId)}`, {
    method: 'DELETE',
  });
}

export async function updateDatasetApi(
  datasetId: string,
  payload: Partial<{
    title: string;
    description: string | null;
  }>
): Promise<{ dataset: DatasetSummaryItem }> {
  return apiRequest(`/datasets/${encodeURIComponent(datasetId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function reopenDatasetApi(
  datasetId: string
): Promise<{ dataset: DatasetSummaryItem }> {
  return apiRequest(`/datasets/${encodeURIComponent(datasetId)}/reopen`, {
    method: 'POST',
    body: {},
  });
}

export async function deleteDatasetApi(
  datasetId: string,
  force = false
): Promise<{ deletedId: string; datasetCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/datasets/${encodeURIComponent(datasetId)}${qs}`, { method: 'DELETE' });
}

export async function updateQualityEventApi(
  eventId: string,
  payload: Partial<{
    title: string;
    description: string;
    severity: import('../types/api.js').QualitySeverity;
    priority: import('../types/api.js').QualityPriority;
    sourceModule: string;
    immediateContainmentAction: string | null;
    targetClosureDate: string | null;
  }>
): Promise<{ event: import('../types/api.js').QualityEventItem }> {
  return apiRequest(`/quality/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteQualityEventApi(
  eventId: string,
  force = false
): Promise<{ deletedId: string; eventCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/quality/events/${encodeURIComponent(eventId)}${qs}`, { method: 'DELETE' });
}

export async function updateQualityCapaApi(
  capaId: string,
  payload: Partial<{
    description: string;
    targetDueDate: string;
    actionType: import('../types/api.js').QualityCapaActionType;
  }>
): Promise<{ capa: import('../types/api.js').QualityCapaItem }> {
  return apiRequest(`/quality/capas/${encodeURIComponent(capaId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteQualityCapaApi(
  capaId: string,
  force = false
): Promise<{ deletedId: string; capaCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/quality/capas/${encodeURIComponent(capaId)}${qs}`, { method: 'DELETE' });
}

export async function updateControlledDocumentApi(
  documentId: string,
  payload: Partial<{
    title: string;
    documentType: import('../types/api.js').ControlledDocumentType;
    isActive: boolean;
  }>
): Promise<{ document: import('../types/api.js').ControlledDocumentItem }> {
  return apiRequest(`/quality/documents/${encodeURIComponent(documentId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteControlledDocumentApi(
  documentId: string,
  force = false
): Promise<{ deletedId: string; documentCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/quality/documents/${encodeURIComponent(documentId)}${qs}`, { method: 'DELETE' });
}

export async function deleteChangeControlApi(
  changeControlId: string
): Promise<{ deletedId: string; changeCode: string }> {
  return apiRequest(`/quality/change-controls/${encodeURIComponent(changeControlId)}`, {
    method: 'DELETE',
  });
}

export async function deleteInternalAuditApi(
  auditId: string,
  force = false
): Promise<{ deletedId: string; auditCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/quality/audits/${encodeURIComponent(auditId)}${qs}`, { method: 'DELETE' });
}

export async function unarchivePlantMaterialApi(
  materialId: string
): Promise<{ material: import('../types/api.js').PlantMaterialSummaryItem }> {
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}/unarchive`, {
    method: 'POST',
    body: {},
  });
}

export async function deletePlantMaterialApi(
  materialId: string,
  force = false
): Promise<{ deletedId: string; materialCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/plant-materials/${encodeURIComponent(materialId)}${qs}`, { method: 'DELETE' });
}

export async function deleteMediaRecipeApi(
  recipeId: string,
  force = false
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/plant-materials/media-recipes/${encodeURIComponent(recipeId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function deleteMediaBatchApi(
  batchId: string,
  force = false
): Promise<{ deletedId: string; batchCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/plant-materials/media-batches/${encodeURIComponent(batchId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function deleteMolecularPrimerApi(
  primerId: string,
  force = false
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/molecular/primers/${encodeURIComponent(primerId)}${qs}`, { method: 'DELETE' });
}

export async function deleteMolecularPlasmidApi(
  plasmidId: string,
  force = false
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/molecular/plasmids/${encodeURIComponent(plasmidId)}${qs}`, { method: 'DELETE' });
}

export async function deleteMolecularConstructApi(
  constructId: string,
  force = false
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/molecular/constructs/${encodeURIComponent(constructId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function updateAnalyticalMethodApi(
  methodId: string,
  payload: Record<string, unknown>
): Promise<{ method: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/methods/${encodeURIComponent(methodId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function unarchiveAnalyticalMethodApi(
  methodId: string
): Promise<{ method: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/methods/${encodeURIComponent(methodId)}/unarchive`, {
    method: 'POST',
    body: {},
  });
}

export async function deleteAnalyticalMethodApi(
  methodId: string,
  force = false
): Promise<{ deletedId: string; methodCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/analytical-chemistry/methods/${encodeURIComponent(methodId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function updateAnalyticalRunApi(
  runId: string,
  payload: Record<string, unknown>
): Promise<{ run: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/runs/${encodeURIComponent(runId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteAnalyticalRunApi(
  runId: string,
  force = false
): Promise<{ deletedId: string; runCode: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/analytical-chemistry/runs/${encodeURIComponent(runId)}${qs}`, {
    method: 'DELETE',
  });
}

export async function reopenAnalyticalResultApi(
  resultId: string
): Promise<{ result: Record<string, unknown> }> {
  return apiRequest(`/analytical-chemistry/results/${encodeURIComponent(resultId)}/reopen`, {
    method: 'POST',
    body: {},
  });
}

export async function deleteAnalyticalResultApi(
  resultId: string
): Promise<{ deletedId: string }> {
  return apiRequest(`/analytical-chemistry/results/${encodeURIComponent(resultId)}`, {
    method: 'DELETE',
  });
}

export async function deleteStorageContainerApi(
  containerId: string,
  force = false
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  const qs = force ? '?force=true' : '';
  return apiRequest(`/inventory/containers/${encodeURIComponent(containerId)}${qs}`, {
    method: 'DELETE',
  });
}
