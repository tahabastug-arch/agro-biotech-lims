import { AppError } from '../../security/errors.js';
import { MAX_CSV_BYTES, MAX_CSV_ROWS, stripUtf8Bom } from '../shared/csv-utils.js';
import { formatPlateLabel, parsePlateLabel } from '../worklists/worklists.service.js';
import type {
  BuiltInInstrumentPreset,
  InstrumentImportWarning,
  ParsedInstrumentRow,
  ParserConfigSpec,
  ParserDelimiter,
  ParserValueTransform,
} from './instrument-parsers.types.js';

export const BUILT_IN_INSTRUMENT_PRESETS: readonly BuiltInInstrumentPreset[] = [
  {
    presetCode: 'NANODROP_UVVIS_TSV',
    name: 'NanoDrop / UV-Vis Spektrofotometre (TSV)',
    description: 'Sekme (TAB) ayrılmış nükleik asit / protein konsantrasyon ve 260/280 spektrum çıktısı.',
    instrumentType: 'spectrophotometer',
    sampleFileName: 'nanodrop_export.tsv',
    sampleContent:
      'Sample ID\tNucleic Acid(ng/uL)\tUnit\t260/280\nSMP-001\t142,8\tng/uL\t1,92\nSMP-002\t98,4\tng/uL\t1,87',
    config: {
      format: 'delimited_table',
      delimiter: '\t',
      skipRows: 0,
      headerRowIndex: 0,
      sampleCodeColumn: 'Sample ID',
      valueColumn: 'Nucleic Acid(ng/uL)',
      analyteColumn: null,
      unitColumn: 'Unit',
      wellColumn: null,
      columnMap: {},
      valueTransform: {
        decimalSeparator: 'auto',
        defaultAnalyte: 'Nucleic Acid',
        defaultUnit: 'ng/uL',
      },
    },
  },
  {
    presetCode: 'QPCR_CT_CSV',
    name: 'qPCR Ct / Cq Sonuç Tablosu (CSV)',
    description: '96/384-kuyulu gerçek zamanlı PCR cihazlarından çıkan Well, Sample, Target ve Ct sütunlu CSV dosyaları.',
    instrumentType: 'qpcr',
    sampleFileName: 'qpcr_ct_results.csv',
    sampleContent:
      'Well;Sample Name;Target Name;CT\nA1;SMP-001;ACT1;21,45\nA2;SMP-002;ACT1;23,12\nA3;NTC;ACT1;Undetermined',
    config: {
      format: 'delimited_table',
      delimiter: 'auto',
      skipRows: 0,
      headerRowIndex: 0,
      sampleCodeColumn: 'Sample Name',
      valueColumn: 'CT',
      analyteColumn: 'Target Name',
      unitColumn: null,
      wellColumn: 'Well',
      columnMap: {},
      valueTransform: {
        decimalSeparator: 'auto',
        defaultAnalyte: 'qPCR Ct',
        defaultUnit: 'Ct',
      },
    },
  },
  {
    presetCode: 'PLATE_READER_96_MATRIX',
    name: '96-Kuyulu Plaka Okuyucu (8×12 Matris)',
    description: 'A–H satırları ve 1–12 sütunlarıyla ELISA / absorbans / floresans plaka matrisi çıktısı.',
    instrumentType: 'plate_reader',
    sampleFileName: 'plate_reader_od450.csv',
    sampleContent:
      ',1,2,3,4\nA,0.112,0.458,0.892,1.245\nB,0.109,0.461,0.875,1.210',
    config: {
      format: 'matrix_96',
      delimiter: 'auto',
      skipRows: 0,
      headerRowIndex: 0,
      sampleCodeColumn: null,
      valueColumn: null,
      analyteColumn: null,
      unitColumn: null,
      wellColumn: null,
      columnMap: {},
      valueTransform: {
        decimalSeparator: 'auto',
        defaultAnalyte: 'OD450',
        defaultUnit: 'AU',
      },
    },
  },
  {
    presetCode: 'HPLC_PEAK_AREA_CSV',
    name: 'HPLC / GC Pik Alanı & Konsantrasyon (CSV)',
    description: 'Kromatografi sistemlerinden alınan numune kodu, bileşik adı, pik alanı/konsantrasyon ve birim tablosu.',
    instrumentType: 'hplc_gc',
    sampleFileName: 'hplc_peaks.csv',
    sampleContent:
      'Sample,Compound,Area,Units\nSMP-001,Kafein,12540.5,mAU*s\nSMP-002,Kafein,9820.25,mAU*s',
    config: {
      format: 'delimited_table',
      delimiter: 'auto',
      skipRows: 0,
      headerRowIndex: 0,
      sampleCodeColumn: 'Sample',
      valueColumn: 'Area',
      analyteColumn: 'Compound',
      unitColumn: 'Units',
      wellColumn: null,
      columnMap: {},
      valueTransform: {
        decimalSeparator: 'auto',
        defaultAnalyte: 'Pik Alanı',
        defaultUnit: 'mAU*s',
      },
    },
  },
];

