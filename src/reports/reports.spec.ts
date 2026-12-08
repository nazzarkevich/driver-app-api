import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { zeroFinancial } from './report-sql';
import { UserRequestType } from 'src/users/decorators/current-user.decorator';
const user = {
  id: 7,
  businessId: 3,
  type: 'Manager',
  isAdmin: true,
  isSuperAdmin: false,
} as UserRequestType;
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
    journey: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn(),
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    $transaction: jest.fn((fn) => fn(tx)),
  };
  return { tx, prisma, service: new ReportsService(prisma as any) };
}
describe('monthly reports access', () => {
  const reports = { monthly: jest.fn(), journeys: jest.fn() };
  const controller = new ReportsController(reports as any);
  beforeEach(() => jest.clearAllMocks());
  it('scopes a business admin to their business and rejects cross-business reads', () => {
    controller.monthly(user, '3', '2026-12');
    expect(reports.monthly).toHaveBeenCalledWith(3, '2026-12');
    expect(() => controller.monthly(user, '4', '2026-12')).toThrow(
      'Cannot access another business',
    );
  });
  it('permits admin flags and a super admin selected business', () => {
    controller.monthly({ ...user, type: 'Customer', isAdmin: true });
    controller.journeys({ ...user, isSuperAdmin: true }, '4', '2026-12', '2');
    expect(reports.journeys).toHaveBeenCalledWith(4, '2026-12', 2);
  });
  it.each(['0', '-1', '1.5', '1e3', '9007199254740992'])(
    'rejects invalid page %s',
    (page) => {
      expect(() =>
        controller.journeys(user, undefined, '2026-12', page),
      ).toThrow('Invalid pagination');
    },
  );
});
describe('monthly report response assembly', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-08T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());
  it('includes a zero row for every currency in current, comparison and all year-to-date history months', async () => {
    const { tx, service } = setup();
    tx.$queryRaw
      .mockResolvedValueOnce([period])
      .mockResolvedValueOnce([
        { ...zeroFinancial('USD'), period: 'previous', chargedAmount: '25.00' },
      ])
      .mockResolvedValueOnce([
        { period: 'current', parcelCount: 0 },
        { period: 'previous', parcelCount: 1 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const result = await service.monthly(3, '2026-12');
    expect(result.current.financials.map((f) => f.currency)).toEqual([
      'GBP',
      'USD',
    ]);
    expect(result.previous.financials[1].chargedAmount).toBe('25.00');
    expect(result.history.map((h) => h.month)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    expect(
      result.history.every((h) =>
        h.financials.every((f) => f.chargedAmount === '0.00'),
      ),
    ).toBe(true);
  });
  it.each(['2026-01', '2026-11', '2026-12'])(
    'keeps January through the current month when selecting %s',
    async (selected) => {
      const { tx, service } = setup();
      tx.$queryRaw.mockResolvedValueOnce([period]).mockResolvedValue([]);
      const result = await service.monthly(3, selected);
      expect(result.history).toHaveLength(12);
      expect(result.history[0].month).toBe('2026-01');
      expect(result.history[11].month).toBe('2026-12');
    },
  );
  it('shows only elapsed months of the current year, and a complete historical year', async () => {
    jest.setSystemTime(new Date('2026-03-08T12:00:00Z'));
    const { tx, service } = setup();
    tx.$queryRaw.mockResolvedValueOnce([period]).mockResolvedValue([]);
    expect(
      (await service.monthly(3, '2026-01')).history.map((row) => row.month),
    ).toEqual(['2026-01', '2026-02', '2026-03']);
    tx.$queryRaw.mockResolvedValueOnce([period]);
    const previous = await service.monthly(3, '2025-11');
    expect(previous.history).toHaveLength(12);
    expect(previous.history[11].month).toBe('2025-12');
  });
  it('clamps empty journey pages and returns full-list zero totals', async () => {
    const { tx, service } = setup();
    tx.$queryRaw
      .mockResolvedValueOnce([period])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 0,
          parcelCount: 0,
          totalWeightKg: 0,
          unknownCurrencyCount: 0,
          incompleteCount: 0,
        },
      ])
      .mockResolvedValueOnce([]);
    const result = await service.journeys(3, '2026-12', 99);
    expect(result).toMatchObject({
      currentPage: 1,
      totalCount: 0,
      isFirstPage: true,
      isLastPage: true,
      totals: { journeyCount: 0, parcelCount: 0, totalWeightKg: 0 },
      items: [],
    });
  });
  it('rejects future and malformed month inputs', async () => {
    const { service, prisma } = setup();
    await expect(service.monthly(3, '2027-01')).rejects.toThrow(
      'Invalid reporting month',
    );
    await expect(service.monthly(3, '2026-13')).rejects.toThrow(
      'Invalid reporting month',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
