import { RegistrationRateLimitGuard } from './registration-rate-limit.guard';
describe('public registration rate limit', () => {
  it('throttles repeated attempts and allows a later window', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    try {
      const guard = new RegistrationRateLimitGuard();
      const header = jest.fn();
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ ip: '127.0.0.1' }),
          getResponse: () => ({ setHeader: header }),
        }),
      } as any;
      for (let i = 0; i < 10; i++)
        expect(guard.canActivate(context)).toBe(true);
      expect(() => guard.canActivate(context)).toThrow();
      expect(header).toHaveBeenCalledWith('Retry-After', '900');
      jest.advanceTimersByTime(15 * 60 * 1000);
      expect(guard.canActivate(context)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
