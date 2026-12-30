import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  createActivityApi,
  deleteActivityApi,
  fetchActivitiesApi,
  fetchActivityMembersApi,
  grantActivityMemberApi,
  revokeActivityMemberApi,
  updateActivityApi,
} from '../api/client.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';
import type {
  ActivityMemberRole,
  ActivityMembersResponse,
  ActivityStatus,
  AssignedDisciplineItem,
  LabDisciplineItem,
  LaboratoryActivityItem,
  ProjectSummaryItem,
} from '../types/api.js';
import { DisciplineAssignmentPanel } from './DisciplineAssignmentPanel.js';

export interface ActivitiesSectionProps {
  projects: ProjectSummaryItem[];
  activeLabDisciplines: LabDisciplineItem[];
  canCreate: boolean;
  isAdmin?: boolean;
}

const ACTIVITY_STATUS_KEYS: Record<ActivityStatus, TranslationKey> = {
  planned: 'activities.status.planned',
  active: 'activities.status.active',
  on_hold: 'activities.status.on_hold',
  completed: 'activities.status.completed',
  archived: 'activities.status.archived',
  cancelled: 'activities.status.cancelled',
};

const ACTIVITY_ROLE_KEYS: Record<ActivityMemberRole, TranslationKey> = {
  activity_lead: 'activities.role.activity_lead',
  contributor: 'activities.role.contributor',
  viewer: 'activities.role.viewer',
};

