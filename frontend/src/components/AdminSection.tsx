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

import { useI18n } from '../i18n/index.js';
import type { trAdmin } from '../i18n/locales/tr/admin.js';
import { ApiTokensAndDocsPanel } from './ApiTokensAndDocsPanel.js';
import { ComplianceSettingsPanel } from './ComplianceSettingsPanel.js';
import { FieldDefinitionsPanel } from './FieldDefinitionsPanel.js';
import { IntegrationsPanel } from './IntegrationsPanel.js';
import { ModuleManagementPanel } from './ModuleManagementPanel.js';
import { OpsSection } from './OpsSection.js';
import { ScheduledJobsPanel } from './ScheduledJobsPanel.js';
import { AnimatedNumber } from './ui/AnimatedNumber.js';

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
  | 'api_tokens'
  | 'integrations'
  | 'scheduler'
  | 'ops';

const ROLE_LABEL_KEYS: Record<string, keyof typeof trAdmin> = {
  platform_admin: 'admin.role.platform_admin',
  lab_admin: 'admin.role.lab_admin',
  principal_investigator: 'admin.role.principal_investigator',
  researcher: 'admin.role.researcher',
  analyst: 'admin.role.analyst',
  technician: 'admin.role.technician',
  quality_manager: 'admin.role.quality_manager',
  viewer: 'admin.role.viewer',
};

const SYSTEM_SETTING_DESC_KEYS: Record<string, keyof typeof trAdmin> = {
  date_format: 'admin.settingDesc.date_format',
  default_page_size: 'admin.settingDesc.default_page_size',
  document_review_default_days: 'admin.settingDesc.document_review_default_days',
  invitation_expiry_hours: 'admin.settingDesc.invitation_expiry_hours',
  language: 'admin.settingDesc.language',
  quality_risk_thresholds: 'admin.settingDesc.quality_risk_thresholds',
  session_idle_timeout_minutes: 'admin.settingDesc.session_idle_timeout_minutes',
  session_max_ttl_hours: 'admin.settingDesc.session_max_ttl_hours',
  timezone: 'admin.settingDesc.timezone',
};

const ADMIN_SUB_TABS: Array<[AdminSubTab, keyof typeof trAdmin]> = [
  ['overview', 'admin.tab.overview'],
  ['modules', 'admin.tab.modules'],
  ['fields', 'admin.tab.fields'],
  ['users', 'admin.tab.users'],
  ['labs', 'admin.tab.labs'],
  ['memberships', 'admin.tab.memberships'],
  ['roles', 'admin.tab.roles'],
  ['projects', 'admin.tab.projects'],
  ['sessions', 'admin.tab.sessions'],
  ['audit', 'admin.tab.audit'],
  ['settings', 'admin.tab.settings'],
  ['api_tokens', 'admin.tab.api_tokens'],
  ['integrations', 'admin.tab.integrations'],
  ['scheduler', 'admin.tab.scheduler'],
  ['ops', 'admin.tab.ops'],
];

