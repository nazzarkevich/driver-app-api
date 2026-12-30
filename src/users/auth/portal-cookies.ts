import { ForbiddenException } from '@nestjs/common';
import type { CookieOptions, Request } from 'express';

export const accessCookie = '__Host-solovey-access';
export const refreshCookie = '__Host-solovey-refresh';
export const cookie: CookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: 'strict',
  path: '/',
};

export function readCookie(request: Request, name: string) {
  return request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + '='))
    ?.slice(name.length + 1);
}

export function requirePortalOrigin(request: Request) {
  if (
    !process.env.CUSTOMER_PHONE_PORTAL_ORIGIN ||
    request.get('origin') !== process.env.CUSTOMER_PHONE_PORTAL_ORIGIN
  )
    throw new ForbiddenException();
}
