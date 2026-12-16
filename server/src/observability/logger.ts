import pino from 'pino';
import type { DestinationStream, LevelWithSilent } from 'pino';
import { getRequestId } from './requestContext.js';

const levels: readonly LevelWithSilent[] = ['debug', 'info', 'warn', 'error', 'silent'];

function configuredLevel(): LevelWithSilent {
  const value = process.env.LOG_LEVEL ?? 'info';
  if (!levels.includes(value as LevelWithSilent)) {
    throw new Error('LOG_LEVEL must be one of: debug, info, warn, error, silent.');
  }
  return value as LevelWithSilent;
}

const redactedPaths = [
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'tokenHash',
  'token_hash',
  'sessionToken',
  'session_token',
  'session',
  'secret',
  'credential',
  'credentials',
  'authorization',
  'cookie',
  'headers.authorization',
  'headers.cookie',
  'headers.set-cookie',
  'databaseUrl',
  'connectionString',
  'DATABASE_URL',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body',
  'request.body',
  '**.password',
  '**.passwordHash',
  '**.password_hash',
  '**.token',
  '**.tokenHash',
  '**.token_hash',
  '**.sessionToken',
  '**.session_token',
  '**.secret',
  '**.credential',
  '**.credentials',
  '**.authorization',
  '**.cookie',
  '**.connectionString',
];

const sensitiveKeys = new Set([
  'password',
  'passwordhash',
  'token',
  'tokenhash',
  'sessiontoken',
  'sessiontokenhash',
  'session',
  'secret',
  'credential',
  'credentials',
  'authorization',
  'cookie',
  'setcookie',
  'databaseurl',
  'connectionstring',
  'body',
  'requestbody',
  'email',
  'displayname',
  'userid',
  'organizerid',
  'ip',
  'user',
  'organizer',
  'name',
  'address',
  'phone',
  'dateofbirth',
]);
const sensitiveKeyPattern =
  /password|credential|token|secret|authorization|cookie|connectionstring|databaseurl/i;

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, '');
}

function sanitizeValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value instanceof Error) return serializeError(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((item) => sanitizeValue(item, seen));
  }
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  const sanitized: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, nestedValue] of Object.entries(value)) {
    sanitized[key] =
      sensitiveKeys.has(normalizedKey(key)) || sensitiveKeyPattern.test(key)
      ? '[REDACTED]'
      : sanitizeValue(nestedValue, seen);
  }
  return sanitized;
}

function serializeError(value: unknown): { type: string } {
  const name = value instanceof Error ? value.name : 'Error';
  return { type: /^[A-Za-z]+Error$/.test(name) ? name : 'Error' };
}

export function createStructuredLogger(
  destination?: DestinationStream,
  level: LevelWithSilent = configuredLevel(),
): pino.Logger {
  return pino(
    {
      level,
      messageKey: 'message',
      base: { service: 'event-api' },
      timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
      formatters: {
        level: (label) => ({ level: label }),
      },
      serializers: {
        err: serializeError,
        error: serializeError,
      },
      hooks: {
        logMethod(inputArgs, method) {
          const firstArgument = inputArgs[0];
          const sanitizedFirstArgument =
            typeof firstArgument === 'object' && firstArgument !== null
              ? sanitizeValue(firstArgument)
              : firstArgument;
          const message = typeof inputArgs[1] === 'string' ? inputArgs[1] : undefined;
          const additionalArguments = inputArgs.slice(2).map((argument) => sanitizeValue(argument));
          method.apply(this, [sanitizedFirstArgument, message, ...additionalArguments]);
        },
      },
      redact: { paths: redactedPaths, censor: '[REDACTED]' },
    },
    destination,
  );
}

const logger = createStructuredLogger();

export type LogFields = Record<string, unknown> & { operation?: string };

export function log(
  level: 'debug' | 'info' | 'warn' | 'error',
  fields: LogFields,
  message: string,
): void {
  const logFields = { ...fields };
  const explicitRequestId =
    typeof logFields.requestId === 'string' ? logFields.requestId : undefined;
  const operation =
    typeof logFields.operation === 'string' ? logFields.operation : 'application.event';
  delete logFields.requestId;
  delete logFields.operation;
  delete logFields.timestamp;
  delete logFields.level;
  delete logFields.service;
  delete logFields.message;
  const requestId = getRequestId() ?? explicitRequestId;
  logger[level](
    {
      ...logFields,
      operation,
      ...(requestId === undefined ? {} : { requestId }),
    },
    message,
  );
}
