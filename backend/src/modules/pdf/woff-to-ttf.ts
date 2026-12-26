import zlib from 'node:zlib';

export interface ParsedTrueTypeFont {
  name: string;
  ttfBuffer: Buffer;
  compressedTtfBuffer: Buffer;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  capHeight: number;
  bbox: [number, number, number, number];
  numGlyphs: number;
  /** Unicode codepoint -> Glyph ID (GID) */
  cmap: Map<number, number>;
  /** GID -> advance width in 1000-unit PDF glyph space */
  widths1000: number[];
}

function calcSfntChecksum(buf: Buffer): number {
  let sum = 0;
  const paddedLen = (buf.length + 3) & ~3;
  for (let i = 0; i < paddedLen; i += 4) {
    const b0 = i < buf.length ? buf[i]! : 0;
    const b1 = i + 1 < buf.length ? buf[i + 1]! : 0;
    const b2 = i + 2 < buf.length ? buf[i + 2]! : 0;
    const b3 = i + 3 < buf.length ? buf[i + 3]! : 0;
    const val = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
    sum = (sum + val) >>> 0;
  }
  return sum;
}

/**
 * Converts a WOFF 1.0 buffer into a spec-compliant TrueType SFNT (.ttf) buffer.
 */
export function convertWoff1ToTtf(woff: Buffer): Buffer {
  if (woff.length < 44 || woff.toString('ascii', 0, 4) !== 'wOFF') {
    throw new Error('Invalid WOFF1 header');
  }
  const flavor = woff.readUInt32BE(4);
  const numTables = woff.readUInt16BE(12);

  const tables: Array<{ tag: string; data: Buffer }> = [];
  for (let i = 0; i < numTables; i += 1) {
    const dirOff = 44 + i * 20;
    const tag = woff.toString('ascii', dirOff, dirOff + 4);
    const offset = woff.readUInt32BE(dirOff + 4);
    const compLength = woff.readUInt32BE(dirOff + 8);
    const origLength = woff.readUInt32BE(dirOff + 12);
    const rawSlice = woff.subarray(offset, offset + compLength);
    const data = compLength < origLength ? zlib.inflateSync(rawSlice) : Buffer.from(rawSlice);
    tables.push({ tag, data });
  }

  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  // Clear head.checkSumAdjustment before computing checksums
  const headEntry = tables.find((t) => t.tag === 'head');
  if (headEntry && headEntry.data.length >= 12) {
    headEntry.data = Buffer.from(headEntry.data);
    headEntry.data.writeUInt32BE(0, 8);
  }

  const maxPow2 = Math.pow(2, Math.floor(Math.log2(Math.max(1, numTables))));
  const searchRange = maxPow2 * 16;
  const entrySelector = Math.floor(Math.log2(Math.max(1, numTables)));
  const rangeShift = numTables * 16 - searchRange;

  const headerBuf = Buffer.alloc(12 + numTables * 16);
  headerBuf.writeUInt32BE(flavor, 0);
  headerBuf.writeUInt16BE(numTables, 4);
  headerBuf.writeUInt16BE(searchRange, 6);
  headerBuf.writeUInt16BE(entrySelector, 8);
  headerBuf.writeUInt16BE(rangeShift, 10);

  let currentOffset = headerBuf.length;
  const bodyChunks: Buffer[] = [];
  let headOffsetInFile = -1;

  for (let i = 0; i < tables.length; i += 1) {
    const t = tables[i]!;
    const recOff = 12 + i * 16;
    headerBuf.write(t.tag, recOff, 4, 'ascii');
    headerBuf.writeUInt32BE(calcSfntChecksum(t.data), recOff + 4);
    headerBuf.writeUInt32BE(currentOffset, recOff + 8);
    headerBuf.writeUInt32BE(t.data.length, recOff + 12);

    if (t.tag === 'head') {
      headOffsetInFile = currentOffset;
    }

    const padLen = (4 - (t.data.length % 4)) % 4;
    bodyChunks.push(t.data);
    if (padLen > 0) {
      bodyChunks.push(Buffer.alloc(padLen));
    }
    currentOffset += t.data.length + padLen;
  }

  const ttf = Buffer.concat([headerBuf, ...bodyChunks]);
  if (headOffsetInFile >= 0 && headOffsetInFile + 12 <= ttf.length) {
    const fullChecksum = calcSfntChecksum(ttf);
    const adjustment = (0xb1b0afba - fullChecksum) >>> 0;
    ttf.writeUInt32BE(adjustment, headOffsetInFile + 8);
  }

  return ttf;
}

