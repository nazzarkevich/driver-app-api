export function swaggerEnabled(env: NodeJS.ProcessEnv): boolean {
  return (
    env.SWAGGER_ENABLED === 'true' ||
    (env.NODE_ENV !== 'production' && env.SWAGGER_ENABLED !== 'false')
  );
}

export function legacySignupEnabled(env: NodeJS.ProcessEnv): boolean {
  return (
    env.LEGACY_SIGNUP_ENABLED === 'true' ||
    (env.NODE_ENV !== 'production' && env.LEGACY_SIGNUP_ENABLED !== 'false')
  );
}

export function serverPort(env: NodeJS.ProcessEnv): number {
  const value = env.PORT ?? '3000';
  const port = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}
