import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import * as request from 'supertest';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UserAvatarService } from './user-avatar.service';
import { SupabaseAuthGuard } from '../guards/supabase-auth.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
describe('approval HTTP permission boundary', () => {
  let app: INestApplication;
  let actor: any;
  const service = {
    pendingStaff: jest.fn().mockResolvedValue({ items: [], totalCount: 0 }),
    approveStaff: jest.fn().mockResolvedValue({
      id: 21,
      type: 'Manager',
      staffApprovalStatus: 'Approved',
    }),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: service },
        { provide: UserAvatarService, useValue: {} },
        {
          provide: APP_GUARD,
          useValue: {
            canActivate(context) {
              if (!actor) throw new UnauthorizedException();
              context.switchToHttp().getRequest().currentUser = actor;
              return true;
            },
          },
        },
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    })
      .overrideGuard(SupabaseAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    actor = {
      id: 1,
      businessId: 3,
      type: 'Manager',
      isAdmin: false,
      isSuperAdmin: false,
    };
    jest.clearAllMocks();
  });
  it('denies ordinary managers both pending reads and approval writes', async () => {
    await request(app.getHttpServer()).get('/users/pending-staff').expect(403);
    await request(app.getHttpServer())
      .post('/users/21/approve-staff')
      .send({ type: 'Manager' })
      .expect(403);
    expect(service.approveStaff).not.toHaveBeenCalled();
    expect(service.pendingStaff).not.toHaveBeenCalled();
  });
  it('allows administrators to review manager applications and approve final roles', async () => {
    actor.isAdmin = true;
    await request(app.getHttpServer())
      .get('/users/pending-staff?type=manager&isBlocked=false&businessId=3')
      .expect(200);
    expect(service.pendingStaff).toHaveBeenCalledWith(
      1,
      undefined,
      actor,
      'manager',
      false,
    );
    await request(app.getHttpServer())
      .post('/users/21/approve-staff?businessId=3')
      .send({ type: 'Manager', isAdmin: true })
      .expect(201);
    expect(service.approveStaff).toHaveBeenCalledWith(
      21,
      'Manager',
      actor,
      undefined,
    );
  });
  it('rejects unsupported roles and preserves the own-business approval boundary for superadmins', async () => {
    actor.isSuperAdmin = true;
    await request(app.getHttpServer())
      .post('/users/21/approve-staff')
      .send({ type: 'Moderator' })
      .expect(400);
    await request(app.getHttpServer())
      .post('/users/21/approve-staff?businessId=4')
      .send({ type: 'Manager' })
      .expect(403);
    expect(service.approveStaff).not.toHaveBeenCalled();
  });
  it('rejects unauthenticated pending reads and approvals', async () => {
    actor = undefined;
    await request(app.getHttpServer()).get('/users/pending-staff').expect(401);
    await request(app.getHttpServer())
      .post('/users/21/approve-staff')
      .send({ type: 'Manager' })
      .expect(401);
  });
});
