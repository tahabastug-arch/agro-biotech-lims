export type LabRole =
  | 'lab_admin'
  | 'principal_investigator'
  | 'researcher'
  | 'analyst'
  | 'technician'
  | 'quality_manager'
  | 'viewer';

export interface UserLabMembership {
  labId: string;
  labCode: string;
  labName: string;
  department: string;
  role: LabRole;
  isPrimary: boolean;
}
