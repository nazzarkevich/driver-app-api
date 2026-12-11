import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { UserType } from '@prisma/client';
import * as request from 'supertest';
import { AuditService } from '../audit/audit.service';
import { PermissionsGuard } from '../guards/permissions.guard';
import { staffActor } from '../test/staff-actor';
import { TariffsService } from '../tariffs/tariffs.service';
import { pricingTariff } from '../tariffs/pricing.fixture';
import { ParcelPaymentsService } from './parcel-payments.service';
import { parcelPricingFixture } from './parcel-pricing.fixture';
import { ParcelsController } from './parcels.controller';
import { ParcelsService } from './parcels.service';

describe('pricing HTTP contract', () => {
  let app: INestApplication;
  let actor: typeof staffActor | undefined;
  let fixture: ReturnType<typeof parcelPricingFixture>;
  const quote = {
    originCountryId: 1,
    destinationCountryId: 2,
    weight: 8,
    parcelType: 'Regular',
  };
  beforeEach(async () => {
    actor = staffActor;
    fixture = parcelPricingFixture([
      pricingTariff(),
      pricingTariff({ id: 2, businessId: 20, minimumPrice: 1 }),
    ]);
    const module = await Test.createTestingModule({
      controllers: [ParcelsController],
      providers: [
        { provide: ParcelsService, useValue: fixture.service },
        { provide: TariffsService, useValue: fixture.tariffService },
        { provide: ParcelPaymentsService, useValue: {} },
        { provide: AuditService, useValue: fixture.audit },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalGuards(
      {
        canActivate(context) {
          if (!actor) throw new UnauthorizedException();
          context.switchToHttp().getRequest().currentUser = actor;
          return true;
        },
      },
      new PermissionsGuard(new Reflector()),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  afterEach(async () => {
    await app.close();
  });

  it('quotes and saves the server-calculated company price despite forged prices, currency and business IDs', async () => {
    const quoted = await request(app.getHttpServer())
      .post('/parcels/price-options?businessId=20')
      .send({ ...quote, businessId: 20, currency: 'USD' })
      .expect(201);
    expect(quoted.body).toMatchObject({
      currency: 'GBP',
      options: [{ tariffId: 1, calculatedPrice: 16 }],
    });
    const saved = await request(app.getHttpServer())
      .post('/parcels/bulk?businessId=20')
      .send({
        ...fixture.body,
        parcels: [
          {
            ...fixture.body.parcels[0],
            price: 0.01,
            calculatedPrice: 0.01,
            currency: 'USD',
          },
        ],
      })
      .expect(201);
    expect(saved.body[0]).toMatchObject({
      businessId: 3,
      price: 16,
      calculatedPrice: 16,
      paymentCurrency: 'GBP',
    });
  });

  it('rejects choosing another business tariff when saving', async () => {
    fixture.body.parcels[0].tariffId = 2;
    await request(app.getHttpServer())
      .post('/parcels/bulk')
      .send(fixture.body)
      .expect(400);
    expect(fixture.rows).toHaveLength(0);
    expect(fixture.prices).toHaveLength(0);
  });

  it('validates quote weight before invoking tariff lookup', async () => {
    await request(app.getHttpServer())
      .post('/parcels/price-options')
      .send({ ...quote, weight: 0 })
      .expect(400);
    expect(fixture.tx.tariff.findMany).not.toHaveBeenCalled();
  });

  it('rejects a negative creation override at the API boundary', async () => {
    fixture.body.parcels[0].priceOverride = -1;
    await request(app.getHttpServer())
      .post('/parcels/bulk')
      .send(fixture.body)
      .expect(400);
    expect(fixture.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('requires a manual override reason even when the rest of the request is valid', async () => {
    fixture.body.parcels[0].priceOverride = 12;
    await request(app.getHttpServer())
      .post('/parcels/bulk')
      .send(fixture.body)
      .expect(400);
    expect(fixture.tx.parcel.create).not.toHaveBeenCalled();
  });

  it('does not give customer accounts access to staff pricing or creation', async () => {
    actor = { ...staffActor, type: UserType.Customer };
    await request(app.getHttpServer())
      .post('/parcels/price-options')
      .send(quote)
      .expect(403);
    await request(app.getHttpServer())
      .post('/parcels/bulk')
      .send(fixture.body)
      .expect(403);
    expect(fixture.tx.tariff.findMany).not.toHaveBeenCalled();
    expect(fixture.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('requires authentication for both quoting and saving', async () => {
    actor = undefined;
    await request(app.getHttpServer())
      .post('/parcels/price-options')
      .send(quote)
      .expect(401);
    await request(app.getHttpServer())
      .post('/parcels/bulk')
      .send(fixture.body)
      .expect(401);
  });
});
