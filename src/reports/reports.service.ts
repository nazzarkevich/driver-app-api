import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BaseTenantService } from 'src/common/base-tenant.service';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  reportingPeriod,
  reportingMonth,
  validateReportingMonth,
  REPORTING_TIMEZONE,
} from 'src/dashboard/reporting-period';
import { pagination } from 'src/dashboard/dashboard.contracts';
import {
  FinancialRow,
  financialSql,
  financialValue,
  periodSql,
  reportBase,
  utc,
  zeroFinancial,
} from './report-sql';

export interface Operations {
  period: string;
  parcelCount: number;
  totalWeightKg: number;
  lostCount: number;
  damagedCount: number;
  affectedCount: number;
  deliveredCount: number;
  deliverySampleCount: number;
  averageDeliveryDays: number | null;
  unknownCurrencyCount: number;
  incompleteCount: number;
  journeyCount: number;
  newCustomerCount: number;
}
const departed = (businessId: number, start: Date, end: Date) => Prisma.sql`
  j."businessId" = ${businessId} AND NOT j."isDeleted" AND j.status IN ('InTransit', 'Completed')
  AND COALESCE(j."actualDepartureAt", j."departureDate") >= ${utc(start)} AND COALESCE(j."actualDepartureAt", j."departureDate") < ${utc(end)}`;
