const sensitiveKey =
  /password|token|secret|authorization|cookie|apikey|credential|reseturl|recoveryurl/i;
const transportKeys = new Set([
  'requestbody',
  'responsedata',
  'query',
  'params',
  'error',
]);

export function sanitizeAuditMetadata(value: unknown, depth = 0): any {
  if (depth > 20) return '[REDACTED]';
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditMetadata(item, depth + 1));
  }
  if (typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const normalized = key.replace(/[^a-z0-9]/gi, '');
      return [
        key,
        sensitiveKey.test(normalized) || transportKeys.has(normalized)
          ? '[REDACTED]'
          : sanitizeAuditMetadata(item, depth + 1),
      ];
    }),
  );
}
