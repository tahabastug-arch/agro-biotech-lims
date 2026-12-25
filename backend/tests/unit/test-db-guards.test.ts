import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertHelperOwnedTarget,
  assertPortAllowedForTests,
  assertSafeDataDirectory,
  EPHEMERAL_DIR_PREFIX,
  EphemeralClusterRegistry,
  inspectTestEnvironment,
  verifyClusterIdentity,
  verifyClusterNonce,
  type Queryable,
} from '../helpers/test-db-guards.js';

const NONCE = 'a'.repeat(32);

function fakeQueryable(row: Record<string, unknown>): Queryable & { calls: number } {
  const q = {
    calls: 0,
    async query<R>() {
      q.calls++;
      return { rows: [row as R] };
    },
  };
  return q as unknown as Queryable & { calls: number };
}

describe('Y4 test DB guards: environment', () => {
  it('aborts when a legacy redirect variable (TEST_POSTGRES_ADMIN_URL / TEST_DATABASE_*) is set', () => {
    expect(() =>
      inspectTestEnvironment({ TEST_POSTGRES_ADMIN_URL: 'postgres://postgres:x@prod.example.com:5432/postgres' })
    ).toThrow(/TEST DB SAFETY BLOCK.*TEST_POSTGRES_ADMIN_URL/);
    expect(() => inspectTestEnvironment({ TEST_DATABASE_APP_URL: 'postgres://a:b@127.0.0.1:54329/x_test' })).toThrow(
      /TEST_DATABASE_APP_URL/
    );
  });

  it('marks DATABASE_* and PG* variables for removal and leaves unrelated variables alone', () => {
    const scrub = inspectTestEnvironment({
      DATABASE_APP_URL: 'x',
      DATABASE_MIGRATE_URL: 'x',
      DATABASE_URL: 'x',
      PGHOST: 'prod.example.com',
      PGPORT: '5432',
      PGPASSWORD: 'x',
      PATH: '/usr/bin',
      NODE_ENV: 'test',
    });
    expect(scrub.sort()).toEqual(
      ['DATABASE_APP_URL', 'DATABASE_MIGRATE_URL', 'DATABASE_URL', 'PGHOST', 'PGPASSWORD', 'PGPORT'].sort()
    );
  });

  it('the vitest setup guard has scrubbed DATABASE_* / PG* from this process', () => {
    expect(Object.keys(process.env).filter((k) => /^PG[A-Z]+$/.test(k) || k.startsWith('DATABASE_'))).toEqual([]);
    expect(process.env.NODE_ENV).toBe('test');
  });
});

describe('Y4 test DB guards: target validation (no connection is attempted)', () => {
  const registry = new EphemeralClusterRegistry();
  const port = 55871;
  registry.register({ port, dataDirectory: '/tmp/x', nonce: NONCE, database: 'agro_lims_test' });

  it('rejects the development port and the default PostgreSQL port', () => {
    expect(() => assertPortAllowedForTests(54329)).toThrow(/54329/);
    expect(() => assertPortAllowedForTests(5432)).toThrow(/5432/);
    expect(() =>
      assertHelperOwnedTarget('postgres://lims_app:pw@127.0.0.1:54329/agro_lims_test', 'APP', registry)
    ).toThrow(/geliştirme/);
  });

  it('rejects arbitrary external hosts even with a *_test database name', () => {
    expect(() =>
      assertHelperOwnedTarget(`postgres://lims_app:pw@db.prod.example.com:${port}/agro_lims_test`, 'APP', registry)
    ).toThrow(/host/);
    expect(() =>
      assertHelperOwnedTarget(`postgres://lims_app:pw@localhost:${port}/agro_lims_test`, 'APP', registry)
    ).toThrow(/host/);
  });

  it('rejects query-string overrides that pg would honour (host/port/password/dbname)', () => {
    for (const q of ['host=prod.example.com', 'port=5432', 'password=x', 'dbname=agro_lims', 'sslmode=disable']) {
      expect(() =>
        assertHelperOwnedTarget(`postgres://lims_app:pw@127.0.0.1:${port}/agro_lims_test?${q}`, 'APP', registry)
      ).toThrow(/TEST DB SAFETY BLOCK/);
    }
  });

  it('rejects a cluster that was not created by the helper (unregistered port)', () => {
    expect(() =>
      assertHelperOwnedTarget('postgres://lims_app:pw@127.0.0.1:55872/agro_lims_test', 'APP', registry)
    ).toThrow(/oluşturulmadı/);
  });

  it('rejects a different database on a registered cluster and accepts the exact registered target', () => {
    expect(() =>
      assertHelperOwnedTarget(`postgres://lims_app:pw@127.0.0.1:${port}/agro_lims_dev`, 'APP', registry)
    ).toThrow(/kayıtlı test veritabanı değil/);
    expect(
      assertHelperOwnedTarget(`postgres://lims_app:pw@127.0.0.1:${port}/agro_lims_test`, 'APP', registry).port
    ).toBe(port);
  });

  it('registry refuses forbidden ports, non-_test databases and weak nonces', () => {
    const r = new EphemeralClusterRegistry();
    expect(() => r.register({ port: 54329, dataDirectory: '/x', nonce: NONCE, database: 'a_test' })).toThrow();
    expect(() => r.register({ port: 55000, dataDirectory: '/x', nonce: NONCE, database: 'agro_lims_dev' })).toThrow();
    expect(() => r.register({ port: 55000, dataDirectory: '/x', nonce: 'short', database: 'a_test' })).toThrow();
  });
});

