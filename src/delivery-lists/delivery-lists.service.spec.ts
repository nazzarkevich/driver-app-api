import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  DeliveryListsService,
  positiveDeliveryId,
} from './delivery-lists.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AssignDeliveryParcelsDto, SaveDeliveryListDto } from './contracts';

const revision = randomUUID();
const actor: any = {
  id: 7,
  businessId: 3,
  type: 'Manager',
  isAdmin: false,
  isSuperAdmin: false,
};
function setup() {
  const list = {
    id: 21,
    journeyId: 11,
    businessId: 3,
    name: 'Львів',
    kind: 'Custom',
    responsibleUserId: null,
    responsible: null,
  };
  const journey = {
    id: 11,
    businessId: 3,
    status: 'InTransit',
    isArchived: false,
    closedAt: null,
    deliveryListsRevision: revision,
    driverProfiles: [{ userId: 7 }],
  };
  const tx: any = {
    business: { findFirst: jest.fn().mockResolvedValue({ id: 3 }) },
    journey: {
      findFirst: jest.fn().mockResolvedValue(journey),
      findUniqueOrThrow: jest.fn().mockResolvedValue(journey),
    },
    journeyDeliveryList: {
      findMany: jest.fn().mockResolvedValue([list]),
      findFirst: jest.fn().mockResolvedValue(list),
      create: jest.fn().mockResolvedValue(list),
      update: jest.fn().mockResolvedValue(list),
      delete: jest.fn(),
    },
    parcel: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn(),
    },
    user: {
      findFirst: jest.fn().mockResolvedValue({ id: 15 }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    auditLog: { create: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const prisma: any = { $transaction: jest.fn((action) => action(tx)) };
  return {
    service: new DeliveryListsService(prisma),
    tx,
    journey,
    list,
    prisma,
  };
}
describe('shared company delivery lists', () => {
  it('returns the same persisted lists for two company staff accounts without a creator filter', async () => {
    const { service, tx } = setup();
    const first = await service.lists(11, actor, '3');
    const second = await service.lists(11, { ...actor, id: 8 }, '3');
    expect(first).toEqual(second);
    expect(first.items[0].name).toBe('Львів');
    expect(tx.journeyDeliveryList.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { journeyId: 11, businessId: 3 } }),
    );
  });
  it('rejects another company and keeps scoped superadmin access read-only', async () => {
    const { service } = setup();
    await expect(service.lists(11, actor, '4')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.save(
        11,
        undefined,
        { name: 'Львів', responsibleUserId: null, expectedRevision: revision },
        { ...actor, isSuperAdmin: true },
        '4',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it.each([
    { closedAt: new Date() },
    { isArchived: true },
    { status: 'Cancelled' },
  ])('rejects edits when journey is not writable: %o', async (state) => {
    const { service, journey, tx } = setup();
    Object.assign(journey, state);
    await expect(
      service.assign(
        11,
        {
          targetListId: null,
          parcels: [{ id: 1, membershipVersion: randomUUID() }],
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.parcel.updateMany).not.toHaveBeenCalled();
  });
  it('allows list creation, metadata edits, parcel regrouping and deletion after journey completion', async () => {
    const { service, journey, tx } = setup();
    journey.status = 'Completed';
    const body = {
      name: 'Updated list',
      responsibleUserId: 15,
      expectedRevision: revision,
    };
    await service.save(11, undefined, body, actor);
    await service.save(11, 21, body, actor);
    expect(tx.journeyDeliveryList.create).toHaveBeenCalled();
    expect(tx.journeyDeliveryList.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: { name: 'Updated list', responsibleUserId: 15 },
    });
    const version = randomUUID();
    tx.parcel.findMany.mockResolvedValue([
      { id: 1, deliveryListId: null, deliveryListMembershipVersion: version },
    ]);
    await service.assign(
      11,
      { targetListId: 21, parcels: [{ id: 1, membershipVersion: version }] },
      actor,
    );
    expect(tx.parcel.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data: { deliveryListId: 21 },
    });
    await service.remove(11, 21, revision, actor);
    expect(tx.journeyDeliveryList.delete).toHaveBeenCalledWith({
      where: { id: 21 },
    });
    expect(journey.status).toBe('Completed');
    for (const [{ data }] of tx.parcel.updateMany.mock.calls) {
      expect(Object.keys(data)).toEqual(['deliveryListId']);
    }
    expect(tx.auditLog.create).toHaveBeenCalledTimes(4);
  });
  it('keeps revision and driver permissions enforced on completed journeys', async () => {
    const { service, journey, tx } = setup();
    journey.status = 'Completed';
    const body = {
      name: 'After completion',
      responsibleUserId: null,
      expectedRevision: revision,
    };
    await expect(
      service.save(11, 21, body, { ...actor, type: 'InternationalDriver' }),
    ).resolves.toHaveProperty('id', 21);
    tx.journeyDeliveryList.update.mockClear();
    await expect(
      service.save(11, 21, body, {
        ...actor,
        type: 'InternationalDriver',
        id: 8,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.save(11, 21, { ...body, expectedRevision: randomUUID() }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.journeyDeliveryList.update).not.toHaveBeenCalled();
  });
  it('allows assigned drivers but rejects an unassigned driver', async () => {
    const { service } = setup();
    await expect(
      service.save(
        11,
        undefined,
        { name: 'Львів', responsibleUserId: null, expectedRevision: revision },
        { ...actor, type: 'InternationalDriver' },
      ),
    ).resolves.toHaveProperty('id', 21);
    await expect(
      service.save(
        11,
        undefined,
        { name: 'Львів', responsibleUserId: null, expectedRevision: revision },
        { ...actor, id: 8, type: 'InternationalDriver' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('checks the journey revision before writing or recording audit events', async () => {
    const { service, tx } = setup();
    await expect(
      service.save(
        11,
        undefined,
        {
          name: 'Львів',
          responsibleUserId: null,
          expectedRevision: randomUUID(),
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.journeyDeliveryList.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
  it('keeps an existing inactive responsible assignment but validates a newly selected staff member', async () => {
    const { service, tx, list } = setup();
    list.responsibleUserId = 15;
    await service.save(
      11,
      21,
      { name: 'Львів', responsibleUserId: 15, expectedRevision: revision },
      actor,
    );
    expect(tx.user.findFirst).not.toHaveBeenCalled();
    tx.user.findFirst.mockResolvedValue(null);
    await expect(
      service.save(
        11,
        21,
        { name: 'Львів', responsibleUserId: 16, expectedRevision: revision },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessId: 3,
          id: 16,
          staffApprovalStatus: 'Approved',
          isBlocked: false,
        }),
      }),
    );
  });
  it('rejects a stale mixed selection before making any partial move', async () => {
    const { service, tx } = setup();
    const version = randomUUID();
    tx.parcel.findMany.mockResolvedValue([
      { id: 1, deliveryListMembershipVersion: version, deliveryListId: 21 },
      {
        id: 2,
        deliveryListMembershipVersion: randomUUID(),
        deliveryListId: 21,
      },
    ]);
    await expect(
      service.assign(
        11,
        {
          targetListId: null,
          parcels: [
            { id: 1, membershipVersion: version },
            { id: 2, membershipVersion: version },
          ],
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.parcel.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
  it('does not mutate no-op memberships and moves a valid selection in a serializable transaction', async () => {
    const { service, tx, prisma } = setup();
    const version = randomUUID();
    tx.parcel.findMany.mockResolvedValue([
      { id: 1, deliveryListMembershipVersion: version, deliveryListId: null },
    ]);
    await service.assign(
      11,
      { targetListId: null, parcels: [{ id: 1, membershipVersion: version }] },
      actor,
    );
    expect(tx.parcel.updateMany).not.toHaveBeenCalled();
    await service.assign(
      11,
      { targetListId: 21, parcels: [{ id: 1, membershipVersion: version }] },
      actor,
    );
    expect(tx.parcel.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data: { deliveryListId: 21 },
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
    expect(tx.auditLog.create).toHaveBeenCalled();
  });
  it('protects system lists, including rename and deletion', async () => {
    const { service, list, tx } = setup();
    list.kind = 'NovaPost';
    await expect(
      service.remove(11, 21, revision, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.save(
        11,
        21,
        {
          name: 'Renamed',
          responsibleUserId: null,
          expectedRevision: revision,
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.journeyDeliveryList.delete).not.toHaveBeenCalled();
  });
  it('filters and paginates candidates on the server and resolves only scoped live selection IDs', async () => {
    const { service, tx } = setup();
    await service.parcels(
      11,
      undefined,
      { page: 2, search: 'Львів', excludeListId: 21 },
      actor,
    );
    expect(tx.parcel.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 15,
        take: 15,
        where: expect.objectContaining({
          journeyId: 11,
          businessId: 3,
          isDeleted: false,
          AND: expect.any(Array),
          OR: [{ deliveryListId: null }, { deliveryListId: { not: 21 } }],
        }),
      }),
    );
    await service.selection(11, [1, 2], actor);
    expect(tx.parcel.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          id: { in: [1, 2] },
          journeyId: 11,
          businessId: 3,
          isDeleted: false,
        },
      }),
    );
  });
});
describe('delivery write validation', () => {
  it.each(['0', '-1', '1.5', '1e2', '9007199254740992'])(
    'rejects invalid path IDs %s',
    (id) => expect(() => positiveDeliveryId(id)).toThrow(BadRequestException),
  );
  it('rejects empty names, missing nullable targets, malformed versions and duplicate selections', async () => {
    expect(
      await validate(
        plainToInstance(SaveDeliveryListDto, {
          name: '  ',
          expectedRevision: 'bad',
        }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(AssignDeliveryParcelsDto, {
          targetListId: null,
          parcels: [
            { id: 1, membershipVersion: revision },
            { id: 1, membershipVersion: revision },
          ],
        }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(AssignDeliveryParcelsDto, {
          targetListId: null,
          parcels: [{ id: 1, membershipVersion: revision }],
        }),
      ),
    ).toHaveLength(0);
  });
});
