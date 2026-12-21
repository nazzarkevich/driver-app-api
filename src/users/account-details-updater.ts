import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
export interface AccountDetailsInput {
  firstName?: string;
  lastName?: string;
  email?: string;
  phoneNumber?: string;
  phoneCountryCode?: string;
  password?: string;
  clearPhone?: boolean;
  gender?: import('@prisma/client').Gender;
  dateOfBirth?: Date;
}

@Injectable()
export class AccountDetailsUpdater {
  private readonly logger = new Logger(AccountDetailsUpdater.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
  ) {}

  // Confirm older applicants before persisting approval. No email is sent, and a
  // later transaction failure leaves the account Pending and inaccessible.
  async confirmEmailForApproval(user: { id: number; email: string }) {
    const auth = await this.prisma.authProfile.findFirst({
      where: { userId: user.id, provider: 'Supabase' },
    });
    if (!auth)
      throw new ConflictException({
        code: 'STAFF_AUTH_MISSING',
        message: 'Login identity is missing',
      });
    const result = await this.supabase.client.auth.admin.getUserById(
      auth.providerId,
    );
    const identity = result.data?.user;
    if (
      result.error ||
      !identity ||
      identity.email?.trim().toLowerCase() !== user.email?.trim().toLowerCase()
    )
      throw new ConflictException({
        code: 'STAFF_AUTH_MISSING',
        message: 'Login identity does not match this account',
      });
    if (identity.email_confirmed_at) return;
    const confirmed = await this.supabase.client.auth.admin.updateUserById(
      auth.providerId,
      { email_confirm: true },
    );
    if (confirmed.error)
      throw new ServiceUnavailableException({
        code: 'STAFF_AUTH_CONFIRM_FAILED',
        message: 'Cannot confirm login identity',
      });
  }

  async update(userId: number, businessId: number, dto: AccountDetailsInput) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, businessId, isDeleted: false },
      include: { phoneNumber: true },
    });
    if (!user) throw new NotFoundException('Account not found');
    const email = dto.email?.trim().toLowerCase();
    const changingEmail = email !== undefined && email !== user.email;
    if (
      changingEmail &&
      (await this.prisma.user.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          id: { not: userId },
        },
      }))
    )
      throw new ConflictException({
        code: 'STAFF_EMAIL_EXISTS',
        message: 'Email already exists',
      });
    const phone =
      dto.phoneNumber !== undefined || dto.phoneCountryCode !== undefined
        ? {
            countryCode:
              dto.phoneCountryCode ?? user.phoneNumber?.countryCode ?? '+380',
            number: dto.phoneNumber ?? user.phoneNumber?.number ?? '',
          }
        : undefined;
    if (
      phone &&
      (!/^\+[1-9]\d{0,3}$/.test(phone.countryCode) ||
        !/^\d+$/.test(phone.number) ||
        (phone.countryCode === '+380' && phone.number.length !== 9) ||
        (phone.countryCode === '+44' && phone.number.length !== 10) ||
        phone.countryCode.length - 1 + phone.number.length > 15)
    )
      throw new BadRequestException('Invalid phone number');
    for (const value of [dto.firstName, dto.lastName])
      if (value !== undefined && !value.trim())
        throw new BadRequestException('Name cannot be empty');
    const credentialsChanged = changingEmail || !!dto.password;
    const auth = credentialsChanged
      ? await this.prisma.authProfile.findFirst({
          where: { userId, provider: 'Supabase' },
        })
      : null;
    if (credentialsChanged && !auth)
      throw new ConflictException({
        code: 'STAFF_AUTH_MISSING',
        message: 'Login identity is missing',
      });
    let previousEmail: string | undefined;
    let previouslyConfirmed = false;
    if (auth) {
      const before = await this.supabase.client.auth.admin.getUserById(
        auth.providerId,
      );
      if (before.error || !before.data.user)
        throw new BadRequestException({
          code: 'STAFF_AUTH_UPDATE_FAILED',
          message: 'Cannot read login identity',
        });
      previousEmail = before.data.user.email;
      previouslyConfirmed = !!before.data.user.email_confirmed_at;
      const { error } = await this.supabase.client.auth.admin.updateUserById(
        auth.providerId,
        {
          ...(changingEmail
            ? { email, email_confirm: previouslyConfirmed }
            : {}),
          ...(dto.password ? { password: dto.password } : {}),
        },
      );
      if (error)
        throw new BadRequestException({
          code: 'STAFF_AUTH_UPDATE_FAILED',
          message: 'Cannot update login identity',
        });
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        const contact = phone
          ? await tx.phone.upsert({
              where: { countryCode_number: phone },
              create: phone,
              update: {},
            })
          : undefined;
        await tx.user.update({
          where: { id: userId, businessId },
          data: {
            ...(dto.firstName !== undefined
              ? { firstName: dto.firstName.trim() }
              : {}),
            ...(dto.lastName !== undefined
              ? { lastName: dto.lastName.trim() }
              : {}),
            ...(email !== undefined ? { email } : {}),
            ...(dto.clearPhone
              ? { phoneId: null }
              : contact
                ? { phoneId: contact.id }
                : {}),
            ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
            ...(dto.dateOfBirth !== undefined
              ? { dateOfBirth: dto.dateOfBirth }
              : {}),
          },
        });
        if (changingEmail && auth)
          await tx.authProfile.update({
            where: { id: auth.id },
            data: { email },
          });
      });
    } catch (error) {
      let compensationFailed = false;
      if (changingEmail && auth && previousEmail) {
        try {
          const restored = await this.supabase.client.auth.admin.updateUserById(
            auth.providerId,
            { email: previousEmail, email_confirm: previouslyConfirmed },
          );
          compensationFailed = !!restored.error;
        } catch {
          compensationFailed = true;
        }
      } else if (changingEmail) compensationFailed = true;
      if (compensationFailed)
        this.logger.error(
          `Login email reconciliation required for account ${userId}`,
        );
      // Passwords cannot be rolled back; explicitly report this partial outcome.
      if (compensationFailed || dto.password)
        throw new ConflictException({
          code: 'STAFF_AUTH_PARTIAL_UPDATE',
          message:
            'Login credentials changed but account details were not saved',
        });
      if (error?.code === 'P2002')
        throw new ConflictException({
          code: 'STAFF_EMAIL_EXISTS',
          message: 'Email already exists',
        });
      throw error;
    }
  }
}
