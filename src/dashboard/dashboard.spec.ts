import { UserType } from '@prisma/client';
import { DashboardService } from './dashboard.service';
import {
  DashboardController,
  dashboardBusiness,
  dashboardInteger,
} from './dashboard.controller';
import { collectionTotals, pagination } from './dashboard.contracts';
import type { UserRequestType } from 'src/users/decorators/current-user.decorator';

const user = {
  id: 7,
  businessId: 3,
  type: UserType.Manager,
  isAdmin: false,
  isSuperAdmin: false,
} as UserRequestType;
const journey = {
  id: 11,
  journeyNumber: 'J-11',
  status: 'Scheduled',
  departureDate: new Date(),
  hasTrailer: false,
  startCountry: { isoCode: 'UA' },
  endCountry: { isoCode: 'GB' },
  vehicle: { make: 'Mercedes', model: 'Sprinter', plateNumber: 'AA1234BB' },
  driverProfiles: [{ id: 5 }, { id: 6 }],
};
const groups = [
  { journeyId: 11, driverId: 5, bucket: 'driver', count: 4, weight: '20.500' },
  { journeyId: 11, driverId: 8, bucket: 'driver', count: 2, weight: '10.250' },
  {
    journeyId: 11,
    driverId: null,
    bucket: 'courier',
    count: 1,
    weight: '5.000',
  },
  {
    journeyId: 11,
    driverId: null,
    bucket: 'unknown',
    count: 1,
    weight: '3.000',
  },
  {
    journeyId: 11,
    driverId: 5,
    bucket: 'incomplete',
    count: 1,
    weight: '1.000',
  },
  {
    journeyId: 11,
    driverId: null,
    bucket: 'uncollected',
    count: 1,
    weight: '2.000',
  },
];
function setup() {
  const tx = {
    journey: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn().mockResolvedValue([journey]),
      findFirst: jest.fn().mockResolvedValue(journey),
    },
    customerProfile: { count: jest.fn().mockResolvedValue(12) },
    driverProfile: {
      findMany: jest.fn().mockResolvedValue(
        [5, 6, 8].map((id) => ({
          id,
          isDeleted: false,
          user: {
            firstName: `Driver ${id}`,
            lastName: 'Test',
            phoneNumber: null,
          },
        })),
      ),
    },
    $queryRaw: jest.fn().mockResolvedValue(groups),
  };
  const prisma = {
    ...tx,
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    $transaction: jest.fn(async (fn) => fn(tx)),
  };
  return { service: new DashboardService(prisma as any), tx, prisma };
}

