import { describe, expect, it, vi } from 'vitest';
import type { DbClient, DbPool } from '../../src/db/pool.js';
import {
  createAuthorizedExperiment,
  linkSampleToExperiment,
} from '../../src/modules/experiments/experiments.service.js';
import { AppError } from '../../src/security/errors.js';

const SESSION_TOKEN_HASH = 'a'.repeat(64);
const USER_ID = '00000000-0000-0000-0000-000000000101';
const LAB_ID = '00000000-0000-0000-0000-000000000201';
const PROJECT_ID = '00000000-0000-0000-0000-000000000301';
const EXPERIMENT_ID = '00000000-0000-0000-0000-000000000401';
const SAMPLE_ID = '00000000-0000-0000-0000-000000000501';

function createMockDbPool(queryHandler: (sql: string, params?: unknown[]) => unknown): DbPool {
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (
        sql === 'BEGIN' ||
        sql === 'COMMIT' ||
        sql === 'ROLLBACK' ||
        sql.startsWith('SET LOCAL') ||
        sql.includes('set_config')
      ) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('app_current_user_id() AS user_id')) {
        return { rows: [{ user_id: USER_ID, lab_id: LAB_ID }], rowCount: 1 };
      }
      return queryHandler(sql, params);
    }),
    release: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as DbClient;

  return {
    connect: vi.fn(async () => client),
    query: vi.fn(),
    end: vi.fn(),
  } as unknown as DbPool;
}

describe('experiments.service unit tests', () => {
  it('blocks viewer role from creating experiments', async () => {
    const pool = createMockDbPool(() => ({ rows: [], rowCount: 0 }));

    await expect(
      createAuthorizedExperiment(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'viewer',
        input: {
          projectId: PROJECT_ID,
          experimentCode: 'EXP-VIEWER-01',
          title: 'Yetkisiz Deney',
          experimentType: 'tissue_culture',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'EXPERIMENT_WRITE_FORBIDDEN',
    });
  });

  it('rejects experiment creation when project is not writable in current lab', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('app_can_write_project_in_current_lab')) {
        return { rows: [{ can_write: false }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createAuthorizedExperiment(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        input: {
          projectId: PROJECT_ID,
          experimentCode: 'EXP-DENIED-01',
          title: 'Kısıtlı Proje Deneyi',
          experimentType: 'tissue_culture',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'PROJECT_ACCESS_DENIED',
    });
  });

  it('maps PostgreSQL unique violation 23505 to 409 EXPERIMENT_CODE_CONFLICT', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('app_can_write_project_in_current_lab')) {
        return { rows: [{ can_write: true }], rowCount: 1 };
      }
      if (sql.includes('is_member')) {
        return { rows: [{ is_member: true }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.experiments')) {
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        err.code = '23505';
        throw err;
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createAuthorizedExperiment(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        input: {
          projectId: PROJECT_ID,
          experimentCode: 'EXP-DUP-01',
          title: 'Çakışan Deney Kodu',
          experimentType: 'tissue_culture',
        },
      })
    ).rejects.toBeInstanceOf(AppError);

    await expect(
      createAuthorizedExperiment(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        input: {
          projectId: PROJECT_ID,
          experimentCode: 'EXP-DUP-01',
          title: 'Çakışan Deney Kodu',
          experimentType: 'tissue_culture',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'EXPERIMENT_CODE_CONFLICT',
    });
  });

  it('blocks sample linking when app_can_link_sample_to_experiment returns false', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('FROM public.experiments') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: EXPERIMENT_ID, project_id: PROJECT_ID, status: 'active' }], rowCount: 1 };
      }
      if (sql.includes('app_can_write_project_in_current_lab')) {
        return { rows: [{ can_write: true }], rowCount: 1 };
      }
      if (sql.includes('app_can_link_sample_to_experiment')) {
        return { rows: [{ ok: false }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      linkSampleToExperiment(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        experimentId: EXPERIMENT_ID,
        input: {
          sampleId: SAMPLE_ID,
          usageRole: 'treatment_sample',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'SAMPLE_LINK_FORBIDDEN',
    });
  });

  it('maps duplicate active experiment-sample link 23505 to 409 SAMPLE_ALREADY_LINKED', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('FROM public.experiments') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: EXPERIMENT_ID, project_id: PROJECT_ID, status: 'active' }], rowCount: 1 };
      }
      if (sql.includes('app_can_write_project_in_current_lab')) {
        return { rows: [{ can_write: true }], rowCount: 1 };
      }
      if (sql.includes('app_can_link_sample_to_experiment')) {
        return { rows: [{ ok: true }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.experiment_samples')) {
        const err = new Error('duplicate active link') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      linkSampleToExperiment(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        experimentId: EXPERIMENT_ID,
        input: {
          sampleId: SAMPLE_ID,
          usageRole: 'treatment_sample',
        },
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'SAMPLE_ALREADY_LINKED',
    });
  });
});
