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
    count: jest.fn(),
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
  const row = {
    trackingNumber: 'SLV123',
    senderId: 12,
    deliveryStatus: 'InTransit',
    createdAt: new Date('2026-11-01'),
    weight: '4.5',
    price: '20',
    paymentCurrency: 'GBP',
    originSnapshot: { city: 'London', street: 'private' },
    destinationSnapshot: { cityName: 'Львів', contactPhone: 'private' },
    sender: { firstName: 'Me' },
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
            $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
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
    parcel.count.mockResolvedValue(0);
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
    parcel.count.mockResolvedValue(3);
    expect((await get('home').expect(200)).body.state).toBe('empty');
    parcel.findMany.mockResolvedValue([
      row,
      { ...row, senderId: 4, trackingNumber: 'SLV456' },
    ]);
    const { body } = await get('home').expect(200);
    expect(body).toMatchObject({
      state: 'active',
      historyCount: 3,
      activeParcels: [
        { direction: 'sent', origin: 'London', destination: 'Львів' },
        { direction: 'received' },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(
      /private|Olha|senderId|price|counterparty/,
    );
    const [owner, active] = parcel.findMany.mock.calls[0][0].where.AND;
    expect(owner).toEqual(scope);
    expect(active).toEqual({
      isArchived: false,
      deliveryStatus: {
        in: [
          'AwaitingPickup',
          'PickedUp',
          'AtOriginWarehouse',
          'InTransit',
          'AtDestinationWarehouse',
          'AtNovaPostWarehouse',
        ],
      },
    });
    expect(parcel.count.mock.calls[0][0].where.AND).toEqual([
      scope,
      {
        OR: [
          { isArchived: true },
          { deliveryStatus: { notIn: active.deliveryStatus.in } },
        ],
      },
    ]);
  });

  it('scopes filters and counts and paginates history independently', async () => {
    parcel.findMany.mockResolvedValue([row]);
    parcel.count
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(9);
    const { body } = await get(
      'parcels?tab=history&search=Olha&status=Delivered&from=2026-11-01&to=2026-11-30&page=2&limit=3&customerProfileId=4',
    ).expect(200);
    expect(body).toMatchObject({
      items: [{ counterparty: 'Olha Test' }],
      page: 2,
      limit: 3,
      total: 7,
      activeCount: 2,
      historyCount: 9,
    });
    const args = parcel.findMany.mock.calls[0][0];
    expect(args).toMatchObject({
      skip: 3,
      take: 3,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(args.where.AND[0]).toEqual(scope);
    expect(args.where.AND[2].AND).toEqual([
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
    for (const [args] of parcel.count.mock.calls)
      expect(args.where.AND[0]).toEqual(scope);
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
  it('scopes a single parcel and omits staff and address data', async () => {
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
    expect(JSON.stringify(body)).not.toMatch(/private|batchId|senderId/);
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
    expect(parcel.findMany.mock.calls[0][0].where.AND[1].isArchived).toBe(
      false,
    );
  });
});
