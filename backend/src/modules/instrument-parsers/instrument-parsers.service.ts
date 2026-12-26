import { createHash } from 'node:crypto';
import type pg from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { assertNotInRestoreRecoveryMode } from '../ops/backup.service.js';
import {
  acquireCrossProcessStorageMutationSharedLock,
  getStorageAdapter,
  validateFileContentAndMime,
} from '../ops/storage.adapter.js';
import { formatPlateLabel } from '../worklists/worklists.service.js';
import {
  BUILT_IN_INSTRUMENT_PRESETS,
  findBuiltInPreset,
  parseInstrumentFile,
} from './instrument-parser-engine.js';
import type {
  BuiltInInstrumentPreset,
  InstrumentImportLogItem,
  InstrumentImportPreviewResponse,
  InstrumentImportTargetType,
  InstrumentImportWarning,
  InstrumentParserActor,
  InstrumentParserProfileItem,
  InstrumentType,
  ParserConfigSpec,
  ParserDelimiter,
  ParserFormat,
  ParserValueTransform,
  PreviewInstrumentRow,
} from './instrument-parsers.types.js';

function assertCanWrite(actor: InstrumentParserActor): void {
  if (actor.role === 'viewer') {
    throw new AppError(
      403,
      'FORBIDDEN_INSTRUMENT_PARSER_MUTATION',
      'İzleyici rolü cihaz şablonu veya veri aktarımı yapamaz.'
    );
  }
}

function sanitizeVariableCode(label: string, fallbackIdx: number): string {
  const normalized = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
  return normalized.length >= 2 ? normalized : `inst_var_${fallbackIdx}`;
}

function resolveMimeTypeForEvidence(fileName: string, format: ParserFormat): string {
  const lower = fileName.trim().toLowerCase();
  if (format === 'json_path' || lower.endsWith('.json')) {
    return 'application/json';
  }
  if (lower.endsWith('.csv')) {
    return 'text/csv';
  }
  return 'text/plain';
}

function handleProfilePgError(err: unknown): never {
  if (err instanceof AppError) throw err;
  const pgErr = err as { code?: string; constraint?: string };
  if (pgErr?.code === '23505') {
    throw new AppError(
      409,
      'PARSER_PROFILE_CODE_CONFLICT',
      'Bu şablon kodu laboratuvarda zaten kullanılıyor.'
    );
  }
  if (pgErr?.code === '23503') {
    throw new AppError(
      400,
      'PARSER_PROFILE_REFERENCE_INVALID',
      'Seçilen cihaz veya analitik metot bu laboratuvarda bulunamadı.'
    );
  }
  throw err;
}

const PROFILE_SELECT_SQL = `
  SELECT p.id,
         p.lab_id AS "labId",
         p.code,
         p.name,
         p.instrument_type AS "instrumentType",
         p.equipment_id AS "equipmentId",
         eq.equipment_code AS "equipmentCode",
         eq.name AS "equipmentName",
         p.analytical_method_id AS "analyticalMethodId",
         am.method_code AS "analyticalMethodCode",
         am.name AS "analyticalMethodName",
         p.format,
         p.delimiter,
         p.skip_rows AS "skipRows",
         p.header_row_index AS "headerRowIndex",
         p.sample_code_column AS "sampleCodeColumn",
         p.value_column AS "valueColumn",
         p.analyte_column AS "analyteColumn",
         p.unit_column AS "unitColumn",
         p.well_column AS "wellColumn",
         p.column_map AS "columnMap",
         p.value_transform AS "valueTransform",
         p.is_active AS "isActive",
         p.created_by AS "createdBy",
         cu.full_name AS "createdByName",
         p.created_at::text AS "createdAt",
         p.updated_at::text AS "updatedAt"
  FROM public.instrument_parser_profiles p
  JOIN public.users cu ON cu.id = p.created_by
  LEFT JOIN public.equipment eq ON eq.id = p.equipment_id AND eq.lab_id = p.lab_id
  LEFT JOIN public.analytical_methods am ON am.id = p.analytical_method_id AND am.lab_id = p.lab_id
`;

