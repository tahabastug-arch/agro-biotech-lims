import type { LabRole } from '../labs/labs.types.js';

export type BulkImportEntity = 'samples' | 'inventory_items' | 'plant_materials' | 'equipment';

export interface BulkImportActor {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface BulkCsvRowError {
  rowNumber: number;
  field: string;
  code: string;
  message: string;
}

export interface BulkCsvPreviewRow {
  rowNumber: number;
  code: string;
  name: string;
  summary: string;
  valid: boolean;
}

export interface BulkCsvImportResult {
  entity: BulkImportEntity;
  dryRun: boolean;
  delimiter: ',' | ';';
  totalRows: number;
  validRows: number;
  errorCount: number;
  importedCount: number;
  createdIds: string[];
  preview: BulkCsvPreviewRow[];
  errors: BulkCsvRowError[];
}
