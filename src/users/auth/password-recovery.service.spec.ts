import { PasswordRecoveryService } from './password-recovery.service';
import { ForgotPasswordDto, ResetPasswordDto } from './password-recovery.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PasswordRecoveryRateLimitGuard } from './password-recovery-rate-limit.guard';

const token = 'a'.repeat(56);
function setup() {
  const profile = {
    providerId: 'supabase-7',
    userId: 7,
    user: { isDeleted: false, staffApprovalStatus: 'Pending', isAdmin: false },
  };
  const prisma = {
    authProfile: {
      findFirst: jest.fn().mockResolvedValue(profile),
      findUnique: jest.fn().mockResolvedValue(profile),
    },
  };
  const auth = {
    verifyOtp: jest.fn().mockResolvedValue({
      data: {
        user: { id: 'supabase-7' },
        session: { access_token: 'recovery-session' },
      },
      error: null,
    }),
    updateUser: jest
      .fn()
      .mockResolvedValue({ data: { user: { id: 'supabase-7' } }, error: null }),
  };
  const admin = {
    generateLink: jest.fn().mockResolvedValue({
      data: {
        properties: { hashed_token: token },
        user: { id: 'supabase-7' },
      },
      error: null,
    }),
    signOut: jest.fn().mockResolvedValue({ error: null }),
  };
  const supabase = {
    client: { auth: { admin } },
    createAuthClient: jest.fn().mockReturnValue({ auth }),
  };
  const emails = {
    enabled: true,
    sendPasswordRecovery: jest.fn().mockResolvedValue(undefined),
  };
  const tokens = { removeUserTokens: jest.fn() };
  const service = new PasswordRecoveryService(
    prisma as any,
    supabase as any,
    emails as any,
    tokens as any,
  );
  return { service, prisma, supabase, auth, admin, emails, tokens, profile };
}

