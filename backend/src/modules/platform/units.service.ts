import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';

export interface UnitDimensionItem {
  id: string;
  labId: string | null;
  dimensionKey: string;
  displayName: string;
  description: string;
  baseUnitKey: string;
  isSystem: boolean;
  isActive: boolean;
}

export interface UnitDefinitionItem {
  id: string;
  labId: string | null;
  dimensionId: string;
  dimensionKey: string;
  dimensionName: string;
  unitKey: string;
  displayName: string;
  symbol: string;
  conversionFactor: string;
  conversionOffset: string;
  isBaseUnit: boolean;
  isSystem: boolean;
  isActive: boolean;
  precision: number;
}

export interface UnitConversionResult {
  originalValue: string;
  convertedValue: string;
  baseValue: string;
  dimensionKey: string;
  fromUnit: { id: string; unitKey: string; symbol: string; displayName: string };
  toUnit: { id: string; unitKey: string; symbol: string; displayName: string; precision: number };
}

function assertLabAdmin(actor: AdminActor): void {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_LAB_ADMIN',
      'Ölçüm birimi veya boyut tanımlamak için lab_admin yetkisi gereklidir.'
    );
  }
}

export async function listUnitDimensions(pool: DbPool, actor: AdminActor): Promise<UnitDimensionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const res = await client.query<UnitDimensionItem>(
        `SELECT id, lab_id AS "labId", dimension_key AS "dimensionKey",
                display_name AS "displayName", description,
                base_unit_key AS "baseUnitKey", is_system AS "isSystem",
                is_active AS "isActive"
         FROM public.unit_dimensions
         WHERE (lab_id IS NULL OR lab_id = $1) AND is_active = true
         ORDER BY is_system DESC, display_name ASC`,
        [actor.labId]
      );
      return res.rows;
    }
  );
}

export async function createLabUnitDimension(
  pool: DbPool,
  actor: AdminActor,
  input: {
    dimensionKey: string;
    displayName: string;
    description?: string;
    baseUnitKey: string;
  }
): Promise<UnitDimensionItem> {
  assertLabAdmin(actor);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const res = await client.query<UnitDimensionItem>(
          `INSERT INTO public.unit_dimensions (
             lab_id, dimension_key, display_name, description, base_unit_key,
             is_system, is_active, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, false, true, $6)
           RETURNING id, lab_id AS "labId", dimension_key AS "dimensionKey",
                     display_name AS "displayName", description,
                     base_unit_key AS "baseUnitKey", is_system AS "isSystem",
                     is_active AS "isActive"`,
          [
            actor.labId,
            input.dimensionKey.trim(),
            input.displayName.trim(),
            input.description?.trim() ?? '',
            input.baseUnitKey.trim(),
            actor.userId,
          ]
        );
        const created = res.rows[0]!;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          entityType: 'unit_dimension',
          entityId: created.id,
          eventType: 'unit_dimension.created',
          metadata: { dimensionKey: created.dimensionKey },
        });
        return created;
      } catch (err) {
        if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === '23505') {
          throw new AppError(409, 'UNIT_DIMENSION_EXISTS', 'Bu laboratuvarda aynı boyut anahtarı zaten mevcut.');
        }
        throw err;
      }
    }
  );
}

export async function listUnitDefinitions(
  pool: DbPool,
  actor: AdminActor,
  filters?: { dimensionId?: string; dimensionKey?: string; search?: string; includeInactive?: boolean }
): Promise<UnitDefinitionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conditions = ['(u.lab_id IS NULL OR u.lab_id = $1)'];
      const values: unknown[] = [actor.labId];

      if (!filters?.includeInactive) {
        conditions.push('u.is_active = true');
      }
      if (filters?.dimensionId) {
        values.push(filters.dimensionId);
        conditions.push(`u.dimension_id = $${values.length}`);
      }
      if (filters?.dimensionKey) {
        values.push(filters.dimensionKey);
        conditions.push(`d.dimension_key = $${values.length}`);
      }
      if (filters?.search && filters.search.trim().length > 0) {
        values.push(`%${filters.search.trim()}%`);
        conditions.push(
          `(u.unit_key ILIKE $${values.length} OR u.display_name ILIKE $${values.length} OR u.symbol ILIKE $${values.length})`
        );
      }

      const res = await client.query<UnitDefinitionItem>(
        `SELECT u.id, u.lab_id AS "labId", u.dimension_id AS "dimensionId",
                d.dimension_key AS "dimensionKey", d.display_name AS "dimensionName",
                u.unit_key AS "unitKey", u.display_name AS "displayName",
                u.symbol, u.conversion_factor::text AS "conversionFactor",
                u.conversion_offset::text AS "conversionOffset",
                u.is_base_unit AS "isBaseUnit", u.is_system AS "isSystem",
                u.is_active AS "isActive", u.precision
         FROM public.unit_definitions u
         JOIN public.unit_dimensions d ON d.id = u.dimension_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY d.display_name ASC, u.is_base_unit DESC, u.conversion_factor DESC, u.display_name ASC`,
        values
      );
      return res.rows;
    }
  );
}

