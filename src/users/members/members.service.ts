import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DeliveryStatus, Prisma } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PrismaService } from 'src/prisma/prisma.service';

export type MemberScope = { businessId: number; customerProfileId: number };

export class ParcelQuery {
  @IsIn(['active', 'history']) tab: string = 'active';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsEnum(DeliveryStatus) status?: DeliveryStatus;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  from?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  to?: string;
  @IsInt() @Min(1) @Max(1000000) page: number = 1;
  @IsInt() @Min(1) @Max(50) limit: number = 6;
}

const activeStatuses: DeliveryStatus[] = [
  'AwaitingPickup',
  'PickedUp',
  'AtOriginWarehouse',
  'InTransit',
  'AtDestinationWarehouse',
  'AtNovaPostWarehouse',
];
const active: Prisma.ParcelWhereInput = {
  isArchived: false,
  deliveryStatus: { in: activeStatuses },
};
const history: Prisma.ParcelWhereInput = {
  OR: [{ isArchived: true }, { deliveryStatus: { notIn: activeStatuses } }],
};
const orderBy: Prisma.ParcelOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];
const card = {
  trackingNumber: true,
  senderId: true,
  deliveryStatus: true,
  createdAt: true,
  weight: true,
  originSnapshot: true,
  destinationSnapshot: true,
  originAddress: { select: { city: true, village: true } },
  destinationAddress: { select: { city: true, village: true } },
  originNovaPostWarehouse: { select: { cityName: true } },
  novaPostWarehouse: { select: { cityName: true } },
} satisfies Prisma.ParcelSelect;
const person = { select: { firstName: true, lastName: true } };
const summary = {
  ...card,
  sender: person,
  recipient: person,
  price: true,
  paymentCurrency: true,
  selectedPrice: { select: { currency: true } },
} satisfies Prisma.ParcelSelect;
const events = {
  pickedUpAt: true,
  deliveredAt: true,
  statusTransitions: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      toStatus: true,
      createdAt: true,
      batchId: true,
      reversesBatchId: true,
      isCorrection: true,
    },
  },
} satisfies Prisma.ParcelSelect;

function owned({
  businessId,
  customerProfileId,
}: MemberScope): Prisma.ParcelWhereInput {
  return {
    businessId,
    isDeleted: false,
    OR: [{ senderId: customerProfileId }, { recipientId: customerProfileId }],
  };
}

function filters(
  { customerProfileId }: MemberScope,
  query: ParcelQuery,
): Prisma.ParcelWhereInput {
  if (query.from && query.to && query.from > query.to)
    throw new BadRequestException('Invalid date range');
  const conditions: Prisma.ParcelWhereInput[] = [];
  if (query.status) conditions.push({ deliveryStatus: query.status });
  if (query.from || query.to)
    conditions.push({
      createdAt: {
        gte: query.from ? new Date(query.from) : undefined,
        lt: query.to ? new Date(Date.parse(query.to) + 86400000) : undefined,
      },
    });
  for (const word of query.search?.trim().split(/\s+/).filter(Boolean) ?? []) {
    const match: Prisma.StringFilter = {
      contains: word.replace(/[\\%_]/g, '\\$&'),
      mode: 'insensitive',
    };
    const name = { OR: [{ firstName: match }, { lastName: match }] };
    conditions.push({
      OR: [
        { trackingNumber: match },
        { senderId: customerProfileId, recipient: name },
        { recipientId: customerProfileId, sender: name },
      ],
    });
  }
  return { AND: conditions };
}

function city(
  snapshot: Prisma.JsonValue,
  address: { city: string; village: string },
  warehouse: { cityName: string },
) {
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    const value = snapshot.cityName || snapshot.city || snapshot.village;
    return typeof value === 'string' ? value : null;
  }
  return warehouse?.cityName || address?.city || address?.village || null;
}

