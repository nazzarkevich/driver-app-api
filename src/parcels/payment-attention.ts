import {
  DeliveryStatus,
  PaymentReconciliationState,
  PaymentStatus,
  Prisma,
} from '@prisma/client';

// Shared by the management alert and the parcel registry it links to.
export const paymentAttentionWhere = (): Prisma.ParcelWhereInput => ({
  isDeleted: false,
  isArchived: false,
  deliveryStatus: {
    notIn: [
      DeliveryStatus.Cancelled,
      DeliveryStatus.Returned,
      DeliveryStatus.Lost,
    ],
  },
  paymentReconciliationState: PaymentReconciliationState.Reconciled,
  paymentStatus: { in: [PaymentStatus.NotPaid, PaymentStatus.PartiallyPaid] },
});
