// Prisma's PostgreSQL socket timeout is in seconds. Keep slow/lost database
// connections bounded without changing explicit deployment settings.
export function runtimeDatabaseUrl(value?: string): string | undefined {
  if (!value) return value;
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) return value;
  if (url.searchParams.has('socket_timeout')) return value;
  url.searchParams.set('socket_timeout', '30');
  return url.toString();
}
