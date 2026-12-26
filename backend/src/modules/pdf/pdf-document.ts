import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  DEFAULT_LOCALE,
  formatPdfTimestamp,
  type SupportedLocale,
} from '../shared/locale.js';
import { encodeCode128B } from './code128.js';
import {
  INTER_LATIN_400_WOFF_B64,
  INTER_LATIN_700_WOFF_B64,
  INTER_LATIN_EXT_400_WOFF_B64,
  INTER_LATIN_EXT_700_WOFF_B64,
} from './inter-font-data.js';
import { encodeQrCode } from './qrcode.js';
import {
  buildPdfWidthArray,
  buildToUnicodeCmap,
  parseTrueTypeFromWoffBase64,
  type ParsedTrueTypeFont,
} from './woff-to-ttf.js';

export const MM_TO_PT = 72 / 25.4;
export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;

type FontSlotKey = 'F1' | 'F2' | 'F3' | 'F4';

interface FontBank {
  F1: ParsedTrueTypeFont; // Inter Regular Latin
  F2: ParsedTrueTypeFont; // Inter Regular Latin-Ext (Ğ, ğ, Ş, ş, İ, ₺, ...)
  F3: ParsedTrueTypeFont; // Inter Bold Latin
  F4: ParsedTrueTypeFont; // Inter Bold Latin-Ext
}

let cachedFontBank: FontBank | null = null;

function getFontBank(): FontBank {
  if (!cachedFontBank) {
    cachedFontBank = {
      F1: parseTrueTypeFromWoffBase64('InterRegularLatin', INTER_LATIN_400_WOFF_B64),
      F2: parseTrueTypeFromWoffBase64('InterRegularLatinExt', INTER_LATIN_EXT_400_WOFF_B64),
      F3: parseTrueTypeFromWoffBase64('InterBoldLatin', INTER_LATIN_700_WOFF_B64),
      F4: parseTrueTypeFromWoffBase64('InterBoldLatinExt', INTER_LATIN_EXT_700_WOFF_B64),
    };
  }
  return cachedFontBank;
}

const SYMBOL_FALLBACKS: Record<string, string> = {
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '→': '->',
  '←': '<-',
  '✓': '[OK]',
  '✗': '[X]',
  '\u00A0': ' ',
  '\t': '  ',
};

