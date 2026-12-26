import { AppError } from '../../security/errors.js';

export const MAX_CSV_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_CSV_ROWS = 10_000;

export interface ParsedCsvDocument {
  delimiter: ',' | ';';
  delimiterAmbiguous: boolean;
  decimalSeparator: '.' | ',';
  decimalAmbiguous: boolean;
  headers: string[];
  duplicateHeaders: string[];
  rows: string[][];
}

/**
 * Strips UTF-8 BOM if present.
 */
export function stripUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Counts unquoted occurrences of candidate delimiter on the header line.
 */
export function detectCsvDelimiter(content: string): {
  delimiter: ',' | ';';
  ambiguous: boolean;
} {
  const clean = stripUtf8Bom(content);
  const firstLineEnd = clean.search(/\r?\n/);
  const firstLine = firstLineEnd === -1 ? clean : clean.slice(0, firstLineEnd);

  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === ',') commas += 1;
      else if (ch === ';') semis += 1;
    }
  }

  if (semis === 0 && commas === 0) {
    return { delimiter: ',', ambiguous: true };
  }
  if (semis > 0 && commas > 0 && semis === commas) {
    return { delimiter: ';', ambiguous: true };
  }
  return {
    delimiter: semis >= commas ? ';' : ',',
    ambiguous: false,
  };
}

/**
 * RFC-4180 compliant CSV parser with size and row bounds.
 */
export function parseCsvContent(
  rawContent: string,
  explicitDelimiter?: ',' | ';' | null
): ParsedCsvDocument {
  const byteSize = Buffer.byteLength(rawContent, 'utf8');
  if (byteSize > MAX_CSV_BYTES) {
    throw new AppError(
      413,
      'CSV_FILE_TOO_LARGE',
      `CSV dosyası azami boyut sınırını (${MAX_CSV_BYTES / (1024 * 1024)} MB) aşıyor.`
    );
  }

  const text = stripUtf8Bom(rawContent).trim();
  if (!text) {
    throw new AppError(400, 'EMPTY_CSV_FILE', 'CSV içeriği boş olamaz.');
  }

  const detected = detectCsvDelimiter(text);
  const delimiter: ',' | ';' = explicitDelimiter ?? detected.delimiter;

  const allRows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      currentRow.push(currentCell.trim());
      allRows.push(currentRow);
      currentRow = [];
      currentCell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell.trim());
      allRows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }

    if (allRows.length > MAX_CSV_ROWS + 1) {
      throw new AppError(
        413,
        'CSV_ROW_LIMIT_EXCEEDED',
        `CSV dosyası en fazla ${MAX_CSV_ROWS} veri satırı içerebilir.`
      );
    }
  }

  if (inQuotes) {
    throw new AppError(400, 'MALFORMED_CSV_QUOTES', 'CSV dosyasında kapatılmamış tırnak işareti var.');
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    allRows.push(currentRow);
  }

  const nonEmptyRows = allRows.filter((row) => row.some((c) => c.length > 0));
  if (nonEmptyRows.length === 0) {
    throw new AppError(400, 'EMPTY_CSV_FILE', 'CSV dosyasında başlık satırı bulunamadı.');
  }

  const headers = nonEmptyRows[0]!;
  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > MAX_CSV_ROWS) {
    throw new AppError(
      413,
      'CSV_ROW_LIMIT_EXCEEDED',
      `CSV dosyası en fazla ${MAX_CSV_ROWS} veri satırı içerebilir.`
    );
  }

  const seen = new Set<string>();
  const duplicateHeaders: string[] = [];
  for (const h of headers) {
    const key = h.toLowerCase();
    if (seen.has(key)) {
      duplicateHeaders.push(h);
    }
    seen.add(key);
  }

  let dotDecimals = 0;
  let commaDecimals = 0;
  for (const row of dataRows.slice(0, 100)) {
    for (const cell of row) {
      if (/^-?\d+\.\d+$/.test(cell)) dotDecimals += 1;
      else if (/^-?\d+,\d+$/.test(cell)) commaDecimals += 1;
    }
  }

  const decimalAmbiguous =
    (dotDecimals > 0 && commaDecimals > 0) || (dotDecimals === 0 && commaDecimals === 0);
  const decimalSeparator: '.' | ',' = commaDecimals > dotDecimals ? ',' : '.';

  return {
    delimiter,
    delimiterAmbiguous: explicitDelimiter ? false : detected.ambiguous,
    decimalSeparator,
    decimalAmbiguous,
    headers,
    duplicateHeaders,
    rows: dataRows,
  };
}

/**
 * Neutralizes Excel / spreadsheet CSV formula injection (=, +, -, @, tab, CR)
 * while preserving pure numeric values safely.
 */
export function sanitizeCsvCell(
  value: string | number | boolean | null | undefined,
  delimiter: ',' | ';' | '\t'
): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  const isPureNumber = /^-?\d+([.,]\d+)?([eE][+-]?\d+)?$/.test(str);
  const needsFormulaGuard = !isPureNumber && /^[=+\-@\t\r]/.test(str);
  const safe = needsFormulaGuard ? `'${str}` : str;

  if (
    safe.includes(delimiter) ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsvDocument(
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>,
  delimiter: ',' | ';' = ',',
  includeBom = true
): string {
  const lines = [
    headers.map((h) => sanitizeCsvCell(h, delimiter)).join(delimiter),
    ...rows.map((r) => r.map((cell) => sanitizeCsvCell(cell, delimiter)).join(delimiter)),
  ];
  return `${includeBom ? '\uFEFF' : ''}${lines.join('\r\n')}\r\n`;
}
