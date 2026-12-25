export type ProjectStatus = 'planning' | 'active' | 'on_hold' | 'completed' | 'archived';
export type ProjectAccessLevel = 'lab_members' | 'restricted';
export type ProjectMemberRole = 'project_lead' | 'researcher' | 'analyst' | 'observer';

export interface ProjectSummaryItem {
  id: string;
  labId: string;
  labCode: string;
  labName: string;
  code: string;
  title: string;
  summary: string | null;
  cropSpecies: string | null;
  researchArea: string;
  status: ProjectStatus;
  accessLevel: ProjectAccessLevel;
  startDate: string | null;
  targetEndDate: string | null;
  leadResearcher: {
    id: string;
    fullName: string;
    title: string | null;
  };
  myProjectRole: ProjectMemberRole | null;
  updatedAt: string;
}
