import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import type { AdminActor } from '../admin/admin.types.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { assertEffectivePermission } from '../auth/permissions.js';

export type FieldEntityType = 'sample' | 'experiment' | 'plant_material' | 'dataset';
export type FieldDataType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'enum'
  | 'multi_select';

export interface FieldDefinitionItem {
  id: string;
  labId: string | null;
  entityType: FieldEntityType;
  fieldKey: string;
  displayName: string;
  description: string;
  dataType: FieldDataType;
  isRequired: boolean;
  isActive: boolean;
  sortOrder: number;
  validationRules: Record<string, unknown>;
  unitDimensionId: string | null;
  unitDimensionKey: string | null;
  defaultUnitId: string | null;
  defaultUnitSymbol: string | null;
  allowedValues: string[] | null;
  version: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EntityFieldValueItem {
  id: string;
  fieldDefinitionId: string;
  fieldKey: string;
  displayName: string;
  dataType: FieldDataType;
  fieldVersion: number;
  isArchived: boolean;
  value: unknown;
  unitId: string | null;
  unitSymbol: string | null;
  unitFactorSnapshot: string | null;
  unitOffsetSnapshot: string | null;
  normalizedBaseValue: string | null;
  updatedAt: string;
}

export interface SaveEntityFieldValueInput {
  fieldDefinitionId: string;
  value: unknown;
  unitId?: string | null;
}

function assertLabAdmin(actor: AdminActor): void {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_LAB_ADMIN',
      'Kullanıcı alanı tanımlarını yönetmek için lab_admin yetkisi gereklidir.'
    );
  }
}

function mapFieldPgError(err: unknown): never {
  if (err && typeof err === 'object') {
    const pgErr = err as { code?: string; message?: string };
    const msg = pgErr.message ?? '';
    if (pgErr.code === '23505') {
      throw new AppError(409, 'FIELD_DEFINITION_EXISTS', 'Bu laboratuvarda aynı alan anahtarı zaten mevcut.');
    }
    if (msg.includes('FIELD_DEFINITION_IN_USE_TYPE_LOCKED')) {
      throw new AppError(
        409,
        'FIELD_DEFINITION_IN_USE_TYPE_LOCKED',
        'Geçmiş değerleri bulunan bir alanın veri tipi veya birim boyutu değiştirilemez.'
      );
    }
    if (msg.includes('TARGET_ENTITY_NOT_FOUND_IN_LAB')) {
      throw new AppError(404, 'ENTITY_NOT_FOUND', 'Hedef kayıt bu laboratuvarda bulunamadı.');
    }
    if (msg.includes('DEFAULT_UNIT_REQUIRES_UNIT_DIMENSION')) {
      throw new AppError(400, 'DEFAULT_UNIT_REQUIRES_UNIT_DIMENSION', 'Varsayılan birim seçmek için birim boyutu belirtilmelidir.');
    }
    if (msg.includes('INCOMPATIBLE_UNIT_DIMENSION')) {
      throw new AppError(400, 'INCOMPATIBLE_UNIT_DIMENSION', 'Seçilen birim alanın boyutuyla uyumlu değil.');
    }
    if (msg.includes('INVALID_ENUM_OPTION') || msg.includes('INVALID_MULTI_SELECT_OPTION')) {
      throw new AppError(400, 'INVALID_ENUM_OPTION', 'Girilen değer izin verilen seçenekler arasında değil.');
    }
    if (msg.includes('CROSS_LAB_')) {
      throw new AppError(403, 'CROSS_LAB_FORBIDDEN', 'Başka laboratuvarın kayıtlarına erişilemez.');
    }
  }
  throw err;
}

