import type pg from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { A4_HEIGHT_PT, A4_WIDTH_PT, MM_TO_PT, PDF_COLORS, Utf8PdfDocument } from '../pdf/pdf-document.js';
import type {
  LabelActor,
  LabelBarcodeType,
  LabelFormat,
  LabelRecordData,
  LabelTargetType,
  LabelTemplateItem,
  ScanResolvedMatch,
} from './labels.types.js';
import { buildZplLabels } from './zpl-generator.js';

interface LabelTemplateRow {
  id: string;
  lab_id: string;
  code: string;
  name: string;
  target_type: LabelTargetType;
  format: LabelFormat;
  barcode_type: LabelBarcodeType;
  width_mm: string | number;
  height_mm: string | number;
  columns_per_row: number;
  layout_config: Record<string, unknown>;
  is_default: boolean;
  is_active: boolean;
  created_by_user_id: string;
  created_at: string;
  updated_at: string;
}

function mapTemplateRow(row: LabelTemplateRow): LabelTemplateItem {
  return {
    id: row.id,
    labId: row.lab_id,
    code: row.code,
    name: row.name,
    targetType: row.target_type,
    format: row.format,
    barcodeType: row.barcode_type,
    widthMm: Number(row.width_mm),
    heightMm: Number(row.height_mm),
    columnsPerRow: row.columns_per_row,
    layoutConfig: row.layout_config ?? {},
    isDefault: row.is_default,
    isActive: row.is_active,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertCanWriteLabels(actor: LabelActor): void {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'LABELS_WRITE_FORBIDDEN', 'Gözlemci rolü etiket şablonu oluşturamaz veya düzenleyemez.');
  }
}

export async function listLabelTemplates(
  pool: DbPool,
  actor: LabelActor,
  filters?: { targetType?: LabelTargetType; format?: LabelFormat }
): Promise<LabelTemplateItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const conditions = ['lab_id = $1'];
      const values: unknown[] = [actor.labId];
      if (filters?.targetType) {
        values.push(filters.targetType);
        conditions.push(`target_type = $${values.length}`);
      }
      if (filters?.format) {
        values.push(filters.format);
        conditions.push(`format = $${values.length}`);
      }
      const res = await client.query<LabelTemplateRow>(
        `SELECT id, lab_id, code, name, target_type, format, barcode_type,
                width_mm, height_mm, columns_per_row, layout_config,
                is_default, is_active, created_by_user_id,
                created_at::text, updated_at::text
         FROM public.label_templates
         WHERE ${conditions.join(' AND ')}
         ORDER BY is_default DESC, name ASC`,
        values
      );
      return res.rows.map(mapTemplateRow);
    }
  );
}

export async function createLabelTemplate(
  pool: DbPool,
  actor: LabelActor,
  input: {
    code: string;
    name: string;
    targetType: LabelTargetType;
    format: LabelFormat;
    barcodeType: LabelBarcodeType;
    widthMm: number;
    heightMm: number;
    columnsPerRow?: number;
    layoutConfig?: Record<string, unknown>;
    isDefault?: boolean;
  }
): Promise<LabelTemplateItem> {
  assertCanWriteLabels(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      if (input.isDefault) {
        await client.query(
          `UPDATE public.label_templates
           SET is_default = false
           WHERE lab_id = $1 AND target_type = $2 AND format = $3 AND is_default = true`,
          [actor.labId, input.targetType, input.format]
        );
      }

      try {
        const res = await client.query<LabelTemplateRow>(
          `INSERT INTO public.label_templates (
             lab_id, code, name, target_type, format, barcode_type,
             width_mm, height_mm, columns_per_row, layout_config,
             is_default, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)
           RETURNING id, lab_id, code, name, target_type, format, barcode_type,
                     width_mm, height_mm, columns_per_row, layout_config,
                     is_default, is_active, created_by_user_id,
                     created_at::text, updated_at::text`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            input.targetType,
            input.format,
            input.barcodeType,
            input.widthMm,
            input.heightMm,
            input.columnsPerRow ?? (input.format === 'pdf_a4' ? 3 : 1),
            JSON.stringify(input.layoutConfig ?? {}),
            Boolean(input.isDefault),
            actor.userId,
          ]
        );
        const tpl = mapTemplateRow(res.rows[0]!);
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'labels.template.created',
          entityType: 'label_template',
          entityId: tpl.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: { code: tpl.code, targetType: tpl.targetType, format: tpl.format },
        });
        return tpl;
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23505') {
          throw new AppError(409, 'LABEL_TEMPLATE_CODE_CONFLICT', 'Bu etiket şablonu kodu laboratuvarda zaten mevcut.');
        }
        throw err;
      }
    }
  );
}

