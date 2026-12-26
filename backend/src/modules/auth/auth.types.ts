import type { LabRole, UserLabMembership } from '../labs/labs.types.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  title: string | null;
}

export interface ActiveLabContext {
  id: string;
  code: string;
  name: string;
  department: string;
  role: LabRole;
}

export interface SessionContext {
  sessionId: string;
  tokenHash: string;
  csrfTokenHash: string;
  expiresAt: string;
  authMethod?: 'session' | 'api_token';
  tokenScopes?: string[];
  apiTokenId?: string;
  user: AuthenticatedUser;
  activeLab: ActiveLabContext;
  memberships: UserLabMembership[];
}

export interface LoginResult {
  rawSessionToken: string;
  rawCsrfToken: string;
  context: SessionContext;
}
