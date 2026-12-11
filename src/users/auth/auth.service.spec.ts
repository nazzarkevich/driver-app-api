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
