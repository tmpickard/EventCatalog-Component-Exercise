import { performance } from 'node:perf_hooks';
import { log } from './logger.js';
import { applicationMetrics } from './metrics.js';

const slowQueryThresholdMs = 500;

function getOutcome(result: unknown, operation: string): string {
  if (result === undefined) {
    return operation === 'session.findByTokenHash' ? 'not-found' : 'success';
  }
  if (typeof result === 'object' && result !== null && 'status' in result) {
    if (
      operation === 'event.findById' &&
      result.status === 'ok' &&
      'value' in result &&
      result.value === undefined
    ) return 'not-found';
    return String(result.status);
  }
  if (typeof result === 'string') return result;
  return 'success';
}

export async function observeDatabaseOperation<T>(
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  let outcome = 'success';
  let failed = false;
  try {
    const result = await run();
    outcome = getOutcome(result, operation);
    return result;
  } catch (error) {
    failed = true;
    outcome = 'failure';
    throw error;
  } finally {
    const durationMs = Math.max(0, performance.now() - startedAt);
    applicationMetrics.databaseCompleted(operation, durationMs);
    const slow = durationMs >= slowQueryThresholdMs;
    const isFailure = failed || outcome === 'failure' || outcome === 'unavailable';
    log(isFailure ? 'error' : slow ? 'warn' : 'info', {
      operation,
      durationMs: Number(durationMs.toFixed(3)),
      outcome,
      ...(slow ? { slowQuery: true } : {}),
      ...(outcome === 'not-found' ? { errorCode: 'RECORD_NOT_FOUND' } : {}),
    }, isFailure ? 'Database operation failed' : 'Database operation completed');
  }
}
