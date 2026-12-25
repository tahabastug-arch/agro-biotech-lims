import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  createActivityApi,
  fetchActivitiesApi,
  fetchActivityMembersApi,
  grantActivityMemberApi,
  revokeActivityMemberApi,
  updateActivityApi,
} from '../api/client.js';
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
}

const ACTIVITY_STATUS_LABELS: Record<ActivityStatus, string> = {
  planned: 'Planlandı',
  active: 'Aktif',
  on_hold: 'Askıda',
  completed: 'Tamamlandı',
  archived: 'Arşivlendi',
  cancelled: 'İptal Edildi',
};

const ACTIVITY_ROLE_LABELS: Record<ActivityMemberRole, string> = {
  activity_lead: 'Aktivite Sorumlusu (Lead)',
  contributor: 'Katkıcı',
  viewer: 'Gözlemci',
};

export const ActivitiesSection: React.FC<ActivitiesSectionProps> = ({
  projects,
  activeLabDisciplines,
  canCreate,
}) => {
  const [activities, setActivities] = useState<LaboratoryActivityItem[]>([]);
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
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
        err instanceof Error ? err.message : 'Laboratuvar aktiviteleri yüklenirken hata oluştu.'
      );
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [scopeFilter]);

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
          err instanceof Error ? err.message : 'Aktivite üyeleri yüklenirken hata oluştu.'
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
        err instanceof Error ? err.message : 'Aktivite oluşturulurken hata oluştu.'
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
        err instanceof Error ? err.message : 'Aktivite güncellenirken hata oluştu.'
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
        err instanceof Error ? err.message : 'Üye eklenirken hata oluştu.'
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
        err instanceof Error ? err.message : 'Üye çıkarılırken hata oluştu.'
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

  return (
    <section className="projects-section" data-testid="activities-section">
      <div className="section-header">
        <div>
          <h3>Laboratuvar Aktiviteleri ({activities.length})</h3>
          <p className="section-subtitle">
            Projeye bağlı veya projesiz (laboratuvara özel) aktiviteleri görüntüleyin, düzenleyin,
            üyelik ve çoklu disiplin atamalarını yönetin.
          </p>
        </div>

        <div className="ui-action-row">
          <select
            className="ui-select"
            aria-label="Aktivite Kapsam Filtresi"
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value)}
          >
            <option value="all">Tüm Aktiviteler</option>
            <option value="standalone">Projesiz (Laboratuvara Özel)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                Proje: {p.code} — {p.title}
              </option>
            ))}
          </select>

          {canCreate && (
            <button
              type="button"
              className="primary-btn"
              onClick={() => setShowCreateForm((prev) => !prev)}
            >
              {showCreateForm ? 'Formu Kapat' : '+ Yeni Aktivite'}
            </button>
          )}
        </div>
      </div>

      {showCreateForm && canCreate && (
        <form
          className="card"
          onSubmit={(e) => void handleCreateSubmit(e)}
          style={{ display: 'grid', gap: '0.75rem', marginBottom: '1rem' }}
        >
          <h4>Yeni Laboratuvar Aktivitesi</h4>
          {createError && (
            <div className="error-banner" role="alert">
              {createError}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem' }}>
            <label>
              <span>Bağlı Proje (Opsiyonel)</span>
              <select value={formProjectId} onChange={(e) => setFormProjectId(e.target.value)}>
                <option value="">Projesiz (Laboratuvara Özel)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Aktivite Kodu *</span>
              <input
                type="text"
                required
                value={formCode}
                onChange={(e) => setFormCode(e.target.value)}
                placeholder="ACT-001"
              />
            </label>
            <label>
              <span>Başlık *</span>
              <input
                type="text"
                required
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="Örn. Çoklu Disiplin LC-MS Analizi"
              />
            </label>
            <label>
              <span>Aktivite Türü *</span>
              <input
                type="text"
                required
                value={formType}
                onChange={(e) => setFormType(e.target.value)}
                placeholder="laboratory_work"
              />
            </label>
            <label>
              <span>Erişim Düzeyi</span>
              <select
                value={formAccessLevel}
                onChange={(e) => setFormAccessLevel(e.target.value as 'lab' | 'restricted')}
              >
                <option value="lab">Laboratuvar Geneli (lab)</option>
                <option value="restricted">Kısıtlı (restricted)</option>
              </select>
            </label>
          </div>
          <label>
            <span>Açıklama</span>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
            />
          </label>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button type="button" className="secondary-btn" onClick={() => setShowCreateForm(false)}>
              İptal
            </button>
            <button type="submit" className="primary-btn" disabled={creating}>
              {creating ? 'Oluşturuluyor...' : 'Aktiviteyi Oluştur'}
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
        <div className="empty-state">Laboratuvar aktiviteleri yükleniyor...</div>
      ) : activities.length === 0 ? (
        <div className="empty-state">
          Seçili filtre için laboratuvar aktivitesi bulunamadı.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 1fr) minmax(320px, 1.4fr)', gap: '1rem', alignItems: 'start' }}>
          <div className="projects-grid" style={{ gridTemplateColumns: '1fr' }}>
            {activities.map((activity) => {
              const isSelected = activity.id === selectedActivity?.id;
              return (
                <article
                  key={activity.id}
                  className="project-card"
                  style={{
                    borderColor: isSelected ? 'var(--accent)' : undefined,
                  }}
                >
                  <div className="project-card-header">
                    <span className="project-code">{activity.activityCode}</span>
                    <span className={`badge status-${activity.status}`}>{activity.status}</span>
                  </div>
                  <h4>{activity.title}</h4>
                  <dl className="project-meta">
                    <div>
                      <dt>Kapsam</dt>
                      <dd>
                        {activity.projectTitle
                          ? `${activity.projectCode ?? ''} — ${activity.projectTitle}`
                          : 'Projesiz (Laboratuvara Özel)'}
                      </dd>
                    </div>
                    <div>
                      <dt>Ana Disiplin</dt>
                      <dd>{activity.disciplineKey ?? 'Atanmadı'}</dd>
                    </div>
                  </dl>
                  <div className="project-card-footer">
                    <button
                      type="button"
                      className={isSelected ? 'primary-btn' : 'secondary-btn'}
                      onClick={() => setSelectedActivityId(activity.id)}
                    >
                      {isSelected ? 'Seçili Aktivite' : 'Detay ve Disiplinler'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {selectedActivity && (
            <div className="card" data-testid={`activity-detail-${selectedActivity.id}`} style={{ display: 'grid', gap: '0.85rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <span className="project-code">{selectedActivity.activityCode}</span>
                  <h4 style={{ margin: '0.25rem 0 0' }}>{selectedActivity.title}</h4>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span className={`badge status-${selectedActivity.status}`}>
                    {selectedActivity.status}
                  </span>
                  {canEditSelected && !editing && (
                    <button type="button" className="secondary-btn" onClick={openEditForm}>
                      Aktiviteyi Düzenle
                    </button>
                  )}
                </div>
              </div>

              {editing ? (
                <form
                  data-testid="activity-edit-form"
                  onSubmit={(e) => void handleEditSubmit(e)}
                  className="ui-subcard"
                >
                  <strong>Aktivite Bilgilerini Düzenle</strong>
                  {editError && (
                    <div className="error-banner" role="alert">
                      {editError}
                    </div>
                  )}
                  <label>
                    <span>Başlık *</span>
                    <input
                      type="text"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.5rem' }}>
                    <label>
                      <span>Aktivite Türü *</span>
                      <input
                        type="text"
                        required
                        value={editType}
                        onChange={(e) => setEditType(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>Durum</span>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as ActivityStatus)}
                      >
                        {(Object.keys(ACTIVITY_STATUS_LABELS) as ActivityStatus[]).map((st) => (
                          <option key={st} value={st}>
                            {ACTIVITY_STATUS_LABELS[st]} ({st})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Erişim Düzeyi</span>
                      <select
                        value={editAccessLevel}
                        disabled={selectedActivity.canManageAccess === false}
                        onChange={(e) =>
                          setEditAccessLevel(e.target.value as 'lab' | 'restricted')
                        }
                      >
                        <option value="lab">Laboratuvar Geneli (lab)</option>
                        <option value="restricted">Kısıtlı (restricted)</option>
                      </select>
                    </label>
                  </div>
                  {membersData?.canManageMembers && membersData.availableLabMembers.length > 0 && (
                    <label>
                      <span>Sorumlu Kullanıcı</span>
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
                    <span>Açıklama</span>
                    <textarea
                      rows={2}
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                    />
                  </label>
                  <small style={{ opacity: 0.75 }}>
                    Not: Aktivite kodu ve proje bağlantısı çocuk kayıtların kapsam bütünlüğü için
                    sonradan değiştirilemez.
                  </small>
                  <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={savingEdit}
                      onClick={() => {
                        setEditing(false);
                        setEditError(null);
                      }}
                    >
                      İptal
                    </button>
                    <button type="submit" className="primary-btn" disabled={savingEdit}>
                      {savingEdit ? 'Kaydediliyor...' : 'Değişiklikleri Kaydet'}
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
                      <dt>Proje Bağlamı</dt>
                      <dd>
                        {selectedActivity.projectTitle
                          ? `${selectedActivity.projectCode ?? ''} — ${selectedActivity.projectTitle}`
                          : 'Projesiz (Laboratuvara Özel)'}
                      </dd>
                    </div>
                    <div>
                      <dt>Tür / Erişim</dt>
                      <dd>
                        <code>{selectedActivity.activityType}</code> •{' '}
                        <code>{selectedActivity.accessLevel}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Sorumlu Kullanıcı</dt>
                      <dd>{selectedActivity.responsibleUserName}</dd>
                    </div>
                    <div>
                      <dt>Ana Disiplin</dt>
                      <dd>{selectedActivity.disciplineKey ?? 'Atanmadı'}</dd>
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
                className="card"
                data-testid={`activity-members-${selectedActivity.id}`}
                style={{ display: 'grid', gap: '0.6rem', padding: '0.75rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <strong>Aktivite Üyeleri</strong>
                  {membersData && (
                    <small style={{ opacity: 0.75 }}>
                      {membersData.members.length} üye ({membersData.activeLeadCount} aktif lead)
                    </small>
                  )}
                </div>

                {membersError && (
                  <div className="error-banner" role="alert">
                    {membersError}
                  </div>
                )}

                {loadingMembers ? (
                  <div className="empty-state">Aktivite üyeleri yükleniyor...</div>
                ) : !membersData || membersData.members.length === 0 ? (
                  <div className="empty-state">Aktif aktivite üyesi bulunamadı.</div>
                ) : (
                  <div style={{ display: 'grid', gap: '0.45rem' }}>
                    {membersData.members.map((member) => {
                      const isLastActiveLead =
                        member.role === 'activity_lead' && membersData.activeLeadCount <= 1;

                      return (
                        <div
                          key={member.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.5rem',
                            flexWrap: 'wrap',
                            padding: '0.35rem 0.5rem',
                            borderRadius: '6px',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          <div>
                            <strong>{member.fullName}</strong>{' '}
                            <small style={{ opacity: 0.75 }}>({member.email})</small>
                            <div style={{ fontSize: '0.85em', opacity: 0.85 }}>
                              <code>{ACTIVITY_ROLE_LABELS[member.role]}</code>
                              {!member.labMemberActive && (
                                <span className="text-danger eln-inline-badge">
                                  (Lab üyeliği pasif)
                                </span>
                              )}
                            </div>
                          </div>

                          {membersData.canManageMembers && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                              {isLastActiveLead && (
                                <small style={{ opacity: 0.75 }}>
                                  Son aktif activity_lead çıkarılamaz
                                </small>
                              )}
                              <button
                                type="button"
                                className="secondary-btn"
                                disabled={savingMember || isLastActiveLead}
                                title={
                                  isLastActiveLead
                                    ? 'Son aktif activity_lead çıkarılamaz'
                                    : 'Üyeliği sonlandır'
                                }
                                onClick={() => void handleRevokeMember(member.userId)}
                              >
                                Çıkar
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
                    style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.25rem' }}
                  >
                    <select
                      aria-label="Eklenecek Laboratuvar Üyesi"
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
                      aria-label="Aktivite Rolü"
                      value={newMemberRole}
                      disabled={savingMember}
                      onChange={(e) => setNewMemberRole(e.target.value as ActivityMemberRole)}
                    >
                      <option value="activity_lead">Aktivite Sorumlusu (activity_lead)</option>
                      <option value="contributor">Katkıcı (contributor)</option>
                      <option value="viewer">Gözlemci (viewer)</option>
                    </select>
                    <button
                      type="submit"
                      className="primary-btn"
                      disabled={savingMember || !newMemberUserId}
                    >
                      {savingMember ? 'Ekleniyor...' : 'Üye Ekle / Güncelle'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
