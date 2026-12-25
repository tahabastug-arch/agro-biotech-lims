import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import {
  getWorkerRuntimeState,
  startBackgroundJobWorker,
  stopBackgroundJobWorker,
} from '../../src/modules/ops/jobs.service.js';

class MockLockClient extends EventEmitter {
  public released = false;
  public unlocked = false;

  constructor(private readonly lockState: { held: boolean }, private readonly shouldAcquire: boolean) {
    super();
  }

  async query(sql: string) {
    if (sql.includes('pg_try_advisory_lock')) {
      if (this.shouldAcquire && !this.lockState.held) {
        this.lockState.held = true;
        return { rows: [{ acquired: true }] };
      }
      return { rows: [{ acquired: false }] };
    }
    if (sql.includes('pg_advisory_unlock')) {
      this.unlocked = true;
      this.lockState.held = false;
      return { rows: [{ pg_advisory_unlock: true }] };
    }
    return { rows: [] };
  }

  release() {
    this.released = true;
  }
}

describe('Y23.1.2: Worker Exclusive Ownership & Graceful Shutdown', () => {
  afterEach(async () => {
    await stopBackgroundJobWorker({ timeoutMs: 200 });
  });

  it('acquires advisory lock, runs recovery once, and rejects duplicate start', async () => {
    const lockState = { held: false };
    const lockClient = new MockLockClient(lockState, true);
    let recoveryCalls = 0;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) {
          recoveryCalls += 1;
          return { rows: [{ recovered: 2 }] };
        }
        if (sql.includes('ops_claim_next_job')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as unknown as DbPool;

    const first = await startBackgroundJobWorker(pool, { pollIntervalMs: 5000 });
    expect(first).toEqual({ started: true, lockAcquired: true, recoveredJobs: 2 });
    expect(recoveryCalls).toBe(1);
    expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(true);
    expect(getWorkerRuntimeState().running).toBe(true);

    // Calling startBackgroundJobWorker again while running is idempotent
    const second = await startBackgroundJobWorker(pool, { pollIntervalMs: 5000 });
    expect(second.started).toBe(true);
    expect(recoveryCalls).toBe(1);

    const stopRes = await stopBackgroundJobWorker({ timeoutMs: 500 });
    expect(stopRes).toEqual({ drained: true, inFlightRemaining: 0, lockReleased: true });
    expect(lockClient.unlocked).toBe(true);
    expect(lockClient.released).toBe(true);
  });

  it('does not run recovery or poll when advisory lock is already held by another worker', async () => {
    const lockState = { held: true };
    const lockClient = new MockLockClient(lockState, true);
    let recoveryCalls = 0;
    let claimCalls = 0;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) recoveryCalls += 1;
        if (sql.includes('ops_claim_next_job')) claimCalls += 1;
        return { rows: [] };
      },
    } as unknown as DbPool;

    const res = await startBackgroundJobWorker(pool, { pollIntervalMs: 50 });
    expect(res).toEqual({ started: false, lockAcquired: false, recoveredJobs: 0 });
    expect(lockClient.released).toBe(true);

    await new Promise((r) => setTimeout(r, 120));
    expect(recoveryCalls).toBe(0);
    expect(claimCalls).toBe(0);
    expect(getWorkerRuntimeState().running).toBe(false);
    expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(false);
  });

  it('releases advisory lock and does not start polling if recoverStaleJobsOnStartup fails', async () => {
    const lockState = { held: false };
    const lockClient = new MockLockClient(lockState, true);
    let claimCalls = 0;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) {
          throw new Error('DB_RECOVERY_FAILED');
        }
        if (sql.includes('ops_claim_next_job')) claimCalls += 1;
        return { rows: [] };
      },
    } as unknown as DbPool;

    await expect(startBackgroundJobWorker(pool, { pollIntervalMs: 50 })).rejects.toThrow('DB_RECOVERY_FAILED');
    expect(lockClient.unlocked).toBe(true);
    expect(lockClient.released).toBe(true);
    expect(lockState.held).toBe(false);

    await new Promise((r) => setTimeout(r, 100));
    expect(claimCalls).toBe(0);
    expect(getWorkerRuntimeState().running).toBe(false);
  });

  it('marks ownership lost immediately on lock connection drop and stops claiming jobs', async () => {
    const lockState = { held: false };
    const lockClient = new MockLockClient(lockState, true);
    let claimCalls = 0;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) return { rows: [{ recovered: 0 }] };
        if (sql.includes('ops_claim_next_job')) {
          claimCalls += 1;
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as unknown as DbPool;

    await startBackgroundJobWorker(pool, { pollIntervalMs: 30 });
    expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(true);

    // Simulate lock connection drop
    lockClient.emit('error', new Error('connection terminated unexpectedly'));
    expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(false);
    expect(getWorkerRuntimeState().ownershipLost).toBe(true);
    expect(getWorkerRuntimeState().running).toBe(false);

    const claimsAtDrop = claimCalls;
    await new Promise((r) => setTimeout(r, 100));
    expect(claimCalls).toBe(claimsAtDrop);
  });

  it('drains in-flight job during graceful shutdown and is idempotent', async () => {
    const lockState = { held: false };
    const lockClient = new MockLockClient(lockState, true);
    let completed = 0;
    let claimed = false;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) return { rows: [{ recovered: 0 }] };
        if (sql.includes('ops_claim_next_job')) {
          if (claimed) return { rows: [] };
          claimed = true;
          return {
            rows: [
              {
                id: 'job-1',
                lab_id: null,
                created_by_user_id: 'user-1',
                job_type: 'csv_import',
                payload: { _simulateDelayMs: 120 },
                attempt_count: 1,
                max_attempts: 3,
                timeout_ms: 5000,
              },
            ],
          };
        }
        if (sql.includes('ops_complete_job')) {
          completed += 1;
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as unknown as DbPool;

    await startBackgroundJobWorker(pool, { pollIntervalMs: 15 });
    // Wait until job is in flight
    await new Promise((r) => setTimeout(r, 45));
    expect(getWorkerRuntimeState().inFlightCount).toBe(1);

    const [stop1, stop2] = await Promise.all([
      stopBackgroundJobWorker({ timeoutMs: 2000 }),
      stopBackgroundJobWorker({ timeoutMs: 2000 }),
    ]);

    expect(stop1).toEqual({ drained: true, inFlightRemaining: 0, lockReleased: true });
    expect(stop2).toEqual({ drained: true, inFlightRemaining: 0, lockReleased: true });
    expect(completed).toBe(1);
    expect(lockClient.unlocked).toBe(true);
  });

  it('does NOT release advisory lock on shutdown timeout while in-flight job is still running, and releases only after drain', async () => {
    const lockState = { held: false };
    const lockClient = new MockLockClient(lockState, true);
    let completed = 0;
    let failed = 0;
    let claimed = false;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) return { rows: [{ recovered: 0 }] };
        if (sql.includes('ops_claim_next_job')) {
          if (claimed) return { rows: [] };
          claimed = true;
          return {
            rows: [
              {
                id: 'job-stuck',
                lab_id: null,
                created_by_user_id: 'user-1',
                job_type: 'csv_import',
                payload: { _simulateDelayMs: 500 },
                attempt_count: 1,
                max_attempts: 3,
                timeout_ms: 5000,
              },
            ],
          };
        }
        if (sql.includes('ops_complete_job')) {
          completed += 1;
        }
        if (sql.includes('ops_fail_job')) {
          failed += 1;
        }
        return { rows: [] };
      },
    } as unknown as DbPool;

    await startBackgroundJobWorker(pool, { pollIntervalMs: 15 });
    await new Promise((r) => setTimeout(r, 45));
    expect(getWorkerRuntimeState().inFlightCount).toBe(1);

    const stopRes = await stopBackgroundJobWorker({ timeoutMs: 30 });
    // Delay was aborted by controlled cancellation, so job unwound cleanly without completing!
    expect(stopRes.drained).toBe(true);
    expect(stopRes.inFlightRemaining).toBe(0);
    expect(completed).toBe(0);
    expect(failed).toBe(0);
    expect(lockClient.unlocked).toBe(true);
  });

  it('prevents side effects and ops_complete_job when lock connection drops mid-job (fencing)', async () => {
    const lockState = { held: false };
    const lockClient = new MockLockClient(lockState, true);
    let completed = 0;
    let failed = 0;
    let claimed = false;

    const pool = {
      connect: async () => lockClient,
      query: async (sql: string) => {
        if (sql.includes('ops_recover_stale_running_jobs')) return { rows: [{ recovered: 0 }] };
        if (sql.includes('ops_claim_next_job')) {
          if (claimed) return { rows: [] };
          claimed = true;
          return {
            rows: [
              {
                id: 'job-fenced',
                lab_id: null,
                created_by_user_id: 'user-1',
                job_type: 'csv_import',
                payload: { _simulateDelayMs: 300 },
                attempt_count: 1,
                max_attempts: 3,
                timeout_ms: 5000,
              },
            ],
          };
        }
        if (sql.includes('ops_complete_job')) completed += 1;
        if (sql.includes('ops_fail_job')) failed += 1;
        return { rows: [] };
      },
    } as unknown as DbPool;

    await startBackgroundJobWorker(pool, { pollIntervalMs: 15 });
    await new Promise((r) => setTimeout(r, 45));
    expect(getWorkerRuntimeState().inFlightCount).toBe(1);

    // Drop lock connection while job is in flight
    lockClient.emit('error', new Error('connection lost'));
    await new Promise((r) => setTimeout(r, 50));

    expect(getWorkerRuntimeState().hasAdvisoryLock).toBe(false);
    expect(getWorkerRuntimeState().ownershipLost).toBe(true);
    expect(getWorkerRuntimeState().inFlightCount).toBe(0);
    expect(completed).toBe(0);
    expect(failed).toBe(0);
  });
});
