/**
 * ISO/IEC 15417 Code 128B 1D Barcode Encoder (pure TypeScript).
 * Encodes ASCII printable strings (0x20..0x7E) into exact bar/space module sequences.
 */

const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B_CODE = 104;
const STOP_CODE = 106;

function normalizeCode128Text(input: string): string {
  const transliterated = input
    .replace(/ğ/g, 'g')
    .replace(/Ğ/g, 'G')
    .replace(/ü/g, 'u')
    .replace(/Ü/g, 'U')
    .replace(/ş/g, 's')
    .replace(/Ş/g, 'S')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/ö/g, 'o')
    .replace(/Ö/g, 'O')
    .replace(/ç/g, 'c')
    .replace(/Ç/g, 'C');

  let clean = '';
  for (let i = 0; i < transliterated.length; i += 1) {
    const code = transliterated.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      clean += transliterated[i];
    }
  }
  return clean || 'LIMS';
}

/**
 * Encodes text using Code 128B and returns an array of module booleans (`true` = dark bar).
 */
export function encodeCode128B(rawText: string): { text: string; modules: boolean[] } {
  const text = normalizeCode128Text(rawText).slice(0, 64);
  const codes: number[] = [START_B_CODE];
  let checksum = START_B_CODE;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i) - 32;
    codes.push(code);
    checksum += code * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP_CODE);

  const modules: boolean[] = [];
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code]!;
    let isBar = true;
    for (let j = 0; j < pattern.length; j += 1) {
      const width = Number(pattern[j]);
      for (let w = 0; w < width; w += 1) {
        modules.push(isBar);
      }
      isBar = !isBar;
    }
  }

  return { text, modules };
}