export async function updateLabelTemplate(
  pool: DbPool,
  actor: LabelActor,
  templateId: string,
  input: {
    name?: string;
    barcodeType?: LabelBarcodeType;
    widthMm?: number;
    heightMm?: number;
    columnsPerRow?: number;
    layoutConfig?: Record<string, unknown>;
    isDefault?: boolean;
    isActive?: boolean;
  }
): Promise<LabelTemplateItem> {
  assertCanWriteLabels(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const existingRes = await client.query<LabelTemplateRow>(
        `SELECT id, lab_id, code, name, target_type, format, barcode_type,
                width_mm, height_mm, columns_per_row, layout_config,
                is_default, is_active, created_by_user_id,
                created_at::text, updated_at::text
         FROM public.label_templates
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [templateId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'LABEL_TEMPLATE_NOT_FOUND', 'Etiket şablonu bulunamadı.');
      }

      if (input.isDefault === true) {
        await client.query(
          `UPDATE public.label_templates
           SET is_default = false
           WHERE lab_id = $1 AND target_type = $2 AND format = $3 AND id <> $4 AND is_default = true`,
          [actor.labId, existing.target_type, existing.format, templateId]
        );
      }

      const updRes = await client.query<LabelTemplateRow>(
        `UPDATE public.label_templates
         SET name = COALESCE($3, name),
             barcode_type = COALESCE($4, barcode_type),
             width_mm = COALESCE($5, width_mm),
             height_mm = COALESCE($6, height_mm),
             columns_per_row = COALESCE($7, columns_per_row),
             layout_config = COALESCE($8::jsonb, layout_config),
             is_default = COALESCE($9, is_default),
             is_active = COALESCE($10, is_active)
         WHERE id = $1 AND lab_id = $2
         RETURNING id, lab_id, code, name, target_type, format, barcode_type,
                   width_mm, height_mm, columns_per_row, layout_config,
                   is_default, is_active, created_by_user_id,
                   created_at::text, updated_at::text`,
        [
          templateId,
          actor.labId,
          input.name?.trim() ?? null,
          input.barcodeType ?? null,
          input.widthMm ?? null,
          input.heightMm ?? null,
          input.columnsPerRow ?? null,
          input.layoutConfig ? JSON.stringify(input.layoutConfig) : null,
          input.isDefault ?? null,
          input.isActive ?? null,
        ]
      );

      const updated = mapTemplateRow(updRes.rows[0]!);
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'labels.template.updated',
        entityType: 'label_template',
        entityId: updated.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { code: updated.code },
      });
      return updated;
    }
  );
}

async function fetchLabelRecords(
  client: pg.PoolClient,
  labId: string,
  targetType: LabelTargetType,
  entityIds: string[]
): Promise<LabelRecordData[]> {
  if (entityIds.length === 0) return [];

  if (targetType === 'sample') {
    const res = await client.query<{
      id: string;
      sample_code: string;
      name: string;
      sample_type: string;
      storage_location: string | null;
      collection_date: string | null;
      status: string;
    }>(
      `SELECT id, sample_code, name, sample_type, storage_location,
              collection_date::text, status
       FROM public.samples
       WHERE lab_id = $1 AND id = ANY($2::uuid[])`,
      [labId, entityIds]
    );
    return res.rows.map((r) => ({
      targetType: 'sample',
      entityId: r.id,
      code: r.sample_code,
      title: r.name,
      subtitle: `Tür: ${r.sample_type} · Durum: ${r.status}`,
      detailLine: [
        r.storage_location ? `Konum: ${r.storage_location}` : null,
        r.collection_date ? `Tarih: ${r.collection_date.slice(0, 10)}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Numune Etiketi',
      qrPayload: `LIMS:SAMPLE:${r.sample_code}`,
    }));
  }

  if (targetType === 'inventory_lot') {
    const res = await client.query<{
      id: string;
      lot_number: string;
      item_name: string;
      item_code: string;
      unit: string;
      current_quantity: string | number;
      expiration_date: string | null;
      location_name: string | null;
    }>(
      `SELECT l.id, l.lot_number, i.name AS item_name, i.item_code, l.unit,
              l.current_quantity, l.expiration_date::text, sl.name AS location_name
       FROM public.inventory_lots l
       JOIN public.inventory_items i ON i.id = l.inventory_item_id AND i.lab_id = l.lab_id
       LEFT JOIN public.storage_locations sl ON sl.id = l.storage_location_id AND sl.lab_id = l.lab_id
       WHERE l.lab_id = $1 AND l.id = ANY($2::uuid[])`,
      [labId, entityIds]
    );
    return res.rows.map((r) => ({
      targetType: 'inventory_lot',
      entityId: r.id,
      code: r.lot_number,
      title: `${r.item_name} (${r.item_code})`,
      subtitle: `Miktar: ${r.current_quantity} ${r.unit}${r.expiration_date ? ` · SKT: ${r.expiration_date.slice(0, 10)}` : ''}`,
      detailLine: r.location_name ? `Depo: ${r.location_name}` : 'Envanter Lot Etiketi',
      qrPayload: `LIMS:LOT:${r.lot_number}`,
    }));
  }

  if (targetType === 'in_vitro_culture') {
    const res = await client.query<{
      id: string;
      culture_code: string;
      material_code: string;
      material_name: string;
      media_name: string | null;
      subculture_count: number;
      status: string;
    }>(
      `SELECT c.id, c.culture_code, pm.material_code, pm.name AS material_name,
              c.media_name, c.subculture_count, c.status
       FROM public.in_vitro_cultures c
       JOIN public.plant_materials pm ON pm.id = c.material_id AND pm.lab_id = c.lab_id
       WHERE c.lab_id = $1 AND c.id = ANY($2::uuid[])`,
      [labId, entityIds]
    );
    return res.rows.map((r) => ({
      targetType: 'in_vitro_culture',
      entityId: r.id,
      code: r.culture_code,
      title: `${r.material_name} (${r.material_code})`,
      subtitle: `Alt Kültür #${r.subculture_count} · Durum: ${r.status}`,
      detailLine: r.media_name ? `Besiyeri: ${r.media_name}` : 'İn Vitro Kültür',
      qrPayload: `LIMS:CULTURE:${r.culture_code}`,
    }));
  }

  if (targetType === 'equipment') {
    const res = await client.query<{
      id: string;
      equipment_code: string;
      name: string;
      category: string;
      physical_location: string | null;
      serial_number: string | null;
    }>(
      `SELECT id, equipment_code, name, category, physical_location, serial_number
       FROM public.equipment
       WHERE lab_id = $1 AND id = ANY($2::uuid[])`,
      [labId, entityIds]
    );
    return res.rows.map((r) => ({
      targetType: 'equipment',
      entityId: r.id,
      code: r.equipment_code,
      title: r.name,
      subtitle: `Kategori: ${r.category}${r.serial_number ? ` · SN: ${r.serial_number}` : ''}`,
      detailLine: r.physical_location ? `Konum: ${r.physical_location}` : 'Cihaz Etiketi',
      qrPayload: `LIMS:EQUIPMENT:${r.equipment_code}`,
    }));
  }

  // storage_container
  const res = await client.query<{
    id: string;
    code: string;
    name: string;
    container_type: string;
    rows: number;
    cols: number;
    location_name: string | null;
  }>(
    `SELECT sc.id, sc.code, sc.name, sc.container_type, sc.rows, sc.cols,
            sl.name AS location_name
     FROM public.storage_containers sc
     LEFT JOIN public.storage_locations sl ON sl.id = sc.location_id
     WHERE sc.lab_id = $1 AND sc.id = ANY($2::uuid[])`,
    [labId, entityIds]
  );
  return res.rows.map((r) => ({
    targetType: 'storage_container',
    entityId: r.id,
    code: r.code,
    title: r.name,
    subtitle: `Tip: ${r.container_type} · ${r.rows}x${r.cols} Grid`,
    detailLine: r.location_name ? `Depo: ${r.location_name}` : 'Kutu / Plaka Etiketi',
    qrPayload: `LIMS:CONTAINER:${r.code}`,
  }));
}

