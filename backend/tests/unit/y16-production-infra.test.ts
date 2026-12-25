import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/env.js';
import { S3StorageAdapter } from '../../src/modules/ops/storage.adapter.js';

describe('Y16 Production Infrastructure, Trust Proxy & S3 Adapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces safe TRUST_PROXY defaults and rejects unconditional true/* in production', () => {
    const prodBase = {
      NODE_ENV: 'production',
      ALLOWED_ORIGINS: 'https://lims.agrobiotech.org',
      DATABASE_APP_URL: 'postgres://lims_app:ProdAppSecret!998877@postgres:5432/agro_lims_prod',
      DATABASE_MIGRATE_URL: 'postgres://lims_owner:ProdOwnerSecret!112233@postgres:5432/agro_lims_prod',
    };

    const defaultProd = loadConfig({}, prodBase);
    expect(defaultProd.TRUST_PROXY).toEqual(['loopback', 'uniquelocal']);

    const explicitProd = loadConfig({ TRUST_PROXY: '10.0.0.5, 172.16.0.0/12' }, prodBase);
    expect(explicitProd.TRUST_PROXY).toEqual(['10.0.0.5', '172.16.0.0/12']);

    expect(() => loadConfig({ TRUST_PROXY: 'true' }, prodBase)).toThrow(ConfigError);
    expect(() => loadConfig({ TRUST_PROXY: '*' }, prodBase)).toThrow(ConfigError);

    const devCfg = loadConfig(
      {},
      {
        NODE_ENV: 'development',
        DATABASE_APP_URL: 'postgres://lims_app:local_dev_app_pw@127.0.0.1:54329/agro_lims_dev',
        DATABASE_MIGRATE_URL: 'postgres://lims_owner:local_dev_owner_pw@127.0.0.1:54329/agro_lims_dev',
      }
    );
    expect(devCfg.TRUST_PROXY).toBe(false);
  });

  it('validates S3StorageAdapter configuration and performs SigV4 put/get/verifyChecksum/health with mocked fetch', async () => {
    expect(
      () =>
        new S3StorageAdapter({
          endpoint: '',
          bucket: '',
          accessKeyId: '',
          secretAccessKey: '',
        })
    ).toThrow(/S3_ENDPOINT/);

    const payload = Buffer.from('agro-biotech-lims-s3-test', 'utf8');
    const expectedSha = createHash('sha256').update(payload).digest('hex');

    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      expect(headers?.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=test-ak\//);
      if (init?.method === 'PUT') {
        return new Response(null, { status: 200 });
      }
      if (init?.method === 'GET') {
        return new Response(payload, { status: 200 });
      }
      return new Response(null, { status: 200, headers: { 'content-length': String(payload.length) } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new S3StorageAdapter({
      endpoint: 'https://s3.internal.local:9000',
      bucket: 'lims-artifacts',
      region: 'eu-central-1',
      accessKeyId: 'test-ak',
      secretAccessKey: 'test-sk',
      forcePathStyle: true,
    });

    const putRes = await adapter.putObject({ labId: 'lab-1', bytes: payload });
    expect(putRes.provider).toBe('s3_compatible');
    expect(putRes.sha256Checksum).toBe(expectedSha);

    const got = await adapter.getObject(putRes.storageKey);
    expect(got.equals(payload)).toBe(true);

    const verified = await adapter.verifyChecksum(putRes.storageKey, expectedSha);
    expect(verified.ok).toBe(true);
    expect(verified.actualSha256).toBe(expectedSha);

    const health = await adapter.getHealth();
    expect(health.provider).toBe('s3_compatible');
    expect(health.writable).toBe(true);
  });
});