export function findBuiltInPreset(presetCode: string): BuiltInInstrumentPreset | undefined {
  return BUILT_IN_INSTRUMENT_PRESETS.find(
    (p) => p.presetCode.toUpperCase() === presetCode.trim().toUpperCase()
  );
}

/**
 * Parses numeric strings supporting both Turkish decimal commas ("12,45", "1.234,56")
 * and standard dot decimals ("12.45", "1,234.56", scientific notation).
 */
export function parseInstrumentNumber(
  raw: string | number | null | undefined,
  transform?: ParserValueTransform
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return applyNumericTransform(raw, transform);
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'na' ||
    lower === 'n/a' ||
    lower === 'nan' ||
    lower === 'undetermined' ||
    lower === 'nd' ||
    lower === '-' ||
    lower === 'null'
  ) {
    return null;
  }

  // Strip surrounding spaces/non-breaking spaces inside numbers
  let normalized = trimmed.replace(/[\s\u00a0]/g, '');
  const mode = transform?.decimalSeparator ?? 'auto';

  if (mode === ',') {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (mode === '.') {
    normalized = normalized.replace(/,/g, '');
  } else {
    const hasComma = normalized.includes(',');
    const hasDot = normalized.includes('.');
    if (hasComma && hasDot) {
      // Whichever appears last is the decimal separator
      if (normalized.lastIndexOf(',') > normalized.lastIndexOf('.')) {
        normalized = normalized.replace(/\./g, '').replace(',', '.');
      } else {
        normalized = normalized.replace(/,/g, '');
      }
    } else if (hasComma) {
      const commaCount = (normalized.match(/,/g) ?? []).length;
      if (commaCount === 1) {
        normalized = normalized.replace(',', '.');
      } else {
        normalized = normalized.replace(/,/g, '');
      }
    }
  }

  // Validate numeric grammar strictly
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
    return null;
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return null;
  }
  return applyNumericTransform(num, transform);
}

function applyNumericTransform(val: number, transform?: ParserValueTransform): number {
  let out = val;
  if (typeof transform?.multiplier === 'number' && Number.isFinite(transform.multiplier)) {
    out *= transform.multiplier;
  }
  if (typeof transform?.offset === 'number' && Number.isFinite(transform.offset)) {
    out += transform.offset;
  }
  if (
    typeof transform?.roundDecimals === 'number' &&
    Number.isInteger(transform.roundDecimals) &&
    transform.roundDecimals >= 0 &&
    transform.roundDecimals <= 10
  ) {
    const factor = 10 ** transform.roundDecimals;
    out = Math.round(out * factor) / factor;
  }
  return out;
}