export async function listFieldDefinitions(
  pool: DbPool,
  actor: AdminActor,
  filters?: { entityType?: FieldEntityType; includeInactive?: boolean }
): Promise<FieldDefinitionItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const conditions = ['(fd.lab_id IS NULL OR fd.lab_id = $1)'];
      const values: unknown[] = [actor.labId];

      if (!filters?.includeInactive) {
        conditions.push('fd.is_active = true');
      }
      if (filters?.entityType) {
        values.push(filters.entityType);
        conditions.push(`fd.entity_type = $${values.length}`);
      }

      const res = await client.query<FieldDefinitionItem>(
        `SELECT fd.id, fd.lab_id AS "labId", fd.entity_type AS "entityType",
                fd.field_key AS "fieldKey", fd.display_name AS "displayName",
                fd.description, fd.data_type AS "dataType",
                fd.is_required AS "isRequired", fd.is_active AS "isActive",
                fd.sort_order AS "sortOrder", fd.validation_rules AS "validationRules",
                fd.unit_dimension_id AS "unitDimensionId",
                ud.dimension_key AS "unitDimensionKey",
                fd.default_unit_id AS "defaultUnitId",
                u.symbol AS "defaultUnitSymbol",
                fd.allowed_values AS "allowedValues",
                fd.version, fd.archived_at::text AS "archivedAt",
                fd.created_at::text AS "createdAt", fd.updated_at::text AS "updatedAt"
         FROM public.field_definitions fd
         LEFT JOIN public.unit_dimensions ud ON ud.id = fd.unit_dimension_id
         LEFT JOIN public.unit_definitions u ON u.id = fd.default_unit_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY fd.sort_order ASC, fd.display_name ASC`,
        values
      );
      return res.rows;
    }
  );
}