function buildLabelsPdfBuffer(
  records: LabelRecordData[],
  options: {
    labCode: string;
    widthMm: number;
    heightMm: number;
    columnsPerRow: number;
    barcodeType: LabelBarcodeType;
    copies: number;
    thermalPage?: boolean;
  }
): Buffer {
  const expanded: LabelRecordData[] = [];
  for (const rec of records) {
    for (let c = 0; c < options.copies; c += 1) {
      expanded.push(rec);
    }
  }

  const labelW = options.widthMm * MM_TO_PT;
  const labelH = options.heightMm * MM_TO_PT;

  const drawSingleLabel = (
    doc: Utf8PdfDocument,
    pageIdx: number,
    rec: LabelRecordData,
    x: number,
    y: number,
    w: number,
    h: number
  ) => {
    doc.drawRect(pageIdx, x, y, w, h, {
      fill: PDF_COLORS.white,
      stroke: PDF_COLORS.border,
      lineWidth: 0.5,
    });
    // Accent top strip
    doc.drawRect(pageIdx, x, y, w, 3, { fill: PDF_COLORS.accent });

    const pad = 5;
    const qrSize = Math.min(h - 14, w * 0.34, 48);
    const hasSideQr = options.barcodeType === 'qr' || (w >= 115 && h >= 58);

    const textAreaW = hasSideQr ? w - pad * 3 - qrSize : w - pad * 2;
    doc.drawText(pageIdx, `${options.labCode} · ${rec.code}`, x + pad, y + 5, {
      size: 7.2,
      bold: true,
      color: PDF_COLORS.accent,
      maxWidth: textAreaW,
    });
    doc.drawText(pageIdx, rec.title, x + pad, y + 14.5, {
      size: 8.2,
      bold: true,
      color: PDF_COLORS.ink,
      maxWidth: textAreaW,
    });
    doc.drawText(pageIdx, rec.subtitle, x + pad, y + 25, {
      size: 6.8,
      color: PDF_COLORS.muted,
      maxWidth: textAreaW,
    });

    if (hasSideQr) {
      doc.drawQrCode(pageIdx, rec.qrPayload, x + w - pad - qrSize, y + 6, qrSize);
    }

    // 1D Code128 barcode at bottom
    const barTop = y + Math.max(35, h - 28);
    const barHeight = Math.max(12, Math.min(20, y + h - barTop - 10));
    const barWidth = hasSideQr ? Math.max(60, textAreaW) : w - pad * 2;
    doc.drawCode128(pageIdx, rec.code, x + pad, barTop, barWidth, barHeight);

    doc.drawText(pageIdx, rec.detailLine, x + pad, y + h - 9.5, {
      size: 6.2,
      color: PDF_COLORS.muted,
      maxWidth: w - pad * 2,
    });
  };

  if (options.thermalPage) {
    const doc = new Utf8PdfDocument(labelW, labelH);
    for (const rec of expanded) {
      const p = doc.addPage(labelW, labelH);
      drawSingleLabel(doc, p, rec, 0, 0, labelW, labelH);
    }
    return doc.toBuffer();
  }

  // A4 multi-column sheet layout
  const doc = new Utf8PdfDocument(A4_WIDTH_PT, A4_HEIGHT_PT);
  const marginX = 24;
  const marginY = 26;
  const gapX = 8;
  const gapY = 8;
  const availW = A4_WIDTH_PT - marginX * 2;
  const cols = Math.max(1, Math.min(options.columnsPerRow, Math.floor((availW + gapX) / (labelW + gapX)) || 1));
  const cellW = Math.min(labelW, (availW - gapX * (cols - 1)) / cols);
  const cellH = Math.min(labelH, A4_HEIGHT_PT - marginY * 2);
  const rowsPerPage = Math.max(1, Math.floor((A4_HEIGHT_PT - marginY * 2 + gapY) / (cellH + gapY)));
  const perPage = cols * rowsPerPage;

  let pageIdx = -1;
  for (let i = 0; i < expanded.length; i += 1) {
    const slotInPage = i % perPage;
    if (slotInPage === 0) {
      pageIdx = doc.addPage(A4_WIDTH_PT, A4_HEIGHT_PT);
    }
    const row = Math.floor(slotInPage / cols);
    const col = slotInPage % cols;
    const x = marginX + col * (cellW + gapX);
    const y = marginY + row * (cellH + gapY);
    drawSingleLabel(doc, pageIdx, expanded[i]!, x, y, cellW, cellH);
  }

  return doc.toBuffer();
}