export const ActivitiesSection: React.FC<ActivitiesSectionProps> = ({
  projects,
  activeLabDisciplines,
  canCreate,
  isAdmin = false,
}) => {
  const { t } = useI18n();
  const [activities, setActivities] = useState<LaboratoryActivityItem[]>([]);
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LaboratoryActivityItem | null>(null);
  const [reopening, setReopening] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<'all' | 'standalone' | string>('all');

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [formProjectId, setFormProjectId] = useState<string>('');
  const [formCode, setFormCode] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formType, setFormType] = useState('laboratory_work');
  const [formAccessLevel, setFormAccessLevel] = useState<'lab' | 'restricted'>('lab');
  const [formDescription, setFormDescription] = useState('');

  // Edit form state
  const [editing, setEditing] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editType, setEditType] = useState('');
  const [editStatus, setEditStatus] = useState<ActivityStatus>('planned');
  const [editAccessLevel, setEditAccessLevel] = useState<'lab' | 'restricted'>('lab');
  const [editResponsibleUserId, setEditResponsibleUserId] = useState('');
  const [editDescription, setEditDescription] = useState('');

  // Members state
  const [membersData, setMembersData] = useState<ActivityMembersResponse | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [savingMember, setSavingMember] = useState(false);
  const [newMemberUserId, setNewMemberUserId] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<ActivityMemberRole>('contributor');

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const editSeqRef = useRef(0);
  const membersLoadSeqRef = useRef(0);
  const membersMutateSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadActivities = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const filters =
        scopeFilter === 'all'
          ? undefined
          : scopeFilter === 'standalone'
            ? { standaloneOnly: true }
            : { projectId: scopeFilter };
      const res = await fetchActivitiesApi(filters);
      if (!mountedRef.current || seq !== loadSeqRef.current) {
        return;
      }
      setActivities(res.activities);
      setSelectedActivityId((prev) =>
        prev && res.activities.some((a) => a.id === prev)
          ? prev
          : (res.activities[0]?.id ?? null)
      );
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) {
        return;
      }
      setError(
        err instanceof Error ? err.message : t('activities.error.loadFailed')
      );
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [scopeFilter, t]);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities]);

  const selectedActivity =
    activities.find((a) => a.id === selectedActivityId) ?? null;

  // Sync edit form & load members whenever selected activity changes
  useEffect(() => {
    setEditing(false);
    setEditError(null);
    if (!selectedActivity) {
      setMembersData(null);
      return;
    }

    const seq = ++membersLoadSeqRef.current;
    setLoadingMembers(true);
    setMembersError(null);
    void fetchActivityMembersApi(selectedActivity.id)
      .then((res) => {
        if (!mountedRef.current || seq !== membersLoadSeqRef.current) return;
        setMembersData(res);
        setNewMemberUserId(res.availableLabMembers[0]?.userId ?? '');
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== membersLoadSeqRef.current) return;
        setMembersData(null);
        setMembersError(
          err instanceof Error ? err.message : t('activities.error.loadMembersFailed')
        );
      })
      .finally(() => {
        if (mountedRef.current && seq === membersLoadSeqRef.current) {
          setLoadingMembers(false);
        }
      });
  }, [selectedActivity?.id]);

  const openEditForm = () => {
    if (!selectedActivity) return;
    setEditTitle(selectedActivity.title);
    setEditType(selectedActivity.activityType);
    setEditStatus(selectedActivity.status as ActivityStatus);
    setEditAccessLevel(selectedActivity.accessLevel);
    setEditResponsibleUserId(selectedActivity.responsibleUserId);
    setEditDescription(selectedActivity.description ?? '');
    setEditError(null);
    setEditing(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await createActivityApi({
        projectId: formProjectId || null,
        activityCode: formCode.trim(),
        title: formTitle.trim(),
        activityType: formType.trim(),
        accessLevel: formAccessLevel,
        description: formDescription.trim() || null,
      });
      if (!mountedRef.current) return;
      setActivities((prev) => [res.activity, ...prev]);
      setSelectedActivityId(res.activity.id);
      setFormCode('');
      setFormTitle('');
      setFormDescription('');
      setShowCreateForm(false);
    } catch (err) {
      if (!mountedRef.current) return;
      setCreateError(
        err instanceof Error ? err.message : t('activities.error.createFailed')
      );
    } finally {
      if (mountedRef.current) {
        setCreating(false);
      }
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedActivity || savingEdit) return;
    const seq = ++editSeqRef.current;
    setSavingEdit(true);
    setEditError(null);
    try {
      const payload: Parameters<typeof updateActivityApi>[1] = {
        title: editTitle.trim(),
        activityType: editType.trim(),
        status: editStatus,
        description: editDescription.trim() || null,
      };
      if (selectedActivity.canManageAccess) {
        payload.accessLevel = editAccessLevel;
      }
      if (
        (selectedActivity.canManageMembers ?? selectedActivity.canManageDisciplines) &&
        editResponsibleUserId &&
        editResponsibleUserId !== selectedActivity.responsibleUserId
      ) {
        payload.responsibleUserId = editResponsibleUserId;
      }

      const res = await updateActivityApi(selectedActivity.id, payload);
      if (!mountedRef.current || seq !== editSeqRef.current) return;
      setActivities((prev) =>
        prev.map((a) => (a.id === res.activity.id ? res.activity : a))
      );
      setEditing(false);
    } catch (err) {
      if (!mountedRef.current || seq !== editSeqRef.current) return;
      setEditError(
        err instanceof Error ? err.message : t('activities.error.updateFailed')
      );
    } finally {
      if (mountedRef.current && seq === editSeqRef.current) {
        setSavingEdit(false);
      }
    }
  };

  const handleGrantMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedActivity || !newMemberUserId || savingMember) return;
    const seq = ++membersMutateSeqRef.current;
    setSavingMember(true);
    setMembersError(null);
    try {
      const res = await grantActivityMemberApi(selectedActivity.id, {
        userId: newMemberUserId,
        role: newMemberRole,
      });
      if (!mountedRef.current || seq !== membersMutateSeqRef.current) return;
      setMembersData(res);
    } catch (err) {
      if (!mountedRef.current || seq !== membersMutateSeqRef.current) return;
      setMembersError(
        err instanceof Error ? err.message : t('activities.error.grantMemberFailed')
      );
    } finally {
      if (mountedRef.current && seq === membersMutateSeqRef.current) {
        setSavingMember(false);
      }
    }
  };

  const handleRevokeMember = async (userId: string) => {
    if (!selectedActivity || savingMember) return;
    const seq = ++membersMutateSeqRef.current;
    setSavingMember(true);
    setMembersError(null);
    try {
      const res = await revokeActivityMemberApi(selectedActivity.id, userId);
      if (!mountedRef.current || seq !== membersMutateSeqRef.current) return;
      setMembersData(res);
    } catch (err) {
      if (!mountedRef.current || seq !== membersMutateSeqRef.current) return;
      setMembersError(
        err instanceof Error ? err.message : t('activities.error.revokeMemberFailed')
      );
    } finally {
      if (mountedRef.current && seq === membersMutateSeqRef.current) {
        setSavingMember(false);
      }
    }
  };

  const handleActivityDisciplinesUpdated = (
    activityId: string,
    disciplines: AssignedDisciplineItem[]
  ) => {
    const primary = disciplines.find((d) => d.isPrimary)?.disciplineKey ?? null;
    setActivities((prev) =>
      prev.map((item) =>
        item.id === activityId ? { ...item, disciplineKey: primary } : item
      )
    );
  };

  const canEditSelected =
    Boolean(selectedActivity) &&
    selectedActivity!.canEdit !== false &&
    selectedActivity!.status !== 'archived' &&
    selectedActivity!.status !== 'cancelled';

  const getStatusLabel = (status: string): string =>
    status in ACTIVITY_STATUS_KEYS
      ? t(ACTIVITY_STATUS_KEYS[status as ActivityStatus])
      : status;

  return (
    <section className="module-section projects-section activities-section" data-testid="activities-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('activities.heading', { count: activities.length })}</h2>
          <p className="section-subtitle">
            {t('activities.subtitle')}
          </p>
        </div>

        <div className="section-actions">
          <select
            className="ui-select"
            aria-label={t('activities.filter.scopeAria')}
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value)}
          >
            <option value="all">{t('activities.filter.all')}</option>
            <option value="standalone">{t('activities.scope.standalone')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {t('activities.filter.projectOption', { code: p.code, title: p.title })}
              </option>
            ))}
          </select>

          {canCreate && (
            <button
              type="button"
              className="primary-btn"
              onClick={() => setShowCreateForm((prev) => !prev)}
            >
              {showCreateForm ? t('activities.actions.closeForm') : t('activities.actions.newActivity')}
            </button>
          )}
        </div>
      </div>

      {showCreateForm && canCreate && (
        <form
          className="panel activities-create-form"
          onSubmit={(e) => void handleCreateSubmit(e)}
        >
          <h3 className="activities-card-title">{t('activities.createForm.title')}</h3>
          {createError && (
            <div className="error-banner" role="alert">
              {createError}
            </div>
          )}
          <div className="activities-form-grid">
            <label>
              <span>{t('activities.form.linkedProject')}</span>
              <select value={formProjectId} onChange={(e) => setFormProjectId(e.target.value)}>
                <option value="">{t('activities.scope.standalone')}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('activities.form.code')}</span>
              <input
                type="text"
                required
                value={formCode}
                onChange={(e) => setFormCode(e.target.value)}
                placeholder={t('activities.form.codePlaceholder')}
              />
            </label>
            <label>
              <span>{t('activities.form.title')}</span>
              <input
                type="text"
                required
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder={t('activities.form.titlePlaceholder')}
              />
            </label>
            <label>
              <span>{t('activities.form.type')}</span>
              <input
                type="text"
                required
                value={formType}
                onChange={(e) => setFormType(e.target.value)}
                placeholder={t('activities.form.typePlaceholder')}
              />
            </label>
            <label>
              <span>{t('activities.form.accessLevel')}</span>
              <select
                value={formAccessLevel}
                onChange={(e) => setFormAccessLevel(e.target.value as 'lab' | 'restricted')}
              >
                <option value="lab">{t('activities.accessLevel.lab')}</option>
                <option value="restricted">{t('activities.accessLevel.restricted')}</option>
              </select>
            </label>
          </div>
          <label>
            <span>{t('activities.form.description')}</span>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
            />
          </label>
          <div className="activities-form-actions">
            <button type="button" className="secondary-btn" onClick={() => setShowCreateForm(false)}>
              {t('activities.actions.cancel')}
            </button>
            <button type="submit" className="primary-btn" disabled={creating}>
              {creating ? t('activities.actions.creating') : t('activities.actions.createSubmit')}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="empty-state">{t('activities.loading')}</div>
      ) : activities.length === 0 ? (
        <div className="empty-state">
          {t('activities.empty')}
        </div>
      ) : (
        <div className="activities-split">
          <div className="activities-list">
            {activities.map((activity) => {
              const isSelected = activity.id === selectedActivity?.id;
              return (
                <article
                  key={activity.id}
                  className={`project-card activities-item-card${isSelected ? ' activities-item-card-selected' : ''}`}
                >
                  <div className="project-card-header">
                    <span className="project-code mono-code">{activity.activityCode}</span>
                    <span className={`badge status-${activity.status}`}>
                      {getStatusLabel(activity.status)}
                    </span>
                  </div>
                  <h4>{activity.title}</h4>
                  <dl className="project-meta">
                    <div>
                      <dt>{t('activities.card.scope')}</dt>
                      <dd>
                        {activity.projectTitle
                          ? `${activity.projectCode ?? ''} — ${activity.projectTitle}`
                          : t('activities.scope.standalone')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('activities.card.primaryDiscipline')}</dt>
                      <dd>{activity.disciplineKey ?? t('activities.unassigned')}</dd>
                    </div>
                  </dl>
                  <div className="project-card-footer">
                    <button
                      type="button"
                      className={isSelected ? 'primary-btn' : 'secondary-btn'}
                      onClick={() => setSelectedActivityId(activity.id)}
                    >
                      {isSelected ? t('activities.card.selected') : t('activities.card.viewDetails')}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {selectedActivity && (
            <div className="panel activities-detail-panel" data-testid={`activity-detail-${selectedActivity.id}`}>
              <div className="activities-detail-header">
                <div>
                  <span className="project-code mono-code">{selectedActivity.activityCode}</span>
                  <h3 className="activities-detail-title">{selectedActivity.title}</h3>
                </div>
                <div className="activities-detail-actions">
                  <span className={`badge status-${selectedActivity.status}`}>
                    {getStatusLabel(selectedActivity.status)}
                  </span>
                  {canEditSelected && !editing && (
                    <button
                      type="button"
                      className="secondary-btn"
                      data-testid="activity-edit-btn"
                      onClick={openEditForm}
                    >
                      {t('activities.actions.edit')}
                    </button>
                  )}
                  {isAdmin &&
                    (selectedActivity.status === 'archived' ||
                      selectedActivity.status === 'cancelled') && (
                      <button
                        type="button"
                        className="secondary-btn"
                        data-testid="activity-reopen-btn"
                        disabled={reopening}
                        onClick={async () => {
                          setReopening(true);
                          setError(null);
                          try {
                            await updateActivityApi(selectedActivity.id, { status: 'active' });
                            await loadActivities();
                          } catch (err) {
                            setError(
                              err instanceof Error ? err.message : t('api.error.requestFailed')
                            );
                          } finally {
                            setReopening(false);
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
                      data-testid="activity-delete-btn"
                      onClick={() => setDeleteTarget(selectedActivity)}
                    >
                      {t('adminCrud.actions.delete')}
                    </button>
                  )}
                </div>
              </div>

              {editing ? (
                <form
                  data-testid="activity-edit-form"
                  onSubmit={(e) => void handleEditSubmit(e)}
                  className="ui-subcard activities-edit-form"
                >
                  <strong>{t('activities.editForm.title')}</strong>
                  {editError && (
                    <div className="error-banner" role="alert">
                      {editError}
                    </div>
                  )}
                  <label>
                    <span>{t('activities.form.title')}</span>
                    <input
                      type="text"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                  </label>
                  <div className="activities-edit-grid">
                    <label>
                      <span>{t('activities.form.type')}</span>
                      <input
                        type="text"
                        required
                        value={editType}
                        onChange={(e) => setEditType(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>{t('activities.form.status')}</span>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as ActivityStatus)}
                      >
                        {(Object.keys(ACTIVITY_STATUS_KEYS) as ActivityStatus[]).map((st) => (
                          <option key={st} value={st}>
                            {t(ACTIVITY_STATUS_KEYS[st])} ({st})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>{t('activities.form.accessLevel')}</span>
                      <select
                        value={editAccessLevel}
                        disabled={selectedActivity.canManageAccess === false}
                        onChange={(e) =>
                          setEditAccessLevel(e.target.value as 'lab' | 'restricted')
                        }
                      >
                        <option value="lab">{t('activities.accessLevel.lab')}</option>
                        <option value="restricted">{t('activities.accessLevel.restricted')}</option>
                      </select>
                    </label>
                  </div>
                  {membersData?.canManageMembers && membersData.availableLabMembers.length > 0 && (
                    <label>
                      <span>{t('activities.form.responsibleUser')}</span>
                      <select
                        value={editResponsibleUserId}
                        onChange={(e) => setEditResponsibleUserId(e.target.value)}
                      >
                        {membersData.availableLabMembers.map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.fullName} ({m.email})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    <span>{t('activities.form.description')}</span>
                    <textarea
                      rows={2}
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                    />
                  </label>
                  <small className="activities-muted-note">
                    {t('activities.editForm.immutableNote')}
                  </small>
                  <div className="activities-form-actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={savingEdit}
                      onClick={() => {
                        setEditing(false);
                        setEditError(null);
                      }}
                    >
                      {t('activities.actions.cancel')}
                    </button>
                    <button type="submit" className="primary-btn" disabled={savingEdit}>
                      {savingEdit ? t('activities.actions.saving') : t('activities.actions.saveChanges')}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {selectedActivity.description && (
                    <p className="project-desc">{selectedActivity.description}</p>
                  )}
                  <dl className="project-meta">
                    <div>
                      <dt>{t('activities.detail.projectContext')}</dt>
                      <dd>
                        {selectedActivity.projectTitle
                          ? `${selectedActivity.projectCode ?? ''} — ${selectedActivity.projectTitle}`
                          : t('activities.scope.standalone')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('activities.detail.typeAndAccess')}</dt>
                      <dd>
                        <code className="mono-code">{selectedActivity.activityType}</code> •{' '}
                        <code className="mono-code">{selectedActivity.accessLevel}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>{t('activities.form.responsibleUser')}</dt>
                      <dd>{selectedActivity.responsibleUserName}</dd>
                    </div>
                    <div>
                      <dt>{t('activities.card.primaryDiscipline')}</dt>
                      <dd>{selectedActivity.disciplineKey ?? t('activities.unassigned')}</dd>
                    </div>
                  </dl>
                </>
              )}

              <DisciplineAssignmentPanel
                entityType="activity"
                entityId={selectedActivity.id}
                entityLabel={selectedActivity.title}
                activeLabDisciplines={activeLabDisciplines}
                canEdit={selectedActivity.canManageDisciplines}
                onUpdated={(discs) =>
                  handleActivityDisciplinesUpdated(selectedActivity.id, discs)
                }
              />

              <div
                className="panel panel-compact activities-members-card"
                data-testid={`activity-members-${selectedActivity.id}`}
              >
                <div className="activities-members-header">
                  <strong>{t('activities.members.title')}</strong>
                  {membersData && (
                    <small className="activities-muted-note">
                      {t('activities.members.summary', {
                        memberCount: membersData.members.length,
                        leadCount: membersData.activeLeadCount,
                      })}
                    </small>
                  )}
                </div>

                {membersError && (
                  <div className="error-banner" role="alert">
                    {membersError}
                  </div>
                )}

                {loadingMembers ? (
                  <div className="empty-state">{t('activities.members.loading')}</div>
                ) : !membersData || membersData.members.length === 0 ? (
                  <div className="empty-state">{t('activities.members.empty')}</div>
                ) : (
                  <div className="activities-members-list">
                    {membersData.members.map((member) => {
                      const isLastActiveLead =
                        member.role === 'activity_lead' && membersData.activeLeadCount <= 1;

                      return (
                        <div key={member.id} className="activities-member-row">
                          <div>
                            <strong>{member.fullName}</strong>{' '}
                            <small className="activities-muted-note">({member.email})</small>
                            <div className="activities-member-role">
                              <code className="mono-code">{t(ACTIVITY_ROLE_KEYS[member.role])}</code>
                              {!member.labMemberActive && (
                                <span className="text-danger eln-inline-badge">
                                  {t('activities.members.inactiveLabMembership')}
                                </span>
                              )}
                            </div>
                          </div>

                          {membersData.canManageMembers && (
                            <div className="activities-member-actions">
                              {isLastActiveLead && (
                                <small className="activities-muted-note">
                                  {t('activities.members.lastLeadWarning')}
                                </small>
                              )}
                              <button
                                type="button"
                                className="secondary-btn"
                                disabled={savingMember || isLastActiveLead}
                                title={
                                  isLastActiveLead
                                    ? t('activities.members.lastLeadWarning')
                                    : t('activities.members.revokeTitle')
                                }
                                onClick={() => void handleRevokeMember(member.userId)}
                              >
                                {t('activities.members.removeBtn')}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {membersData?.canManageMembers && (
                  <form
                    onSubmit={(e) => void handleGrantMember(e)}
                    className="activities-add-member-form"
                  >
                    <select
                      aria-label={t('activities.members.selectUserAria')}
                      value={newMemberUserId}
                      disabled={savingMember || membersData.availableLabMembers.length === 0}
                      onChange={(e) => setNewMemberUserId(e.target.value)}
                    >
                      {membersData.availableLabMembers.map((u) => (
                        <option key={u.userId} value={u.userId}>
                          {u.fullName} ({u.labRole})
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={t('activities.members.selectRoleAria')}
                      value={newMemberRole}
                      disabled={savingMember}
                      onChange={(e) => setNewMemberRole(e.target.value as ActivityMemberRole)}
                    >
                      <option value="activity_lead">{t('activities.roleOption.activity_lead')}</option>
                      <option value="contributor">{t('activities.roleOption.contributor')}</option>
                      <option value="viewer">{t('activities.roleOption.viewer')}</option>
                    </select>
                    <button
                      type="submit"
                      className="primary-btn"
                      disabled={savingMember || !newMemberUserId}
                    >
                      {savingMember ? t('activities.members.adding') : t('activities.members.addOrUpdateBtn')}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <AdminDeleteConfirmDrawer
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        itemLabel={deleteTarget ? `${deleteTarget.activityCode} — ${deleteTarget.title}` : ''}
        testIdPrefix="activity"
        onConfirmDelete={async (force) => {
          if (!deleteTarget) return;
          const target = deleteTarget;
          await deleteActivityApi(target.id, { force });
          if (selectedActivityId === target.id) {
            setSelectedActivityId(null);
          }
          await loadActivities();
        }}
        onArchiveInstead={
          deleteTarget && deleteTarget.status !== 'archived'
            ? async () => {
                await updateActivityApi(deleteTarget.id, { status: 'archived' });
                await loadActivities();
              }
            : undefined
        }
      />
    </section>
  );
};