export function AdminSection({
  labId,
  currentUserId,
  projects,
  onRegistryChanged,
}: AdminSectionProps): React.JSX.Element {
  const { locale, t } = useI18n();
  const roleLabel = (role: string): string =>
    ROLE_LABEL_KEYS[role] ? t(ROLE_LABEL_KEYS[role]) : role;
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
      setError(err instanceof Error ? err.message : t('admin.error.loadCapabilities'));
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
      setError(err instanceof Error ? err.message : t('admin.error.loadData'));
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
      setError(err instanceof Error ? err.message : t('admin.error.exportAuditCsv'));
    }
  }

  return (
    <section className="module-section admin-section">
      <div className="section-header">
        <div>
          <h2 className="section-title">{t('admin.title')}</h2>
          <p className="section-desc">
            {t('admin.subtitle')}
            {caps?.isPlatformAdmin ? t('admin.platformAdminBadge') : ''}
          </p>
        </div>
      </div>

      <div className="tab-row">
        {ADMIN_SUB_TABS.map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            className={`tab-btn ${subTab === key ? 'active' : ''}`}
            onClick={() => setSubTab(key)}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      {error && <div className="error-banner admin-error-banner">{error}</div>}
      {notice && (
        <div className="ui-notice-success">
          {notice}
        </div>
      )}
      {loading && <p>{t('admin.loading')}</p>}

      {subTab === 'overview' && overview && (
        <div className="admin-stack">
          <div className="admin-kpi-grid">
            <div className="metric-card">
              <div className="metric-label">{t('admin.overview.activeTotalUsers')}</div>
              <div className="metric-value">
                <AnimatedNumber value={overview.activeUsersCount} /> / <AnimatedNumber value={overview.totalUsersCount} />
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('admin.overview.activeTotalLabs')}</div>
              <div className="metric-value">
                <AnimatedNumber value={overview.activeLabsCount} /> / <AnimatedNumber value={overview.totalLabsCount} />
              </div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('admin.overview.activeSessions')}</div>
              <div className="metric-value"><AnimatedNumber value={overview.activeSessionsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('admin.overview.pendingInvitations')}</div>
              <div className="metric-value"><AnimatedNumber value={overview.pendingInvitationsCount} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('admin.overview.recentAudit24h')}</div>
              <div className="metric-value"><AnimatedNumber value={overview.recentAuditCount24h} /></div>
            </div>
            <div className="metric-card">
              <div className="metric-label">{t('admin.overview.unreadNotifications')}</div>
              <div className="metric-value"><AnimatedNumber value={overview.unreadNotificationsCount} /></div>
            </div>
          </div>

          <div className="panel">
            <h4 className="admin-card-title">{t('admin.overview.acceptInviteTitle')}</h4>
            <div className="admin-inline-row">
              <input
                placeholder={t('admin.overview.acceptInvitePlaceholder')}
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
                    setNotice(t('admin.overview.inviteAcceptedNotice', { role: res.role }));
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('admin.overview.inviteAcceptError'));
                  }
                }}
              >
                {t('admin.overview.acceptInviteBtn')}
              </button>
            </div>
          </div>

          <div>
            <h3 className="admin-subheading">{t('admin.overview.notificationsTitle', { count: notifications.length })}</h3>
            {notifications.length === 0 ? (
              <p className="muted-text">{t('admin.overview.noNotifications')}</p>
            ) : (
              <div className="admin-list">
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
                        {t('admin.overview.markReadBtn')}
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
        <div className="admin-stack">
          <div className="admin-toolbar">
            <input
              placeholder={t('admin.users.searchPlaceholder')}
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
            />
            <select value={userActiveFilter} onChange={(e) => setUserActiveFilter(e.target.value as 'all' | 'true' | 'false')}>
              <option value="all">{t('admin.users.filterAll')}</option>
              <option value="true">{t('admin.status.active')}</option>
              <option value="false">{t('admin.status.disabled')}</option>
            </select>
            <button type="button" className="btn-secondary" onClick={() => void loadTabData()}>
              {t('admin.action.filter')}
            </button>
            {caps?.canManageUsers && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowNewUserForm((p) => !p)}
              >
                {showNewUserForm ? t('admin.action.closeForm') : t('admin.users.newUserBtn')}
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
                  setNotice(t('admin.users.createdNotice'));
                  await loadTabData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('admin.users.createError'));
                }
              }}
              className="form-grid ui-subcard"
            >
              <input required type="email" placeholder={t('admin.users.emailPlaceholder')} value={newUserForm.email} onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })} />
              <input required placeholder={t('admin.users.fullNamePlaceholder')} value={newUserForm.fullName} onChange={(e) => setNewUserForm({ ...newUserForm, fullName: e.target.value })} />
              <input placeholder={t('admin.users.titlePlaceholder')} value={newUserForm.title} onChange={(e) => setNewUserForm({ ...newUserForm, title: e.target.value })} />
              <input required type="password" minLength={8} placeholder={t('admin.users.passwordPlaceholder')} value={newUserForm.password} onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })} />
              <label className="admin-check-label">
                <input type="checkbox" checked={newUserForm.isPlatformAdmin} onChange={(e) => setNewUserForm({ ...newUserForm, isPlatformAdmin: e.target.checked })} />
                {t('admin.users.grantPlatformAdmin')}
              </label>
              <button type="submit" className="btn-primary">{t('admin.users.createBtn')}</button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.users.col.fullName')}</th>
                  <th>{t('admin.users.col.email')}</th>
                  <th>{t('admin.users.col.platformRole')}</th>
                  <th className="col-numeric">{t('admin.users.col.labCount')}</th>
                  <th>{t('admin.users.col.status')}</th>
                  <th className="col-actions">{t('admin.users.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.fullName}</td>
                    <td>{u.email}</td>
                    <td>{u.isPlatformAdmin ? t('admin.role.platform_admin') : t('admin.users.platformRoleStandard')}</td>
                    <td className="col-numeric">{u.labCount}</td>
                    <td>{u.isActive ? t('admin.status.active') : t('admin.status.disabled')}</td>
                    <td className="col-actions">
                      <div className="admin-row-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            const detail = await fetchAdminUserDetailApi(u.id);
                            setSelectedUserDetail(detail);
                          }}
                        >
                          {t('admin.action.detail')}
                        </button>
                        {caps?.canManageUsers && u.id !== currentUserId && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={async () => {
                              const confirmMsg = u.isActive
                                ? t('admin.users.confirmDeactivate', { email: u.email })
                                : t('admin.users.confirmActivate', { email: u.email });
                              if (!window.confirm(confirmMsg)) return;
                              await setAdminUserStatusApi(u.id, !u.isActive);
                              setNotice(
                                t('admin.users.statusUpdatedNotice', {
                                  status: !u.isActive ? t('admin.status.active') : t('admin.status.disabled'),
                                })
                              );
                              await loadTabData();
                            }}
                          >
                            {u.isActive ? t('admin.action.deactivate') : t('admin.action.activate')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {userTotal > 20 && (
            <div className="pagination-bar">
              <span>{t('admin.pagination.pageTotal', { page: userPage, total: userTotal })}</span>
              <div className="pagination-controls">
                <button type="button" className="btn-secondary btn-sm" disabled={userPage <= 1} onClick={() => setUserPage((p) => p - 1)}>{t('admin.pagination.prev')}</button>
                <button type="button" className="btn-secondary btn-sm" disabled={userPage * 20 >= userTotal} onClick={() => setUserPage((p) => p + 1)}>{t('admin.pagination.next')}</button>
              </div>
            </div>
          )}

          {selectedUserDetail && (
            <div className="ui-subcard">
              <div className="ui-toolbar-row">
                <h4 className="ui-card-title">{selectedUserDetail.user.fullName} ({selectedUserDetail.user.email})</h4>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setSelectedUserDetail(null)}>{t('admin.action.close')}</button>
              </div>
              <div className="small-text muted-text tabular-nums">
                {t('admin.users.detailMeta', {
                  lastLogin: selectedUserDetail.user.lastLoginAt ?? '—',
                  lastActivity: selectedUserDetail.user.lastActivityAt ?? '—',
                  createdAt: selectedUserDetail.user.createdAt,
                })}
              </div>
              <strong>{t('admin.users.detailLabMemberships', { count: selectedUserDetail.labMemberships.length })}</strong>
              {selectedUserDetail.labMemberships.map((lm) => (
                <div key={lm.id} className="admin-detail-item">
                  <span className="mono-code">{lm.labCode}</span> — {lm.labName} ·{' '}
                  {t('admin.users.detailLabRole', {
                    role: roleLabel(lm.role),
                    status: lm.isActive ? t('admin.status.active') : t('admin.status.passive'),
                  })}
                </div>
              ))}
              <strong>{t('admin.users.detailProjectAccess', { count: selectedUserDetail.projectMemberships.length })}</strong>
              {selectedUserDetail.projectMemberships.map((pm) => (
                <div key={pm.id} className="admin-detail-item">
                  <span className="mono-code">{pm.projectCode}</span> — {pm.projectTitle} ·{' '}
                  {t('admin.users.detailProjectRole', { role: pm.projectRole })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'labs' && (
        <div className="admin-stack">
          {caps?.canManageLabs && (
            <div className="admin-toolbar">
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowNewLabForm((p) => !p)}
              >
                {showNewLabForm ? t('admin.action.closeForm') : t('admin.labs.newLabBtn')}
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
                  setNotice(t('admin.labs.createdNotice'));
                  await loadTabData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('admin.labs.createError'));
                }
              }}
              className="form-grid ui-subcard"
            >
              <input required placeholder={t('admin.labs.codePlaceholder')} value={newLabForm.code} onChange={(e) => setNewLabForm({ ...newLabForm, code: e.target.value })} />
              <input required placeholder={t('admin.labs.namePlaceholder')} value={newLabForm.name} onChange={(e) => setNewLabForm({ ...newLabForm, name: e.target.value })} />
              <input required placeholder={t('admin.labs.departmentPlaceholder')} value={newLabForm.department} onChange={(e) => setNewLabForm({ ...newLabForm, department: e.target.value })} />
              <textarea placeholder={t('admin.labs.descriptionPlaceholder')} value={newLabForm.description} onChange={(e) => setNewLabForm({ ...newLabForm, description: e.target.value })} />
              <button type="submit" className="btn-primary">{t('admin.labs.createBtn')}</button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.labs.col.code')}</th>
                  <th>{t('admin.labs.col.name')}</th>
                  <th>{t('admin.labs.col.department')}</th>
                  <th>{t('admin.labs.col.admins')}</th>
                  <th className="col-numeric">{t('admin.labs.col.membersProjects')}</th>
                  <th>{t('admin.labs.col.status')}</th>
                  <th className="col-actions">{t('admin.labs.col.action')}</th>
                </tr>
              </thead>
              <tbody>
                {labs.map((l) => (
                  <tr key={l.id}>
                    <td className="mono-code">{l.code}</td>
                    <td>{l.name}</td>
                    <td>{l.department}</td>
                    <td>{l.adminNames.join(', ') || '—'}</td>
                    <td className="col-numeric">{l.memberCount} / {l.projectCount}</td>
                    <td>{l.isActive ? t('admin.status.active') : t('admin.status.disabled')}</td>
                    <td className="col-actions">
                      {caps?.canManageLabs && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            const confirmMsg = l.isActive
                              ? t('admin.labs.confirmDeactivate', { name: l.name })
                              : t('admin.labs.confirmActivate', { name: l.name });
                            if (!window.confirm(confirmMsg)) return;
                            await updateAdminLabApi(l.id, { isActive: !l.isActive });
                            setNotice(t('admin.labs.statusUpdatedNotice'));
                            await loadTabData();
                          }}
                        >
                          {l.isActive ? t('admin.action.deactivate') : t('admin.action.activate')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'memberships' && (
        <div className="admin-stack">
          {caps?.canManageMemberships && (
            <div className="admin-two-col-grid">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError(null);
                  try {
                    await upsertAdminMembershipApi(memberForm);
                    setNotice(t('admin.memberships.updatedNotice'));
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('admin.memberships.updateError'));
                  }
                }}
                className="ui-subcard"
              >
                <h4 className="admin-heading-reset">{t('admin.memberships.addOrUpdateTitle')}</h4>
                <select required value={memberForm.labId} onChange={(e) => setMemberForm({ ...memberForm, labId: e.target.value })}>
                  {labs.map((l) => <option key={l.id} value={l.id}>{l.code} - {l.name}</option>)}
                </select>
                <select required value={memberForm.userId} onChange={(e) => setMemberForm({ ...memberForm, userId: e.target.value })}>
                  <option value="">{t('admin.memberships.selectUser')}</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.email})</option>)}
                </select>
                <select value={memberForm.role} onChange={(e) => setMemberForm({ ...memberForm, role: e.target.value as LabRole })}>
                  {Object.entries(ROLE_LABEL_KEYS).filter(([k]) => k !== 'platform_admin').map(([k, key]) => (
                    <option key={k} value={k}>{t(key)}</option>
                  ))}
                </select>
                <button type="submit" className="btn-primary">{t('admin.memberships.saveBtn')}</button>
              </form>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError(null);
                  try {
                    const res = await createAdminInvitationApi(inviteForm);
                    setLastInviteToken(res.inviteToken);
                    setInviteForm({ ...inviteForm, email: '', fullName: '' });
                    setNotice(t('admin.memberships.inviteCreatedNotice'));
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('admin.memberships.inviteCreateError'));
                  }
                }}
                className="ui-subcard"
              >
                <h4 className="admin-heading-reset">{t('admin.memberships.sendInviteTitle')}</h4>
                <select required value={inviteForm.labId} onChange={(e) => setInviteForm({ ...inviteForm, labId: e.target.value })}>
                  {labs.map((l) => <option key={l.id} value={l.id}>{l.code} - {l.name}</option>)}
                </select>
                <input required type="email" placeholder={t('admin.memberships.inviteEmailPlaceholder')} value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} />
                <input placeholder={t('admin.memberships.inviteFullNamePlaceholder')} value={inviteForm.fullName} onChange={(e) => setInviteForm({ ...inviteForm, fullName: e.target.value })} />
                <select value={inviteForm.role} onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value as LabRole })}>
                  {Object.entries(ROLE_LABEL_KEYS).filter(([k]) => k !== 'platform_admin').map(([k, key]) => (
                    <option key={k} value={k}>{t(key)}</option>
                  ))}
                </select>
                <button type="submit" className="btn-primary">
                  {t('admin.memberships.createInviteBtn')}
                </button>
                {lastInviteToken && (
                  <div className="ui-subtle-panel small-text">
                    {t('admin.memberships.oneTimeTokenLabel')} <code className="mono-code admin-wrap-code">{lastInviteToken}</code>
                  </div>
                )}
              </form>
            </div>
          )}

          <div>
            <h4 className="admin-subheading">{t('admin.memberships.listTitle', { count: memberships.length })}</h4>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('admin.memberships.col.lab')}</th>
                    <th>{t('admin.memberships.col.user')}</th>
                    <th>{t('admin.memberships.col.role')}</th>
                    <th>{t('admin.memberships.col.status')}</th>
                    <th className="col-actions">{t('admin.memberships.col.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {memberships.map((m) => (
                    <tr key={m.id}>
                      <td className="mono-code">{m.labCode}</td>
                      <td>{m.fullName} ({m.email})</td>
                      <td>{roleLabel(m.role)}</td>
                      <td>{m.isActive ? t('admin.status.active') : t('admin.status.passive')}</td>
                      <td className="col-actions">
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
                                setNotice(t('admin.memberships.statusUpdatedNotice'));
                                await loadTabData();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : t('admin.memberships.updateError'));
                              }
                            }}
                          >
                            {m.isActive ? t('admin.action.deactivate') : t('admin.action.activate')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h4 className="admin-subheading">{t('admin.memberships.invitationsTitle', { count: invitations.length })}</h4>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('admin.memberships.col.lab')}</th>
                    <th>{t('admin.memberships.col.email')}</th>
                    <th>{t('admin.memberships.col.role')}</th>
                    <th>{t('admin.memberships.col.status')}</th>
                    <th className="col-numeric">{t('admin.memberships.col.expiresAt')}</th>
                    <th className="col-actions">{t('admin.memberships.col.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((inv) => (
                    <tr key={inv.id}>
                      <td className="mono-code">{inv.labCode}</td>
                      <td>{inv.email}</td>
                      <td>{roleLabel(inv.role)}</td>
                      <td>{inv.status}</td>
                      <td className="col-numeric">{inv.expiresAt}</td>
                      <td className="col-actions">
                        {inv.status === 'pending' && caps?.canManageMemberships && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={async () => {
                              await revokeAdminInvitationApi(inv.id);
                              setNotice(t('admin.memberships.inviteRevokedNotice'));
                              await loadTabData();
                            }}
                          >
                            {t('admin.memberships.revokeBtn')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h4 className="admin-subheading">{t('admin.memberships.historyTitle')}</h4>
            {membershipHistory.slice(0, 15).map((h) => (
              <div key={h.id} className="ui-feed-row">
                <span className="tabular-nums">{h.createdAt}</span> — <strong>{h.userName}</strong> [{h.action}] ({h.previousRole ?? '—'} → {h.newRole ?? '—'}) · {t('admin.memberships.historyActor', { actor: h.actorName })}
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'roles' && (
        <div className="admin-stack">
          <div className="admin-inline-row">
            <label>{t('admin.roles.selectLabel')}</label>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
              {Object.entries(ROLE_LABEL_KEYS).map(([k, key]) => (
                <option key={k} value={k}>{t(key)}</option>
              ))}
            </select>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.roles.col.module')}</th>
                  <th>{t('admin.roles.col.read')}</th>
                  <th>{t('admin.roles.col.create')}</th>
                  <th>{t('admin.roles.col.update')}</th>
                  <th>{t('admin.roles.col.archive')}</th>
                  <th>{t('admin.roles.col.approve')}</th>
                  <th>{t('admin.roles.col.manage')}</th>
                  <th>{t('admin.roles.col.export')}</th>
                </tr>
              </thead>
              <tbody>
                {roleMatrix.filter((r) => r.roleKey === roleFilter).map((entry) => (
                  <tr key={entry.moduleKey}>
                    <td className="mono-code">{entry.moduleKey}</td>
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
                              setError(err instanceof Error ? err.message : t('admin.roles.updateError'));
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
        </div>
      )}

      {subTab === 'projects' && (
        <div className="admin-stack">
          {caps?.canManageProjectAccess && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await grantAdminProjectAccessApi(projectAccessForm);
                  setNotice(t('admin.projects.grantedNotice'));
                  await loadTabData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('admin.projects.grantError'));
                }
              }}
              className="ui-action-row ui-subtle-panel"
            >
              <select required value={projectAccessForm.projectId} onChange={(e) => setProjectAccessForm({ ...projectAccessForm, projectId: e.target.value })}>
                <option value="">{t('admin.projects.selectProject')}</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.code} - {p.title}</option>)}
              </select>
              <select required value={projectAccessForm.userId} onChange={(e) => setProjectAccessForm({ ...projectAccessForm, userId: e.target.value })}>
                <option value="">{t('admin.memberships.selectUser')}</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
              </select>
              <select value={projectAccessForm.projectRole} onChange={(e) => setProjectAccessForm({ ...projectAccessForm, projectRole: e.target.value as 'project_lead' | 'researcher' | 'analyst' | 'observer' })}>
                <option value="project_lead">{t('admin.projectRole.project_lead')}</option>
                <option value="researcher">{t('admin.projectRole.researcher')}</option>
                <option value="analyst">{t('admin.projectRole.analyst')}</option>
                <option value="observer">{t('admin.projectRole.observer')}</option>
              </select>
              <button type="submit" className="btn-primary">{t('admin.projects.grantBtn')}</button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.projects.col.project')}</th>
                  <th>{t('admin.projects.col.user')}</th>
                  <th>{t('admin.projects.col.projectRole')}</th>
                  <th className="col-numeric">{t('admin.projects.col.assignedAt')}</th>
                  <th className="col-actions">{t('admin.projects.col.action')}</th>
                </tr>
              </thead>
              <tbody>
                {projectAccessItems.map((pa) => (
                  <tr key={pa.id}>
                    <td><span className="mono-code">{pa.projectCode}</span> - {pa.projectTitle}</td>
                    <td>{pa.userName} ({pa.userEmail})</td>
                    <td>{pa.projectRole}</td>
                    <td className="col-numeric">{pa.assignedAt}</td>
                    <td className="col-actions">
                      {caps?.canManageProjectAccess && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            await revokeAdminProjectAccessApi({ projectId: pa.projectId, userId: pa.userId });
                            setNotice(t('admin.projects.revokedNotice'));
                            await loadTabData();
                          }}
                        >
                          {t('admin.projects.revokeBtn')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h4 className="admin-subheading">{t('admin.projects.historyTitle', { count: projectAccessHistory.length })}</h4>
            {projectAccessHistory.slice(0, 10).map((h) => (
              <div key={h.id} className="admin-detail-item">
                {h.createdAt} — <span className="mono-code">{h.projectCode}</span> · {h.userName} [{h.action}] ({h.previousRole ?? '—'} → {h.newRole ?? '—'})
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'sessions' && (
        <div className="admin-stack">
          <div className="admin-toolbar">
            <label className="admin-check-label">
              <input type="checkbox" checked={activeSessionsOnly} onChange={(e) => setActiveSessionsOnly(e.target.checked)} />
              {t('admin.sessions.activeOnly')}
            </label>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                if (!window.confirm(t('admin.sessions.confirmRevokeOthers'))) return;
                const res = await revokeAdminUserSessionsApi(currentUserId, true);
                setNotice(t('admin.sessions.revokedOthersNotice', { count: res.revokedCount }));
                await loadTabData();
              }}
            >
              {t('admin.sessions.revokeOthersBtn')}
            </button>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.sessions.col.user')}</th>
                  <th>{t('admin.sessions.col.activeLab')}</th>
                  <th>{t('admin.sessions.col.ip')}</th>
                  <th className="col-numeric">{t('admin.sessions.col.lastSeen')}</th>
                  <th className="col-numeric">{t('admin.sessions.col.expiresAt')}</th>
                  <th>{t('admin.sessions.col.status')}</th>
                  <th className="col-actions">{t('admin.sessions.col.action')}</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td>{s.userName} ({s.userEmail})</td>
                    <td className="mono-code">{s.activeLabCode}</td>
                    <td className="mono-code">{s.ipAddress ?? '—'}</td>
                    <td className="col-numeric">{s.lastSeenAt}</td>
                    <td className="col-numeric">{s.expiresAt}</td>
                    <td>{s.status}</td>
                    <td className="col-actions">
                      {s.status === 'active' && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            if (!window.confirm(t('admin.sessions.confirmRevoke'))) return;
                            await revokeAdminSessionApi(s.id);
                            setNotice(t('admin.sessions.revokedNotice'));
                            await loadTabData();
                          }}
                        >
                          {t('admin.sessions.revokeBtn')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="admin-stack">
          <div className="admin-toolbar">
            <input placeholder={t('admin.audit.entityPlaceholder')} value={auditEntityFilter} onChange={(e) => setAuditEntityFilter(e.target.value)} />
            <input placeholder={t('admin.audit.eventPlaceholder')} value={auditEventFilter} onChange={(e) => setAuditEventFilter(e.target.value)} />
            <button type="button" className="btn-secondary" onClick={() => { setAuditPage(1); void loadTabData(); }}>{t('admin.action.filter')}</button>
            <button type="button" className="btn-secondary" onClick={() => void handleExportAuditCsv()}>{t('admin.audit.exportCsvBtn')}</button>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="col-numeric">{t('admin.audit.col.time')}</th>
                  <th>{t('admin.audit.col.lab')}</th>
                  <th>{t('admin.audit.col.user')}</th>
                  <th>{t('admin.audit.col.eventType')}</th>
                  <th>{t('admin.audit.col.entityType')}</th>
                  <th className="col-actions">{t('admin.audit.col.detail')}</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="col-numeric">{a.createdAt}</td>
                    <td className="mono-code">{a.labCode ?? t('admin.audit.platformScope')}</td>
                    <td>{a.actorName ?? a.actorEmail ?? '—'}</td>
                    <td className="mono-code">{a.eventType}</td>
                    <td className="mono-code">{a.entityType}</td>
                    <td className="col-actions">
                      <button type="button" className="btn-secondary" onClick={() => setSelectedAuditItem(a)}>{t('admin.audit.inspectBtn')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {auditTotal > 25 && (
            <div className="pagination-bar">
              <span>{t('admin.pagination.pageTotal', { page: auditPage, total: auditTotal })}</span>
              <div className="pagination-controls">
                <button type="button" className="btn-secondary btn-sm" disabled={auditPage <= 1} onClick={() => setAuditPage((p) => p - 1)}>{t('admin.pagination.prev')}</button>
                <button type="button" className="btn-secondary btn-sm" disabled={auditPage * 25 >= auditTotal} onClick={() => setAuditPage((p) => p + 1)}>{t('admin.pagination.next')}</button>
              </div>
            </div>
          )}

          {selectedAuditItem && (
            <div className="ui-subcard">
              <div className="admin-between-row">
                <strong className="mono-code">{selectedAuditItem.eventType} — {selectedAuditItem.entityType}</strong>
                <button type="button" className="btn-secondary" onClick={() => setSelectedAuditItem(null)}>{t('admin.action.close')}</button>
              </div>
              <pre className="admin-code-block mono-code">
                {JSON.stringify(selectedAuditItem.metadata, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}

      {subTab === 'settings' && (
        <div className="admin-stack">
          <ComplianceSettingsPanel
            labId={labId}
            canManage={Boolean(caps?.canManageLabSettings)}
          />

          <div>
            <h3 className="admin-subheading">{t('admin.settings.platformTitle')}</h3>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('admin.settings.col.key')}</th>
                    <th>{t('admin.settings.col.description')}</th>
                    <th>{t('admin.settings.col.value')}</th>
                    <th>{t('admin.settings.col.securityCritical')}</th>
                    <th className="col-actions">{t('admin.settings.col.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {systemSettings.map((s) => (
                    <tr key={s.settingKey}>
                      <td><code className="mono-code">{s.settingKey}</code></td>
                      <td>
                        {locale !== 'tr' && SYSTEM_SETTING_DESC_KEYS[s.settingKey]
                          ? t(SYSTEM_SETTING_DESC_KEYS[s.settingKey]!)
                          : s.description}
                      </td>
                      <td><code className="mono-code admin-wrap-code">{JSON.stringify(s.settingValue)}</code></td>
                      <td>{s.isSecurityCritical ? t('admin.settings.yes') : t('admin.settings.no')}</td>
                      <td className="col-actions">
                        {caps?.canManageSystemSettings && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={async () => {
                              const raw = window.prompt(
                                t('admin.settings.promptNewValue', { key: s.settingKey }),
                                JSON.stringify(s.settingValue)
                              );
                              if (raw === null) return;
                              try {
                                await updateAdminSystemSettingApi(s.settingKey, JSON.parse(raw));
                                setNotice(t('admin.settings.updatedNotice', { key: s.settingKey }));
                                await loadTabData();
                              } catch (err) {
                                setError(err instanceof Error ? err.message : t('admin.settings.updateError'));
                              }
                            }}
                          >
                            {t('admin.action.edit')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h3 className="admin-subheading">{t('admin.settings.labTitle')}</h3>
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
                    setNotice(t('admin.settings.labSavedNotice'));
                    await loadTabData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('admin.settings.labSaveError'));
                  }
                }}
                className="admin-inline-form"
              >
                <input required placeholder={t('admin.settings.keyPlaceholder')} value={newLabSetting.settingKey} onChange={(e) => setNewLabSetting({ ...newLabSetting, settingKey: e.target.value })} />
                <input required placeholder={t('admin.settings.valuePlaceholder')} value={newLabSetting.settingValue} onChange={(e) => setNewLabSetting({ ...newLabSetting, settingValue: e.target.value })} />
                <select value={newLabSetting.valueType} onChange={(e) => setNewLabSetting({ ...newLabSetting, valueType: e.target.value as 'string' | 'number' | 'boolean' | 'json' })}>
                  <option value="string">{t('admin.settings.typeString')}</option>
                  <option value="number">{t('admin.settings.typeNumber')}</option>
                  <option value="boolean">{t('admin.settings.typeBoolean')}</option>
                </select>
                <input required placeholder={t('admin.settings.descriptionPlaceholder')} value={newLabSetting.description} onChange={(e) => setNewLabSetting({ ...newLabSetting, description: e.target.value })} />
                <button type="submit" className="btn-primary">{t('admin.settings.saveLabBtn')}</button>
              </form>
            )}
            {labSettings.map((ls) => (
              <div key={ls.id} className="ui-feed-row">
                <code className="mono-code">{ls.settingKey}</code> = <strong className="mono-code">{JSON.stringify(ls.settingValue)}</strong> — {ls.description}
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'api_tokens' && <ApiTokensAndDocsPanel labId={labId} />}
      {subTab === 'integrations' && (
        <IntegrationsPanel
          labId={labId}
          canManage={Boolean(caps?.canManageLabSettings)}
        />
      )}
      {subTab === 'scheduler' && (
        <ScheduledJobsPanel
          labId={labId}
          canManage={
            Boolean(caps?.canManageLabSettings) ||
            caps?.activeLabRole === 'principal_investigator' ||
            caps?.activeLabRole === 'quality_manager'
          }
        />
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
