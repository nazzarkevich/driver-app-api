import { ParcelPaymentEntryKind, Prisma } from '@prisma/client';

export const netCollectedAmount = (
  entries: ReadonlyArray<{
    kind: ParcelPaymentEntryKind;
    amount: Prisma.Decimal.Value;
  }>,
): Prisma.Decimal =>
  entries.reduce(
    (total, entry) =>
      entry.kind === ParcelPaymentEntryKind.Reversal
        ? total.minus(entry.amount)
        : total.plus(entry.amount),
    new Prisma.Decimal(0),
  );

// Cash reporting excludes imported opening balances. Reversals use their own recording date.
export const recordedReceiptSql = () =>
  Prisma.sql`CASE WHEN e.kind = 'Collection' THEN e.amount WHEN e.kind = 'Reversal' AND original.kind = 'Collection' THEN -e.amount ELSE 0 END`;
export const netParcelPaidSql = () =>
  Prisma.sql`CASE WHEN e.kind = 'Reversal' THEN -e.amount ELSE e.amount END`;
