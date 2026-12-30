import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AppName } from 'src/permissions/permissions';

function setup() {
  const signInWithPassword = jest.fn().mockResolvedValue({
    data: { session: null },
    error: { code: 'invalid_credentials' },
  });
  const signOut = jest.fn().mockResolvedValue({ error: null });
  const tokens = { removeUserTokens: jest.fn(), removeToken: jest.fn() };
  const service = new AuthService(
    {} as any,
    {
      createAuthClient: () => ({ auth: { signInWithPassword } }),
      client: { auth: { admin: { signOut } } },
    } as any,
    {} as any,
    {} as any,
    tokens as any,
    {} as any,
  );
  return { service, signInWithPassword, signOut, tokens };
}
describe('authentication failures and revocation', () => {
  it('rejects invalid credentials without manufacturing a local session', async () => {
    const { service } = setup();
    const error = await service
      .signIn({
        email: 'staff@example.com',
        password: 'invalid',
        app: AppName.ADMIN,
      })
      .catch((error) => error);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(error.getResponse()).toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });
  it('rejects an empty refresh credential before contacting a provider', async () => {
    const { service } = setup();
    await expect(service.refreshToken('   ')).rejects.toThrow(
      'Refresh token is required',
    );
  });
  it('revokes the Supabase session and clears all locally cached tokens for the user', async () => {
    const { service, signOut, tokens } = setup();
    await service.logout('access-token', '7');
    expect(signOut).toHaveBeenCalledWith('access-token');
    expect(tokens.removeUserTokens).toHaveBeenCalledWith('7');
    expect(tokens.removeToken).not.toHaveBeenCalled();
  });
});

describe('email fallback for legacy accounts', () => {
  function setupFallback(email: string | null, confirmed: string | null) {
    const prisma = {
      authProfile: { findUnique: jest.fn().mockResolvedValue(null) },
      user: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const profiles = {
      updateLastSignIn: jest.fn().mockResolvedValue(undefined),
      createOrUpdate: jest.fn().mockResolvedValue(undefined),
    };
    const tokens = { storeRefreshToken: jest.fn() };
    const service = new AuthService(
      prisma as any,
      {
        createAuthClient: () => ({
          auth: {
            signInWithPassword: jest.fn().mockResolvedValue({
              data: {
                session: {
                  access_token: 'token',
                  refresh_token: 'refresh',
                  user: {
                    id: 'another-identity',
                    email,
                    email_confirmed_at: confirmed,
                  },
                },
              },
              error: null,
            }),
          },
        }),
      } as any,
      profiles as any,
      {} as any,
      tokens as any,
      {} as any,
    );
    return { service, prisma, profiles };
  }

  it('only considers users without an existing identity when matching a verified email', async () => {
    const { service, prisma, profiles } = setupFallback(
      ' Contact@Example.com ',
      '2026-12-30',
    );
    await expect(
      service.signIn({ email: 'contact@example.com', password: 'password' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: 'contact@example.com', authProfiles: { none: {} } },
      }),
    );
    expect(profiles.createOrUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [null, null],
    ['contact@example.com', null],
  ])(
    'does not match an application user using an absent or unverified email (%s)',
    async (email, confirmed) => {
      const { service, prisma, profiles } = setupFallback(email, confirmed);
      await expect(
        service.signIn({ email: 'contact@example.com', password: 'password' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
      expect(profiles.createOrUpdate).not.toHaveBeenCalled();
    },
  );
});
