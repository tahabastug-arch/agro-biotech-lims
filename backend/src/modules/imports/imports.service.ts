import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { assertModuleWritable } from '../platform/discipline-integration.js';
import { buildCsvDocument, parseCsvContent } from '../shared/csv-utils.js';
import type {
  BulkCsvImportResult,
  BulkCsvPreviewRow,
  BulkCsvRowError,
  BulkImportActor,
  BulkImportEntity,
} from './imports.types.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_RE = /^[A-Za-z0-9._/-]{2,64}$/;
const SLUG_RE = /^[a-z0-9_]{2,64}$/;

const VALID_SAMPLE_STATUSES = new Set([
  'registered',
  'in_analysis',
  'stored',
  'depleted',
  'contaminated',
]);
const VALID_MATERIAL_TYPES = new Set([
  'chemical',
  'consumable',
  'media_component',
  'biological_material',
  'lab_ware',
  'other',
]);
const VALID_PLANT_STATUSES = new Set([
  'active',
  'in_culture',
  'regenerating',
  'stored',
  'depleted',
]);
const VALID_EQUIPMENT_STATUSES = new Set([
  'active',
  'out_of_service',
  'maintenance',
  'calibration',
  'out_of_order',
  'retired',
]);

interface TemplateSpec {
  fileName: string;
  headers: string[];
  exampleRow: string[];
}

const TEMPLATES: Record<BulkImportEntity, TemplateSpec> = {
  samples: {
    fileName: 'numuneler-sablon.csv',
    headers: [
      'sample_code',
      'name',
      'sample_type',
      'project_code',
      'status',
      'storage_location',
      'collection_date',
      'origin_source',
      'organism_or_species',
      'notes',
    ],
    exampleRow: [
      'SMP-2026-001',
      'Buğday Yaprak Örneği (Çeşit A)',
      'plant_tissue',
      '',
      'registered',
      '-80°C Dolap A / Raf 2',
      '2026-05-12',
      'Ankara Deneme Parseli',
      'Triticum aestivum',
      'Şahit kontrol numunesi',
    ],
  },
  inventory_items: {
    fileName: 'envanter-kalemleri-sablon.csv',
    headers: [
      'item_code',
      'name',
      'material_type',
      'category',
      'unit',
      'critical_stock_level',
      'brand',
      'catalog_number',
      'cas_number',
      'storage_conditions',
      'description',
    ],
    exampleRow: [
      'INV-CHM-001',
      'Asetonitril (HPLC Grade)',
      'chemical',
      'solvent',
      'L',
      '2.5',
      'Merck',
      '1.00030',
      '75-05-8',
      'Yanıcı dolabı, 15-25°C',
      'Kromatografi mobil faz çözücüsü',
    ],
  },
  plant_materials: {
    fileName: 'bitki-materyalleri-sablon.csv',
    headers: [
      'material_code',
      'name',
      'material_type',
      'scientific_name',
      'genus',
      'species',
      'cultivar_or_line',
      'genotype',
      'ploidy',
      'status',
      'description',
    ],
    exampleRow: [
      'PM-TR-001',
      'Gerek-79 Ekmeklik Buğday Hattı',
      'germplasm_line',
      'Triticum aestivum',
      'Triticum',
      'aestivum',
      'Gerek-79',
      'GRK79-F6',
      'hexaploid (6x)',
      'active',
      'Kuraklığa dayanıklı yerel hat',
    ],
  },
  equipment: {
    fileName: 'cihazlar-sablon.csv',
    headers: [
      'equipment_code',
      'name',
      'category',
      'brand',
      'model',
      'serial_number',
      'location',
      'status',
      'calibration_required',
      'calibration_interval_days',
      'maintenance_interval_days',
      'notes',
    ],
    exampleRow: [
      'EQ-HPLC-01',
      'Yüksek Basınçlı Sıvı Kromatografisi',
      'chromatography',
      'Agilent',
      '1260 Infinity II',
      'DEAG-2026-019',
      'Enstrümantal Analiz Odası B12',
      'active',
      'true',
      '365',
      '180',
      'DAD dedektörlü analitik sistem',
    ],
  },
};

