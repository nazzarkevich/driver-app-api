import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, AuthProvider, UserType } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
import { AuditService } from 'src/audit/audit.service';
import { UserRequestType } from 'src/users/decorators/current-user.decorator';
import { UserDto } from 'src/users/dtos/user.dto';

type Dependencies = {
  prisma: PrismaService;
  supabase: SupabaseService;
  audit: AuditService;
};
function assertActor(actor: UserRequestType, businessId: number) {
  if (
    (!actor.isAdmin && !actor.isSuperAdmin) ||
    actor.type === UserType.ParcelCourier ||
    (!actor.isSuperAdmin && businessId !== actor.businessId)
  )
    throw new ForbiddenException({
      code: 'CUSTOMER_ACCOUNT_FORBIDDEN',
      message: 'Account management is forbidden',
    });
}
async function profileForAccount(prisma: any, id: number, businessId: number) {
  const profile = await prisma.customerProfile.findFirst({
    where: { id, businessId, isDeleted: false },
    include: { user: true },
  });
  if (!profile) throw new NotFoundException('Customer profile not found');
  if (!profile.isActive)
    throw new ConflictException({
      code: 'CUSTOMER_ACCOUNT_INACTIVE',
      message: 'Customer profile is inactive',
    });
  return profile;
}
const conflict = () =>
  new ConflictException({
    code: 'CUSTOMER_ACCOUNT_CONFLICT',
    message: 'Account is linked or unavailable',
  });

export async function prepareCustomerAccount(
  deps: Dependencies,
  id: number,
  emailInput: string,
  actor: UserRequestType,
  businessId: number,
  temporaryPassword?: string,
) {
  assertActor(actor, businessId);
  const email = emailInput.trim().toLowerCase();
  const profile = await profileForAccount(deps.prisma, id, businessId);
  if (profile.user) {
    const user = profile.user;
    if (
      user.email?.toLowerCase() === email &&
      !user.isDeleted &&
      !user.isBlocked &&
      user.type === UserType.Customer &&
      !user.isAdmin &&
      !user.isSuperAdmin &&
      user.businessId === businessId
    )
      return new UserDto(user);
    throw conflict();
  }
  if (
    await deps.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    })
  )
    throw new ConflictException({
      code: 'ACCOUNT_EMAIL_EXISTS',
      message: 'Login email is already registered',
    });
  const created = await deps.supabase.client.auth.admin.createUser({
    email,
    email_confirm: !!temporaryPassword,
    ...(temporaryPassword ? { password: temporaryPassword } : {}),
  });
  if (created.error || !created.data.user) {
    if (['email_exists', 'user_already_exists'].includes(created.error?.code))
      throw new ConflictException({
        code: 'ACCOUNT_EMAIL_EXISTS',
        message: 'Login email is already registered',
      });
    throw new BadRequestException({
      code: 'ACCOUNT_AUTH_FAILED',
      message: 'Could not prepare login identity',
    });
  }
  const identityId = created.data.user.id;
  let user: UserDto;
  try {
    user = await deps.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CustomerProfile" WHERE id = ${id} AND "businessId" = ${businessId} FOR UPDATE`;
      const current = await profileForAccount(tx, id, businessId);
      if (current.user) throw conflict();
      const result = await tx.user.create({
        data: {
          email,
          firstName: current.firstName,
          lastName: current.lastName,
          phoneId: current.phoneId,
          type: UserType.Customer,
          businessId,
          customerProfileId: id,
        },
        include: { phoneNumber: true },
      });
      await tx.authProfile.create({
        data: {
          userId: result.id,
          provider: AuthProvider.Supabase,
          providerId: identityId,
          email,
          lastSignIn: null,
        },
      });
      if (temporaryPassword)
        await tx.customerProfile.update({ where: { id }, data: { email } });
      return new UserDto(result);
    });
  } catch (error) {
    let cleanupFailed = false;
    try {
      cleanupFailed = !!(
        await deps.supabase.client.auth.admin.deleteUser(identityId)
      ).error;
    } catch {
      cleanupFailed = true;
    }
    if (cleanupFailed) {
      new Logger('CustomerAccountProvisioning').error(
        `Identity reconciliation required for customer ${id}, identity ${identityId}`,
      );
      throw new ConflictException({
        code: 'ACCOUNT_RECONCILIATION_REQUIRED',
        message: 'Account setup requires reconciliation',
      });
    }
    if (error?.code === 'P2002') throw conflict();
    throw error;
  }
  await deps.audit.log({
    userId: actor.id,
    businessId,
    action: AuditAction.CREATE,
    entityType: 'User',
    entityId: String(user.id),
    description: 'Prepared linked customer account',
    metadata: { customerProfileId: id },
  });
  return user;
}

export async function linkCustomerAccount(
  deps: Dependencies,
  id: number,
  userId: number,
  actor: UserRequestType,
  businessId: number,
) {
  assertActor(actor, businessId);
  let changed = false;
  let account: UserDto;
  try {
    account = await deps.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CustomerProfile" WHERE id = ${id} AND "businessId" = ${businessId} FOR UPDATE`;
      const profile = await profileForAccount(tx, id, businessId);
      if (profile.user && profile.user.id !== userId) throw conflict();
      const user = await tx.user.findFirst({
        where: {
          id: userId,
          businessId,
          isDeleted: false,
          isBlocked: false,
          isAdmin: false,
          isSuperAdmin: false,
          type: UserType.Customer,
          authProfiles: { some: { provider: AuthProvider.Supabase } },
        },
        include: { phoneNumber: true },
      });
      if (
        !user ||
        (user.customerProfileId !== null && user.customerProfileId !== id)
      )
        throw conflict();
      if (user.customerProfileId === id) return new UserDto(user);
      const result = await tx.user.updateMany({
        where: {
          id: userId,
          businessId,
          customerProfileId: null,
          isDeleted: false,
          isBlocked: false,
          isAdmin: false,
          isSuperAdmin: false,
          type: UserType.Customer,
          authProfiles: { some: { provider: AuthProvider.Supabase } },
        },
        data: { customerProfileId: id },
      });
      if (result.count !== 1) throw conflict();
      changed = true;
      return new UserDto({ ...user, customerProfileId: id });
    });
  } catch (error) {
    if (error?.code === 'P2002') throw conflict();
    throw error;
  }
  if (changed)
    await deps.audit.log({
      userId: actor.id,
      businessId,
      action: AuditAction.UPDATE,
      entityType: 'CustomerProfile',
      entityId: String(id),
      description: 'Linked existing customer account',
      metadata: { userId },
    });
  return account;
}
