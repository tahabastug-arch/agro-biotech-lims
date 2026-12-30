import { describe, expect, it } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import {
  bulkAddWorklistItems,
  createWorklist,
  deleteWorklist,
  formatPlateLabel,
  parsePlateLabel,
  updateWorklist,
} from '../../src/modules/worklists/worklists.service.js';
import type { WorklistActor } from '../../src/modules/worklists/worklists.types.js';

const dummyPool = {} as DbPool;

const baseActor: Omit<WorklistActor, 'role'> = {
  sessionTokenHash: 'a'.repeat(64),
  userId: '11111111-1111-4111-8111-111111111111',
  userEmail: 'user@lab.test',
  userFullName: 'Test User',
  labId: '22222222-2222-4222-8222-222222222222',
  ipAddress: '127.0.0.1',
};

const viewerActor: WorklistActor = { ...baseActor, role: 'viewer' };
const researcherActor: WorklistActor = { ...baseActor, role: 'researcher' };
const analystActor: WorklistActor = { ...baseActor, role: 'analyst' };

describe('worklists.service authorization and plate helpers', () => {
  it('blocks viewer from creating, updating, or bulk-adding items to a worklist', async () => {
    await expect(
      createWorklist(dummyPool, viewerActor, {
        code: 'WL-TEST-01',
        title: 'Test Plate',
        worklistType: 'plate_96',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_WORKLIST_MUTATION',
    });

    await expect(
      updateWorklist(dummyPool, viewerActor, '33333333-3333-4333-8333-333333333333', {
        title: 'Updated',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_WORKLIST_MUTATION',
    });

    await expect(
      bulkAddWorklistItems(dummyPool, viewerActor, '33333333-3333-4333-8333-333333333333', {
        autoAssignPlate: true,
        items: [{ wellRole: 'blank' }],
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_WORKLIST_MUTATION',
    });
  });

  it('blocks non-lab_admin roles from deleting worklists', async () => {
    for (const actor of [viewerActor, researcherActor, analystActor]) {
      await expect(
        deleteWorklist(dummyPool, actor, '33333333-3333-4333-8333-333333333333')
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'FORBIDDEN_WORKLIST_DELETE',
      });
    }
  });

  it('parses and formats 96-well plate labels consistently', () => {
    expect(formatPlateLabel(1, 1)).toBe('A1');
    expect(formatPlateLabel(8, 12)).toBe('H12');
    expect(parsePlateLabel('b03')).toEqual({ plateRow: 2, plateCol: 3, plateLabel: 'B3' });
    expect(parsePlateLabel('INVALID')).toBeNull();
  });
});
