import React, { useId, useState } from 'react';
import { createProjectApi, updateProjectApi } from '../api/client.js';
import type {
  AuthSessionPayload,
  LabDisciplineItem,
  ProjectAccessLevel,
  ProjectStatus,
  ProjectSummaryItem,
} from '../types/api.js';
import { DisciplineAssignmentPanel } from './DisciplineAssignmentPanel.js';
import { Drawer } from './ui/Drawer.js';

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
}

const STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planlama',
  active: 'Aktif Yürütülüyor',
  on_hold: 'Askıda',
  completed: 'Tamamlandı',
  archived: 'Arşivlendi',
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
}) => {
  const formId = useId();
  const canManageProjects =
    session.activeLab.role === 'lab_admin' ||
    session.activeLab.role === 'principal_investigator';

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectSummaryItem | null>(null);
  const [form, setForm] = useState<ProjectFormState>(() => createEmptyProjectForm());
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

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
      setFormError('Proje kodu en az 3 karakter olmalıdır.');
      return;
    }
    if (trimmedTitle.length < 3) {
      setFormError('Proje adı en az 3 karakter olmalıdır.');
      return;
    }
    if (trimmedResearchArea.length < 2) {
      setFormError('Araştırma alanı en az 2 karakter olmalıdır.');
      return;
    }
    if (form.startDate && form.targetEndDate && form.targetEndDate < form.startDate) {
      setFormError('Hedef bitiş tarihi başlangıç tarihinden önce olamaz.');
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
        setSuccessMessage(`"${res.project.code}" projesi güncellendi.`);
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
        setSuccessMessage(`"${res.project.code}" araştırma projesi oluşturuldu.`);
        await onProjectSaved(res.project, true);
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Proje kaydedilirken bir hata oluştu.'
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
          <h3>Erişim Yetkiniz Olan Araştırma Projeleri ({projects.length})</h3>
          <p className="section-subtitle">
            Yalnızca aktif laboratuvarınızda görmeye yetkili olduğunuz projeler
            listelenmektedir.
          </p>
        </div>

        <div className="filter-bar">
          <input
            type="search"
            placeholder="Proje kodu, başlık veya araştırma alanı ara..."
            value={searchText}
            onChange={(e) => onSearchTextChange(e.target.value)}
            className="search-input"
          />

          <select
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value as ProjectStatus | '')}
            className="status-select"
          >
            <option value="">Tüm Durumlar</option>
            <option value="active">Aktif Yürütülüyor</option>
            <option value="planning">Planlama</option>
            <option value="on_hold">Askıda</option>
            <option value="completed">Tamamlandı</option>
            <option value="archived">Arşivlendi</option>
          </select>

          {canManageProjects && (
            <button
              type="button"
              className="primary-btn"
              data-testid="new-project-btn"
              onClick={openCreateDrawer}
            >
              + Yeni Proje
            </button>
          )}
        </div>
      </div>

      {successMessage && (
        <div className="success-banner" role="status" style={{ marginBottom: '0.85rem' }}>
          <span>{successMessage}</span>
          <button
            type="button"
            className="banner-close-btn"
            aria-label="Bildirimi kapat"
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
        <div className="empty-state">Projeler yükleniyor...</div>
      ) : projects.length === 0 ? (
        <div className="empty-state empty-state-cta" data-testid="projects-empty-state">
          <p className="empty-state-message">
            {hasActiveFilter
              ? 'Seçilen filtreye uygun araştırma projesi bulunamadı.'
              : 'Bu laboratuvar bağlamında henüz kayıtlı bir araştırma projesi bulunmuyor.'}
          </p>
          <div className="ui-action-row" style={{ justifyContent: 'center', marginTop: '0.85rem' }}>
            {hasActiveFilter && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  onSearchTextChange('');
                  onStatusFilterChange('');
                }}
              >
                Filtreleri Temizle
              </button>
            )}
            {canManageProjects && (
              <button
                type="button"
                className="primary-btn"
                data-testid="empty-create-project-btn"
                onClick={openCreateDrawer}
              >
                + İlk Araştırma Projesini Oluştur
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
                    {STATUS_LABELS[project.status]}
                  </span>
                  <span className={`badge access-${project.accessLevel}`}>
                    {project.accessLevel === 'restricted'
                      ? 'Kısıtlı Proje Ekibi'
                      : 'Laboratuvar Geneli'}
                  </span>
                </div>
              </div>

              <h4 className="project-title">{project.title}</h4>
              {project.summary && (
                <p className="project-summary">{project.summary}</p>
              )}

              <dl className="project-meta-grid">
                <div>
                  <dt>Hedef Tür / Konu</dt>
                  <dd>{project.cropSpecies ?? 'Belirtilmedi'}</dd>
                </div>
                <div>
                  <dt>Araştırma Alanı</dt>
                  <dd>{project.researchArea}</dd>
                </div>
                <div>
                  <dt>Proje Yürütücüsü (PI)</dt>
                  <dd>{project.leadResearcher.fullName}</dd>
                </div>
                <div>
                  <dt>Takvim</dt>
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
                  Proje Deneylerini Görüntüle →
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => onViewProjectSamples(project.id)}
                >
                  Proje Numunelerini Görüntüle →
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  aria-expanded={expandedDisciplinesProjectId === project.id}
                  onClick={() => onToggleDisciplines(project.id)}
                >
                  {expandedDisciplinesProjectId === project.id
                    ? 'Disiplinleri Gizle'
                    : 'Disiplinler'}
                </button>
                {canManageProjects && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => openEditDrawer(project)}
                  >
                    Düzenle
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
        title={editingProject ? 'Araştırma Projesini Düzenle' : 'Yeni Araştırma Projesi'}
        subtitle={
          editingProject
            ? `${editingProject.code} • ${session.activeLab.name}`
            : `Aktif Laboratuvar: ${session.activeLab.name} (${session.activeLab.code})`
        }
        footer={
          <>
            <button
              type="button"
              className="secondary-btn"
              disabled={submitting}
              onClick={closeDrawer}
            >
              İptal
            </button>
            <button
              type="submit"
              form={formId}
              className="primary-btn"
              data-testid="project-submit-btn"
              disabled={submitting}
            >
              {submitting
                ? 'Kaydediliyor...'
                : editingProject
                  ? 'Değişiklikleri Kaydet'
                  : 'Projeyi Oluştur'}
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
            <label htmlFor={`${formId}-code`}>Proje Kodu *</label>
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
              placeholder="Örn: PRJ-2026-WHEAT-01"
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-status`}>Proje Durumu *</label>
            <select
              id={`${formId}-status`}
              data-testid="project-status-select"
              value={form.status}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, status: e.target.value as ProjectStatus }))
              }
            >
              <option value="planning">Planlama</option>
              <option value="active">Aktif Yürütülüyor</option>
              <option value="on_hold">Askıda</option>
              <option value="completed">Tamamlandı</option>
              <option value="archived">Arşivlendi</option>
            </select>
          </div>

          <div className="field-group ui-detail-span-full">
            <label htmlFor={`${formId}-title`}>Proje Adı *</label>
            <input
              id={`${formId}-title`}
              data-testid="project-title-input"
              type="text"
              required
              minLength={3}
              maxLength={240}
              value={form.title}
              onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Örn: Kuraklığa Dayanıklı Buğday Hattı Geliştirme"
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-area`}>Araştırma Alanı *</label>
            <input
              id={`${formId}-area`}
              data-testid="project-research-area-input"
              type="text"
              required
              minLength={2}
              maxLength={200}
              value={form.researchArea}
              onChange={(e) => setForm((prev) => ({ ...prev, researchArea: e.target.value }))}
              placeholder="Örn: Bitki Biyoteknolojisi"
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-crop`}>Hedef Tür / Konu</label>
            <input
              id={`${formId}-crop`}
              data-testid="project-crop-input"
              type="text"
              maxLength={200}
              value={form.cropSpecies}
              onChange={(e) => setForm((prev) => ({ ...prev, cropSpecies: e.target.value }))}
              placeholder="Örn: Triticum aestivum"
            />
          </div>

          <div className="field-group ui-detail-span-full">
            <label htmlFor={`${formId}-access`}>Erişim / Görünürlük Düzeyi *</label>
            <select
              id={`${formId}-access`}
              data-testid="project-access-select"
              value={form.accessLevel}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, accessLevel: e.target.value as ProjectAccessLevel }))
              }
            >
              <option value="lab_members">
                Laboratuvar Geneli — Aktif laboratuvar üyeleri görüntüleyebilir
              </option>
              <option value="restricted">
                Kısıtlı Proje Ekibi — Yalnızca atanan proje üyeleri ve yöneticiler
              </option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-start`}>Başlangıç Tarihi</label>
            <input
              id={`${formId}-start`}
              data-testid="project-start-date-input"
              type="date"
              value={form.startDate}
              onChange={(e) => setForm((prev) => ({ ...prev, startDate: e.target.value }))}
            />
          </div>

          <div className="field-group">
            <label htmlFor={`${formId}-end`}>Hedef Bitiş Tarihi</label>
            <input
              id={`${formId}-end`}
              data-testid="project-end-date-input"
              type="date"
              value={form.targetEndDate}
              onChange={(e) => setForm((prev) => ({ ...prev, targetEndDate: e.target.value }))}
            />
          </div>

          <div className="field-group ui-detail-span-full">
            <label htmlFor={`${formId}-summary`}>Açıklama / Proje Özeti</label>
            <textarea
              id={`${formId}-summary`}
              data-testid="project-summary-input"
              rows={3}
              maxLength={4000}
              value={form.summary}
              onChange={(e) => setForm((prev) => ({ ...prev, summary: e.target.value }))}
              placeholder="Araştırma hedefleri, kapsam ve temel metodoloji özeti..."
            />
          </div>
        </form>
      </Drawer>
    </section>
  );
};
