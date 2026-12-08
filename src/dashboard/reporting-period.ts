import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
export const REPORTING_TIMEZONE = 'Europe/Kyiv';
export function reportingMonth(now: Date) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: REPORTING_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  return `${parts.find((part) => part.type === 'year')!.value}-${parts.find((part) => part.type === 'month')!.value}`;
}
export function validateReportingMonth(month: string | undefined, now: Date) {
  const current = reportingMonth(now);
  const selected = month ?? current;
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(selected) || selected > current)
    throw new BadRequestException('Invalid reporting month');
  return selected;
}
export interface ReportingPeriod {
  start: Date;
  end: Date;
  previousStart: Date;
  previousEnd: Date;
}
export async function reportingPeriod(
  tx: Prisma.TransactionClient,
  month: string,
  now: Date,
): Promise<ReportingPeriod> {
  const [period] = await tx.$queryRaw<ReportingPeriod[]>(Prisma.sql`
    WITH calendar AS (SELECT ${month + '-01'}::date::timestamp AS start,
      ${now}::timestamptz AT TIME ZONE 'Europe/Kyiv' AS now)
    SELECT start AT TIME ZONE 'Europe/Kyiv' AS start,
      LEAST(start + INTERVAL '1 month', now) AT TIME ZONE 'Europe/Kyiv' AS end,
      (start - INTERVAL '1 month') AT TIME ZONE 'Europe/Kyiv' AS "previousStart",
      (CASE WHEN date_trunc('month', now) = start
        THEN LEAST(start, start - INTERVAL '1 month' + (now - start))
        ELSE start END) AT TIME ZONE 'Europe/Kyiv' AS "previousEnd"
    FROM calendar`);
  return period;
}
