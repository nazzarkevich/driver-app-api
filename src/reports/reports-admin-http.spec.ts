import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { UserType } from '@prisma/client';
import * as request from 'supertest';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { BusinessAdminGuard } from 'src/guards/business-admin.guard';
import { UserRequestType } from 'src/users/decorators/current-user.decorator';

// The production authentication guard supplies flags from the persisted User.
// This test supplies that trusted context and exercises Nest's real route guards.
describe('Reports HTTP authorization', () => {
  let app: INestApplication;
  let actor: UserRequestType | undefined;
  const base = {
    id: 7,
    businessId: 3,
    type: UserType.Manager,
    isAdmin: false,
    isSuperAdmin: false,
  } as UserRequestType;
  const reports = {
    monthly: jest.fn().mockResolvedValue({ month: '2026-12' }),
    journeys: jest.fn().mockResolvedValue({ items: [] }),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReportsController],
      providers: [
        BusinessAdminGuard,
        { provide: ReportsService, useValue: reports },
        {
          provide: APP_GUARD,
          useValue: {
            canActivate(context: ExecutionContext) {
              if (!actor) throw new UnauthorizedException();
              context.switchToHttp().getRequest().currentUser = actor;
              return true;
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    actor = undefined;
    jest.clearAllMocks();
  });
  afterAll(async () => app.close());
  describe.each([
    ['/reports/monthly', 'monthly'],
    ['/reports/monthly/journeys', 'journeys'],
  ] as const)('%s', (path, method) => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).get(path).expect(401);
      expect(reports[method]).not.toHaveBeenCalled();
    });
    it.each(Object.values(UserType))(
      'rejects a non-admin %s even with admin query flags',
      async (type) => {
        actor = { ...base, type };
        await request(app.getHttpServer())
          .get(path)
          .query({
            businessId: 3,
            month: '2026-12',
            isAdmin: true,
            isSuperAdmin: true,
          })
          .expect(403);
        expect(reports[method]).not.toHaveBeenCalled();
      },
    );
    it('allows a business admin in their own business', async () => {
      actor = { ...base, isAdmin: true };
      await request(app.getHttpServer())
        .get(path)
        .query({ businessId: 3, month: '2026-12' })
        .expect(200);
      expect(reports[method]).toHaveBeenCalledWith(
        3,
        '2026-12',
        ...(method === 'journeys' ? [1] : []),
      );
    });
    it('denies a business admin access to another business', async () => {
      actor = { ...base, isAdmin: true };
      await request(app.getHttpServer())
        .get(path)
        .query({ businessId: 4, month: '2026-12' })
        .expect(403);
      expect(reports[method]).not.toHaveBeenCalled();
    });
    it('allows a super admin to select a business', async () => {
      actor = { ...base, isSuperAdmin: true };
      await request(app.getHttpServer())
        .get(path)
        .query({ businessId: 4, month: '2026-12' })
        .expect(200);
      expect(reports[method]).toHaveBeenCalledWith(
        4,
        '2026-12',
        ...(method === 'journeys' ? [1] : []),
      );
    });
  });
});
