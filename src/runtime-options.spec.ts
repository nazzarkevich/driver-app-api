import {
  legacySignupEnabled,
  serverPort,
  swaggerEnabled,
} from './runtime-options';

describe('production HTTP configuration', () => {
  it('disables public documentation and legacy signup by default in production', () => {
    expect(swaggerEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(legacySignupEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(
      swaggerEnabled({ NODE_ENV: 'production', SWAGGER_ENABLED: 'true' }),
    ).toBe(true);
    expect(
      legacySignupEnabled({
        NODE_ENV: 'production',
        LEGACY_SIGNUP_ENABLED: 'true',
      }),
    ).toBe(true);
  });
  it('preserves development docs/signup and explicit opt outs', () => {
    expect(swaggerEnabled({})).toBe(true);
    expect(legacySignupEnabled({})).toBe(true);
    expect(swaggerEnabled({ SWAGGER_ENABLED: 'false' })).toBe(false);
    expect(legacySignupEnabled({ LEGACY_SIGNUP_ENABLED: 'false' })).toBe(false);
  });
  it('uses the configured Railway port with a local default', () => {
    expect(serverPort({ PORT: '8080' })).toBe(8080);
    expect(serverPort({})).toBe(3000);
  });
  it.each(['', '0', '-1', '65536', '3000x', '3e3', '3.5'])(
    'rejects invalid PORT %s',
    (PORT) => {
      expect(() => serverPort({ PORT })).toThrow();
    },
  );
});
