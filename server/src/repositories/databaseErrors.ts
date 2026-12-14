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

export function logDatabaseError(operation: string, error: unknown): void {
  const code = errorCode(error);
  const constraint = errorConstraint(error);
  console.error('Authentication repository operation failed', {
    operation,
    errorName: error instanceof Error ? error.name : 'UnknownError',
    sqlState: code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? code : 'unavailable',
    constraint: constraint !== undefined && /^[a-z0-9_]+$/.test(constraint) ? constraint : undefined,
  });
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
