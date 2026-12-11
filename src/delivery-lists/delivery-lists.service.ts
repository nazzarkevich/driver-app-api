import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { UserRequestType } from 'src/users/decorators/current-user.decorator';
import { resolveBusinessScope } from 'src/common/business-scope';
import {
  AssignDeliveryParcelsDto,
  DeliveryPageQuery,
  SaveDeliveryListDto,
} from './contracts';
import {
  deliveryInclude,
  deliveryTotals,
  projectDeliveryParcels,
  staffName,
} from './projection';

type Tx = Prisma.TransactionClient;
export const deliveryConflict = () =>
  new ConflictException({
    code: 'DELIVERY_LIST_CONFLICT',
    message: 'Delivery lists changed; review and retry',
  });
export function positiveDeliveryId(value: string) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new BadRequestException('Invalid ID');
  return Number(value);
}
export function paginate<T>(
  items: T[],
  totalCount: number,
  currentPage: number,
) {
  const pageCount = Math.ceil(totalCount / 15);
  return {
    items,
    totalCount,
    currentPage,
    pageCount,
    isFirstPage: currentPage === 1,
    isLastPage: currentPage >= pageCount,
    previousPage: currentPage > 1 ? currentPage - 1 : null,
    nextPage: currentPage < pageCount ? currentPage + 1 : null,
  };
}
@Injectable()
export class DeliveryListsService {
  constructor(private readonly prisma: PrismaService) {}

