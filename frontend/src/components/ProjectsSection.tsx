import React, { useId, useState } from 'react';
import { createProjectApi, deleteProjectApi, updateProjectApi } from '../api/client.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  AuthSessionPayload,
  LabDisciplineItem,
  ProjectAccessLevel,
  ProjectStatus,
  ProjectSummaryItem,
} from '../types/api.js';
import { DisciplineAssignmentPanel } from './DisciplineAssignmentPanel.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { UiSelect } from './ui/UiSelect.js';
import { supportsSvgDom } from '../utils/domEnv.js';

export interface ProjectsSectionProps {
  session: AuthSessionPayload;
  projects: ProjectSummaryItem[];
  loadingProjects: boolean;
  errorMessage: string | null;
  statusFilter: ProjectStatus | '';
  searchText: string;
  activeLabDisciplines: LabDisciplineItem[];
  expandedDisciplinesProjectId?: string | undefined;
  onStatusFilterChange: (value: ProjectStatus | '') => void;
  onSearchTextChange: (value: string) => void;
  onToggleDisciplines: (projectId: string) => void;
  onViewProjectExperiments: (projectId: string) => void;
  onViewProjectSamples: (projectId: string) => void;
  onProjectSaved: (project: ProjectSummaryItem, isNew: boolean) => Promise<void> | void;
  onProjectDeleted?: (projectId: string) => Promise<void> | void;
}

const STATUS_KEYS: Record<ProjectStatus, TranslationKey> = {
  planning: 'projects.status.planning',
  active: 'projects.status.active',
  on_hold: 'projects.status.on_hold',
  completed: 'projects.status.completed',
  archived: 'projects.status.archived',
};

interface ProjectFormState {
  code: string;
  title: string;
  researchArea: string;
  cropSpecies: string;
  status: ProjectStatus;
  accessLevel: ProjectAccessLevel;
  startDate: string;
  targetEndDate: string;
  summary: string;
}

function createEmptyProjectForm(): ProjectFormState {
  return {
    code: '',
    title: '',
    researchArea: '',
    cropSpecies: '',
    status: 'active',
    accessLevel: 'lab_members',
    startDate: '',
    targetEndDate: '',
    summary: '',
  };
}

function projectToFormState(project: ProjectSummaryItem): ProjectFormState {
  return {
    code: project.code,
    title: project.title,
    researchArea: project.researchArea,
    cropSpecies: project.cropSpecies ?? '',
    status: project.status,
    accessLevel: project.accessLevel,
    startDate: project.startDate ?? '',
    targetEndDate: project.targetEndDate ?? '',
    summary: project.summary ?? '',
  };
}