async function resolveParserConfigInTx(
  client: pg.PoolClient,
  labId: string,
  input: {
    profileId?: string | null;
    presetCode?: string | null;
    profileConfig?: ParserConfigSpec | null;
  }
): Promise<{ profileId: string | null; config: ParserConfigSpec }> {
  if (input.profileId) {
    const res = await client.query<{
      id: string;
      format: ParserFormat;
      delimiter: ParserDelimiter;
      skip_rows: number;
      header_row_index: number;
      sample_code_column: string | null;
      value_column: string | null;
      analyte_column: string | null;
      unit_column: string | null;
      well_column: string | null;
      column_map: Record<string, string>;
      value_transform: ParserValueTransform;
    }>(
      `SELECT id, format, delimiter, skip_rows, header_row_index,
              sample_code_column, value_column, analyte_column, unit_column, well_column,
              column_map, value_transform
       FROM public.instrument_parser_profiles
       WHERE id = $1 AND lab_id = $2`,
      [input.profileId, labId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'PARSER_PROFILE_NOT_FOUND', 'Seçilen cihaz ayrıştırıcı şablonu bulunamadı.');
    }
    return {
      profileId: row.id,
      config: {
        format: row.format,
        delimiter: row.delimiter,
        skipRows: row.skip_rows,
        headerRowIndex: row.header_row_index,
        sampleCodeColumn: row.sample_code_column,
        valueColumn: row.value_column,
        analyteColumn: row.analyte_column,
        unitColumn: row.unit_column,
        wellColumn: row.well_column,
        columnMap: row.column_map ?? {},
        valueTransform: row.value_transform ?? {},
      },
    };
  }

  if (input.presetCode) {
    const preset = findBuiltInPreset(input.presetCode);
    if (!preset) {
      throw new AppError(404, 'PARSER_PRESET_NOT_FOUND', `Hazır ön-ayar bulunamadı: ${input.presetCode}`);
    }
    return { profileId: null, config: preset.config };
  }

  if (input.profileConfig) {
    return { profileId: null, config: input.profileConfig };
  }

  throw new AppError(
    400,
    'MISSING_PARSER_PROFILE',
    'Önizleme veya aktarım için bir şablon (profileId), hazır ön-ayar (presetCode) veya şablon yapılandırması belirtilmelidir.'
  );
}

export function listBuiltInPresets(): readonly BuiltInInstrumentPreset[] {
  return BUILT_IN_INSTRUMENT_PRESETS;
}

export async function listParserProfiles(
  pool: DbPool,
  actor: InstrumentParserActor,
  filters?: { activeOnly?: boolean; instrumentType?: InstrumentType }
): Promise<InstrumentParserProfileItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const conditions = ['p.lab_id = $1'];
      const values: unknown[] = [actor.labId];

      if (filters?.activeOnly) {
        conditions.push('p.is_active = true');
      }
      if (filters?.instrumentType) {
        values.push(filters.instrumentType);
        conditions.push(`p.instrument_type = $${values.length}`);
      }

      const res = await client.query<InstrumentParserProfileItem>(
        `${PROFILE_SELECT_SQL}
         WHERE ${conditions.join(' AND ')}
         ORDER BY p.is_active DESC, p.updated_at DESC, p.name ASC`,
        values
      );
      return res.rows;
    }
  );
}

