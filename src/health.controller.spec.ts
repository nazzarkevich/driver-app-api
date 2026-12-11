import { ExecutionContext, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './guards/permissions.guard';
import { SupabaseAuthGuard } from './guards/supabase-auth.guard';
import { HealthController } from './health.controller';

describe('readiness', () => {
  it('passes both global guards without credentials or contacting Supabase', async () => {
    const context = {
      getHandler: () => HealthController.prototype.readiness,
      getClass: () => HealthController,
      switchToHttp: () => ({ getRequest: () => ({ headers: {} }) }),
    } as unknown as ExecutionContext;
    const reflector = new Reflector();
    const auth = new SupabaseAuthGuard(reflector, {} as any, {} as any);
    await expect(auth.canActivate(context)).resolves.toBe(true);
    expect(new PermissionsGuard(reflector).canActivate(context)).toBe(true);
  });

  it('reports readiness only after a database query succeeds', async () => {
    const query = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    await expect(
      new HealthController({ $queryRaw: query } as any).readiness(),
    ).resolves.toEqual({ status: 'ok' });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('returns a generic 503 without exposing database diagnostics', async () => {
    const controller = new HealthController({
      $queryRaw: jest
        .fn()
        .mockRejectedValue(new Error('database-password-secret')),
    } as any);
    const error = await controller.readiness().catch((error) => error);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getStatus()).toBe(503);
    expect(JSON.stringify(error.getResponse())).not.toContain(
      'database-password-secret',
    );
  });

  it('bounds the readiness response when the database does not respond', async () => {
    jest.useFakeTimers();
    try {
      const controller = new HealthController({
        $queryRaw: () => new Promise(() => {}),
      } as any);
      const result = expect(controller.readiness()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      await jest.advanceTimersByTimeAsync(3000);
      await result;
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
