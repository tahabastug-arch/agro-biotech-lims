import type { LabRole } from '../labs/labs.types.js';

export type GovernanceRoleKey =
  | 'platform_admin'
  | 'lab_admin'
  | 'principal_investigator'
  | 'researcher'
  | 'analyst'
  | 'technician'
  | 'quality_manager'
  | 'viewer';

export type GovernanceModuleKey =
  | 'dashboard'
  | 'projects'
  | 'samples'
  | 'experiments'
  | 'eln'
  | 'protocols'
  | 'inventory'
  | 'equipment'
  | 'datasets'
  | 'analyses'
  | 'plant_materials'
  | 'quality'
  | 'controlled_documents'
  | 'user_management'
  | 'lab_management'
  | 'audit_logs'
  | 'system_settings';

export interface AdminActor {
  userId: string;
  labId: string;
  sessionTokenHash: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface AdminCapabilities {
  isPlatformAdmin: boolean;
  activeLabId: string;
  activeLabRole: LabRole;
  canAccessAdminPanel: boolean;
  canManageUsers: boolean;
  canManageLabs: boolean;
  canManageMemberships: boolean;
  canManageRoles: boolean;
  canManageProjectAccess: boolean;
  canManageSessions: boolean;
  canViewAuditLogs: boolean;
  canManageSystemSettings: boolean;
  canManageLabSettings: boolean;
}

export interface AdminOverviewSummary {
  totalUsersCount: number;
  activeUsersCount: number;
  totalLabsCount: number;
  activeLabsCount: number;
  activeSessionsCount: number;
  pendingInvitationsCount: number;
  recentAuditCount24h: number;
  unreadNotificationsCount: number;
}

export interface AdminUserItem {
  id: string;
  email: string;
  fullName: string;
  title: string | null;
  isActive: boolean;
  isPlatformAdmin: boolean;
  lastLoginAt: string | null;
  lastActivityAt: string | null;
  createdAt: string;
  updatedAt: string;
  labCount: number;
}

export interface AdminUserDetail {
  user: AdminUserItem;
  labMemberships: Array<{
    id: string;
    labId: string;
    labCode: string;
    labName: string;
    role: LabRole;
    isPrimary: boolean;
    isActive: boolean;
    joinedAt: string;
  }>;
  projectMemberships: Array<{
    id: string;
    projectId: string;
    projectCode: string;
    projectTitle: string;
    labId: string;
    projectRole: string;
    assignedAt: string;
  }>;
}

export interface AdminLabItem {
  id: string;
  code: string;
  name: string;
  department: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  memberCount: number;
  projectCount: number;
  adminNames: string[];
}

export interface AdminLabMembershipItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  userId: string;
  email: string;
  fullName: string;
  role: LabRole;
  isPrimary: boolean;
  isActive: boolean;
  joinedAt: string;
}

export interface AdminInvitationItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  email: string;
  fullName: string | null;
  role: LabRole;
  invitedByUserId: string;
  invitedByName: string;
  status: 'pending' | 'accepted' | 'declined' | 'revoked' | 'expired';
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface MembershipHistoryItem {
  id: string;
  labId: string;
  userId: string;
  userName: string;
  userEmail: string;
  action: string;
  previousRole: string | null;
  newRole: string | null;
  actorUserId: string;
  actorName: string;
  notes: string | null;
  createdAt: string;
}

export interface RolePermissionEntry {
  roleKey: GovernanceRoleKey;
  moduleKey: GovernanceModuleKey;
  canRead: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canArchive: boolean;
  canApprove: boolean;
  canManage: boolean;
  canExport: boolean;
  updatedAt: string;
}

export interface AdminProjectAccessItem {
  id: string;
  projectId: string;
  projectCode: string;
  projectTitle: string;
  accessLevel: string;
  labId: string;
  userId: string;
  userEmail: string;
  userName: string;
  projectRole: 'project_lead' | 'researcher' | 'analyst' | 'observer';
  assignedAt: string;
}

export interface ProjectAccessHistoryItem {
  id: string;
  projectId: string;
  projectCode: string;
  labId: string;
  userId: string;
  userName: string;
  action: string;
  previousRole: string | null;
  newRole: string | null;
  actorUserId: string;
  actorName: string;
  notes: string | null;
  createdAt: string;
}

export interface AdminSessionItem {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  activeLabId: string;
  activeLabCode: string;
  activeLabName: string;
  ipAddress: string | null;
  userAgent: string | null;
  expiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string;
  createdAt: string;
  status: 'active' | 'expired' | 'revoked';
}

export interface AdminAuditLogItem {
  id: string;
  labId: string | null;
  labCode: string | null;
  actorUserId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  eventType: string;
  entityType: string;
  entityId: string | null;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SystemSettingItem {
  settingKey: string;
  settingValue: unknown;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  scope: 'platform';
  description: string;
  minValue: number | null;
  maxValue: number | null;
  allowedValues: unknown[] | null;
  isSecurityCritical: boolean;
  updatedAt: string;
}

export interface LabSettingItem {
  id: string;
  labId: string;
  settingKey: string;
  settingValue: unknown;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  description: string;
  updatedAt: string;
}

export interface AdminNotificationItem {
  id: string;
  labId: string | null;
  notificationType: string;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}