function normalizeUnmappedChars(text: string): string {
  let out = '';
  for (const ch of text) {
    const mapped = SYMBOL_FALLBACKS[ch];
    out += mapped !== undefined ? mapped : ch;
  }
  return out;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export const PDF_COLORS = {
  ink: { r: 0.09, g: 0.13, b: 0.18 },
  muted: { r: 0.36, g: 0.42, b: 0.49 },
  accent: { r: 0.06, g: 0.46, b: 0.43 }, // Teal lab accent
  accentSoft: { r: 0.92, g: 0.97, b: 0.96 },
  border: { r: 0.83, g: 0.86, b: 0.9 },
  panelBg: { r: 0.96, g: 0.97, b: 0.98 },
  white: { r: 1, g: 1, b: 1 },
  black: { r: 0, g: 0, b: 0 },
  passBg: { r: 0.88, g: 0.97, b: 0.91 },
  passFg: { r: 0.07, g: 0.46, b: 0.24 },
  failBg: { r: 0.99, g: 0.89, b: 0.89 },
  failFg: { r: 0.72, g: 0.12, b: 0.12 },
  warnBg: { r: 0.99, g: 0.95, b: 0.85 },
  warnFg: { r: 0.62, g: 0.38, b: 0.04 },
} as const;

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

interface PageState {
  width: number;
  height: number;
  ops: string[];
}

/**
 * Low-level UTF-8 TrueType PDF document writer supporting Turkish characters,
 * vector graphics, tables, Code128 barcodes, and QR codes.
 */
export class Utf8PdfDocument {
  private readonly fonts: FontBank;
  private readonly pages: PageState[] = [];
  private readonly usedGids: Record<FontSlotKey, Map<number, number>> = {
    F1: new Map(),
    F2: new Map(),
    F3: new Map(),
    F4: new Map(),
  };

  constructor(private readonly defaultWidth = A4_WIDTH_PT, private readonly defaultHeight = A4_HEIGHT_PT) {
    this.fonts = getFontBank();
  }

  addPage(width = this.defaultWidth, height = this.defaultHeight): number {
    this.pages.push({ width, height, ops: [] });
    return this.pages.length - 1;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  getPageSize(pageIndex: number): { width: number; height: number } {
    const p = this.pages[pageIndex]!;
    return { width: p.width, height: p.height };
  }

  private resolveChar(ch: string, bold: boolean): { slot: FontSlotKey; gid: number; cp: number; width1000: number } {
    const primarySlot: FontSlotKey = bold ? 'F3' : 'F1';
    const extSlot: FontSlotKey = bold ? 'F4' : 'F2';
    const cp = ch.codePointAt(0) ?? 32;

    const primaryFont = this.fonts[primarySlot];
    const primaryGid = primaryFont.cmap.get(cp);
    if (primaryGid !== undefined && primaryGid > 0) {
      return {
        slot: primarySlot,
        gid: primaryGid,
        cp,
        width1000: primaryFont.widths1000[primaryGid] ?? 550,
      };
    }

    const extFont = this.fonts[extSlot];
    const extGid = extFont.cmap.get(cp);
    if (extGid !== undefined && extGid > 0) {
      return {
        slot: extSlot,
        gid: extGid,
        cp,
        width1000: extFont.widths1000[extGid] ?? 550,
      };
    }

    // Fallback to '?' in primary Latin font
    const qCp = 63;
    const qGid = primaryFont.cmap.get(qCp) ?? 0;
    return {
      slot: primarySlot,
      gid: qGid,
      cp: qCp,
      width1000: primaryFont.widths1000[qGid] ?? 550,
    };
  }

  measureText(rawText: string, fontSize: number, bold = false): number {
    const text = normalizeUnmappedChars(rawText);
    let total1000 = 0;
    for (const ch of text) {
      total1000 += this.resolveChar(ch, bold).width1000;
    }
    return (total1000 * fontSize) / 1000;
  }

  wrapText(rawText: string, maxWidth: number, fontSize: number, bold = false): string[] {
    const text = normalizeUnmappedChars(rawText);
    const paragraphs = text.split(/\r?\n/);
    const lines: string[] = [];

    for (const para of paragraphs) {
      if (!para.trim()) {
        lines.push('');
        continue;
      }
      const words = para.split(/\s+/);
      let current = '';
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (this.measureText(candidate, fontSize, bold) <= maxWidth) {
          current = candidate;
        } else if (!current) {
          // Hard-break long unbroken token (e.g. UUID or SHA-256)
          let chunk = '';
          for (const ch of word) {
            if (this.measureText(chunk + ch, fontSize, bold) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          lines.push(current);
          current = word;
          if (this.measureText(current, fontSize, bold) > maxWidth) {
            let chunk = '';
            for (const ch of current) {
              if (this.measureText(chunk + ch, fontSize, bold) > maxWidth && chunk) {
                lines.push(chunk);
                chunk = ch;
              } else {
                chunk += ch;
              }
            }
            current = chunk;
          }
        }
      }
      if (current) lines.push(current);
    }

    return lines;
  }

  /**
   * Draws a filled and/or stroked rectangle using TOP-LEFT coordinates (`x`, `yTop`, `w`, `h`).
   */
  drawRect(
    pageIndex: number,
    x: number,
    yTop: number,
    w: number,
    h: number,
    opts?: { fill?: RgbColor; stroke?: RgbColor; lineWidth?: number }
  ): void {
    const page = this.pages[pageIndex]!;
    const yPdf = page.height - yTop - h;
    const ops: string[] = ['q'];
    if (opts?.fill) {
      ops.push(`${fmtNum(opts.fill.r)} ${fmtNum(opts.fill.g)} ${fmtNum(opts.fill.b)} rg`);
    }
    if (opts?.stroke) {
      ops.push(`${fmtNum(opts.stroke.r)} ${fmtNum(opts.stroke.g)} ${fmtNum(opts.stroke.b)} RG`);
      ops.push(`${fmtNum(opts.lineWidth ?? 0.6)} w`);
    }
    ops.push(`${fmtNum(x)} ${fmtNum(yPdf)} ${fmtNum(w)} ${fmtNum(h)} re`);
    if (opts?.fill && opts?.stroke) ops.push('B');
    else if (opts?.fill) ops.push('f');
    else if (opts?.stroke) ops.push('S');
    ops.push('Q');
    page.ops.push(ops.join(' '));
  }

  drawLine(
    pageIndex: number,
    x1: number,
    y1Top: number,
    x2: number,
    y2Top: number,
    color: RgbColor = PDF_COLORS.border,
    lineWidth = 0.6
  ): void {
    const page = this.pages[pageIndex]!;
    const y1 = page.height - y1Top;
    const y2 = page.height - y2Top;
    page.ops.push(
      `q ${fmtNum(color.r)} ${fmtNum(color.g)} ${fmtNum(color.b)} RG ${fmtNum(lineWidth)} w ${fmtNum(x1)} ${fmtNum(y1)} m ${fmtNum(x2)} ${fmtNum(y2)} l S Q`
    );
  }

  /**
   * Draws UTF-8 text at TOP-LEFT baseline (`x`, `yTop` where yTop is top of line box).
   */
  drawText(
    pageIndex: number,
    rawText: string,
    x: number,
    yTop: number,
    opts?: {
      size?: number;
      bold?: boolean;
      color?: RgbColor;
      align?: 'left' | 'center' | 'right';
      maxWidth?: number;
    }
  ): void {
    const page = this.pages[pageIndex]!;
    const size = opts?.size ?? 10;
    const bold = opts?.bold ?? false;
    const color = opts?.color ?? PDF_COLORS.ink;
    let text = normalizeUnmappedChars(rawText);

    if (opts?.maxWidth && opts.maxWidth > 0) {
      while (text.length > 1 && this.measureText(text, size, bold) > opts.maxWidth) {
        text = `${text.slice(0, -2)}…`;
        if (!this.fonts[bold ? 'F3' : 'F1'].cmap.has(0x2026)) {
          text = `${text.slice(0, -1)}..`;
        }
      }
    }

    let startX = x;
    if (opts?.align === 'center' && opts.maxWidth) {
      const w = this.measureText(text, size, bold);
      startX = x + Math.max(0, (opts.maxWidth - w) / 2);
    } else if (opts?.align === 'right' && opts.maxWidth) {
      const w = this.measureText(text, size, bold);
      startX = x + Math.max(0, opts.maxWidth - w);
    }

    // Baseline offset from top of text box (~0.82 * fontSize)
    const yBaselinePdf = page.height - (yTop + size * 0.82);

    // Group consecutive glyphs by font slot (Latin vs Latin-Ext)
    const runs: Array<{ slot: FontSlotKey; hex: string; widthPt: number }> = [];
    for (const ch of text) {
      const resolved = this.resolveChar(ch, bold);
      this.usedGids[resolved.slot].set(resolved.gid, resolved.cp);
      const gidHex = resolved.gid.toString(16).toUpperCase().padStart(4, '0');
      const charWidthPt = (resolved.width1000 * size) / 1000;
      const prev = runs[runs.length - 1];
      if (prev && prev.slot === resolved.slot) {
        prev.hex += gidHex;
        prev.widthPt += charWidthPt;
      } else {
        runs.push({ slot: resolved.slot, hex: gidHex, widthPt: charWidthPt });
      }
    }

    if (runs.length === 0) return;

    const ops: string[] = [
      'q',
      `${fmtNum(color.r)} ${fmtNum(color.g)} ${fmtNum(color.b)} rg`,
      'BT',
    ];
    let curX = startX;
    for (const run of runs) {
      ops.push(`/${run.slot} ${fmtNum(size)} Tf`);
      ops.push(`1 0 0 1 ${fmtNum(curX)} ${fmtNum(yBaselinePdf)} Tm`);
      ops.push(`<${run.hex}> Tj`);
      curX += run.widthPt;
    }
    ops.push('ET', 'Q');
    page.ops.push(ops.join(' '));
  }

  drawCode128(
    pageIndex: number,
    value: string,
    x: number,
    yTop: number,
    width: number,
    height: number
  ): void {
    const page = this.pages[pageIndex]!;
    const { modules } = encodeCode128B(value);
    if (modules.length === 0) return;

    const moduleWidth = width / modules.length;
    const yPdf = page.height - yTop - height;
    const ops: string[] = ['q', '0 0 0 rg'];

    let i = 0;
    while (i < modules.length) {
      if (!modules[i]) {
        i += 1;
        continue;
      }
      const start = i;
      while (i < modules.length && modules[i]) i += 1;
      const bx = x + start * moduleWidth;
      const bw = (i - start) * moduleWidth;
      ops.push(`${fmtNum(bx)} ${fmtNum(yPdf)} ${fmtNum(bw)} ${fmtNum(height)} re f`);
    }

    ops.push('Q');
    page.ops.push(ops.join(' '));
  }

  drawQrCode(
    pageIndex: number,
    value: string,
    x: number,
    yTop: number,
    sizePt: number
  ): void {
    const page = this.pages[pageIndex]!;
    const qr = encodeQrCode(value);
    const quiet = 1;
    const totalModules = qr.size + quiet * 2;
    const cell = sizePt / totalModules;

    // White quiet zone background
    this.drawRect(pageIndex, x, yTop, sizePt, sizePt, { fill: PDF_COLORS.white });

    const ops: string[] = ['q', '0 0 0 rg'];
    for (let r = 0; r < qr.size; r += 1) {
      for (let c = 0; c < qr.size; c += 1) {
        if (!qr.modules[r]![c]) continue;
        const rx = x + (c + quiet) * cell;
        const ryTop = yTop + (r + quiet) * cell;
        const ryPdf = page.height - ryTop - cell;
        ops.push(`${fmtNum(rx)} ${fmtNum(ryPdf)} ${fmtNum(cell + 0.05)} ${fmtNum(cell + 0.05)} re f`);
      }
    }
    ops.push('Q');
    page.ops.push(ops.join(' '));
  }

  toBuffer(): Buffer {
    if (this.pages.length === 0) {
      this.addPage();
    }

    // Object numbering plan:
    // 1: Catalog
    // 2: Pages
    // For each font slot F1..F4 (5 objects each = 20 objects, IDs 3..22):
    //   base+0: Type0 Font
    //   base+1: CIDFontType2
    //   base+2: FontDescriptor
    //   base+3: FontFile2 stream
    //   base+4: ToUnicode CMap stream
    // Pages start at object 23 (2 objects per page: Page + Content stream)
    const fontSlots: FontSlotKey[] = ['F1', 'F2', 'F3', 'F4'];
    const fontObjMap = new Map<FontSlotKey, number>();
    const objects: Buffer[] = [];

    const addObj = (id: number, body: Buffer | string) => {
      const header = Buffer.from(`${id} 0 obj\n`, 'utf8');
      const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
      const footer = Buffer.from('\nendobj\n', 'utf8');
      objects[id - 1] = Buffer.concat([header, payload, footer]);
    };

    const addStreamObj = (id: number, dictEntries: string, streamBytes: Buffer) => {
      const prefix = Buffer.from(
        `${id} 0 obj\n<< ${dictEntries} /Length ${streamBytes.length} >>\nstream\n`,
        'utf8'
      );
      const suffix = Buffer.from('\nendstream\nendobj\n', 'utf8');
      objects[id - 1] = Buffer.concat([prefix, streamBytes, suffix]);
    };

    let nextId = 3;
    for (const slot of fontSlots) {
      const font = this.fonts[slot];
      const usedMap = this.usedGids[slot];
      // Ensure at least space (GID for 0x20 or GID 0) exists so ToUnicode/W are never empty
      if (usedMap.size === 0) {
        const spaceGid = font.cmap.get(32) ?? 0;
        usedMap.set(spaceGid, 32);
      }

      const type0Id = nextId++;
      const cidId = nextId++;
      const descId = nextId++;
      const file2Id = nextId++;
      const toUnicodeId = nextId++;

      fontObjMap.set(slot, type0Id);

      const psName = `ABLIMS+${font.name}`;
      const usedGidSet = new Set(usedMap.keys());
      const widthsStr = buildPdfWidthArray(usedGidSet, font.widths1000);
      const toUnicodeStr = buildToUnicodeCmap(usedMap);
      const toUnicodeCompressed = zlib.deflateSync(Buffer.from(toUnicodeStr, 'utf8'), { level: 6 });

      addObj(
        type0Id,
        `<< /Type /Font /Subtype /Type0 /BaseFont /${psName} /Encoding /Identity-H /DescendantFonts [${cidId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`
      );
      addObj(
        cidId,
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${psName} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descId} 0 R /DW 600 /W ${widthsStr} /CIDToGIDMap /Identity >>`
      );
      addObj(
        descId,
        `<< /Type /FontDescriptor /FontName /${psName} /Flags 32 /FontBBox [${font.bbox.join(' ')}] /ItalicAngle 0 /Ascent ${font.ascent} /Descent ${font.descent} /CapHeight ${font.capHeight} /StemV 80 /FontFile2 ${file2Id} 0 R >>`
      );
      addStreamObj(
        file2Id,
        `/Filter /FlateDecode /Length1 ${font.ttfBuffer.length}`,
        font.compressedTtfBuffer
      );
      addStreamObj(toUnicodeId, '/Filter /FlateDecode', toUnicodeCompressed);
    }

    const fontResources = fontSlots.map((slot) => `/${slot} ${fontObjMap.get(slot)} 0 R`).join(' ');
    const pageIds: number[] = [];

    for (const page of this.pages) {
      const pageId = nextId++;
      const contentId = nextId++;
      pageIds.push(pageId);

      const contentBytes = zlib.deflateSync(Buffer.from(page.ops.join('\n'), 'utf8'), { level: 6 });
      addObj(
        pageId,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtNum(page.width)} ${fmtNum(page.height)}] /Resources << /Font << ${fontResources} >> >> /Contents ${contentId} 0 R >>`
      );
      addStreamObj(contentId, '/Filter /FlateDecode', contentBytes);
    }

    addObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    addObj(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);

    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary')];
    let byteOffset = chunks[0]!.length;
    const offsets: number[] = [0];

    for (const obj of objects) {
      offsets.push(byteOffset);
      chunks.push(obj);
      byteOffset += obj.length;
    }

    const xrefOffset = byteOffset;
    const xrefLines: string[] = [
      `xref`,
      `0 ${objects.length + 1}`,
      '0000000000 65535 f ',
    ];
    for (let i = 1; i < offsets.length; i += 1) {
      xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `);
    }
    xrefLines.push(
      'trailer',
      `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
      'startxref',
      String(xrefOffset),
      '%%EOF',
      ''
    );

    chunks.push(Buffer.from(xrefLines.join('\n'), 'utf8'));
    return Buffer.concat(chunks);
  }
}

// ============================================================================
// High-level Structured Report PDF Builder (CoA, ELN, Experiment, Workflows)
// ============================================================================

export interface PdfKeyValueItem {
  label: string;
  value: string;
}

export interface PdfTableColumn {
  header: string;
  width: number;
  align?: 'left' | 'center' | 'right';
}

export interface PdfTableRow {
  cells: string[];
  badgeColumnIndex?: number;
  badgeTone?: 'pass' | 'fail' | 'warn' | 'neutral';
}

export interface PdfSignatureBlock {
  signedByName: string;
  meaning: string;
  reason?: string | null;
  reauthVerified: boolean;
  signedAt: string;
  contentSha256: string;
}

export interface StructuredPdfSection {
  title: string;
  paragraphs?: string[];
  keyValues?: PdfKeyValueItem[];
  table?: {
    columns: PdfTableColumn[];
    rows: PdfTableRow[];
  };
}

export interface StructuredPdfReportInput {
  documentCode: string;
  title: string;
  subtitle?: string | null;
  labName: string;
  labCode: string;
  labDepartment?: string | null;
  customHeaderText?: string | null;
  customFooterText?: string | null;
  generatedAt: string;
  generatedBy?: string | null;
  verificationPayload: string;
  contentHashSource: unknown;
  metadata?: PdfKeyValueItem[];
  sections: StructuredPdfSection[];
  signatures?: PdfSignatureBlock[];
  locale?: SupportedLocale;
}

export function computeCanonicalSha256(value: unknown): string {
  const canonicalize = (v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    if (Array.isArray(v)) return v.map(canonicalize);
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const val = (v as Record<string, unknown>)[k];
        if (val !== undefined) {
          sorted[k] = canonicalize(val);
        }
      }
      return sorted;
    }
    return v;
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize(value)), 'utf8')
    .digest('hex');
}