function detectDelimiterWithTab(sampleLine: string): ',' | ';' | '\t' {
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQuotes = false;
  for (let i = 0; i < sampleLine.length; i += 1) {
    const ch = sampleLine[i];
    if (ch === '"') {
      if (inQuotes && sampleLine[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === '\t') tabs += 1;
      else if (ch === ';') semis += 1;
      else if (ch === ',') commas += 1;
    }
  }
  if (tabs >= semis && tabs >= commas && tabs > 0) return '\t';
  if (semis >= commas && semis > 0) return ';';
  return ',';
}

function parseDelimitedRows(rawText: string, delimiter: ',' | ';' | '\t'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (rawText[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && rawText[i + 1] === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }

    if (rows.length > MAX_CSV_ROWS + 500) {
      throw new AppError(
        413,
        'INSTRUMENT_FILE_ROW_LIMIT',
        `Cihaz dosyası en fazla ${MAX_CSV_ROWS} satır içerebilir.`
      );
    }
  }

  if (inQuotes) {
    throw new AppError(400, 'MALFORMED_QUOTES', 'Cihaz dosyasında kapatılmamış tırnak işareti bulundu.');
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows;
}

function resolveColumnIndex(headers: string[], spec: string | null | undefined): number {
  if (!spec || !spec.trim()) return -1;
  const trimmed = spec.trim();
  const exactIdx = headers.findIndex((h) => h.trim().toLowerCase() === trimmed.toLowerCase());
  if (exactIdx >= 0) return exactIdx;
  // Support numeric 0-based column index fallback
  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10);
    if (idx >= 0 && idx < headers.length) return idx;
  }
  return -1;
}

