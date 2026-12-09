import { SupabaseService } from 'src/supabase/supabase.service';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UsersService } from '../users.service';
import { PasswordRecoveryService } from './password-recovery.service';
import { PasswordRecoveryRateLimitGuard } from './password-recovery-rate-limit.guard';
import * as request from 'supertest';

it('serves public recovery routes, validates before consumption, and never returns session credentials', async () => {
  const service = {
    requestReset: jest.fn().mockResolvedValue({ success: true }),
    resetPassword: jest.fn().mockResolvedValue({ success: true }),
  };
  const module = await Test.createTestingModule({
    controllers: [AuthController],
    providers: [
      PasswordRecoveryRateLimitGuard,
      { provide: SupabaseService, useValue: {} },
      { provide: AuthService, useValue: {} },
      { provide: UsersService, useValue: {} },
      { provide: PasswordRecoveryService, useValue: service },
    ],
  }).compile();
  const app = module.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  try {
    expect(
      Reflect.getMetadata('isPublic', AuthController.prototype.forgotPassword),
    ).toBe(true);
    expect(
      Reflect.getMetadata('isPublic', AuthController.prototype.resetPassword),
    ).toBe(true);
    await request(app.getHttpServer())
      .post('/auth/password/forgot')
      .send({ email: ' OLENA@example.com ', redirectTo: 'https://evil.test' })
      .expect(200, { success: true });
    expect(service.requestReset).toHaveBeenCalledWith({
      email: 'olena@example.com',
    });
    await request(app.getHttpServer())
      .post('/auth/password/reset')
      .send({ tokenHash: 'bad', password: 'weak' })
      .expect(400);
    expect(service.resetPassword).not.toHaveBeenCalled();
    const body = { tokenHash: 'a'.repeat(56), password: 'NewPassword1!' };
    await request(app.getHttpServer())
      .post('/auth/password/reset')
      .send(body)
      .expect(200, { success: true });
    expect(service.resetPassword).toHaveBeenCalledWith(body);
    for (let i = 1; i < 10; i++)
      await request(app.getHttpServer())
        .post('/auth/password/forgot')
        .send({ email: 'olena@example.com' })
        .expect(200);
    const limited = await request(app.getHttpServer())
      .post('/auth/password/forgot')
      .send({ email: 'olena@example.com' })
      .expect(429);
    expect(limited.headers['retry-after']).toBeDefined();
  } finally {
    await app.close();
  }
});
