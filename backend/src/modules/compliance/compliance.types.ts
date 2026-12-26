import type { LabRole } from '../labs/labs.types.js';

export type SignatureEntityType =
  | 'eln_entry'
  | 'analytical_result'
  | 'controlled_document_version'
  | 'coa_report'
  | 'worklist';

export type SignatureMeaning = 'authored' | 'reviewed' | 'approved' | 'verified';

export interface ComplianceActor {
  sessionTokenHash: string;
  userId: string;
  userEmail: string;
  userFullName: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface LabComplianceSettings {
  labId: string;
  iso17025StrictMode: boolean;
  requireReauthForApproval: boolean;
  requireSignatureReason: boolean;
  coaHeaderText: string | null;
  coaFooterText: string | null;
  updatedByUserId: string | null;
  updatedAt: string | null;
}

export interface ElectronicSignatureItem {
  id: string;
  labId: string;
  entityType: SignatureEntityType;
  entityId: string;
  meaning: SignatureMeaning;
  reason: string | null;
  contentSha256: string;
  signedByUserId: string;
  signedByName: string;
  reauthVerified: boolean;
  signedAt: string;
}

export interface ElectronicSignatureVerificationResult {
  signatureId: string;
  valid: boolean;
  entityType: SignatureEntityType;
  entityId: string;
  meaning: SignatureMeaning;
  signedByName: string;
  signedAt: string;
  reauthVerified: boolean;
  signedContentSha256: string;
  currentContentSha256: string;
}

export interface InlineSignatureInput {
  password: string;
  reason?: string | null;
  meaning?: SignatureMeaning;
}
