import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
} from '@nestjs/common';

@Injectable()
export class PasswordRecoveryRateLimitGuard implements CanActivate {
  private readonly windows = new Map<
    string,
    { count: number; expiresAt: number }
  >();

  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const now = Date.now();
    for (const [key, value] of this.windows)
      if (value.expiresAt <= now) this.windows.delete(key);
    const key = `${request.path}:${request.ip ?? request.socket?.remoteAddress ?? 'unknown'}`;
    const current = this.windows.get(key);
    if (
      (current && current.count >= 10) ||
      (!current && this.windows.size >= 10000)
    ) {
      context
        .switchToHttp()
        .getResponse()
        .setHeader(
          'Retry-After',
          String(
            Math.max(
              1,
              Math.ceil(((current?.expiresAt ?? now + 60000) - now) / 1000),
            ),
          ),
        );
      throw new HttpException(
        {
          code: 'PASSWORD_RESET_RATE_LIMITED',
          message: 'Too many recovery attempts',
        },
        429,
      );
    }
    this.windows.set(key, {
      count: (current?.count ?? 0) + 1,
      expiresAt: current?.expiresAt ?? now + 15 * 60 * 1000,
    });
    return true;
  }
}