function resolveJsonPathValue(obj: unknown, pathExpr: string | null | undefined): unknown {
  if (!pathExpr || !pathExpr.trim()) return undefined;
  const parts = pathExpr
    .trim()
    .replace(/^\$\.?/, '')
    .split('.')
    .filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    const arrayMatch = /^([^\[\]]+)\[(\d+)\]$/.exec(part);
    if (arrayMatch) {
      const key = arrayMatch[1]!;
      const idx = Number.parseInt(arrayMatch[2]!, 10);
      cur = (cur as Record<string, unknown>)[key];
      if (!Array.isArray(cur)) return undefined;
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

function parseDelimitedTableFormat(
  cleanText: string,
  config: ParserConfigSpec
): {
  rows: ParsedInstrumentRow[];
  warnings: InstrumentImportWarning[];
  detectedDelimiter: string;
} {
  const skipRows = Math.max(0, config.skipRows ?? 0);
  const headerRowIndex = Math.max(0, config.headerRowIndex ?? 0);
  const lines = cleanText.split(/\r?\n/);
  const effectiveLines = lines.slice(skipRows);
  const headerCandidateLine =
    effectiveLines[headerRowIndex] ??
    effectiveLines.find((l) => l.trim().length > 0) ??
    '';

  const explicitDelim: ParserDelimiter = config.delimiter ?? 'auto';
  const delimiter: ',' | ';' | '\t' =
    explicitDelim === 'auto' ? detectDelimiterWithTab(headerCandidateLine) : explicitDelim;

  const parsedAll = parseDelimitedRows(effectiveLines.join('\n'), delimiter);
  const headerRow = parsedAll[headerRowIndex];
  if (!headerRow || headerRow.every((c) => !c.trim())) {
    throw new AppError(400, 'INSTRUMENT_HEADER_MISSING', 'Belirtilen başlık satırında sütun başlığı bulunamadı.');
  }

  const colMap = config.columnMap ?? {};
  const sampleCol = resolveColumnIndex(headerRow, config.sampleCodeColumn ?? colMap.sampleCode);
  const valueCol = resolveColumnIndex(headerRow, config.valueColumn ?? colMap.value);
  const analyteCol = resolveColumnIndex(headerRow, config.analyteColumn ?? colMap.analyte);
  const unitCol = resolveColumnIndex(headerRow, config.unitColumn ?? colMap.unit);
  const wellCol = resolveColumnIndex(headerRow, config.wellColumn ?? colMap.well);

  const warnings: InstrumentImportWarning[] = [];
  if (valueCol === -1) {
    warnings.push({
      rowIndex: skipRows + headerRowIndex + 1,
      code: 'VALUE_COLUMN_NOT_FOUND',
      message: `Ölçüm değeri sütunu ("${config.valueColumn ?? colMap.value ?? ''}") başlık satırında bulunamadı.`,
    });
  }

  const rows: ParsedInstrumentRow[] = [];
  const dataRows = parsedAll.slice(headerRowIndex + 1);
  for (let i = 0; i < dataRows.length; i += 1) {
    const cells = dataRows[i]!;
    if (cells.every((c) => c.trim().length === 0)) continue;

    const lineNumber = skipRows + headerRowIndex + i + 2;
    const rowWarnings: string[] = [];
    const sampleCode = sampleCol >= 0 ? (cells[sampleCol]?.trim() || null) : null;
    const rawValue = valueCol >= 0 ? (cells[valueCol]?.trim() || null) : null;
    const analyteName =
      (analyteCol >= 0 ? cells[analyteCol]?.trim() || null : null) ??
      config.valueTransform?.defaultAnalyte ??
      null;
    const unitText =
      (unitCol >= 0 ? cells[unitCol]?.trim() || null : null) ??
      config.valueTransform?.defaultUnit ??
      null;

    let plateRow: number | null = null;
    let plateCol: number | null = null;
    let plateLabel: string | null = null;
    if (wellCol >= 0 && cells[wellCol]?.trim()) {
      const parsedWell = parsePlateLabel(cells[wellCol]!);
      if (parsedWell) {
        plateRow = parsedWell.plateRow;
        plateCol = parsedWell.plateCol;
        plateLabel = parsedWell.plateLabel;
      } else {
        rowWarnings.push(`Geçersiz kuyu koordinatı: "${cells[wellCol]}"`);
        warnings.push({
          rowIndex: lineNumber,
          code: 'INVALID_WELL_LABEL',
          message: `Satır ${lineNumber}: Geçersiz kuyu etiketi ("${cells[wellCol]}").`,
        });
      }
    }

    const numericValue = parseInstrumentNumber(rawValue, config.valueTransform);
    if (numericValue === null) {
      rowWarnings.push(`Sayısal değer ayrıştırılamadı ("${rawValue ?? ''}")`);
      warnings.push({
        rowIndex: lineNumber,
        code: 'NON_NUMERIC_VALUE',
        message: `Satır ${lineNumber}: Sayısal ölçüm değeri bulunamadı ("${rawValue ?? ''}").`,
      });
    }

    rows.push({
      rowIndex: lineNumber,
      sampleCode,
      plateRow,
      plateCol,
      plateLabel,
      analyteName,
      rawValue,
      numericValue,
      unitText,
      warnings: rowWarnings,
    });
  }

  return { rows, warnings, detectedDelimiter: delimiter };
}

function parseMatrix96Format(
  cleanText: string,
  config: ParserConfigSpec
): {
  rows: ParsedInstrumentRow[];
  warnings: InstrumentImportWarning[];
  detectedDelimiter: string;
} {
  const skipRows = Math.max(0, config.skipRows ?? 0);
  const lines = cleanText.split(/\r?\n/).slice(skipRows).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new AppError(400, 'EMPTY_MATRIX_FILE', 'Plaka matrisi verisi boş.');
  }

  const explicitDelim: ParserDelimiter = config.delimiter ?? 'auto';
  const delimiter: ',' | ';' | '\t' =
    explicitDelim === 'auto' ? detectDelimiterWithTab(lines[0]!) : explicitDelim;

  const grid = parseDelimitedRows(lines.join('\n'), delimiter);
  const warnings: InstrumentImportWarning[] = [];
  const rows: ParsedInstrumentRow[] = [];

  // Detect optional column header row (e.g. ['', '1', '2', ..., '12'])
  let colHeaders: number[] = [];
  let startRowIdx = 0;
  const firstCells = grid[0] ?? [];
  const candidateCols = firstCells.slice(1).map((c) => Number.parseInt(c.trim(), 10));
  if (
    candidateCols.length > 0 &&
    candidateCols.every((n) => Number.isInteger(n) && n >= 1 && n <= 24)
  ) {
    colHeaders = candidateCols;
    startRowIdx = 1;
  }

  const defaultAnalyte = config.valueTransform?.defaultAnalyte ?? 'OD';
  const defaultUnit = config.valueTransform?.defaultUnit ?? 'AU';

  let sequentialRow = 0;
  for (let rIdx = startRowIdx; rIdx < grid.length; rIdx += 1) {
    const cells = grid[rIdx]!;
    if (cells.every((c) => !c.trim())) continue;

    const firstCell = (cells[0] ?? '').trim().toUpperCase();
    let plateRow: number;
    let valueStartCol: number;

    if (/^[A-P]$/.test(firstCell)) {
      plateRow = firstCell.charCodeAt(0) - 64;
      valueStartCol = 1;
    } else {
      sequentialRow += 1;
      plateRow = sequentialRow;
      valueStartCol = 0;
    }

    if (plateRow < 1 || plateRow > 16) {
      warnings.push({
        rowIndex: skipRows + rIdx + 1,
        code: 'MATRIX_ROW_OUT_OF_BOUNDS',
        message: `Satır ${skipRows + rIdx + 1}: Plaka satırı desteklenen aralığın dışında (${firstCell || plateRow}).`,
      });
      continue;
    }

    for (let cOffset = valueStartCol; cOffset < cells.length; cOffset += 1) {
      const rawCell = cells[cOffset]?.trim() ?? '';
      if (!rawCell) continue;

      const colIdxPos = cOffset - valueStartCol;
      const plateCol = colHeaders[colIdxPos] ?? colIdxPos + 1;
      if (plateCol < 1 || plateCol > 24) continue;

      const plateLabel = formatPlateLabel(plateRow, plateCol);
      const numericValue = parseInstrumentNumber(rawCell, config.valueTransform);
      const rowWarnings: string[] = [];

      if (numericValue === null) {
        rowWarnings.push(`Kuyu ${plateLabel}: Sayısal olmayan değer ("${rawCell}")`);
        warnings.push({
          rowIndex: skipRows + rIdx + 1,
          code: 'NON_NUMERIC_WELL',
          message: `Kuyu ${plateLabel}: Sayısal değer ayrıştırılamadı ("${rawCell}").`,
        });
      }

      rows.push({
        rowIndex: skipRows + rIdx + 1,
        sampleCode: null,
        plateRow,
        plateCol,
        plateLabel,
        analyteName: defaultAnalyte,
        rawValue: rawCell,
        numericValue,
        unitText: defaultUnit,
        warnings: rowWarnings,
      });
    }
  }

  return { rows, warnings, detectedDelimiter: delimiter };
}

function parseKeyValueTxtFormat(
  cleanText: string,
  config: ParserConfigSpec
): {
  rows: ParsedInstrumentRow[];
  warnings: InstrumentImportWarning[];
  detectedDelimiter: string | null;
} {
  const skipRows = Math.max(0, config.skipRows ?? 0);
  const lines = cleanText.split(/\r?\n/).slice(skipRows);
  const colMap = config.columnMap ?? {};

  const sampleKey = (config.sampleCodeColumn ?? colMap.sampleCode ?? 'Sample').trim().toLowerCase();
  const valueKey = (config.valueColumn ?? colMap.value ?? 'Value').trim().toLowerCase();
  const analyteKey = (config.analyteColumn ?? colMap.analyte ?? 'Analyte').trim().toLowerCase();
  const unitKey = (config.unitColumn ?? colMap.unit ?? 'Unit').trim().toLowerCase();
  const wellKey = (config.wellColumn ?? colMap.well ?? 'Well').trim().toLowerCase();

  const blocks: Array<{ startLine: number; entries: Map<string, string> }> = [];
  let current: { startLine: number; entries: Map<string, string> } | null = null;

  const flushBlock = () => {
    if (current && current.entries.size > 0) {
      blocks.push(current);
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!.trim();
    const lineNumber = skipRows + i + 1;
    if (!rawLine || /^[-=*]{3,}$/.test(rawLine)) {
      flushBlock();
      continue;
    }
    const kvMatch = /^([^:=]+?)\s*[:=]\s*(.*)$/.exec(rawLine);
    if (!kvMatch) continue;

    const key = kvMatch[1]!.trim().toLowerCase();
    const val = kvMatch[2]!.trim();

    if (current && current.entries.has(key)) {
      // Repeated key starts a new record block
      flushBlock();
    }
    if (!current) {
      current = { startLine: lineNumber, entries: new Map() };
    }
    current.entries.set(key, val);
  }
  flushBlock();

  const warnings: InstrumentImportWarning[] = [];
  const rows: ParsedInstrumentRow[] = [];

  for (const block of blocks) {
    const rowWarnings: string[] = [];
    const sampleCode = block.entries.get(sampleKey) ?? null;
    const rawValue = block.entries.get(valueKey) ?? null;
    const analyteName =
      block.entries.get(analyteKey) ?? config.valueTransform?.defaultAnalyte ?? null;
    const unitText =
      block.entries.get(unitKey) ?? config.valueTransform?.defaultUnit ?? null;
    const rawWell = block.entries.get(wellKey) ?? null;

    let plateRow: number | null = null;
    let plateCol: number | null = null;
    let plateLabel: string | null = null;
    if (rawWell) {
      const parsedWell = parsePlateLabel(rawWell);
      if (parsedWell) {
        plateRow = parsedWell.plateRow;
        plateCol = parsedWell.plateCol;
        plateLabel = parsedWell.plateLabel;
      } else {
        rowWarnings.push(`Geçersiz kuyu etiketi: "${rawWell}"`);
        warnings.push({
          rowIndex: block.startLine,
          code: 'INVALID_WELL_LABEL',
          message: `Blok (satır ${block.startLine}): Geçersiz kuyu etiketi ("${rawWell}").`,
        });
      }
    }

    const numericValue = parseInstrumentNumber(rawValue, config.valueTransform);
    if (numericValue === null) {
      rowWarnings.push(`Sayısal değer ayrıştırılamadı ("${rawValue ?? ''}")`);
      warnings.push({
        rowIndex: block.startLine,
        code: 'NON_NUMERIC_VALUE',
        message: `Blok (satır ${block.startLine}): Sayısal ölçüm değeri bulunamadı.`,
      });
    }

    rows.push({
      rowIndex: block.startLine,
      sampleCode,
      plateRow,
      plateCol,
      plateLabel,
      analyteName,
      rawValue,
      numericValue,
      unitText,
      warnings: rowWarnings,
    });
  }

  return { rows, warnings, detectedDelimiter: ':' };
}

function parseJsonPathFormat(
  cleanText: string,
  config: ParserConfigSpec
): {
  rows: ParsedInstrumentRow[];
  warnings: InstrumentImportWarning[];
  detectedDelimiter: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanText);
  } catch {
    throw new AppError(400, 'INVALID_INSTRUMENT_JSON', 'Cihaz dosyası geçerli bir JSON belgesi değil.');
  }

  const colMap = config.columnMap ?? {};
  const recordsPath = colMap.recordsPath ?? config.valueTransform?.recordsPath ?? '';

  let records: unknown[];
  if (recordsPath.trim()) {
    const resolved = resolveJsonPathValue(parsed, recordsPath);
    if (Array.isArray(resolved)) {
      records = resolved;
    } else if (resolved !== undefined && resolved !== null) {
      records = [resolved];
    } else {
      throw new AppError(
        400,
        'JSON_RECORDS_PATH_NOT_FOUND',
        `JSON kayıt yolu ("${recordsPath}") dosya içinde bulunamadı.`
      );
    }
  } else if (Array.isArray(parsed)) {
    records = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const candidateKey = ['results', 'readings', 'measurements', 'data', 'items', 'wells'].find((k) =>
      Array.isArray(obj[k])
    );
    records = candidateKey ? (obj[candidateKey] as unknown[]) : [parsed];
  } else {
    throw new AppError(400, 'JSON_RECORDS_EMPTY', 'JSON dosyasında ayrıştırılabilir kayıt bulunamadı.');
  }

  const samplePath = config.sampleCodeColumn ?? colMap.sampleCode ?? 'sampleCode';
  const valuePath = config.valueColumn ?? colMap.value ?? 'value';
  const analytePath = config.analyteColumn ?? colMap.analyte ?? 'analyte';
  const unitPath = config.unitColumn ?? colMap.unit ?? 'unit';
  const wellPath = config.wellColumn ?? colMap.well ?? 'well';

  const warnings: InstrumentImportWarning[] = [];
  const rows: ParsedInstrumentRow[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const rowIndex = i + 1;
    const rowWarnings: string[] = [];

    const rawSample = resolveJsonPathValue(rec, samplePath);
    const rawVal = resolveJsonPathValue(rec, valuePath);
    const rawAnalyte = resolveJsonPathValue(rec, analytePath);
    const rawUnit = resolveJsonPathValue(rec, unitPath);
    const rawWell = resolveJsonPathValue(rec, wellPath);

    const sampleCode =
      rawSample !== undefined && rawSample !== null && String(rawSample).trim() !== ''
        ? String(rawSample).trim()
        : null;
    const rawValue = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : null;
    const analyteName =
      (rawAnalyte !== undefined && rawAnalyte !== null && String(rawAnalyte).trim() !== ''
        ? String(rawAnalyte).trim()
        : null) ??
      config.valueTransform?.defaultAnalyte ??
      null;
    const unitText =
      (rawUnit !== undefined && rawUnit !== null && String(rawUnit).trim() !== ''
        ? String(rawUnit).trim()
        : null) ??
      config.valueTransform?.defaultUnit ??
      null;

    let plateRow: number | null = null;
    let plateCol: number | null = null;
    let plateLabel: string | null = null;
    if (rawWell !== undefined && rawWell !== null && String(rawWell).trim() !== '') {
      const parsedWell = parsePlateLabel(String(rawWell));
      if (parsedWell) {
        plateRow = parsedWell.plateRow;
        plateCol = parsedWell.plateCol;
        plateLabel = parsedWell.plateLabel;
      } else {
        rowWarnings.push(`Geçersiz kuyu etiketi: "${String(rawWell)}"`);
        warnings.push({
          rowIndex,
          code: 'INVALID_WELL_LABEL',
          message: `Kayıt ${rowIndex}: Geçersiz kuyu etiketi ("${String(rawWell)}").`,
        });
      }
    }

    const numericValue = parseInstrumentNumber(
      typeof rawVal === 'number' ? rawVal : rawValue,
      config.valueTransform
    );
    if (numericValue === null) {
      rowWarnings.push(`Sayısal değer ayrıştırılamadı ("${rawValue ?? ''}")`);
      warnings.push({
        rowIndex,
        code: 'NON_NUMERIC_VALUE',
        message: `Kayıt ${rowIndex}: Sayısal ölçüm değeri ayrıştırılamadı.`,
      });
    }

    rows.push({
      rowIndex,
      sampleCode,
      plateRow,
      plateCol,
      plateLabel,
      analyteName,
      rawValue,
      numericValue,
      unitText,
      warnings: rowWarnings,
    });
  }

  return { rows, warnings, detectedDelimiter: null };
}