export async function renderLabels(
  pool: DbPool,
  actor: LabelActor,
  input: {
    targetType: LabelTargetType;
    entityIds: string[];
    templateId?: string | null;
    format?: LabelFormat;
    barcodeType?: LabelBarcodeType;
    widthMm?: number;
    heightMm?: number;
    columnsPerRow?: number;
    copies?: number;
    thermalPage?: boolean;
    dpi?: number;
  }
): Promise<{
  format: LabelFormat;
  contentType: string;
  fileName: string;
  labelCount: number;
  payload: Buffer | string;
}> {
  const uniqueIds = Array.from(new Set(input.entityIds));
  if (uniqueIds.length === 0) {
    throw new AppError(400, 'EMPTY_LABEL_SELECTION', 'Etiket oluşturmak için en az bir kayıt seçilmelidir.');
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      let tpl: LabelTemplateItem | null = null;
      if (input.templateId) {
        const tplRes = await client.query<LabelTemplateRow>(
          `SELECT id, lab_id, code, name, target_type, format, barcode_type,
                  width_mm, height_mm, columns_per_row, layout_config,
                  is_default, is_active, created_by_user_id,
                  created_at::text, updated_at::text
           FROM public.label_templates
           WHERE id = $1 AND lab_id = $2`,
          [input.templateId, actor.labId]
        );
        if (!tplRes.rows[0]) {
          throw new AppError(404, 'LABEL_TEMPLATE_NOT_FOUND', 'Seçilen etiket şablonu bulunamadı.');
        }
        tpl = mapTemplateRow(tplRes.rows[0]);
      }

      const records = await fetchLabelRecords(client, actor.labId, input.targetType, uniqueIds);
      if (records.length === 0) {
        throw new AppError(404, 'LABEL_TARGETS_NOT_FOUND', 'Seçilen kayıtlar aktif laboratuvarda bulunamadı.');
      }

      const format: LabelFormat = input.format ?? tpl?.format ?? 'pdf_a4';
      const barcodeType: LabelBarcodeType = input.barcodeType ?? tpl?.barcodeType ?? 'code128';
      const widthMm = input.widthMm ?? tpl?.widthMm ?? (format === 'zpl' ? 60 : 62);
      const heightMm = input.heightMm ?? tpl?.heightMm ?? (format === 'zpl' ? 35 : 32);
      const columnsPerRow = input.columnsPerRow ?? tpl?.columnsPerRow ?? (format === 'pdf_a4' ? 3 : 1);
      const copies = Math.min(20, Math.max(1, input.copies ?? 1));

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'labels.rendered',
        entityType: input.targetType,
        entityId: records[0]!.entityId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          format,
          barcodeType,
          recordCount: records.length,
          copies,
          templateId: tpl?.id ?? null,
        },
      });

      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'zpl') {
        const zpl = buildZplLabels(records, {
          widthMm,
          heightMm,
          barcodeType,
          dpi: input.dpi ?? 203,
          copies,
          labCode: actor.labCode,
        });
        return {
          format: 'zpl',
          contentType: 'text/plain; charset=utf-8',
          fileName: `etiketler-${input.targetType}-${stamp}.zpl`,
          labelCount: records.length * copies,
          payload: zpl,
        };
      }

      const pdf = buildLabelsPdfBuffer(records, {
        labCode: actor.labCode,
        widthMm,
        heightMm,
        columnsPerRow,
        barcodeType,
        copies,
        thermalPage: Boolean(input.thermalPage),
      });
      return {
        format: 'pdf_a4',
        contentType: 'application/pdf',
        fileName: `etiketler-${input.targetType}-${stamp}.pdf`,
        labelCount: records.length * copies,
        payload: pdf,
      };
    }
  );
}

