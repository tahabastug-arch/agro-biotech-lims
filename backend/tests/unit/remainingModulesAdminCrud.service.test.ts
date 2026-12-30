import { describe, expect, it, vi } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import {
  deleteAnalyticalMethod,
  deleteAnalyticalResult,
  deleteAnalyticalRun,
  reopenAnalyticalResult,
  unarchiveAnalyticalMethod,
} from '../../src/modules/analytical-chemistry/analytical-chemistry.service.js';
import {
  deleteAuthorizedDataset,
  reopenAuthorizedDataset,
} from '../../src/modules/datasets/datasets.service.js';
import {
  deleteAuthorizedEquipment,
  deleteAuthorizedReservation,
  unarchiveAuthorizedEquipment,
} from '../../src/modules/equipment/equipment.service.js';
import { deleteAuthorizedStorageContainer } from '../../src/modules/inventory/storage-containers.service.js';
import {
  deleteMolecularConstruct,
  deleteMolecularPlasmid,
  deleteMolecularPrimer,
} from '../../src/modules/molecular-biology/molecular-biology.service.js';
import {
  deleteAuthorizedMediaBatch,
  deleteAuthorizedMediaRecipe,
} from '../../src/modules/plant-materials/media-recipes.service.js';
import {
  deleteAuthorizedPlantMaterial,
  unarchiveAuthorizedPlantMaterial,
} from '../../src/modules/plant-materials/plant-materials.service.js';
import {
  deleteAuthorizedCapaAction,
  deleteAuthorizedChangeControl,
  deleteAuthorizedControlledDocument,
  deleteAuthorizedInternalAudit,
  deleteAuthorizedQualityEvent,
  transitionAuthorizedQualityEventStatus,
} from '../../src/modules/quality/quality.service.js';
import {
  deleteBookableResource,
  deleteResourceReservation,
} from '../../src/modules/resources/resources.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const LAB_ID = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_HASH = 'a'.repeat(64);

const dummyPool = {} as DbPool;

interface QueryHandler {
  match: RegExp | string;
  result: { rows: unknown[]; rowCount?: number };
}

