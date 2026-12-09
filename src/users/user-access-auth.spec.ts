import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from './auth/auth.service';
import { SupabaseAuthGuard } from '../guards/supabase-auth.guard';
import { AppName } from '../permissions/permissions';
import { UserType } from '@prisma/client';

const account = {
  id: 21,
  businessId: 3,
  type: UserType.Manager,
  isAdmin: true,
  isSuperAdmin: false,
  isBlocked: true,
  isDeleted: false,
  staffApprovalStatus: 'Approved',
  business: { isActive: true },
};
describe('blocked accounts across authentication paths', () => {
  let prisma: any;
  let supabase: any;
  let profiles: any;
  let tokens: any;
  let auth: AuthService;
  beforeEach(() => {
    const session = {
      user: { id: 'supabase-id' },
      access_token: 'access',
      refresh_token: 'refresh',
    };
    const authClient = {
      signInWithPassword: jest.fn().mockResolvedValue({ data: { session } }),
      refreshSession: jest.fn().mockResolvedValue({ data: { session } }),
      getUser: jest.fn().mockResolvedValue({ data: { user: session.user } }),
    };
    prisma = {
      authProfile: {
        findUnique: jest.fn().mockResolvedValue({ user: { ...account } }),
      },
    };
    supabase = {
      createAuthClient: () => ({ auth: authClient }),
      client: { auth: authClient },
    };
    profiles = { updateLastSignIn: jest.fn().mockResolvedValue(undefined) };
    tokens = {
      storeToken: jest.fn(),
      updateToken: jest.fn(),
      removeToken: jest.fn().mockResolvedValue(undefined),
    };
    auth = new AuthService(prisma, supabase, profiles, {} as any, tokens, {
      enqueueStaffEmail: jest.fn(),
    } as any);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());
  it('shows admin approval status for older applicants with unconfirmed email', async () => {
    supabase.createAuthClient().auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: { code: 'email_not_confirmed' },
    });
    prisma.user = {
      findFirst: jest.fn().mockResolvedValue({
        staffApprovalStatus: 'Pending',
        isBlocked: false,
      }),
    };
    await expect(
      auth.signIn({
        email: 'pending@example.com',
        password: 'Password1!',
        app: AppName.ADMIN,
      }),
    ).rejects.toMatchObject({
      status: 403,
      response: expect.objectContaining({ code: 'STAFF_APPROVAL_PENDING' }),
    });
  });

  it('denies password login even if Supabase returns a valid session', async () => {
    await expect(
      auth.signIn({
        email: 'test@example.com',
        password: 'password',
        app: AppName.ADMIN,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tokens.storeToken).not.toHaveBeenCalled();
  });
  it('denies refresh even if Supabase rotates the token', async () => {
    await expect(auth.refreshToken('refresh', 'access')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(tokens.storeToken).not.toHaveBeenCalled();
    expect(tokens.updateToken).not.toHaveBeenCalled();
  });
  it('denies an existing bearer token on the next API request', async () => {
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const guard = new SupabaseAuthGuard(reflector, supabase, prisma);
    const context = {
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: 'Bearer access' },
          get: () => undefined,
        }),
      }),
    } as any;
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
  it('preserves pending approval after unblocking during login', async () => {
    prisma.authProfile.findUnique.mockResolvedValue({
      user: { ...account, isBlocked: false, staffApprovalStatus: 'Pending' },
    });
    await expect(
      auth.signIn({
        email: 'test@example.com',
        password: 'password',
        app: AppName.ADMIN,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
