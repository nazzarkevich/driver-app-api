import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
} from '@nestjs/common';

@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly windows = new Map<
    string,
    { count: number; expiresAt: number }
  >();

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest();
    const now = Date.now();
    for (const [key, window] of this.windows) {
      if (window.expiresAt <= now) this.windows.delete(key);
    }
    const refresh = /\/refresh\/?$/.test(request.path ?? '');
    const ip = request.ip ?? request.socket?.remoteAddress ?? 'unknown';
    const key = `${refresh ? 'refresh' : 'credentials'}:${ip}`;
    const window = this.windows.get(key);
    if (
      (window && window.count >= (refresh ? 120 : 30)) ||
      (!window && this.windows.size >= 10000)
    ) {
      http
        .getResponse()
        .setHeader(
          'Retry-After',
          String(
            Math.max(
              1,
              Math.ceil(((window?.expiresAt ?? now + 60000) - now) / 1000),
            ),
          ),
        );
      throw new HttpException(
        {
          code: 'AUTH_RATE_LIMITED',
          message: 'Too many authentication attempts',
        },
        429,
      );
    }
    this.windows.set(key, {
      count: (window?.count ?? 0) + 1,
      expiresAt: window?.expiresAt ?? now + 60000,
    });
    return true;
  }
}