export async function createParserProfile(
  pool: DbPool,
  actor: InstrumentParserActor,
  input: {
    code: string;
    name: string;
    instrumentType?: InstrumentType;
    equipmentId?: string | null;
    analyticalMethodId?: string | null;
    format: ParserFormat;
    delimiter?: ParserDelimiter;
    skipRows?: number;
    headerRowIndex?: number;
    sampleCodeColumn?: string | null;
    valueColumn?: string | null;
    analyteColumn?: string | null;
    unitColumn?: string | null;
    wellColumn?: string | null;
    columnMap?: Record<string, string>;
    valueTransform?: ParserValueTransform;
    isActive?: boolean;
  }
): Promise<InstrumentParserProfileItem> {
  assertCanWrite(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      try {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.instrument_parser_profiles (
             lab_id, code, name, instrument_type, equipment_id, analytical_method_id,
             format, delimiter, skip_rows, header_row_index,
             sample_code_column, value_column, analyte_column, unit_column, well_column,
             column_map, value_transform, is_active, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18, $19)
           RETURNING id`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            input.instrumentType ?? 'general',
            input.equipmentId ?? null,
            input.analyticalMethodId ?? null,
            input.format,
            input.delimiter ?? 'auto',
            input.skipRows ?? 0,
            input.headerRowIndex ?? 0,
            input.sampleCodeColumn?.trim() || null,
            input.valueColumn?.trim() || null,
            input.analyteColumn?.trim() || null,
            input.unitColumn?.trim() || null,
            input.wellColumn?.trim() || null,
            JSON.stringify(input.columnMap ?? {}),
            JSON.stringify(input.valueTransform ?? {}),
            input.isActive ?? true,
            actor.userId,
          ]
        );
        const profileId = ins.rows[0]!.id;

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'instrument_parser.profile.created',
          entityType: 'instrument_parser_profile',
          entityId: profileId,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: input.code.trim(),
            format: input.format,
            instrumentType: input.instrumentType ?? 'general',
          },
        });

        const res = await client.query<InstrumentParserProfileItem>(
          `${PROFILE_SELECT_SQL} WHERE p.id = $1 AND p.lab_id = $2`,
          [profileId, actor.labId]
        );
        return res.rows[0]!;
      } catch (err) {
        handleProfilePgError(err);
      }
    }
  );
}

export async function updateParserProfile(
  pool: DbPool,
  actor: InstrumentParserActor,
  profileId: string,
  input: {
    name?: string;
    instrumentType?: InstrumentType;
    equipmentId?: string | null;
    analyticalMethodId?: string | null;
    format?: ParserFormat;
    delimiter?: ParserDelimiter;
    skipRows?: number;
    headerRowIndex?: number;
    sampleCodeColumn?: string | null;
    valueColumn?: string | null;
    analyteColumn?: string | null;
    unitColumn?: string | null;
    wellColumn?: string | null;
    columnMap?: Record<string, string>;
    valueTransform?: ParserValueTransform;
    isActive?: boolean;
  }
): Promise<InstrumentParserProfileItem> {
  assertCanWrite(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const sets: string[] = [];
      const values: unknown[] = [];
      const push = (col: string, val: unknown, cast = '') => {
        values.push(val);
        sets.push(`${col} = $${values.length}${cast}`);
      };

      if (input.name !== undefined) push('name', input.name.trim());
      if (input.instrumentType !== undefined) push('instrument_type', input.instrumentType);
      if (input.equipmentId !== undefined) push('equipment_id', input.equipmentId);
      if (input.analyticalMethodId !== undefined) push('analytical_method_id', input.analyticalMethodId);
      if (input.format !== undefined) push('format', input.format);
      if (input.delimiter !== undefined) push('delimiter', input.delimiter);
      if (input.skipRows !== undefined) push('skip_rows', input.skipRows);
      if (input.headerRowIndex !== undefined) push('header_row_index', input.headerRowIndex);
      if (input.sampleCodeColumn !== undefined) push('sample_code_column', input.sampleCodeColumn?.trim() || null);
      if (input.valueColumn !== undefined) push('value_column', input.valueColumn?.trim() || null);
      if (input.analyteColumn !== undefined) push('analyte_column', input.analyteColumn?.trim() || null);
      if (input.unitColumn !== undefined) push('unit_column', input.unitColumn?.trim() || null);
      if (input.wellColumn !== undefined) push('well_column', input.wellColumn?.trim() || null);
      if (input.columnMap !== undefined) push('column_map', JSON.stringify(input.columnMap), '::jsonb');
      if (input.valueTransform !== undefined) push('value_transform', JSON.stringify(input.valueTransform), '::jsonb');
      if (input.isActive !== undefined) push('is_active', input.isActive);

      if (sets.length > 0) {
        values.push(profileId, actor.labId);
        try {
          const upd = await client.query(
            `UPDATE public.instrument_parser_profiles
             SET ${sets.join(', ')}
             WHERE id = $${values.length - 1} AND lab_id = $${values.length}
             RETURNING id`,
            values
          );
          if (upd.rowCount === 0) {
            throw new AppError(404, 'PARSER_PROFILE_NOT_FOUND', 'Cihaz ayrıştırıcı şablonu bulunamadı.');
          }
        } catch (err) {
          handleProfilePgError(err);
        }

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'instrument_parser.profile.updated',
          entityType: 'instrument_parser_profile',
          entityId: profileId,
          ipAddress: actor.ipAddress ?? null,
          metadata: { fields: Object.keys(input) },
        });
      }

      const res = await client.query<InstrumentParserProfileItem>(
        `${PROFILE_SELECT_SQL} WHERE p.id = $1 AND p.lab_id = $2`,
        [profileId, actor.labId]
      );
      if (!res.rows[0]) {
        throw new AppError(404, 'PARSER_PROFILE_NOT_FOUND', 'Cihaz ayrıştırıcı şablonu bulunamadı.');
      }
      return res.rows[0];
    }
  );
}

export async function listInstrumentImportLogs(
  pool: DbPool,
  actor: InstrumentParserActor,
  filters?: { targetType?: InstrumentImportTargetType; targetId?: string }
): Promise<InstrumentImportLogItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const conditions = ['l.lab_id = $1'];
      const values: unknown[] = [actor.labId];

      if (filters?.targetType) {
        values.push(filters.targetType);
        conditions.push(`l.target_type = $${values.length}`);
      }
      if (filters?.targetId) {
        values.push(filters.targetId);
        conditions.push(`l.target_id = $${values.length}`);
      }

      const res = await client.query<InstrumentImportLogItem>(
        `SELECT l.id,
                l.lab_id AS "labId",
                l.profile_id AS "profileId",
                p.code AS "profileCode",
                p.name AS "profileName",
                l.target_type AS "targetType",
                l.target_id AS "targetId",
                l.raw_file_id AS "rawFileId",
                l.file_name AS "fileName",
                l.file_sha256 AS "fileSha256",
                l.parsed_row_count AS "parsedRowCount",
                l.imported_row_count AS "importedRowCount",
                l.skipped_row_count AS "skippedRowCount",
                l.warnings,
                l.imported_by AS "importedBy",
                u.full_name AS "importedByName",
                l.imported_at::text AS "importedAt"
         FROM public.instrument_import_logs l
         JOIN public.users u ON u.id = l.imported_by
         LEFT JOIN public.instrument_parser_profiles p ON p.id = l.profile_id AND p.lab_id = l.lab_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY l.imported_at DESC
         LIMIT 100`,
        values
      );
      return res.rows;
    }
  );
}

async function resolveRowsWithLabContextInTx(
  client: pg.PoolClient,
  labId: string,
  parsedRows: ReturnType<typeof parseInstrumentFile>['rows'],
  targetType?: InstrumentImportTargetType | null,
  targetId?: string | null
): Promise<{
  previewRows: PreviewInstrumentRow[];
  extraWarnings: InstrumentImportWarning[];
  matchedSampleCount: number;
  unmatchedSampleCount: number;
  validRowCount: number;
}> {
  const sampleCodes = Array.from(
    new Set(
      parsedRows
        .map((r) => r.sampleCode?.trim().toUpperCase())
        .filter((c): c is string => Boolean(c))
    )
  );

  const sampleByUpperCode = new Map<string, { id: string; sampleCode: string; name: string }>();
  if (sampleCodes.length > 0) {
    const sRes = await client.query<{ id: string; sample_code: string; name: string }>(
      `SELECT id, sample_code, name
       FROM public.samples
       WHERE lab_id = $1 AND UPPER(sample_code) = ANY($2::text[])`,
      [labId, sampleCodes]
    );
    for (const row of sRes.rows) {
      sampleByUpperCode.set(row.sample_code.toUpperCase(), {
        id: row.id,
        sampleCode: row.sample_code,
        name: row.name,
      });
    }
  }

  const wlItemByWell = new Map<string, { id: string; sampleId: string | null }>();
  const wlItemBySampleId = new Map<string, { id: string; sampleId: string | null }>();
  if (targetType === 'worklist' && targetId) {
    const wiRes = await client.query<{
      id: string;
      plate_row: number | null;
      plate_col: number | null;
      plate_label: string | null;
      sample_id: string | null;
    }>(
      `SELECT id, plate_row, plate_col, plate_label, sample_id
       FROM public.worklist_items
       WHERE worklist_id = $1 AND lab_id = $2`,
      [targetId, labId]
    );
    for (const wi of wiRes.rows) {
      if (wi.plate_row !== null && wi.plate_col !== null) {
        wlItemByWell.set(formatPlateLabel(wi.plate_row, wi.plate_col).toUpperCase(), {
          id: wi.id,
          sampleId: wi.sample_id,
        });
      }
      if (wi.plate_label) {
        wlItemByWell.set(wi.plate_label.trim().toUpperCase(), {
          id: wi.id,
          sampleId: wi.sample_id,
        });
      }
      if (wi.sample_id && !wlItemBySampleId.has(wi.sample_id)) {
        wlItemBySampleId.set(wi.sample_id, { id: wi.id, sampleId: wi.sample_id });
      }
    }
  }

  let matchedSampleCount = 0;
  let unmatchedSampleCount = 0;
  let validRowCount = 0;
  const extraWarnings: InstrumentImportWarning[] = [];

  const previewRows: PreviewInstrumentRow[] = parsedRows.map((row) => {
    const matchedSample = row.sampleCode
      ? sampleByUpperCode.get(row.sampleCode.trim().toUpperCase()) ?? null
      : null;

    let matchedWorklistItem: { id: string; sampleId: string | null } | null = null;
    if (row.plateLabel) {
      matchedWorklistItem = wlItemByWell.get(row.plateLabel.toUpperCase()) ?? null;
    }
    if (!matchedWorklistItem && matchedSample) {
      matchedWorklistItem = wlItemBySampleId.get(matchedSample.id) ?? null;
    }

    const warnings = [...row.warnings];
    let matchStatus: PreviewInstrumentRow['matchStatus'];

    if (row.numericValue === null) {
      matchStatus = 'invalid';
    } else {
      validRowCount += 1;
      if (matchedSample) {
        matchedSampleCount += 1;
        matchStatus = 'matched';
      } else if (row.sampleCode) {
        unmatchedSampleCount += 1;
        matchStatus = 'unmatched';
        warnings.push(`Numune kodu laboratuvarda eşleşmedi: ${row.sampleCode}`);
        extraWarnings.push({
          rowIndex: row.rowIndex,
          code: 'SAMPLE_NOT_FOUND',
          message: `Satır ${row.rowIndex}: "${row.sampleCode}" kodlu numune bu laboratuvarda bulunamadı.`,
        });
      } else if (row.plateLabel) {
        matchStatus = matchedWorklistItem ? 'matched' : 'well_only';
      } else {
        matchStatus = 'unmatched';
      }
    }

    return {
      ...row,
      warnings,
      matchedSampleId: matchedSample?.id ?? matchedWorklistItem?.sampleId ?? null,
      matchedSampleName: matchedSample?.name ?? null,
      matchedWorklistItemId: matchedWorklistItem?.id ?? null,
      matchStatus,
    };
  });

  return {
    previewRows,
    extraWarnings,
    matchedSampleCount,
    unmatchedSampleCount,
    validRowCount,
  };
}

export async function previewInstrumentImport(
  pool: DbPool,
  actor: InstrumentParserActor,
  input: {
    profileId?: string | null;
    presetCode?: string | null;
    profileConfig?: ParserConfigSpec | null;
    fileName?: string;
    rawContent: string;
    targetType?: InstrumentImportTargetType | null;
    targetId?: string | null;
  }
): Promise<InstrumentImportPreviewResponse> {
  const fileName = input.fileName?.trim() || 'instrument_output.txt';
  const fileSha256 = createHash('sha256').update(Buffer.from(input.rawContent, 'utf8')).digest('hex');

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const { config } = await resolveParserConfigInTx(client, actor.labId, input);
      const parsed = parseInstrumentFile(input.rawContent, config);
      const resolved = await resolveRowsWithLabContextInTx(
        client,
        actor.labId,
        parsed.rows,
        input.targetType,
        input.targetId
      );

      return {
        fileName,
        fileSha256,
        format: config.format,
        detectedDelimiter: parsed.detectedDelimiter,
        parsedRowCount: parsed.rows.length,
        validRowCount: resolved.validRowCount,
        matchedSampleCount: resolved.matchedSampleCount,
        unmatchedSampleCount: resolved.unmatchedSampleCount,
        rows: resolved.previewRows,
        warnings: [...parsed.warnings, ...resolved.extraWarnings],
      };
    }
  );
}

export async function commitInstrumentImport(
  pool: DbPool,
  actor: InstrumentParserActor,
  input: {
    profileId?: string | null;
    presetCode?: string | null;
    profileConfig?: ParserConfigSpec | null;
    targetType: InstrumentImportTargetType;
    targetId: string;
    fileName: string;
    rawContent: string;
    variableId?: string | null;
    unitId?: string | null;
    createMissingWorklistItems?: boolean;
  }
): Promise<{
  importLog: InstrumentImportLogItem;
  rawFileId: string;
  fileSha256: string;
  parsedRowCount: number;
  importedRowCount: number;
  skippedRowCount: number;
  warnings: InstrumentImportWarning[];
}> {
  assertCanWrite(actor);
  assertNotInRestoreRecoveryMode();

  const fileName = input.fileName.trim() || 'instrument_output.txt';
  const rawBytes = Buffer.from(input.rawContent, 'utf8');
  const fileSha256 = createHash('sha256').update(rawBytes).digest('hex');
  const adapter = getStorageAdapter();

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await acquireCrossProcessStorageMutationSharedLock(client);

      const { profileId, config } = await resolveParserConfigInTx(client, actor.labId, input);
      const parsed = parseInstrumentFile(input.rawContent, config);
      const resolved = await resolveRowsWithLabContextInTx(
        client,
        actor.labId,
        parsed.rows,
        input.targetType,
        input.targetId
      );

      const allWarnings: InstrumentImportWarning[] = [...parsed.warnings, ...resolved.extraWarnings];
      const declaredMime = resolveMimeTypeForEvidence(fileName, config.format);
      const validated = validateFileContentAndMime({
        filename: fileName,
        declaredMimeType: declaredMime,
        bytes: rawBytes,
      });

      const putRes = await adapter.putObject({ labId: actor.labId, bytes: rawBytes });

      try {
        // 1. Store raw instrument file as immutable SHA-256 evidence in stored_files
        const sfIns = await client.query<{ id: string }>(
          `INSERT INTO public.stored_files (
             lab_id, owner_user_id, uploaded_by_user_id, entity_type, entity_id,
             project_id, activity_id, scope_type,
             original_filename, mime_type, detected_mime_type, size_bytes, sha256_checksum,
             storage_provider, storage_key, current_version, retention_policy
           ) VALUES ($1, $2, $2, 'instrument_import', $3, NULL, NULL, 'lab_unassigned', $4, $5, $6, $7, $8, $9, $10, 1, 'regulatory_long_term')
           RETURNING id`,
          [
            actor.labId,
            actor.userId,
            input.targetId,
            validated.safeFilename,
            declaredMime,
            validated.detectedMimeType,
            putRes.sizeBytes,
            putRes.sha256Checksum,
            putRes.provider,
            putRes.storageKey,
          ]
        );
        const rawFileId = sfIns.rows[0]!.id;

        await client.query(
          `INSERT INTO public.stored_file_versions (
             file_id, lab_id, version_number, original_filename, mime_type, detected_mime_type,
             size_bytes, sha256_checksum, storage_provider, storage_key, uploaded_by_user_id, notes
           ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            rawFileId,
            actor.labId,
            validated.safeFilename,
            declaredMime,
            validated.detectedMimeType,
            putRes.sizeBytes,
            putRes.sha256Checksum,
            putRes.provider,
            putRes.storageKey,
            actor.userId,
            `Cihaz dosya aktarımı (${input.targetType}:${input.targetId})`,
          ]
        );

        let importedRowCount = 0;
        let skippedRowCount = 0;

        // 2. Apply parsed rows atomically to selected target
        if (input.targetType === 'worklist') {
          const wlRes = await client.query<{
            id: string;
            status: string;
            plate_rows: number | null;
            plate_cols: number | null;
          }>(
            `SELECT id, status, plate_rows, plate_cols
             FROM public.worklists
             WHERE id = $1 AND lab_id = $2
             FOR UPDATE`,
            [input.targetId, actor.labId]
          );
          const wl = wlRes.rows[0];
          if (!wl) {
            throw new AppError(404, 'WORKLIST_NOT_FOUND', 'Hedef çalışma listesi bulunamadı.');
          }
          if (wl.status === 'approved' || wl.status === 'cancelled') {
            throw new AppError(
              409,
              'WORKLIST_LOCKED',
              'Onaylanmış veya iptal edilmiş çalışma listesine cihaz verisi aktarılamaz.'
            );
          }

          const seqRes = await client.query<{ max_seq: number }>(
            `SELECT COALESCE(MAX(sequence_no), 0)::int AS max_seq
             FROM public.worklist_items
             WHERE worklist_id = $1 AND lab_id = $2`,
            [wl.id, actor.labId]
          );
          let nextSeq = seqRes.rows[0]?.max_seq ?? 0;

          const existingByWell = new Map<string, string>();
          const existingItemsRes = await client.query<{
            id: string;
            plate_row: number | null;
            plate_col: number | null;
          }>(
            `SELECT id, plate_row, plate_col FROM public.worklist_items WHERE worklist_id = $1 AND lab_id = $2`,
            [wl.id, actor.labId]
          );
          for (const it of existingItemsRes.rows) {
            if (it.plate_row !== null && it.plate_col !== null) {
              existingByWell.set(`${it.plate_row}:${it.plate_col}`, it.id);
            }
          }

          for (const row of resolved.previewRows) {
            if (row.numericValue === null) {
              skippedRowCount += 1;
              continue;
            }

            const existingItemId =
              row.matchedWorklistItemId ??
              (row.plateRow !== null && row.plateCol !== null
                ? existingByWell.get(`${row.plateRow}:${row.plateCol}`) ?? null
                : null);

            if (existingItemId) {
              await client.query(
                `UPDATE public.worklist_items
                 SET measured_value = $1,
                     analyte_name = COALESCE($2, analyte_name),
                     unit_text = COALESCE($3, unit_text),
                     status = CASE WHEN status = 'pending' THEN 'measured' ELSE status END,
                     updated_by = $4
                 WHERE id = $5 AND worklist_id = $6 AND lab_id = $7`,
                [
                  row.numericValue,
                  row.analyteName,
                  row.unitText,
                  actor.userId,
                  existingItemId,
                  wl.id,
                  actor.labId,
                ]
              );
              importedRowCount += 1;
            } else if (input.createMissingWorklistItems !== false) {
              nextSeq += 1;
              const canAssignPlate =
                row.plateRow !== null &&
                row.plateCol !== null &&
                (wl.plate_rows === null || row.plateRow <= wl.plate_rows) &&
                (wl.plate_cols === null || row.plateCol <= wl.plate_cols);

              const insItem = await client.query<{ id: string }>(
                `INSERT INTO public.worklist_items (
                   lab_id, worklist_id, sequence_no, plate_row, plate_col, plate_label,
                   well_role, sample_id, analyte_name, measured_value, unit_text,
                   status, qc_flag, notes, updated_by
                 ) VALUES ($1, $2, $3, $4, $5, $6, 'sample', $7, $8, $9, $10, 'measured', 'not_evaluated', $11, $12)
                 RETURNING id`,
                [
                  actor.labId,
                  wl.id,
                  nextSeq,
                  canAssignPlate ? row.plateRow : null,
                  canAssignPlate ? row.plateCol : null,
                  canAssignPlate ? row.plateLabel : null,
                  row.matchedSampleId,
                  row.analyteName,
                  row.numericValue,
                  row.unitText,
                  row.sampleCode && !row.matchedSampleId
                    ? `Eşleşmeyen cihaz numune kodu: ${row.sampleCode}`
                    : `Cihaz dosyası: ${validated.safeFilename}`,
                  actor.userId,
                ]
              );
              if (canAssignPlate && row.plateRow !== null && row.plateCol !== null) {
                existingByWell.set(`${row.plateRow}:${row.plateCol}`, insItem.rows[0]!.id);
              }
              importedRowCount += 1;
            } else {
              skippedRowCount += 1;
            }
          }

          if (wl.status === 'draft' && importedRowCount > 0) {
            await client.query(
              `UPDATE public.worklists SET status = 'in_progress' WHERE id = $1 AND lab_id = $2`,
              [wl.id, actor.labId]
            );
          }
        } else if (input.targetType === 'dataset') {
          const dsRes = await client.query<{
            id: string;
            status: string;
            experiment_id: string | null;
            eln_entry_id: string | null;
          }>(
            `SELECT id, status, experiment_id, eln_entry_id
             FROM public.scientific_datasets
             WHERE id = $1 AND lab_id = $2
             FOR UPDATE`,
            [input.targetId, actor.labId]
          );
          const ds = dsRes.rows[0];
          if (!ds) {
            throw new AppError(404, 'DATASET_NOT_FOUND', 'Hedef bilimsel veri seti bulunamadı.');
          }
          if (ds.status === 'finalized' || ds.status === 'archived') {
            throw new AppError(
              409,
              'DATASET_IMMUTABLE',
              'Kesinleştirilmiş veya arşivlenmiş veri setine cihaz dosyası aktarılamaz.'
            );
          }

          const varsRes = await client.query<{ id: string; variable_code: string; name: string; data_type: string }>(
            `SELECT id, variable_code, name, data_type
             FROM public.dataset_variables
             WHERE dataset_id = $1 AND lab_id = $2
             ORDER BY sort_order ASC, created_at ASC`,
            [ds.id, actor.labId]
          );
          const varById = new Map(varsRes.rows.map((v) => [v.id, v]));
          const varByKey = new Map<string, { id: string; data_type: string }>();
          for (const v of varsRes.rows) {
            varByKey.set(v.variable_code.toLowerCase(), { id: v.id, data_type: v.data_type });
            varByKey.set(v.name.toLowerCase(), { id: v.id, data_type: v.data_type });
          }

          let sortOrder = varsRes.rows.length;
          const batchStamp = Date.now().toString(36).slice(-5);

          for (let i = 0; i < resolved.previewRows.length; i += 1) {
            const row = resolved.previewRows[i]!;
            if (row.numericValue === null) {
              skippedRowCount += 1;
              continue;
            }

            let targetVar: { id: string; data_type: string } | undefined;
            if (input.variableId && varById.has(input.variableId)) {
              const v = varById.get(input.variableId)!;
              targetVar = { id: v.id, data_type: v.data_type };
            } else {
              const label = row.analyteName?.trim() || 'Cihaz Ölçümü';
              targetVar =
                varByKey.get(label.toLowerCase()) ??
                varByKey.get(sanitizeVariableCode(label, sortOrder + 1));

              if (!targetVar) {
                sortOrder += 1;
                const code = sanitizeVariableCode(label, sortOrder);
                const vIns = await client.query<{ id: string }>(
                  `INSERT INTO public.dataset_variables (
                     lab_id, dataset_id, variable_code, name, data_type, unit, sort_order, created_by_user_id
                   ) VALUES ($1, $2, $3, $4, 'decimal', $5, $6, $7)
                   RETURNING id`,
                  [
                    actor.labId,
                    ds.id,
                    code,
                    label.slice(0, 180),
                    row.unitText?.slice(0, 48) ?? null,
                    sortOrder,
                    actor.userId,
                  ]
                );
                targetVar = { id: vIns.rows[0]!.id, data_type: 'decimal' };
                varByKey.set(code, targetVar);
                varByKey.set(label.toLowerCase(), targetVar);
              }
            }

            const obsCode = `INST-${row.plateLabel ?? row.sampleCode ?? `R${i + 1}`}-${batchStamp}-${i + 1}`.slice(
              0,
              64
            );
            const obsIns = await client.query<{ id: string }>(
              `INSERT INTO public.dataset_observations (
                 lab_id, dataset_id, observation_code, experiment_id, sample_id,
                 eln_entry_id, observed_at, observed_by_user_id, notes
               ) VALUES ($1, $2, $3, $4, $5, $6, now(), $7, $8)
               RETURNING id`,
              [
                actor.labId,
                ds.id,
                obsCode,
                ds.experiment_id,
                row.matchedSampleId,
                ds.eln_entry_id,
                actor.userId,
                `Cihaz dosyası: ${validated.safeFilename}${row.plateLabel ? ` · Kuyu: ${row.plateLabel}` : ''}`,
              ]
            );

            const isInt = targetVar.data_type === 'integer';
            await client.query(
              `INSERT INTO public.dataset_measurements (
                 lab_id, dataset_id, observation_id, variable_id, is_missing,
                 value_integer, value_numeric, measured_by_user_id, notes, data_origin
               ) VALUES ($1, $2, $3, $4, false, $5, $6, $7, $8, 'csv_import')`,
              [
                actor.labId,
                ds.id,
                obsIns.rows[0]!.id,
                targetVar.id,
                isInt ? Math.round(row.numericValue) : null,
                isInt ? null : row.numericValue,
                actor.userId,
                `SHA-256: ${fileSha256.slice(0, 12)}`,
              ]
            );
            importedRowCount += 1;
          }
        } else if (input.targetType === 'analytical_run') {
          const runRes = await client.query<{
            id: string;
            analyte_name: string;
            default_unit_id: string | null;
          }>(
            `SELECT r.id, m.analyte_name, m.default_unit_id
             FROM public.analytical_runs r
             JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = r.lab_id
             WHERE r.id = $1 AND r.lab_id = $2
             FOR UPDATE OF r`,
            [input.targetId, actor.labId]
          );
          const run = runRes.rows[0];
          if (!run) {
            throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Hedef analitik koşu bulunamadı.');
          }

          let unitId = input.unitId ?? run.default_unit_id ?? null;
          if (!unitId) {
            const uRes = await client.query<{ id: string }>(
              `SELECT id FROM public.unit_definitions WHERE is_active = true ORDER BY unit_key ASC LIMIT 1`
            );
            unitId = uRes.rows[0]?.id ?? null;
          }
          if (!unitId) {
            throw new AppError(400, 'MISSING_UNIT_ID', 'Analitik sonuç kaydı için geçerli bir birim gereklidir.');
          }

          await client.query(
            `UPDATE public.analytical_runs
             SET raw_data_file_id = COALESCE(raw_data_file_id, $1)
             WHERE id = $2 AND lab_id = $3`,
            [rawFileId, run.id, actor.labId]
          );

          const verRes = await client.query<{ max_ver: number }>(
            `SELECT COALESCE(MAX(result_version), 0)::int AS max_ver
             FROM public.analytical_results
             WHERE run_id = $1 AND lab_id = $2`,
            [run.id, actor.labId]
          );
          let nextVer = verRes.rows[0]?.max_ver ?? 0;

          for (const row of resolved.previewRows) {
            if (row.numericValue === null) {
              skippedRowCount += 1;
              continue;
            }
            nextVer += 1;
            await client.query(
              `INSERT INTO public.analytical_results (
                 lab_id, run_id, result_version, analyte_name,
                 measured_concentration, dilution_corrected_concentration,
                 unit_id, qc_status, approval_status, created_by_user_id
               ) VALUES ($1, $2, $3, $4, $5, $5, $6, 'pending', 'draft', $7)`,
              [
                actor.labId,
                run.id,
                nextVer,
                (row.analyteName?.trim() || run.analyte_name).slice(0, 160),
                row.numericValue,
                unitId,
                actor.userId,
              ]
            );
            importedRowCount += 1;
          }
        }

        // 3. Write immutable instrument_import_logs record
        const logIns = await client.query<{ id: string }>(
          `INSERT INTO public.instrument_import_logs (
             lab_id, profile_id, target_type, target_id, raw_file_id,
             file_name, file_sha256, parsed_row_count, imported_row_count, skipped_row_count,
             warnings, imported_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
           RETURNING id`,
          [
            actor.labId,
            profileId,
            input.targetType,
            input.targetId,
            rawFileId,
            validated.safeFilename,
            fileSha256,
            parsed.rows.length,
            importedRowCount,
            skippedRowCount,
            JSON.stringify(allWarnings),
            actor.userId,
          ]
        );
        const logId = logIns.rows[0]!.id;

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'instrument_parser.imported',
          entityType: 'instrument_import_log',
          entityId: logId,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            profileId,
            presetCode: input.presetCode ?? null,
            targetType: input.targetType,
            targetId: input.targetId,
            rawFileId,
            fileName: validated.safeFilename,
            fileSha256,
            parsedRowCount: parsed.rows.length,
            importedRowCount,
            skippedRowCount,
          },
        });

        const logRes = await client.query<InstrumentImportLogItem>(
          `SELECT l.id,
                  l.lab_id AS "labId",
                  l.profile_id AS "profileId",
                  p.code AS "profileCode",
                  p.name AS "profileName",
                  l.target_type AS "targetType",
                  l.target_id AS "targetId",
                  l.raw_file_id AS "rawFileId",
                  l.file_name AS "fileName",
                  l.file_sha256 AS "fileSha256",
                  l.parsed_row_count AS "parsedRowCount",
                  l.imported_row_count AS "importedRowCount",
                  l.skipped_row_count AS "skippedRowCount",
                  l.warnings,
                  l.imported_by AS "importedBy",
                  u.full_name AS "importedByName",
                  l.imported_at::text AS "importedAt"
           FROM public.instrument_import_logs l
           JOIN public.users u ON u.id = l.imported_by
           LEFT JOIN public.instrument_parser_profiles p ON p.id = l.profile_id AND p.lab_id = l.lab_id
           WHERE l.id = $1 AND l.lab_id = $2`,
          [logId, actor.labId]
        );

        return {
          importLog: logRes.rows[0]!,
          rawFileId,
          fileSha256,
          parsedRowCount: parsed.rows.length,
          importedRowCount,
          skippedRowCount,
          warnings: allWarnings,
        };
      } catch (err) {
        await adapter.deleteObject?.(putRes.storageKey).catch(() => {});
        throw err;
      }
    }
  );
}
