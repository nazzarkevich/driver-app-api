import { ParcelType, Prisma, TariffPricingType } from '@prisma/client';

export function pricingTariff(overrides: Record<string, any> = {}): any {
  return {
    id: 1,
    businessId: 3,
    name: 'Standard',
    isActive: true,
    isDeleted: false,
    parcelType: ParcelType.Regular,
    pricingType: TariffPricingType.PerKg,
    minimumPrice: new Prisma.Decimal(10),
    pricePerKg: new Prisma.Decimal(2),
    weightThreshold: new Prisma.Decimal(5),
    tariffGroupId: 11,
    business: { currency: 'GBP' },
    tariffGroup: {
      id: 11,
      name: 'UK to Ukraine',
      businessId: 3,
      isActive: true,
      isDeleted: false,
      originCountryId: 1,
      destinationCountryId: 2,
    },
    ...overrides,
  };
}

export function matchesPricingWhere(row: any, where: any): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (key === 'OR')
      return (value as any[]).some((part) => matchesPricingWhere(row, part));
    if (value !== null && typeof value === 'object') {
      return row[key] != null && matchesPricingWhere(row[key], value);
    }
    return row[key] === value;
  });
}
