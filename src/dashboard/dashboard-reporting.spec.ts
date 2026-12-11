import { Prisma } from '@prisma/client';
import { DashboardReportingService } from './dashboard-reporting.service';
import { reportingMonth, validateReportingMonth } from './reporting-period';
import { paymentAttentionWhere } from 'src/parcels/payment-attention';
const journey = {
  id: 11,
  journeyNumber: 'J-11',
  status: 'Scheduled',
  departureDate: new Date('2026-12-09T10:00:00Z'),
  hasTrailer: false,
  startCountry: { isoCode: 'UA' },
  endCountry: { isoCode: 'GB' },
  vehicle: { make: 'Mercedes', model: 'Sprinter', plateNumber: 'AA1234BB' },
  driverProfiles: [{ id: 5, user: { firstName: 'Ivan', lastName: 'Koval' } }],
};
const period = {
  start: new Date('2026-11-30T22:00:00Z'),
  end: new Date('2026-12-08T12:00:00Z'),
  previousStart: new Date('2026-10-31T22:00:00Z'),
  previousEnd: new Date('2026-11-08T12:00:00Z'),
};
function setup() {
  const tx = {
    business: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ currency: 'GBP' }),
    },
    journey: {
      count: jest.fn().mockResolvedValue(7),
      findMany: jest.fn().mockResolvedValue([journey]),
    },
    parcel: {
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 10 },
        _sum: { weight: '25.500' },
      }),
    },
    customerProfile: { count: jest.fn().mockResolvedValue(3) },
    $queryRaw: jest.fn(),
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    $transaction: jest.fn(async (fn) => fn(tx)),
  };
  return { service: new DashboardReportingService(prisma as any), tx, prisma };
}
describe('compact management reporting', () => {
  it.each(['overview', 'currentJourneys', 'monthly'] as const)(
    'bounds the %s snapshot while preserving database failures',
    async (method) => {
      const { service, prisma } = setup();
      const failure = new Error('Database unavailable');
      prisma.$transaction.mockRejectedValueOnce(failure);
      const request =
        method === 'monthly'
          ? service.monthly(3, '2026-12', new Date('2026-12-08T12:00:00Z'))
          : service[method](3, 1);
      await expect(request).rejects.toBe(failure);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5_000,
        timeout: 30_000,
      });
    },
  );
  it('batches active journey receipts and bounds recent parcels by creation date', async () => {
    const { service, tx } = setup();
    tx.parcel.groupBy
      .mockResolvedValueOnce([
        { paymentStatus: 'NotPaid', _count: { _all: 2 } },
        { paymentStatus: 'PartiallyPaid', _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { journeyId: 11, _count: { _all: 10 }, _sum: { weight: '200' } },
      ]);
    tx.$queryRaw
      .mockResolvedValueOnce([journey])
      .mockResolvedValueOnce([
        { journeyId: 11, currency: 'GBP', amount: '25.25' },
      ]);
    const result = await service.overview(3, 2);
    expect(result.current).toMatchObject({ currentPage: 2, pageCount: 3 });
    expect(tx.journey.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        businessId: 3,
        isDeleted: false,
        isArchived: false,
        status: { in: ['Scheduled', 'InTransit'] },
      },
      take: 3,
      skip: 3,
    });
    expect(tx.parcel.findMany.mock.calls[0][0]).toMatchObject({
      where: { businessId: 3, isDeleted: false },
      take: 5,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(result.attention).toEqual({
      unpaidCount: 2,
      partiallyPaidCount: 1,
      totalCount: 3,
    });
    expect(result.current.items[0]).toMatchObject({
      parcelCount: 10,
      totalWeightKg: 200,
      receiptsByCurrency: [{ currency: 'GBP', amount: '25.25' }],
    });
    expect(result.current.items[0]).not.toHaveProperty('collections');
    expect(result.current.items[0].drivers[0]).not.toHaveProperty('phone');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw.mock.calls[1][0].values).toEqual([3, 3, 11]);
    expect(tx.parcel.groupBy.mock.calls[0][0].where).toEqual({
      businessId: 3,
      ...paymentAttentionWhere(),
    });
  });
  it('paginates current journeys without reading recent parcels or attention counts', async () => {
    const { service, tx } = setup();
    tx.parcel.groupBy.mockResolvedValueOnce([
      { journeyId: 11, _count: { _all: 10 }, _sum: { weight: '200' } },
    ]);
    tx.$queryRaw
      .mockResolvedValueOnce([journey])
      .mockResolvedValueOnce([
        { journeyId: 11, currency: 'GBP', amount: '25.25' },
      ]);
    const result = await service.currentJourneys(3, 2);
    expect(result).toMatchObject({
      currentPage: 2,
      pageCount: 3,
      items: [{ id: 11, parcelCount: 10 }],
    });
    expect(tx.parcel.findMany).not.toHaveBeenCalled();
    expect(tx.parcel.groupBy).toHaveBeenCalledTimes(1);
    expect(tx.parcel.groupBy.mock.calls[0][0].by).toEqual(['journeyId']);
    expect(tx.journey.findMany.mock.calls[0][0]).toMatchObject({
      take: 3,
      skip: 3,
      where: { businessId: 3, isDeleted: false, isArchived: false },
    });
  });
  it('skips journey ledger reads when active journeys are empty', async () => {
    const { service, tx } = setup();
    tx.journey.count.mockResolvedValue(0);
    tx.journey.findMany.mockResolvedValue([]);
    expect((await service.overview(3, 1)).recentParcels).toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.parcel.groupBy).toHaveBeenCalledTimes(1);
  });
  it('returns recent parcels even without active journeys and uses immutable locations', async () => {
    const { service, tx } = setup();
    tx.journey.count.mockResolvedValue(0);
    tx.journey.findMany.mockResolvedValue([]);
    tx.parcel.findMany.mockResolvedValue([
      {
        id: 101,
        businessId: 3,
        trackingNumber: 'P-101',
        createdAt: new Date(),
        parcelType: 'Regular',
        deliveryStatus: 'PickedUp',
        isDamaged: true,
        isLost: false,
        paymentStatus: 'NotPaid',
        price: new Prisma.Decimal('35.50'),
        weight: new Prisma.Decimal('2.500'),
        paymentCurrency: null,
        selectedPrice: { currency: 'GBP' },
        recipient: { firstName: 'James', lastName: 'Smith' },
        originSnapshot: { type: 'CustomerAddress', city: 'Київ' },
        destinationSnapshot: { type: 'NovaPostWarehouse', cityName: 'Львів' },
        originAddress: { city: 'Changed address', village: null },
        destinationAddress: null,
        originNovaPostWarehouse: null,
        novaPostWarehouse: null,
      },
    ]);
    const result = await service.overview(3, 1);
    expect(result.current.items).toEqual([]);
    expect(result.recentParcels).toEqual([
      expect.objectContaining({
        id: 101,
        isDamaged: true,
        isLost: false,
        price: 35.5,
        weight: 2.5,
        paymentCurrency: 'GBP',
        originAddress: expect.objectContaining({ city: 'Київ' }),
        novaPostWarehouse: expect.objectContaining({ cityName: 'Львів' }),
      }),
    ]);
    expect(tx.parcel.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ isDamaged: true, isLost: true }),
      }),
    );
    expect(tx.journey.findMany).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
  it('reports cash and current debt separately, with exact currencies and unknown comparisons', async () => {
    const { service, tx } = setup();
    tx.$queryRaw
      .mockResolvedValueOnce([period])
      .mockResolvedValueOnce([
        { currency: 'GBP', amount: '120.10', previousAmount: '100.00' },
        { currency: 'UAH', amount: '-10.00', previousAmount: '0.00' },
      ])
      .mockResolvedValueOnce([
        {
          startDate: '2026-12-01',
          endDate: '2026-12-06',
          count: 10,
          fromUkCount: 3,
          fromUkraineCount: 6,
        },
      ])
      .mockResolvedValueOnce([{ origin: 'UA', destination: 'GB', count: 8 }])
      .mockResolvedValueOnce([
        { currency: 'GBP', amount: '500.00', incompleteCount: 1 },
      ]);
    const result = await service.monthly(
      3,
      '2026-12',
      new Date('2026-12-08T12:00:00Z'),
    );
    expect(result.financials).toEqual([
      {
        currency: 'GBP',
        receivedAmount: '120.10',
        previousReceivedAmount: '100.00',
        changePercent: 20.1,
        outstandingAmount: '500.00',
      },
      {
        currency: 'UAH',
        receivedAmount: '-10.00',
        previousReceivedAmount: '0.00',
        changePercent: null,
        outstandingAmount: '0.00',
      },
    ]);
    expect(result).toMatchObject({
      month: '2026-12',
      weeks: [
        {
          startDate: '2026-12-01',
          endDate: '2026-12-06',
          count: 10,
          fromUkCount: 3,
          fromUkraineCount: 6,
        },
      ],
      parcelCount: 10,
      totalWeightKg: 25.5,
      newCustomerCount: 3,
      otherDirectionCount: 2,
      incompletePaymentParcelCount: 1,
    });
    expect(tx.customerProfile.count).toHaveBeenCalledWith({
      where: {
        businessId: 3,
        isDeleted: false,
        createdAt: { gte: period.start, lt: period.end },
      },
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(5);
  });
  it('defaults to Kyiv calendar months and rejects future or malformed months', () => {
    expect(reportingMonth(new Date('2026-11-30T22:00:00Z'))).toBe('2026-12');
    const now = new Date('2026-12-08T12:00:00Z');
    expect(validateReportingMonth(undefined, now)).toBe('2026-12');
    for (const input of ['2026-13', '2027-01', '2026-1', "2026-12';DROP"])
      expect(() => validateReportingMonth(input, now)).toThrow();
  });
  it('uses one unpaid predicate for known operational balances', () => {
    expect(paymentAttentionWhere()).toMatchObject({
      isDeleted: false,
      isArchived: false,
      paymentReconciliationState: 'Reconciled',
      paymentStatus: { in: ['NotPaid', 'PartiallyPaid'] },
      deliveryStatus: { notIn: ['Cancelled', 'Returned', 'Lost'] },
    });
  });
});
