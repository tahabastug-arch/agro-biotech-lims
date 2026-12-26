import type { LabRole } from '../labs/labs.types.js';

export type InstrumentType =
  | 'qpcr'
  | 'spectrophotometer'
  | 'plate_reader'
  | 'hplc_gc'
  | 'balance'
  | 'general';

export type ParserFormat = 'delimited_table' | 'matrix_96' | 'key_value_txt' | 'json_path';
export type ParserDelimiter = ',' | ';' | '\t' | 'auto';
export type InstrumentImportTargetType = 'worklist' | 'dataset' | 'analytical_run';

export interface InstrumentParserActor {
  sessionTokenHash: string;
  userId: string;
  userEmail: string;
  userFullName: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null;
}

export interface ParserValueTransform {
  decimalSeparator?: '.' | ',' | 'auto';
  multiplier?: number;
  offset?: number;
  roundDecimals?: number;
  defaultAnalyte?: string;
  defaultUnit?: string;
  recordsPath?: string;
}

export interface ParserConfigSpec {
  format: ParserFormat;
  delimiter?: ParserDelimiter;
  skipRows?: number;
  headerRowIndex?: number;
  sampleCodeColumn?: string | null;
  valueColumn?: string | null;
  analyteColumn?: string | null;
  unitColumn?: string | null;
  wellColumn?: string | null;
  columnMap?: Record<string, string>;
  valueTransform?: ParserValueTransform;
}

export interface InstrumentParserProfileItem {
  id: string;
  labId: string;
  code: string;
  name: string;
  instrumentType: InstrumentType;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  analyticalMethodId: string | null;
  analyticalMethodCode: string | null;
  analyticalMethodName: string | null;
  format: ParserFormat;
  delimiter: ParserDelimiter;
  skipRows: number;
  headerRowIndex: number;
  sampleCodeColumn: string | null;
  valueColumn: string | null;
  analyteColumn: string | null;
  unitColumn: string | null;
  wellColumn: string | null;
  columnMap: Record<string, string>;
  valueTransform: ParserValueTransform;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface BuiltInInstrumentPreset {
  presetCode: string;
  name: string;
  description: string;
  instrumentType: InstrumentType;
  sampleFileName: string;
  sampleContent: string;
  config: ParserConfigSpec;
}

export interface ParsedInstrumentRow {
  rowIndex: number;
  sampleCode: string | null;
  plateRow: number | null;
  plateCol: number | null;
  plateLabel: string | null;
  analyteName: string | null;
  rawValue: string | null;
  numericValue: number | null;
  unitText: string | null;
  warnings: string[];
}

export interface PreviewInstrumentRow extends ParsedInstrumentRow {
  matchedSampleId: string | null;
  matchedSampleName: string | null;
  matchedWorklistItemId: string | null;
  matchStatus: 'matched' | 'unmatched' | 'well_only' | 'invalid';
}

export interface InstrumentImportWarning {
  rowIndex: number;
  code: string;
  message: string;
}

export interface InstrumentImportPreviewResponse {
  fileName: string;
  fileSha256: string;
  format: ParserFormat;
  detectedDelimiter: string | null;
  parsedRowCount: number;
  validRowCount: number;
  matchedSampleCount: number;
  unmatchedSampleCount: number;
  rows: PreviewInstrumentRow[];
  warnings: InstrumentImportWarning[];
}

export interface InstrumentImportLogItem {
  id: string;
  labId: string;
  profileId: string | null;
  profileCode: string | null;
  profileName: string | null;
  targetType: InstrumentImportTargetType;
  targetId: string;
  rawFileId: string | null;
  fileName: string;
  fileSha256: string;
  parsedRowCount: number;
  importedRowCount: number;
  skippedRowCount: number;
  warnings: InstrumentImportWarning[];
  importedBy: string;
  importedByName: string;
  importedAt: string;
}