export async function createLabUnitDefinition(
  pool: DbPool,
  actor: AdminActor,
  input: {
    dimensionId: string;
    unitKey: string;
    displayName: string;
    symbol: string;
    conversionFactor: string | number;
    conversionOffset?: string | number;
    isBaseUnit?: boolean;
    precision?: number;
  }
): Promise<UnitDefinitionItem> {
  assertLabAdmin(actor);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.unit_definitions (
             lab_id, dimension_id, unit_key, display_name, symbol,
             conversion_factor, conversion_offset, is_base_unit, is_system, is_active,
             precision, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, false, true, $9, $10)
           RETURNING id`,
          [
            actor.labId,
            input.dimensionId,
            input.unitKey.trim(),
            input.displayName.trim(),
            input.symbol.trim(),
            String(input.conversionFactor),
            String(input.conversionOffset ?? 0),
            input.isBaseUnit ?? false,
            input.precision ?? 4,
            actor.userId,
          ]
        );
        const createdId = ins.rows[0]!.id;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          entityType: 'unit_definition',
          entityId: createdId,
          eventType: 'unit_definition.created',
          metadata: { unitKey: input.unitKey.trim(), dimensionId: input.dimensionId },
        });
        const list = await client.query<UnitDefinitionItem>(
          `SELECT u.id, u.lab_id AS "labId", u.dimension_id AS "dimensionId",
                  d.dimension_key AS "dimensionKey", d.display_name AS "dimensionName",
                  u.unit_key AS "unitKey", u.display_name AS "displayName",
                  u.symbol, u.conversion_factor::text AS "conversionFactor",
                  u.conversion_offset::text AS "conversionOffset",
                  u.is_base_unit AS "isBaseUnit", u.is_system AS "isSystem",
                  u.is_active AS "isActive", u.precision
           FROM public.unit_definitions u
           JOIN public.unit_dimensions d ON d.id = u.dimension_id
           WHERE u.id = $1`,
          [createdId]
        );
        return list.rows[0]!;
      } catch (err) {
        if (err && typeof err === 'object' && 'code' in err) {
          const pgErr = err as { code?: string; message?: string };
          if (pgErr.code === '23505') {
            throw new AppError(409, 'UNIT_DEFINITION_EXISTS', 'Bu laboratuvarda aynı birim anahtarı zaten mevcut.');
          }
          if (pgErr.message?.includes('CROSS_LAB_UNIT_DIMENSION')) {
            throw new AppError(403, 'CROSS_LAB_UNIT_DIMENSION', 'Başka laboratuvarın birim boyutu kullanılamaz.');
          }
        }
        throw err;
      }
    }
  );
}

export async function deactivateLabUnitDefinition(
  pool: DbPool,
  actor: AdminActor,
  unitId: string
): Promise<UnitDefinitionItem> {
  assertLabAdmin(actor);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existing = await client.query<{ id: string; lab_id: string | null }>(
        `SELECT id, lab_id FROM public.unit_definitions WHERE id = $1`,
        [unitId]
      );
      if (existing.rowCount === 0) {
        throw new AppError(404, 'UNIT_NOT_FOUND', 'Birim tanımı bulunamadı.');
      }
      if (existing.rows[0]!.lab_id === null) {
        throw new AppError(403, 'GLOBAL_CATALOG_IMMUTABLE', 'Küresel birim kataloğu değiştirilemez veya pasifleştirilemez.');
      }

      await client.query(
        `UPDATE public.unit_definitions
         SET is_active = false, updated_at = now()
         WHERE id = $1 AND lab_id = $2`,
        [unitId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'unit_definition',
        entityId: unitId,
        eventType: 'unit_definition.deactivated',
        metadata: {},
      });

      const res = await client.query<UnitDefinitionItem>(
        `SELECT u.id, u.lab_id AS "labId", u.dimension_id AS "dimensionId",
                d.dimension_key AS "dimensionKey", d.display_name AS "dimensionName",
                u.unit_key AS "unitKey", u.display_name AS "displayName",
                u.symbol, u.conversion_factor::text AS "conversionFactor",
                u.conversion_offset::text AS "conversionOffset",
                u.is_base_unit AS "isBaseUnit", u.is_system AS "isSystem",
                u.is_active AS "isActive", u.precision
         FROM public.unit_definitions u
         JOIN public.unit_dimensions d ON d.id = u.dimension_id
         WHERE u.id = $1`,
        [unitId]
      );
      return res.rows[0]!;
    }
  );
}

export async function convertUnitValue(
  pool: DbPool,
  actor: AdminActor,
  input: {
    value: string | number;
    fromUnitId: string;
    toUnitId: string;
  }
): Promise<UnitConversionResult> {
  const valueStr = String(input.value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(valueStr)) {
    throw new AppError(400, 'INVALID_NUMERIC_VALUE', 'Dönüştürülecek değer geçerli bir sayı olmalıdır.');
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const unitsRes = await client.query<{
        id: string;
        dimensionId: string;
        dimensionKey: string;
        unitKey: string;
        symbol: string;
        displayName: string;
        precision: number;
      }>(
        `SELECT u.id, u.dimension_id AS "dimensionId", d.dimension_key AS "dimensionKey",
                u.unit_key AS "unitKey", u.symbol, u.display_name AS "displayName", u.precision
         FROM public.unit_definitions u
         JOIN public.unit_dimensions d ON d.id = u.dimension_id
         WHERE u.id = ANY($1::uuid[])
           AND (u.lab_id IS NULL OR u.lab_id = $2)`,
        [[input.fromUnitId, input.toUnitId], actor.labId]
      );

      const fromUnit = unitsRes.rows.find((u) => u.id === input.fromUnitId);
      const toUnit = unitsRes.rows.find((u) => u.id === input.toUnitId);

      if (!fromUnit || !toUnit) {
        throw new AppError(404, 'UNIT_NOT_FOUND', 'Kaynak veya hedef birim bu laboratuvarda bulunamadı.');
      }

      if (fromUnit.dimensionId !== toUnit.dimensionId) {
        throw new AppError(
          400,
          'INCOMPATIBLE_UNIT_DIMENSION',
          `Farklı boyutlar arasında dönüşüm yapılamaz: "${fromUnit.dimensionKey}" -> "${toUnit.dimensionKey}".`
        );
      }

      const calcRes = await client.query<{ baseValue: string; convertedValue: string }>(
        `WITH calc AS (
           SELECT
             ($1::numeric * f.conversion_factor + f.conversion_offset) AS raw_base,
             (($1::numeric * f.conversion_factor + f.conversion_offset) - t.conversion_offset) / t.conversion_factor AS raw_conv,
             t.precision AS target_precision
           FROM public.unit_definitions f, public.unit_definitions t
           WHERE f.id = $2 AND t.id = $3
         ),
         rounded AS (
           SELECT
             raw_base,
             round(
               raw_conv,
               CASE
                 WHEN raw_conv <> 0 AND abs(raw_conv) < power(10::numeric, -target_precision) THEN 12
                 ELSE target_precision
               END
             ) AS conv_rounded
           FROM calc
         )
         SELECT
           regexp_replace(regexp_replace(raw_base::text, '(\\.\\d*?[1-9])0+$', '\\1'), '\\.0+$', '') AS "baseValue",
           regexp_replace(regexp_replace(conv_rounded::text, '(\\.\\d*?[1-9])0+$', '\\1'), '\\.0+$', '') AS "convertedValue"
         FROM rounded`,
        [valueStr, input.fromUnitId, input.toUnitId]
      );

      const row = calcRes.rows[0]!;
      return {
        originalValue: valueStr,
        convertedValue: row.convertedValue === '-0' ? '0' : row.convertedValue,
        baseValue: row.baseValue === '-0' ? '0' : row.baseValue,
        dimensionKey: fromUnit.dimensionKey,
        fromUnit: {
          id: fromUnit.id,
          unitKey: fromUnit.unitKey,
          symbol: fromUnit.symbol,
          displayName: fromUnit.displayName,
        },
        toUnit: {
          id: toUnit.id,
          unitKey: toUnit.unitKey,
          symbol: toUnit.symbol,
          displayName: toUnit.displayName,
          precision: toUnit.precision,
        },
      };
    }
  );
}
