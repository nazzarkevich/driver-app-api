import { Prisma } from '@prisma/client';
import { netParcelPaidSql } from 'src/parcels/payment-totals';

// Prisma DateTime columns are UTC timestamp without time zone.
export const utc = (date: Date) =>
  Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;
export function reportBase(businessId: number, filter: Prisma.Sql) {
  return Prisma.sql`
    eligible AS (
      SELECT p.id, p."createdAt", p."journeyId", p.price, p.weight, p."parcelType", p."deliveryStatus", p."isLost", p."isDamaged", p."pickedUpAt", p."deliveredAt", p."paymentCurrency", p."paymentReconciliationState", COALESCE(p."paymentCurrency", price.currency) AS currency,
        COALESCE(p."originSnapshot"->>'countryIsoCode', CASE WHEN p."originType" = 'NovaPostWarehouse' THEN 'UA' END, poc."isoCode", oc."isoCode") AS origin,
        COALESCE(p."destinationSnapshot"->>'countryIsoCode', CASE WHEN p."destinationType" = 'NovaPostWarehouse' THEN 'UA' END, pdc."isoCode", dc."isoCode") AS destination
      FROM "Parcel" p LEFT JOIN "ParcelPrice" price ON price.id = p."selectedPriceId" AND price."parcelId" = p.id
      LEFT JOIN "Country" poc ON poc.id = price."originCountryId"
      LEFT JOIN "Country" pdc ON pdc.id = price."destinationCountryId"
      LEFT JOIN "Address" oa ON oa.id = p."originAddressId" LEFT JOIN "Country" oc ON oc.id = oa."countryId"
      LEFT JOIN "Address" da ON da.id = p."destinationAddressId" LEFT JOIN "Country" dc ON dc.id = da."countryId"
      WHERE p."businessId" = ${businessId} AND NOT p."isDeleted" AND ${filter}
    ), entries AS (
      SELECT e."parcelId", e.currency,
        ${netParcelPaidSql()} AS amount,
        CASE WHEN e.kind = 'Reversal' THEN original.method ELSE e.method END AS method
      FROM "ParcelPaymentEntry" e JOIN eligible p ON p.id = e."parcelId"
      LEFT JOIN "ParcelPaymentEntry" original ON original.id = e."reversesEntryId" AND original."businessId" = ${businessId} AND original."parcelId" = e."parcelId"
      WHERE e."businessId" = ${businessId}
    ), ledger AS (
      SELECT e."parcelId", SUM(e.amount) AS paid, BOOL_AND(e.currency = p."paymentCurrency") AS matching
      FROM entries e JOIN eligible p ON p.id = e."parcelId" GROUP BY e."parcelId"
    ), base AS (
      SELECT p.*, COALESCE(l.paid, 0) AS paid,
        (p."paymentReconciliationState" = 'Reconciled' AND p."paymentCurrency" IS NOT NULL AND COALESCE(l.matching, true) AND COALESCE(l.paid, 0) >= 0) AS valid,
        (p."deliveryStatus" IN ('Cancelled', 'Returned', 'Lost') OR p."isLost") AS exception
      FROM eligible p LEFT JOIN ledger l ON l."parcelId" = p.id
    )`;
}
export interface FinancialRow {
  period: string;
  currency: string;
  chargedAmount: string;
  reconciledReceivedAmount: string;
  receivedAmount: string;
  outstandingAmount: string;
  creditAmount: string;
  exceptionChargedAmount: string;
  exceptionReceivedAmount: string;
  exceptionOutstandingAmount: string;
  cashAmount: string;
  bankAmount: string;
  unassignedAmount: string;
  parcelCount: number;
  incompleteCount: number;
  unassignedEntryCount: number;
}
export function financialSql(
  base: Prisma.Sql,
  periods: Prisma.Sql,
  group = Prisma.sql`w.key`,
) {
  return Prisma.sql`WITH ${base}, periods AS (${periods}), amounts AS (
    SELECT ${group} AS period, p.currency, p.price AS charged, 0::numeric AS received,
      CASE WHEN valid THEN GREATEST(price - paid, 0) ELSE 0 END AS outstanding,
      CASE WHEN valid THEN GREATEST(paid - price, 0) ELSE 0 END AS credit,
      CASE WHEN exception THEN price ELSE 0 END AS "exceptionCharged",
      0::numeric AS "exceptionReceived",
      CASE WHEN valid AND exception THEN GREATEST(price - paid, 0) ELSE 0 END AS "exceptionOutstanding",
      0::numeric AS cash, 0::numeric AS bank, 0::numeric AS unassigned,
      1 AS parcels, CASE WHEN valid THEN 0 ELSE 1 END AS incomplete, 0 AS unassigned_entries, CASE WHEN valid THEN LEAST(paid, price) ELSE 0 END AS applied
    FROM base p JOIN periods w ON p."createdAt" >= w.start AND p."createdAt" < w.finish WHERE p.currency IS NOT NULL
    UNION ALL
    SELECT ${group}, e.currency, 0, e.amount, 0, 0, 0, CASE WHEN p.exception THEN e.amount ELSE 0 END, 0,
      CASE WHEN e.method = 'Cash' THEN e.amount ELSE 0 END,
      CASE WHEN e.method = 'BankTransfer' THEN e.amount ELSE 0 END,
      CASE WHEN e.method IS NULL THEN e.amount ELSE 0 END, 0, 0, CASE WHEN e.method IS NULL THEN 1 ELSE 0 END, 0
    FROM entries e JOIN base p ON p.id = e."parcelId" JOIN periods w ON p."createdAt" >= w.start AND p."createdAt" < w.finish
  ) SELECT period, currency,
    SUM(applied)::numeric(20,2)::text AS "reconciledReceivedAmount", SUM(charged)::numeric(20,2)::text AS "chargedAmount", SUM(received)::numeric(20,2)::text AS "receivedAmount",
    SUM(outstanding)::numeric(20,2)::text AS "outstandingAmount", SUM(credit)::numeric(20,2)::text AS "creditAmount",
    SUM("exceptionCharged")::numeric(20,2)::text AS "exceptionChargedAmount", SUM("exceptionReceived")::numeric(20,2)::text AS "exceptionReceivedAmount",
    SUM("exceptionOutstanding")::numeric(20,2)::text AS "exceptionOutstandingAmount",
    SUM(cash)::numeric(20,2)::text AS "cashAmount", SUM(bank)::numeric(20,2)::text AS "bankAmount", SUM(unassigned)::numeric(20,2)::text AS "unassignedAmount",
    SUM(parcels)::int AS "parcelCount", SUM(incomplete)::int AS "incompleteCount", SUM(unassigned_entries)::int AS "unassignedEntryCount"
    FROM amounts GROUP BY period, currency ORDER BY period, currency`;
}
export const periodSql = (key: string, start: Date, end: Date) =>
  Prisma.sql`SELECT ${key}::text AS key, ${utc(start)} AS start, ${utc(end)} AS finish`;
export const zeroFinancial = (
  currency: string,
): Omit<FinancialRow, 'period'> => ({
  currency,
  reconciledReceivedAmount: '0.00',
  chargedAmount: '0.00',
  receivedAmount: '0.00',
  outstandingAmount: '0.00',
  creditAmount: '0.00',
  exceptionChargedAmount: '0.00',
  exceptionReceivedAmount: '0.00',
  exceptionOutstandingAmount: '0.00',
  cashAmount: '0.00',
  bankAmount: '0.00',
  unassignedAmount: '0.00',
  parcelCount: 0,
  incompleteCount: 0,
  unassignedEntryCount: 0,
});

export function financialValue(
  row: FinancialRow,
): Omit<FinancialRow, 'period'> {
  const { period, ...financial } = row;
  void period;
  return financial;
}
