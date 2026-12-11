import { Prisma } from '@prisma/client';
import { AuditService } from './audit.service';
import { parcelPricingFixture } from '../parcels/parcel-pricing.fixture';

const createdAt = new Date('2026-12-01T10:00:00Z');
const actor = { id: 7, firstName: 'Олена', lastName: 'Менеджер' };
function setup(details: Record<string, unknown> = {}, initial: any = {}) {
  const log = {
    id: 11,
    userId: 7,
    user: actor,
    createdAt,
    metadata: { eventType: 'ParcelCreated', details },
  };
  const initialPrice = {
    baseAmount: new Prisma.Decimal(16),
    finalAmount: new Prisma.Decimal(12.75),
    currency: 'GBP',
    changeReason: '  Постійний клієнт  ',
    changedByUserId: 7,
    createdAt: new Date(createdAt.getTime() - 1000),
    ...initial,
  };
  const prisma: any = {
    auditLog: {
      findMany: jest.fn().mockResolvedValue([log]),
      count: jest.fn().mockResolvedValue(1),
    },
    parcelPrice: { findFirst: jest.fn().mockResolvedValue(initialPrice) },
  };
  return { service: new AuditService(prisma), prisma, log };
}

describe('manual price comments in parcel history', () => {
  it.each([0, 12.75, 16])(
    'publishes the creation override reason and actor even when the final charge is %s',
    async (priceOverride) => {
      const fixture = parcelPricingFixture();
      const reason = 'Погоджено з клієнтом\nЗнижка на доставку';
      Object.assign(fixture.body.parcels[0], {
        priceOverride,
        priceOverrideReason: `  ${reason}  `,
      });
      await fixture.create();
      const logs = fixture.tx.auditLog.create.mock.calls.map(
        ([{ data }], index) => ({
          ...data,
          id: index + 1,
          createdAt,
          user: actor,
        }),
      );
      const prisma: any = {
        auditLog: {
          findMany: jest.fn().mockResolvedValue(logs),
          count: jest.fn().mockResolvedValue(logs.length),
        },
        parcelPrice: { findFirst: jest.fn() },
      };
      const history = await new AuditService(prisma).getParcelHistory(1, 3);
      expect(
        history.items.find((event) => event.eventType === 'ParcelCreated'),
      ).toMatchObject({
        actor,
        details: {
          previousPrice: '16',
          price: String(priceOverride),
          currency: 'GBP',
          reason,
        },
      });
      expect(prisma.parcelPrice.findFirst).not.toHaveBeenCalled();
    },
  );

  it('recovers a saved legacy creation reason without changing records or pagination', async () => {
    const { service, prisma } = setup({ trackingNumber: 'TEST-1' });
    prisma.auditLog.count.mockResolvedValue(21);
    const result = await service.getParcelHistory(1, 3, 2, 20);
    expect(result).toMatchObject({
      currentPage: 2,
      totalCount: 21,
      pageCount: 2,
    });
    expect(result.items[0]).toMatchObject({
      actor,
      details: {
        trackingNumber: 'TEST-1',
        reason: 'Постійний клієнт',
        previousPrice: '16',
        price: '12.75',
        currency: 'GBP',
      },
    });
    expect(prisma.parcelPrice.findFirst).toHaveBeenCalledWith({
      where: { parcelId: 1, parcel: { businessId: 3 } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: expect.any(Object),
    });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId: 3,
          entityType: 'Parcel',
          entityId: '1',
          method: 'PARCEL_EVENT',
        },
        skip: 20,
        take: 20,
      }),
    );
  });

  it('preserves an event reason instead of replacing it with a snapshot reason', async () => {
    const { service, prisma } = setup({ reason: 'Original event reason' });
    expect((await service.getParcelHistory(1, 3)).items[0].details.reason).toBe(
      'Original event reason',
    );
    expect(prisma.parcelPrice.findFirst).not.toHaveBeenCalled();
  });

  it('keeps legacy history readable if no price snapshot remains', async () => {
    const { service, prisma } = setup();
    prisma.parcelPrice.findFirst.mockResolvedValue(null);
    const result = await service.getParcelHistory(1, 3);
    expect(result.items[0]).toMatchObject({ actor, details: {} });
  });

  it.each([
    ['no saved reason', { changeReason: null }],
    ['blank saved reason', { changeReason: '  ' }],
    ['different actor', { changedByUserId: 8 }],
    [
      'a later repricing snapshot',
      { createdAt: new Date(createdAt.getTime() + 1000) },
    ],
  ])('does not invent a creation comment from %s', async (_label, initial) => {
    const { service } = setup({}, initial);
    expect(
      (await service.getParcelHistory(1, 3)).items[0].details,
    ).not.toHaveProperty('reason');
  });

  it('does not search later snapshots if the first one has no reason', async () => {
    const { service, prisma } = setup({}, { changeReason: null });
    await service.getParcelHistory(1, 3);
    expect(prisma.parcelPrice.findFirst.mock.calls[0][0].where).toEqual({
      parcelId: 1,
      parcel: { businessId: 3 },
    });
  });

  it('does not attribute an unauthored snapshot comment to a system creation event', async () => {
    const { service, log } = setup({}, { changedByUserId: null });
    log.userId = null;
    log.user = null;
    expect(
      (await service.getParcelHistory(1, 3)).items[0].details,
    ).not.toHaveProperty('reason');
  });

  it('does not query price snapshots on pages without a creation event', async () => {
    const { service, prisma, log } = setup({ reason: 'Later correction' });
    log.metadata.eventType = 'ParcelRepriced';
    expect((await service.getParcelHistory(1, 3)).items[0].details.reason).toBe(
      'Later correction',
    );
    expect(prisma.parcelPrice.findFirst).not.toHaveBeenCalled();
  });

  it('keeps each parcel creation reason in its own event', async () => {
    const fixture = parcelPricingFixture();
    Object.assign(fixture.body.parcels[0], {
      priceOverride: 12,
      priceOverrideReason: 'First parcel discount',
    });
    fixture.body.parcels.push({
      ...fixture.body.parcels[0],
      priceOverride: 14,
      priceOverrideReason: 'Second parcel discount',
    });
    await fixture.create();
    const events = fixture.tx.auditLog.create.mock.calls
      .map(([{ data }]) => data)
      .filter((event) => event.metadata.eventType === 'ParcelCreated');
    expect(
      events.map((event) => [event.entityId, event.metadata.details.reason]),
    ).toEqual([
      ['1', 'First parcel discount'],
      ['2', 'Second parcel discount'],
    ]);
  });
});
