import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthProvider, Prisma, UserType } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
import { UserDto } from '../dtos/user.dto';
import { RegisterCustomerDto } from '../dtos/register-customer.dto';
import {
  customerPhoneMatchesSql,
  normalizeCustomerPhone,
  normalizeVerifiedCustomerPhone,
} from './customer-phone';

export const customerRegistrationUnavailable = () =>
  new ConflictException({
    code: 'CUSTOMER_REGISTRATION_UNAVAILABLE',
    message: 'Account registration requires administrator assistance',
  });
const linked = () =>
  new ConflictException({
    code: 'CUSTOMER_ACCOUNT_ALREADY_LINKED',
    message: 'Use the existing account or contact an administrator',
  });
export function assertAvailableUser(user: any, businessId: number) {
  if (
    user.businessId !== businessId ||
    user.isDeleted ||
    user.isBlocked ||
    user.type !== UserType.Customer ||
    user.isAdmin ||
    user.isSuperAdmin
  )
    throw customerRegistrationUnavailable();
}

export async function registerVerifiedCustomer(
  prisma: PrismaService,
  supabase: SupabaseService,
  dto: RegisterCustomerDto,
  identityId: string,
  businessId: number,
): Promise<{ user: UserDto }> {
  if (!identityId)
    throw new UnauthorizedException('Verified identity is required');
  const result = await supabase.client.auth.admin.getUserById(identityId);
  const identity = result.data?.user;
  if (result.error || !identity || identity.id !== identityId)
    throw new UnauthorizedException('Verified identity is required');
  if (!identity.phone || !identity.phone_confirmed_at)
    throw new ForbiddenException({
      code: 'CUSTOMER_PHONE_VERIFICATION_REQUIRED',
      message: 'Verify your phone number before registering',
    });
  const phone = normalizeCustomerPhone(dto.countryCode, dto.phone);
  const verifiedPhone = normalizeVerifiedCustomerPhone(identity.phone);
  if (phone.e164 !== verifiedPhone.e164)
    throw new ForbiddenException({
      code: 'CUSTOMER_PHONE_MISMATCH',
      message: 'Registration phone must match the verified phone',
    });
  if (!identity.email || !identity.email_confirmed_at)
    throw new ForbiddenException({
      code: 'CUSTOMER_EMAIL_VERIFICATION_REQUIRED',
      message: 'Verify the login email before registering',
    });
  const email = identity.email.trim().toLowerCase();
  if (
    dto.email !== undefined &&
    (typeof dto.email !== 'string' || dto.email.trim().toLowerCase() !== email)
  )
    throw new BadRequestException({
      code: 'CUSTOMER_LOGIN_EMAIL_MISMATCH',
      message: 'Login email must match the authenticated identity',
    });

  const user = await registerCustomerAccount(
    prisma,
    dto,
    identityId,
    businessId,
    phone,
    email,
  );
  return { user };
}

