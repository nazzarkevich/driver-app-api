import { lastValueFrom, of, throwError } from 'rxjs';
import { BadRequestException, ExecutionContext } from '@nestjs/common';
import { AuditInterceptor } from './audit.interceptor';
it.each([false, true])(
  'does not retain reset credentials in audit records (failed=%s)',
  async (failed) => {
    const log = jest.fn();
    const interceptor = new AuditInterceptor({ log } as any);
    const context = {
      switchToHttp: () => ({
        getResponse: () => ({ statusCode: 200 }),
        getRequest: () => ({
          path: '/auth/password/reset',
          url: '/auth/password/reset?token_hash=secret',
          method: 'POST',
          body: { tokenHash: 'secret', password: 'secret' },
          query: { token_hash: 'secret' },
          params: {},
        }),
      }),
    } as unknown as ExecutionContext;
    const response = lastValueFrom(
      interceptor.intercept(context, {
        handle: () =>
          failed
            ? throwError(() => new BadRequestException('invalid'))
            : of({ success: true }),
      }),
    );
    if (failed) await expect(response).rejects.toThrow();
    else await expect(response).resolves.toEqual({ success: true });
    expect(log).not.toHaveBeenCalled();
  },
);
