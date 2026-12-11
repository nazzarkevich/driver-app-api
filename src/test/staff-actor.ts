import { UserType } from '@prisma/client';
import type { UserRequestType } from '../users/decorators/current-user.decorator';

export const staffActor: UserRequestType = Object.freeze({
  id: 7,
  businessId: 3,
  name: 'Test manager',
  type: UserType.Manager,
  isAdmin: false,
  isSuperAdmin: false,
  iat: 0,
  exp: 9999999999,
});
