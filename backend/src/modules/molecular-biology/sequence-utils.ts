import { AppError } from '../../security/errors.js';
import type { ParsedSequencePreview, SequenceFormat } from './molecular-biology.types.js';

const IUPAC_GC_WEIGHT: Record<string, number> = {
  A: 0,
  T: 0,
  U: 0,
  W: 0,
  G: 1,
  C: 1,
  S: 1,
  R: 0.5,
  Y: 0.5,
  K: 0.5,
  M: 0.5,
  N: 0.5,
  B: 2 / 3,
  V: 2 / 3,
  D: 1 / 3,
  H: 1 / 3,
};

const VALID_IUPAC_REGEX = /^[ACGTRYSWKMBDHVNU]+$/;

const KNOWN_RESISTANCE_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'AmpR', pattern: /\b(ampr|ampicillin|bla|beta-lactamase)\b/i },
  { label: 'KanR', pattern: /\b(kanr|kanamycin|nptii|aph\(3'\)|neo)\b/i },
  { label: 'HygR', pattern: /\b(hygr|hygromycin|hpt|hph)\b/i },
  { label: 'SpecR', pattern: /\b(specr|spectinomycin|aadA)\b/i },
  { label: 'CmR', pattern: /\b(cmr|chloramphenicol|cat)\b/i },
  { label: 'TetR', pattern: /\b(tetr|tetracycline)\b/i },
  { label: 'Bar/Basta', pattern: /\b(bar|pat|glufosinate|basta)\b/i },
  { label: 'GentR', pattern: /\b(gentr|gentamicin|aacC1)\b/i },
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Strips whitespace, digits (common in sequence numbering), and normalizes to uppercase IUPAC bases.
 */
export function sanitizeIupacSequence(raw: string, maxLength = 2_000_000): string {
  const cleaned = raw.replace(/[\s\d-]+/g, '').toUpperCase();
  if (cleaned.length === 0) {
    throw new AppError(400, 'EMPTY_SEQUENCE', 'Sekans boş olamaz.');
  }
  if (cleaned.length > maxLength) {
    throw new AppError(
      400,
      'SEQUENCE_TOO_LONG',
      `Sekans uzunluğu izin verilen üst sınırı (${maxLength} bp) aşıyor.`
    );
  }
  if (!VALID_IUPAC_REGEX.test(cleaned)) {
    const invalidChars = Array.from(
      new Set(cleaned.split('').filter((ch) => !(ch in IUPAC_GC_WEIGHT)))
    ).slice(0, 8);
    throw new AppError(
      400,
      'INVALID_IUPAC_SEQUENCE',
      `Sekans geçersiz IUPAC baz karakterleri içeriyor: ${invalidChars.join(', ')}`
    );
  }
  return cleaned;
}

export function calculateGcPercent(cleanIupacSequence: string): number {
  if (cleanIupacSequence.length === 0) return 0;
  let gcSum = 0;
  for (const ch of cleanIupacSequence) {
    gcSum += IUPAC_GC_WEIGHT[ch] ?? 0;
  }
  return round2((gcSum / cleanIupacSequence.length) * 100);
}

/**
 * Pure TypeScript primer analyzer:
 * - Cleans & validates IUPAC bases
 * - Computes length_bp, IUPAC-weighted gc_percent
 * - Computes salt-adjusted Tm (°C) at default 50 mM Na+ (Sambrook & Russell for >= 14 bp,
 *   Wallace rule for short oligos < 14 bp).
 */
export function analyzePrimerSequence(
  rawSequence: string,
  options?: { naConcentrationMm?: number }
): {
  sequence5To3: string;
  lengthBp: number;
  gcPercent: number;
  tmCelsius: number;
} {
  const sequence5To3 = sanitizeIupacSequence(rawSequence, 2000);
  const lengthBp = sequence5To3.length;
  const gcPercent = calculateGcPercent(sequence5To3);
  const naMolar = (options?.naConcentrationMm ?? 50) / 1000;

  let tm: number;
  if (lengthBp < 14) {
    let gcCount = 0;
    for (const ch of sequence5To3) {
      gcCount += IUPAC_GC_WEIGHT[ch] ?? 0;
    }
    const atCount = lengthBp - gcCount;
    tm = 2 * atCount + 4 * gcCount;
  } else {
    // Salt-adjusted Marmur-Doty / Sambrook formula (default 50 mM Na+)
    tm = 81.5 + 16.6 * Math.log10(naMolar) + 0.41 * gcPercent - 600 / lengthBp;
  }

  return {
    sequence5To3,
    lengthBp,
    gcPercent,
    tmCelsius: round2(tm),
  };
}

function detectResistanceMarkers(text: string): string[] {
  const found: string[] = [];
  for (const item of KNOWN_RESISTANCE_PATTERNS) {
    if (item.pattern.test(text)) {
      found.push(item.label);
    }
  }
  return found;
}

function sanitizeCodeToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const cleaned = token
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Pure TypeScript parser for FASTA, GenBank (.gb / .gbk), and raw IUPAC nucleotide sequences.
 */
export function parseSequenceInput(
  rawContent: string,
  formatHint?: SequenceFormat | null
): ParsedSequencePreview {
  const text = rawContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) {
    throw new AppError(400, 'EMPTY_SEQUENCE', 'Ayrıştırılacak sekans içeriği boş olamaz.');
  }

  const detectedFormat: SequenceFormat =
    formatHint ??
    (/^\s*LOCUS\s+/m.test(text) || /^\s*ORIGIN\b/m.test(text)
      ? 'genbank'
      : text.startsWith('>')
        ? 'fasta'
        : 'raw');

  if (detectedFormat === 'genbank') {
    const lines = text.split('\n');
    let locusName: string | null = null;
    let isCircular = true;
    let definition: string | null = null;
    let accession: string | null = null;
    let inDefinition = false;
    let inOrigin = false;
    const originLines: string[] = [];

    for (const line of lines) {
      if (inOrigin) {
        if (/^\s*\/\//.test(line)) {
          break;
        }
        originLines.push(line);
        continue;
      }

      if (/^LOCUS\s+/.test(line)) {
        const tokens = line.trim().split(/\s+/);
        locusName = tokens[1] ?? null;
        if (/\blinear\b/i.test(line)) {
          isCircular = false;
        } else if (/\bcircular\b/i.test(line)) {
          isCircular = true;
        }
        inDefinition = false;
        continue;
      }

      if (/^DEFINITION\s+/.test(line)) {
        definition = line.replace(/^DEFINITION\s+/, '').trim();
        inDefinition = true;
        continue;
      }

      if (inDefinition) {
        if (/^\s{2,}/.test(line)) {
          definition = `${definition ?? ''} ${line.trim()}`.trim();
          continue;
        }
        inDefinition = false;
      }

      if (/^ACCESSION\s+/.test(line)) {
        const tokens = line.replace(/^ACCESSION\s+/, '').trim().split(/\s+/);
        accession = tokens[0] ?? null;
        continue;
      }

      if (/^ORIGIN\b/.test(line)) {
        inOrigin = true;
        continue;
      }
    }

    if (originLines.length === 0) {
      throw new AppError(
        400,
        'INVALID_GENBANK_FORMAT',
        'GenBank içeriğinde ORIGIN sekans bloğu bulunamadı.'
      );
    }

    const sequence = sanitizeIupacSequence(originLines.join(''));
    const gcPercent = calculateGcPercent(sequence);
    const detectedMarkers = detectResistanceMarkers(text);
    const suggestedCode = sanitizeCodeToken(accession ?? locusName);
    const suggestedName = definition?.replace(/\.$/, '') || locusName || accession || null;

    return {
      format: 'genbank',
      header: locusName,
      suggestedCode,
      suggestedName,
      definition,
      accession,
      isCircular,
      sequence,
      sizeBp: sequence.length,
      gcPercent,
      detectedMarkers,
    };
  }

  if (detectedFormat === 'fasta') {
    const lines = text.split('\n');
    let header: string | null = null;
    const seqParts: string[] = [];
    let sawFirstRecord = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith(';')) continue;
      if (line.startsWith('>')) {
        if (sawFirstRecord) {
          // Multi-FASTA: parse the primary record
          break;
        }
        header = line.slice(1).trim();
        sawFirstRecord = true;
        continue;
      }
      seqParts.push(line);
    }

    if (seqParts.length === 0) {
      throw new AppError(400, 'INVALID_FASTA_FORMAT', 'FASTA içeriğinde nükleotid sekansı bulunamadı.');
    }

    const sequence = sanitizeIupacSequence(seqParts.join(''));
    const gcPercent = calculateGcPercent(sequence);
    const headerTokens = header ? header.split(/\s+/) : [];
    const firstToken = headerTokens[0] ?? null;
    const restDescription = headerTokens.length > 1 ? headerTokens.slice(1).join(' ') : null;
    const isCircular = header ? !/\blinear\b/i.test(header) : true;
    const detectedMarkers = detectResistanceMarkers(header ?? '');

    return {
      format: 'fasta',
      header,
      suggestedCode: sanitizeCodeToken(firstToken),
      suggestedName: restDescription || firstToken || null,
      definition: header,
      accession: null,
      isCircular,
      sequence,
      sizeBp: sequence.length,
      gcPercent,
      detectedMarkers,
    };
  }

  // Raw IUPAC sequence
  const sequence = sanitizeIupacSequence(text);
  const gcPercent = calculateGcPercent(sequence);
  return {
    format: 'raw',
    header: null,
    suggestedCode: null,
    suggestedName: null,
    definition: null,
    accession: null,
    isCircular: true,
    sequence,
    sizeBp: sequence.length,
    gcPercent,
    detectedMarkers: [],
  };
}

/**
 * Exports a plasmid sequence in standard 60-character wrapped FASTA format.
 */
export function formatPlasmidAsFasta(params: {
  code: string;
  name: string;
  sizeBp?: number | null;
  isCircular?: boolean;
  backbone?: string | null;
  sequence: string;
}): string {
  const cleanSeq = sanitizeIupacSequence(params.sequence);
  const metaParts = [
    `${params.sizeBp ?? cleanSeq.length} bp`,
    params.isCircular === false ? 'linear' : 'circular',
  ];
  if (params.backbone) {
    metaParts.push(`backbone=${params.backbone}`);
  }
  const header = `>${params.code.trim()} ${params.name.trim()} | ${metaParts.join(' | ')}`;
  const wrapped: string[] = [];
  for (let i = 0; i < cleanSeq.length; i += 60) {
    wrapped.push(cleanSeq.slice(i, i + 60));
  }
  return `${header}\n${wrapped.join('\n')}\n`;
}
