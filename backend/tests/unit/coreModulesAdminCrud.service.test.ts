import { describe, expect, it, vi } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import {
  deleteAuthorizedActivity,
  updateAuthorizedActivity,
} from '../../src/modules/activities/activities.service.js';
import {
  deleteAuthorizedElnEntry,
  deleteAuthorizedProtocol,
  reopenAuthorizedElnEntry,
} from '../../src/modules/eln/eln.service.js';
import {
  deleteAuthorizedExperiment,
  unarchiveAuthorizedExperiment,
} from '../../src/modules/experiments/experiments.service.js';
import { deleteAuthorizedSpatialLayout } from '../../src/modules/experiments/spatial-layouts.service.js';
import { deleteProject } from '../../src/modules/projects/projects.service.js';
import {
  deleteAuthorizedSample,
  unarchiveAuthorizedSample,
} from '../../src/modules/samples/samples.service.js';
import {
  deleteWorkflow,
  updateWorkflow,
} from '../../src/modules/workflows/workflows.service.js';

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
      if (
        trimmed === 'BEGIN' ||
        trimmed === 'COMMIT' ||
        trimmed === 'ROLLBACK' ||
        trimmed.startsWith('SELECT set_config(') ||
        trimmed.includes('pg_catalog.set_config') ||
        trimmed.startsWith('INSERT INTO public.audit_events')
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

describe('Core 6 modules — lab_admin CRUD, delete, dependency 409/force, and RBAC 403', () => {
  describe('RBAC: non-lab_admin roles receive 403 on permanent delete and admin reopen', () => {
    const nonAdminRoles = ['viewer', 'researcher', 'analyst', 'principal_investigator'] as const;

    it('blocks non-lab_admin from deleting projects', async () => {
      for (const role of nonAdminRoles) {
        await expect(
          deleteProject(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userLabRole: role,
            projectId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PROJECT_DELETE' });
      }
    });

    it('blocks non-lab_admin from deleting or unarchiving experiments and spatial layouts', async () => {
      for (const role of nonAdminRoles) {
        await expect(
          deleteAuthorizedExperiment(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            experimentId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_EXPERIMENT_DELETE' });

        await expect(
          unarchiveAuthorizedExperiment(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            experimentId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_EXPERIMENT_UNARCHIVE' });

        await expect(
          deleteAuthorizedSpatialLayout(
            dummyPool,
            {
              sessionTokenHash: SESSION_HASH,
              userId: USER_ID,
              labId: LAB_ID,
              role,
            },
            ENTITY_ID,
            ENTITY_ID
          )
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_SPATIAL_LAYOUT_DELETE' });
      }
    });

    it('blocks non-lab_admin from deleting or reopening ELN entries and deleting protocols', async () => {
      for (const role of nonAdminRoles) {
        await expect(
          deleteAuthorizedElnEntry(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            entryId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_ELN_DELETE' });

        await expect(
          reopenAuthorizedElnEntry(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            entryId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_ELN_REOPEN' });

        await expect(
          deleteAuthorizedProtocol(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            protocolId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_PROTOCOL_DELETE' });
      }
    });

    it('blocks non-lab_admin from deleting or unarchiving samples', async () => {
      for (const role of nonAdminRoles) {
        await expect(
          deleteAuthorizedSample(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            sampleId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_SAMPLE_DELETE' });

        await expect(
          unarchiveAuthorizedSample(dummyPool, {
            sessionTokenHash: SESSION_HASH,
            userId: USER_ID,
            labId: LAB_ID,
            userRole: role,
            sampleId: ENTITY_ID,
          })
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_SAMPLE_UNARCHIVE' });
      }
    });

    it('blocks non-lab_admin from deleting workflows or reopening completed workflows', async () => {
      for (const role of nonAdminRoles) {
        await expect(
          deleteWorkflow(
            dummyPool,
            { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role },
            ENTITY_ID
          )
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_WORKFLOW_DELETE' });
      }

      const { pool } = createMockPool([
        {
          match: 'FROM public.research_workflows WHERE id = $1',
          result: { rows: [{ id: ENTITY_ID, status: 'completed', title: 'Done WF' }] },
        },
      ]);
      await expect(
        updateWorkflow(
          pool,
          { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role: 'researcher' },
          ENTITY_ID,
          { status: 'active' }
        )
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_WORKFLOW_REOPEN' });
    });

    it('blocks non-lab_admin from deleting activities', async () => {
      for (const role of nonAdminRoles) {
        await expect(
          deleteAuthorizedActivity(
            dummyPool,
            { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role },
            ENTITY_ID
          )
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_ACTIVITY_DELETE' });
      }
    });
  });

  describe('Dependency 409 guard & force=true cascade cleanup across all 6 modules', () => {
    it('Projects: returns 409 with dependency summary when force=false, succeeds when force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.projects',
          result: { rows: [{ id: ENTITY_ID, code: 'PRJ-01', title: 'Test Proj', status: 'active' }] },
        },
        {
          match: 'AS experiments',
          result: { rows: [{ experiments: 2, samples: 3, workflows: 1, activities: 0, datasets: 0 }] },
        },
        {
          match: 'FROM public.eln_entries e',
          result: { rows: [{ cnt: 0 }] },
        },
      ];

      const { pool: pool1 } = createMockPool(handlers);
      await expect(
        deleteProject(pool1, {
          sessionTokenHash: SESSION_HASH,
          userId: USER_ID,
          labId: LAB_ID,
          userLabRole: 'lab_admin',
          projectId: ENTITY_ID,
          force: false,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'PROJECT_HAS_DEPENDENCIES',
        details: {
          totalDependencies: 6,
          dependencies: { experiments: 2, samples: 3, workflows: 1 },
          canForceDelete: true,
          canArchive: true,
        },
      });

      const { pool: pool2, executedSql } = createMockPool(handlers);
      const res = await deleteProject(pool2, {
        sessionTokenHash: SESSION_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userLabRole: 'lab_admin',
        projectId: ENTITY_ID,
        force: true,
      });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(res.code).toBe('PRJ-01');
      expect(executedSql.some((s) => s.includes('DELETE FROM public.projects'))).toBe(true);
      expect(executedSql.some((s) => s.includes('audit_logs'))).toBe(true);
    });

    it('Experiments: returns 409 with dependency summary when force=false, succeeds when force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.experiments',
          result: {
            rows: [{ id: ENTITY_ID, experiment_code: 'EXP-01', title: 'Test Exp', status: 'active' }],
          },
        },
        {
          match: 'AS groups',
          result: {
            rows: [{ groups: 2, replicates: 4, sample_links: 1, eln_entries: 0, observations: 0, spatial_layouts: 0 }],
          },
        },
        {
          match: 'FROM public.eln_entries e',
          result: { rows: [{ cnt: 0 }] },
        },
      ];

      const { pool: pool1 } = createMockPool(handlers);
      await expect(
        deleteAuthorizedExperiment(pool1, {
          sessionTokenHash: SESSION_HASH,
          userId: USER_ID,
          labId: LAB_ID,
          userRole: 'lab_admin',
          experimentId: ENTITY_ID,
          force: false,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'EXPERIMENT_HAS_DEPENDENCIES',
        details: {
          totalDependencies: 7,
          canForceDelete: true,
        },
      });

      const { pool: pool2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedExperiment(pool2, {
        sessionTokenHash: SESSION_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'lab_admin',
        experimentId: ENTITY_ID,
        force: true,
      });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(res.experimentCode).toBe('EXP-01');
      expect(executedSql.some((s) => s.includes('DELETE FROM public.experiments'))).toBe(true);
    });

    it('ELN: blocks permanent delete AND reopen when cryptographically e-signed; allows unsigned force delete', async () => {
      const { pool: signedPool } = createMockPool([
        {
          match: 'FROM public.eln_entries',
          result: { rows: [{ id: ENTITY_ID, entry_code: 'ELN-01', title: 'Signed', status: 'finalized', experiment_id: ENTITY_ID }] },
        },
        {
          match: 'FROM public.electronic_signatures',
          result: { rows: [{ cnt: 1 }] },
        },
      ]);

      await expect(
        deleteAuthorizedElnEntry(signedPool, {
          sessionTokenHash: SESSION_HASH,
          userId: USER_ID,
          labId: LAB_ID,
          userRole: 'lab_admin',
          entryId: ENTITY_ID,
          force: true,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'ELN_ENTRY_SIGNED_IMMUTABLE',
        details: { signed: true, canForceDelete: false },
      });

      await expect(
        reopenAuthorizedElnEntry(signedPool, {
          sessionTokenHash: SESSION_HASH,
          userId: USER_ID,
          labId: LAB_ID,
          userRole: 'lab_admin',
          entryId: ENTITY_ID,
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'ELN_ENTRY_SIGNED_IMMUTABLE',
      });

      const unsignedHandlers: QueryHandler[] = [
        {
          match: 'AS corrections',
          result: { rows: [{ corrections: 0, sample_links: 2 }] },
        },
        {
          match: 'FROM public.electronic_signatures',
          result: { rows: [{ cnt: 0 }] },
        },
        {
          match: 'FROM public.eln_entries',
          result: { rows: [{ id: ENTITY_ID, entry_code: 'ELN-02', title: 'Draft', status: 'draft' }] },
        },
      ];

      const { pool: pool409 } = createMockPool(unsignedHandlers);
      await expect(
        deleteAuthorizedElnEntry(pool409, {
          sessionTokenHash: SESSION_HASH,
          userId: USER_ID,
          labId: LAB_ID,
          userRole: 'lab_admin',
          entryId: ENTITY_ID,
          force: false,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'ELN_ENTRY_HAS_DEPENDENCIES' });

      const { pool: poolForce, executedSql } = createMockPool(unsignedHandlers);
      const res = await deleteAuthorizedElnEntry(poolForce, {
        sessionTokenHash: SESSION_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'lab_admin',
        entryId: ENTITY_ID,
        force: true,
      });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.eln_entries'))).toBe(true);
    });

    it('Samples: returns 409 with dependency summary when force=false, succeeds when force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.samples',
          result: { rows: [{ id: ENTITY_ID, sample_code: 'SMP-01', name: 'Leaf', status: 'stored' }] },
        },
        {
          match: 'AS experiment_links',
          result: {
            rows: [{ experiment_links: 1, eln_links: 1, lineage_links: 0, activity_links: 0, observations: 0, worklist_items: 0 }],
          },
        },
      ];

      const { pool: pool1 } = createMockPool(handlers);
      await expect(
        deleteAuthorizedSample(pool1, {
          sessionTokenHash: SESSION_HASH,
          userId: USER_ID,
          labId: LAB_ID,
          userRole: 'lab_admin',
          sampleId: ENTITY_ID,
          force: false,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'SAMPLE_HAS_DEPENDENCIES' });

      const { pool: pool2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedSample(pool2, {
        sessionTokenHash: SESSION_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'lab_admin',
        sampleId: ENTITY_ID,
        force: true,
      });
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(res.sampleCode).toBe('SMP-01');
      expect(executedSql.some((s) => s.includes('DELETE FROM public.samples'))).toBe(true);
    });

    it('Workflows: returns 409 with dependency summary when force=false, succeeds when force=true', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.research_workflows',
          result: { rows: [{ id: ENTITY_ID, workflow_code: 'WF-01', title: 'Seed WF', status: 'active' }] },
        },
        {
          match: 'AS links',
          result: { rows: [{ links: 2, observations: 1, reports: 0, completed_stages: 1 }] },
        },
      ];

      const { pool: pool1 } = createMockPool(handlers);
      await expect(
        deleteWorkflow(
          pool1,
          { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role: 'lab_admin' },
          ENTITY_ID,
          { force: false }
        )
      ).rejects.toMatchObject({ statusCode: 409, code: 'WORKFLOW_HAS_DEPENDENCIES' });

      const { pool: pool2, executedSql } = createMockPool(handlers);
      const res = await deleteWorkflow(
        pool2,
        { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role: 'lab_admin' },
        ENTITY_ID,
        { force: true }
      );
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.research_workflows'))).toBe(true);
    });

    it('Activities: returns 409 on dependencies, succeeds on force=true, and allows lab_admin reopen', async () => {
      const handlers: QueryHandler[] = [
        {
          match: 'FROM public.laboratory_activities',
          result: { rows: [{ id: ENTITY_ID, activity_code: 'ACT-01', title: 'Tissue Culture', status: 'archived' }] },
        },
        {
          match: 'AS sample_links',
          result: { rows: [{ sample_links: 2, experiments: 1, eln_entries: 0, worklists: 0 }] },
        },
      ];

      const { pool: pool1 } = createMockPool(handlers);
      await expect(
        deleteAuthorizedActivity(
          pool1,
          { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role: 'lab_admin' },
          ENTITY_ID,
          { force: false }
        )
      ).rejects.toMatchObject({ statusCode: 409, code: 'ACTIVITY_HAS_DEPENDENCIES' });

      const { pool: pool2, executedSql } = createMockPool(handlers);
      const res = await deleteAuthorizedActivity(
        pool2,
        { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role: 'lab_admin' },
        ENTITY_ID,
        { force: true }
      );
      expect(res.deletedId).toBe(ENTITY_ID);
      expect(executedSql.some((s) => s.includes('DELETE FROM public.laboratory_activities'))).toBe(true);

      // Non-admin cannot reopen archived activity
      const { pool: reopenPoolNonAdmin } = createMockPool([
        {
          match: 'FROM public.laboratory_activities a',
          result: {
            rows: [
              {
                id: ENTITY_ID,
                projectId: null,
                activityCode: 'ACT-01',
                status: 'archived',
                accessLevel: 'lab',
                responsibleUserId: USER_ID,
                canEdit: false,
                canManageAccess: false,
                canManageMembers: false,
              },
            ],
          },
        },
      ]);
      await expect(
        updateAuthorizedActivity(
          reopenPoolNonAdmin,
          { sessionTokenHash: SESSION_HASH, userId: USER_ID, labId: LAB_ID, role: 'researcher' },
          ENTITY_ID,
          { status: 'active' }
        )
      ).rejects.toMatchObject({ statusCode: 409, code: 'ACTIVITY_TERMINAL_STATUS' });
    });
  });
});
