import { Prisma } from '@prisma/client';
import { netCollectedAmount } from '../parcels/payment-totals';
import { DeliveryParcel, DeliveryTotals } from './contracts';

export const deliveryInclude = {
  recipient: { include: { phoneNumber: true } },
  destinationAddress: true,
  novaPostWarehouse: true,
  customerNovaPostAddress: { include: { warehouse: true } },
  selectedPrice: true,
  paymentEntries: { select: { kind: true, amount: true } },
  deliveryList: { select: { id: true, name: true } },
} satisfies Prisma.ParcelInclude;
export type DeliveryRecord = Prisma.ParcelGetPayload<{
  include: typeof deliveryInclude;
}>;
export function staffName(user: {
  firstName?: string;
  lastName?: string;
  email?: string;
}) {
  return (
    [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
    user.email ||
    'Невідомо'
  );
}
export async function projectDeliveryParcels(
  tx: Prisma.TransactionClient,
  records: DeliveryRecord[],
): Promise<DeliveryParcel[]> {
  const groupIds = [
    ...new Set(records.map((record) => record.groupId).filter(Boolean)),
  ] as string[];
  const counts = groupIds.length
    ? await tx.parcel.groupBy({
        by: ['businessId', 'groupId'],
        where: {
          businessId: {
            in: [...new Set(records.map((record) => record.businessId))],
          },
          groupId: { in: groupIds },
          isDeleted: false,
        },
        _count: { id: true },
      })
    : [];
  const sizes = new Map(
    counts.map((count) => [
      `${count.businessId}:${count.groupId}`,
      count._count.id,
    ]),
  );
  return records.map((record) =>
    projectParcel(
      record,
      record.groupId
        ? (sizes.get(`${record.businessId}:${record.groupId}`) ?? 1)
        : 1,
    ),
  );
}

export function projectParcel(
  parcel: DeliveryRecord,
  groupSize = 1,
): DeliveryParcel {
  const snapshot = parcel.destinationSnapshot as Record<string, string> | null;
  const nova =
    (snapshot?.type ?? parcel.destinationType) === 'NovaPostWarehouse';
  const destination =
    snapshot ??
    (nova
      ? (parcel.novaPostWarehouse ?? parcel.customerNovaPostAddress?.warehouse)
      : parcel.destinationAddress);
  const address = destination as Record<string, any> | null;
  const lines = nova
    ? [
        address?.cityName,
        address?.warehouseName ?? address?.name,
        address?.warehouseNumber ? `№${address.warehouseNumber}` : null,
        address?.shortAddress,
      ]
    : [
        address?.city ?? address?.village,
        address?.line1 ?? address?.street,
        address?.building,
        address?.flat,
        address?.line2,
        address?.line3,
        address?.postcode,
      ];
  const currency =
    parcel.paymentCurrency || parcel.selectedPrice?.currency || null;
  const due =
    parcel.paymentReconciliationState === 'Reconciled' && currency
      ? Prisma.Decimal.max(
          new Prisma.Decimal(parcel.price).minus(
            netCollectedAmount(parcel.paymentEntries),
          ),
          0,
        ).toFixed(2)
      : null;
  const phone = parcel.recipient.phoneNumber;
  return {
    id: parcel.id,
    groupSize,
    trackingNumber: parcel.trackingNumber,
    parcelType: parcel.parcelType,
    recipientName: staffName(parcel.recipient),
    recipientPhone:
      parcel.recipientPhoneNumber ||
      (phone ? `${phone.countryCode}${phone.number}` : null),
    address: lines.filter(Boolean).join(', ') || 'Невідомо',
    postcode:
      !nova && typeof address?.postcode === 'string'
        ? address.postcode.trim() || null
        : null,
    region: address?.region ?? address?.county ?? null,
    places: 1,
    weightKg: parcel.weight === null ? null : Number(parcel.weight),
    outstandingAmount: due,
    currency,
    paymentStatus: parcel.paymentStatus,
    listId: parcel.deliveryListId,
    listName: parcel.deliveryList?.name ?? null,
    membershipVersion: parcel.deliveryListMembershipVersion,
  };
}
export function deliveryTotals(parcels: DeliveryParcel[]): DeliveryTotals {
  const amounts = new Map<string, Prisma.Decimal>();
  let unknown = false;
  for (const parcel of parcels) {
    if (parcel.outstandingAmount === null || !parcel.currency) {
      unknown = true;
      continue;
    }
    amounts.set(
      parcel.currency,
      (amounts.get(parcel.currency) ?? new Prisma.Decimal(0)).plus(
        parcel.outstandingAmount,
      ),
    );
  }
  return {
    parcelCount: parcels.length,
    places: parcels.length,
    weightKg: parcels.some((p) => p.weightKg === null)
      ? null
      : Number(
          parcels.reduce((n, p) => n.plus(p.weightKg), new Prisma.Decimal(0)),
        ),
    outstanding: [...amounts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) })),
    hasUnknownBalance: unknown,
  };
}
