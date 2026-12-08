import { UserType } from '@prisma/client';
import type { UserRequestType } from 'src/users/decorators/current-user.decorator';
export const isJourneyManager = (user: UserRequestType) =>
  user.isAdmin || user.isSuperAdmin || user.type === UserType.Manager;
