import { describe, expect, it, vi } from 'vitest';
import type { DbClient, DbPool } from '../../src/db/pool.js';
import {
  createAuthorizedElnEntry,
  createAuthorizedProtocol,
  createElnCorrectionEntry,
  updateAuthorizedElnEntry,
} from '../../src/modules/eln/eln.service.js';

const SESSION_TOKEN_HASH = 'b'.repeat(64);
const USER_ID = '00000000-0000-0000-0000-000000000101';
const LAB_ID = '00000000-0000-0000-0000-000000000201';
const EXPERIMENT_ID = '00000000-0000-0000-0000-000000000401';
const ENTRY_ID = '00000000-0000-0000-0000-000000000601';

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

describe('eln.service unit tests', () => {
  it('blocks viewer role from creating ELN entries and protocols', async () => {
    const pool = createMockDbPool(() => ({ rows: [], rowCount: 0 }));

    await expect(
      createAuthorizedElnEntry(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'viewer',
        input: {
          experimentId: EXPERIMENT_ID,
          entryCode: 'ELN-VIEWER-01',
          title: 'Yetkisiz Kayıt',
          entryType: 'observation',
          content: 'İçerik',
        },
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'ELN_WRITE_FORBIDDEN' });

    await expect(
      createAuthorizedProtocol(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'viewer',
        input: {
          protocolCode: 'PRT-VIEWER-01',
          title: 'Yetkisiz Protokol',
          category: 'other',
        },
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'PROTOCOL_WRITE_FORBIDDEN' });
  });

  it('rejects updating a finalized ELN entry with 409 ELN_ENTRY_FINALIZED', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('FROM public.eln_entries') && sql.includes('FOR UPDATE')) {
        return {
          rows: [{ id: ENTRY_ID, experiment_id: EXPERIMENT_ID, status: 'finalized' }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM public.experiments e')) {
        return {
          rows: [{ id: EXPERIMENT_ID, project_id: 'p1', status: 'active', can_write: true }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      updateAuthorizedElnEntry(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        entryId: ENTRY_ID,
        input: { title: 'Kesinleşmiş Kaydı Değiştirme Denemesi' },
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ELN_ENTRY_FINALIZED' });
  });

  it('rejects creating a correction entry for a draft entry with 409 CORRECTION_REQUIRES_FINALIZED', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('FROM public.eln_entries') && sql.includes('FOR UPDATE')) {
        return {
          rows: [{ id: ENTRY_ID, experiment_id: EXPERIMENT_ID, entry_type: 'observation', status: 'draft' }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createElnCorrectionEntry(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        targetEntryId: ENTRY_ID,
        input: {
          entryCode: 'ELN-COR-01',
          title: 'Taslağa Düzeltme',
          content: 'İçerik',
          correctionReason: 'Gerekçe',
        },
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'CORRECTION_REQUIRES_FINALIZED' });
  });

  it('maps duplicate protocolCode 23505 to 409 PROTOCOL_CODE_CONFLICT', async () => {
    const pool = createMockDbPool((sql) => {
      if (sql.includes('INSERT INTO public.protocols')) {
        const err = new Error('duplicate key') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createAuthorizedProtocol(pool, {
        sessionTokenHash: SESSION_TOKEN_HASH,
        userId: USER_ID,
        labId: LAB_ID,
        userRole: 'researcher',
        input: {
          protocolCode: 'PRT-DUP-01',
          title: 'Çakışan Protokol',
          category: 'tissue_culture',
        },
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'PROTOCOL_CODE_CONFLICT' });
  });
});
