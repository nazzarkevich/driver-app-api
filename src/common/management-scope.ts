import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRequestType } from 'src/users/decorators/current-user.decorator';
import { resolveBusinessScope } from './business-scope';
export function dashboardBusiness(user: UserRequestType, businessId?: string) {
  if (!(user.isAdmin || user.isSuperAdmin || user.type === 'Manager'))
    throw new ForbiddenException('Management access required');
  return resolveBusinessScope(user, businessId);
}
export function dashboardInteger(
  value: string | undefined,
  fallback: number,
  max: number,
) {
  if (value === undefined) return fallback;
  if (
    !/^[1-9]\d*$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > max
  )
    throw new BadRequestException('Invalid pagination');
  return Number(value);
}