export function parseInstrumentFile(
  rawContent: string,
  config: ParserConfigSpec
): {
  rows: ParsedInstrumentRow[];
  warnings: InstrumentImportWarning[];
  detectedDelimiter: string | null;
} {
  const byteSize = Buffer.byteLength(rawContent, 'utf8');
  if (byteSize === 0) {
    throw new AppError(400, 'EMPTY_INSTRUMENT_FILE', 'Cihaz dosya içeriği boş olamaz.');
  }
  if (byteSize > MAX_CSV_BYTES) {
    throw new AppError(
      413,
      'INSTRUMENT_FILE_TOO_LARGE',
      `Cihaz dosyası azami boyut sınırını (${MAX_CSV_BYTES / (1024 * 1024)} MB) aşıyor.`
    );
  }

  const cleanText = stripUtf8Bom(rawContent);
  if (!cleanText.trim()) {
    throw new AppError(400, 'EMPTY_INSTRUMENT_FILE', 'Cihaz dosya içeriği boş olamaz.');
  }

  switch (config.format) {
    case 'delimited_table':
      return parseDelimitedTableFormat(cleanText, config);
    case 'matrix_96':
      return parseMatrix96Format(cleanText, config);
    case 'key_value_txt':
      return parseKeyValueTxtFormat(cleanText, config);
    case 'json_path':
      return parseJsonPathFormat(cleanText, config);
    default:
      throw new AppError(400, 'UNSUPPORTED_PARSER_FORMAT', `Desteklenmeyen ayrıştırıcı biçimi: ${String(config.format)}`);
  }
}