export function buildStructuredReportPdf(input: StructuredPdfReportInput): {
  buffer: Buffer;
  contentSha256: string;
} {
  const locale: SupportedLocale = input.locale ?? DEFAULT_LOCALE;
  const isEn = locale === 'en';
  const formattedGeneratedAt = formatPdfTimestamp(input.generatedAt, locale);
  const contentSha256 = computeCanonicalSha256(input.contentHashSource);
  const doc = new Utf8PdfDocument(A4_WIDTH_PT, A4_HEIGHT_PT);
  const marginX = 36;
  const contentWidth = A4_WIDTH_PT - marginX * 2;
  const footerReserve = 78;
  const maxY = A4_HEIGHT_PT - footerReserve;

  let pageIdx = doc.addPage();
  let y = 32;

  const drawPageChrome = (pIdx: number, isFirstPage: boolean) => {
    // Top accent bar
    doc.drawRect(pIdx, 0, 0, A4_WIDTH_PT, 6, { fill: PDF_COLORS.accent });

    if (isFirstPage) {
      // Header banner
      doc.drawRect(pIdx, marginX, 18, contentWidth, 68, {
        fill: PDF_COLORS.panelBg,
        stroke: PDF_COLORS.border,
        lineWidth: 0.6,
      });
      doc.drawText(pIdx, `${input.labCode} — ${input.labName}`, marginX + 12, 26, {
        size: 9,
        bold: true,
        color: PDF_COLORS.accent,
        maxWidth: contentWidth - 150,
      });
      if (input.labDepartment) {
        doc.drawText(pIdx, input.labDepartment, marginX + 12, 38, {
          size: 8,
          color: PDF_COLORS.muted,
          maxWidth: contentWidth - 150,
        });
      }
      doc.drawText(pIdx, input.title, marginX + 12, 51, {
        size: 13.5,
        bold: true,
        color: PDF_COLORS.ink,
        maxWidth: contentWidth - 150,
      });
      if (input.subtitle) {
        doc.drawText(pIdx, input.subtitle, marginX + 12, 69, {
          size: 8.5,
          color: PDF_COLORS.muted,
          maxWidth: contentWidth - 150,
        });
      }

      // Document code & timestamp right block
      doc.drawText(pIdx, input.documentCode, marginX + contentWidth - 138, 28, {
        size: 8.5,
        bold: true,
        color: PDF_COLORS.ink,
        align: 'right',
        maxWidth: 126,
      });
      doc.drawText(pIdx, formattedGeneratedAt, marginX + contentWidth - 138, 42, {
        size: 7.5,
        color: PDF_COLORS.muted,
        align: 'right',
        maxWidth: 126,
      });
      if (input.generatedBy) {
        doc.drawText(pIdx, input.generatedBy, marginX + contentWidth - 138, 54, {
          size: 7.5,
          color: PDF_COLORS.muted,
          align: 'right',
          maxWidth: 126,
        });
      }
      return 96;
    }

    doc.drawText(pIdx, `${input.labCode} · ${input.title} (${input.documentCode})`, marginX, 16, {
      size: 8,
      bold: true,
      color: PDF_COLORS.muted,
      maxWidth: contentWidth,
    });
    doc.drawLine(pIdx, marginX, 30, A4_WIDTH_PT - marginX, 30, PDF_COLORS.border, 0.5);
    return 40;
  };

  y = drawPageChrome(pageIdx, true);

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > maxY) {
      pageIdx = doc.addPage();
      y = drawPageChrome(pageIdx, false);
    }
  };

  // Optional custom CoA header text
  if (input.customHeaderText?.trim()) {
    const headerLines = doc.wrapText(input.customHeaderText.trim(), contentWidth - 16, 8.5, false);
    const boxH = headerLines.length * 11 + 10;
    ensureSpace(boxH + 8);
    doc.drawRect(pageIdx, marginX, y, contentWidth, boxH, {
      fill: PDF_COLORS.accentSoft,
      stroke: PDF_COLORS.border,
      lineWidth: 0.4,
    });
    let ly = y + 5;
    for (const line of headerLines) {
      doc.drawText(pageIdx, line, marginX + 8, ly, { size: 8.5, color: PDF_COLORS.ink });
      ly += 11;
    }
    y += boxH + 8;
  }

  // Top-level metadata grid (2 columns)
  if (input.metadata && input.metadata.length > 0) {
    const colW = contentWidth / 2;
    const rows = Math.ceil(input.metadata.length / 2);
    const rowH = 22;
    ensureSpace(rows * rowH + 10);

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < 2; c += 1) {
        const item = input.metadata[r * 2 + c];
        if (!item) continue;
        const cx = marginX + c * colW;
        doc.drawRect(pageIdx, cx, y, colW, rowH, {
          fill: r % 2 === 0 ? PDF_COLORS.white : PDF_COLORS.panelBg,
          stroke: PDF_COLORS.border,
          lineWidth: 0.4,
        });
        doc.drawText(pageIdx, item.label, cx + 6, y + 3, {
          size: 7,
          bold: true,
          color: PDF_COLORS.muted,
          maxWidth: colW - 12,
        });
        doc.drawText(pageIdx, item.value || '—', cx + 6, y + 11.5, {
          size: 8.5,
          color: PDF_COLORS.ink,
          maxWidth: colW - 12,
        });
      }
      y += rowH;
    }
    y += 10;
  }

  // Render sections
  for (const section of input.sections) {
    ensureSpace(28);
    doc.drawText(pageIdx, section.title, marginX, y, {
      size: 10.5,
      bold: true,
      color: PDF_COLORS.accent,
    });
    y += 15;
    doc.drawLine(pageIdx, marginX, y, A4_WIDTH_PT - marginX, y, PDF_COLORS.accent, 0.8);
    y += 6;

    if (section.keyValues && section.keyValues.length > 0) {
      const colW = contentWidth / 2;
      const rows = Math.ceil(section.keyValues.length / 2);
      for (let r = 0; r < rows; r += 1) {
        ensureSpace(22);
        for (let c = 0; c < 2; c += 1) {
          const kv = section.keyValues[r * 2 + c];
          if (!kv) continue;
          const cx = marginX + c * colW;
          doc.drawText(pageIdx, `${kv.label}:`, cx + 2, y, {
            size: 7.5,
            bold: true,
            color: PDF_COLORS.muted,
            maxWidth: colW - 6,
          });
          doc.drawText(pageIdx, kv.value || '—', cx + 2, y + 9, {
            size: 8.5,
            color: PDF_COLORS.ink,
            maxWidth: colW - 6,
          });
        }
        y += 22;
      }
      y += 4;
    }

    if (section.paragraphs && section.paragraphs.length > 0) {
      for (const para of section.paragraphs) {
        const wrapped = doc.wrapText(para, contentWidth, 8.8, false);
        for (const line of wrapped) {
          ensureSpace(12.5);
          doc.drawText(pageIdx, line, marginX, y, { size: 8.8, color: PDF_COLORS.ink });
          y += 12;
        }
        y += 4;
      }
    }

    if (section.table && section.table.columns.length > 0) {
      const cols = section.table.columns;
      const totalDeclared = cols.reduce((acc, col) => acc + col.width, 0);
      const colWidths = cols.map((col) => (col.width / totalDeclared) * contentWidth);

      const drawTableHeader = () => {
        ensureSpace(20);
        doc.drawRect(pageIdx, marginX, y, contentWidth, 18, {
          fill: PDF_COLORS.accent,
          stroke: PDF_COLORS.accent,
          lineWidth: 0.4,
        });
        let cx = marginX;
        for (let i = 0; i < cols.length; i += 1) {
          doc.drawText(pageIdx, cols[i]!.header, cx + 4, y + 4.5, {
            size: 7.8,
            bold: true,
            color: PDF_COLORS.white,
            align: cols[i]!.align ?? 'left',
            maxWidth: colWidths[i]! - 8,
          });
          cx += colWidths[i]!;
        }
        y += 18;
      };

      drawTableHeader();

      if (section.table.rows.length === 0) {
        ensureSpace(18);
        doc.drawRect(pageIdx, marginX, y, contentWidth, 18, {
          fill: PDF_COLORS.panelBg,
          stroke: PDF_COLORS.border,
          lineWidth: 0.4,
        });
        doc.drawText(pageIdx, isEn ? 'No records available.' : 'Kayıt bulunmuyor.', marginX + 6, y + 4.5, {
          size: 8,
          color: PDF_COLORS.muted,
        });
        y += 18;
      } else {
        for (let rowIdx = 0; rowIdx < section.table.rows.length; rowIdx += 1) {
          const row = section.table.rows[rowIdx]!;
          const wrappedCells = cols.map((_, ci) =>
            doc.wrapText(row.cells[ci] ?? '—', Math.max(20, colWidths[ci]! - 8), 8, false)
          );
          const maxLines = Math.max(1, ...wrappedCells.map((lines) => lines.length));
          const rowH = maxLines * 10.5 + 7;

          if (y + rowH > maxY) {
            pageIdx = doc.addPage();
            y = drawPageChrome(pageIdx, false);
            drawTableHeader();
          }

          doc.drawRect(pageIdx, marginX, y, contentWidth, rowH, {
            fill: rowIdx % 2 === 0 ? PDF_COLORS.white : PDF_COLORS.panelBg,
            stroke: PDF_COLORS.border,
            lineWidth: 0.35,
          });

          let cx = marginX;
          for (let ci = 0; ci < cols.length; ci += 1) {
            const cw = colWidths[ci]!;
            const isBadge = row.badgeColumnIndex === ci && row.badgeTone;
            if (isBadge) {
              const badgeFill =
                row.badgeTone === 'pass'
                  ? PDF_COLORS.passBg
                  : row.badgeTone === 'fail'
                    ? PDF_COLORS.failBg
                    : row.badgeTone === 'warn'
                      ? PDF_COLORS.warnBg
                      : PDF_COLORS.panelBg;
              const badgeFg =
                row.badgeTone === 'pass'
                  ? PDF_COLORS.passFg
                  : row.badgeTone === 'fail'
                    ? PDF_COLORS.failFg
                    : row.badgeTone === 'warn'
                      ? PDF_COLORS.warnFg
                      : PDF_COLORS.muted;
              doc.drawRect(pageIdx, cx + 3, y + 3, cw - 6, rowH - 6, { fill: badgeFill });
              doc.drawText(pageIdx, row.cells[ci] ?? '—', cx + 4, y + 4.5, {
                size: 7.5,
                bold: true,
                color: badgeFg,
                align: 'center',
                maxWidth: cw - 8,
              });
            } else {
              let ly = y + 3.5;
              for (const line of wrappedCells[ci]!) {
                doc.drawText(pageIdx, line, cx + 4, ly, {
                  size: 8,
                  color: PDF_COLORS.ink,
                  align: cols[ci]!.align ?? 'left',
                  maxWidth: cw - 8,
                });
                ly += 10.5;
              }
            }
            cx += cw;
          }

          y += rowH;
        }
      }
      y += 10;
    }
  }

  // Electronic signature block
  if (input.signatures && input.signatures.length > 0) {
    ensureSpace(34 + input.signatures.length * 30);
    doc.drawText(
      pageIdx,
      isEn
        ? 'Electronic Signature Records (ISO/IEC 17025 Clause 7.11 Data Control)'
        : 'Elektronik İmza Kayıtları (ISO/IEC 17025 Madde 7.11 Veri Kontrolü)',
      marginX,
      y,
      {
        size: 10,
        bold: true,
        color: PDF_COLORS.accent,
      }
    );
    y += 14;
    doc.drawLine(pageIdx, marginX, y, A4_WIDTH_PT - marginX, y, PDF_COLORS.accent, 0.8);
    y += 6;

    const meaningLabels: Record<string, string> = isEn
      ? {
          authored: 'Authored',
          reviewed: 'Reviewed',
          approved: 'Approved',
          verified: 'Verified',
        }
      : {
          authored: 'Oluşturan',
          reviewed: 'İnceleyen',
          approved: 'Onaylayan',
          verified: 'Doğrulayan',
        };

    for (const sig of input.signatures) {
      ensureSpace(34);
      doc.drawRect(pageIdx, marginX, y, contentWidth, 30, {
        fill: PDF_COLORS.accentSoft,
        stroke: PDF_COLORS.border,
        lineWidth: 0.4,
      });
      const meaningLabel = meaningLabels[sig.meaning] ?? sig.meaning;
      const reauthLabel = isEn
        ? sig.reauthVerified
          ? 'Password Verified'
          : 'Session Signed'
        : sig.reauthVerified
          ? 'Parola Doğrulamalı'
          : 'Oturum İmzalı';
      doc.drawText(pageIdx, `${sig.signedByName} — ${meaningLabel} (${reauthLabel})`, marginX + 8, y + 4, {
        size: 8.5,
        bold: true,
        color: PDF_COLORS.ink,
        maxWidth: contentWidth - 150,
      });
      doc.drawText(pageIdx, formatPdfTimestamp(sig.signedAt, locale), marginX + contentWidth - 138, y + 4, {
        size: 7.5,
        color: PDF_COLORS.muted,
        align: 'right',
        maxWidth: 130,
      });
      const reasonPrefix = isEn ? 'Reason' : 'Gerekçe';
      const detailText = `SHA-256: ${sig.contentSha256.slice(0, 24)}…${sig.reason ? ` · ${reasonPrefix}: ${sig.reason}` : ''}`;
      doc.drawText(pageIdx, detailText, marginX + 8, y + 16, {
        size: 7.5,
        color: PDF_COLORS.muted,
        maxWidth: contentWidth - 16,
      });
      y += 34;
    }
  }

  // Draw verification footer + QR code on every page
  const totalPages = doc.pageCount;
  const qrPayload = `${input.verificationPayload}|sha256:${contentSha256.slice(0, 16)}`;

  for (let p = 0; p < totalPages; p += 1) {
    const footerTop = A4_HEIGHT_PT - footerReserve + 6;
    doc.drawLine(p, marginX, footerTop, A4_WIDTH_PT - marginX, footerTop, PDF_COLORS.border, 0.6);

    // Verification QR on right
    const qrSize = 54;
    doc.drawQrCode(p, qrPayload, A4_WIDTH_PT - marginX - qrSize, footerTop + 6, qrSize);

    const textMaxW = contentWidth - qrSize - 12;
    doc.drawText(
      p,
      isEn
        ? `Verification Digest (SHA-256): ${contentSha256}`
        : `Doğrulama Özeti (SHA-256): ${contentSha256}`,
      marginX,
      footerTop + 8,
      {
        size: 7.2,
        bold: true,
        color: PDF_COLORS.ink,
        maxWidth: textMaxW,
      }
    );
    doc.drawText(
      p,
      isEn
        ? 'Agro-Biotech LIMS · ISO/IEC 17025 Clause 7.11 data control support (optional e-signature)'
        : 'Agro-Biotech LIMS · ISO/IEC 17025 Madde 7.11 veri kontrolü destekli (opsiyonel e-imza)',
      marginX,
      footerTop + 20,
      {
        size: 7.2,
        color: PDF_COLORS.muted,
        maxWidth: textMaxW,
      }
    );
    if (input.customFooterText?.trim()) {
      doc.drawText(p, input.customFooterText.trim(), marginX, footerTop + 32, {
        size: 7.2,
        color: PDF_COLORS.muted,
        maxWidth: textMaxW,
      });
    }
    doc.drawText(
      p,
      isEn
        ? `Page ${p + 1} / ${totalPages} · Document: ${input.documentCode} · Generated: ${formattedGeneratedAt}`
        : `Sayfa ${p + 1} / ${totalPages} · Belge: ${input.documentCode} · Oluşturma: ${formattedGeneratedAt}`,
      marginX,
      footerTop + 46,
      {
        size: 7.2,
        color: PDF_COLORS.muted,
        maxWidth: textMaxW,
      }
    );
  }

  return {
    buffer: doc.toBuffer(),
    contentSha256,
  };
}

/**
 * Simple multi-line UTF-8 PDF builder (used by workflow report exports).
 */
export function buildSimpleLinesPdf(
  title: string,
  lines: string[],
  locale: SupportedLocale = DEFAULT_LOCALE
): Buffer {
  const isEn = locale === 'en';
  const { buffer } = buildStructuredReportPdf({
    documentCode: `RPT-${Date.now().toString(36).toUpperCase()}`,
    title,
    labName: 'Agro-Biotech LIMS',
    labCode: 'LIMS',
    generatedAt: new Date().toISOString(),
    verificationPayload: `LIMS:REPORT:${title.slice(0, 40)}`,
    contentHashSource: { title, lines },
    locale,
    sections: [
      {
        title: isEn ? 'Report Content' : 'Rapor İçeriği',
        paragraphs:
          lines.length > 0 ? lines : [isEn ? 'No content available.' : 'İçerik bulunmuyor.'],
      },
    ],
  });
  return buffer;
}
