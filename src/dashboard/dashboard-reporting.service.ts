import { weeklyReportingPeriod } from './reporting-weeks';
import { recentParcelSelect, recentParcelRow } from './recent-parcels';
import { Injectable } from '@nestjs/common';
import { Prisma, JourneyStatus, PaymentStatus } from '@prisma/client';
import { BaseTenantService } from 'src/common/base-tenant.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { JOURNEY_WEIGHT_TARGET_KG } from 'src/journeys/constants/journey-parcel-metrics.constants';
import {
  recordedReceiptSql,
  netParcelPaidSql,
} from 'src/parcels/payment-totals';
import { paymentAttentionWhere } from 'src/parcels/payment-attention';
import { pagination } from './dashboard.contracts';
import {
  reportingPeriod,
  validateReportingMonth,
  REPORTING_TIMEZONE,
} from './reporting-period';

type CompactJourney = {
  id: number;
  journeyNumber: string;
  status: JourneyStatus;
  departureDate: Date;
  hasTrailer: boolean;
  startCountry: { isoCode: string };
  endCountry: { isoCode: string };
  vehicle: { make: string; model: string; plateNumber: string };
  driverProfiles: {
    id: number;
    user: { firstName: string | null; lastName: string | null };
  }[];
};
const ACTIVE_JOURNEYS_PAGE_SIZE = 3;
// Bounded reporting budgets for transient database/pool latency.
const REPORT_TRANSACTION_TIMEOUT_MS = 30_000;
const REPORT_TRANSACTION_MAX_WAIT_MS = 5_000;
const money = (value: unknown) =>
  new Prisma.Decimal(String(value ?? 0)).toFixed(2);
const utc = (date: Date) =>
  Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;

