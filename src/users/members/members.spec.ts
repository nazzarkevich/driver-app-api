import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { PrismaService } from 'src/prisma/prisma.service';
import { CustomerPhonePortalService } from '../auth/customer-phone-portal.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';

describe('member parcels', () => {
  const original = process.env.CUSTOMER_PHONE_PORTAL_ORIGIN;
  const origin = 'https://portal.test';
  const parcel = {
    findMany: jest.fn(),
    findFirst: jest.fn(),
  };
  const scope = {
    businessId: 7,
    isDeleted: false,
    OR: [{ senderId: 12 }, { recipientId: 12 }],
  };
  const memberSession = jest.fn(async (token: string) => {
    if (token !== 'valid') throw new UnauthorizedException();
    return { id: 99, customerProfileId: 12, businessId: 7 };
  });
  const auditLog = { findMany: jest.fn() };
  const row = {
    id: 88,
    trackingNumber: 'SLV123',
    senderId: 12,
    deliveryStatus: 'InTransit',
    createdAt: new Date('2026-11-01'),
    weight: '4.5',
    price: '20',
    paymentCurrency: 'GBP',
    originSnapshot: {
      city: 'London',
      street: 'Park Road',
      building: '24',
      flat: '2',
      postcode: 'SW19 2AB',
      countryIsoCode: 'GB',
      note: 'private',
    },
    destinationType: 'NovaPostWarehouse',
    destinationSnapshot: {
      type: 'NovaPostWarehouse',
      cityName: 'Львів',
      warehouseNumber: '18',
      shortAddress: 'вул. Шевченка, 24',
      contactName: 'Ольга Іваненко',
      contactPhone: 'private',
    },
    sender: { firstName: 'Olena', lastName: 'Koval' },
    recipient: { firstName: 'Olha', lastName: 'Test' },
    pickedUpAt: new Date('2026-11-02'),
    deliveredAt: null,
    paymentStatus: 'Paid',
    statusTransitions: [
      {
        toStatus: 'InTransit',
        createdAt: new Date('2026-11-03'),
        batchId: 'a',
        isCorrection: false,
        reason: 'private',
      },
    ],
  };
  let app: INestApplication;
  beforeAll(async () => {
    process.env.CUSTOMER_PHONE_PORTAL_ORIGIN = origin;
    const module = await Test.createTestingModule({
      controllers: [MembersController],
      providers: [
        MembersService,
        { provide: CustomerPhonePortalService, useValue: { memberSession } },
        {
          provide: PrismaService,
          useValue: {
            parcel,
            auditLog,
            $transaction: (run: (tx: unknown) => unknown) => run({ parcel }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  afterAll(async () => {
    if (original === undefined) delete process.env.CUSTOMER_PHONE_PORTAL_ORIGIN;
    else process.env.CUSTOMER_PHONE_PORTAL_ORIGIN = original;
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    parcel.findMany.mockResolvedValue([]);
    parcel.findFirst.mockResolvedValue(null);
  });
  const get = (path: string) =>
    request(app.getHttpServer())
      .get('/members/' + path)
      .set('Origin', origin)
      .set('Cookie', '__Host-solovey-access=valid');

  it.each(['home', 'parcels', 'parcels/SLV123'])(
    'requires origin and cookie for %s',
    async (path) => {
      await get(path).set('Origin', 'https://other.test').expect(403);
      await get(path).set('Cookie', '').expect(401);
      expect(parcel.findMany).not.toHaveBeenCalled();
      expect(parcel.findFirst).not.toHaveBeenCalled();
    },
  );

  it('distinguishes first, empty, and all active parcels without profile data', async () => {
    expect((await get('home').expect(200)).body.state).toBe('first_parcel');
    parcel.findMany.mockResolvedValueOnce([
      { ...row, deliveryStatus: 'Delivered' },
    ]);
    expect((await get('home').expect(200)).body.state).toBe('empty');
    parcel.findMany.mockResolvedValue([
      row,
      {
        ...row,
        id: 89,
        senderId: 4,
        trackingNumber: 'SLV456',
        destinationType: 'CustomerAddress',
        destinationSnapshot: { city: 'London' },
        destinationAddress: { country: { isoCode: 'GB' } },
      },
    ]);
    const { body } = await get('home').expect(200);
    expect(body).toMatchObject({
      state: 'active',
      historyCount: 0,
      activeParcels: [
        {
          direction: 'sent',
          origin: 'London',
          destination: 'Львів',
          routeToUk: false,
        },
        { direction: 'received', routeToUk: true },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(
      /private|Olha|senderId|price|counterparty/,
    );
    expect(parcel.findMany.mock.calls[0][0].where).toEqual(scope);
    expect(parcel.findMany.mock.calls.at(-1)[0].where).toEqual({
      ...scope,
      id: { in: [88, 89] },
    });
  });

  it('scopes filters and counts and paginates history independently', async () => {
    const history = Array.from({ length: 7 }, (_, i) => ({
      ...row,
      id: 100 - i,
      trackingNumber: 'SLV' + (100 - i),
      deliveryStatus: 'Delivered',
    }));
    parcel.findMany
      .mockResolvedValueOnce([...history, row])
      .mockResolvedValueOnce(history)
      .mockResolvedValueOnce(history.slice(3, 6));
    const { body } = await get(
      'parcels?tab=history&search=Olha&status=Delivered&from=2026-11-01&to=2026-11-30&page=2&limit=3&customerProfileId=4',
    ).expect(200);
    expect(body).toMatchObject({
      items: ['SLV97', 'SLV96', 'SLV95'].map((trackingNumber) => ({
        trackingNumber,
        counterparty: 'Olha Test',
      })),
      page: 2,
      limit: 3,
      total: 7,
      activeCount: 1,
      historyCount: 7,
    });
    const [index, filtered, page] = parcel.findMany.mock.calls.map(
      ([args]) => args,
    );
    expect(index.where).toEqual(scope);
    expect(index.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(page.where).toEqual({ ...scope, id: { in: [97, 96, 95] } });
    expect(filtered.where.AND).toEqual([
      scope,
      { deliveryStatus: 'Delivered' },
      {
        createdAt: { gte: new Date('2026-11-01'), lt: new Date('2026-12-01') },
      },
      {
        OR: expect.arrayContaining([
          { trackingNumber: { contains: 'Olha', mode: 'insensitive' } },
        ]),
      },
    ]);
  });
  it.each([
    'page=0',
    'limit=51',
    'tab=all',
    'status=bad',
    'from=2026-02-30',
    'from=2026-02-01&to=2025-01-01',
  ])('rejects invalid filters %s', async (query) => {
    await get('parcels?' + query).expect(400);
    expect(parcel.findMany).not.toHaveBeenCalled();
  });
  it('scopes a single parcel and exposes shipment addresses without staff metadata or private fields', async () => {
    parcel.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
    await get('parcels/OTHER').expect(404);
    expect(parcel.findFirst.mock.calls[0][0].where).toEqual({
      ...scope,
      trackingNumber: 'OTHER',
    });
    const { body } = await get('parcels/SLV123').expect(200);
    expect(body.timeline.map((t) => t.status)).toEqual([
      'PickedUp',
      'InTransit',
    ]);
    expect(body.sender).toEqual({
      name: 'Olena Koval',
      address: 'Park Road, 24, кв. 2, London, SW19 2AB, Велика Британія',
    });
    expect(body.recipient).toEqual({
      name: 'Ольга Іваненко',
      address: 'Нова пошта, відділення № 18, вул. Шевченка, 24, Львів, Україна',
    });
    expect(JSON.stringify(body)).not.toMatch(/private|batchId|senderId/);
  });

  it('reads the latest damage timestamp for the scoped parcel', async () => {
    parcel.findFirst.mockResolvedValueOnce({ ...row, isDamaged: true });
    auditLog.findMany.mockResolvedValueOnce([
      {
        entityId: '88',
        createdAt: new Date('2026-11-06'),
      },
    ]);
    const { body } = await get('parcels/SLV123').expect(200);
    expect(body).toMatchObject({
      issue: 'damaged',
      damagedAt: '2026-11-06T00:00:00.000Z',
    });
    expect(auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessId: 7,
          entityId: { in: ['88'] },
        }),
        select: { entityId: true, createdAt: true },
      }),
    );
  });

  it('recognizes a legacy lost parcel without querying damage reports', async () => {
    parcel.findFirst.mockResolvedValueOnce({ ...row, isLost: true });
    const { body } = await get('parcels/SLV123').expect(200);
    expect(body).toMatchObject({ issue: 'lost', damagedAt: null });
    expect(auditLog.findMany).not.toHaveBeenCalled();
  });

  it('shows dispatch in tracking and accepts the active status filter', async () => {
    const dispatched = {
      ...row,
      deliveryStatus: 'OutForDelivery',
      statusTransitions: [
        ...row.statusTransitions,
        {
          toStatus: 'OutForDelivery',
          createdAt: new Date('2026-11-04'),
          batchId: 'dispatch',
        },
      ],
    };
    parcel.findFirst.mockResolvedValueOnce(dispatched);
    const { body } = await get('parcels/SLV123').expect(200);
    expect(body.deliveryStatus).toBe('OutForDelivery');
    expect(body.timeline.at(-1)).toMatchObject({ status: 'OutForDelivery' });
    await get('parcels?tab=active&status=OutForDelivery').expect(200);
  });

  it('does not include reversed status changes in the timeline', async () => {
    parcel.findFirst.mockResolvedValueOnce({
      ...row,
      statusTransitions: [
        ...row.statusTransitions,
        {
          toStatus: 'Delivered',
          createdAt: new Date('2026-11-04'),
          batchId: 'b',
        },
        {
          toStatus: 'InTransit',
          createdAt: new Date('2026-11-05'),
          batchId: 'c',
          reversesBatchId: 'b',
        },
      ],
    });
    const { body } = await get('parcels/SLV123').expect(200);
    expect(body.timeline.map((t) => t.status)).toEqual([
      'PickedUp',
      'InTransit',
    ]);
  });

  it('defaults to active parcels and shows the sender for received parcels', async () => {
    parcel.findMany.mockResolvedValue([
      { ...row, senderId: 45, sender: { firstName: 'Jane' } },
    ]);
    const { body } = await get('parcels').expect(200);
    expect(body).toMatchObject({
      page: 1,
      limit: 6,
      items: [{ counterparty: 'Jane', direction: 'received' }],
    });
    expect(parcel.findMany.mock.calls[0][0].where).toEqual(scope);
  });

  it('groups before pagination and searches by a secondary tracking number', async () => {
    const first = { ...row, groupId: 'group' };
    const second = {
      ...first,
      id: 89,
      trackingNumber: 'SLV456',
      deliveryStatus: 'Delivered',
      weight: '2.25',
      price: '9.99',
    };
    const single = { ...row, id: 87, trackingNumber: 'SLV789' };
    const rows = [second, first, single];
    parcel.findMany
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([second, first])
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([single])
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([second])
      .mockResolvedValueOnce([first, second]);
    const { body: page } = await get('parcels?limit=1').expect(200);
    expect(page).toMatchObject({
      total: 2,
      activeCount: 2,
      historyCount: 0,
      items: [
        {
          trackingNumber: 'SLV123',
          groupSize: 2,
          deliveredCount: 1,
          mixedStatus: true,
          deliveryStatus: 'InTransit',
          weight: '6.75',
          price: '29.99',
        },
      ],
    });
    expect(
      (await get('parcels?limit=1&page=2').expect(200)).body.items[0]
        .trackingNumber,
    ).toBe('SLV789');
    const { body: search } = await get('parcels?search=SLV456').expect(200);
    expect(search.total).toBe(1);
    expect(search.items).toEqual(page.items);
    expect(parcel.findMany.mock.calls.at(-1)[0].where).toEqual({
      ...scope,
      id: { in: [88, 89] },
    });
  });

  it('shows one active card and keeps mixed groups out of history', async () => {
    const first = { ...row, groupId: 'group' };
    const second = { ...first, id: 89, deliveryStatus: 'Delivered' };
    const archived = { ...row, id: 90, isArchived: true };
    parcel.findMany
      .mockResolvedValueOnce([archived, second, first])
      .mockResolvedValueOnce([first, second]);
    const { body } = await get('home').expect(200);
    expect(body.activeParcels).toHaveLength(1);
    expect(body.activeParcels[0]).toMatchObject({
      groupSize: 2,
      deliveredCount: 1,
      deliveryStatus: 'InTransit',
    });
    expect(body.historyCount).toBe(1);
  });

  it('counts completed groups once and avoids summing different currencies', async () => {
    const first = { ...row, groupId: 'group', deliveryStatus: 'Delivered' };
    const second = {
      ...first,
      id: 89,
      trackingNumber: 'SLV456',
      paymentCurrency: 'UAH',
    };
    parcel.findMany.mockResolvedValue([second, first]);
    const { body } = await get('parcels?tab=history').expect(200);
    expect(body).toMatchObject({
      activeCount: 0,
      historyCount: 1,
      total: 1,
      items: [
        {
          groupSize: 2,
          deliveredCount: 2,
          mixedStatus: false,
          currency: null,
          price: null,
        },
      ],
    });
  });

  it('resolves any seat to the same scoped breakdown without leaking internal group data', async () => {
    const first = { ...row, groupId: 'group' };
    const second = {
      ...first,
      id: 89,
      trackingNumber: 'SLV456',
      deliveryStatus: 'Lost',
      weight: '2',
    };
    parcel.findFirst.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    parcel.findMany.mockResolvedValue([first, second]);
    const { body } = await get('parcels/SLV456').expect(200);
    expect(body).toEqual((await get('parcels/SLV123').expect(200)).body);
    expect(body).toMatchObject({
      groupSize: 2,
      issue: 'lost',
      weight: '6.5',
      seats: [
        { trackingNumber: 'SLV123', weight: '4.5' },
        { trackingNumber: 'SLV456', issue: 'lost', weight: '2' },
      ],
    });
    expect(body.seats[0].timeline).toHaveLength(2);
    expect(parcel.findMany.mock.calls[0][0].where).toEqual({
      ...scope,
      groupId: 'group',
    });
    expect(JSON.stringify(body)).not.toMatch(
      /private|groupId|senderId|batchId/,
    );
  });
});