describe('management dashboard', () => {
  it('applies management permissions and business scope before current journey pagination', () => {
    const reporting = { currentJourneys: jest.fn() };
    const controller = new DashboardController({} as never, reporting as never);
    controller.currentJourneys(user, '3', '2');
    expect(reporting.currentJourneys).toHaveBeenCalledWith(3, 2);
    reporting.currentJourneys.mockClear();
    expect(() =>
      controller.currentJourneys(
        { ...user, type: UserType.Customer },
        '3',
        '2',
      ),
    ).toThrow();
    expect(() => controller.currentJourneys(user, '4', '2')).toThrow();
    expect(() => controller.currentJourneys(user, '3', '0')).toThrow();
    expect(reporting.currentJourneys).not.toHaveBeenCalled();
  });
  it('limits access to management and validates business overrides', () => {
    expect(dashboardBusiness(user)).toBe(3);
    expect(() => dashboardBusiness(user, '4')).toThrow();
    expect(() =>
      dashboardBusiness({ ...user, type: UserType.InternationalDriver }),
    ).toThrow();
    expect(dashboardBusiness({ ...user, isSuperAdmin: true }, '4')).toBe(4);
    expect(() =>
      dashboardBusiness({ ...user, isSuperAdmin: true }, '-1'),
    ).toThrow();
  });
  it.each(['0', '-1', '26', '1.5', '100000000000000000000'])(
    'rejects invalid pagination %s',
    (value) => {
      expect(() => dashboardInteger(value, 12, 25)).toThrow();
    },
  );
  it('clamps stale pages and handles an empty registry', () => {
    expect(pagination(13, 99, 12).currentPage).toBe(2);
    expect(pagination(0, 1, 12)).toMatchObject({
      currentPage: 1,
      pageCount: 0,
      isFirstPage: true,
      isLastPage: true,
    });
  });
  it('aggregates only page IDs, includes zero and former drivers, and reconciles totals', async () => {
    const { service, tx } = setup();
    const result = await service.journeys(3, 'current', 1, 12);
    expect(tx.journey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId: 3,
          isDeleted: false,
          isArchived: false,
          status: { in: ['Scheduled', 'InTransit'] },
        },
        take: 12,
      }),
    );
    const item = result.items[0];
    expect(item).toMatchObject({
      parcelCount: 10,
      totalWeightKg: 41.75,
      collections: {
        driverCollectedCount: 6,
        courierCollectedCount: 1,
        unknownCollectedCount: 1,
        incompletePickupCount: 1,
        uncollectedCount: 1,
      },
    });
    expect(item.drivers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 5,
          assigned: true,
          collectedParcelCount: 4,
        }),
        expect.objectContaining({
          id: 6,
          assigned: true,
          collectedParcelCount: 0,
        }),
        expect.objectContaining({
          id: 8,
          assigned: false,
          collectedParcelCount: 2,
        }),
      ]),
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.calls[0][0].values).toEqual([3, 11]);
    expect(tx.driverProfile.findMany).toHaveBeenCalledTimes(1);
  });
  it('does not issue aggregation queries for an empty journey page', async () => {
    const { service, tx } = setup();
    tx.journey.count.mockResolvedValue(0);
    tx.journey.findMany.mockResolvedValue([]);
    expect((await service.journeys(3, 'completed', 1, 5)).items).toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
  it('keeps query count constant with additional journeys', async () => {
    const { service, tx } = setup();
    tx.journey.findMany.mockResolvedValue([journey, { ...journey, id: 12 }]);
    await service.journeys(3, 'current', 1, 12);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.driverProfile.findMany).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.calls[0][0].values).toEqual([3, 11, 12]);
  });
  it('uses server-computed Kyiv boundaries and excludes deleted customers', async () => {
    const { service, tx } = setup();
    const now = new Date('2026-12-07T10:00:00Z');
    const start = new Date('2026-11-30T22:00:00Z');
    tx.$queryRaw.mockResolvedValue([{ start }]);
    expect(await service.summary(3, now)).toMatchObject({
      recentCustomerCount: 12,
      windowStart: start,
      windowEnd: now,
      timezone: 'Europe/Kyiv',
    });
    expect(tx.customerProfile.count).toHaveBeenCalledWith({
      where: {
        businessId: 3,
        isDeleted: false,
        createdAt: { gte: start, lte: now },
      },
    });
    expect(tx.$queryRaw.mock.calls[0][0].sql).toContain(
      "AT TIME ZONE 'Europe/Kyiv'",
    );
  });
  it('returns Thursday and Friday separately with full-journey totals', async () => {
    const { service, tx } = setup();
    tx.$queryRaw
      .mockResolvedValueOnce(groups)
      .mockResolvedValueOnce([{ count: 2 }])
      .mockResolvedValueOnce([
        { date: '2026-12-04', driverId: 5, bucket: 'driver', count: 3 },
        { date: '2026-12-03', driverId: 5, bucket: 'driver', count: 1 },
        { date: '2026-12-03', driverId: 8, bucket: 'driver', count: 2 },
        { date: '2026-12-03', driverId: null, bucket: 'courier', count: 1 },
      ]);
    const data = await service.collections(3, 11, 1, 7);
    expect(data.totals.driverCollectedCount).toBe(6);
    expect(data.items).toMatchObject([
      { date: '2026-12-04', driverCollectedCount: 3 },
      { date: '2026-12-03', driverCollectedCount: 3, otherCollectedCount: 1 },
    ]);
    expect(data.items[0].drivers).toContainEqual({
      driverProfileId: 6,
      collectedParcelCount: 0,
    });
  });
  it('does not read parcel aggregates for an inaccessible journey', async () => {
    const { service, tx } = setup();
    tx.journey.findFirst.mockResolvedValue(null);
    await expect(service.collections(4, 11, 1, 7)).rejects.toThrow(
      'Journey not found',
    );
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
  it('exposes missing pickup dates without attributing unrecorded collections', () => {
    expect(collectionTotals(groups as any)).toMatchObject({
      incompletePickupCount: 1,
      uncollectedCount: 1,
      driverCollectedCount: 6,
    });
  });
});