export function getBulkCsvTemplate(entity: BulkImportEntity): {
  fileName: string;
  csv: string;
} {
  const spec = TEMPLATES[entity];
  return {
    fileName: spec.fileName,
    csv: buildCsvDocument(spec.headers, [spec.exampleRow], ',', true),
  };
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function parseOptionalNumber(raw: string, decimalSep: '.' | ','): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = decimalSep === ',' ? trimmed.replace(',', '.') : trimmed;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : Number.NaN;
}

function parseOptionalBoolean(raw: string, defaultValue: boolean): boolean | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return defaultValue;
  if (['true', '1', 'yes', 'evet', 'e'].includes(trimmed)) return true;
  if (['false', '0', 'no', 'hayır', 'hayir', 'h'].includes(trimmed)) return false;
  return null;
}

function parseOptionalDate(raw: string): string | null | 'INVALID' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!ISO_DATE_RE.test(trimmed) || Number.isNaN(Date.parse(`${trimmed}T00:00:00Z`))) {
    return 'INVALID';
  }
  return trimmed;
}

export async function importEntitiesFromCsv(
  pool: DbPool,
  actor: BulkImportActor,
  entity: BulkImportEntity,
  input: {
    csvContent: string;
    delimiter?: ',' | ';' | null;
    dryRun?: boolean;
  }
): Promise<BulkCsvImportResult> {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'BULK_IMPORT_FORBIDDEN', 'Gözlemci rolü toplu CSV içe aktarma yapamaz.');
  }

  const parsed = parseCsvContent(input.csvContent, input.delimiter ?? null);
  if (parsed.rows.length === 0) {
    throw new AppError(400, 'CSV_NO_DATA_ROWS', 'CSV dosyasında içe aktarılacak veri satırı bulunamadı.');
  }
  if (parsed.rows.length > 1000) {
    throw new AppError(400, 'CSV_BATCH_LIMIT', 'Tek seferde en fazla 1000 satır içe aktarılabilir.');
  }

  const headerIndex = new Map<string, number>();
  parsed.headers.forEach((h, idx) => {
    const key = normalizeHeaderKey(h);
    if (key && !headerIndex.has(key)) {
      headerIndex.set(key, idx);
    }
  });

  const getCell = (row: string[], ...aliases: string[]): string => {
    for (const alias of aliases) {
      const idx = headerIndex.get(alias);
      if (idx !== undefined) {
        return (row[idx] ?? '').trim();
      }
    }
    return '';
  };

  const dryRun = Boolean(input.dryRun);
  const errors: BulkCsvRowError[] = [];
  const preview: BulkCsvPreviewRow[] = [];

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      if (entity === 'plant_materials') {
        await assertModuleWritable(client, actor.labId, 'plant_materials');
      }

      // Fetch existing codes in active lab to detect conflicts during dryRun and commit
      const existingCodes = new Set<string>();
      const projectByUpperCode = new Map<string, string>();

      if (entity === 'samples') {
        const exSamples = await client.query<{ code: string }>(
          `SELECT upper(sample_code) AS code FROM public.samples WHERE lab_id = $1`,
          [actor.labId]
        );
        const exProjects = await client.query<{ id: string; code: string }>(
          `SELECT id, upper(code) AS code FROM public.projects WHERE lab_id = $1`,
          [actor.labId]
        );
        for (const r of exSamples.rows) existingCodes.add(r.code);
        for (const p of exProjects.rows) projectByUpperCode.set(p.code, p.id);
      } else if (entity === 'inventory_items') {
        const ex = await client.query<{ code: string }>(`SELECT upper(item_code) AS code FROM public.inventory_items WHERE lab_id = $1`, [actor.labId]);
        for (const r of ex.rows) existingCodes.add(r.code);
      } else if (entity === 'plant_materials') {
        const ex = await client.query<{ code: string }>(`SELECT upper(material_code) AS code FROM public.plant_materials WHERE lab_id = $1`, [actor.labId]);
        for (const r of ex.rows) existingCodes.add(r.code);
      } else if (entity === 'equipment') {
        const ex = await client.query<{ code: string }>(`SELECT upper(equipment_code) AS code FROM public.equipment WHERE lab_id = $1`, [actor.labId]);
        for (const r of ex.rows) existingCodes.add(r.code);
      }

      const seenInFile = new Set<string>();
      const preparedRows: Array<{ rowNumber: number; payload: Record<string, unknown> }> = [];

      for (let i = 0; i < parsed.rows.length; i += 1) {
        const row = parsed.rows[i]!;
        const rowNumber = i + 2; // 1-based including header row
        const rowErrorsStart = errors.length;

        const addErr = (field: string, code: string, message: string) => {
          errors.push({ rowNumber, field, code, message });
        };

        if (entity === 'samples') {
          const sampleCode = getCell(row, 'sample_code', 'samplecode', 'code');
          const name = getCell(row, 'name', 'sample_name');
          const sampleType = (getCell(row, 'sample_type', 'sampletype', 'type') || 'other').toLowerCase();
          const projectCode = getCell(row, 'project_code', 'projectcode');
          const status = (getCell(row, 'status') || 'registered').toLowerCase();
          const storageLocation = getCell(row, 'storage_location', 'storagelocation') || null;
          const collectionDateRaw = getCell(row, 'collection_date', 'collectiondate');
          const originSource = getCell(row, 'origin_source', 'originsource') || null;
          const organismOrSpecies = getCell(row, 'organism_or_species', 'organismorspecies', 'species') || null;
          const notes = getCell(row, 'notes') || null;

          if (!sampleCode || !CODE_RE.test(sampleCode)) {
            addErr('sample_code', 'INVALID_CODE', 'sample_code 2-64 karakter (harf, rakam, -, _, ., /) olmalıdır.');
          } else {
            const upper = sampleCode.toUpperCase();
            if (seenInFile.has(upper)) addErr('sample_code', 'DUPLICATE_IN_CSV', `CSV içinde yinelenen numune kodu: ${sampleCode}`);
            else if (existingCodes.has(upper)) addErr('sample_code', 'ALREADY_EXISTS', `Numune kodu laboratuvarda zaten mevcut: ${sampleCode}`);
            seenInFile.add(upper);
          }
          if (!name || name.length < 2 || name.length > 240) {
            addErr('name', 'INVALID_NAME', 'Numune adı 2-240 karakter olmalıdır.');
          }
          if (!SLUG_RE.test(sampleType)) {
            addErr('sample_type', 'INVALID_SAMPLE_TYPE', 'sample_type küçük harf, rakam ve alt çizgi içermelidir (ör. plant_tissue).');
          }
          if (!VALID_SAMPLE_STATUSES.has(status)) {
            addErr('status', 'INVALID_STATUS', `Geçersiz durum: ${status}`);
          }
          const collectionDate = parseOptionalDate(collectionDateRaw);
          if (collectionDate === 'INVALID') {
            addErr('collection_date', 'INVALID_DATE', 'collection_date YYYY-AA-GG biçiminde olmalıdır.');
          }
          let projectId: string | null = null;
          if (projectCode) {
            const resolvedProjectId = projectByUpperCode.get(projectCode.toUpperCase());
            if (!resolvedProjectId) {
              addErr('project_code', 'PROJECT_NOT_FOUND', `Proje kodu bulunamadı veya erişiminiz yok: ${projectCode}`);
            } else {
              projectId = resolvedProjectId;
            }
          }

          const valid = errors.length === rowErrorsStart;
          if (preview.length < 25) {
            preview.push({
              rowNumber,
              code: sampleCode || '—',
              name: name || '—',
              summary: `${sampleType} · ${status}${storageLocation ? ` · ${storageLocation}` : ''}`,
              valid,
            });
          }
          if (valid) {
            preparedRows.push({
              rowNumber,
              payload: {
                sampleCode,
                name,
                sampleType,
                projectId,
                status,
                storageLocation,
                collectionDate,
                originSource,
                organismOrSpecies,
                notes,
              },
            });
          }
        } else if (entity === 'inventory_items') {
          const itemCode = getCell(row, 'item_code', 'itemcode', 'code');
          const name = getCell(row, 'name', 'item_name');
          const materialType = (getCell(row, 'material_type', 'materialtype') || 'consumable').toLowerCase();
          const category = getCell(row, 'category') || 'general';
          const unit = getCell(row, 'unit') || 'adet';
          const criticalRaw = getCell(row, 'critical_stock_level', 'criticalstocklevel');
          const criticalStockLevel = parseOptionalNumber(criticalRaw, parsed.decimalSeparator);
          const brand = getCell(row, 'brand') || null;
          const catalogNumber = getCell(row, 'catalog_number', 'catalognumber') || null;
          const casNumber = getCell(row, 'cas_number', 'casnumber') || null;
          const storageConditions = getCell(row, 'storage_conditions', 'storageconditions') || null;
          const description = getCell(row, 'description') || null;

          if (!itemCode || !CODE_RE.test(itemCode)) {
            addErr('item_code', 'INVALID_CODE', 'item_code 2-64 karakter (harf, rakam, -, _, ., /) olmalıdır.');
          } else {
            const upper = itemCode.toUpperCase();
            if (seenInFile.has(upper)) addErr('item_code', 'DUPLICATE_IN_CSV', `CSV içinde yinelenen kalem kodu: ${itemCode}`);
            else if (existingCodes.has(upper)) addErr('item_code', 'ALREADY_EXISTS', `Kalem kodu laboratuvarda zaten mevcut: ${itemCode}`);
            seenInFile.add(upper);
          }
          if (!name || name.length < 2 || name.length > 240) {
            addErr('name', 'INVALID_NAME', 'Kalem adı 2-240 karakter olmalıdır.');
          }
          if (!VALID_MATERIAL_TYPES.has(materialType)) {
            addErr('material_type', 'INVALID_MATERIAL_TYPE', `Geçersiz material_type: ${materialType}`);
          }
          if (criticalStockLevel !== null && (Number.isNaN(criticalStockLevel) || criticalStockLevel < 0)) {
            addErr('critical_stock_level', 'INVALID_NUMBER', 'critical_stock_level negatif olmayan bir sayı olmalıdır.');
          }

          const valid = errors.length === rowErrorsStart;
          if (preview.length < 25) {
            preview.push({
              rowNumber,
              code: itemCode || '—',
              name: name || '—',
              summary: `${materialType} · ${unit}${brand ? ` · ${brand}` : ''}`,
              valid,
            });
          }
          if (valid) {
            preparedRows.push({
              rowNumber,
              payload: {
                itemCode,
                name,
                materialType,
                category,
                unit,
                criticalStockLevel: criticalStockLevel ?? 0,
                brand,
                catalogNumber,
                casNumber,
                storageConditions,
                description,
              },
            });
          }
        } else if (entity === 'plant_materials') {
          const materialCode = getCell(row, 'material_code', 'materialcode', 'code');
          const name = getCell(row, 'name', 'material_name');
          const materialType = (getCell(row, 'material_type', 'materialtype') || 'germplasm_line').toLowerCase();
          const scientificName = getCell(row, 'scientific_name', 'scientificname') || null;
          const genus = getCell(row, 'genus') || null;
          const species = getCell(row, 'species') || null;
          const cultivarOrLine = getCell(row, 'cultivar_or_line', 'cultivarorline', 'cultivar') || null;
          const genotype = getCell(row, 'genotype') || null;
          const ploidy = getCell(row, 'ploidy') || null;
          const status = (getCell(row, 'status') || 'active').toLowerCase();
          const description = getCell(row, 'description') || null;

          if (!materialCode || !CODE_RE.test(materialCode)) {
            addErr('material_code', 'INVALID_CODE', 'material_code 2-64 karakter olmalıdır.');
          } else {
            const upper = materialCode.toUpperCase();
            if (seenInFile.has(upper)) addErr('material_code', 'DUPLICATE_IN_CSV', `CSV içinde yinelenen materyal kodu: ${materialCode}`);
            else if (existingCodes.has(upper)) addErr('material_code', 'ALREADY_EXISTS', `Materyal kodu laboratuvarda zaten mevcut: ${materialCode}`);
            seenInFile.add(upper);
          }
          if (!name || name.length < 2 || name.length > 240) {
            addErr('name', 'INVALID_NAME', 'Materyal adı 2-240 karakter olmalıdır.');
          }
          if (!SLUG_RE.test(materialType)) {
            addErr('material_type', 'INVALID_MATERIAL_TYPE', 'material_type küçük harf/alt çizgi biçiminde olmalıdır.');
          }
          if (!VALID_PLANT_STATUSES.has(status)) {
            addErr('status', 'INVALID_STATUS', `Geçersiz durum: ${status}`);
          }

          const valid = errors.length === rowErrorsStart;
          if (preview.length < 25) {
            preview.push({
              rowNumber,
              code: materialCode || '—',
              name: name || '—',
              summary: `${materialType}${scientificName ? ` · ${scientificName}` : ''}`,
              valid,
            });
          }
          if (valid) {
            preparedRows.push({
              rowNumber,
              payload: {
                materialCode,
                name,
                materialType,
                scientificName,
                genus,
                species,
                cultivarOrLine,
                genotype,
                ploidy,
                status,
                description,
              },
            });
          }
        } else {
          // equipment
          const equipmentCode = getCell(row, 'equipment_code', 'equipmentcode', 'code');
          const name = getCell(row, 'name', 'equipment_name');
          const category = getCell(row, 'category') || 'general';
          const brand = getCell(row, 'brand') || null;
          const model = getCell(row, 'model') || null;
          const serialNumber = getCell(row, 'serial_number', 'serialnumber') || null;
          const location = getCell(row, 'location') || null;
          const status = (getCell(row, 'status') || 'active').toLowerCase();
          const calibrationRequired = parseOptionalBoolean(
            getCell(row, 'calibration_required', 'calibrationrequired'),
            false
          );
          const calInterval = parseOptionalNumber(
            getCell(row, 'calibration_interval_days', 'calibrationintervaldays'),
            parsed.decimalSeparator
          );
          const maintInterval = parseOptionalNumber(
            getCell(row, 'maintenance_interval_days', 'maintenanceintervaldays'),
            parsed.decimalSeparator
          );
          const notes = getCell(row, 'notes') || null;

          if (!equipmentCode || !CODE_RE.test(equipmentCode)) {
            addErr('equipment_code', 'INVALID_CODE', 'equipment_code 2-64 karakter olmalıdır.');
          } else {
            const upper = equipmentCode.toUpperCase();
            if (seenInFile.has(upper)) addErr('equipment_code', 'DUPLICATE_IN_CSV', `CSV içinde yinelenen cihaz kodu: ${equipmentCode}`);
            else if (existingCodes.has(upper)) addErr('equipment_code', 'ALREADY_EXISTS', `Cihaz kodu laboratuvarda zaten mevcut: ${equipmentCode}`);
            seenInFile.add(upper);
          }
          if (!name || name.length < 2 || name.length > 240) {
            addErr('name', 'INVALID_NAME', 'Cihaz adı 2-240 karakter olmalıdır.');
          }
          if (!VALID_EQUIPMENT_STATUSES.has(status)) {
            addErr('status', 'INVALID_STATUS', `Geçersiz cihaz durumu: ${status}`);
          }
          if (calibrationRequired === null) {
            addErr('calibration_required', 'INVALID_BOOLEAN', 'calibration_required true/false veya evet/hayır olmalıdır.');
          }
          if (calInterval !== null && (Number.isNaN(calInterval) || calInterval < 1 || !Number.isInteger(calInterval))) {
            addErr('calibration_interval_days', 'INVALID_INTEGER', 'calibration_interval_days pozitif tam sayı olmalıdır.');
          }
          if (maintInterval !== null && (Number.isNaN(maintInterval) || maintInterval < 1 || !Number.isInteger(maintInterval))) {
            addErr('maintenance_interval_days', 'INVALID_INTEGER', 'maintenance_interval_days pozitif tam sayı olmalıdır.');
          }

          const valid = errors.length === rowErrorsStart;
          if (preview.length < 25) {
            preview.push({
              rowNumber,
              code: equipmentCode || '—',
              name: name || '—',
              summary: `${category} · ${status}${brand ? ` · ${brand}` : ''}`,
              valid,
            });
          }
          if (valid) {
            preparedRows.push({
              rowNumber,
              payload: {
                equipmentCode,
                name,
                category,
                brand,
                model,
                serialNumber,
                location,
                status,
                calibrationRequired: calibrationRequired ?? false,
                calibrationIntervalDays: calInterval,
                maintenanceIntervalDays: maintInterval,
                notes,
              },
            });
          }
        }
      }

      if (dryRun || errors.length > 0) {
        return {
          entity,
          dryRun,
          delimiter: parsed.delimiter,
          totalRows: parsed.rows.length,
          validRows: preparedRows.length,
          errorCount: errors.length,
          importedCount: 0,
          createdIds: [],
          preview,
          errors,
        };
      }

      // Atomic insert inside authenticated RLS transaction
      const createdIds: string[] = [];
      for (const item of preparedRows) {
        const p = item.payload;
        if (entity === 'samples') {
          const scopeType = p.projectId ? 'project' : 'lab_unassigned';
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.samples (
               lab_id, project_id, scope_type, sample_code, name, sample_type, status,
               storage_location, collection_date, source, organism_species,
               notes, responsible_researcher_id, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, $12, $13, $13)
             RETURNING id`,
            [
              actor.labId,
              p.projectId,
              scopeType,
              p.sampleCode,
              p.name,
              p.sampleType,
              p.status,
              p.storageLocation,
              p.collectionDate,
              p.originSource,
              p.organismOrSpecies,
              p.notes,
              actor.userId,
            ]
          );
          createdIds.push(ins.rows[0]!.id);
        } else if (entity === 'inventory_items') {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.inventory_items (
               lab_id, item_code, name, material_type, category, base_unit,
               critical_stock_level, manufacturer, catalog_number, cas_number,
               storage_conditions, description, status, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'active', $13)
             RETURNING id`,
            [
              actor.labId,
              p.itemCode,
              p.name,
              p.materialType,
              p.category,
              p.unit,
              p.criticalStockLevel,
              p.brand,
              p.catalogNumber,
              p.casNumber,
              p.storageConditions,
              p.description,
              actor.userId,
            ]
          );
          createdIds.push(ins.rows[0]!.id);
        } else if (entity === 'plant_materials') {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.plant_materials (
               lab_id, material_code, name, material_type, scientific_name,
               genus, species, cultivar_or_line, genotype, ploidy,
               status, description, responsible_researcher_id, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)
             RETURNING id`,
            [
              actor.labId,
              p.materialCode,
              p.name,
              p.materialType,
              p.scientificName,
              p.genus,
              p.species,
              p.cultivarOrLine,
              p.genotype,
              p.ploidy,
              p.status,
              p.description,
              actor.userId,
            ]
          );
          createdIds.push(ins.rows[0]!.id);
        } else {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.equipment (
               lab_id, equipment_code, name, category, brand, model,
               serial_number, physical_location, status, requires_calibration,
               calibration_interval_days, maintenance_interval_days,
               description, responsible_user_id, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
             RETURNING id`,
            [
              actor.labId,
              p.equipmentCode,
              p.name,
              p.category,
              p.brand,
              p.model,
              p.serialNumber,
              p.location,
              p.status,
              p.calibrationRequired,
              p.calibrationIntervalDays,
              p.maintenanceIntervalDays,
              p.notes,
              actor.userId,
            ]
          );
          createdIds.push(ins.rows[0]!.id);
        }
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'imports.csv.completed',
        entityType: entity,
        entityId: createdIds[0] ?? actor.labId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          entity,
          importedCount: createdIds.length,
        },
      });

      return {
        entity,
        dryRun: false,
        delimiter: parsed.delimiter,
        totalRows: parsed.rows.length,
        validRows: preparedRows.length,
        errorCount: 0,
        importedCount: createdIds.length,
        createdIds,
        preview,
        errors: [],
      };
    }
  );
}
