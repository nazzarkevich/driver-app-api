import { BadRequestException } from '@nestjs/common';
import { ParcelType, Prisma, TariffPricingType } from '@prisma/client';
import { TariffsService } from './tariffs.service';
import { matchesPricingWhere, pricingTariff } from './pricing.fixture';
import { staffActor } from '../test/staff-actor';

describe('parcel tariff calculations', () => {
  const service = new TariffsService({} as any);

  it.each([
    [
      'fixed price at minimum weight',
      { pricingType: TariffPricingType.Fixed },
      0.001,
      10,
    ],
    [
      'fixed price independent of weight',
      { pricingType: TariffPricingType.Fixed },
      200,
      10,
    ],
    [
      'free fixed service',
      { pricingType: TariffPricingType.Fixed, minimumPrice: 0 },
      25,
      0,
    ],
    ['below threshold', {}, 4.999, 10],
    ['exact threshold', {}, 5, 10],
    ['above threshold, rounded to cents', {}, 5.005, 10.01],
    [
      'rate applies to the whole weight above threshold',
      { weightThreshold: 10 },
      10.5,
      21,
    ],
    ['threshold includes its boundary', { weightThreshold: 10 }, 10, 10],
    ['minimum applies with no threshold', { weightThreshold: null }, 1, 10],
    [
      'weight dominates minimum with no threshold',
      { weightThreshold: null },
      8,
      16,
    ],
    [
      'rounds half a penny up',
      { minimumPrice: 0, pricePerKg: 1, weightThreshold: null },
      1.005,
      1.01,
    ],
    [
      'avoids binary floating point rounding errors',
      { minimumPrice: 0, pricePerKg: 1, weightThreshold: null },
      2.675,
      2.68,
    ],
    [
      'small fractional rate and weight',
      { minimumPrice: 0, pricePerKg: 0.1, weightThreshold: null },
      0.15,
      0.02,
    ],
    [
      'sub-penny charge rounds to zero',
      { minimumPrice: 0, pricePerKg: 0.01, weightThreshold: null },
      0.001,
      0,
    ],
    [
      'largest fixed database amount stays exact',
      { pricingType: TariffPricingType.Fixed, minimumPrice: '99999999.99' },
      1,
      99999999.99,
    ],
  ])('%s', (_label, overrides, weight, expected) => {
    expect(
      service.calculateTariffAmount(
        pricingTariff(overrides as any),
        weight as number,
      ),
    ).toBe(expected);
  });

  it.each([0, -0.001, NaN, Infinity, -Infinity])(
    'rejects invalid weight %s',
    (weight) => {
      expect(() =>
        service.calculateTariffAmount(pricingTariff(), weight),
      ).toThrow(BadRequestException);
    },
  );

  it.each([null, 0, -1])(
    'rejects a missing or invalid per-kg rate %s',
    (pricePerKg) => {
      expect(() =>
        service.calculateTariffAmount(pricingTariff({ pricePerKg }), 1),
      ).toThrow(BadRequestException);
    },
  );

  it('accepts Prisma decimal values without changing shared tariff data', () => {
    const tariff = pricingTariff({
      minimumPrice: new Prisma.Decimal('1.01'),
      pricePerKg: new Prisma.Decimal('2.05'),
      weightThreshold: null,
    });
    expect(service.calculateTariffAmount(tariff, 3.125)).toBe(6.41);
    expect(tariff.minimumPrice.toString()).toBe('1.01');
    expect(tariff.pricePerKg.toString()).toBe('2.05');
  });
});

describe('eligible price quotes and tariff selection', () => {
  function setup(tariffs = [pricingTariff()]) {
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({ id: 3, isActive: true }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ currency: 'GBP' }),
      },
      tariff: {
        findMany: jest.fn(async ({ where }) =>
          tariffs.filter((row) => matchesPricingWhere(row, where)),
        ),
        findFirst: jest.fn(
          async ({ where }) =>
            tariffs.find((row) => matchesPricingWhere(row, where)) ?? null,
        ),
      },
    };
    return { prisma, service: new TariffsService(prisma as any) };
  }
  const input = {
    originCountryId: 1,
    destinationCountryId: 2,
    parcelType: ParcelType.Regular,
    weight: 8,
  };

  it('quotes every eligible tariff, ordered by amount then ID, using the business currency', async () => {
    const { service } = setup([
      pricingTariff({ id: 9 }),
      pricingTariff({
        id: 5,
        parcelType: null,
        pricingType: TariffPricingType.Fixed,
        minimumPrice: 12,
        pricePerKg: null,
      }),
      pricingTariff({
        id: 2,
        pricingType: TariffPricingType.Fixed,
        minimumPrice: 12,
        pricePerKg: null,
      }),
    ]);
    const quote = await service.findPriceOptions(staffActor, input);
    expect(quote.currency).toBe('GBP');
    expect(quote.options[0].pricePerKg).toBeNull();
    expect(
      quote.options.map(({ tariffId, calculatedPrice }) => [
        tariffId,
        calculatedPrice,
      ]),
    ).toEqual([
      [2, 12],
      [5, 12],
      [9, 16],
    ]);
    expect(quote.options[2]).toMatchObject({
      tariffName: 'Standard',
      tariffGroupId: 11,
      minimumPrice: 10,
      pricePerKg: 2,
      pricingType: 'PerKg',
    });
  });

  it.each([
    ['inactive tariff', { isActive: false }],
    ['deleted tariff', { isDeleted: true }],
    ['other business tariff', { businessId: 20 }],
    ['wrong parcel type', { parcelType: ParcelType.Passport }],
    [
      'inactive group',
      { tariffGroup: { ...pricingTariff().tariffGroup, isActive: false } },
    ],
    [
      'deleted group',
      { tariffGroup: { ...pricingTariff().tariffGroup, isDeleted: true } },
    ],
    [
      'other business group',
      { tariffGroup: { ...pricingTariff().tariffGroup, businessId: 20 } },
    ],
    [
      'reverse direction',
      {
        tariffGroup: {
          ...pricingTariff().tariffGroup,
          originCountryId: 2,
          destinationCountryId: 1,
        },
      },
    ],
    ['missing group', { tariffGroup: null }],
  ])('neither quotes nor accepts a selected %s', async (_label, overrides) => {
    const { service } = setup([pricingTariff(overrides)]);
    await expect(service.findPriceOptions(staffActor, input)).resolves.toEqual({
      currency: 'GBP',
      options: [],
    });
    await expect(
      service.findEligibleTariff(staffActor, 1, 1, 2, ParcelType.Regular),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(Object.values(ParcelType))(
    'accepts an all-types tariff for %s',
    async (parcelType) => {
      const { service } = setup([pricingTariff({ parcelType: null })]);
      await expect(
        service.findEligibleTariff(staffActor, 1, 1, 2, parcelType),
      ).resolves.toMatchObject({ id: 1 });
    },
  );

  it('rechecks tariff eligibility using the save transaction rather than the quote connection', async () => {
    const { service, prisma } = setup();
    const transaction = {
      tariff: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    await expect(
      service.findEligibleTariff(
        staffActor,
        1,
        1,
        2,
        ParcelType.Regular,
        transaction as any,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.tariff.findFirst).not.toHaveBeenCalled();
    expect(transaction.tariff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 1, businessId: 3 }),
      }),
    );
  });
});
