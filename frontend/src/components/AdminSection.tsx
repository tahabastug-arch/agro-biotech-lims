import React, { useCallback, useEffect, useState } from 'react';
import {
  acceptAdminInvitationApi,
  createAdminInvitationApi,
  createAdminLabApi,
  createAdminUserApi,
  downloadAdminAuditLogsCsvApi,
  fetchAdminAuditLogsApi,
  fetchAdminCapabilitiesApi,
  fetchAdminInvitationsApi,
  fetchAdminLabsApi,
  fetchAdminMembershipHistoryApi,
  fetchAdminMembershipsApi,
  fetchAdminNotificationsApi,
  fetchAdminOverviewApi,
  fetchAdminProjectAccessApi,
  fetchAdminRolesApi,
  fetchAdminSessionsApi,
  fetchAdminSettingsApi,
  fetchAdminUserDetailApi,
  fetchAdminUsersApi,
  grantAdminProjectAccessApi,
  markAdminNotificationReadApi,
  revokeAdminInvitationApi,
  revokeAdminProjectAccessApi,
  revokeAdminSessionApi,
  revokeAdminUserSessionsApi,
  setAdminUserStatusApi,
  updateAdminLabApi,
  updateAdminRolePermissionApi,
  updateAdminSystemSettingApi,
  upsertAdminLabSettingApi,
  upsertAdminMembershipApi,
} from '../api/client.js';
import type {
  AdminAuditLogItem,
  AdminCapabilities,
  AdminInvitationItem,
  AdminLabItem,
  AdminLabMembershipItem,
  AdminNotificationItem,
  AdminOverviewSummary,
  AdminProjectAccessItem,
  AdminSessionItem,
  AdminUserDetail,
  AdminUserItem,
  LabRole,
  LabSettingItem,
  MembershipHistoryItem,
  ProjectAccessHistoryItem,
  ProjectSummaryItem,
  RolePermissionEntry,
  SystemSettingItem,
} from '../types/api.js';

import { FieldDefinitionsPanel } from './FieldDefinitionsPanel.js';
import { ModuleManagementPanel } from './ModuleManagementPanel.js';
import { OpsSection } from './OpsSection.js';

interface AdminSectionProps {
  labId: string;
  currentUserId: string;
  projects: ProjectSummaryItem[];
  onRegistryChanged?: () => Promise<void> | void;
}

type AdminSubTab =
  | 'overview'
  | 'modules'
  | 'fields'
  | 'users'
  | 'labs'
  | 'memberships'
  | 'roles'
  | 'projects'
  | 'sessions'
  | 'audit'
  | 'settings'
  | 'ops';

const ROLE_LABELS: Record<string, string> = {
  platform_admin: 'Platform Yöneticisi',
  lab_admin: 'Laboratuvar Yöneticisi',
  principal_investigator: 'Baş Araştırmacı (PI)',
  researcher: 'Araştırmacı',
  analyst: 'Analist',
  technician: 'Laboratuvar Teknisyeni',
  quality_manager: 'Kalite Yöneticisi',
  viewer: 'İzleyici (Viewer)',
};

