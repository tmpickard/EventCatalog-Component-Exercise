export interface RuntimeConfig {
  nodeEnv: 'development' | 'production';
  port: number;
  databaseUrl?: string;
  appOrigin?: string;
  sessionTtlSeconds: number;
  slowRequestThresholdMs: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  eventStorage: 'memory' | 'postgres';
  repositoryMode?: 'sql' | 'drizzle';
  databaseEnabled: boolean;
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  if (nodeEnv !== 'development' && nodeEnv !== 'production') {
    throw new Error('NODE_ENV must be either "development" or "production".');
  }

  const port = parsePositiveInteger(env.PORT ?? '3001', 'PORT');
  const sessionTtlSeconds = parsePositiveInteger(
    env.SESSION_TTL_SECONDS ?? '86400',
    'SESSION_TTL_SECONDS',
  );
  const slowRequestThresholdMs = parseNonnegativeInteger(
    env.SLOW_REQUEST_THRESHOLD_MS ?? '500',
    'SLOW_REQUEST_THRESHOLD_MS',
  );

  const logLevel = env.LOG_LEVEL ?? 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) {
    throw new Error('LOG_LEVEL must be one of: debug, info, warn, error.');
  }

  const eventStorage = env.EVENT_STORAGE ?? 'memory';
  if (eventStorage !== 'memory' && eventStorage !== 'postgres') {
    throw new Error('EVENT_STORAGE must be either "memory" or "postgres".');
  }

  const repositoryMode = env.EVENT_REPOSITORY;
  if (repositoryMode !== undefined && repositoryMode !== 'sql' && repositoryMode !== 'drizzle') {
    throw new Error('EVENT_REPOSITORY must be either "sql" or "drizzle".');
  }

  const databaseEnabled = eventStorage === 'postgres' || repositoryMode !== undefined;
  const authDatabaseEnabled =
    databaseEnabled || (env.DATABASE_URL !== undefined && env.DATABASE_URL.length > 0);
  const databaseUrl = env.DATABASE_URL;
  if (authDatabaseEnabled && (databaseUrl === undefined || databaseUrl.length === 0)) {
    throw new Error('DATABASE_URL must be configured when using PostgreSQL persistence.');
  }

  const appOrigin = env.APP_ORIGIN ?? env.TRUSTED_ORIGIN;
  if (appOrigin !== undefined) {
    const parsed = new URL(appOrigin);
    if (parsed.origin !== appOrigin) {
      throw new Error('APP_ORIGIN must be an exact origin without a path.');
    }
  }

  return {
    nodeEnv,
    port,
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    ...(appOrigin === undefined ? {} : { appOrigin }),
    sessionTtlSeconds,
    slowRequestThresholdMs,
    logLevel: logLevel as RuntimeConfig['logLevel'],
    eventStorage,
    ...(repositoryMode === undefined ? {} : { repositoryMode }),
    databaseEnabled,
  };
}

function parseNonnegativeInteger(value: string, variableName: string): number {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${variableName} must be a nonnegative integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${variableName} must be a safe integer.`);
  }
  return parsed;
}

function parsePositiveInteger(value: string, variableName: string): number {
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error(`${variableName} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${variableName} must be a safe integer.`);
  }
  return parsed;
}
