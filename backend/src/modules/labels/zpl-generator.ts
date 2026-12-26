import type { LabelBarcodeType, LabelRecordData } from './labels.types.js';

function sanitizeZplField(input: string): string {
  // Replace ZPL command prefixes (^ and ~) with safe hex or space to prevent ZPL injection
  return input
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\^/g, '_5E')
    .replace(/~/g, '_7E')
    .trim();
}

export interface ZplRenderOptions {
  widthMm: number;
  heightMm: number;
  barcodeType: LabelBarcodeType;
  dpi?: number;
  copies?: number;
  labCode: string;
}

/**
 * Generates Zebra ZPL II label commands with UTF-8 encoding (^CI28),
 * supporting Code128 (^BCN), QR (^BQN), and DataMatrix (^BXN).
 */
export function buildZplLabels(
  records: LabelRecordData[],
  options: ZplRenderOptions
): string {
  const dpi = options.dpi ?? 203;
  const dotsPerMm = dpi / 25.4;
  const labelWidthDots = Math.max(160, Math.round(options.widthMm * dotsPerMm));
  const labelHeightDots = Math.max(120, Math.round(options.heightMm * dotsPerMm));
  const copies = Math.min(20, Math.max(1, options.copies ?? 1));
  const padX = Math.max(14, Math.round(labelWidthDots * 0.04));
  const textWidth = Math.max(120, labelWidthDots - padX * 2);

  const blocks: string[] = [];

  for (const rec of records) {
    const safeCode = sanitizeZplField(rec.code);
    const safeTitle = sanitizeZplField(rec.title).slice(0, 48);
    const safeSubtitle = sanitizeZplField(rec.subtitle).slice(0, 56);
    const safeDetail = sanitizeZplField(rec.detailLine).slice(0, 56);
    const safeQr = sanitizeZplField(rec.qrPayload);
    const safeLab = sanitizeZplField(options.labCode);

    const lines: string[] = [
      '^XA',
      '^CI28',
      `^PW${labelWidthDots}`,
      `^LL${labelHeightDots}`,
      '^LH0,0',
      `^PQ${copies},0,1,Y`,
      // Header bar: Lab code + Entity Code
      `^FO${padX},12^A0N,20,20^FH^FD${safeLab} | ${safeCode}^FS`,
      `^FO${padX},36^GB${textWidth},2,2^FS`,
      // Title & subtitle
      `^FO${padX},44^A0N,22,22^FB${textWidth},1,0,L,0^FH^FD${safeTitle}^FS`,
      `^FO${padX},70^A0N,16,16^FB${textWidth},1,0,L,0^FH^FD${safeSubtitle}^FS`,
    ];

    const barcodeY = 94;
    const barcodeHeight = Math.max(36, Math.min(64, labelHeightDots - 130));

    if (options.barcodeType === 'qr') {
      const mag = labelHeightDots >= 260 ? 4 : 3;
      lines.push(`^FO${padX},${barcodeY}^BQN,2,${mag}^FH^FDQA,${safeQr}^FS`);
      lines.push(
        `^FO${padX + 110},${barcodeY + 8}^A0N,16,16^FB${Math.max(80, textWidth - 115)},3,2,L,0^FH^FD${safeDetail}^FS`
      );
    } else if (options.barcodeType === 'datamatrix') {
      const moduleDots = labelHeightDots >= 260 ? 5 : 4;
      lines.push(`^FO${padX},${barcodeY}^BXN,${moduleDots},200^FH^FD${safeQr}^FS`);
      lines.push(
        `^FO${padX + 110},${barcodeY + 8}^A0N,16,16^FB${Math.max(80, textWidth - 115)},3,2,L,0^FH^FD${safeDetail}^FS`
      );
    } else {
      // Code128 + compact QR side-by-side when label width >= 55mm
      const showCompactQr = options.widthMm >= 55 && labelHeightDots >= 180;
      const barModule = options.widthMm >= 65 ? 2 : 1;
      lines.push(`^BY${barModule},2,${barcodeHeight}`);
      lines.push(`^FO${padX},${barcodeY}^BCN,${barcodeHeight},Y,N,N^FH^FD${safeCode}^FS`);
      if (showCompactQr) {
        const qrX = Math.max(padX + 180, labelWidthDots - padX - 96);
        lines.push(`^FO${qrX},${barcodeY - 6}^BQN,2,3^FH^FDQA,${safeQr}^FS`);
      }
      if (safeDetail && labelHeightDots >= 200) {
        lines.push(`^FO${padX},${labelHeightDots - 26}^A0N,15,15^FB${textWidth},1,0,L,0^FH^FD${safeDetail}^FS`);
      }
    }

    lines.push('^XZ');
    blocks.push(lines.join('\n'));
  }

  return `${blocks.join('\n\n')}\n`;
}
