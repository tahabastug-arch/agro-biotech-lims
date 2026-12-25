import { describe, expect, it, vi } from 'vitest';
import type { DbClient, DbPool } from '../../src/db/pool.js';
import {
  archiveAuthorizedSample,
  createAuthorizedSample,
  listAuthorizedSamples,
  updateAuthorizedSample,
} from '../../src/modules/samples/samples.service.js';

function createMockPoolWithClient(
  queryImpl: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number }>
): { pool: DbPool; queries: Array<{ sql: string; params: unknown[] | undefined }> } {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];

  const mockClient = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (
        sql === 'BEGIN' ||
        sql === 'COMMIT' ||
        sql === 'ROLLBACK' ||
        sql.includes('set_config')
      ) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('app_current_user_id() AS user_id')) {
        return { rows: [{ user_id: USER_ID, lab_id: LAB_ID }], rowCount: 1 };
      }
      return queryImpl(sql, params);
    }),
    release: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as DbClient;

  const pool = {
    connect: vi.fn(async () => mockClient),
  } as unknown as DbPool;

  return { pool, queries };
}

const VALID_TOKEN_HASH = 'a'.repeat(64);
const USER_ID = '11111111-1111-4111-8111-111111111111';
const LAB_ID = '22222222-2222-4222-8222-222222222222';
const SAMPLE_ID = '33333333-3333-4333-8333-333333333333';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';

describe('Sample Management Service Unit Tests (samples.service.ts)', () => {
  it('blocks viewer role from creating, updating, or archiving samples before hitting DB', async () => {
    const { pool, queries } = createMockPoolWithClient(async () => ({ rows: [] }));

    await expect(
      createAuthorizedSample(pool, {
        sessionTokenHash: VALID_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'viewer',
        input: {
          sampleCode: 'SMP-001',
          name: 'Viewer Test',
          sampleType: 'seed',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SAMPLE_WRITE_FORBIDDEN',
    });

    await expect(
      updateAuthorizedSample(pool, {
        sessionTokenHash: VALID_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'viewer',
        sampleId: SAMPLE_ID,
        input: { name: 'Updated' },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SAMPLE_WRITE_FORBIDDEN',
    });

    await expect(
      archiveAuthorizedSample(pool, {
        sessionTokenHash: VALID_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'viewer',
        sampleId: SAMPLE_ID,
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SAMPLE_WRITE_FORBIDDEN',
    });

    expect(queries.length).toBe(0);
  });

  it('maps PostgreSQL 23505 unique constraint violation on sample_code to 409 SAMPLE_CODE_CONFLICT', async () => {
    const { pool } = createMockPoolWithClient(async (sql) => {
      if (sql.includes('app_is_active_member_of_lab')) {
        return { rows: [{ is_member: true }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.samples')) {
        const pgErr = Object.assign(new Error('duplicate key value violates unique constraint'), {
          code: '23505',
        });
        throw pgErr;
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createAuthorizedSample(pool, {
        sessionTokenHash: VALID_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        input: {
          sampleCode: 'smp-dup-01',
          name: 'Duplicate Sample',
          sampleType: 'plant_tissue',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'SAMPLE_CODE_CONFLICT',
    });
  });

  it('rejects sample creation when user lacks write access to the target project (403 PROJECT_ACCESS_DENIED)', async () => {
    const { pool } = createMockPoolWithClient(async (sql) => {
      if (sql.includes('app_can_write_project_in_current_lab')) {
        return { rows: [{ can_write: false }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createAuthorizedSample(pool, {
        sessionTokenHash: VALID_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        input: {
          sampleCode: 'SMP-PROJ-01',
          name: 'Restricted Project Sample',
          sampleType: 'seed',
          projectId: PROJECT_ID,
        },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'PROJECT_ACCESS_DENIED',
    });
  });

  it('applies parameterized filters, search, sorting, and pagination in listAuthorizedSamples', async () => {
    const { pool, queries } = createMockPoolWithClient(async (sql) => {
      if (sql.includes('SELECT count(*)::text AS total')) {
        return { rows: [{ total: '1' }], rowCount: 1 };
      }
      if (sql.includes('FROM public.samples s')) {
        return {
          rows: [
            {
              id: SAMPLE_ID,
              lab_id: LAB_ID,
              lab_code: 'AGRO-GENOMICS-01',
              lab_name: 'Genomik Lab',
              sample_code: 'SMP-2026-001',
              name: 'Kuraklık Dokusu',
              sample_type: 'plant_tissue',
              source: 'Sera A',
              organism_species: 'Triticum aestivum',
              genotype_cultivar: 'Gerek-79',
              material_type: 'Yaprak',
              collection_date: '2026-02-14',
              status: 'stored',
              storage_condition: '-80°C',
              storage_location: 'UFD-01',
              description: 'Açıklama',
              notes: 'Not',
              metadata: { replicate: 'R1' },
              project_id: PROJECT_ID,
              project_code: 'PRJ-01',
              project_title: 'Proje 1',
              project_access_level: 'lab_members',
              project_status: 'active',
              responsible_id: USER_ID,
              responsible_full_name: 'Dr. Emre Demir',
              responsible_email: 'emre.demir@agrobiotech.local',
              responsible_title: 'Araştırmacı',
              created_by_id: USER_ID,
              created_by_full_name: 'Dr. Emre Demir',
              created_by_email: 'emre.demir@agrobiotech.local',
              created_by_title: 'Araştırmacı',
              archived_at: null,
              created_at: new Date('2026-02-14T10:00:00Z'),
              updated_at: new Date('2026-02-14T10:00:00Z'),
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM public.lab_memberships lm')) {
        return {
          rows: [
            {
              id: USER_ID,
              full_name: 'Dr. Emre Demir',
              email: 'emre.demir@agrobiotech.local',
              title: 'Araştırmacı',
              role: 'researcher',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await listAuthorizedSamples(pool, {
      sessionTokenHash: VALID_TOKEN_HASH,
      userId: USER_ID,
      labId: LAB_ID,
      search: 'WHEAT',
      sampleType: 'plant_tissue',
      status: 'stored',
      projectId: PROJECT_ID,
      collectedFrom: '2026-01-01',
      collectedTo: '2026-12-31',
      sortBy: 'sampleCode',
      sortOrder: 'asc',
      page: 2,
      pageSize: 5,
    });

    expect(result.pagination).toEqual({
      page: 2,
      pageSize: 5,
      totalCount: 1,
      totalPages: 1,
    });
    expect(result.items[0]?.sampleCode).toBe('SMP-2026-001');
    expect(result.labMembers.length).toBe(1);

    const listQuery = queries.find((q) => q.sql.includes('ORDER BY s.sample_code ASC'));
    expect(listQuery).toBeTruthy();
  });
});
