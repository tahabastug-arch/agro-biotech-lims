import type { PoolClient } from 'pg';
import { AppError } from '../../security/errors.js';
import type { WorkflowLinkEntityType, WorkflowStageTemplate } from '../workflows/workflows.types.js';

export type ModuleLifecycleStatus =
  | 'uninitialized'
  | 'enabled'
  | 'disabled_readonly'
  | 'deprecated_readonly'
  | 'upgrade_required'
  | 'incompatible_version';

export interface RegisteredWorkflowTemplate {
  templateKey: string;
  moduleKey: string | null;
  moduleVersion: string;
  displayName: string;
  stages: WorkflowStageTemplate[];
}

export interface WorkflowLinkEntityResolver {
  entityType: WorkflowLinkEntityType | (string & {});
  moduleKey: string | null;
  table: string;
  labelExpr: string;
}

export interface ProvenanceContext {
  client: PoolClient;
  labId: string;
  analysisId: string;
  experimentIds: string[];
  sampleIds: string[];
}

export interface ProvenanceContribution {
  moduleKey: string;
  key: string;
  data: unknown;
}

export interface ProvenanceContributor {
  contributorKey: string;
  moduleKey: string | null;
  collect: (ctx: ProvenanceContext) => Promise<ProvenanceContribution | null>;
}

export interface QualitySuggestionContext {
  client: PoolClient;
  labId: string;
}

export interface QualitySuggestionContribution {
  sourceModule: string;
  sourceRecordType: string;
  sourceRecordId: string;
  sourceEventKey: string;
  suggestedEventType: string;
  suggestedSeverity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  description: string;
}

export interface QualitySuggestionContributor {
  contributorKey: string;
  moduleKey: string | null;
  collect: (ctx: QualitySuggestionContext) => Promise<QualitySuggestionContribution[]>;
}

export interface QualityEventLabelTarget {
  plantMaterialId: string | null;
  plantMaterialCode: string | null;
  cultureId: string | null;
  cultureCode: string | null;
}

export interface QualityRecordLabelContributor {
  contributorKey: string;
  moduleKey: string | null;
  enrich: (
    client: PoolClient,
    labId: string,
    items: QualityEventLabelTarget[]
  ) => Promise<void>;
}

const workflowTemplates = new Map<string, RegisteredWorkflowTemplate>();
const workflowLinkEntityResolvers = new Map<string, WorkflowLinkEntityResolver>();
const provenanceContributors = new Map<string, ProvenanceContributor>();
const qualitySuggestionContributors = new Map<string, QualitySuggestionContributor>();
const qualityRecordLabelContributors = new Map<string, QualityRecordLabelContributor>();

export function registerWorkflowTemplate(template: RegisteredWorkflowTemplate): void {
  const existing = workflowTemplates.get(template.templateKey);
  if (existing && existing.moduleKey !== template.moduleKey) {
    throw new Error(
      `Workflow template "${template.templateKey}" is already registered by module "${existing.moduleKey}" and cannot be overwritten by "${template.moduleKey}".`
    );
  }
  workflowTemplates.set(template.templateKey, template);
}

export function unregisterWorkflowTemplate(templateKey: string): void {
  workflowTemplates.delete(templateKey);
}

export function getWorkflowTemplate(templateKey: string): RegisteredWorkflowTemplate | undefined {
  return workflowTemplates.get(templateKey);
}

export function listWorkflowTemplates(): RegisteredWorkflowTemplate[] {
  return Array.from(workflowTemplates.values());
}

export function clearWorkflowTemplatesForTest(): void {
  workflowTemplates.clear();
}

export function registerWorkflowLinkEntityResolver(resolver: WorkflowLinkEntityResolver): void {
  const existing = workflowLinkEntityResolvers.get(resolver.entityType);
  if (existing && existing.moduleKey !== resolver.moduleKey) {
    throw new Error(
      `Workflow link entity resolver "${resolver.entityType}" is already registered by module "${existing.moduleKey}" and cannot be overwritten by "${resolver.moduleKey}".`
    );
  }
  workflowLinkEntityResolvers.set(resolver.entityType, resolver);
}

export function unregisterWorkflowLinkEntityResolver(entityType: string): void {
  workflowLinkEntityResolvers.delete(entityType);
}

export function getWorkflowLinkEntityResolver(entityType: string): WorkflowLinkEntityResolver | undefined {
  return workflowLinkEntityResolvers.get(entityType);
}

export function listWorkflowLinkEntityResolvers(): WorkflowLinkEntityResolver[] {
  return Array.from(workflowLinkEntityResolvers.values());
}

export function registerProvenanceContributor(contributor: ProvenanceContributor): void {
  const existing = provenanceContributors.get(contributor.contributorKey);
  if (existing && existing.moduleKey !== contributor.moduleKey) {
    throw new Error(
      `Provenance contributor "${contributor.contributorKey}" is already registered by module "${existing.moduleKey}" and cannot be overwritten by "${contributor.moduleKey}".`
    );
  }
  provenanceContributors.set(contributor.contributorKey, contributor);
}

export function unregisterProvenanceContributor(contributorKey: string): void {
  provenanceContributors.delete(contributorKey);
}

export async function collectProvenanceContributions(ctx: ProvenanceContext): Promise<{
  byKey: Record<string, unknown>;
  moduleContributions: Record<string, unknown>;
}> {
  const byKey: Record<string, unknown> = {};
  const moduleContributions: Record<string, unknown> = {};

  for (const contributor of provenanceContributors.values()) {
    const contribution = await contributor.collect(ctx);
    if (!contribution) {
      continue;
    }
    byKey[contribution.key] = contribution.data;
    moduleContributions[contribution.moduleKey] = contribution.data;
  }

  return { byKey, moduleContributions };
}