function getSfntTables(ttf: Buffer): Map<string, Buffer> {
  const numTables = ttf.readUInt16BE(4);
  const map = new Map<string, Buffer>();
  for (let i = 0; i < numTables; i += 1) {
    const recOff = 12 + i * 16;
    const tag = ttf.toString('ascii', recOff, recOff + 4);
    const offset = ttf.readUInt32BE(recOff + 8);
    const length = ttf.readUInt32BE(recOff + 12);
    map.set(tag, ttf.subarray(offset, offset + length));
  }
  return map;
}

function parseCmap(cmapBuf: Buffer): Map<number, number> {
  const map = new Map<number, number>();
  const numSubtables = cmapBuf.readUInt16BE(2);

  let format12Offset = -1;
  let format4Offset = -1;

  for (let i = 0; i < numSubtables; i += 1) {
    const recOff = 4 + i * 8;
    const platformId = cmapBuf.readUInt16BE(recOff);
    const encodingId = cmapBuf.readUInt16BE(recOff + 2);
    const subOff = cmapBuf.readUInt32BE(recOff + 4);
    const format = cmapBuf.readUInt16BE(subOff);

    if (format === 12 && (platformId === 0 || (platformId === 3 && encodingId === 10))) {
      format12Offset = subOff;
    } else if (format === 4 && (platformId === 0 || (platformId === 3 && encodingId === 1))) {
      if (format4Offset === -1) format4Offset = subOff;
    }
  }

  if (format12Offset >= 0) {
    const numGroups = cmapBuf.readUInt32BE(format12Offset + 12);
    for (let g = 0; g < numGroups; g += 1) {
      const gOff = format12Offset + 16 + g * 12;
      const startChar = cmapBuf.readUInt32BE(gOff);
      const endChar = cmapBuf.readUInt32BE(gOff + 4);
      const startGlyph = cmapBuf.readUInt32BE(gOff + 8);
      for (let cp = startChar; cp <= endChar; cp += 1) {
        map.set(cp, startGlyph + (cp - startChar));
      }
    }
    return map;
  }

  if (format4Offset >= 0) {
    const segCountX2 = cmapBuf.readUInt16BE(format4Offset + 6);
    const segCount = segCountX2 / 2;
    const endCodeOff = format4Offset + 14;
    const startCodeOff = endCodeOff + segCountX2 + 2;
    const idDeltaOff = startCodeOff + segCountX2;
    const idRangeOff = idDeltaOff + segCountX2;

    for (let s = 0; s < segCount; s += 1) {
      const endCode = cmapBuf.readUInt16BE(endCodeOff + s * 2);
      const startCode = cmapBuf.readUInt16BE(startCodeOff + s * 2);
      const idDelta = cmapBuf.readInt16BE(idDeltaOff + s * 2);
      const rangeOffset = cmapBuf.readUInt16BE(idRangeOff + s * 2);

      if (endCode === 0xffff && startCode === 0xffff) continue;

      for (let cp = startCode; cp <= endCode; cp += 1) {
        let gid = 0;
        if (rangeOffset === 0) {
          gid = (cp + idDelta) & 0xffff;
        } else {
          const glyphIndexAddr = idRangeOff + s * 2 + rangeOffset + (cp - startCode) * 2;
          if (glyphIndexAddr + 2 <= cmapBuf.length) {
            const rawGid = cmapBuf.readUInt16BE(glyphIndexAddr);
            if (rawGid !== 0) {
              gid = (rawGid + idDelta) & 0xffff;
            }
          }
        }
        if (gid > 0) {
          map.set(cp, gid);
        }
      }
    }
  }

  return map;
}