describe('password recovery', () => {
  it('normalizes email and sends a recovery hash only to its linked identity', async () => {
    const { service, admin, emails } = setup();
    await expect(
      service.requestReset({ email: ' OLENA@example.com ' }),
    ).resolves.toEqual({ success: true });
    expect(admin.generateLink).toHaveBeenCalledWith({
      type: 'recovery',
      email: 'olena@example.com',
    });
    expect(emails.sendPasswordRecovery).toHaveBeenCalledWith(
      'olena@example.com',
      token,
    );
  });
  it('returns the same response for unknown addresses, delivery errors and provider errors', async () => {
    const { service, prisma, admin, emails } = setup();
    prisma.authProfile.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.requestReset({ email: 'unknown@example.com' }),
    ).resolves.toEqual({ success: true });
    expect(admin.generateLink).not.toHaveBeenCalled();
    admin.generateLink.mockResolvedValueOnce({
      data: null,
      error: { status: 500 },
    });
    await expect(
      service.requestReset({ email: 'known@example.com' }),
    ).resolves.toEqual({ success: true });
    emails.sendPasswordRecovery.mockRejectedValueOnce(
      new Error('secret-provider-response'),
    );
    await expect(
      service.requestReset({ email: 'other@example.com' }),
    ).resolves.toEqual({ success: true });
  });
  it('does not send a link for a mismatched Supabase identity', async () => {
    const { service, admin, emails } = setup();
    admin.generateLink.mockResolvedValueOnce({
      data: { properties: { hashed_token: token }, user: { id: 'other-user' } },
      error: null,
    });
    await service.requestReset({ email: 'known@example.com' });
    expect(emails.sendPasswordRecovery).not.toHaveBeenCalled();
  });
  it('suppresses concurrent resends for one minute, including unknown addresses', async () => {
    jest.useFakeTimers();
    try {
      const { service, admin } = setup();
      await Promise.all([
        service.requestReset({ email: 'olena@example.com' }),
        service.requestReset({ email: 'OLENA@example.com' }),
      ]);
      expect(admin.generateLink).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60001);
      await service.requestReset({ email: 'olena@example.com' });
      expect(admin.generateLink).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
  it('fails consistently before looking up accounts when delivery is disabled', async () => {
    const { service, emails, prisma } = setup();
    emails.enabled = false;
    await expect(
      service.requestReset({ email: 'olena@example.com' }),
    ).rejects.toMatchObject({ status: 503 });
    expect(prisma.authProfile.findFirst).not.toHaveBeenCalled();
  });
  it('verifies recovery on an isolated client, changes the password, revokes sessions, and returns no credentials', async () => {
    const { service, auth, admin, supabase, tokens, profile } = setup();
    await expect(
      service.resetPassword({ tokenHash: token, password: 'NewPassword1!' }),
    ).resolves.toEqual({ success: true });
    expect(supabase.createAuthClient).toHaveBeenCalledTimes(1);
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      type: 'recovery',
      token_hash: token,
    });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'NewPassword1!' });
    expect(admin.signOut).toHaveBeenCalledWith('recovery-session', 'global');
    expect(tokens.removeUserTokens).toHaveBeenCalledWith('7');
    expect(profile.user).toEqual({
      isDeleted: false,
      staffApprovalStatus: 'Pending',
      isAdmin: false,
    });
  });
  it.each(['otp_expired', 'invalid_token'])(
    'rejects %s without a password write',
    async (code) => {
      const { service, auth } = setup();
      auth.verifyOtp.mockResolvedValueOnce({
        data: { user: null, session: null },
        error: { code, status: 403 },
      });
      await expect(
        service.resetPassword({ tokenHash: token, password: 'NewPassword1!' }),
      ).rejects.toMatchObject({ response: { code: 'PASSWORD_RESET_INVALID' } });
      expect(auth.updateUser).not.toHaveBeenCalled();
    },
  );
  it('lets Supabase reject token replay before a second password write', async () => {
    const { service, auth } = setup();
    await service.resetPassword({
      tokenHash: token,
      password: 'NewPassword1!',
    });
    auth.verifyOtp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'otp_expired', status: 403 },
    });
    await expect(
      service.resetPassword({
        tokenHash: token,
        password: 'AnotherPassword1!',
      }),
    ).rejects.toMatchObject({ response: { code: 'PASSWORD_RESET_INVALID' } });
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });
  it('does not change passwords for unlinked or deleted identities and closes recovery sessions', async () => {
    const { service, prisma, auth, admin } = setup();
    prisma.authProfile.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.resetPassword({ tokenHash: token, password: 'NewPassword1!' }),
    ).rejects.toMatchObject({ response: { code: 'PASSWORD_RESET_INVALID' } });
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(admin.signOut).toHaveBeenCalled();
  });
  it('asks for a fresh link if the consumed token cannot finish saving', async () => {
    const { service, auth, admin, tokens } = setup();
    auth.updateUser.mockResolvedValueOnce({
      data: null,
      error: { code: 'same_password' },
    });
    await expect(
      service.resetPassword({ tokenHash: token, password: 'NewPassword1!' }),
    ).rejects.toMatchObject({
      response: { code: 'PASSWORD_RESET_SAME_PASSWORD' },
    });
    expect(admin.signOut).toHaveBeenCalled();
    expect(tokens.removeUserTokens).not.toHaveBeenCalled();
    auth.updateUser.mockRejectedValueOnce(new Error('network error'));
    await expect(
      service.resetPassword({ tokenHash: token, password: 'NewPassword1!' }),
    ).rejects.toMatchObject({
      response: { code: 'PASSWORD_RESET_NEW_LINK_REQUIRED' },
    });
  });
  it('does not report a persisted password as failed if session cleanup is unavailable', async () => {
    const { service, admin } = setup();
    admin.signOut.mockRejectedValueOnce(new Error('provider-down'));
    await expect(
      service.resetPassword({ tokenHash: token, password: 'NewPassword1!' }),
    ).resolves.toEqual({ success: true });
  });
  it('rejects malformed tokens and weak passwords before recovery can be consumed', async () => {
    expect(
      await validate(
        plainToInstance(ResetPasswordDto, {
          tokenHash: token,
          password: 'NewPassword1!',
        }),
      ),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(ResetPasswordDto, {
          tokenHash: 'bad',
          password: 'weak',
        }),
      ),
    ).toHaveLength(2);
    const dto = plainToInstance(ForgotPasswordDto, {
      email: ' OLENA@example.com ',
    });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.email).toBe('olena@example.com');
  });
  it('rate limits by IP and endpoint and provides Retry-After', () => {
    const guard = new PasswordRecoveryRateLimitGuard();
    const setHeader = jest.fn();
    const request = { path: '/auth/password/forgot', ip: '127.0.0.1' };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ setHeader }),
      }),
    };
    for (let count = 0; count < 10; count++)
      expect(guard.canActivate(context as any)).toBe(true);
    expect(() => guard.canActivate(context as any)).toThrow();
    expect(setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
    request.path = '/auth/password/reset';
    expect(guard.canActivate(context as any)).toBe(true);
  });
});
