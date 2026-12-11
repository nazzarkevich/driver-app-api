import { Prisma } from '@prisma/client';

const address = { select: { city: true, village: true } } as const;
const warehouse = { select: { cityName: true } } as const;
export const recentParcelSelect = {
  id: true,
  businessId: true,
  trackingNumber: true,
  createdAt: true,
  parcelType: true,
  deliveryStatus: true,
  isDamaged: true,
  isLost: true,
  paymentStatus: true,
  price: true,
  weight: true,
  paymentCurrency: true,
  recipient: { select: { firstName: true, lastName: true } },
  originSnapshot: true,
  destinationSnapshot: true,
  originAddress: address,
  destinationAddress: address,
  originNovaPostWarehouse: warehouse,
  novaPostWarehouse: warehouse,
  selectedPrice: { select: { currency: true } },
} satisfies Prisma.ParcelSelect;

type RecentParcel = Prisma.ParcelGetPayload<{
  select: typeof recentParcelSelect;
}>;
function snapshotLocation(snapshot: Prisma.JsonValue | null, type: string) {
  return snapshot &&
    typeof snapshot === 'object' &&
    !Array.isArray(snapshot) &&
    snapshot.type === type
    ? snapshot
    : null;
}
export function recentParcelRow(row: RecentParcel) {
  const { originSnapshot, destinationSnapshot, selectedPrice, ...parcel } = row;
  return {
    ...parcel,
    price: Number(row.price),
    weight: Number(row.weight),
    paymentCurrency: row.paymentCurrency ?? selectedPrice?.currency ?? null,
    originAddress:
      snapshotLocation(originSnapshot, 'CustomerAddress') ?? row.originAddress,
    destinationAddress:
      snapshotLocation(destinationSnapshot, 'CustomerAddress') ??
      row.destinationAddress,
    originNovaPostWarehouse:
      snapshotLocation(originSnapshot, 'NovaPostWarehouse') ??
      row.originNovaPostWarehouse,
    novaPostWarehouse:
      snapshotLocation(destinationSnapshot, 'NovaPostWarehouse') ??
      row.novaPostWarehouse,
  };
}