describe('Y4 test DB guards: cluster identity', () => {
  let tmpRoot: string;
  let ownDir: string;

  beforeAll(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'agro-lims-guardtest-root-'));
    ownDir = await mkdtemp(path.join(tmpRoot, EPHEMERAL_DIR_PREFIX));
  });
  afterAll(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it('accepts only helper-created data directories directly under the temp root', async () => {
    await expect(assertSafeDataDirectory(ownDir, tmpRoot)).resolves.toBeTypeOf('string');
    await expect(assertSafeDataDirectory(tmpRoot, os.tmpdir())).rejects.toThrow(/geçici dizini değil/);
    await expect(assertSafeDataDirectory('/var/lib/postgresql/data', tmpRoot)).rejects.toThrow();
  });

  it('rejects a server whose data_directory is not ours (e.g. a dev cluster that grabbed the port)', async () => {
    const foreign = fakeQueryable({
      data_directory: path.resolve('../.pgdata/dev-cluster'),
      port: '55871',
      listen_addresses: '127.0.0.1',
    });
    await expect(verifyClusterIdentity(foreign, { dataDirectory: ownDir, port: 55871 })).rejects.toThrow(
      /başka bir kümeye/
    );
  });

  it('rejects port mismatch and non-loopback listen_addresses; accepts exact identity', async () => {
    await expect(
      verifyClusterIdentity(fakeQueryable({ data_directory: ownDir, port: '54329', listen_addresses: '127.0.0.1' }), {
        dataDirectory: ownDir,
        port: 55871,
      })
    ).rejects.toThrow(/port/);
    await expect(
      verifyClusterIdentity(fakeQueryable({ data_directory: ownDir, port: '55871', listen_addresses: '*' }), {
        dataDirectory: ownDir,
        port: 55871,
      })
    ).rejects.toThrow(/listen_addresses/);
    await expect(
      verifyClusterIdentity(fakeQueryable({ data_directory: ownDir, port: '55871', listen_addresses: '127.0.0.1' }), {
        dataDirectory: ownDir,
        port: 55871,
      })
    ).resolves.toBeUndefined();
  });

  it('nonce check rejects connections that are not to the helper cluster', async () => {
    const expected = { nonce: NONCE, port: 55871, database: 'agro_lims_test' };
    await expect(
      verifyClusterNonce(fakeQueryable({ nonce: null, db: 'agro_lims_test', port: 55871 }), expected, 'app')
    ).rejects.toThrow(/nonce/);
    await expect(
      verifyClusterNonce(fakeQueryable({ nonce: NONCE, db: 'agro_lims_test', port: 54329 }), expected, 'app')
    ).rejects.toThrow();
    await expect(
      verifyClusterNonce(fakeQueryable({ nonce: NONCE, db: 'agro_lims_test', port: 55871 }), expected, 'app')
    ).resolves.toBeUndefined();
  });
});
