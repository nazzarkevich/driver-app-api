import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, JourneyStatus } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { BaseTenantService } from 'src/common/base-tenant.service';
import { JOURNEY_WEIGHT_TARGET_KG } from 'src/journeys/constants/journey-parcel-metrics.constants';
import {
  collectionTotals,
  pagination,
  DashboardJourney,
  PickupAggregate,
} from './dashboard.contracts';

const journeySelect = {
  id: true,
  journeyNumber: true,
  status: true,
  departureDate: true,
  hasTrailer: true,
  startCountry: { select: { isoCode: true } },
  endCountry: { select: { isoCode: true } },
  vehicle: { select: { make: true, model: true, plateNumber: true } },
  driverProfiles: { select: { id: true } },
} satisfies Prisma.JourneySelect;
type JourneyRow = Prisma.JourneyGetPayload<{ select: typeof journeySelect }>;
const pickupBucket = Prisma.sql`CASE
  WHEN "pickedUpAt" IS NULL THEN CASE WHEN "pickedUpByDriverId" IS NOT NULL OR "pickedUpByCourierId" IS NOT NULL OR "pickedUpByUserId" IS NOT NULL THEN 'incomplete' ELSE 'uncollected' END
  WHEN "pickedUpByDriverId" IS NOT NULL THEN 'driver'
  WHEN "pickedUpByCourierId" IS NOT NULL THEN 'courier'
  WHEN "pickedUpByUserId" IS NOT NULL THEN 'staff'
  ELSE 'unknown' END`;
const pickupDay = Prisma.sql`("pickedUpAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date`;

