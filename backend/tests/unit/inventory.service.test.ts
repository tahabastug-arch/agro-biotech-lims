import { describe, expect, it } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import {
  createAuthorizedInventoryItem,
  createAuthorizedInventoryLot,
  createAuthorizedStorageLocation,
  deleteAuthorizedInventoryItem,
  recordAuthorizedStockMovement,
} from '../../src/modules/inventory/inventory.service.js';
import { AppError } from '../../src/security/errors.js';

const dummyPool = {} as DbPool;

const viewerActor = {
  sessionTokenHash: '0'.repeat(64),
  userId: '11111111-1111-4111-8111-111111111111',
  labId: '22222222-2222-4222-8222-222222222222',
  role: 'viewer' as const,
  ipAddress: '127.0.0.1',
  userAgent: 'vitest',
};

const researcherActor = {
  ...viewerActor,
  role: 'researcher' as const,
};

describe('inventory.service authorization and validation', () => {
  it('blocks viewer role from creating storage locations, items, lots, and stock movements', async () => {
    await expect(
      createAuthorizedStorageLocation(dummyPool, viewerActor, {
        locationCode: 'LOC-01',
        name: 'Dolap',
        locationType: 'cabinet',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_INVENTORY_WRITE',
    });

    await expect(
      createAuthorizedInventoryItem(dummyPool, viewerActor, {
        itemCode: 'INV-01',
        name: 'Etanol',
        category: 'Çözücü',
        materialType: 'chemical',
        baseUnit: 'mL',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_INVENTORY_WRITE',
    });

    await expect(
      createAuthorizedInventoryLot(dummyPool, viewerActor, {
        inventoryItemId: '33333333-3333-4333-8333-333333333333',
        lotNumber: 'LOT-01',
        initialQuantity: 100,
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_INVENTORY_WRITE',
    });

    await expect(
      recordAuthorizedStockMovement(dummyPool, viewerActor, {
        inventoryItemId: '33333333-3333-4333-8333-333333333333',
        lotId: '44444444-4444-4444-8444-444444444444',
        movementType: 'lab_use',
        quantity: 10,
        unit: 'mL',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_INVENTORY_WRITE',
    });
  });

  it('rejects direct reversal movement creation through recordAuthorizedStockMovement', async () => {
    await expect(
      recordAuthorizedStockMovement(dummyPool, researcherActor, {
        inventoryItemId: '33333333-3333-4333-8333-333333333333',
        lotId: '44444444-4444-4444-8444-444444444444',
        movementType: 'reversal',
        quantity: 5,
        unit: 'mL',
      })
    ).rejects.toBeInstanceOf(AppError);
  });

  it('blocks non-lab_admin roles from permanently deleting inventory items', async () => {
    await expect(
      deleteAuthorizedInventoryItem(
        dummyPool,
        viewerActor,
        '33333333-3333-4333-8333-333333333333'
      )
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_INVENTORY_DELETE',
    });

    await expect(
      deleteAuthorizedInventoryItem(
        dummyPool,
        researcherActor,
        '33333333-3333-4333-8333-333333333333'
      )
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_INVENTORY_DELETE',
    });
  });
});
