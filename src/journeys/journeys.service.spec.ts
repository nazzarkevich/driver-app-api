import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  DeliveryStatus,
  JourneyStatus,
  ParcelDestinationType,
} from '@prisma/client';
import { JourneysService } from './journeys.service';
import { staffActor } from '../test/staff-actor';

function setup() {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    journey: {
      findUnique: jest.fn().mockResolvedValue({
        id: 12,
        businessId: 3,
        journeyNotes: [{ content: 'Latest note' }],
      }),
    },
  };
  return {
    prisma,
    service: new JourneysService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    ),
  };
}
describe('journey details access', () => {
  it('returns an own-business journey with its latest note', async () => {
    const { service } = setup();
    await expect(service.findOneForUser(12, staffActor)).resolves.toMatchObject(
      { id: 12, businessId: 3, notes: 'Latest note' },
    );
  });
  it('does not return another company journey when its ID is known', async () => {
    const { service, prisma } = setup();
    prisma.journey.findUnique.mockResolvedValue({
      id: 12,
      businessId: 20,
      journeyNotes: [],
    });
    await expect(service.findOneForUser(12, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('does not query journey details for an inactive company', async () => {
    const { service, prisma } = setup();
    prisma.business.findUnique.mockResolvedValue({ id: 3, isActive: false });
    await expect(service.findOneForUser(12, staffActor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.journey.findUnique).not.toHaveBeenCalled();
  });
});

describe('journey bulk parcel transitions', () => {
  const updatedAt = new Date('2026-12-30T12:00:00Z');
  const body = { expectedUpdatedAt: updatedAt.toISOString() };
  const warehouse = DeliveryStatus.AtDestinationWarehouse;

  function setupBatch(status: JourneyStatus = JourneyStatus.Completed) {
    const tx = {
      journey: {
        findFirst: jest.fn().mockResolvedValue({ status, updatedAt }),
      },
      parcel: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, deliveryStatus: warehouse },
          {
            id: 2,
            deliveryStatus: warehouse,
            destinationSnapshot: { type: 'NovaPostWarehouse' },
          },
          {
            id: 3,
            deliveryStatus: warehouse,
            destinationSnapshot: { type: 'CustomerAddress' },
          },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      parcelStatusTransition: { createMany: jest.fn() },
      auditLog: { createMany: jest.fn() },
    };
    const { service, prisma } = setup();
    Object.assign(prisma, {
      $transaction: (callback: (transaction: typeof tx) => unknown) =>
        callback(tx),
    });
    return { service, tx };
  }

  it('dispatches only eligible address parcels and records one batch without delivery timestamps', async () => {
    const { service, tx } = setupBatch();
    await expect(
      service.dispatchParcels(12, body, staffActor),
    ).resolves.toEqual({ updatedCount: 2 });
    const where = {
      journeyId: 12,
      businessId: 3,
      isDeleted: false,
      isArchived: false,
      isDamaged: false,
      deliveryStatus: warehouse,
      destinationType: ParcelDestinationType.CustomerAddress,
    };
    expect(tx.parcel.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
    expect(tx.parcel.updateMany).toHaveBeenCalledWith({
      where: { ...where, id: { in: [1, 3] } },
      data: { deliveryStatus: DeliveryStatus.OutForDelivery },
    });
    const transitions =
      tx.parcelStatusTransition.createMany.mock.calls[0][0].data;
    expect(transitions).toEqual(
      [1, 3].map((parcelId) => ({
        parcelId,
        businessId: 3,
        journeyId: 12,
        actorId: staffActor.id,
        batchId: transitions[0].batchId,
        fromStatus: warehouse,
        toStatus: DeliveryStatus.OutForDelivery,
      })),
    );
    expect(tx.auditLog.createMany).toHaveBeenCalledWith({
      data: [1, 3].map((id) =>
        expect.objectContaining({
          entityId: String(id),
          metadata: expect.objectContaining({
            eventType: 'ParcelOutForDelivery',
            details: expect.objectContaining({
              batchId: transitions[0].batchId,
            }),
          }),
        }),
      ),
    });
  });

  it('returns zero on a repeat dispatch without creating events', async () => {
    const { service, tx } = setupBatch();
    tx.parcel.findMany.mockResolvedValue([]);
    await expect(
      service.dispatchParcels(12, body, staffActor),
    ).resolves.toEqual({ updatedCount: 0 });
    expect(tx.parcel.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.createMany).not.toHaveBeenCalled();
  });

  it('rejects an unfinished journey or a stale version before selecting parcels', async () => {
    const { service, tx } = setupBatch(JourneyStatus.InTransit);
    await expect(
      service.dispatchParcels(12, body, staffActor),
    ).rejects.toBeInstanceOf(ConflictException);
    tx.journey.findFirst.mockResolvedValue({
      status: JourneyStatus.Completed,
      updatedAt: new Date(),
    });
    await expect(
      service.dispatchParcels(12, body, staffActor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.parcel.findMany).not.toHaveBeenCalled();
  });

  it('rejects a changed manifest before recording any transitions', async () => {
    const { service, tx } = setupBatch();
    tx.parcel.updateMany.mockResolvedValue({ count: 1 });
    await expect(
      service.dispatchParcels(12, body, staffActor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.parcelStatusTransition.createMany).not.toHaveBeenCalled();
  });

  it('still bulk delivers dispatched parcels with a delivery timestamp', async () => {
    const { service, tx } = setupBatch();
    tx.parcel.findMany.mockResolvedValue([
      { id: 1, deliveryStatus: DeliveryStatus.OutForDelivery },
    ]);
    tx.parcel.updateMany.mockResolvedValue({ count: 1 });
    await expect(
      service.deliverEligibleParcels(12, body, staffActor),
    ).resolves.toEqual({ updatedCount: 1 });
    expect(tx.parcel.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          deliveryStatus: DeliveryStatus.Delivered,
          deliveredAt: expect.any(Date),
        },
      }),
    );
  });
});
