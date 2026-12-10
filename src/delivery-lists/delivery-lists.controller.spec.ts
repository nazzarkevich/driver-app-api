import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import request = require('supertest');
import { randomUUID } from 'crypto';
import { PermissionsGuard } from 'src/guards/permissions.guard';
import { DeliveryListsController } from './delivery-lists.controller';
import { DeliveryListsService } from './delivery-lists.service';
import { DeliveryPdfService } from './delivery-pdf.service';

const manager = {
  id: 7,
  businessId: 3,
  type: 'Manager',
  isAdmin: false,
  isSuperAdmin: false,
};
describe('delivery-list HTTP contract', () => {
  let app: INestApplication;
  let actor: any;
  let service: any;
  let renderer: any;
  beforeAll(async () => {
    service = {
      lists: jest.fn().mockResolvedValue({
        revision: randomUUID(),
        items: [],
        unassigned: {
          parcelCount: 0,
          places: 0,
          weightKg: 0,
          outstanding: [],
          hasUnknownBalance: false,
        },
      }),
      save: jest.fn().mockResolvedValue({ id: 1, name: 'Львів' }),
      assign: jest.fn().mockResolvedValue(undefined),
      pdfData: jest.fn().mockResolvedValue({ sections: [] }),
      parcels: jest.fn().mockResolvedValue({ items: [] }),
    };
    renderer = {
      render: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4\n%%EOF')),
    };
    const module = await Test.createTestingModule({
      controllers: [DeliveryListsController],
      providers: [
        { provide: DeliveryListsService, useValue: service },
        { provide: DeliveryPdfService, useValue: renderer },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((req, _res, next) => {
      req.currentUser = actor;
      next();
    });
    app.useGlobalGuards(new PermissionsGuard(new Reflector()));
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.listen(0, '127.0.0.1');
  });
  beforeEach(() => {
    actor = { ...manager };
    jest.clearAllMocks();
  });
  afterAll(async () => {
    await app.close();
  });
  it('serves shared lists to different company staff with the explicit business scope', async () => {
    const first = await request(app.getHttpServer())
      .get('/journeys/11/delivery-lists?businessId=3')
      .expect(200);
    actor = { ...manager, id: 8 };
    const second = await request(app.getHttpServer())
      .get('/journeys/11/delivery-lists?businessId=3')
      .expect(200);
    expect(first.body).toEqual(second.body);
    expect(service.lists).toHaveBeenLastCalledWith(11, actor, '3');
  });
  it('validates and trims creation input and rejects a malformed selection', async () => {
    const expectedRevision = randomUUID();
    await request(app.getHttpServer())
      .post('/journeys/11/delivery-lists?businessId=3')
      .send({ name: '  Львів  ', responsibleUserId: null, expectedRevision })
      .expect(201);
    expect(service.save).toHaveBeenCalledWith(
      11,
      undefined,
      expect.objectContaining({
        name: 'Львів',
        responsibleUserId: null,
        expectedRevision,
      }),
      actor,
      '3',
    );
    await request(app.getHttpServer())
      .post('/journeys/11/delivery-lists/assignments')
      .send({ targetListId: null, parcels: [] })
      .expect(400);
    expect(service.assign).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .post('/journeys/11/delivery-lists/assignments')
      .send({
        targetListId: null,
        parcels: [{ id: 1, membershipVersion: randomUUID() }],
      })
      .expect(204);
  });
  it('routes static PDF exports without parsing pdf as a list ID and returns a private PDF', async () => {
    const response = await request(app.getHttpServer())
      .get('/journeys/11/delivery-lists/pdf?businessId=3')
      .expect(200);
    expect(response.headers['content-type']).toBe('application/pdf');
    expect(response.headers['content-disposition']).toContain(
      'journey-11-delivery-lists.pdf',
    );
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(service.pdfData).toHaveBeenCalledWith(11, undefined, actor, '3');
    await request(app.getHttpServer())
      .get('/journeys/11/delivery-lists/unassigned/pdf')
      .expect(200);
    expect(service.pdfData).toHaveBeenLastCalledWith(
      11,
      null,
      actor,
      undefined,
    );
  });
  it('rejects unsafe path IDs and does not expose the feature to customer accounts', async () => {
    await request(app.getHttpServer())
      .get('/journeys/9007199254740992/delivery-lists')
      .expect(400);
    actor = { ...manager, type: 'Customer' };
    await request(app.getHttpServer())
      .get('/journeys/11/delivery-lists')
      .expect(403);
    expect(service.lists).not.toHaveBeenCalled();
  });
});
