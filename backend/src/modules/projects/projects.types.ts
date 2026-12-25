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

export interface CreateProjectInput {
  code: string;
  title: string;
  summary?: string | null | undefined;
  cropSpecies?: string | null | undefined;
  researchArea: string;
  status?: ProjectStatus | undefined;
  accessLevel?: ProjectAccessLevel | undefined;
  leadResearcherId?: string | undefined;
  startDate?: string | null | undefined;
  targetEndDate?: string | null | undefined;
}

export interface UpdateProjectInput {
  title?: string | undefined;
  summary?: string | null | undefined;
  cropSpecies?: string | null | undefined;
  researchArea?: string | undefined;
  status?: ProjectStatus | undefined;
  accessLevel?: ProjectAccessLevel | undefined;
  leadResearcherId?: string | undefined;
  startDate?: string | null | undefined;
  targetEndDate?: string | null | undefined;
}