function createMockPool(handlers: QueryHandler[]) {
  const executedSql: string[] = [];
  const client = {
    query: vi.fn(async (sql: string) => {
      executedSql.push(sql);
      const trimmed = sql.trim();
      if (sql.includes('app_current_user_id')) {
        return { rows: [{ user_id: USER_ID, lab_id: LAB_ID }], rowCount: 1 };
      }
      if (sql.includes('app_is_module_writable_in_current_lab') || sql.includes('lab_module_states')) {
        return { rows: [{ writable: true, state: 'enabled', is_enabled: true }], rowCount: 1 };
      }
      if (
        trimmed === 'BEGIN' ||
        trimmed === 'COMMIT' ||
        trimmed === 'ROLLBACK' ||
        trimmed.startsWith('SELECT set_config(') ||
        trimmed.includes('pg_catalog.set_config') ||
        trimmed.startsWith('INSERT INTO public.audit_events') ||
        trimmed.startsWith('INSERT INTO public.audit_logs')
      ) {
        return { rows: [], rowCount: 1 };
      }
      for (const h of handlers) {
        const matches =
          typeof h.match === 'string' ? sql.includes(h.match) : h.match.test(sql);
        if (matches) {
          return {
            rows: h.result.rows,
            rowCount: h.result.rowCount ?? h.result.rows.length,
          };
        }
      }
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn(),
  };

  const pool = {
    connect: vi.fn(async () => client),
  } as unknown as DbPool;

  return { pool, client, executedSql };
}

function makeActor(role: 'lab_admin' | 'principal_investigator' | 'researcher' | 'analyst' | 'viewer') {
  return {
    sessionTokenHash: SESSION_HASH,
    userId: USER_ID,
    labId: LAB_ID,
    role,
    ipAddress: '127.0.0.1',
    userAgent: 'vitest',
  };
}

describe('Round 2 — 6 remaining modules + storage containers admin CRUD, 403/409/force/reopen', () => {
  describe('RBAC: non-lab_admin roles receive 403 on delete and admin reopen/unarchive', () => {
    const nonAdminRoles = ['viewer', 'researcher', 'analyst', 'principal_investigator'] as const;

    it('blocks non-lab_admin across Equipment, Resources, and Storage Containers', async () => {
      for (const role of nonAdminRoles) {
        const actor = makeActor(role);
        await expect(deleteAuthorizedEquipment(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_EQUIPMENT_DELETE',
        });
        await expect(unarchiveAuthorizedEquipment(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_EQUIPMENT_UNARCHIVE',
        });
        await expect(deleteAuthorizedReservation(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_RESERVATION_DELETE',
        });
        await expect(deleteBookableResource(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_RESOURCE_DELETE',
        });
        await expect(deleteResourceReservation(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_RESOURCE_RESERVATION_DELETE',
        });
        await expect(deleteAuthorizedStorageContainer(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_STORAGE_CONTAINER_DELETE',
        });
      }
    });

    it('blocks non-lab_admin across Datasets, Quality, Plant Materials, Media, Molecular, Analytical', async () => {
      for (const role of nonAdminRoles) {
        const actor = makeActor(role);
        await expect(deleteAuthorizedDataset(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_DATASET_DELETE',
        });
        await expect(reopenAuthorizedDataset(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_DATASET_REOPEN',
        });
        await expect(deleteAuthorizedQualityEvent(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_QUALITY_DELETE',
        });
        await expect(deleteAuthorizedCapaAction(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_QUALITY_DELETE',
        });
        await expect(deleteAuthorizedControlledDocument(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_QUALITY_DELETE',
        });
        await expect(deleteAuthorizedChangeControl(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_QUALITY_DELETE',
        });
        await expect(deleteAuthorizedInternalAudit(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_QUALITY_DELETE',
        });
        await expect(deleteAuthorizedPlantMaterial(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_PLANT_MATERIAL_DELETE',
        });
        await expect(unarchiveAuthorizedPlantMaterial(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_PLANT_MATERIAL_UNARCHIVE',
        });
        await expect(deleteAuthorizedMediaRecipe(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_MEDIA_RECIPE_DELETE',
        });
        await expect(deleteAuthorizedMediaBatch(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_MEDIA_BATCH_DELETE',
        });
        await expect(deleteMolecularPrimer(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_MOLECULAR_DELETE',
        });
        await expect(deleteMolecularPlasmid(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_MOLECULAR_DELETE',
        });
        await expect(deleteMolecularConstruct(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_MOLECULAR_DELETE',
        });
        await expect(deleteAnalyticalMethod(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_ANALYTICAL_DELETE',
        });
        await expect(unarchiveAnalyticalMethod(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_ANALYTICAL_UNARCHIVE',
        });
        await expect(deleteAnalyticalRun(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_ANALYTICAL_DELETE',
        });
        await expect(reopenAnalyticalResult(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_ANALYTICAL_REOPEN',
        });
        await expect(deleteAnalyticalResult(dummyPool, actor, ENTITY_ID)).rejects.toMatchObject({
          statusCode: 403,
          code: 'FORBIDDEN_ANALYTICAL_DELETE',
        });
      }
    });
  });

  describe('409 dependency summary + force=true safe cleanup + e-signature protection', () => {
    const admin = makeActor('lab_admin');

    it('returns 409 for equipment with linked reservations/maintenance and cleans up on force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'SELECT id, equipment_code, name, is_archived',
          result: { rows: [{ id: ENTITY_ID, equipment_code: 'EQ-01', name: 'HPLC', is_archived: false }] },
        },
        {
          match: 'equipment_reservations WHERE equipment_id',
          result: {
            rows: [
              {
                reservations: 2,
                maintenance: 1,
                calibrations: 0,
                usage_logs: 0,
                bookable_resources: 0,
                quality_events: 0,
                plant_links: 0,
              },
            ],
          },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteAuthorizedEquipment(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'EQUIPMENT_HAS_DEPENDENCIES',
        details: {
          totalDependencies: 3,
          dependencies: { reservations: 2, maintenanceRecords: 1 },
          canForceDelete: true,
        },
      });

      const { pool: p2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedEquipment(p2, admin, ENTITY_ID, { force: true });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.equipment_reservations'))).toBe(true);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.equipment WHERE id = $1'))).toBe(true);
    });

    it('returns 409 for storage container with occupied slots and safely detaches on force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.storage_containers',
          result: { rows: [{ id: ENTITY_ID, code: 'BOX-99', name: 'Cryo Test', is_active: true }] },
        },
        {
          match: 'FROM public.storage_slot_assignments',
          result: { rows: [{ occupied_slots: 4, historical_slots: 2 }] },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteAuthorizedStorageContainer(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'STORAGE_CONTAINER_HAS_OCCUPIED_SLOTS',
        details: {
          totalDependencies: 4,
          dependencies: { occupiedSlots: 4 },
          canForceDelete: true,
        },
      });

      const { pool: p2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedStorageContainer(p2, admin, ENTITY_ID, { force: true });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.storage_slot_assignments'))).toBe(true);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.storage_containers'))).toBe(true);
    });

    it('returns 409 for dataset with variables/observations and deletes on force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'SELECT id, dataset_code, name, status',
          result: { rows: [{ id: ENTITY_ID, dataset_code: 'DS-01', name: 'Yield', status: 'draft' }] },
        },
        {
          match: 'dataset_variables WHERE dataset_id',
          result: {
            rows: [
              {
                variables: 3,
                observations: 5,
                measurements: 15,
                revisions: 0,
                import_batches: 0,
                statistical_analyses: 0,
                quality_events: 0,
                plant_links: 0,
                child_datasets: 0,
              },
            ],
          },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteAuthorizedDataset(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'DATASET_HAS_DEPENDENCIES',
        details: {
          totalDependencies: 23,
          canForceDelete: true,
        },
      });

      const { pool: p2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedDataset(p2, admin, ENTITY_ID, { force: true });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.dataset_measurements'))).toBe(true);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.scientific_datasets'))).toBe(true);
    });

    it('blocks permanent deletion of e-signed controlled documents even with force=true', async () => {
      const { pool } = createMockPool([
        {
          match: 'FROM public.controlled_documents',
          result: { rows: [{ id: ENTITY_ID, document_code: 'SOP-001', title: 'QA SOP', is_active: true }] },
        },
        {
          match: 'FROM public.controlled_document_versions v',
          result: { rows: [{ cnt: 1 }] },
        },
      ]);

      await expect(
        deleteAuthorizedControlledDocument(pool, admin, ENTITY_ID, { force: true })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONTROLLED_DOCUMENT_SIGNED_IMMUTABLE',
        details: { canForceDelete: false, signed: true },
      });
    });

    it('allows lab_admin to reopen a closed quality event back to open', async () => {
      const { pool, executedSql } = createMockPool([
        {
          match: 'SELECT id, status, event_code, project_id, activity_id FROM public.quality_events',
          result: {
            rows: [{ id: ENTITY_ID, status: 'closed', event_code: 'QE-10', project_id: null, activity_id: null }],
          },
        },
        {
          match: 'FROM public.quality_events qe',
          result: {
            rows: [
              {
                id: ENTITY_ID,
                eventCode: 'QE-10',
                eventType: 'deviation',
                title: 'Temp excursion',
                description: 'Desc',
                severity: 'high',
                priority: 'high',
                status: 'open',
                sourceModule: 'equipment',
                reportedByUserId: USER_ID,
                reportedByName: 'Admin',
                responsibleUserId: USER_ID,
                responsibleUserName: 'Admin',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        },
      ]);

      const updated = await transitionAuthorizedQualityEventStatus(pool, admin, ENTITY_ID, {
        toStatus: 'open',
        notes: 'Admin reopen',
      });
      expect(updated.status).toBe('open');
      expect(executedSql.some((s) => s.includes('UPDATE public.quality_events'))).toBe(true);
    });

    it('returns 409 for plant material with cultures and cleans up on force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.plant_materials',
          result: { rows: [{ id: ENTITY_ID, material_code: 'PM-01', name: 'Wheat Line', status: 'active' }] },
        },
        {
          match: 'seed_lots WHERE material_id',
          result: {
            rows: [
              {
                seed_lots: 1,
                explants: 0,
                cultures: 2,
                regenerations: 0,
                synthetic_seeds: 0,
                storage_records: 0,
                ploidy: 0,
                sample_links: 0,
                experiment_links: 0,
                dataset_links: 0,
                equipment_links: 0,
                relationships: 0,
                quality_events: 0,
              },
            ],
          },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteAuthorizedPlantMaterial(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'PLANT_MATERIAL_HAS_DEPENDENCIES',
        details: { totalDependencies: 3, canForceDelete: true },
      });

      const { pool: p2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedPlantMaterial(p2, admin, ENTITY_ID, { force: true });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.in_vitro_cultures'))).toBe(true);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.plant_materials'))).toBe(true);
    });

    it('returns 409 for molecular primer in use and detaches from constructs on force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.molecular_primers',
          result: { rows: [{ id: ENTITY_ID, code: 'PRM-01', name: 'Fwd-1' }] },
        },
        {
          match: 'FROM public.molecular_constructs',
          result: { rows: [{ constructs: 2 }] },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteMolecularPrimer(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'MOLECULAR_PRIMER_IN_USE',
        details: { totalDependencies: 2, canForceDelete: true },
      });

      const { pool: p2, executedSql } = createMockPool(handlers);
      const res = await deleteMolecularPrimer(p2, admin, ENTITY_ID, { force: true });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('UPDATE public.molecular_constructs'))).toBe(true);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.molecular_primers'))).toBe(true);
    });

    it('blocks deleting or reopening e-signed analytical results', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.analytical_results WHERE id = $1',
          result: { rows: [{ id: ENTITY_ID, run_id: ENTITY_ID, analyte_name: 'Glucose', approval_status: 'approved' }] },
        },
        {
          match: 'FROM public.electronic_signatures es',
          result: { rows: [{ cnt: 1 }] },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteAnalyticalResult(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'SIGNED_ANALYTICAL_RESULT_IMMUTABLE',
        details: { canForceDelete: false, signed: true },
      });

      const { pool: p2 } = createMockPool(handlers);
      await expect(reopenAnalyticalResult(p2, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'SIGNED_ANALYTICAL_RESULT_IMMUTABLE',
        details: { canForceDelete: false, signed: true },
      });
    });

    it('returns 409 for bookable resource with reservations and cleans up on force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.bookable_resources',
          result: { rows: [{ id: ENTITY_ID, code: 'HOOD-1', name: 'Laminar 1', is_active: true }] },
        },
        {
          match: 'resource_reservations WHERE resource_id',
          result: { rows: [{ reservations: 3, series: 1 }] },
        },
      ];

      const { pool: p1 } = createMockPool(handlers);
      await expect(deleteBookableResource(p1, admin, ENTITY_ID)).rejects.toMatchObject({
        statusCode: 409,
        code: 'RESOURCE_HAS_DEPENDENCIES',
        details: { totalDependencies: 4, canForceDelete: true },
      });

      const { pool: p2, executedSql } = createMockPool(handlers);
      const res = await deleteBookableResource(p2, admin, ENTITY_ID, { force: true });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.resource_reservations'))).toBe(true);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.bookable_resources'))).toBe(true);
    });
  });
});