@Injectable()
export class DashboardService extends BaseTenantService {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  async summary(businessId: number, now = new Date()) {
    await this.validateBusinessAccess(businessId);
    return this.prismaService.$transaction(
      async (tx) => {
        const [window] = await tx.$queryRaw<{ start: Date }[]>(Prisma.sql`
        SELECT (((${now}::timestamptz AT TIME ZONE 'Europe/Kyiv')::date - 6)::timestamp
          AT TIME ZONE 'Europe/Kyiv') AS start`);
        const recentCustomerCount = await tx.customerProfile.count({
          where: {
            businessId,
            isDeleted: false,
            createdAt: { gte: window.start, lte: now },
          },
        });
        return {
          recentCustomerCount,
          timezone: 'Europe/Kyiv',
          windowStart: window.start,
          windowEnd: now,
          generatedAt: now,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async journeys(
    businessId: number,
    state: 'current' | 'completed',
    page: number,
    limit: number,
  ) {
    await this.validateBusinessAccess(businessId);
    return this.prismaService.$transaction(
      async (tx) => {
        const where: Prisma.JourneyWhereInput = {
          businessId,
          isDeleted: false,
          ...(state === 'current'
            ? {
                isArchived: false,
                status: {
                  in: [JourneyStatus.Scheduled, JourneyStatus.InTransit],
                },
              }
            : { status: JourneyStatus.Completed }),
        };
        const meta = pagination(await tx.journey.count({ where }), page, limit);
        const journeys = await tx.journey.findMany({
          where,
          select: journeySelect,
          orderBy:
            state === 'current'
              ? [{ status: 'desc' }, { departureDate: 'asc' }, { id: 'asc' }]
              : [{ departureDate: 'desc' }, { id: 'desc' }],
          skip: (meta.currentPage - 1) * limit,
          take: limit,
        });
        const items = await this.summaries(tx, businessId, journeys);
        return { ...meta, items };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async summaries(
    tx: Prisma.TransactionClient,
    businessId: number,
    journeys: JourneyRow[],
  ): Promise<DashboardJourney[]> {
    if (!journeys.length) return [];
    const rows = await tx.$queryRaw<PickupAggregate[]>(Prisma.sql`
      SELECT "journeyId", "pickedUpByDriverId" AS "driverId", ${pickupBucket} AS bucket,
        COUNT(*)::int AS count, SUM(weight) AS weight
      FROM "Parcel" WHERE "businessId" = ${businessId} AND "isDeleted" = false
        AND "journeyId" IN (${Prisma.join(journeys.map((journey) => journey.id))})
      GROUP BY "journeyId", "pickedUpByDriverId", ${pickupBucket}`);
    const ids = [
      ...new Set([
        ...journeys.flatMap((journey) =>
          journey.driverProfiles.map((driver) => driver.id),
        ),
        ...rows
          .filter((row) => row.bucket === 'driver' && row.driverId !== null)
          .map((row) => row.driverId),
      ]),
    ];
    const drivers = ids.length
      ? await tx.driverProfile.findMany({
          where: { id: { in: ids }, user: { businessId } },
          select: {
            id: true,
            isDeleted: true,
            user: {
              select: {
                firstName: true,
                lastName: true,
                phoneNumber: { select: { countryCode: true, number: true } },
              },
            },
          },
        })
      : [];
    return journeys.map((journey) => {
      const groups = rows.filter((row) => row.journeyId === journey.id);
      const assigned = new Set(
        journey.driverProfiles.map((driver) => driver.id),
      );
      const totals = new Map(
        groups
          .filter((row) => row.bucket === 'driver')
          .map((row) => [row.driverId, row.count]),
      );
      const totalWeightKg = groups.reduce(
        (sum, row) => sum + Number(row.weight ?? 0),
        0,
      );
      const { driverProfiles, ...metadata } = journey;
      return {
        ...metadata,
        parcelCount: groups.reduce((sum, row) => sum + row.count, 0),
        totalWeightKg,
        weightTargetKg: JOURNEY_WEIGHT_TARGET_KG,
        weightProgressPercent: Math.min(
          100,
          Math.round((totalWeightKg / JOURNEY_WEIGHT_TARGET_KG) * 100),
        ),
        collections: collectionTotals(groups),
        drivers: drivers
          .filter((driver) => assigned.has(driver.id) || totals.has(driver.id))
          .map((driver) => ({
            id: driver.id,
            firstName: driver.user.firstName ?? '',
            lastName: driver.user.lastName ?? '',
            phone: driver.user.phoneNumber
              ? `${driver.user.phoneNumber.countryCode}${driver.user.phoneNumber.number}`
              : null,
            isDeleted: driver.isDeleted,
            assigned: assigned.has(driver.id),
            collectedParcelCount: totals.get(driver.id) ?? 0,
          }))
          .sort(
            (a, b) => Number(b.assigned) - Number(a.assigned) || a.id - b.id,
          ),
      };
    });
  }

  async collections(
    businessId: number,
    id: number,
    page: number,
    limit: number,
  ) {
    await this.validateBusinessAccess(businessId);
    return this.prismaService.$transaction(
      async (tx) => {
        const journey = await tx.journey.findFirst({
          where: { id, businessId, isDeleted: false },
          select: journeySelect,
        });
        if (!journey) throw new NotFoundException('Journey not found');
        const [summary] = await this.summaries(tx, businessId, [journey]);
        const [count] = await tx.$queryRaw<{ count: number }[]>(Prisma.sql`
        SELECT COUNT(DISTINCT ${pickupDay})::int AS count FROM "Parcel"
        WHERE "businessId" = ${businessId} AND "journeyId" = ${id} AND "isDeleted" = false AND "pickedUpAt" IS NOT NULL`);
        const meta = pagination(count.count, page, limit);
        const rows = await tx.$queryRaw<
          {
            date: string;
            driverId: number | null;
            bucket: string;
            count: number;
          }[]
        >(Prisma.sql`
        WITH days AS (
          SELECT DISTINCT ${pickupDay} AS day FROM "Parcel"
          WHERE "businessId" = ${businessId} AND "journeyId" = ${id} AND "isDeleted" = false AND "pickedUpAt" IS NOT NULL
          ORDER BY day DESC LIMIT ${limit} OFFSET ${(meta.currentPage - 1) * limit}
        )
        SELECT ${pickupDay}::text AS date, "pickedUpByDriverId" AS "driverId", ${pickupBucket} AS bucket, COUNT(*)::int AS count
        FROM "Parcel" WHERE "businessId" = ${businessId} AND "journeyId" = ${id}
          AND "isDeleted" = false AND "pickedUpAt" IS NOT NULL AND ${pickupDay} IN (SELECT day FROM days)
        GROUP BY ${pickupDay}, "pickedUpByDriverId", ${pickupBucket} ORDER BY date DESC`);
        const dates = [...new Set(rows.map((row) => row.date))];
        return {
          ...meta,
          timezone: 'Europe/Kyiv',
          drivers: summary.drivers,
          totals: summary.collections,
          items: dates.map((date) => {
            const groups = rows.filter((row) => row.date === date);
            const driverCounts = new Map(
              groups
                .filter((row) => row.bucket === 'driver')
                .map((row) => [row.driverId, row.count]),
            );
            return {
              date,
              drivers: summary.drivers.map((driver) => ({
                driverProfileId: driver.id,
                collectedParcelCount: driverCounts.get(driver.id) ?? 0,
              })),
              driverCollectedCount: groups
                .filter((row) => row.bucket === 'driver')
                .reduce((sum, row) => sum + row.count, 0),
              otherCollectedCount: groups
                .filter(
                  (row) => row.bucket === 'courier' || row.bucket === 'staff',
                )
                .reduce((sum, row) => sum + row.count, 0),
              unknownCollectedCount: groups
                .filter((row) => row.bucket === 'unknown')
                .reduce((sum, row) => sum + row.count, 0),
            };
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