@Injectable()
export class DashboardReportingService extends BaseTenantService {
  constructor(prisma: PrismaService) {
    super(prisma);
  }
  async overview(businessId: number, page: number) {
    await this.validateBusinessAccess(businessId);
    return this.prismaService.$transaction(
      async (tx) => {
        const [current, recentParcels, attention] = await Promise.all([
          this.readCurrentJourneys(tx, businessId, page),
          tx.parcel.findMany({
            where: { businessId, isDeleted: false },
            select: recentParcelSelect,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 5,
          }),
          tx.parcel.groupBy({
            by: ['paymentStatus'],
            where: { businessId, ...paymentAttentionWhere() },
            _count: { _all: true },
          }),
        ]);
        const unpaidCount =
          attention.find((row) => row.paymentStatus === PaymentStatus.NotPaid)
            ?._count._all ?? 0;
        const partiallyPaidCount =
          attention.find(
            (row) => row.paymentStatus === PaymentStatus.PartiallyPaid,
          )?._count._all ?? 0;
        return {
          generatedAt: new Date(),
          current,
          recentParcels: recentParcels.map(recentParcelRow),
          attention: {
            unpaidCount,
            partiallyPaidCount,
            totalCount: unpaidCount + partiallyPaidCount,
          },
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: REPORT_TRANSACTION_MAX_WAIT_MS,
        timeout: REPORT_TRANSACTION_TIMEOUT_MS,
      },
    );
  }
  async currentJourneys(businessId: number, page: number) {
    await this.validateBusinessAccess(businessId);
    return this.prismaService.$transaction(
      (tx) => this.readCurrentJourneys(tx, businessId, page),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: REPORT_TRANSACTION_MAX_WAIT_MS,
        timeout: REPORT_TRANSACTION_TIMEOUT_MS,
      },
    );
  }
  private async readCurrentJourneys(
    tx: Prisma.TransactionClient,
    businessId: number,
    page: number,
  ) {
    const where: Prisma.JourneyWhereInput = {
      businessId,
      isDeleted: false,
      isArchived: false,
      status: { in: [JourneyStatus.Scheduled, JourneyStatus.InTransit] },
    };
    const meta = pagination(
      await tx.journey.count({ where }),
      page,
      ACTIVE_JOURNEYS_PAGE_SIZE,
    );
    const current = await tx.journey.findMany({
      where,
      select: { id: true },
      orderBy: [{ status: 'desc' }, { departureDate: 'asc' }, { id: 'asc' }],
      take: ACTIVE_JOURNEYS_PAGE_SIZE,
      skip: (meta.currentPage - 1) * ACTIVE_JOURNEYS_PAGE_SIZE,
    });
    const ids = current.map((row) => row.id);
    const journeys = ids.length
      ? await tx.$queryRaw<CompactJourney[]>(Prisma.sql`
          SELECT j.id, j."journeyNumber", j.status, j."departureDate", j."hasTrailer",
            jsonb_build_object('isoCode', origin."isoCode") AS "startCountry",
            jsonb_build_object('isoCode', destination."isoCode") AS "endCountry",
            jsonb_build_object('make', vehicle.make, 'model', vehicle.model, 'plateNumber', vehicle."plateNumber") AS vehicle,
            COALESCE(jsonb_agg(jsonb_build_object('id', driver.id, 'user',
              jsonb_build_object('firstName', staff."firstName", 'lastName', staff."lastName")) ORDER BY driver.id)
              FILTER (WHERE staff.id IS NOT NULL), '[]'::jsonb) AS "driverProfiles"
          FROM "Journey" j JOIN "Country" origin ON origin.id = j."startCountryId"
          JOIN "Country" destination ON destination.id = j."endCountryId"
          JOIN "Vehicle" vehicle ON vehicle.id = j."vehicleId"
          LEFT JOIN "_DriverProfileToJourney" crew ON crew."B" = j.id
          LEFT JOIN "DriverProfile" driver ON driver.id = crew."A"
          LEFT JOIN "User" staff ON staff.id = driver."userId" AND staff."businessId" = ${businessId}
          WHERE j."businessId" = ${businessId} AND j."isDeleted" = false AND j.id IN (${Prisma.join(ids)})
          GROUP BY j.id, origin.id, destination.id, vehicle.id`)
      : [];
    const items = await this.journeyRows(tx, businessId, journeys);
    const byId = new Map(items.map((row) => [row.id, row]));
    return { ...meta, items: current.map((row) => byId.get(row.id)!) };
  }
  private async journeyRows(
    tx: Prisma.TransactionClient,
    businessId: number,
    journeys: CompactJourney[],
  ) {
    if (!journeys.length) return [];
    const ids = Prisma.join(journeys.map((row) => row.id));
    const [loads, receipts] = await Promise.all([
      tx.parcel.groupBy({
        by: ['journeyId'],
        where: {
          businessId,
          isDeleted: false,
          journeyId: { in: journeys.map((row) => row.id) },
        },
        _count: { _all: true },
        _sum: { weight: true },
      }),
      tx.$queryRaw<
        { journeyId: number; currency: string; amount: unknown }[]
      >(Prisma.sql`
        SELECT p."journeyId", e.currency, SUM(${recordedReceiptSql()}) AS amount
        FROM "ParcelPaymentEntry" e JOIN "Parcel" p ON p.id = e."parcelId" AND p."businessId" = ${businessId}
        LEFT JOIN "ParcelPaymentEntry" original ON original.id = e."reversesEntryId" AND original."businessId" = e."businessId"
        WHERE e."businessId" = ${businessId} AND p."journeyId" IN (${ids})
          AND (e.kind = 'Collection' OR (e.kind = 'Reversal' AND original.kind = 'Collection'))
        GROUP BY p."journeyId", e.currency`),
    ]);
    return journeys.map(({ driverProfiles, ...journey }) => {
      const load = loads.find((row) => row.journeyId === journey.id);
      const totalWeightKg = Number(load?._sum.weight ?? 0);
      return {
        ...journey,
        drivers: driverProfiles.map((driver) => ({
          id: driver.id,
          firstName: driver.user.firstName ?? '',
          lastName: driver.user.lastName ?? '',
        })),
        parcelCount: load?._count._all ?? 0,
        totalWeightKg,
        weightTargetKg: JOURNEY_WEIGHT_TARGET_KG,
        weightProgressPercent: Math.min(
          100,
          Math.round((totalWeightKg / JOURNEY_WEIGHT_TARGET_KG) * 100),
        ),
        receiptsByCurrency: receipts
          .filter((row) => row.journeyId === journey.id)
          .map((row) => ({ currency: row.currency, amount: money(row.amount) }))
          .sort((a, b) => a.currency.localeCompare(b.currency)),
      };
    });
  }
  async monthly(businessId: number, requested?: string, now = new Date()) {
    await this.validateBusinessAccess(businessId);
    const month = validateReportingMonth(requested, now);
    const weeklyPeriod = weeklyReportingPeriod(month);
    return this.prismaService.$transaction(
      async (tx) => {
        const period = await reportingPeriod(tx, month, now);
        const business = await tx.business.findUniqueOrThrow({
          where: { id: businessId },
          select: { currency: true },
        });
        const [receipts, volume, customerCount, weeks, directions, balances] =
          await Promise.all([
            tx.$queryRaw<
              { currency: string; amount: unknown; previousAmount: unknown }[]
            >(Prisma.sql`
          SELECT e.currency, COALESCE(SUM(${recordedReceiptSql()}) FILTER (WHERE e."createdAt" >= ${utc(period.start)} AND e."createdAt" < ${utc(period.end)}), 0) AS amount,
            COALESCE(SUM(${recordedReceiptSql()}) FILTER (WHERE e."createdAt" >= ${utc(period.previousStart)} AND e."createdAt" < ${utc(period.previousEnd)}), 0) AS "previousAmount"
          FROM "ParcelPaymentEntry" e
          LEFT JOIN "ParcelPaymentEntry" original ON original.id = e."reversesEntryId" AND original."businessId" = e."businessId"
          WHERE e."businessId" = ${businessId} AND e."createdAt" >= ${utc(period.previousStart)} AND e."createdAt" < ${utc(period.end)}
            AND (e.kind = 'Collection' OR (e.kind = 'Reversal' AND original.kind = 'Collection')) GROUP BY e.currency`),
            tx.parcel.aggregate({
              where: {
                businessId,
                isDeleted: false,
                createdAt: { gte: period.start, lt: period.end },
              },
              _count: { _all: true },
              _sum: { weight: true },
            }),
            tx.customerProfile.count({
              where: {
                businessId,
                isDeleted: false,
                createdAt: { gte: period.start, lt: period.end },
              },
            }),
            tx.$queryRaw<
              {
                startDate: string;
                endDate: string;
                count: number;
                fromUkCount: number;
                fromUkraineCount: number;
              }[]
            >(Prisma.sql`
          WITH bounds AS (SELECT ${weeklyPeriod.start}::date::timestamp AS start,
            ${weeklyPeriod.end}::date::timestamp AS finish,
            ${now}::timestamptz AT TIME ZONE 'Europe/Kyiv' AS now),
          weeks AS (SELECT generate_series(start, LEAST(finish - INTERVAL '1 week', date_trunc('week', now)), INTERVAL '1 week') AS day FROM bounds),
          counts AS (SELECT date_trunc('week', p."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv') AS day, COUNT(*)::int AS count,
            COUNT(*) FILTER (WHERE (CASE WHEN p."originType" = 'NovaPostWarehouse' THEN 'UA' ELSE oc."isoCode" END) = 'GB')::int AS "fromUkCount",
            COUNT(*) FILTER (WHERE (CASE WHEN p."originType" = 'NovaPostWarehouse' THEN 'UA' ELSE oc."isoCode" END) = 'UA')::int AS "fromUkraineCount"
            FROM "Parcel" p LEFT JOIN "Address" oa ON oa.id = p."originAddressId" LEFT JOIN "Country" oc ON oc.id = oa."countryId"
            CROSS JOIN bounds b WHERE p."businessId" = ${businessId} AND p."isDeleted" = false
              AND p."createdAt" >= (b.start AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC')
              AND p."createdAt" < (LEAST(b.finish, b.now) AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC') GROUP BY day)
          SELECT w.day::date::text AS "startDate", (w.day + INTERVAL '6 days')::date::text AS "endDate", COALESCE(c.count, 0)::int AS count,
            COALESCE(c."fromUkCount", 0)::int AS "fromUkCount", COALESCE(c."fromUkraineCount", 0)::int AS "fromUkraineCount"
          FROM weeks w LEFT JOIN counts c ON c.day = w.day ORDER BY w.day`),
            tx.$queryRaw<
              {
                origin: string | null;
                destination: string | null;
                count: number;
              }[]
            >(Prisma.sql`
          SELECT CASE WHEN p."originType" = 'NovaPostWarehouse' THEN 'UA' ELSE oc."isoCode" END AS origin,
            CASE WHEN p."destinationType" = 'NovaPostWarehouse' THEN 'UA' ELSE dc."isoCode" END AS destination, COUNT(*)::int AS count
          FROM "Parcel" p LEFT JOIN "Address" oa ON oa.id = p."originAddressId" LEFT JOIN "Country" oc ON oc.id = oa."countryId"
          LEFT JOIN "Address" da ON da.id = p."destinationAddressId" LEFT JOIN "Country" dc ON dc.id = da."countryId"
          WHERE p."businessId" = ${businessId} AND p."isDeleted" = false AND p."createdAt" >= ${utc(period.start)} AND p."createdAt" < ${utc(period.end)}
          GROUP BY origin, destination ORDER BY count DESC, origin NULLS LAST, destination NULLS LAST LIMIT 6`),
            this.balances(tx, businessId),
          ]);
        const currencies = [
          ...new Set([
            business.currency,
            ...receipts.map((row) => row.currency),
            ...balances
              .filter((row) => row.currency)
              .map((row) => row.currency!),
          ]),
        ].sort();
        return {
          month,
          timezone: REPORTING_TIMEZONE,
          generatedAt: now,
          windowStart: period.start,
          windowEnd: period.end,
          previousStart: period.previousStart,
          previousEnd: period.previousEnd,
          defaultCurrency: business.currency,
          financials: currencies.map((currency) => {
            const row = receipts.find((entry) => entry.currency === currency);
            const amount = new Prisma.Decimal(money(row?.amount));
            const previous = new Prisma.Decimal(money(row?.previousAmount));
            return {
              currency,
              receivedAmount: amount.toFixed(2),
              previousReceivedAmount: previous.toFixed(2),
              changePercent: previous.greaterThan(0)
                ? Number(
                    amount.minus(previous).div(previous).mul(100).toFixed(1),
                  )
                : null,
              outstandingAmount: money(
                balances.find((entry) => entry.currency === currency)?.amount,
              ),
            };
          }),
          incompletePaymentParcelCount: balances.reduce(
            (sum, row) => sum + row.incompleteCount,
            0,
          ),
          parcelCount: volume._count._all,
          totalWeightKg: Number(volume._sum.weight ?? 0),
          newCustomerCount: customerCount,
          weeks,
          directions,
          otherDirectionCount:
            volume._count._all -
            directions.reduce((sum, row) => sum + row.count, 0),
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: REPORT_TRANSACTION_MAX_WAIT_MS,
        timeout: REPORT_TRANSACTION_TIMEOUT_MS,
      },
    );
  }
  private balances(tx: Prisma.TransactionClient, businessId: number) {
    return tx.$queryRaw<
      { currency: string | null; amount: unknown; incompleteCount: number }[]
    >(Prisma.sql`
      WITH eligible AS (SELECT id, price, "paymentCurrency", "paymentReconciliationState" FROM "Parcel"
        WHERE "businessId" = ${businessId} AND "isDeleted" = false AND "isArchived" = false AND "deliveryStatus" NOT IN ('Cancelled', 'Returned', 'Lost')),
      ledger AS (SELECT e."parcelId", SUM(${netParcelPaidSql()}) AS paid,
          BOOL_AND(e.currency = p."paymentCurrency") AS matching
        FROM "ParcelPaymentEntry" e JOIN eligible p ON p.id = e."parcelId" WHERE e."businessId" = ${businessId} GROUP BY e."parcelId"),
      balances AS (SELECT p.*, COALESCE(l.paid, 0) AS paid,
        (p."paymentReconciliationState" = 'Reconciled' AND p."paymentCurrency" IS NOT NULL AND COALESCE(l.matching, true) AND COALESCE(l.paid, 0) >= 0) AS valid
        FROM eligible p LEFT JOIN ledger l ON l."parcelId" = p.id)
      SELECT "paymentCurrency" AS currency, COALESCE(SUM(GREATEST(price - paid, 0)) FILTER (WHERE valid), 0) AS amount,
        COUNT(*) FILTER (WHERE NOT valid)::int AS "incompleteCount" FROM balances GROUP BY "paymentCurrency"`);
  }
}
