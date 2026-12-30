import { EmailService } from 'src/email/email.service';
import { registerVerifiedCustomer } from './customer-registration';
import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { AuthProvider, UserType, StaffApprovalStatus } from '@prisma/client';
import { RegisterStaffDto } from '../dtos/register-staff.dto';
import { assertAccountAccess, STAFF_APPLICATION_TYPES } from '../staff-access';

import { SignInDto } from '../dtos/sign-in.dto';
import { CreateUserDto } from '../dtos/create-user.dto';
import { RegisterCustomerDto } from '../dtos/register-customer.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseService } from 'src/supabase/supabase.service';
import { UserDto } from '../dtos/user.dto';
import { AuthProfilesService } from '../auth-profiles/auth-profiles.service';
import { BusinessesService } from 'src/businesses/businesses.service';
import { TokenStorageService } from 'src/auth/token-storage.service';
import { AppName, getAllowedAppsForUser } from 'src/permissions/permissions';
import { TokenUtils } from 'src/utils/token.utils';

@Injectable()
export class AuthService {
  private refreshLocks = new Map<string, Promise<any>>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly authProfilesService: AuthProfilesService,
    private readonly businessesService: BusinessesService,
    private readonly tokenStorageService: TokenStorageService,
    private readonly emails: EmailService,
  ) {}

  private async findUserBySupabaseId(supabaseId: string) {
    const authProfile = await this.prismaService.authProfile.findUnique({
      where: {
        provider_providerId: {
          provider: AuthProvider.Supabase,
          providerId: supabaseId,
        },
      },
      include: {
        user: {
          include: {
            phoneNumber: true,
            driverProfile: true,
            courierProfile: true,
            business: true,
          },
        },
      },
    });

    return authProfile?.user ?? null;
  }

  async refreshToken(
    refreshToken: string,
    oldAccessToken?: string,
  ): Promise<{
    token: string;
    refreshToken: string;
    user: UserDto;
    dbUser?: any;
  }> {
    if (!refreshToken || refreshToken.trim() === '') {
      throw new BadRequestException('Refresh token is required');
    }

    const lockKey = refreshToken.substring(0, 20);

    console.log('[AuthTrace] refresh requested', {
      ...TokenUtils.diagnostics(oldAccessToken, refreshToken),
      joiningExistingRequest: this.refreshLocks.has(lockKey),
    });

    if (this.refreshLocks.has(lockKey)) {
      return this.refreshLocks.get(lockKey);
    }

    const refreshPromise = this.performTokenRefresh(
      refreshToken,
      oldAccessToken,
    );
    this.refreshLocks.set(lockKey, refreshPromise);

    try {
      const result = await refreshPromise;
      return result;
    } finally {
      this.refreshLocks.delete(lockKey);
    }
  }

  private async performTokenRefresh(
    refreshToken: string,
    oldAccessToken?: string,
  ): Promise<{
    token: string;
    refreshToken: string;
    user: UserDto;
    dbUser?: any;
  }> {
    try {
      const { data, error } = await this.supabaseService
        .createAuthClient()
        .auth.refreshSession({
          refresh_token: refreshToken,
        });

      if (error) {
        console.warn('[AuthTrace] refresh rejected', {
          refreshFingerprint: TokenUtils.fingerprint(refreshToken),
          code: error.code,
          status: error.status,
        });
        if (error.message?.includes('Already Used')) {
          throw new UnauthorizedException(
            'Refresh token has already been used. Please use the latest tokens or log in again.',
          );
        }
        if (error.message?.includes('expired') || error.status === 401) {
          throw new UnauthorizedException(
            'Refresh token has expired. Please log in again.',
          );
        }
        throw new UnauthorizedException(
          `Token refresh failed: ${error.message}`,
        );
      }

      if (!data.session) {
        throw new UnauthorizedException(
          'Failed to refresh session. Please log in again.',
        );
      }

      this.authProfilesService
        .updateLastSignIn(data.session.user.id)
        .catch((err) =>
          console.warn(`⚠️  Failed to update last sign-in: ${err.message}`),
        );

      const user = await this.findUserBySupabaseId(data.session.user.id);

      if (!user) {
        throw new UnauthorizedException(
          'User not found in application database',
        );
      }

      assertAccountAccess(user);

      const refreshTokenExpiresAt = new Date();
      refreshTokenExpiresAt.setDate(refreshTokenExpiresAt.getDate() + 30);

      if (oldAccessToken) {
        this.tokenStorageService.updateAccessToken(
          oldAccessToken,
          data.session.access_token,
          data.session.refresh_token,
          refreshTokenExpiresAt,
        );
      } else {
        this.tokenStorageService.storeRefreshToken(
          data.session.access_token,
          data.session.refresh_token,
          user.id.toString(),
          refreshTokenExpiresAt,
        );
      }

      console.log('[AuthTrace] refresh succeeded', {
        previousRefreshFingerprint: TokenUtils.fingerprint(refreshToken),
        ...TokenUtils.diagnostics(
          data.session.access_token,
          data.session.refresh_token,
        ),
      });

      return {
        token: data.session.access_token,
        refreshToken: data.session.refresh_token,
        user: new UserDto(user),
        dbUser: user,
      };
    } catch (error) {
      if (oldAccessToken) {
        this.tokenStorageService.removeToken(oldAccessToken);
      }

      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      throw new UnauthorizedException(
        'An error occurred while refreshing your session. Please log in again.',
      );
    }
  }

  async logout(accessToken: string, userId?: string): Promise<void> {
    try {
      if (accessToken) {
        const { error } =
          await this.supabaseService.client.auth.admin.signOut(accessToken);
        if (error) {
          console.error('Error signing out from Supabase:', error.message);
        }
      }

      if (userId) {
        this.tokenStorageService.removeUserTokens(userId);
      } else {
        this.tokenStorageService.removeToken(accessToken);
      }
    } catch (error) {
      console.error('Error during logout:', error);
      if (userId) {
        this.tokenStorageService.removeUserTokens(userId);
      } else {
        this.tokenStorageService.removeToken(accessToken);
      }
    }
  }

  async signUp({
    email,
    password,
    firstName,
    lastName,
    phoneNumber,
    countryCode,
  }: CreateUserDto): Promise<{
    token: string;
    refreshToken: string;
    user: UserDto;
  }> {
    const { data: authData, error: authError } = await this.supabaseService
      .createAuthClient()
      .auth.signUp({
        email,
        password,
        options: { data: { firstName, lastName } },
      });

    if (authError || !authData.user) {
      const msg = authError?.message?.toLowerCase() ?? '';
      if (
        msg.includes('already registered') ||
        msg.includes('already exists')
      ) {
        throw new ConflictException(
          'An account with this email address already exists',
        );
      }
      throw new BadRequestException(
        authError?.message || 'Failed to create account',
      );
    }

    const businessId = await this.businessesService.getDefaultBusinessId();

    const user = await this.prismaService.user.create({
      data: {
        email,
        firstName,
        lastName,
        type: UserType.Customer,
        business: { connect: { id: businessId } },
        ...(phoneNumber &&
          countryCode && {
            phoneNumber: {
              connectOrCreate: {
                where: {
                  countryCode_number: { countryCode, number: phoneNumber },
                },
                create: { countryCode, number: phoneNumber },
              },
            },
          }),
      },
      include: { phoneNumber: true },
    });

    await this.authProfilesService.createOrUpdate(
      user.id,
      authData.user.id,
      AuthProvider.Supabase,
      new Date(),
      email,
    );

    if (authData.session?.access_token && authData.session?.refresh_token) {
      const refreshTokenExpiresAt = new Date();
      refreshTokenExpiresAt.setDate(refreshTokenExpiresAt.getDate() + 30);

      this.tokenStorageService.storeRefreshToken(
        authData.session.access_token,
        authData.session.refresh_token,
        user.id.toString(),
        refreshTokenExpiresAt,
      );
    }

    return {
      token: authData.session?.access_token,
      refreshToken: authData.session?.refresh_token,
      user: new UserDto(user),
    };
  }

  async registerStaff(dto: RegisterStaffDto) {
    const type =
      dto.app === 'admin'
        ? UserType.InternationalDriver
        : (dto.type ?? UserType.InternationalDriver);
    if (dto.type && !STAFF_APPLICATION_TYPES.includes(dto.type))
      throw new BadRequestException('Invalid staff role');
    if (!STAFF_APPLICATION_TYPES.includes(type))
      throw new BadRequestException('Invalid staff role');
    if (dto.firstName.trim().length < 2 || dto.lastName.trim().length < 2) {
      throw new BadRequestException(
        'Вкажіть ім’я та прізвище (мінімум 2 символи)',
      );
    }
    const businessId = await this.businessesService.getDefaultBusinessId();
    const email = dto.email.trim().toLowerCase();
    if (await this.prismaService.user.findFirst({ where: { email } })) {
      throw new ConflictException({
        code: 'STAFF_EMAIL_EXISTS',
        message: 'Account already exists',
      });
    }
    const number = dto.phoneNumber;
    if (
      typeof number !== 'string' ||
      !/^\d{6,14}$/.test(number) ||
      typeof dto.countryCode !== 'string' ||
      !/^\+[1-9]\d{0,3}$/.test(dto.countryCode)
    ) {
      throw new BadRequestException('Введіть коректний номер телефону');
    }
    if (
      (dto.countryCode === '+380' && number.length !== 9) ||
      (dto.countryCode === '+44' && number.length !== 10) ||
      dto.countryCode.length - 1 + number.length > 15 ||
      /^0+$/.test(number)
    ) {
      throw new BadRequestException('Введіть коректний номер телефону');
    }
    const { data, error } =
      await this.supabaseService.client.auth.admin.createUser({
        email,
        password: dto.password,
        email_confirm: true,
        user_metadata: {
          firstName: dto.firstName.trim(),
          lastName: dto.lastName.trim(),
        },
      });
    if (error?.status === 429)
      throw new HttpException(
        {
          code: 'STAFF_SIGNUP_RATE_LIMITED',
          message: 'Too many signup attempts',
        },
        429,
      );
    if (error?.code === 'email_exists' || error?.code === 'user_already_exists')
      throw new ConflictException({
        code: 'STAFF_EMAIL_EXISTS',
        message: 'Account already exists',
      });
    if (error || !data.user) {
      throw new BadRequestException(
        'Не вдалося зареєструвати акаунт. Перевірте пошту або зверніться до адміністратора.',
      );
    }
    try {
      await this.prismaService.$transaction(async (tx) => {
        const phone = await tx.phone.upsert({
          where: {
            countryCode_number: { countryCode: dto.countryCode, number },
          },
          create: { countryCode: dto.countryCode, number },
          update: {},
        });
        const user = await tx.user.create({
          data: {
            email,
            firstName: dto.firstName.trim(),
            lastName: dto.lastName.trim(),
            businessId,
            phoneId: phone.id,
            type,
            staffApprovalStatus: StaffApprovalStatus.Pending,
            isAdmin: false,
            isSuperAdmin: false,
          },
        });
        await tx.authProfile.create({
          data: {
            userId: user.id,
            provider: AuthProvider.Supabase,
            providerId: data.user.id,
            email,
          },
        });
        await this.emails.enqueueStaffEmail(tx, user, 'registration');
      });
    } catch (creationError) {
      const linked = await this.prismaService.authProfile.findUnique({
        where: {
          provider_providerId: {
            provider: AuthProvider.Supabase,
            providerId: data.user.id,
          },
        },
      });
      if (!linked)
        await this.supabaseService.client.auth.admin
          .deleteUser(data.user.id)
          .catch(() => undefined);
      throw creationError;
    }
    // The identity is confirmed without email; persisted Pending status still gates every app.
    return {
      staffApprovalStatus: StaffApprovalStatus.Pending,
      message: 'Заявку надіслано',
    };
  }

  async signIn({ email, password, app }: SignInDto): Promise<{
    token: string;
    refreshToken: string;
    allowedApps: AppName[];
    user: UserDto;
  }> {
    const {
      data: { session },
      error,
    } = await this.supabaseService.createAuthClient().auth.signInWithPassword({
      email,
      password,
    });

    if (error || !session) {
      if (error?.code === 'email_not_confirmed') {
        const applicant = await this.prismaService.user.findFirst({
          where: { email: email.trim().toLowerCase(), isDeleted: false },
          select: { staffApprovalStatus: true, isBlocked: true },
        });
        if (applicant?.isBlocked)
          throw new UnauthorizedException({
            code: 'ACCOUNT_UNAVAILABLE',
            message: 'Account is unavailable',
          });
        if (applicant?.staffApprovalStatus === StaffApprovalStatus.Pending)
          throw new ForbiddenException({
            code: 'STAFF_APPROVAL_PENDING',
            message: 'Account awaits administrator approval',
          });
      }
      if (error?.code === 'email_not_confirmed')
        throw new UnauthorizedException({
          code: 'EMAIL_NOT_CONFIRMED',
          message: 'Verify your email before signing in',
        });
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid credentials',
      });
    }

    this.authProfilesService
      .updateLastSignIn(session.user.id)
      .catch((err) =>
        console.warn(`⚠️  Failed to update last sign-in: ${err.message}`),
      );

    let user = await this.findUserBySupabaseId(session.user.id);

    if (!user) {
      if (!session.user.email || !session.user.email_confirmed_at)
        throw new UnauthorizedException(
          'User not found in application database',
        );
      const userByEmail = await this.prismaService.user.findFirst({
        where: {
          email: session.user.email.trim().toLowerCase(),
          // Email fallback is only for legacy accounts without an identity.
          // A contact-email match must never attach another Supabase identity.
          authProfiles: { none: {} },
        },
        include: {
          phoneNumber: true,
          driverProfile: true,
          courierProfile: true,
          business: true,
        },
      });

      if (userByEmail) {
        await this.authProfilesService.createOrUpdate(
          userByEmail.id,
          session.user.id,
          AuthProvider.Supabase,
          new Date(),
          email,
        );
        user = userByEmail;
      } else {
        throw new UnauthorizedException(
          'User not found in application database',
        );
      }
    }

    assertAccountAccess(user);

    const allowedApps = getAllowedAppsForUser(user);

    if (app && !allowedApps.includes(app)) {
      throw new ForbiddenException(`Access to '${app}' is not allowed`);
    }

    const refreshTokenExpiresAt = new Date();
    refreshTokenExpiresAt.setDate(refreshTokenExpiresAt.getDate() + 30);

    this.tokenStorageService.storeRefreshToken(
      session.access_token,
      session.refresh_token,
      user.id.toString(),
      refreshTokenExpiresAt,
    );

    console.log(
      '[AuthTrace] login succeeded',
      TokenUtils.diagnostics(session.access_token, session.refresh_token),
    );

    return {
      token: session.access_token,
      refreshToken: session.refresh_token,
      allowedApps,
      user: new UserDto(user),
    };
  }

  async handleOAuthSignIn(
    provider: string,
    token: string,
    app?: AppName,
  ): Promise<{
    token: string;
    refreshToken: string;
    allowedApps: AppName[];
    user: UserDto;
  }> {
    const { data, error } = await this.supabaseService
      .createAuthClient()
      .auth.signInWithIdToken({
        provider: provider as any,
        token,
      });

    if (error || !data.session) {
      throw new UnauthorizedException(
        error?.message || `Failed to authenticate with ${provider}`,
      );
    }

    const supabaseUser = data.session.user;

    let user = await this.findUserBySupabaseId(supabaseUser.id);

    this.authProfilesService
      .updateLastSignIn(supabaseUser.id)
      .catch((err) =>
        console.warn(`⚠️  Failed to update auth profile: ${err.message}`),
      );

    if (!user) {
      const finalBusinessId =
        await this.businessesService.getDefaultBusinessId();

      const userData = supabaseUser.user_metadata || {};

      user = await this.prismaService.user.create({
        data: {
          email: supabaseUser.email,
          firstName: userData.full_name?.split(' ')[0] || userData.name || null,
          lastName: userData.full_name?.split(' ').slice(1).join(' ') || null,
          type: UserType.Customer,
          business: { connect: { id: finalBusinessId } },
          ...(userData.phone && {
            phoneNumber: {
              create: { countryCode: '+44', number: userData.phone },
            },
          }),
        },
        include: {
          phoneNumber: true,
          driverProfile: true,
          courierProfile: true,
          business: true,
        },
      });

      await this.authProfilesService.createOrUpdate(
        user.id,
        supabaseUser.id,
        AuthProvider.Supabase,
        new Date(),
        supabaseUser.email,
      );
    }

    assertAccountAccess(user);

    const allowedApps = getAllowedAppsForUser(user);

    if (app && !allowedApps.includes(app)) {
      throw new ForbiddenException(`Access to '${app}' is not allowed`);
    }

    const refreshTokenExpiresAt = new Date();
    refreshTokenExpiresAt.setDate(refreshTokenExpiresAt.getDate() + 30);

    this.tokenStorageService.storeRefreshToken(
      data.session.access_token,
      data.session.refresh_token,
      user.id.toString(),
      refreshTokenExpiresAt,
    );

    return {
      token: data.session.access_token,
      refreshToken: data.session.refresh_token,
      allowedApps,
      user: new UserDto(user),
    };
  }

  async registerCustomer(
    dto: RegisterCustomerDto,
    supabaseUserId: string,
  ): Promise<{ user: UserDto }> {
    const businessId = await this.businessesService.getDefaultBusinessId();
    return registerVerifiedCustomer(
      this.prismaService,
      this.supabaseService,
      dto,
      supabaseUserId,
      businessId,
    );
  }
}