export async function createFieldDefinition(
  pool: DbPool,
  actor: AdminActor,
  input: {
    entityType: FieldEntityType;
    fieldKey: string;
    displayName: string;
    description?: string;
    dataType: FieldDataType;
    isRequired?: boolean;
    sortOrder?: number;
    validationRules?: Record<string, unknown>;
    unitDimensionId?: string | null;
    defaultUnitId?: string | null;
    allowedValues?: string[] | null;
  }
): Promise<FieldDefinitionItem> {
  assertLabAdmin(actor);
  if ((input.dataType === 'enum' || input.dataType === 'multi_select') && (!input.allowedValues || input.allowedValues.length === 0)) {
    throw new AppError(400, 'ENUM_REQUIRES_ALLOWED_VALUES', 'Seçim alanları için en az bir seçenek tanımlanmalıdır.');
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      try {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.field_definitions (
             lab_id, entity_type, field_key, display_name, description, data_type,
             is_required, is_active, sort_order, validation_rules,
             unit_dimension_id, default_unit_id, allowed_values, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9::jsonb, $10, $11, $12::jsonb, $13)
           RETURNING id`,
          [
            actor.labId,
            input.entityType,
            input.fieldKey.trim(),
            input.displayName.trim(),
            input.description?.trim() ?? '',
            input.dataType,
            input.isRequired ?? false,
            input.sortOrder ?? 100,
            JSON.stringify(input.validationRules ?? {}),
            input.unitDimensionId ?? null,
            input.defaultUnitId ?? null,
            input.allowedValues ? JSON.stringify(input.allowedValues) : null,
            actor.userId,
          ]
        );
        const createdId = ins.rows[0]!.id;
        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          entityType: 'field_definition',
          entityId: createdId,
          eventType: 'field_definition.created',
          metadata: { entityType: input.entityType, fieldKey: input.fieldKey, dataType: input.dataType },
        });
        const list = await client.query<FieldDefinitionItem>(
          `SELECT fd.id, fd.lab_id AS "labId", fd.entity_type AS "entityType",
                  fd.field_key AS "fieldKey", fd.display_name AS "displayName",
                  fd.description, fd.data_type AS "dataType",
                  fd.is_required AS "isRequired", fd.is_active AS "isActive",
                  fd.sort_order AS "sortOrder", fd.validation_rules AS "validationRules",
                  fd.unit_dimension_id AS "unitDimensionId", ud.dimension_key AS "unitDimensionKey",
                  fd.default_unit_id AS "defaultUnitId", u.symbol AS "defaultUnitSymbol",
                  fd.allowed_values AS "allowedValues", fd.version,
                  fd.archived_at::text AS "archivedAt",
                  fd.created_at::text AS "createdAt", fd.updated_at::text AS "updatedAt"
           FROM public.field_definitions fd
           LEFT JOIN public.unit_dimensions ud ON ud.id = fd.unit_dimension_id
           LEFT JOIN public.unit_definitions u ON u.id = fd.default_unit_id
           WHERE fd.id = $1`,
          [createdId]
        );
        return list.rows[0]!;
      } catch (err) {
        mapFieldPgError(err);
      }
    }
  );
}

export async function updateFieldDefinition(
  pool: DbPool,
  actor: AdminActor,
  fieldId: string,
  input: {
    displayName?: string;
    description?: string;
    isRequired?: boolean;
    sortOrder?: number;
    validationRules?: Record<string, unknown>;
    allowedValues?: string[] | null;
    unitDimensionId?: string | null;
    defaultUnitId?: string | null;
    expectedVersion?: number;
  }
): Promise<FieldDefinitionItem> {
  assertLabAdmin(actor);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existing = await client.query<{ id: string; lab_id: string | null }>(
        `SELECT id, lab_id FROM public.field_definitions WHERE id = $1`,
        [fieldId]
      );
      if (existing.rowCount === 0) {
        throw new AppError(404, 'FIELD_DEFINITION_NOT_FOUND', 'Alan tanımı bulunamadı.');
      }
      if (existing.rows[0]!.lab_id === null) {
        throw new AppError(403, 'GLOBAL_CATALOG_IMMUTABLE', 'Sistem alan tanımları değiştirilemez.');
      }

      try {
        const upd = await client.query(
          `UPDATE public.field_definitions
           SET display_name = COALESCE($1, display_name),
               description = COALESCE($2, description),
               is_required = COALESCE($3, is_required),
               sort_order = COALESCE($4, sort_order),
               validation_rules = COALESCE($5::jsonb, validation_rules),
               allowed_values = CASE WHEN $6::boolean THEN $7::jsonb ELSE allowed_values END,
               unit_dimension_id = CASE WHEN $8::boolean THEN $9::uuid ELSE unit_dimension_id END,
               default_unit_id = CASE WHEN $10::boolean THEN $11::uuid ELSE default_unit_id END
           WHERE id = $12 AND lab_id = $13 AND ($14::int IS NULL OR version = $14)`,
          [
            input.displayName?.trim() ?? null,
            input.description !== undefined ? input.description.trim() : null,
            input.isRequired ?? null,
            input.sortOrder ?? null,
            input.validationRules ? JSON.stringify(input.validationRules) : null,
            input.allowedValues !== undefined,
            input.allowedValues ? JSON.stringify(input.allowedValues) : null,
            input.unitDimensionId !== undefined,
            input.unitDimensionId ?? null,
            input.defaultUnitId !== undefined,
            input.defaultUnitId ?? null,
            fieldId,
            actor.labId,
            input.expectedVersion ?? null,
          ]
        );
        if (upd.rowCount === 0) {
          throw new AppError(
            409,
            'FIELD_DEFINITION_CONFLICT',
            'Alan tanımı eşzamanlı olarak başka bir yönetici tarafından güncellendi.'
          );
        }
      } catch (err) {
        mapFieldPgError(err);
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'field_definition',
        entityId: fieldId,
        eventType: 'field_definition.updated',
        metadata: { ...input },
      });

      const res = await client.query<FieldDefinitionItem>(
        `SELECT fd.id, fd.lab_id AS "labId", fd.entity_type AS "entityType",
                fd.field_key AS "fieldKey", fd.display_name AS "displayName",
                fd.description, fd.data_type AS "dataType",
                fd.is_required AS "isRequired", fd.is_active AS "isActive",
                fd.sort_order AS "sortOrder", fd.validation_rules AS "validationRules",
                fd.unit_dimension_id AS "unitDimensionId", ud.dimension_key AS "unitDimensionKey",
                fd.default_unit_id AS "defaultUnitId", u.symbol AS "defaultUnitSymbol",
                fd.allowed_values AS "allowedValues", fd.version,
                fd.archived_at::text AS "archivedAt",
                fd.created_at::text AS "createdAt", fd.updated_at::text AS "updatedAt"
         FROM public.field_definitions fd
         LEFT JOIN public.unit_dimensions ud ON ud.id = fd.unit_dimension_id
         LEFT JOIN public.unit_definitions u ON u.id = fd.default_unit_id
         WHERE fd.id = $1`,
        [fieldId]
      );
      return res.rows[0]!;
    }
  );
}

export async function archiveFieldDefinition(
  pool: DbPool,
  actor: AdminActor,
  fieldId: string
): Promise<FieldDefinitionItem> {
  assertLabAdmin(actor);
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      const existing = await client.query<{ id: string; lab_id: string | null }>(
        `SELECT id, lab_id FROM public.field_definitions WHERE id = $1`,
        [fieldId]
      );
      if (existing.rowCount === 0) {
        throw new AppError(404, 'FIELD_DEFINITION_NOT_FOUND', 'Alan tanımı bulunamadı.');
      }
      if (existing.rows[0]!.lab_id === null) {
        throw new AppError(403, 'GLOBAL_CATALOG_IMMUTABLE', 'Sistem alan tanımları arşivlenemez.');
      }

      await client.query(
        `UPDATE public.field_definitions
         SET is_active = false, archived_at = COALESCE(archived_at, now())
         WHERE id = $1 AND lab_id = $2`,
        [fieldId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: 'field_definition',
        entityId: fieldId,
        eventType: 'field_definition.archived',
        metadata: {},
      });

      const res = await client.query<FieldDefinitionItem>(
        `SELECT fd.id, fd.lab_id AS "labId", fd.entity_type AS "entityType",
                fd.field_key AS "fieldKey", fd.display_name AS "displayName",
                fd.description, fd.data_type AS "dataType",
                fd.is_required AS "isRequired", fd.is_active AS "isActive",
                fd.sort_order AS "sortOrder", fd.validation_rules AS "validationRules",
                fd.unit_dimension_id AS "unitDimensionId", ud.dimension_key AS "unitDimensionKey",
                fd.default_unit_id AS "defaultUnitId", u.symbol AS "defaultUnitSymbol",
                fd.allowed_values AS "allowedValues", fd.version,
                fd.archived_at::text AS "archivedAt",
                fd.created_at::text AS "createdAt", fd.updated_at::text AS "updatedAt"
         FROM public.field_definitions fd
         LEFT JOIN public.unit_dimensions ud ON ud.id = fd.unit_dimension_id
         LEFT JOIN public.unit_definitions u ON u.id = fd.default_unit_id
         WHERE fd.id = $1`,
        [fieldId]
      );
      return res.rows[0]!;
    }
  );
}

export async function getEntityFieldValues(
  pool: DbPool,
  actor: AdminActor,
  entityType: FieldEntityType,
  entityId: string
): Promise<EntityFieldValueItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => getEntityFieldValuesInTx(client, actor.labId, entityType, entityId)
  );
}

async function getEntityFieldValuesInTx(
  client: PoolClient,
  labId: string,
  entityType: FieldEntityType,
  entityId: string
): Promise<EntityFieldValueItem[]> {
      const res = await client.query<{
        id: string;
        fieldDefinitionId: string;
        fieldKey: string;
        displayName: string;
        dataType: FieldDataType;
        fieldVersion: number;
        isArchived: boolean;
        valueText: string | null;
        valueInteger: string | null;
        valueDecimal: string | null;
        valueBoolean: boolean | null;
        valueDate: string | null;
        valueDatetime: string | null;
        valueEnum: string | null;
        valueMultiSelect: string[] | null;
        unitId: string | null;
        unitSymbol: string | null;
        unitFactorSnapshot: string | null;
        unitOffsetSnapshot: string | null;
        normalizedBaseValue: string | null;
        updatedAt: string;
      }>(
        `SELECT v.id, v.field_definition_id AS "fieldDefinitionId",
                fd.field_key AS "fieldKey", fd.display_name AS "displayName",
                fd.data_type AS "dataType", v.field_version AS "fieldVersion",
                (NOT fd.is_active) AS "isArchived",
                v.value_text AS "valueText",
                v.value_integer::text AS "valueInteger",
                v.value_decimal::text AS "valueDecimal",
                v.value_boolean AS "valueBoolean",
                v.value_date::text AS "valueDate",
                v.value_datetime::text AS "valueDatetime",
                v.value_enum AS "valueEnum",
                v.value_multi_select AS "valueMultiSelect",
                v.unit_id AS "unitId",
                u.symbol AS "unitSymbol",
                v.unit_factor_snapshot::text AS "unitFactorSnapshot",
                v.unit_offset_snapshot::text AS "unitOffsetSnapshot",
                v.normalized_base_value::text AS "normalizedBaseValue",
                v.updated_at::text AS "updatedAt"
         FROM public.entity_field_values v
         JOIN public.field_definitions fd ON fd.id = v.field_definition_id
         LEFT JOIN public.unit_definitions u ON u.id = v.unit_id
         WHERE v.lab_id = $1 AND v.entity_type = $2 AND v.entity_id = $3
         ORDER BY fd.sort_order ASC, fd.display_name ASC`,
        [labId, entityType, entityId]
      );

      return res.rows.map((r) => {
        let value: unknown = null;
        switch (r.dataType) {
          case 'text':
            value = r.valueText;
            break;
          case 'integer':
            value = r.valueInteger !== null ? Number(r.valueInteger) : null;
            break;
          case 'decimal':
            value = r.valueDecimal;
            break;
          case 'boolean':
            value = r.valueBoolean;
            break;
          case 'date':
            value = r.valueDate;
            break;
          case 'datetime':
            value = r.valueDatetime;
            break;
          case 'enum':
            value = r.valueEnum;
            break;
          case 'multi_select':
            value = r.valueMultiSelect;
            break;
        }
        return {
          id: r.id,
          fieldDefinitionId: r.fieldDefinitionId,
          fieldKey: r.fieldKey,
          displayName: r.displayName,
          dataType: r.dataType,
          fieldVersion: r.fieldVersion,
          isArchived: r.isArchived,
          value,
          unitId: r.unitId,
          unitSymbol: r.unitSymbol,
          unitFactorSnapshot: r.unitFactorSnapshot,
          unitOffsetSnapshot: r.unitOffsetSnapshot,
          normalizedBaseValue: r.normalizedBaseValue,
          updatedAt: r.updatedAt,
        };
      });
}

export async function saveEntityFieldValues(
  pool: DbPool,
  actor: AdminActor,
  entityType: FieldEntityType,
  entityId: string,
  items: SaveEntityFieldValueInput[]
): Promise<EntityFieldValueItem[]> {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'FORBIDDEN_VIEWER_WRITE', 'İzleyici (viewer) rolü alan değerlerini değiştiremez.');
  }

  return withAuthenticatedDbContext(
    pool,
    { userId: actor.userId, labId: actor.labId, sessionTokenHash: actor.sessionTokenHash },
    async (client) => {
      await assertEffectivePermission(client, {
        labId: actor.labId,
        permissionKey: 'data.edit',
      });

      const defsRes = await client.query<FieldDefinitionItem>(
        `SELECT fd.id, fd.lab_id AS "labId", fd.entity_type AS "entityType",
                fd.field_key AS "fieldKey", fd.display_name AS "displayName",
                fd.description, fd.data_type AS "dataType",
                fd.is_required AS "isRequired", fd.is_active AS "isActive",
                fd.sort_order AS "sortOrder", fd.validation_rules AS "validationRules",
                fd.unit_dimension_id AS "unitDimensionId",
                NULL::text AS "unitDimensionKey",
                fd.default_unit_id AS "defaultUnitId",
                NULL::text AS "defaultUnitSymbol",
                fd.allowed_values AS "allowedValues",
                fd.version, fd.archived_at::text AS "archivedAt",
                fd.created_at::text AS "createdAt", fd.updated_at::text AS "updatedAt"
         FROM public.field_definitions fd
         WHERE (fd.lab_id IS NULL OR fd.lab_id = $1) AND fd.entity_type = $2`,
        [actor.labId, entityType]
      );
      const defsById = new Map(defsRes.rows.map((d) => [d.id, d]));

      const existingBeforeRes = await client.query<{
        field_definition_id: string;
        value_enum: string | null;
        value_multi_select: string[] | null;
      }>(
        `SELECT field_definition_id, value_enum, value_multi_select
         FROM public.entity_field_values
         WHERE lab_id = $1 AND entity_type = $2 AND entity_id = $3`,
        [actor.labId, entityType, entityId]
      );
      const existingByDefId = new Map(existingBeforeRes.rows.map((r) => [r.field_definition_id, r]));

      const providedIds = new Set<string>();
      const clearedIds = new Set<string>();

      for (const item of items) {
        const def = defsById.get(item.fieldDefinitionId);
        if (!def) {
          throw new AppError(404, 'FIELD_DEFINITION_NOT_FOUND', `Alan tanımı bulunamadı: ${item.fieldDefinitionId}`);
        }
        if (!def.isActive) {
          throw new AppError(409, 'FIELD_DEFINITION_ARCHIVED', `"${def.displayName}" alanı arşivlenmiştir.`);
        }

        const isClearing =
          item.value === null ||
          item.value === undefined ||
          item.value === '' ||
          (Array.isArray(item.value) && item.value.length === 0);

        if (isClearing) {
          if (def.isRequired) {
            throw new AppError(400, 'REQUIRED_FIELD_MISSING', `"${def.displayName}" alanı zorunludur.`);
          }
          clearedIds.add(def.id);
          await client.query(
            `DELETE FROM public.entity_field_values
             WHERE lab_id = $1 AND entity_type = $2 AND entity_id = $3 AND field_definition_id = $4`,
            [actor.labId, entityType, entityId, def.id]
          );
          continue;
        }

        providedIds.add(def.id);

        let valueText: string | null = null;
        let valueInteger: number | null = null;
        let valueDecimal: string | null = null;
        let valueBoolean: boolean | null = null;
        let valueDate: string | null = null;
        let valueDatetime: string | null = null;
        let valueEnum: string | null = null;
        let valueMultiSelect: string[] | null = null;

        switch (def.dataType) {
          case 'text': {
            if (typeof item.value !== 'string') {
              throw new AppError(400, 'INVALID_FIELD_VALUE', `"${def.displayName}" metin olmalıdır.`);
            }
            valueText = item.value;
            break;
          }
          case 'integer': {
            const raw = typeof item.value === 'number' ? String(item.value) : typeof item.value === 'string' ? item.value.trim() : '';
            if (!/^-?\d+$/.test(raw)) {
              throw new AppError(400, 'INVALID_INTEGER_VALUE', `"${def.displayName}" tam sayı olmalıdır.`);
            }
            valueInteger = Number(raw);
            if (!Number.isSafeInteger(valueInteger)) {
              throw new AppError(400, 'INVALID_INTEGER_VALUE', `"${def.displayName}" geçerli tam sayı sınırları dışındadır.`);
            }
            break;
          }
          case 'decimal': {
            const raw = typeof item.value === 'number' ? String(item.value) : typeof item.value === 'string' ? item.value.trim() : '';
            if (!/^-?\d+(\.\d+)?$/.test(raw)) {
              throw new AppError(400, 'INVALID_DECIMAL_VALUE', `"${def.displayName}" geçerli bir ondalıklı sayı olmalıdır.`);
            }
            valueDecimal = raw;
            break;
          }
          case 'boolean': {
            if (typeof item.value !== 'boolean') {
              throw new AppError(400, 'INVALID_BOOLEAN_VALUE', `"${def.displayName}" mantıksal (true/false) olmalıdır.`);
            }
            valueBoolean = item.value;
            break;
          }
          case 'date': {
            if (typeof item.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.value)) {
              throw new AppError(400, 'INVALID_DATE_VALUE', `"${def.displayName}" YYYY-AA-GG tarih formatında olmalıdır.`);
            }
            valueDate = item.value;
            break;
          }
          case 'datetime': {
            if (typeof item.value !== 'string' || Number.isNaN(Date.parse(item.value))) {
              throw new AppError(400, 'INVALID_DATETIME_VALUE', `"${def.displayName}" geçerli tarih-saat olmalıdır.`);
            }
            valueDatetime = item.value;
            break;
          }
          case 'enum': {
            if (typeof item.value !== 'string') {
              throw new AppError(400, 'INVALID_ENUM_OPTION', `"${def.displayName}" için geçersiz seçenek.`);
            }
            if (!def.allowedValues?.includes(item.value)) {
              const existingRow = existingByDefId.get(def.id);
              if (existingRow?.value_enum === item.value) {
                // Preserve unchanged historical enum value from an earlier field_version
                continue;
              }
              throw new AppError(400, 'INVALID_ENUM_OPTION', `"${def.displayName}" için geçersiz seçenek.`);
            }
            valueEnum = item.value;
            break;
          }
          case 'multi_select': {
            if (!Array.isArray(item.value) || item.value.some((v) => typeof v !== 'string')) {
              throw new AppError(400, 'INVALID_MULTI_SELECT_OPTION', `"${def.displayName}" için geçersiz çoklu seçim değeri.`);
            }
            const nextValues = item.value as string[];
            if (nextValues.some((v) => !def.allowedValues?.includes(v))) {
              const existingValues = existingByDefId.get(def.id)?.value_multi_select;
              const isUnchangedHistorical =
                Array.isArray(existingValues) &&
                existingValues.length === nextValues.length &&
                existingValues.every((v, idx) => v === nextValues[idx]);
              if (isUnchangedHistorical) {
                // Preserve unchanged historical multi_select value from an earlier field_version
                continue;
              }
              throw new AppError(400, 'INVALID_MULTI_SELECT_OPTION', `"${def.displayName}" için geçersiz çoklu seçim değeri.`);
            }
            valueMultiSelect = nextValues;
            break;
          }
        }

        const unitIdToUse = item.unitId ?? def.defaultUnitId ?? null;
        if (unitIdToUse && !def.unitDimensionId) {
          throw new AppError(400, 'FIELD_DOES_NOT_ACCEPT_UNIT', `"${def.displayName}" alanı birim kabul etmez.`);
        }

        try {
          await client.query(
            `INSERT INTO public.entity_field_values (
               lab_id, entity_type, entity_id, field_definition_id,
               value_text, value_integer, value_decimal, value_boolean,
               value_date, value_datetime, value_enum, value_multi_select,
               unit_id, updated_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8, $9::date, $10::timestamptz, $11, $12::text[], $13, $14)
             ON CONFLICT (lab_id, entity_type, entity_id, field_definition_id) DO UPDATE
             SET value_text = EXCLUDED.value_text,
                 value_integer = EXCLUDED.value_integer,
                 value_decimal = EXCLUDED.value_decimal,
                 value_boolean = EXCLUDED.value_boolean,
                 value_date = EXCLUDED.value_date,
                 value_datetime = EXCLUDED.value_datetime,
                 value_enum = EXCLUDED.value_enum,
                 value_multi_select = EXCLUDED.value_multi_select,
                 unit_id = EXCLUDED.unit_id,
                 updated_by_user_id = EXCLUDED.updated_by_user_id`,
            [
              actor.labId,
              entityType,
              entityId,
              def.id,
              valueText,
              valueInteger,
              valueDecimal,
              valueBoolean,
              valueDate,
              valueDatetime,
              valueEnum,
              valueMultiSelect,
              unitIdToUse,
              actor.userId,
            ]
          );
        } catch (err) {
          mapFieldPgError(err);
        }
      }

      // Check all active required fields for this entityType are present
      const existingValuesRes = await client.query<{ field_definition_id: string }>(
        `SELECT field_definition_id FROM public.entity_field_values
         WHERE lab_id = $1 AND entity_type = $2 AND entity_id = $3`,
        [actor.labId, entityType, entityId]
      );
      const presentIds = new Set(existingValuesRes.rows.map((r) => r.field_definition_id));
      for (const def of defsRes.rows) {
        if (def.isActive && def.isRequired && !presentIds.has(def.id)) {
          throw new AppError(400, 'REQUIRED_FIELD_MISSING', `Zorunlu alan eksik: "${def.displayName}".`);
        }
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        entityType: `entity_field_values:${entityType}`,
        entityId,
        eventType: 'entity_field_values.saved',
        metadata: {
          updatedFieldIds: Array.from(providedIds),
          clearedFieldIds: Array.from(clearedIds),
        },
      });

      return getEntityFieldValuesInTx(client, actor.labId, entityType, entityId);
    }
  );
}
