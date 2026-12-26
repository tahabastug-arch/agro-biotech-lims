import type { LabRole } from '../labs/labs.types.js';
import type { InlineSignatureInput } from '../compliance/compliance.types.js';

export type WorklistType = 'analytical_batch' | 'plate_96' | 'plate_384' | 'general_batch';
export type WorklistStatus = 'draft' | 'in_progress' | 'completed' | 'approved' | 'cancelled';
export type WellRole = 'sample' | 'blank' | 'standard' | 'control' | 'duplicate';
export type WorklistItemStatus = 'pending' | 'measured' | 'verified' | 'rejected';
export type WorklistQcFlag = 'pass' | 'warn' | 'fail' | 'not_evaluated';

export interface WorklistActor {
  sessionTokenHash: string;
  userId: string;
  userEmail: string;
  userFullName: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface WorklistSummaryItem {
  id: string;
  labId: string;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  activityId: string | null;
  code: string;
  title: string;
  worklistType: WorklistType;
  status: WorklistStatus;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  analyticalMethodId: string | null;
  analyticalMethodCode: string | null;
  analyticalMethodName: string | null;
  analyticalRunId: string | null;
  plateRows: number | null;
  plateCols: number | null;
  assignedTo: string | null;
  assignedToName: string | null;
  notes: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  totalItems: number;
  measuredCount: number;
  verifiedCount: number;
  failedQcCount: number;
}

export interface WorklistItemRecord {
  id: string;
  labId: string;
  worklistId: string;
  sequenceNo: number;
  plateRow: number | null;
  plateCol: number | null;
  plateLabel: string | null;
  wellRole: WellRole;
  sampleId: string | null;
  sampleCode: string | null;
  sampleName: string | null;
  analyteName: string | null;
  expectedValue: number | null;
  measuredValue: number | null;
  unitId: string | null;
  unitSymbol: string | null;
  unitText: string | null;
  status: WorklistItemStatus;
  qcFlag: WorklistQcFlag;
  analyticalResultId: string | null;
  notes: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface WorklistDetailResponse {
  worklist: WorklistSummaryItem;
  items: WorklistItemRecord[];
}

export interface CreateWorklistInput {
  code: string;
  title: string;
  worklistType?: WorklistType;
  projectId?: string | null;
  activityId?: string | null;
  equipmentId?: string | null;
  analyticalMethodId?: string | null;
  analyticalRunId?: string | null;
  plateRows?: number | null;
  plateCols?: number | null;
  assignedTo?: string | null;
  notes?: string | null;
}

export interface UpdateWorklistInput {
  title?: string;
  status?: WorklistStatus;
  projectId?: string | null;
  activityId?: string | null;
  equipmentId?: string | null;
  analyticalMethodId?: string | null;
  analyticalRunId?: string | null;
  assignedTo?: string | null;
  notes?: string | null;
  signature?: InlineSignatureInput | null;
}

export interface BulkAddWorklistItemInput {
  sampleId?: string | null;
  wellRole?: WellRole;
  plateRow?: number | null;
  plateCol?: number | null;
  plateLabel?: string | null;
  analyteName?: string | null;
  expectedValue?: number | null;
  measuredValue?: number | null;
  unitId?: string | null;
  unitText?: string | null;
  notes?: string | null;
}

export interface BulkAddWorklistItemsRequest {
  autoAssignPlate?: boolean;
  items: BulkAddWorklistItemInput[];
}

export interface BulkResultUpdateItemInput {
  itemId?: string;
  plateLabel?: string;
  plateRow?: number;
  plateCol?: number;
  measuredValue?: number | null;
  expectedValue?: number | null;
  analyteName?: string | null;
  unitId?: string | null;
  unitText?: string | null;
  status?: WorklistItemStatus;
  qcFlag?: WorklistQcFlag;
  wellRole?: WellRole;
  sampleId?: string | null;
  notes?: string | null;
}

export interface CommitWorklistToRunInput {
  analyticalRunId?: string | null;
  analyticalMethodId?: string | null;
  unitId?: string | null;
  includeStatuses?: WorklistItemStatus[];
  approveResults?: boolean;
  signature?: InlineSignatureInput | null;
}

export interface CommitWorklistToDatasetInput {
  datasetId: string;
  variableId?: string | null;
  autoCreateVariable?: boolean;
  includeStatuses?: WorklistItemStatus[];
  approveWorklist?: boolean;
  signature?: InlineSignatureInput | null;
}
