import { describe, expect, it } from 'vitest';
import {
  detectCsvDelimiter,
  parseCsvContent,
  sanitizeCsvCell,
} from '../../src/modules/datasets/datasets.csv.js';

describe('Y8 datasets CSV utilities unit tests', () => {
  it('detects semicolon delimiter and comma decimal separator', () => {
    const sample = 'sample_code;replicate_number;ROOT_LEN\nSMP-01;1;12,5\n';
    expect(detectCsvDelimiter(sample)).toEqual({
      delimiter: ';',
      ambiguous: false,
    });
    const parsed = parseCsvContent(sample);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.decimalSeparator).toBe(',');
  });

  it('parses UTF-8 BOM and RFC-4180 quoted fields with embedded delimiters and newlines', () => {
    const csv = '\uFEFFsample_code,notes\r\n"SMP-01","Satır 1\nSatır 2, virgüllü"\r\n"SMP-02","Normal ""alıntı"""\r\n';
    const parsed = parseCsvContent(csv, ',');
    expect(parsed.headers).toEqual(['sample_code', 'notes']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual(['SMP-01', 'Satır 1\nSatır 2, virgüllü']);
    expect(parsed.rows[1]).toEqual(['SMP-02', 'Normal "alıntı"']);
  });

  it('records duplicate headers in parsed CSV document', () => {
    const parsed = parseCsvContent('a,b,a\n1,2,3\n', ',');
    expect(parsed.duplicateHeaders).toEqual(['a']);
  });

  it('neutralizes CSV formula injection characters while preserving negative numbers and 0', () => {
    expect(sanitizeCsvCell('=SUM(A1:A2)', ',')).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell('+1+1', ',')).toBe("'+1+1");
    expect(sanitizeCsvCell('-cmd', ',')).toBe("'-cmd");
    expect(sanitizeCsvCell('@SUM(1,2)', ',')).toBe('"\'@SUM(1,2)"');
    expect(sanitizeCsvCell('-12.5', ',')).toBe('-12.5');
    expect(sanitizeCsvCell('0', ',')).toBe('0');
    expect(sanitizeCsvCell(null, ',')).toBe('');
    expect(sanitizeCsvCell('=1+1', ',')).toBe("'=1+1");
  });
});