export async function registerCustomerAccount(
  prisma: PrismaService,
  dto: { firstName?: string; lastName?: string; contactEmail?: string },
  identityId: string,
  businessId: number,
  phone: ReturnType<typeof normalizeCustomerPhone>,
  email: string | null,
  portal?: { challengeCreatedAt: Date; lookupOnly: boolean },
): Promise<UserDto | null> {
  const contactEmail = dto.contactEmail?.trim().toLowerCase() || null;
  // Contact data belongs on both application records; only the provider's
  // verified email belongs on AuthProfile. Phone sign-in remains unchanged.
  const accountEmail = contactEmail || email;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const user = await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${phone.e164}, 0))::text`;
          const business = await tx.business.findUnique({
            where: { id: businessId },
            select: { isActive: true },
          });
          if (!business?.isActive) throw customerRegistrationUnavailable();
          const auth = await tx.authProfile.findUnique({
            where: {
              provider_providerId: {
                provider: AuthProvider.Supabase,
                providerId: identityId,
              },
            },
            include: { user: { include: { phoneNumber: true } } },
          });
          const existing = auth?.user;
          if (existing) {
            assertAvailableUser(existing, businessId);
            if (existing.customerProfileId) {
              const profile = await tx.customerProfile.findFirst({
                where: {
                  id: existing.customerProfileId,
                  businessId,
                  isActive: true,
                  isDeleted: false,
                },
              });
              if (!profile) throw customerRegistrationUnavailable();
              if (portal) {
                const matches = await tx.$queryRaw<{ id: number }[]>(
                  customerPhoneMatchesSql(phone, businessId),
                );
                if (matches.length !== 1 || matches[0].id !== profile.id)
                  throw customerRegistrationUnavailable();
              }
              return existing;
            }
          }
          const matches = await tx.$queryRaw<{ id: number }[]>(
            customerPhoneMatchesSql(phone, businessId),
          );
          if (matches.length > 1) throw customerRegistrationUnavailable();
          let profile = matches.length
            ? await tx.customerProfile.findFirst({
                where: { id: matches[0].id, businessId },
                include: { user: true },
              })
            : null;
          if (
            matches.length &&
            (!profile || profile.isDeleted || !profile.isActive)
          )
            throw customerRegistrationUnavailable();
          if (profile?.user) throw linked();
          if (portal && profile) {
            const history = await tx.parcel.findFirst({
              where: {
                OR: [{ senderId: profile.id }, { recipientId: profile.id }],
              },
              select: { id: true },
            });
            if (history) {
              const where = {
                customerProfileId: profile.id,
                phone: phone.e164,
                approvedAt: { lt: portal.challengeCreatedAt },
                expiresAt: { gt: new Date() },
              };
              if (portal.lookupOnly) {
                if (!(await tx.customerPhoneLinkApproval.findFirst({ where })))
                  throw customerRegistrationUnavailable();
                return null;
              }
              const approval = await tx.customerPhoneLinkApproval.deleteMany({
                where,
              });
              if (approval.count !== 1) throw customerRegistrationUnavailable();
              await tx.auditLog.create({
                data: {
                  action: 'UPDATE',
                  entityType: 'CustomerProfile',
                  entityId: String(profile.id),
                  description: 'Approved phone account link completed',
                  businessId,
                },
              });
            }
          }
          if (portal?.lookupOnly) return null;
          if (
            accountEmail &&
            (await tx.user.findFirst({
              where: {
                email: { equals: accountEmail, mode: 'insensitive' },
                ...(existing ? { id: { not: existing.id } } : {}),
              },
              select: { id: true },
            }))
          )
            throw linked();
          const phoneData = {
            countryCode: phone.countryCode,
            number: phone.number,
          };
          const contact = await tx.phone.upsert({
            where: { countryCode_number: phoneData },
            create: phoneData,
            update: {},
          });
          if (!profile) {
            const createdProfile = await tx.customerProfile.create({
              data: {
                businessId,
                phoneId: contact.id,
                firstName: dto.firstName?.trim() || existing?.firstName || null,
                lastName: dto.lastName?.trim() || existing?.lastName || null,
                ...(contactEmail && { email: contactEmail }),
              },
            });
            profile = { ...createdProfile, user: null };
          } else if (contactEmail) {
            await tx.customerProfile.updateMany({
              where: { id: profile.id, businessId },
              data: { email: contactEmail },
            });
          }
          if (existing) {
            const changed = await tx.user.updateMany({
              where: {
                id: existing.id,
                businessId,
                customerProfileId: null,
                isDeleted: false,
                isBlocked: false,
                isAdmin: false,
                isSuperAdmin: false,
                type: UserType.Customer,
              },
              data: {
                customerProfileId: profile.id,
                ...(contactEmail && { email: contactEmail }),
              },
            });
            if (changed.count !== 1) throw customerRegistrationUnavailable();
            return {
              ...existing,
              customerProfileId: profile.id,
              ...(contactEmail && { email: contactEmail }),
            };
          }
          const account = await tx.user.create({
            data: {
              email: accountEmail,
              firstName: dto.firstName?.trim() || profile.firstName || null,
              lastName: dto.lastName?.trim() || profile.lastName || null,
              phoneId: contact.id,
              type: UserType.Customer,
              businessId,
              customerProfileId: profile.id,
            },
            include: { phoneNumber: true },
          });
          await tx.authProfile.create({
            data: {
              userId: account.id,
              provider: AuthProvider.Supabase,
              providerId: identityId,
              email,
              phone: phone.e164,
              lastSignIn: new Date(),
            },
          });
          return account;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      return user ? new UserDto(user) : null;
    } catch (error) {
      if (['P2002', 'P2034'].includes(error?.code)) {
        if (attempt < 2) continue;
        throw customerRegistrationUnavailable();
      }
      throw error;
    }
  }
  throw customerRegistrationUnavailable();
}
