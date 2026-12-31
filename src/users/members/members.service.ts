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
  'OutForDelivery',
  'AtNovaPostWarehouse',
];
const indexFields = {
  id: true,
  groupId: true,
  isArchived: true,
  deliveryStatus: true,
  isLost: true,
  isDamaged: true,
} satisfies Prisma.ParcelSelect;
type SeatIndex = Prisma.ParcelGetPayload<{ select: typeof indexFields }>;
const orderBy: Prisma.ParcelOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];
const addressFields = {
  select: { city: true, village: true, country: { select: { isoCode: true } } },
};
const card = {
  ...indexFields,
  trackingNumber: true,
  senderId: true,
  deliveryStatus: true,
  createdAt: true,
  weight: true,
  originType: true,
  destinationType: true,
  originSnapshot: true,
  destinationSnapshot: true,
  originAddress: addressFields,
  destinationAddress: addressFields,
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

function filters({ customerProfileId }: MemberScope, query: ParcelQuery) {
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
  return conditions;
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

function countryCode(
  snapshot: Prisma.JsonValue,
  locationType: string,
  address?: { country: { isoCode: string } },
) {
  if (locationType === 'NovaPostWarehouse') return 'UA';
  if (
    snapshot &&
    typeof snapshot === 'object' &&
    !Array.isArray(snapshot) &&
    typeof snapshot.countryIsoCode === 'string'
  )
    return snapshot.countryIsoCode;
  return address?.country?.isoCode;
}

function routeToUk(p: Prisma.ParcelGetPayload<{ select: typeof card }>) {
  return (
    countryCode(
      p.destinationSnapshot,
      p.destinationType,
      p.destinationAddress,
    ) === 'GB' ||
    countryCode(p.originSnapshot, p.originType, p.originAddress) === 'UA'
  );
}

const detailAddress = {
  select: {
    ...addressFields.select,
    street: true,
    line1: true,
    line2: true,
    line3: true,
    postcode: true,
    building: true,
    block: true,
    flat: true,
    region: true,
    county: true,
  },
};
const detailWarehouse = {
  select: { cityName: true, warehouseNumber: true, shortAddress: true },
};

function addressSnapshot(snapshot: Prisma.JsonValue) {
  return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
    ? snapshot
    : null;
}

function contactName(
  person: { firstName: string; lastName: string },
  snapshot?: Prisma.JsonValue,
) {
  const saved = addressSnapshot(snapshot);
  if (
    saved?.type === 'NovaPostWarehouse' &&
    typeof saved.contactName === 'string' &&
    saved.contactName.trim()
  ) {
    return saved.contactName.trim();
  }
  return (
    [person.firstName?.trim(), person.lastName?.trim()]
      .filter(Boolean)
      .join(' ') || null
  );
}

const countryNames = new Intl.DisplayNames('uk-UA', {
  type: 'region',
  fallback: 'none',
});

function deliveryAddress(
  snapshot: Prisma.JsonValue,
  locationType: string,
  address: Prisma.AddressGetPayload<typeof detailAddress>,
  warehouse: Prisma.NovaPostWarehouseGetPayload<typeof detailWarehouse>,
) {
  const saved = addressSnapshot(snapshot);
  const code = countryCode(snapshot, locationType, saved ? undefined : address);
  const country =
    code && /^[A-Z]{2}$/i.test(code)
      ? countryNames.of(code.toUpperCase())
      : undefined;
  const format = (...parts: unknown[]) =>
    [
      ...new Set(
        parts
          .filter((part): part is string => typeof part === 'string')
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    ].join(', ') || null;
  if (
    locationType === 'NovaPostWarehouse' ||
    saved?.type === 'NovaPostWarehouse'
  ) {
    const data = saved ?? warehouse;
    if (!data) return null;
    const branch =
      typeof data.warehouseNumber === 'string' && data.warehouseNumber
        ? `Нова пошта, відділення № ${data.warehouseNumber}`
        : 'Нова пошта';
    return format(branch, data.shortAddress, data.cityName, country);
  }
  const data = saved ?? address;
  if (!data) return null;
  // Formatted postal lines already include any building, block, or flat supplied by the address provider.
  const lines = [data.line1, data.line2, data.line3].filter(
    (line): line is string => typeof line === 'string' && !!line.trim(),
  );
  const flat =
    typeof data.flat === 'string' && data.flat.trim()
      ? `кв. ${data.flat.trim()}`
      : null;
  const block =
    typeof data.block === 'string' && data.block.trim()
      ? `корп. ${data.block.trim()}`
      : null;
  const streetLines = lines.length
    ? lines
    : [format(data.street, data.building), block, flat];
  return format(
    ...streetLines,
    data.village,
    data.city,
    data.region,
    data.county,
    data.postcode,
    country,
  );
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
    counterparty: contactName(other),
    price: p.price.toString(),
    currency: p.selectedPrice?.currency || p.paymentCurrency || null,
  };
}

function isActive(seat: SeatIndex) {
  return !seat.isArchived && activeStatuses.includes(seat.deliveryStatus);
}

function issueFor(seat: SeatIndex) {
  if (seat.isLost || seat.deliveryStatus === 'Lost') return 'lost';
  return seat.isDamaged ? 'damaged' : null;
}

function groupSeats(rows: SeatIndex[]) {
  const groups = new Map<string | number, SeatIndex[]>();
  for (const row of rows) {
    const key = row.groupId ?? row.id;
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((seats) => ({
    seats: seats.sort((a, b) => a.id - b.id),
    active: seats.some(isActive),
  }));
}

function groupCard<T extends ReturnType<typeof parcelCard>>(
  seats: SeatIndex[],
  cards: T[],
) {
  const first = cards[0];
  if (cards.length === 1) return first;
  const active = seats.filter(isActive);
  // A completed seat must not mark the shipment delivered while others remain outstanding.
  const status = active.length
    ? activeStatuses.find((status) =>
        active.some((seat) => seat.deliveryStatus === status),
      )
    : (seats.find((seat) => seat.deliveryStatus !== 'Delivered')
        ?.deliveryStatus ?? 'Delivered');
  const deliveredCount = seats.filter(
    (seat) => seat.deliveryStatus === 'Delivered',
  ).length;
  const mixedStatus = seats.some(
    (seat) => seat.deliveryStatus !== first.deliveryStatus,
  );
  const issues = seats.map(issueFor);
  const issue = issues.includes('lost')
    ? 'lost'
    : issues.includes('damaged')
      ? 'damaged'
      : null;
  return {
    ...first,
    deliveryStatus: status,
    weight: cards
      .reduce((sum, card) => sum.plus(card.weight), new Prisma.Decimal(0))
      .toString(),
    groupSize: seats.length,
    deliveredCount,
    mixedStatus,
    issue,
  };
}

function groupSummary<T extends ReturnType<typeof parcelSummary>>(
  seats: SeatIndex[],
  cards: T[],
) {
  const group = groupCard(seats, cards);
  if (cards.length === 1) return group;
  const currency = cards.every((card) => card.currency === group.currency)
    ? group.currency
    : null;
  return {
    ...group,
    currency,
    price: currency
      ? cards
          .reduce((sum, card) => sum.plus(card.price), new Prisma.Decimal(0))
          .toString()
      : null,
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

  private async shipments(
    tx: Prisma.TransactionClient,
    member: MemberScope,
    query?: ParcelQuery,
  ) {
    const scope = owned(member);
    const conditions = query ? filters(member, query) : [];
    // Load only the fields needed for grouping. Fetch addresses and timelines for the selected page.
    const rows = await tx.parcel.findMany({
      where: scope,
      orderBy,
      select: indexFields,
    });
    const groups = groupSeats(rows);
    const activeCount = groups.filter((group) => group.active).length;
    const historyCount = groups.length - activeCount;
    const active = query?.tab !== 'history';
    let matches = groups.filter((group) => group.active === active);
    if (conditions.length) {
      const matched = await tx.parcel.findMany({
        where: { AND: [scope, ...conditions] },
        select: { id: true },
      });
      const ids = new Set(matched.map((row) => row.id));
      matches = matches.filter((group) =>
        group.seats.some((seat) => ids.has(seat.id)),
      );
    }
    const total = matches.length;
    const start = query ? (query.page - 1) * query.limit : 0;
    const page = query ? matches.slice(start, start + query.limit) : matches;
    const where = {
      ...scope,
      id: { in: page.flatMap((group) => group.seats.map((seat) => seat.id)) },
    };
    return { page, where, total, activeCount, historyCount };
  }

  async home(member: MemberScope) {
    return this.prisma.$transaction(
      async (tx) => {
        const { page, where, historyCount } = await this.shipments(tx, member);
        const rows = await tx.parcel.findMany({
          where,
          select: { ...card, ...events },
        });
        const byId = new Map(rows.map((row) => [row.id, row]));
        const activeParcels = page.map(({ seats }) => {
          const cards = seats.map((seat) => {
            const row = byId.get(seat.id);
            return {
              ...parcelCard(row, member),
              routeToUk: routeToUk(row),
              ...milestones(row),
            };
          });
          const group = groupCard(seats, cards);
          if (seats.length === 1) return group;
          // Show the pickup date only once every seat has been collected.
          const pickedUpAt = cards.every((card) => card.pickedUpAt)
            ? new Date(
                Math.max(...cards.map((card) => card.pickedUpAt.getTime())),
              )
            : null;
          return { ...group, pickedUpAt, deliveredAt: null, timeline: [] };
        });
        return {
          state: activeParcels.length
            ? 'active'
            : historyCount
              ? 'empty'
              : 'first_parcel',
          historyCount,
          activeParcels,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async parcels(member: MemberScope, query: ParcelQuery) {
    return this.prisma.$transaction(
      async (tx) => {
        const { page, where, total, activeCount, historyCount } =
          await this.shipments(tx, member, query);
        const rows = await tx.parcel.findMany({ where, select: summary });
        const byId = new Map(rows.map((row) => [row.id, row]));
        const items = page.map(({ seats }) =>
          groupSummary(
            seats,
            seats.map((seat) => parcelSummary(byId.get(seat.id), member)),
          ),
        );
        return {
          items,
          page: query.page,
          limit: query.limit,
          total,
          activeCount,
          historyCount,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async detail(member: MemberScope, trackingNumber: string) {
    const select = {
      ...summary,
      ...events,
      parcelType: true,
      originAddress: detailAddress,
      destinationAddress: detailAddress,
      originNovaPostWarehouse: detailWarehouse,
      novaPostWarehouse: detailWarehouse,
      paymentStatus: true,
      novaPostTrackingNumber: true,
    } satisfies Prisma.ParcelSelect;
    const scope = owned(member);
    const rows = await this.prisma.$transaction(
      async (tx) => {
        const parcel = await tx.parcel.findFirst({
          where: { ...scope, trackingNumber },
          select,
        });
        if (!parcel) throw new NotFoundException();
        if (!parcel.groupId) return [parcel];
        return tx.parcel.findMany({
          where: { ...scope, groupId: parcel.groupId },
          select,
          orderBy: { id: 'asc' },
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
    const damagedIds = rows
      .filter((row) => issueFor(row) === 'damaged')
      .map((row) => String(row.id));
    const reports = damagedIds.length
      ? await this.prisma.auditLog.findMany({
          where: {
            businessId: member.businessId,
            entityType: 'Parcel',
            entityId: { in: damagedIds },
            method: 'PARCEL_EVENT',
            metadata: { path: ['eventType'], equals: 'ParcelDamaged' },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          distinct: ['entityId'],
          select: { entityId: true, createdAt: true },
        })
      : [];
    const damagedAt = new Map(
      reports.map((report) => [report.entityId, report.createdAt]),
    );
    const seats = rows.map((parcel) => {
      const issue = issueFor(parcel);
      return {
        ...parcelSummary(parcel, member),
        ...milestones(parcel),
        routeToUk: routeToUk(parcel),
        issue,
        damagedAt: damagedAt.get(String(parcel.id)) ?? null,
        parcelType: parcel.parcelType,
        sender: {
          name: contactName(parcel.sender, parcel.originSnapshot),
          address: deliveryAddress(
            parcel.originSnapshot,
            parcel.originType,
            parcel.originAddress,
            parcel.originNovaPostWarehouse,
          ),
        },
        recipient: {
          name: contactName(parcel.recipient, parcel.destinationSnapshot),
          address: deliveryAddress(
            parcel.destinationSnapshot,
            parcel.destinationType,
            parcel.destinationAddress,
            parcel.novaPostWarehouse,
          ),
        },
        paymentStatus: parcel.paymentStatus,
        novaPostTrackingNumber: parcel.novaPostTrackingNumber,
      };
    });
    if (seats.length === 1) return seats[0];
    return {
      ...groupSummary(rows, seats),
      parcelType: null,
      paymentStatus: null,
      timeline: [],
      pickedUpAt: null,
      deliveredAt: null,
      damagedAt: null,
      novaPostTrackingNumber: null,
      seats,
    };
  }
}