export function parseTrueTypeFromWoffBase64(name: string, woffBase64: string): ParsedTrueTypeFont {
  const woffBuf = Buffer.from(woffBase64, 'base64');
  const ttfBuffer = convertWoff1ToTtf(woffBuf);
  const tables = getSfntTables(ttfBuffer);

  const head = tables.get('head');
  const hhea = tables.get('hhea');
  const maxp = tables.get('maxp');
  const hmtx = tables.get('hmtx');
  const cmapBuf = tables.get('cmap');
  if (!head || !hhea || !maxp || !hmtx || !cmapBuf) {
    throw new Error(`Missing required TrueType tables in font ${name}`);
  }

  const unitsPerEm = head.readUInt16BE(18);
  const scale = 1000 / unitsPerEm;
  const xMin = Math.round(head.readInt16BE(36) * scale);
  const yMin = Math.round(head.readInt16BE(38) * scale);
  const xMax = Math.round(head.readInt16BE(40) * scale);
  const yMax = Math.round(head.readInt16BE(42) * scale);

  const ascent = Math.round(hhea.readInt16BE(4) * scale);
  const descent = Math.round(hhea.readInt16BE(6) * scale);
  const numberOfHMetrics = hhea.readUInt16BE(34);
  const numGlyphs = maxp.readUInt16BE(4);

  const widths1000: number[] = new Array<number>(numGlyphs);
  let lastWidth = 600;
  for (let gid = 0; gid < numGlyphs; gid += 1) {
    if (gid < numberOfHMetrics && gid * 4 + 2 <= hmtx.length) {
      lastWidth = Math.round(hmtx.readUInt16BE(gid * 4) * scale);
    }
    widths1000[gid] = lastWidth;
  }

  const cmap = parseCmap(cmapBuf);
  const compressedTtfBuffer = zlib.deflateSync(ttfBuffer, { level: 6 });

  return {
    name,
    ttfBuffer,
    compressedTtfBuffer,
    unitsPerEm,
    ascent,
    descent,
    capHeight: Math.round(ascent * 0.78),
    bbox: [xMin, yMin, xMax, yMax],
    numGlyphs,
    cmap,
    widths1000,
  };
}

/**
 * Generates a PDF `/ToUnicode` CMap stream mapping used GIDs back to exact UTF-16BE
 * Unicode codepoints so PDF viewers preserve Turkish characters on copy/search.
 */
export function buildToUnicodeCmap(gidToCodepoint: Map<number, number>): string {
  const entries = Array.from(gidToCodepoint.entries()).sort((a, b) => a[0] - b[0]);
  const lines: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];

  // PDF spec requires max 100 entries per beginbfchar block
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    for (const [gid, cp] of chunk) {
      const gidHex = gid.toString(16).toUpperCase().padStart(4, '0');
      let unicodeHex: string;
      if (cp <= 0xffff) {
        unicodeHex = cp.toString(16).toUpperCase().padStart(4, '0');
      } else {
        const adj = cp - 0x10000;
        const hi = 0xd800 + (adj >> 10);
        const lo = 0xdc00 + (adj & 0x3ff);
        unicodeHex =
          hi.toString(16).toUpperCase().padStart(4, '0') +
          lo.toString(16).toUpperCase().padStart(4, '0');
      }
      lines.push(`<${gidHex}> <${unicodeHex}>`);
    }
    lines.push('endbfchar');
  }

  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return lines.join('\n');
}

export function buildPdfWidthArray(usedGids: Set<number>, widths1000: number[]): string {
  const sorted = Array.from(usedGids).sort((a, b) => a - b);
  if (sorted.length === 0) return '[]';
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i]!;
    const groupWidths: number[] = [widths1000[start] ?? 600];
    let prev = start;
    i += 1;
    while (i < sorted.length && sorted[i] === prev + 1) {
      prev = sorted[i]!;
      groupWidths.push(widths1000[prev] ?? 600);
      i += 1;
    }
    parts.push(`${start} [${groupWidths.join(' ')}]`);
  }
  return `[${parts.join(' ')}]`;
}
