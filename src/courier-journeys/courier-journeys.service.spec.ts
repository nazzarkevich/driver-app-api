import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CourierJourneysService } from './courier-journeys.service';

function setup() {
  const rows = [
    { id: 1, courierJourneyId: 12, businessId: 3, isDeleted: false },
    { id: 2, courierJourneyId: 12, businessId: 20, isDeleted: false },
    { id: 3, courierJourneyId: 12, businessId: 3, isDeleted: true },
  ];
  const withPages = jest.fn();
  const paginate = jest.fn(({ where }) => {
    const filtered = rows.filter((row) =>
      Object.entries(where).every(([key, value]) => row[key] === value),
    );
    withPages.mockResolvedValue([
      filtered,
      { currentPage: 2, totalCount: filtered.length },
    ]);
    return { withPages };
  });
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
    },
    courierJourney: {
      findUnique: jest.fn().mockResolvedValue({ id: 12, businessId: 3 }),
    },
    paginated: { parcel: { paginate } },
  };
  return {
    service: new CourierJourneysService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
    ),
    prisma,
    paginate,
    withPages,
  };
}

describe('courier journey parcel business isolation', () => {
  it('returns only undeleted company parcels and preserves server pagination', async () => {
    const { service, withPages } = setup();
    const result = await service.findParcelsByCourierJourneyId(2, 12, 3);
    expect(result.items.map((row) => row.id)).toEqual([1]);
    expect(result.totalCount).toBe(1);
    expect(result.currentPage).toBe(2);
    expect(withPages).toHaveBeenCalledWith({ page: 2 });
  });

  it.each([null, { id: 12, businessId: 20 }])(
    'rejects a missing or other-company journey before querying parcels',
    async (journey) => {
      const { service, prisma, paginate } = setup();
      prisma.courierJourney.findUnique.mockResolvedValue(journey);
      await expect(
        service.findParcelsByCourierJourneyId(1, 12, 3),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(paginate).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, 0, -1, NaN])(
    'rejects missing/invalid business scope %s before any lookup',
    async (businessId) => {
      const { service, prisma, paginate } = setup();
      await expect(
        service.findParcelsByCourierJourneyId(1, 12, businessId),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.business.findUnique).not.toHaveBeenCalled();
      expect(paginate).not.toHaveBeenCalled();
    },
  );

  it('does not disguise a database outage as a missing journey', async () => {
    const { service, paginate } = setup();
    const outage = new Error('database unavailable');
    paginate.mockImplementation(() => {
      throw outage;
    });
    await expect(service.findParcelsByCourierJourneyId(1, 12, 3)).rejects.toBe(
      outage,
    );
  });
});