  private async access(
    tx: Tx,
    journeyId: number,
    actor: UserRequestType,
    requested: string | undefined,
    write: boolean,
  ) {
    const businessId = resolveBusinessScope(actor, requested);
    if (write && businessId !== actor.businessId)
      throw new ForbiddenException('Foreign business is read-only');
    const business = await tx.business.findFirst({
      where: { id: businessId, isActive: true },
      select: { id: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    if (write)
      await tx.$queryRaw`SELECT id FROM "Journey" WHERE id = ${journeyId} AND "businessId" = ${businessId} FOR UPDATE`;
    const journey = await tx.journey.findFirst({
      where: { id: journeyId, businessId, isDeleted: false },
      include: {
        driverProfiles: { select: { userId: true } },
        startCountry: true,
        endCountry: true,
      },
    });
    if (!journey) throw new NotFoundException('Journey not found');
    if (write) {
      if (
        journey.closedAt ||
        journey.isArchived ||
        !['Scheduled', 'InTransit', 'Completed'].includes(journey.status)
      )
        throw deliveryConflict();
      const manager =
        actor.isAdmin ||
        actor.isSuperAdmin ||
        ['Manager', 'Moderator'].includes(actor.type);
      const assigned =
        actor.type === 'InternationalDriver' &&
        journey.driverProfiles.some((driver) => driver.userId === actor.id);
      if (!manager && !assigned)
        throw new ForbiddenException('Cannot edit journey delivery lists');
    }
    return journey;
  }
  private async transaction<T>(
    write: boolean,
    action: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(action, {
        isolationLevel: write
          ? Prisma.TransactionIsolationLevel.Serializable
          : Prisma.TransactionIsolationLevel.RepeatableRead,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2034', 'P2002', 'P2003'].includes(error.code)
      )
        throw deliveryConflict();
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2010' &&
        ['40001', '40P01'].includes(String(error.meta?.code))
      )
        throw deliveryConflict();
      throw error;
    }
  }
  private async summary(tx: Tx, journeyId: number, businessId: number) {
    const [journey, lists, records] = await Promise.all([
      tx.journey.findUniqueOrThrow({
        where: { id: journeyId },
        select: { deliveryListsRevision: true },
      }),
      tx.journeyDeliveryList.findMany({
        where: { journeyId, businessId },
        include: { responsible: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      tx.parcel.findMany({
        where: { journeyId, businessId, isDeleted: false },
        include: deliveryInclude,
        orderBy: { id: 'asc' },
      }),
    ]);
    const parcels = await projectDeliveryParcels(tx, records);
    return {
      revision: journey.deliveryListsRevision,
      items: lists.map((list) => ({
        id: list.id,
        name: list.name,
        kind: list.kind,
        responsible: list.responsible
          ? { id: list.responsible.id, name: staffName(list.responsible) }
          : null,
        ...deliveryTotals(
          parcels.filter((parcel) => parcel.listId === list.id),
        ),
      })),
      unassigned: deliveryTotals(
        parcels.filter((parcel) => parcel.listId === null),
      ),
    };
  }
  lists(journeyId: number, actor: UserRequestType, business?: string) {
    return this.transaction(false, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, false);
      return this.summary(tx, journeyId, journey.businessId);
    });
  }
  private async requireList(
    tx: Tx,
    journeyId: number,
    businessId: number,
    listId: number,
  ) {
    const list = await tx.journeyDeliveryList.findFirst({
      where: { id: listId, journeyId, businessId },
    });
    if (!list) throw new NotFoundException('Delivery list not found');
    return list;
  }
  private staffWhere(businessId: number, search = ''): Prisma.UserWhereInput {
    return {
      businessId,
      isDeleted: false,
      isBlocked: false,
      staffApprovalStatus: 'Approved',
      AND: [
        {
          OR: [
            {
              type: {
                in: [
                  'Manager',
                  'Moderator',
                  'InternationalDriver',
                  'ParcelCourier',
                ],
              },
            },
            { isAdmin: true },
            { isSuperAdmin: true },
          ],
        },
        ...search
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((term) => ({
            OR: ['firstName', 'lastName', 'email'].map((key) => ({
              [key]: { contains: term, mode: 'insensitive' },
            })),
          })),
      ],
    };
  }
  staff(
    journeyId: number,
    actor: UserRequestType,
    query: DeliveryPageQuery,
    business?: string,
  ) {
    return this.transaction(false, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, true);
      const where = this.staffWhere(journey.businessId, query.search);
      const [count, people] = await Promise.all([
        tx.user.count({ where }),
        tx.user.findMany({
          where,
          select: { id: true, firstName: true, lastName: true, email: true },
          orderBy: [{ lastName: 'asc' }, { id: 'asc' }],
          skip: (query.page - 1) * 15,
          take: 15,
        }),
      ]);
      return paginate(
        people.map((person) => ({ id: person.id, name: staffName(person) })),
        count,
        query.page,
      );
    });
  }
  save(
    journeyId: number,
    listId: number | undefined,
    body: SaveDeliveryListDto,
    actor: UserRequestType,
    business?: string,
  ) {
    return this.transaction(true, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, true);
      if (journey.deliveryListsRevision !== body.expectedRevision)
        throw deliveryConflict();
      const list = listId
        ? await this.requireList(tx, journeyId, journey.businessId, listId)
        : null;
      if (list?.kind === 'NovaPost' && body.name !== list.name)
        throw new BadRequestException('System list cannot be renamed');
      if (
        body.responsibleUserId !== null &&
        body.responsibleUserId !== list?.responsibleUserId
      ) {
        const responsible = await tx.user.findFirst({
          where: {
            ...this.staffWhere(journey.businessId),
            id: body.responsibleUserId,
          },
          select: { id: true },
        });
        if (!responsible)
          throw new BadRequestException(
            'Responsible staff member is unavailable',
          );
      }
      const data = {
        name: body.name,
        responsibleUserId: body.responsibleUserId,
      };
      const saved = list
        ? await tx.journeyDeliveryList.update({ where: { id: list.id }, data })
        : await tx.journeyDeliveryList.create({
            data: { ...data, journeyId, businessId: journey.businessId },
          });
      await this.audit(
        tx,
        actor,
        journeyId,
        saved.id,
        list ? AuditAction.UPDATE : AuditAction.CREATE,
        {
          name: body.name,
          responsibleUserId: body.responsibleUserId,
          previousName: list?.name ?? null,
          previousResponsibleUserId: list?.responsibleUserId ?? null,
        },
      );
      return (await this.summary(tx, journeyId, journey.businessId)).items.find(
        (item) => item.id === saved.id,
      );
    });
  }
  remove(
    journeyId: number,
    listId: number,
    expectedRevision: string,
    actor: UserRequestType,
    business?: string,
  ) {
    return this.transaction(true, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, true);
      if (journey.deliveryListsRevision !== expectedRevision)
        throw deliveryConflict();
      const list = await this.requireList(
        tx,
        journeyId,
        journey.businessId,
        listId,
      );
      if (list.kind !== 'Custom')
        throw new BadRequestException('System list cannot be deleted');
      await tx.$queryRaw`SELECT id FROM "Parcel" WHERE "deliveryListId" = ${listId} ORDER BY id FOR UPDATE`;
      const members = await tx.parcel.findMany({
        where: {
          deliveryListId: listId,
          journeyId,
          businessId: journey.businessId,
        },
        select: { id: true },
      });
      await tx.parcel.updateMany({
        where: {
          deliveryListId: listId,
          journeyId,
          businessId: journey.businessId,
        },
        data: { deliveryListId: null },
      });
      await tx.journeyDeliveryList.delete({ where: { id: listId } });
      await this.audit(tx, actor, journeyId, listId, AuditAction.DELETE, {
        name: list.name,
        parcelIds: members.map((parcel) => parcel.id),
      });
    });
  }
  assign(
    journeyId: number,
    body: AssignDeliveryParcelsDto,
    actor: UserRequestType,
    business?: string,
  ) {
    return this.transaction(true, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, true);
      if (body.targetListId !== null)
        await this.requireList(
          tx,
          journeyId,
          journey.businessId,
          body.targetListId,
        );
      const ids = body.parcels.map((parcel) => parcel.id);
      if (!ids.length || new Set(ids).size !== ids.length)
        throw new BadRequestException('Select unique parcels');
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "Parcel" WHERE id IN (${Prisma.join(ids)}) AND "journeyId" = ${journeyId} AND "businessId" = ${journey.businessId} ORDER BY id FOR UPDATE`,
      );
      const selected = await tx.parcel.findMany({
        where: {
          id: { in: ids },
          journeyId,
          businessId: journey.businessId,
          isDeleted: false,
        },
        select: {
          id: true,
          deliveryListMembershipVersion: true,
          deliveryListId: true,
        },
      });
      const expected = new Map(
        body.parcels.map((parcel) => [parcel.id, parcel.membershipVersion]),
      );
      if (
        selected.length !== ids.length ||
        selected.some(
          (parcel) =>
            expected.get(parcel.id) !== parcel.deliveryListMembershipVersion,
        )
      )
        throw deliveryConflict();
      const changed = selected.filter(
        (parcel) => parcel.deliveryListId !== body.targetListId,
      );
      if (!changed.length) return;
      await tx.parcel.updateMany({
        where: { id: { in: changed.map((parcel) => parcel.id) } },
        data: { deliveryListId: body.targetListId },
      });
      await this.audit(
        tx,
        actor,
        journeyId,
        body.targetListId,
        body.targetListId === null ? AuditAction.UNASSIGN : AuditAction.ASSIGN,
        {
          parcels: changed.map((parcel) => ({
            id: parcel.id,
            previousListId: parcel.deliveryListId,
          })),
          targetListId: body.targetListId,
        },
      );
    });
  }
  private parcelWhere(
    journeyId: number,
    businessId: number,
    query: DeliveryPageQuery,
    listId?: number | null,
  ): Prisma.ParcelWhereInput {
    const tokens = (query.search ?? '').trim().split(/\s+/).filter(Boolean);
    return {
      journeyId,
      businessId,
      isDeleted: false,
      ...(listId !== undefined
        ? { deliveryListId: listId }
        : query.excludeListId
          ? {
              OR: [
                { deliveryListId: null },
                { deliveryListId: { not: query.excludeListId } },
              ],
            }
          : {}),
      AND: tokens.map((term) => ({
        OR: [
          { trackingNumber: { contains: term, mode: 'insensitive' } },
          {
            recipient: {
              OR: [
                { firstName: { contains: term, mode: 'insensitive' } },
                { lastName: { contains: term, mode: 'insensitive' } },
              ],
            },
          },
          {
            destinationAddress: {
              OR: [
                { city: { contains: term, mode: 'insensitive' } },
                { village: { contains: term, mode: 'insensitive' } },
                { region: { contains: term, mode: 'insensitive' } },
              ],
            },
          },
          ...['city', 'cityName', 'village', 'region'].map((key) => ({
            destinationSnapshot: {
              path: [key],
              string_contains: term,
              mode: 'insensitive' as const,
            },
          })),
          {
            novaPostWarehouse: {
              cityName: { contains: term, mode: 'insensitive' },
            },
          },
          {
            customerNovaPostAddress: {
              warehouse: { cityName: { contains: term, mode: 'insensitive' } },
            },
          },
        ],
      })),
    };
  }
  parcels(
    journeyId: number,
    listId: number | null | undefined,
    query: DeliveryPageQuery,
    actor: UserRequestType,
    business?: string,
  ) {
    return this.transaction(false, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, false);
      if (typeof listId === 'number')
        await this.requireList(tx, journeyId, journey.businessId, listId);
      if (query.excludeListId)
        await this.requireList(
          tx,
          journeyId,
          journey.businessId,
          query.excludeListId,
        );
      const where = this.parcelWhere(
        journeyId,
        journey.businessId,
        query,
        listId,
      );
      const [count, records] = await Promise.all([
        tx.parcel.count({ where }),
        tx.parcel.findMany({
          where,
          include: deliveryInclude,
          orderBy: { id: 'asc' },
          skip: (query.page - 1) * 15,
          take: 15,
        }),
      ]);
      return paginate(
        await projectDeliveryParcels(tx, records),
        count,
        query.page,
      );
    });
  }
  selection(
    journeyId: number,
    parcelIds: number[],
    actor: UserRequestType,
    business?: string,
  ) {
    return this.transaction(false, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, false);
      const records = await tx.parcel.findMany({
        where: {
          id: { in: parcelIds },
          journeyId,
          businessId: journey.businessId,
          isDeleted: false,
        },
        include: deliveryInclude,
        orderBy: { id: 'asc' },
      });
      return await projectDeliveryParcels(tx, records);
    });
  }
  pdfData(
    journeyId: number,
    listId: number | null | undefined,
    actor: UserRequestType,
    business?: string,
  ) {
    return this.transaction(false, async (tx) => {
      const journey = await this.access(tx, journeyId, actor, business, false);
      if (typeof listId === 'number')
        await this.requireList(tx, journeyId, journey.businessId, listId);
      const summary = await this.summary(tx, journeyId, journey.businessId);
      const records = await tx.parcel.findMany({
        where: this.parcelWhere(
          journeyId,
          journey.businessId,
          { page: 1 },
          listId,
        ),
        include: deliveryInclude,
        orderBy: { id: 'asc' },
      });
      const parcels = await projectDeliveryParcels(tx, records);
      const lists = [
        ...summary.items,
        {
          id: null,
          name: 'Не розподілено',
          responsible: null,
          ...summary.unassigned,
        },
      ];
      return {
        journey,
        sections: lists
          .filter((list) => listId === undefined || list.id === listId)
          .map((list) => ({
            ...list,
            parcels: parcels.filter((parcel) => parcel.listId === list.id),
          })),
      };
    });
  }
  private audit(
    tx: Tx,
    actor: UserRequestType,
    journeyId: number,
    listId: number | null,
    action: AuditAction,
    details: Prisma.InputJsonObject,
  ) {
    return tx.auditLog.create({
      data: {
        businessId: actor.businessId,
        userId: actor.id,
        action,
        entityType: 'JourneyDeliveryList',
        entityId: listId === null ? null : String(listId),
        description: 'Updated journey delivery lists',
        metadata: { journeyId, ...details },
      },
    });
  }
}
