import { log } from '../observability/logger.js';

export class DatabaseUnavailableError extends Error {
  constructor() {
    super('The database is temporarily unavailable.');
    this.name = 'DatabaseUnavailableError';
  }
}

export class DatabaseOperationError extends Error {
  constructor() {
    super('A database operation failed.');
    this.name = 'DatabaseOperationError';
  }
}

export function logDatabaseError(operation: string, error: unknown, expected = false): void {
  const code = errorCode(error);
  const constraint = errorConstraint(error);
  log(expected ? 'info' : 'error', {
    operation,
    errorCode: expected ? 'DATABASE_CONSTRAINT' : isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
    ...(code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? { databaseCode: code } : {}),
    ...(constraint !== undefined && /^[a-z0-9_]+$/.test(constraint) ? { constraint } : {}),
    ...(error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)
      ? { errorType: error.name }
      : {}),
  }, expected ? 'Expected database constraint encountered' : 'Database operation failed');
}

export function throwDatabaseError(error: unknown): never {
  if (isUnavailable(error)) throw new DatabaseUnavailableError();
  throw new DatabaseOperationError();
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string' ? error.code : undefined;
}

function errorConstraint(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'constraint' in error &&
    typeof error.constraint === 'string' ? error.constraint : undefined;
}

function isUnavailable(error: unknown): boolean {
  const code = errorCode(error);
  return code !== undefined && (
    code.startsWith('08') ||
    ['57P01', '57P02', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
      'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND'].includes(code)
  );
}