export const ProjectsSection: React.FC<ProjectsSectionProps> = ({
  session,
  projects,
  loadingProjects,
  errorMessage,
  statusFilter,
  searchText,
  activeLabDisciplines,
  expandedDisciplinesProjectId,
  onStatusFilterChange,
  onSearchTextChange,
  onToggleDisciplines,
  onViewProjectExperiments,
  onViewProjectSamples,
  onProjectSaved,
  onProjectDeleted,
}) => {
  const formId = useId();
  const { t } = useI18n();
  const isAdmin = session.activeLab.role === 'lab_admin';
  const canManageProjects =
    isAdmin || session.activeLab.role === 'principal_investigator';

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectSummaryItem | null>(null);
  const [deletingProject, setDeletingProject] = useState<ProjectSummaryItem | null>(null);
  const [unarchivingProjectId, setUnarchivingProjectId] = useState<string | null>(null);
  const [form, setForm] = useState<ProjectFormState>(() => createEmptyProjectForm());
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleUnarchiveProject = async (project: ProjectSummaryItem) => {
    setUnarchivingProjectId(project.id);
    setFormError(null);
    try {
      const res = await updateProjectApi(project.id, { status: 'active' });
      await onProjectSaved(res.project, false);
      setSuccessMessage(t('adminCrud.feedback.unarchived', { label: `${project.code} — ${project.title}` }));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('api.error.requestFailed'));
    } finally {
      setUnarchivingProjectId(null);
    }
  };

  const openCreateDrawer = () => {
    setEditingProject(null);
    setForm(createEmptyProjectForm());
    setFormError(null);
    setDrawerOpen(true);
  };

  const openEditDrawer = (project: ProjectSummaryItem) => {
    setEditingProject(project);
    setForm(projectToFormState(project));
    setFormError(null);
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    if (submitting) return;
    setDrawerOpen(false);
    setEditingProject(null);
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const trimmedCode = form.code.trim().toUpperCase();
    const trimmedTitle = form.title.trim();
    const trimmedResearchArea = form.researchArea.trim();

    if (!editingProject && trimmedCode.length < 3) {
      setFormError(t('projects.validation.codeMin'));
      return;
    }
    if (trimmedTitle.length < 3) {
      setFormError(t('projects.validation.titleMin'));
      return;
    }
    if (trimmedResearchArea.length < 2) {
      setFormError(t('projects.validation.areaMin'));
      return;
    }
    if (form.startDate && form.targetEndDate && form.targetEndDate < form.startDate) {
      setFormError(t('projects.validation.dateOrder'));
      return;
    }

    setSubmitting(true);
    try {
      if (editingProject) {
        const res = await updateProjectApi(editingProject.id, {
          title: trimmedTitle,
          researchArea: trimmedResearchArea,
          cropSpecies: form.cropSpecies.trim() || null,
          status: form.status,
          accessLevel: form.accessLevel,
          startDate: form.startDate || null,
          targetEndDate: form.targetEndDate || null,
          summary: form.summary.trim() || null,
        });
        setDrawerOpen(false);
        setEditingProject(null);
        setSuccessMessage(t('projects.updatedSuccess', { code: res.project.code }));
        await onProjectSaved(res.project, false);
      } else {
        const res = await createProjectApi({
          code: trimmedCode,
          title: trimmedTitle,
          researchArea: trimmedResearchArea,
          cropSpecies: form.cropSpecies.trim() || null,
          status: form.status,
          accessLevel: form.accessLevel,
          startDate: form.startDate || null,
          targetEndDate: form.targetEndDate || null,
          summary: form.summary.trim() || null,
        });
        setDrawerOpen(false);
        setSuccessMessage(t('projects.createdSuccess', { code: res.project.code }));
        await onProjectSaved(res.project, true);
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : t('projects.saveError')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const hasActiveFilter = statusFilter !== '' || searchText.trim().length > 0;

  return (
    <section className="projects-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('projects.sectionTitle', { count: projects.length })}</h2>
          <p className="section-subtitle">{t('projects.sectionSubtitle')}</p>
        </div>

        <div className="filter-bar">
          <input
            type="search"
            placeholder={t('projects.searchPlaceholder')}
            value={searchText}
            onChange={(e) => onSearchTextChange(e.target.value)}
            className="search-input"
          />

          <UiSelect
            value={statusFilter}
            onValueChange={(val) => onStatusFilterChange(val as ProjectStatus | '')}
            className="status-select"
            testId="projects-status-filter"
            ariaLabel={t('projects.allStatuses')}
            options={[
              { value: '', label: t('projects.allStatuses') },
              { value: 'active', label: t('projects.status.active') },
              { value: 'planning', label: t('projects.status.planning') },
              { value: 'on_hold', label: t('projects.status.on_hold') },
              { value: 'completed', label: t('projects.status.completed') },
              { value: 'archived', label: t('projects.status.archived') },
            ]}
          />

          {canManageProjects && (
            <button
              type="button"
              className="primary-btn"
              data-testid="new-project-btn"
              onClick={openCreateDrawer}
            >
              {t('projects.newProjectBtn')}
            </button>
          )}
        </div>
      </div>

      {successMessage && (
        <div className="success-banner projects-success-banner" role="status">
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

      {loadingProjects ? (
        <div className="empty-state">{t('projects.loading')}</div>
      ) : projects.length === 0 ? (
        <div className="empty-state empty-state-cta" data-testid="projects-empty-state">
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
                <path d="M2 4.25A1.25 1.25 0 0 1 3.25 3h3l1.4 1.5h5.1A1.25 1.25 0 0 1 14 5.75v6A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75v-7.5Z" />
              </svg>
            </div>
          )}
          <p className="empty-state-message">
            {hasActiveFilter ? t('projects.emptyFiltered') : t('projects.emptyDefault')}
          </p>
          <div className="ui-action-row projects-empty-actions">
            {hasActiveFilter && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  onSearchTextChange('');
                  onStatusFilterChange('');
                }}
              >
                {t('projects.clearFiltersBtn')}
              </button>
            )}
            {canManageProjects && (
              <button
                type="button"
                className="primary-btn"
                data-testid="empty-create-project-btn"
                onClick={openCreateDrawer}
              >
                {t('projects.createFirstBtn')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="project-grid">
          {projects.map((project) => (
            <article key={project.id} className="project-card">
              <div className="project-card-top">
                <span className="project-code">{project.code}</span>
                <div className="project-badges">
                  <span className={`badge status-${project.status}`}>
                    {t(STATUS_KEYS[project.status])}
                  </span>
                  <span className={`badge access-${project.accessLevel}`}>
                    {project.accessLevel === 'restricted'
                      ? t('projects.access.restricted')
                      : t('projects.access.lab_members')}
                  </span>
                </div>
              </div>

              <h4 className="project-title">{project.title}</h4>
              {project.summary && (
                <p className="project-summary">{project.summary}</p>
              )}

              <dl className="project-meta-grid">
                <div>
                  <dt>{t('projects.meta.cropSpecies')}</dt>
                  <dd>{project.cropSpecies ?? t('common.notSpecified')}</dd>
                </div>
                <div>
                  <dt>{t('projects.meta.researchArea')}</dt>
                  <dd>{project.researchArea}</dd>
                </div>
                <div>
                  <dt>{t('projects.meta.leadResearcher')}</dt>
                  <dd>{project.leadResearcher.fullName}</dd>
                </div>
                <div>
                  <dt>{t('projects.meta.schedule')}</dt>
                  <dd>
                    {project.startDate ?? '—'} → {project.targetEndDate ?? '—'}
                  </dd>
                </div>
              </dl>

              <div className="project-card-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => onViewProjectExperiments(project.id)}
                >
                  {t('projects.viewExperimentsBtn')}
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => onViewProjectSamples(project.id)}
                >
                  {t('projects.viewSamplesBtn')}
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  aria-expanded={expandedDisciplinesProjectId === project.id}
                  onClick={() => onToggleDisciplines(project.id)}
                >
                  {expandedDisciplinesProjectId === project.id
                    ? t('projects.hideDisciplinesBtn')
                    : t('projects.showDisciplinesBtn')}
                </button>
                {canManageProjects && (
                  <button
                    type="button"
                    className="secondary-btn"
                    data-testid={`project-edit-btn-${project.id}`}
                    onClick={() => openEditDrawer(project)}
                  >
                    {t('common.edit')}
                  </button>
                )}
                {isAdmin && project.status === 'archived' && (
                  <button
                    type="button"
                    className="secondary-btn"
                    data-testid={`project-unarchive-btn-${project.id}`}
                    disabled={unarchivingProjectId === project.id}
                    onClick={() => void handleUnarchiveProject(project)}
                  >
                    {t('adminCrud.actions.unarchive')}
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    className="ui-btn-danger"
                    data-testid={`project-delete-btn-${project.id}`}
                    onClick={() => setDeletingProject(project)}
                  >
                    {t('adminCrud.actions.delete')}
                  </button>
                )}
              </div>
              {expandedDisciplinesProjectId === project.id && (
                <DisciplineAssignmentPanel
                  entityType="project"
                  entityId={project.id}
                  entityLabel={project.title}
                  activeLabDisciplines={activeLabDisciplines}
                  canEdit={canManageProjects}
                />
              )}
            </article>
          ))}
        </div>
      )}

      <Drawer
        open={drawerOpen}
        onClose={closeDrawer}
        size="lg"
        title={editingProject ? t('projects.drawerEditTitle') : t('projects.drawerCreateTitle')}
        subtitle={
          editingProject
            ? `${editingProject.code} • ${session.activeLab.name}`
            : t('projects.drawerCreateSubtitle', {
                labName: session.activeLab.name,
                labCode: session.activeLab.code,
              })
        }
        footer={
          <>
            <button
              type="button"
              className="secondary-btn"
              disabled={submitting}
              onClick={closeDrawer}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form={formId}
              className="primary-btn"
              data-testid="project-submit-btn"
              disabled={submitting}
            >
              {submitting
                ? t('common.saving')
                : editingProject
                  ? t('projects.submitEdit')
                  : t('projects.submitCreate')}
            </button>
          </>
        }
      >
        {formError && (
          <div className="error-banner" role="alert">
            {formError}
          </div>
        )}

        <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="form-grid">
          <div className="field-group">
            <label htmlFor={`${formId}-code`}>{t('projects.codeLabel')}</label>
            <input
              id={`${formId}-code`}
              data-testid="project-code-input"
              type="text"
              required
              minLength={3}
              maxLength={64}
              disabled={Boolean(editingProject)}
              value={form.code}
              onChange={(e) => setForm((prev) => ({ ...prev, code: e.target.value }))}
              placeholder={t('projects.codePlaceholder')}
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-status`}>{t('projects.statusLabel')}</label>
            <select
              id={`${formId}-status`}
              data-testid="project-status-select"
              value={form.status}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, status: e.target.value as ProjectStatus }))
              }
            >
              <option value="planning">{t('projects.status.planning')}</option>
              <option value="active">{t('projects.status.active')}</option>
              <option value="on_hold">{t('projects.status.on_hold')}</option>
              <option value="completed">{t('projects.status.completed')}</option>
              <option value="archived">{t('projects.status.archived')}</option>
            </select>
          </div>

          <div className="field-group ui-detail-span-full">
            <label htmlFor={`${formId}-title`}>{t('projects.titleLabel')}</label>
            <input
              id={`${formId}-title`}
              data-testid="project-title-input"
              type="text"
              required
              minLength={3}
              maxLength={240}
              value={form.title}
              onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
              placeholder={t('projects.titlePlaceholder')}
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-area`}>{t('projects.researchAreaLabel')}</label>
            <input
              id={`${formId}-area`}
              data-testid="project-research-area-input"
              type="text"
              required
              minLength={2}
              maxLength={200}
              value={form.researchArea}
              onChange={(e) => setForm((prev) => ({ ...prev, researchArea: e.target.value }))}
              placeholder={t('projects.researchAreaPlaceholder')}
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-crop`}>{t('projects.cropLabel')}</label>
            <input
              id={`${formId}-crop`}
              data-testid="project-crop-input"
              type="text"
              maxLength={200}
              value={form.cropSpecies}
              onChange={(e) => setForm((prev) => ({ ...prev, cropSpecies: e.target.value }))}
              placeholder={t('projects.cropPlaceholder')}
            />
          </div>

          <div className="field-group ui-detail-span-full">
            <label htmlFor={`${formId}-access`}>{t('projects.accessLabel')}</label>
            <select
              id={`${formId}-access`}
              data-testid="project-access-select"
              value={form.accessLevel}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, accessLevel: e.target.value as ProjectAccessLevel }))
              }
            >
              <option value="lab_members">{t('projects.accessOption.lab_members')}</option>
              <option value="restricted">{t('projects.accessOption.restricted')}</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-start`}>{t('projects.startDateLabel')}</label>
            <input
              id={`${formId}-start`}
              data-testid="project-start-date-input"
              type="date"
              value={form.startDate}
              onChange={(e) => setForm((prev) => ({ ...prev, startDate: e.target.value }))}
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-end`}>{t('projects.endDateLabel')}</label>
            <input
              id={`${formId}-end`}
              data-testid="project-end-date-input"
              type="date"
              value={form.targetEndDate}
              onChange={(e) => setForm((prev) => ({ ...prev, targetEndDate: e.target.value }))}
            />
          </div>

          <div className="field-group ui-detail-span-full">
            <label htmlFor={`${formId}-summary`}>{t('projects.summaryLabel')}</label>
            <textarea
              id={`${formId}-summary`}
              data-testid="project-summary-input"
              rows={3}
              maxLength={4000}
              value={form.summary}
              onChange={(e) => setForm((prev) => ({ ...prev, summary: e.target.value }))}
              placeholder={t('projects.summaryPlaceholder')}
            />
          </div>
        </form>
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={Boolean(deletingProject)}
        onClose={() => setDeletingProject(null)}
        itemLabel={deletingProject ? `${deletingProject.code} — ${deletingProject.title}` : ''}
        testIdPrefix="project"
        onConfirmDelete={async (force) => {
          if (!deletingProject) return;
          const target = deletingProject;
          await deleteProjectApi(target.id, { force });
          setSuccessMessage(t('adminCrud.feedback.deleted', { label: `${target.code} — ${target.title}` }));
          if (onProjectDeleted) {
            await onProjectDeleted(target.id);
          } else {
            await onProjectSaved(target, false);
          }
        }}
        onArchiveInstead={
          deletingProject && deletingProject.status !== 'archived'
            ? async () => {
                const target = deletingProject;
                const res = await updateProjectApi(target.id, { status: 'archived' });
                await onProjectSaved(res.project, false);
                setSuccessMessage(
                  t('adminCrud.feedback.archived', { label: `${target.code} — ${target.title}` })
                );
              }
            : undefined
        }
      />
    </section>
  );
};