/**
 * Resolves a scanned barcode or QR payload across samples, inventory lots,
 * in-vitro cultures, equipment, and storage containers within active lab + RLS.
 */
export async function resolveScanCode(
  pool: DbPool,
  actor: LabelActor,
  rawCode: string
): Promise<{
  found: boolean;
  normalizedCode: string;
  match: ScanResolvedMatch | null;
  matches: ScanResolvedMatch[];
}> {
  let code = rawCode.trim();
  // Strip structured LIMS QR prefixes like "LIMS:SAMPLE:SMP-001" or "...|sha256:..."
  const pipeIdx = code.indexOf('|');
  if (pipeIdx > 0) code = code.slice(0, pipeIdx).trim();
  const prefixMatch = /^LIMS:(?:SAMPLE|LOT|CULTURE|EQUIPMENT|CONTAINER):(.+)$/i.exec(code);
  if (prefixMatch?.[1]) {
    code = prefixMatch[1].trim();
  }

  if (!code) {
    throw new AppError(400, 'EMPTY_SCAN_CODE', 'Taranacak barkod veya QR kodu boş olamaz.');
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const matches: ScanResolvedMatch[] = [];

      const samplesRes = await client.query<{ id: string; sample_code: string; name: string; sample_type: string; status: string }>(
        `SELECT id, sample_code, name, sample_type, status
         FROM public.samples
         WHERE lab_id = $1 AND upper(sample_code) = upper($2)
         LIMIT 5`,
        [actor.labId, code]
      );
      const lotsRes = await client.query<{
        id: string;
        inventory_item_id: string;
        lot_number: string;
        item_name: string;
        item_code: string;
        status: string;
      }>(
        `SELECT l.id, l.inventory_item_id, l.lot_number, i.name AS item_name, i.item_code, l.status
         FROM public.inventory_lots l
         JOIN public.inventory_items i ON i.id = l.inventory_item_id AND i.lab_id = l.lab_id
         WHERE l.lab_id = $1 AND upper(l.lot_number) = upper($2)
         LIMIT 5`,
        [actor.labId, code]
      );
      const culturesRes = await client.query<{
        id: string;
        material_id: string;
        culture_code: string;
        material_name: string;
        material_code: string;
        status: string;
      }>(
        `SELECT c.id, c.material_id, c.culture_code, pm.name AS material_name, pm.material_code, c.status
         FROM public.in_vitro_cultures c
         JOIN public.plant_materials pm ON pm.id = c.material_id
         WHERE c.lab_id = $1 AND upper(c.culture_code) = upper($2)
         LIMIT 5`,
        [actor.labId, code]
      );
      const equipmentRes = await client.query<{ id: string; equipment_code: string; name: string; category: string; status: string }>(
        `SELECT id, equipment_code, name, category, status
         FROM public.equipment
         WHERE lab_id = $1 AND upper(equipment_code) = upper($2)
         LIMIT 5`,
        [actor.labId, code]
      );
      const containersRes = await client.query<{ id: string; code: string; name: string; container_type: string; rows: number; cols: number }>(
        `SELECT id, code, name, container_type, rows, cols
         FROM public.storage_containers
         WHERE lab_id = $1 AND upper(code) = upper($2)
         LIMIT 5`,
        [actor.labId, code]
      );

      for (const r of samplesRes.rows) {
        matches.push({
          entityType: 'sample',
          entityId: r.id,
          code: r.sample_code,
          title: r.name,
          subtitle: `${r.sample_type} · ${r.status}`,
          moduleTab: 'samples',
          metadata: { sampleType: r.sample_type, status: r.status },
        });
      }

      for (const r of lotsRes.rows) {
        matches.push({
          entityType: 'inventory_lot',
          entityId: r.id,
          parentEntityId: r.inventory_item_id,
          code: r.lot_number,
          title: `${r.item_name} (${r.item_code})`,
          subtitle: `Lot · ${r.status}`,
          moduleTab: 'inventory',
          metadata: { itemId: r.inventory_item_id, itemCode: r.item_code, status: r.status },
        });
      }

      for (const r of culturesRes.rows) {
        matches.push({
          entityType: 'in_vitro_culture',
          entityId: r.id,
          parentEntityId: r.material_id,
          code: r.culture_code,
          title: `${r.material_name} (${r.material_code})`,
          subtitle: `İn Vitro Kültür · ${r.status}`,
          moduleTab: 'plant_materials',
          metadata: { materialId: r.material_id, materialCode: r.material_code, status: r.status },
        });
      }

      for (const r of equipmentRes.rows) {
        matches.push({
          entityType: 'equipment',
          entityId: r.id,
          code: r.equipment_code,
          title: r.name,
          subtitle: `${r.category} · ${r.status}`,
          moduleTab: 'equipment',
          metadata: { category: r.category, status: r.status },
        });
      }

      for (const r of containersRes.rows) {
        matches.push({
          entityType: 'storage_container',
          entityId: r.id,
          code: r.code,
          title: r.name,
          subtitle: `${r.container_type} (${r.rows}x${r.cols})`,
          moduleTab: 'inventory',
          metadata: { containerType: r.container_type, rows: r.rows, cols: r.cols },
        });
      }

      return {
        found: matches.length > 0,
        normalizedCode: code,
        match: matches[0] ?? null,
        matches,
      };
    }
  );
}