export function AdminSection({
  labId,
  currentUserId,
  projects,
  onRegistryChanged,
}: AdminSectionProps): React.JSX.Element {
  const [subTab, setSubTab] = useState<AdminSubTab>('overview');
  const [caps, setCaps] = useState<AdminCapabilities | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Overview & Notifications
  const [overview, setOverview] = useState<AdminOverviewSummary | null>(null);
  const [notifications, setNotifications] = useState<AdminNotificationItem[]>([]);
  const [acceptTokenInput, setAcceptTokenInput] = useState('');

  // Users
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [userTotal, setUserTotal] = useState(0);
  const [userPage, setUserPage] = useState(1);
  const [userSearch, setUserSearch] = useState('');
  const [userActiveFilter, setUserActiveFilter] = useState<'all' | 'true' | 'false'>('all');
  const [selectedUserDetail, setSelectedUserDetail] = useState<AdminUserDetail | null>(null);
  const [showNewUserForm, setShowNewUserForm] = useState(false);
  const [newUserForm, setNewUserForm] = useState({
    email: '',
    fullName: '',
    title: '',
    password: '',
    isPlatformAdmin: false,
  });

  // Labs
  const [labs, setLabs] = useState<AdminLabItem[]>([]);
  const [showNewLabForm, setShowNewLabForm] = useState(false);
  const [newLabForm, setNewLabForm] = useState({ code: '', name: '', department: '', description: '' });

  // Memberships & Invitations
  const [memberships, setMemberships] = useState<AdminLabMembershipItem[]>([]);
  const [membershipHistory, setMembershipHistory] = useState<MembershipHistoryItem[]>([]);
  const [invitations, setInvitations] = useState<AdminInvitationItem[]>([]);
  const [lastInviteToken, setLastInviteToken] = useState<string | null>(null);
  const [memberForm, setMemberForm] = useState({
    labId: labId,
    userId: '',
    role: 'researcher' as LabRole,
    isActive: true,
    notes: '',
  });
  const [inviteForm, setInviteForm] = useState({
    labId: labId,
    email: '',
    fullName: '',
    role: 'researcher' as LabRole,
  });

  // Roles
  const [roleMatrix, setRoleMatrix] = useState<RolePermissionEntry[]>([]);
  const [roleFilter, setRoleFilter] = useState('lab_admin');

  // Project Access
  const [projectAccessItems, setProjectAccessItems] = useState<AdminProjectAccessItem[]>([]);
  const [projectAccessHistory, setProjectAccessHistory] = useState<ProjectAccessHistoryItem[]>([]);
  const [projectAccessForm, setProjectAccessForm] = useState({
    projectId: '',
    userId: '',
    projectRole: 'researcher' as 'project_lead' | 'researcher' | 'analyst' | 'observer',
    notes: '',
  });

  // Sessions
  const [sessions, setSessions] = useState<AdminSessionItem[]>([]);
  const [activeSessionsOnly, setActiveSessionsOnly] = useState(true);

  // Audit Log
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditEntityFilter, setAuditEntityFilter] = useState('');
  const [auditEventFilter, setAuditEventFilter] = useState('');
  const [selectedAuditItem, setSelectedAuditItem] = useState<AdminAuditLogItem | null>(null);

  // Settings
  const [systemSettings, setSystemSettings] = useState<SystemSettingItem[]>([]);
  const [labSettings, setLabSettings] = useState<LabSettingItem[]>([]);
  const [newLabSetting, setNewLabSetting] = useState({
    settingKey: '',
    settingValue: '',
    valueType: 'string' as 'string' | 'number' | 'boolean' | 'json',
    description: '',
  });

  const loadCapabilities = useCallback(async () => {
    try {
      const res = await fetchAdminCapabilitiesApi();
      setCaps(res.capabilities);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Yönetim yetkileri alınamadı.');
    }
  }, []);

  const loadTabData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (subTab === 'overview') {
        const [ov, nt] = await Promise.all([fetchAdminOverviewApi(), fetchAdminNotificationsApi()]);
        setOverview(ov.overview);
        setNotifications(nt.notifications);
      } else if (subTab === 'users') {
        const res = await fetchAdminUsersApi({
          search: userSearch.trim() || undefined,
          isActive: userActiveFilter === 'all' ? undefined : userActiveFilter === 'true',
          page: userPage,
          pageSize: 20,
        });
        setUsers(res.items);
        setUserTotal(res.total);
      } else if (subTab === 'labs') {
        const res = await fetchAdminLabsApi();
        setLabs(res.items);
      } else if (subTab === 'memberships') {
        const [mRes, hRes, iRes, uRes, lRes] = await Promise.all([
          fetchAdminMembershipsApi(),
          fetchAdminMembershipHistoryApi(),
          fetchAdminInvitationsApi(),
          fetchAdminUsersApi({ pageSize: 100 }),
          fetchAdminLabsApi(),
        ]);
        setMemberships(mRes.items);
        setMembershipHistory(hRes.items);
        setInvitations(iRes.items);
        setUsers(uRes.items);
        setLabs(lRes.items);
      } else if (subTab === 'roles') {
        const res = await fetchAdminRolesApi();
        setRoleMatrix(res.items);
      } else if (subTab === 'projects') {
        const [pRes, uRes] = await Promise.all([
          fetchAdminProjectAccessApi(),
          fetchAdminUsersApi({ pageSize: 100 }),
        ]);
        setProjectAccessItems(pRes.items);
        setProjectAccessHistory(pRes.history);
        setUsers(uRes.items);
      } else if (subTab === 'sessions') {
        const res = await fetchAdminSessionsApi({ activeOnly: activeSessionsOnly });
        setSessions(res.items);
      } else if (subTab === 'audit') {
        const res = await fetchAdminAuditLogsApi({
          entityType: auditEntityFilter.trim() || undefined,
          eventType: auditEventFilter.trim() || undefined,
          page: auditPage,
          pageSize: 25,
        });
        setAuditLogs(res.items);
        setAuditTotal(res.total);
      } else if (subTab === 'settings') {
        const res = await fetchAdminSettingsApi();
        setSystemSettings(res.systemSettings);
        setLabSettings(res.labSettings);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veri yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [subTab, userSearch, userActiveFilter, userPage, activeSessionsOnly, auditEntityFilter, auditEventFilter, auditPage]);

  useEffect(() => {
    setMemberForm((prev) => ({ ...prev, labId }));
    setInviteForm((prev) => ({ ...prev, labId }));
    void loadCapabilities();
  }, [labId, loadCapabilities]);

  useEffect(() => {
    void loadTabData();
  }, [labId, loadTabData]);

  async function handleExportAuditCsv() {
    try {
      const csv = await downloadAdminAuditLogsCsvApi();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audit CSV indirilemedi.');
    }
  }

  return (
    <section className="panel-card">
      <div className="panel-header-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Sistem Yönetimi ve Erişim Yönetişimi</h2>
          <p className="section-desc">
            Kullanıcılar, laboratuvarlar, üyelikler, rol izinleri, proje erişimleri, oturumlar, audit log ve sistem ayarları
            {caps?.isPlatformAdmin ? ' · [Platform Yöneticisi]' : ''}
          </p>
        </div>
      </div>

      <div className="ui-tab-strip">
        {(
          [
            ['overview', 'Genel Bakış'],
            ['modules', 'Disiplin ve Modül Yönetimi'],
            ['fields', 'Özel Alanlar & Birimler'],
            ['users', 'Kullanıcılar'],
            ['labs', 'Laboratuvarlar'],
            ['memberships', 'Üyelikler'],
            ['roles', 'Roller ve İzinler'],
            ['projects', 'Proje Erişimleri'],
            ['sessions', 'Oturumlar'],
            ['audit', 'Audit Log'],
            ['settings', 'Sistem Ayarları'],
            ['ops', 'Operasyon & Güvenilirlik'],
          ] as Array<[AdminSubTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`ui-tab-pill ${subTab === key ? 'active' : ''}`}
            onClick={() => setSubTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <div className="error-banner" style={{ marginBottom: '1rem' }}>{error}</div>}
      {notice && (
        <div className="ui-notice-success">
          {notice}
        </div>
      )}
      {loading && <p>Yükleniyor...</p>}

      {subTab === 'overview' && overview && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.75rem' }}>
            <div className="metric-card">
              <div className="metric-label">Aktif / Toplam Kullanıcı</div>
              <div className="metric-value">{overview.activeUsersCount} / {overview.totalUsersCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Aktif / Toplam Laboratuvar</div>
              <div className="metric-value">{overview.activeLabsCount} / {overview.totalLabsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Aktif Oturumlar</div>
              <div className="metric-value">{overview.activeSessionsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Bekleyen Davetler</div>
              <div className="metric-value">{overview.pendingInvitationsCount}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Son 24 Saat Audit</div>
              <div className="metric-value">{overview.recentAuditCount24h}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Okunmamış Bildirim</div>
              <div className="metric-value">{overview.unreadNotificationsCount}</div>
            </div>
          </div>

          <div className="ui-subcard">
            <h4 style={{ margin: '0 0 0.5rem' }}>Laboratuvar Daveti Kabul Et</h4>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input
                placeholder="Davet token değerini girin..."
                value={acceptTokenInput}
                onChange={(e) => setAcceptTokenInput(e.target.value)}
              />
              <button
                type="button"
                className="btn-primary"
                onClick={async () => {
                  try {
                    const res = await acceptAdminInvitationApi(acceptTokenInput);
                    setAcceptTokenInput('');
                    setNotice(`Davet kabul edildi (Rol: ${res.role}).`);
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Davet kabul edilemedi.');
                  }
                }}
              >
                Daveti Kabul Et
              </button>
            </div>
          </div>

          <div>
            <h3>Yönetişim Bildirimleri ({notifications.length})</h3>
            {notifications.length === 0 ? (
              <p className="muted-text">Bildirim bulunmuyor.</p>
            ) : (
              <div style={{ display: 'grid', gap: '0.45rem' }}>
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    className={n.isRead ? 'ui-list-row ui-row-read' : 'ui-list-row ui-row-unread-info'}
                  >
                    <div>
                      <strong>{n.title}</strong>
                      <div className="small-text muted-text">{n.message}</div>
                    </div>
                    {!n.isRead && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await markAdminNotificationReadApi(n.id);
                          await loadTabData();
                        }}
                      >
                        Okundu
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'users' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              placeholder="Ad veya e-posta ara..."
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
            />
            <select value={userActiveFilter} onChange={(e) => setUserActiveFilter(e.target.value as 'all' | 'true' | 'false')}>
              <option value="all">Tüm Hesaplar</option>
              <option value="true">Aktif</option>
              <option value="false">Devre Dışı</option>
            </select>
            <button type="button" className="btn-secondary" onClick={() => void loadTabData()}>
              Filtrele
            </button>
            {caps?.canManageUsers && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowNewUserForm((p) => !p)}
              >
                {showNewUserForm ? 'Formu Kapat' : '+ Yeni Kullanıcı'}
              </button>
            )}
          </div>

          {showNewUserForm && caps?.canManageUsers && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await createAdminUserApi(newUserForm);
                  setShowNewUserForm(false);
                  setNewUserForm({ email: '', fullName: '', title: '', password: '', isPlatformAdmin: false });
                  setNotice('Yeni kullanıcı hesabı oluşturuldu.');
                  await loadTabData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Kullanıcı oluşturulamadı.');
                }
              }}
              className="form-grid ui-subcard"
            >
              <input required type="email" placeholder="E-posta" value={newUserForm.email} onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })} />
              <input required placeholder="Ad Soyad" value={newUserForm.fullName} onChange={(e) => setNewUserForm({ ...newUserForm, fullName: e.target.value })} />
              <input placeholder="Unvan (opsiyonel)" value={newUserForm.title} onChange={(e) => setNewUserForm({ ...newUserForm, title: e.target.value })} />
              <input required type="password" minLength={8} placeholder="Geçici Parola (en az 8 karakter)" value={newUserForm.password} onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })} />
              <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                <input type="checkbox" checked={newUserForm.isPlatformAdmin} onChange={(e) => setNewUserForm({ ...newUserForm, isPlatformAdmin: e.target.checked })} />
                Platform Yöneticisi Yetkisi Ver
              </label>
              <button type="submit" className="btn-primary">Kullanıcı Oluştur</button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Ad Soyad</th>
                <th>E-posta</th>
                <th>Platform Rolü</th>
                <th>Lab Sayısı</th>
                <th>Durum</th>
                <th>İşlemler</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.fullName}</td>
                  <td>{u.email}</td>
                  <td>{u.isPlatformAdmin ? 'Platform Yöneticisi' : 'Standart'}</td>
                  <td>{u.labCount}</td>
                  <td>{u.isActive ? 'Aktif' : 'Devre Dışı'}</td>
                  <td style={{ display: 'flex', gap: '0.35rem' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={async () => {
                        const detail = await fetchAdminUserDetailApi(u.id);
                        setSelectedUserDetail(detail);
                      }}
                    >
                      Detay
                    </button>
                    {caps?.canManageUsers && u.id !== currentUserId && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          if (!window.confirm(`${u.email} hesabını ${u.isActive ? 'devre dışı bırakmak' : 'aktifleştirmek'} istediğinize emin misiniz?`)) return;
                          await setAdminUserStatusApi(u.id, !u.isActive);
                          setNotice(`Kullanıcı durumu güncellendi (${!u.isActive ? 'Aktif' : 'Devre Dışı'}).`);
                          await loadTabData();
                        }}
                      >
                        {u.isActive ? 'Devre Dışı Bırak' : 'Aktifleştir'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {userTotal > 20 && (
            <div className="pagination-bar">
              <span>Sayfa {userPage} (Toplam: {userTotal})</span>
              <div className="pagination-controls">
                <button type="button" className="btn-secondary btn-sm" disabled={userPage <= 1} onClick={() => setUserPage((p) => p - 1)}>Önceki</button>
                <button type="button" className="btn-secondary btn-sm" disabled={userPage * 20 >= userTotal} onClick={() => setUserPage((p) => p + 1)}>Sonraki</button>
              </div>
            </div>
          )}

          {selectedUserDetail && (
            <div className="ui-subcard">
              <div className="ui-toolbar-row">
                <h4 className="ui-card-title">{selectedUserDetail.user.fullName} ({selectedUserDetail.user.email})</h4>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setSelectedUserDetail(null)}>Kapat</button>
              </div>
              <div className="small-text muted-text">
                Son Giriş: {selectedUserDetail.user.lastLoginAt ?? '—'} · Son Etkinlik: {selectedUserDetail.user.lastActivityAt ?? '—'} · Oluşturulma: {selectedUserDetail.user.createdAt}
              </div>
              <strong>Laboratuvar Üyelikleri ({selectedUserDetail.labMemberships.length}):</strong>
              {selectedUserDetail.labMemberships.map((lm) => (
                <div key={lm.id} style={{ fontSize: '0.9rem' }}>
                  {lm.labCode} — {lm.labName} · Rol: {ROLE_LABELS[lm.role] ?? lm.role} ({lm.isActive ? 'Aktif' : 'Pasif'})
                </div>
              ))}
              <strong>Proje Erişimleri ({selectedUserDetail.projectMemberships.length}):</strong>
              {selectedUserDetail.projectMemberships.map((pm) => (
                <div key={pm.id} style={{ fontSize: '0.9rem' }}>
                  {pm.projectCode} — {pm.projectTitle} · Proje Rolü: {pm.projectRole}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'labs' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {caps?.canManageLabs && (
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowNewLabForm((p) => !p)}
              >
                {showNewLabForm ? 'Formu Kapat' : '+ Yeni Laboratuvar'}
              </button>
            </div>
          )}

          {showNewLabForm && caps?.canManageLabs && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await createAdminLabApi(newLabForm);
                  setShowNewLabForm(false);
                  setNewLabForm({ code: '', name: '', department: '', description: '' });
                  setNotice('Yeni laboratuvar oluşturuldu.');
                  await loadTabData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Laboratuvar oluşturulamadı.');
                }
              }}
              className="form-grid ui-subcard"
            >
              <input required placeholder="Lab Kodu (örn. TISSUE-02)" value={newLabForm.code} onChange={(e) => setNewLabForm({ ...newLabForm, code: e.target.value })} />
              <input required placeholder="Laboratuvar Adı" value={newLabForm.name} onChange={(e) => setNewLabForm({ ...newLabForm, name: e.target.value })} />
              <input required placeholder="Bölüm / Departman" value={newLabForm.department} onChange={(e) => setNewLabForm({ ...newLabForm, department: e.target.value })} />
              <textarea placeholder="Açıklama" value={newLabForm.description} onChange={(e) => setNewLabForm({ ...newLabForm, description: e.target.value })} />
              <button type="submit" className="btn-primary">Laboratuvar Oluştur</button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Kod</th>
                <th>Laboratuvar Adı</th>
                <th>Bölüm</th>
                <th>Yöneticiler</th>
                <th>Üye / Proje</th>
                <th>Durum</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {labs.map((l) => (
                <tr key={l.id}>
                  <td>{l.code}</td>
                  <td>{l.name}</td>
                  <td>{l.department}</td>
                  <td>{l.adminNames.join(', ') || '—'}</td>
                  <td>{l.memberCount} / {l.projectCount}</td>
                  <td>{l.isActive ? 'Aktif' : 'Devre Dışı'}</td>
                  <td>
                    {caps?.canManageLabs && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          if (!window.confirm(`${l.name} laboratuvarını ${l.isActive ? 'devre dışı bırakmak' : 'aktifleştirmek'} istediğinize emin misiniz?`)) return;
                          await updateAdminLabApi(l.id, { isActive: !l.isActive });
                          setNotice('Laboratuvar durumu güncellendi.');
                          await loadTabData();
                        }}
                      >
                        {l.isActive ? 'Devre Dışı Bırak' : 'Aktifleştir'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'memberships' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          {caps?.canManageMemberships && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1rem' }}>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError(null);
                  try {
                    await upsertAdminMembershipApi(memberForm);
                    setNotice('Laboratuvar üyeliği güncellendi.');
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Üyelik güncellenemedi.');
                  }
                }}
                className="ui-subcard"
              >
                <h4 style={{ margin: 0 }}>Üye Ekle / Rol Güncelle</h4>
                <select required value={memberForm.labId} onChange={(e) => setMemberForm({ ...memberForm, labId: e.target.value })}>
                  {labs.map((l) => <option key={l.id} value={l.id}>{l.code} - {l.name}</option>)}
                </select>
                <select required value={memberForm.userId} onChange={(e) => setMemberForm({ ...memberForm, userId: e.target.value })}>
                  <option value="">Kullanıcı seçin...</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.email})</option>)}
                </select>
                <select value={memberForm.role} onChange={(e) => setMemberForm({ ...memberForm, role: e.target.value as LabRole })}>
                  {Object.entries(ROLE_LABELS).filter(([k]) => k !== 'platform_admin').map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
                <button type="submit" className="btn-primary">Üyeliği Kaydet</button>
              </form>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError(null);
                  try {
                    const res = await createAdminInvitationApi(inviteForm);
                    setLastInviteToken(res.inviteToken);
                    setInviteForm({ ...inviteForm, email: '', fullName: '' });
                    setNotice('Laboratuvar daveti oluşturuldu.');
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Davet oluşturulamadı.');
                  }
                }}
                className="ui-subcard"
              >
                <h4 style={{ margin: 0 }}>Yeni Laboratuvar Daveti Gönder</h4>
                <select required value={inviteForm.labId} onChange={(e) => setInviteForm({ ...inviteForm, labId: e.target.value })}>
                  {labs.map((l) => <option key={l.id} value={l.id}>{l.code} - {l.name}</option>)}
                </select>
                <input required type="email" placeholder="Davet edilecek e-posta" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} />
                <input placeholder="Ad Soyad (opsiyonel)" value={inviteForm.fullName} onChange={(e) => setInviteForm({ ...inviteForm, fullName: e.target.value })} />
                <select value={inviteForm.role} onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value as LabRole })}>
                  {Object.entries(ROLE_LABELS).filter(([k]) => k !== 'platform_admin').map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
                <button type="submit" className="btn-primary">
                  Davet Oluştur
                </button>
                {lastInviteToken && (
                  <div className="ui-subtle-panel small-text">
                    Tek kullanımlık davet token (yalnızca şimdi gösterilir): <code className="mono-code">{lastInviteToken}</code>
                  </div>
                )}
              </form>
            </div>
          )}

          <div>
            <h4>Aktif / Pasif Laboratuvar Üyelikleri ({memberships.length})</h4>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Laboratuvar</th>
                  <th>Kullanıcı</th>
                  <th>Rol</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {memberships.map((m) => (
                  <tr key={m.id}>
                    <td>{m.labCode}</td>
                    <td>{m.fullName} ({m.email})</td>
                    <td>{ROLE_LABELS[m.role] ?? m.role}</td>
                    <td>{m.isActive ? 'Aktif' : 'Pasif'}</td>
                    <td>
                      {caps?.canManageMemberships && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            try {
                              await upsertAdminMembershipApi({
                                labId: m.labId,
                                userId: m.userId,
                                role: m.role,
                                isActive: !m.isActive,
                              });
                              setNotice('Üyelik durumu güncellendi.');
                              await loadTabData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Üyelik güncellenemedi.');
                            }
                          }}
                        >
                          {m.isActive ? 'Devre Dışı Bırak' : 'Aktifleştir'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h4>Davetler ({invitations.length})</h4>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Laboratuvar</th>
                  <th>E-posta</th>
                  <th>Rol</th>
                  <th>Durum</th>
                  <th>Son Geçerlilik</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {invitations.map((inv) => (
                  <tr key={inv.id}>
                    <td>{inv.labCode}</td>
                    <td>{inv.email}</td>
                    <td>{ROLE_LABELS[inv.role] ?? inv.role}</td>
                    <td>{inv.status}</td>
                    <td>{inv.expiresAt}</td>
                    <td>
                      {inv.status === 'pending' && caps?.canManageMemberships && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            await revokeAdminInvitationApi(inv.id);
                            setNotice('Davet iptal edildi.');
                            await loadTabData();
                          }}
                        >
                          İptal Et
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h4>Üyelik Geçmişi (Değiştirilemez)</h4>
            {membershipHistory.slice(0, 15).map((h) => (
              <div key={h.id} className="ui-feed-row">
                {h.createdAt} — <strong>{h.userName}</strong> [{h.action}] ({h.previousRole ?? '—'} → {h.newRole ?? '—'}) · İşlem: {h.actorName}
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'roles' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <label>Rol Seçin:</label>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
              {Object.entries(ROLE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>Modül</th>
                <th>Okuma</th>
                <th>Oluşturma</th>
                <th>Güncelleme</th>
                <th>Arşivleme</th>
                <th>Onaylama</th>
                <th>Yönetim</th>
                <th>Dışa Aktarım</th>
              </tr>
            </thead>
            <tbody>
              {roleMatrix.filter((r) => r.roleKey === roleFilter).map((entry) => (
                <tr key={entry.moduleKey}>
                  <td>{entry.moduleKey}</td>
                  {(['canRead', 'canCreate', 'canUpdate', 'canArchive', 'canApprove', 'canManage', 'canExport'] as const).map((field) => (
                    <td key={field}>
                      <input
                        type="checkbox"
                        checked={entry[field]}
                        disabled={!caps?.canManageRoles || entry.roleKey === 'viewer'}
                        onChange={async (e) => {
                          try {
                            await updateAdminRolePermissionApi(entry.roleKey, entry.moduleKey, {
                              canRead: entry.canRead,
                              canCreate: entry.canCreate,
                              canUpdate: entry.canUpdate,
                              canArchive: entry.canArchive,
                              canApprove: entry.canApprove,
                              canManage: entry.canManage,
                              canExport: entry.canExport,
                              [field]: e.target.checked,
                            });
                            await loadTabData();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'İzin güncellenemedi.');
                          }
                        }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'projects' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {caps?.canManageProjectAccess && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await grantAdminProjectAccessApi(projectAccessForm);
                  setNotice('Proje erişimi tanımlandı.');
                  await loadTabData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Proje erişimi verilemedi.');
                }
              }}
              className="ui-action-row ui-subtle-panel"
            >
              <select required value={projectAccessForm.projectId} onChange={(e) => setProjectAccessForm({ ...projectAccessForm, projectId: e.target.value })}>
                <option value="">Proje seçin...</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.code} - {p.title}</option>)}
              </select>
              <select required value={projectAccessForm.userId} onChange={(e) => setProjectAccessForm({ ...projectAccessForm, userId: e.target.value })}>
                <option value="">Kullanıcı seçin...</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
              </select>
              <select value={projectAccessForm.projectRole} onChange={(e) => setProjectAccessForm({ ...projectAccessForm, projectRole: e.target.value as 'project_lead' | 'researcher' | 'analyst' | 'observer' })}>
                <option value="project_lead">Proje Lideri</option>
                <option value="researcher">Araştırmacı</option>
                <option value="analyst">Analist</option>
                <option value="observer">Gözlemci</option>
              </select>
              <button type="submit" className="btn-primary">Erişim Ver</button>
            </form>
          )}

          <table className="data-table">
            <thead>
              <tr>
                <th>Proje</th>
                <th>Kullanıcı</th>
                <th>Proje Rolü</th>
                <th>Atanma Tarihi</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {projectAccessItems.map((pa) => (
                <tr key={pa.id}>
                  <td>{pa.projectCode} - {pa.projectTitle}</td>
                  <td>{pa.userName} ({pa.userEmail})</td>
                  <td>{pa.projectRole}</td>
                  <td>{pa.assignedAt}</td>
                  <td>
                    {caps?.canManageProjectAccess && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await revokeAdminProjectAccessApi({ projectId: pa.projectId, userId: pa.userId });
                          setNotice('Proje erişimi kaldırıldı.');
                          await loadTabData();
                        }}
                      >
                        Erişimi Kaldır
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div>
            <h4>Proje Erişim Geçmişi ({projectAccessHistory.length})</h4>
            {projectAccessHistory.slice(0, 10).map((h) => (
              <div key={h.id} style={{ fontSize: '0.88rem', padding: '0.25rem 0' }}>
                {h.createdAt} — {h.projectCode} · {h.userName} [{h.action}] ({h.previousRole ?? '—'} → {h.newRole ?? '—'})
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'sessions' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
              <input type="checkbox" checked={activeSessionsOnly} onChange={(e) => setActiveSessionsOnly(e.target.checked)} />
              Sadece aktif oturumlar
            </label>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                if (!window.confirm('Mevcut oturumunuz dışındaki tüm kendi oturumlarınızı sonlandırmak istiyor musunuz?')) return;
                const res = await revokeAdminUserSessionsApi(currentUserId, true);
                setNotice(`${res.revokedCount} diğer oturum sonlandırıldı.`);
                await loadTabData();
              }}
            >
              Diğer Oturumlarımı Sonlandır
            </button>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Kullanıcı</th>
                <th>Aktif Lab</th>
                <th>IP</th>
                <th>Son Etkinlik</th>
                <th>Bitiş</th>
                <th>Durum</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>{s.userName} ({s.userEmail})</td>
                  <td>{s.activeLabCode}</td>
                  <td>{s.ipAddress ?? '—'}</td>
                  <td>{s.lastSeenAt}</td>
                  <td>{s.expiresAt}</td>
                  <td>{s.status}</td>
                  <td>
                    {s.status === 'active' && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          if (!window.confirm('Bu oturumu sonlandırmak istediğinize emin misiniz?')) return;
                          await revokeAdminSessionApi(s.id);
                          setNotice('Oturum sonlandırıldı.');
                          await loadTabData();
                        }}
                      >
                        Sonlandır
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'audit' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input placeholder="Modül / varlık (örn. sample, user)" value={auditEntityFilter} onChange={(e) => setAuditEntityFilter(e.target.value)} />
            <input placeholder="İşlem türü (örn. admin.)" value={auditEventFilter} onChange={(e) => setAuditEventFilter(e.target.value)} />
            <button type="button" className="btn-secondary" onClick={() => { setAuditPage(1); void loadTabData(); }}>Filtrele</button>
            <button type="button" className="btn-secondary" onClick={() => void handleExportAuditCsv()}>CSV Dışa Aktar</button>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Zaman</th>
                <th>Lab</th>
                <th>Kullanıcı</th>
                <th>İşlem Türü</th>
                <th>Modül / Varlık</th>
                <th>Detay</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.map((a) => (
                <tr key={a.id}>
                  <td>{a.createdAt}</td>
                  <td>{a.labCode ?? 'Platform'}</td>
                  <td>{a.actorName ?? a.actorEmail ?? '—'}</td>
                  <td>{a.eventType}</td>
                  <td>{a.entityType}</td>
                  <td>
                    <button type="button" className="btn-secondary" onClick={() => setSelectedAuditItem(a)}>İncele</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {auditTotal > 25 && (
            <div className="pagination-bar">
              <span>Sayfa {auditPage} (Toplam: {auditTotal})</span>
              <div className="pagination-controls">
                <button type="button" className="btn-secondary btn-sm" disabled={auditPage <= 1} onClick={() => setAuditPage((p) => p - 1)}>Önceki</button>
                <button type="button" className="btn-secondary btn-sm" disabled={auditPage * 25 >= auditTotal} onClick={() => setAuditPage((p) => p + 1)}>Sonraki</button>
              </div>
            </div>
          )}

          {selectedAuditItem && (
            <div className="ui-subcard">
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <strong>{selectedAuditItem.eventType} — {selectedAuditItem.entityType}</strong>
                <button type="button" className="btn-secondary" onClick={() => setSelectedAuditItem(null)}>Kapat</button>
              </div>
              <pre style={{ fontSize: '0.82rem', overflowX: 'auto', margin: '0.5rem 0 0' }}>
                {JSON.stringify(selectedAuditItem.metadata, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}

      {subTab === 'settings' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div>
            <h3>Platform Sistem Ayarları</h3>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ayar Anahtarı</th>
                  <th>Açıklama</th>
                  <th>Değer</th>
                  <th>Güvenlik Kritik</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {systemSettings.map((s) => (
                  <tr key={s.settingKey}>
                    <td><code>{s.settingKey}</code></td>
                    <td>{s.description}</td>
                    <td><code>{JSON.stringify(s.settingValue)}</code></td>
                    <td>{s.isSecurityCritical ? 'Evet' : 'Hayır'}</td>
                    <td>
                      {caps?.canManageSystemSettings && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            const raw = window.prompt(`${s.settingKey} için yeni değer (JSON formatında):`, JSON.stringify(s.settingValue));
                            if (raw === null) return;
                            try {
                              await updateAdminSystemSettingApi(s.settingKey, JSON.parse(raw));
                              setNotice(`${s.settingKey} güncellendi.`);
                              await loadTabData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Ayar güncellenemedi.');
                            }
                          }}
                        >
                          Düzenle
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h3>Laboratuvar Ayarları</h3>
            {caps?.canManageLabSettings && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError(null);
                  try {
                    const parsed = newLabSetting.valueType === 'number'
                      ? Number(newLabSetting.settingValue)
                      : newLabSetting.valueType === 'boolean'
                      ? newLabSetting.settingValue === 'true'
                      : newLabSetting.settingValue;
                    await upsertAdminLabSettingApi({
                      settingKey: newLabSetting.settingKey,
                      settingValue: parsed,
                      valueType: newLabSetting.valueType,
                      description: newLabSetting.description,
                    });
                    setNewLabSetting({ settingKey: '', settingValue: '', valueType: 'string', description: '' });
                    setNotice('Laboratuvar ayarı kaydedildi.');
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Laboratuvar ayarı kaydedilemedi.');
                  }
                }}
                style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}
              >
                <input required placeholder="Ayar anahtarı" value={newLabSetting.settingKey} onChange={(e) => setNewLabSetting({ ...newLabSetting, settingKey: e.target.value })} />
                <input required placeholder="Değer" value={newLabSetting.settingValue} onChange={(e) => setNewLabSetting({ ...newLabSetting, settingValue: e.target.value })} />
                <select value={newLabSetting.valueType} onChange={(e) => setNewLabSetting({ ...newLabSetting, valueType: e.target.value as 'string' | 'number' | 'boolean' | 'json' })}>
                  <option value="string">Metin</option>
                  <option value="number">Sayı</option>
                  <option value="boolean">Mantıksal</option>
                </select>
                <input required placeholder="Açıklama" value={newLabSetting.description} onChange={(e) => setNewLabSetting({ ...newLabSetting, description: e.target.value })} />
                <button type="submit" className="btn-primary">Lab Ayarı Kaydet</button>
              </form>
            )}
            {labSettings.map((ls) => (
              <div key={ls.id} className="ui-feed-row">
                <code>{ls.settingKey}</code> = <strong>{JSON.stringify(ls.settingValue)}</strong> — {ls.description}
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'ops' && <OpsSection caps={caps} />}
      {subTab === 'modules' && (
        <ModuleManagementPanel
          labId={labId}
          onRegistryChanged={onRegistryChanged}
        />
      )}
      {subTab === 'fields' && <FieldDefinitionsPanel labId={labId} />}
    </section>
  );
}
