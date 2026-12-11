import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthController } from './auth.controller';
import { AuthRateLimitGuard } from './auth-rate-limit.guard';
import { RegistrationRateLimitGuard } from '../registration-rate-limit.guard';

describe('public authentication rate limiting', () => {
  afterEach(() => jest.useRealTimers());

  it('shares a credential budget across routes, isolates IPs and refresh, and resets after expiry', () => {
    jest.useFakeTimers();
    const guard = new AuthRateLimitGuard();
    const setHeader = jest.fn();
    const context = (path = '/auth/login', ip = '192.0.2.1') =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({
            path,
            ip,
            headers: { 'x-forwarded-for': 'attacker-controlled' },
          }),
          getResponse: () => ({ setHeader }),
        }),
      }) as any;
    for (let i = 0; i < 30; i++)
      expect(guard.canActivate(context())).toBe(true);
    expect(() => guard.canActivate(context('/auth/oauth'))).toThrow();
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '60');
    expect(guard.canActivate(context('/auth/login', '192.0.2.2'))).toBe(true);
    for (let i = 0; i < 120; i++)
      expect(guard.canActivate(context('/auth/refresh'))).toBe(true);
    expect(() => guard.canActivate(context('/auth/refresh'))).toThrow();
    jest.advanceTimersByTime(60000);
    expect(guard.canActivate(context())).toBe(true);
  });

  it.each(['login', 'oauthSignIn', 'refreshToken', 'registerCustomer'])(
    'protects public controller entry point %s',
    (method) => {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, AuthController.prototype[method]),
      ).toContain(AuthRateLimitGuard);
    },
  );

  it('throttles legacy signup and rejects it in production before calling account creation', async () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AuthController.prototype.createUser),
    ).toContain(RegistrationRateLimitGuard);
    const previous = {
      NODE_ENV: process.env.NODE_ENV,
      LEGACY_SIGNUP_ENABLED: process.env.LEGACY_SIGNUP_ENABLED,
    };
    const signUp = jest.fn();
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.LEGACY_SIGNUP_ENABLED;
      const controller = new AuthController(
        { signUp } as any,
        {} as any,
        {} as any,
      );
      await expect(controller.createUser({} as any)).rejects.toMatchObject({
        status: 404,
      });
      expect(signUp).not.toHaveBeenCalled();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
