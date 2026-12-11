import { CourierJourneysController } from './courier-journeys.controller';
import { staffActor } from '../test/staff-actor';

describe('courier journey parcel scope', () => {
  it('passes the authenticated company together with journey ID and page', async () => {
    const result = { items: [], currentPage: 2, totalCount: 0 };
    const findParcelsByCourierJourneyId = jest.fn().mockResolvedValue(result);
    const controller = new CourierJourneysController({
      findParcelsByCourierJourneyId,
    } as any);
    await expect(
      controller.findJourneyParcels(staffActor, 2, 12),
    ).resolves.toBe(result);
    expect(findParcelsByCourierJourneyId).toHaveBeenCalledWith(2, 12, 3);
  });
  it('preserves a denied journey read instead of returning an empty list', async () => {
    const error = new Error('Journey not found');
    const controller = new CourierJourneysController({
      findParcelsByCourierJourneyId: jest.fn().mockRejectedValue(error),
    } as any);
    await expect(controller.findJourneyParcels(staffActor, 1, 12)).rejects.toBe(
      error,
    );
  });
});

import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { UserType } from '@prisma/client';
import * as request from 'supertest';
import { PermissionsGuard } from '../guards/permissions.guard';
import { CourierJourneysService } from './courier-journeys.service';

describe('courier journey parcel HTTP boundary', () => {
  let app: INestApplication;
  let actor: typeof staffActor | undefined;
  const read = jest
    .fn()
    .mockResolvedValue({ items: [{ id: 1 }], totalCount: 1 });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CourierJourneysController],
      providers: [
        {
          provide: CourierJourneysService,
          useValue: { findParcelsByCourierJourneyId: read },
        },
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
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    actor = staffActor;
    read.mockClear();
  });

  it('ignores a caller-supplied business override and uses the authenticated scope', async () => {
    const result = await request(app.getHttpServer())
      .get('/courier-journeys/12/parcels?page=2&businessId=20')
      .expect(200);
    expect(result.body).toMatchObject({ items: [{ id: 1 }], totalCount: 1 });
    expect(read).toHaveBeenCalledWith(2, 12, 3);
  });

  it('rejects malformed pagination before reading parcel data', async () => {
    await request(app.getHttpServer())
      .get('/courier-journeys/12/parcels?page=invalid')
      .expect(400);
    expect(read).not.toHaveBeenCalled();
  });

  it('does not expose courier-journey parcels to customer accounts', async () => {
    actor = { ...staffActor, type: UserType.Customer };
    await request(app.getHttpServer())
      .get('/courier-journeys/12/parcels')
      .expect(403);
    expect(read).not.toHaveBeenCalled();
  });

  it('requires authentication before any parcel read', async () => {
    actor = undefined;
    await request(app.getHttpServer())
      .get('/courier-journeys/12/parcels')
      .expect(401);
    expect(read).not.toHaveBeenCalled();
  });
});
