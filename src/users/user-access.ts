import { ForbiddenException } from '@nestjs/common';

export function assertCanChangeUserAccess(
  actor: { id: number; isAdmin: boolean; isSuperAdmin: boolean },
  target: { id: number; isSuperAdmin: boolean },
) {
  if (!actor.isAdmin && !actor.isSuperAdmin)
    throw new ForbiddenException({
      code: 'USER_ACCESS_FORBIDDEN',
      message: 'Admin access required',
    });
  if (actor.id === target.id)
    throw new ForbiddenException({
      code: 'USER_SELF_BLOCK',
      message: 'Cannot change own account access',
    });
  if (target.isSuperAdmin)
    throw new ForbiddenException({
      code: 'USER_PROTECTED',
      message: 'Superadmin account is protected',
    });
}