function parcelCard(
  p: Prisma.ParcelGetPayload<{ select: typeof card }>,
  member: MemberScope,
) {
  return {
    trackingNumber: p.trackingNumber,
    direction: p.senderId === member.customerProfileId ? 'sent' : 'received',
    deliveryStatus: p.deliveryStatus,
    createdAt: p.createdAt,
    weight: p.weight.toString(),
    origin: city(p.originSnapshot, p.originAddress, p.originNovaPostWarehouse),
    destination: city(
      p.destinationSnapshot,
      p.destinationAddress,
      p.novaPostWarehouse,
    ),
  };
}
function parcelSummary(
  p: Prisma.ParcelGetPayload<{ select: typeof summary }>,
  member: MemberScope,
) {
  const other =
    p.senderId === member.customerProfileId ? p.recipient : p.sender;
  return {
    ...parcelCard(p, member),
    counterparty:
      [other.firstName, other.lastName].filter(Boolean).join(' ') || null,
    price: p.price.toString(),
    currency: p.selectedPrice?.currency || p.paymentCurrency || null,
  };
}

function milestones(p: Prisma.ParcelGetPayload<{ select: typeof events }>) {
  const reversed = new Set(
    p.statusTransitions.map((t) => t.reversesBatchId).filter(Boolean),
  );
  const timeline = p.statusTransitions
    .filter((t) => !t.reversesBatchId && !reversed.has(t.batchId))
    .map((t) => ({
      status: t.toStatus,
      at: t.createdAt,
      corrected: t.isCorrection,
    }));
  function add(status: DeliveryStatus, at: Date) {
    if (at && !timeline.some((t) => t.status === status))
      timeline.push({ status, at, corrected: false });
  }
  add('PickedUp', p.pickedUpAt);
  add('Delivered', p.deliveredAt);
  timeline.sort((a, b) => a.at.getTime() - b.at.getTime());
  return { pickedUpAt: p.pickedUpAt, deliveredAt: p.deliveredAt, timeline };
}

@Injectable()
export class MembersService {
  constructor(private readonly prisma: PrismaService) {}

  async home(member: MemberScope) {
    const where = owned(member);
    const [rows, historyCount] = await this.prisma.$transaction(
      [
        this.prisma.parcel.findMany({
          where: { AND: [where, active] },
          orderBy,
          select: { ...card, ...events },
        }),
        this.prisma.parcel.count({ where: { AND: [where, history] } }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return {
      state: rows.length ? 'active' : historyCount ? 'empty' : 'first_parcel',
      historyCount,
      activeParcels: rows.map((p) => ({
        ...parcelCard(p, member),
        ...milestones(p),
      })),
    };
  }

  async parcels(member: MemberScope, query: ParcelQuery) {
    const { page, limit, tab } = query;
    const scope = owned(member);
    const where = {
      AND: [scope, tab === 'active' ? active : history, filters(member, query)],
    };
    const [rows, total, activeCount, historyCount] =
      await this.prisma.$transaction(
        [
          this.prisma.parcel.findMany({
            where,
            orderBy,
            skip: (page - 1) * limit,
            take: limit,
            select: summary,
          }),
          this.prisma.parcel.count({ where }),
          this.prisma.parcel.count({ where: { AND: [scope, active] } }),
          this.prisma.parcel.count({ where: { AND: [scope, history] } }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
    return {
      items: rows.map((p) => parcelSummary(p, member)),
      page,
      limit,
      total,
      activeCount,
      historyCount,
    };
  }

  async detail(member: MemberScope, trackingNumber: string) {
    const parcel = await this.prisma.parcel.findFirst({
      where: { ...owned(member), trackingNumber },
      select: {
        ...summary,
        ...events,
        paymentStatus: true,
        novaPostTrackingNumber: true,
      },
    });
    if (!parcel) throw new NotFoundException();
    return {
      ...parcelSummary(parcel, member),
      ...milestones(parcel),
      paymentStatus: parcel.paymentStatus,
      novaPostTrackingNumber: parcel.novaPostTrackingNumber,
    };
  }
}
