import { describe, expect, it } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import {
  archiveAuthorizedEquipment,
  createAuthorizedCalibrationRecord,
  createAuthorizedEquipment,
  createAuthorizedMaintenanceRecord,
  createAuthorizedReservation,
  reviewAuthorizedReservation,
  startAuthorizedEquipmentUsage,
} from '../../src/modules/equipment/equipment.service.js';

const dummyPool = {} as DbPool;

const viewerActor = {
  sessionTokenHash: '0'.repeat(64),
  userId: '11111111-1111-4111-8111-111111111111',
  labId: '22222222-2222-4222-8222-222222222222',
  role: 'viewer' as const,
  ipAddress: '127.0.0.1',
};

const researcherActor = {
  ...viewerActor,
  role: 'researcher' as const,
};

describe('equipment.service authorization and validation', () => {
  it('blocks viewer role from creating equipment, reservations, maintenance, calibrations, and usage logs', async () => {
    await expect(
      createAuthorizedEquipment(dummyPool, viewerActor, {
        equipmentCode: 'EQ-01',
        name: 'Santrifüj',
        category: 'Santrifüj',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EQUIPMENT_WRITE',
    });

    await expect(
      createAuthorizedReservation(dummyPool, viewerActor, {
        equipmentId: '33333333-3333-4333-8333-333333333333',
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        endTime: new Date(Date.now() + 7200_000).toISOString(),
        purpose: 'Test',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EQUIPMENT_WRITE',
    });

    await expect(
      createAuthorizedMaintenanceRecord(dummyPool, viewerActor, {
        equipmentId: '33333333-3333-4333-8333-333333333333',
        maintenanceType: 'periodic',
        reason: 'Bakım',
        startDate: '2026-11-15',
        performedBy: 'Teknik',
        actionsTaken: 'Temizlendi',
        outcome: 'Tamam',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EQUIPMENT_WRITE',
    });

    await expect(
      createAuthorizedCalibrationRecord(dummyPool, viewerActor, {
        equipmentId: '33333333-3333-4333-8333-333333333333',
        calibrationDate: '2026-11-15',
        performedBy: 'Uzman',
        method: 'Referans',
        referenceStandard: 'NIST',
        result: 'OK',
        acceptanceStatus: 'passed',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EQUIPMENT_WRITE',
    });

    await expect(
      startAuthorizedEquipmentUsage(dummyPool, viewerActor, {
        equipmentId: '33333333-3333-4333-8333-333333333333',
        purpose: 'Ölçüm',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EQUIPMENT_WRITE',
    });
  });

  it('restricts reservation approval and equipment archiving to lab_admin / principal_investigator', async () => {
    await expect(
      reviewAuthorizedReservation(
        dummyPool,
        researcherActor,
        '33333333-3333-4333-8333-333333333333',
        'approved'
      )
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_RESERVATION_REVIEW',
    });

    await expect(
      archiveAuthorizedEquipment(
        dummyPool,
        viewerActor,
        '33333333-3333-4333-8333-333333333333'
      )
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EQUIPMENT_WRITE',
    });
  });

  it('validates reservation time range and maintenance correction requirements', async () => {
    await expect(
      createAuthorizedReservation(dummyPool, researcherActor, {
        equipmentId: '33333333-3333-4333-8333-333333333333',
        startTime: '2026-11-20T12:00:00.000Z',
        endTime: '2026-11-20T11:00:00.000Z',
        purpose: 'Geçersiz aralık',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_RESERVATION_RANGE',
    });

    await expect(
      createAuthorizedMaintenanceRecord(dummyPool, researcherActor, {
        equipmentId: '33333333-3333-4333-8333-333333333333',
        maintenanceType: 'periodic',
        reason: 'Düzeltme',
        startDate: '2026-11-15',
        performedBy: 'Teknik',
        actionsTaken: 'Düzenlendi',
        outcome: 'OK',
        isCorrection: true,
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_MAINTENANCE_CORRECTION',
    });
  });
});
