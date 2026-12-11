import { AuthController } from './auth.controller';

describe('explicit token refresh API', () => {
  it('rejects a request without a refresh credential before invoking auth', async () => {
    const refreshToken = jest.fn();
    const controller = new AuthController(
      { refreshToken } as any,
      {} as any,
      {} as any,
    );
    await expect(
      controller.refreshToken(
        {} as any,
        { headers: {}, get: () => undefined } as any,
      ),
    ).rejects.toThrow('Refresh token is required');
    expect(refreshToken).not.toHaveBeenCalled();
  });
  it('passes body refresh credentials and the old access token to token rotation', async () => {
    const result = { token: 'new-access', refreshToken: 'new-refresh' };
    const refreshToken = jest.fn().mockResolvedValue(result);
    const controller = new AuthController(
      { refreshToken } as any,
      {} as any,
      {} as any,
    );
    await expect(
      controller.refreshToken({ refreshToken: 'body-refresh' }, {
        get: () => undefined,
        headers: {
          authorization: 'Bearer old-access',
          'x-refresh-token': 'header-refresh',
        },
      } as any),
    ).resolves.toBe(result);
    expect(refreshToken).toHaveBeenCalledWith('body-refresh', 'old-access');
  });
  it('accepts the legacy refresh header without storing or returning credentials itself', async () => {
    const refreshToken = jest.fn().mockResolvedValue({ token: 'new-access' });
    const controller = new AuthController(
      { refreshToken } as any,
      {} as any,
      {} as any,
    );
    await controller.refreshToken(
      {} as any,
      {
        headers: { 'x-refresh-token': 'header-refresh' },
        get: () => undefined,
      } as any,
    );
    expect(refreshToken).toHaveBeenCalledWith('header-refresh', undefined);
  });
});
