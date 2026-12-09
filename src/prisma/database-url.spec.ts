import { runtimeDatabaseUrl } from './database-url';

describe('runtime database connection budget', () => {
  it.each(['postgres', 'postgresql'])(
    'bounds %s queries while retaining credentials, TLS and pool settings',
    (protocol) => {
      const value = `${protocol}://app:p%40ss@db.example:6543/app?sslmode=require&pgbouncer=true&connection_limit=5&pool_timeout=20&schema=tenant`;
      const configured = new URL(runtimeDatabaseUrl(value)!);
      const original = new URL(value);
      expect(configured.searchParams.get('socket_timeout')).toBe('30');
      for (const [key, setting] of original.searchParams)
        expect(configured.searchParams.get(key)).toBe(setting);
      for (const key of [
        'protocol',
        'hostname',
        'port',
        'pathname',
        'username',
        'password',
      ] as const)
        expect(configured[key]).toBe(original[key]);
    },
  );
  it.each(['10', '60', '0'])(
    'honors the deployment socket_timeout=%s without rewriting the URL',
    (timeout) => {
      const value = `postgresql://app:secret@db.example/app?socket_timeout=${timeout}`;
      expect(runtimeDatabaseUrl(value)).toBe(value);
    },
  );
  it('is idempotent when configuring the client and logging startup settings', () => {
    const once = runtimeDatabaseUrl('postgresql://db.example/app');
    expect(runtimeDatabaseUrl(once)).toBe(once);
  });
  it('leaves missing configuration to the existing startup validation', () => {
    expect(runtimeDatabaseUrl(undefined)).toBeUndefined();
    expect(runtimeDatabaseUrl('')).toBe('');
  });
});