export async function getLabModuleLifecycleStatus(
  client: PoolClient,
  labId: string,
  moduleKey: string
): Promise<ModuleLifecycleStatus> {
  const res = await client.query<{ lifecycle_status: ModuleLifecycleStatus }>(
    `SELECT lifecycle_status
     FROM public.lab_enabled_modules
     WHERE lab_id = $1 AND module_key = $2
     LIMIT 1`,
    [labId, moduleKey]
  );

  if (res.rows.length === 0) {
    return 'uninitialized';
  }

  return res.rows[0]?.lifecycle_status ?? 'uninitialized';
}

export async function isModuleEnabledForLab(
  client: PoolClient,
  labId: string,
  moduleKey: string
): Promise<boolean> {
  const status = await getLabModuleLifecycleStatus(client, labId, moduleKey);
  return status === 'enabled';
}

export async function assertModuleWritable(
  client: PoolClient,
  labId: string,
  moduleKey: string
): Promise<void> {
  const writableRes = await client.query<{ writable: boolean }>(
    `SELECT public.app_is_module_writable_in_current_lab($1, $2) AS writable`,
    [labId, moduleKey]
  );

  if (writableRes.rows[0]?.writable === true) {
    return;
  }

  const status = await getLabModuleLifecycleStatus(client, labId, moduleKey);

  if (status === 'disabled_readonly' || status === 'deprecated_readonly') {
    throw new AppError(
      403,
      'MODULE_DISABLED',
      `Bu laboratuvarda "${moduleKey}" modülü salt-okunur devre dışı bırakılmıştır; yeni yazma işlemi yapılamaz.`
    );
  }

  if (status === 'incompatible_version') {
    throw new AppError(
      409,
      'MODULE_INCOMPATIBLE_VERSION',
      `Bu laboratuvarda "${moduleKey}" modülünün kurulu sürümü mevcut platform sürümüyle uyumsuz.`
    );
  }

  if (status === 'upgrade_required') {
    throw new AppError(
      409,
      'MODULE_UPGRADE_REQUIRED',
      `Bu laboratuvarda "${moduleKey}" modülü sürüm yükseltmesi bekliyor.`
    );
  }

  throw new AppError(
    403,
    'MODULE_NOT_ENABLED',
    `Bu laboratuvarda "${moduleKey}" modülü etkinleştirilmemiştir.`
  );
}

export function registerQualitySuggestionContributor(
  contributor: QualitySuggestionContributor
): void {
  const existing = qualitySuggestionContributors.get(contributor.contributorKey);
  if (existing && existing.moduleKey !== contributor.moduleKey) {
    throw new Error(
      `Quality suggestion contributor "${contributor.contributorKey}" is already registered by module "${existing.moduleKey}" and cannot be overwritten by "${contributor.moduleKey}".`
    );
  }
  qualitySuggestionContributors.set(contributor.contributorKey, contributor);
}

export function unregisterQualitySuggestionContributor(contributorKey: string): void {
  qualitySuggestionContributors.delete(contributorKey);
}

export function listQualitySuggestionContributors(): QualitySuggestionContributor[] {
  return Array.from(qualitySuggestionContributors.values());
}

export function clearQualitySuggestionContributorsForTest(): void {
  qualitySuggestionContributors.clear();
}

export async function collectQualitySuggestions(
  ctx: QualitySuggestionContext
): Promise<QualitySuggestionContribution[]> {
  const collected: QualitySuggestionContribution[] = [];

  for (const contributor of qualitySuggestionContributors.values()) {
    if (contributor.moduleKey) {
      const status = await getLabModuleLifecycleStatus(ctx.client, ctx.labId, contributor.moduleKey);
      if (
        status !== 'enabled' &&
        status !== 'disabled_readonly' &&
        status !== 'deprecated_readonly'
      ) {
        continue;
      }
    }
    const items = await contributor.collect(ctx);
    if (Array.isArray(items) && items.length > 0) {
      collected.push(...items);
    }
  }

  return collected;
}

export function registerQualityRecordLabelContributor(
  contributor: QualityRecordLabelContributor
): void {
  const existing = qualityRecordLabelContributors.get(contributor.contributorKey);
  if (existing && existing.moduleKey !== contributor.moduleKey) {
    throw new Error(
      `Quality record label contributor "${contributor.contributorKey}" is already registered by module "${existing.moduleKey}" and cannot be overwritten by "${contributor.moduleKey}".`
    );
  }
  qualityRecordLabelContributors.set(contributor.contributorKey, contributor);
}

export function unregisterQualityRecordLabelContributor(contributorKey: string): void {
  qualityRecordLabelContributors.delete(contributorKey);
}

export function clearQualityRecordLabelContributorsForTest(): void {
  qualityRecordLabelContributors.clear();
}

export async function enrichQualityEventLabels(
  client: PoolClient,
  labId: string,
  items: QualityEventLabelTarget[]
): Promise<void> {
  if (items.length === 0) return;

  for (const contributor of qualityRecordLabelContributors.values()) {
    if (contributor.moduleKey) {
      const status = await getLabModuleLifecycleStatus(client, labId, contributor.moduleKey);
      if (
        status !== 'enabled' &&
        status !== 'disabled_readonly' &&
        status !== 'deprecated_readonly'
      ) {
        continue;
      }
    }
    await contributor.enrich(client, labId, items);
  }
}
