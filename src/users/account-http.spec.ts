import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { SupabaseAuthGuard } from 'src/guards/supabase-auth.guard';
import * as request from 'supertest';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UserAvatarService } from './user-avatar.service';
const actor = {
  id: 7,
  businessId: 3,
  type: 'Manager',
  isAdmin: false,
  isSuperAdmin: false,
};
describe('self avatar HTTP boundary', () => {
  let app: INestApplication;
  let signedIn: boolean;
  const profile = {
    ...actor,
    firstName: 'Olena',
    lastName: 'Solovey',
    email: 'olena@example.com',
    avatarUrl: null,
  };
  const avatars = {
    upload: jest.fn().mockResolvedValue(profile),
    remove: jest.fn().mockResolvedValue(profile),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: {} },
        { provide: UserAvatarService, useValue: avatars },
        {
          provide: APP_GUARD,
          useValue: {
            canActivate(context) {
              if (!signedIn) throw new UnauthorizedException();
              context.switchToHttp().getRequest().currentUser = actor;
              return true;
            },
          },
        },
      ],
    })
      .overrideGuard(SupabaseAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    signedIn = true;
    jest.clearAllMocks();
  });
  afterAll(() => app.close());
  it('allows ordinary authenticated users to upload only their own avatar', async () => {
    await request(app.getHttpServer())
      .post('/users/me/avatar?businessId=99&userId=99')
      .attach('file', Buffer.from('image'), {
        filename: '../another-user.png',
        contentType: 'image/png',
      })
      .expect(201);
    expect(avatars.upload).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ mimetype: 'image/png' }),
    );
  });
  it('does not accept caller-selected owner fields', async () => {
    await request(app.getHttpServer())
      .post('/users/me/avatar')
      .field('userId', '99')
      .attach('file', Buffer.from('image'), 'image.png')
      .expect(400);
    expect(avatars.upload).not.toHaveBeenCalled();
  });
  it('enforces a request upload limit', async () => {
    await request(app.getHttpServer())
      .post('/users/me/avatar')
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1), 'image.png')
      .expect(413);
    expect(avatars.upload).not.toHaveBeenCalled();
  });
  it('removes only the authenticated user picture', async () => {
    await request(app.getHttpServer())
      .delete('/users/me/avatar?userId=99')
      .expect(200);
    expect(avatars.remove).toHaveBeenCalledWith(actor);
  });
  it('rejects unauthenticated upload and deletion', async () => {
    signedIn = false;
    await request(app.getHttpServer()).post('/users/me/avatar').expect(401);
    await request(app.getHttpServer()).delete('/users/me/avatar').expect(401);
    expect(avatars.upload).not.toHaveBeenCalled();
    expect(avatars.remove).not.toHaveBeenCalled();
  });
});
