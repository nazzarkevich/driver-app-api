import { Prisma } from '@prisma/client';
import { financialSql, periodSql, reportBase, utc } from './report-sql';
/** Read-only fixtures shadow the real tables within a SELECT, including native enum/decimal types. */
export function financialRegressionQuery() {
  const start = new Date('2026-11-30T22:00:00Z');
  const end = new Date('2026-12-08T12:00:00Z');
  const parcel = (id: number, price: number, extra: object = {}) => ({
    id,
    businessId: 3,
    isDeleted: false,
    isArchived: false,
    createdAt: '2026-12-02T10:00:00',
    price,
    weight: 1,
    parcelType: 'Regular',
    deliveryStatus: 'Delivered',
    isLost: false,
    isDamaged: false,
    paymentCurrency: 'GBP',
    paymentReconciliationState: 'Reconciled',
    originSnapshot: { countryIsoCode: 'UA' },
    destinationSnapshot: { countryIsoCode: 'GB' },
    ...extra,
  });
  const payment = (
    id: number,
    parcelId: number,
    amount: number,
    extra: object = {},
  ) => ({
    id,
    businessId: 3,
    parcelId,
    amount,
    currency: 'GBP',
    method: 'Cash',
    kind: 'Collection',
    ...extra,
  });
  const tables = Prisma.sql`
 "Parcel" AS (SELECT * FROM jsonb_populate_recordset(NULL::public."Parcel",${JSON.stringify(
   [
     parcel(1, 100),
     parcel(2, 80, { deliveryStatus: 'Cancelled' }),
     parcel(3, 50, { paymentReconciliationState: 'RequiresReconciliation' }),
     parcel(4, 25, { paymentCurrency: 'USD', isArchived: true }),
     parcel(5, 900, { businessId: 4 }),
     parcel(6, 900, { isDeleted: true }),
     parcel(7, 900, { createdAt: '2026-11-30T21:59:59' }),
     parcel(8, 900, { createdAt: '2026-12-08T12:00:00' }),
     parcel(9, 40, { paymentCurrency: null }),
     parcel(10, 20, { parcelType: 'Money', parcelMoneyAmount: 1000 }),
     parcel(11, 10),
   ],
 )}::jsonb)),
 "ParcelPaymentEntry" AS (SELECT * FROM jsonb_populate_recordset(NULL::public."ParcelPaymentEntry",${JSON.stringify(
   [
     payment(1, 1, 120),
     payment(2, 2, 50, { method: 'BankTransfer' }),
     payment(3, 2, 20, { kind: 'Reversal', method: null, reversesEntryId: 2 }),
     payment(4, 3, 20, { currency: 'EUR' }),
     payment(5, 4, 25, {
       currency: 'USD',
       kind: 'LegacyOpeningBalance',
       method: null,
     }),
     payment(6, 5, 900),
     payment(7, 6, 900),
     payment(8, 7, 900),
     payment(9, 8, 900),
     payment(10, 10, 20),
     payment(11, 11, 5, { kind: 'Reversal', method: null }),
   ],
 )}::jsonb))`;
  const base = reportBase(
    3,
    Prisma.sql`p."createdAt" >= ${utc(start)} AND p."createdAt" < ${utc(end)}`,
  );
  return financialSql(
    Prisma.sql`${tables},${base}`,
    periodSql('current', start, end),
  );
}
export const financialRegressionExpected = [
  {
    currency: 'EUR',
    chargedAmount: '0.00',
    receivedAmount: '20.00',
    parcelCount: 0,
  },
  {
    currency: 'GBP',
    chargedAmount: '260.00',
    receivedAmount: '165.00',
    reconciledReceivedAmount: '150.00',
    outstandingAmount: '50.00',
    creditAmount: '20.00',
    exceptionChargedAmount: '80.00',
    exceptionReceivedAmount: '30.00',
    exceptionOutstandingAmount: '50.00',
    cashAmount: '140.00',
    bankAmount: '30.00',
    unassignedAmount: '-5.00',
    incompleteCount: 2,
    parcelCount: 5,
  },
  {
    currency: 'USD',
    chargedAmount: '25.00',
    receivedAmount: '25.00',
    unassignedAmount: '25.00',
    unassignedEntryCount: 1,
    parcelCount: 1,
  },
];
