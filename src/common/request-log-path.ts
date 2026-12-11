import type { Request } from 'express';

export function requestLogPath(
  request: Pick<Request, 'path' | 'route' | 'baseUrl'>,
): string {
  if (/^\/(?:api\/)?address-search(?:\/|$)/.test(request.path ?? '')) {
    return '/address-search/[redacted]';
  }
  const route = request.route?.path;
  return typeof route === 'string'
    ? `${request.baseUrl ?? ''}${route}`
    : '/[unmatched]';
}