@Injectable()
export class ReportsService extends BaseTenantService {
  constructor(prisma: PrismaService) {
    super(prisma);
  }
  async monthly(businessId: number, requested?: string) {
    await this.validateBusinessAccess(businessId);
    const now = new Date();
    const month = validateReportingMonth(requested, now);
    return this.prismaService.$transaction(
      async (tx) => {
        const period = await reportingPeriod(tx, month, now);
        const business = await tx.business.findUniqueOrThrow({
          where: { id: businessId },
          select: { currency: true },
        });
        const year = month.slice(0, 4);
        const latest = reportingMonth(now);
        const lastHistoryMonth =
          year === latest.slice(0, 4) ? latest : `${year}-12`;
        const base = reportBase(
          businessId,
          Prisma.sql`p."createdAt" >= ${utc(period.previousStart)} AND p."createdAt" < ${utc(period.end)}`,
        );
        const historyBase = reportBase(
          businessId,
          Prisma.sql`
          p."createdAt" >= LEAST((${year + '-01-01'}::date::timestamp AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC'), ${utc(period.previousStart)})
          AND p."createdAt" < LEAST(((${year + '-01-01'}::date + INTERVAL '1 year') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC'), ${utc(now)})`,
        );
        const periods = Prisma.sql`${periodSql('current', period.start, period.end)} UNION ALL ${periodSql('previous', period.previousStart, period.previousEnd)} UNION ALL
          SELECT to_char(m, 'YYYY-MM'), m AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC',
            LEAST((m + INTERVAL '1 month') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC', ${utc(now)})
          FROM generate_series(${year + '-01-01'}::date, ${lastHistoryMonth + '-01'}::date, INTERVAL '1 month') m`;
        const [financials, operations, directions, types] = await Promise.all([
          tx.$queryRaw<FinancialRow[]>(financialSql(historyBase, periods)),
          tx.$queryRaw<
            Operations[]
          >(Prisma.sql`WITH ${base}, periods AS (${periodSql('current', period.start, period.end)} UNION ALL ${periodSql('previous', period.previousStart, period.previousEnd)})
          SELECT w.key AS period, COUNT(p.id)::int AS "parcelCount", COALESCE(SUM(p.weight),0)::float8 AS "totalWeightKg",
            COUNT(p.id) FILTER (WHERE p."isLost" OR p."deliveryStatus" = 'Lost')::int AS "lostCount",
            COUNT(p.id) FILTER (WHERE p."isDamaged")::int AS "damagedCount",
            COUNT(p.id) FILTER (WHERE p."isLost" OR p."deliveryStatus" = 'Lost' OR p."isDamaged")::int AS "affectedCount",
            COUNT(p.id) FILTER (WHERE p."deliveryStatus" = 'Delivered')::int AS "deliveredCount",
            COUNT(p.id) FILTER (WHERE p."deliveryStatus" = 'Delivered' AND p."deliveredAt" >= p."pickedUpAt")::int AS "deliverySampleCount",
            (AVG(EXTRACT(EPOCH FROM (p."deliveredAt" - p."pickedUpAt"))/86400) FILTER (WHERE p."deliveryStatus" = 'Delivered' AND p."deliveredAt" >= p."pickedUpAt"))::float8 AS "averageDeliveryDays",
            COUNT(p.id) FILTER (WHERE p.currency IS NULL)::int AS "unknownCurrencyCount",
            COUNT(p.id) FILTER (WHERE NOT p.valid)::int AS "incompleteCount",
            (SELECT COUNT(*)::int FROM "Journey" j WHERE j."businessId" = ${businessId} AND NOT j."isDeleted" AND j.status IN ('InTransit','Completed') AND COALESCE(j."actualDepartureAt",j."departureDate") >= w.start AND COALESCE(j."actualDepartureAt",j."departureDate") < w.finish) AS "journeyCount",
            (SELECT COUNT(*)::int FROM "CustomerProfile" c WHERE c."businessId" = ${businessId} AND NOT c."isDeleted" AND c."createdAt" >= w.start AND c."createdAt" < w.finish) AS "newCustomerCount"
          FROM periods w LEFT JOIN base p ON p."createdAt" >= w.start AND p."createdAt" < w.finish GROUP BY w.key,w.start,w.finish`),
          tx.$queryRaw<
            {
              origin: string | null;
              destination: string | null;
              count: number;
            }[]
          >(
            Prisma.sql`WITH ${base} SELECT origin, destination, COUNT(*)::int AS count FROM base WHERE "createdAt" >= ${utc(period.start)} GROUP BY origin,destination ORDER BY count DESC,origin,destination`,
          ),
          tx.$queryRaw<{ type: string; count: number }[]>(
            Prisma.sql`WITH ${base} SELECT "parcelType"::text AS type, COUNT(*)::int AS count FROM base WHERE "createdAt" >= ${utc(period.start)} GROUP BY "parcelType" ORDER BY count DESC,"parcelType"`,
          ),
        ]);
        const currencies = [
          ...new Set([business.currency, ...financials.map((f) => f.currency)]),
        ].sort();
        const get = (key: string) =>
          currencies.map((currency) => {
            const row = financials.find(
              (f) => f.period === key && f.currency === currency,
            );
            if (!row) return zeroFinancial(currency);
            return financialValue(row);
          });
        const history = Array.from(
          { length: Number(lastHistoryMonth.slice(5)) },
          (_, index) => {
            const key = `${year}-${String(index + 1).padStart(2, '0')}`;
            return { month: key, financials: get(key) };
          },
        );
        return {
          month,
          timezone: REPORTING_TIMEZONE,
          generatedAt: now,
          defaultCurrency: business.currency,
          windowStart: period.start,
          windowEnd: period.end,
          previousStart: period.previousStart,
          previousEnd: period.previousEnd,
          current: {
            financials: get('current'),
            operations: operations.find((o) => o.period === 'current'),
          },
          previous: {
            financials: get('previous'),
            operations: operations.find((o) => o.period === 'previous'),
          },
          history,
          directions,
          types,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async journeys(
    businessId: number,
    requested: string | undefined,
    page: number,
  ) {
    await this.validateBusinessAccess(businessId);
    const now = new Date();
    const month = validateReportingMonth(requested, now);
    return this.prismaService.$transaction(
      async (tx) => {
        const period = await reportingPeriod(tx, month, now);
        const filter = departed(businessId, period.start, period.end);
        const [count] = await tx.$queryRaw<{ count: number }[]>(
          Prisma.sql`SELECT COUNT(*)::int AS count FROM "Journey" j WHERE ${filter}`,
        );
        const meta = pagination(count.count, page, 10);
        const ids = await tx.$queryRaw<
          { id: number; departedAt: Date; legacyDeparture: boolean }[]
        >(
          Prisma.sql`SELECT j.id,COALESCE(j."actualDepartureAt",j."departureDate") AS "departedAt",j."actualDepartureAt" IS NULL AS "legacyDeparture" FROM "Journey" j WHERE ${filter} ORDER BY COALESCE(j."actualDepartureAt",j."departureDate") DESC,j.id DESC LIMIT 10 OFFSET ${(meta.currentPage - 1) * 10}`,
        );
        const base = reportBase(
          businessId,
          Prisma.sql`p."journeyId" IN (SELECT j.id FROM "Journey" j WHERE ${filter})`,
        );
        // One grouped query for the full list and its page, independent of journey count.
        const periods = Prisma.sql`SELECT 'total'::text AS key, '-infinity'::timestamp AS start, 'infinity'::timestamp AS finish`;
        const [journeys, loads, financials] = await Promise.all([
          tx.journey.findMany({
            where: { businessId, id: { in: ids.map((r) => r.id) } },
            select: {
              id: true,
              journeyNumber: true,
              status: true,
              hasTrailer: true,
              startCountry: { select: { isoCode: true } },
              endCountry: { select: { isoCode: true } },
              vehicle: {
                select: { make: true, model: true, plateNumber: true },
              },
              driverProfiles: {
                select: {
                  id: true,
                  user: {
                    select: {
                      businessId: true,
                      firstName: true,
                      lastName: true,
                    },
                  },
                },
              },
            },
          }),
          tx.$queryRaw<
            {
              id: number;
              parcelCount: number;
              totalWeightKg: number;
              unknownCurrencyCount: number;
              incompleteCount: number;
            }[]
          >(
            Prisma.sql`WITH ${base} SELECT COALESCE("journeyId",0)::int AS id,COUNT(*)::int AS "parcelCount",COALESCE(SUM(weight),0)::float8 AS "totalWeightKg",COUNT(*) FILTER (WHERE currency IS NULL)::int AS "unknownCurrencyCount", COUNT(*) FILTER (WHERE NOT valid)::int AS "incompleteCount" FROM base GROUP BY GROUPING SETS (("journeyId"),())`,
          ),
          tx.$queryRaw<FinancialRow[]>(financialSql(base, periods)),
        ]);
        const pageFinancials = ids.length
          ? await tx.$queryRaw<FinancialRow[]>(
              financialSql(
                reportBase(
                  businessId,
                  Prisma.sql`p."journeyId" IN (${Prisma.join(ids.map((r) => r.id))})`,
                ),
                periods,
                Prisma.sql`p."journeyId"::text`,
              ),
            )
          : [];
        return {
          month,
          generatedAt: now,
          ...meta,
          totals: {
            journeyCount: count.count,
            ...(loads.find((r) => r.id === 0) ?? {
              parcelCount: 0,
              totalWeightKg: 0,
              unknownCurrencyCount: 0,
              incompleteCount: 0,
            }),
            financials: financials.map(financialValue),
          },
          items: ids.map((row) => {
            const j = journeys.find((j) => j.id === row.id)!;
            const { driverProfiles, ...rest } = j;
            return {
              ...rest,
              ...row,
              drivers: driverProfiles
                .filter((d) => d.user.businessId === businessId)
                .map((d) => ({
                  id: d.id,
                  firstName: d.user.firstName ?? '',
                  lastName: d.user.lastName ?? '',
                })),
              ...(loads.find((l) => l.id === row.id) ?? {
                parcelCount: 0,
                totalWeightKg: 0,
                unknownCurrencyCount: 0,
                incompleteCount: 0,
              }),
              financials: pageFinancials
                .filter((f) => f.period === String(row.id))
                .map(financialValue),
            };
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
