import type { LabRole } from '../labs/labs.types.js';

export type LabelTargetType =
  | 'sample'
  | 'inventory_lot'
  | 'in_vitro_culture'
  | 'equipment'
  | 'storage_container';

export type LabelFormat = 'pdf_a4' | 'zpl';
export type LabelBarcodeType = 'code128' | 'qr' | 'datamatrix';

export interface LabelActor {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  labCode: string;
  labName: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface LabelTemplateItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  targetType: LabelTargetType;
  format: LabelFormat;
  barcodeType: LabelBarcodeType;
  widthMm: number;
  heightMm: number;
  columnsPerRow: number;
  layoutConfig: Record<string, unknown>;
  isDefault: boolean;
  isActive: boolean;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface LabelRecordData {
  targetType: LabelTargetType;
  entityId: string;
  code: string;
  title: string;
  subtitle: string;
  detailLine: string;
  qrPayload: string;
}

export interface ScanResolvedMatch {
  entityType: LabelTargetType;
  entityId: string;
  code: string;
  title: string;
  subtitle: string | null;
  moduleTab: 'samples' | 'inventory' | 'plant_materials' | 'equipment';
  parentEntityId?: string | null;
  metadata: Record<string, unknown>;
}
