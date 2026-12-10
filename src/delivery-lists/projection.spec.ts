import { Prisma } from '@prisma/client';
import {
  deliveryTotals,
  projectParcel,
  projectDeliveryParcels,
} from './projection';
const record = {
  id: 1,
  trackingNumber: 'UK-1',
  parcelType: 'Document',
  recipient: {
    firstName: 'Ірина',
    lastName: 'Ткачук',
    phoneNumber: { countryCode: '+380', number: '123456789' },
  },
  recipientPhoneNumber: '+380999999999',
  destinationType: 'CustomerAddress',
  destinationSnapshot: {
    type: 'CustomerAddress',
    city: 'Львів',
    street: 'Зелена',
    building: '5',
    region: 'Львівська',
  },
  destinationAddress: { city: 'Changed' },
  price: new Prisma.Decimal(100),
  paymentEntries: [
    { kind: 'Collection', amount: new Prisma.Decimal(60) },
    { kind: 'Reversal', amount: new Prisma.Decimal(10) },
  ],
  paymentReconciliationState: 'Reconciled',
  paymentCurrency: 'UAH',
  paymentStatus: 'PartiallyPaid',
  weight: new Prisma.Decimal('2.125'),
  deliveryListId: null,
  deliveryListMembershipVersion: 'v1',
  groupSize: 3,
};
describe('delivery projection and financial totals', () => {
  it('uses immutable address/phone and net payment reversals without multiplying group sizes', () => {
    const parcel = projectParcel(record as any, 3);
    expect(parcel.groupSize).toBe(3);
    expect(parcel.parcelType).toBe('Document');
    expect(parcel.address).toBe('Львів, Зелена, 5');
    expect(parcel.recipientPhone).toBe('+380999999999');
    expect(parcel.outstandingAmount).toBe('50.00');
    expect(parcel.places).toBe(1);
    expect(deliveryTotals([parcel, { ...parcel, id: 2 }])).toEqual({
      parcelCount: 2,
      places: 2,
      weightKg: 4.25,
      outstanding: [{ currency: 'UAH', amount: '100.00' }],
      hasUnknownBalance: false,
    });
  });
  it('separates currencies, preserves unknown balances and clamps overpayments', () => {
    const original = projectParcel(record as any);
    expect(
      projectParcel({ ...record, price: 10 } as any).outstandingAmount,
    ).toBe('0.00');
    const unknown = projectParcel({
      ...record,
      paymentReconciliationState: 'RequiresReconciliation',
    } as any);
    expect(unknown.outstandingAmount).toBeNull();
    const totals = deliveryTotals([
      original,
      { ...original, currency: 'GBP', outstandingAmount: '2.00' },
      unknown,
    ]);
    expect(totals.outstanding).toEqual([
      { currency: 'GBP', amount: '2.00' },
      { currency: 'UAH', amount: '50.00' },
    ]);
    expect(totals.hasUnknownBalance).toBe(true);
  });
  it('preserves snapshot postcodes, falls back only for legacy addresses, and excludes warehouse destinations', () => {
    const snapshot = { ...record.destinationSnapshot, postcode: ' SW1A 1AA ' };
    expect(
      projectParcel({
        ...record,
        destinationSnapshot: snapshot,
        destinationAddress: { postcode: 'CHANGED' },
      } as any).postcode,
    ).toBe('SW1A 1AA');
    expect(
      projectParcel({
        ...record,
        destinationSnapshot: null,
        destinationAddress: { postcode: 'NW1 6XE' },
      } as any).postcode,
    ).toBe('NW1 6XE');
    expect(
      projectParcel({
        ...record,
        destinationSnapshot: { ...record.destinationSnapshot, postcode: '' },
      } as any).postcode,
    ).toBeNull();
    expect(
      projectParcel({
        ...record,
        destinationSnapshot: { type: 'NovaPostWarehouse', postcode: '79000' },
      } as any).postcode,
    ).toBeNull();
  });
});

describe('delivery connected parcel counts', () => {
  it('counts live related parcels company-wide even when only one group member is on the requested page/list', async () => {
    const groupBy = jest.fn().mockResolvedValue([
      { businessId: 3, groupId: 'group-1', _count: { id: 4 } },
      { businessId: 8, groupId: 'group-1', _count: { id: 2 } },
    ]);
    const tx = { parcel: { groupBy } } as any;
    const projected = await projectDeliveryParcels(tx, [
      { ...record, businessId: 3, groupId: 'group-1' },
      { ...record, id: 2, businessId: 8, groupId: 'group-1' },
      { ...record, id: 3, businessId: 3, groupId: null },
    ] as any);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(groupBy).toHaveBeenCalledWith({
      by: ['businessId', 'groupId'],
      where: {
        businessId: { in: [3, 8] },
        groupId: { in: ['group-1'] },
        isDeleted: false,
      },
      _count: { id: true },
    });
    expect(projected.map((parcel) => parcel.groupSize)).toEqual([4, 2, 1]);
    expect(projected.map((parcel) => parcel.places)).toEqual([1, 1, 1]);
    expect(deliveryTotals(projected).places).toBe(3);
  });
  it('avoids querying groups for standalone parcels or empty pages', async () => {
    const groupBy = jest.fn();
    const tx = { parcel: { groupBy } } as any;
    expect(await projectDeliveryParcels(tx, [])).toEqual([]);
    const projected = await projectDeliveryParcels(tx, [
      { ...record, groupId: null },
    ] as any);
    expect(projected[0].groupSize).toBe(1);
    expect(groupBy).not.toHaveBeenCalled();
  });
});
