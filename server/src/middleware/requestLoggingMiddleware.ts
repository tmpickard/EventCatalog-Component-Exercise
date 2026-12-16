import { performance } from 'node:perf_hooks';
import type { Request, RequestHandler } from 'express';
import { log } from '../observability/logger.js';
import { applicationMetrics, getSlowRequestThresholdMs } from '../observability/metrics.js';
import { createRequestId, runWithRequestContext } from '../observability/requestContext.js';

function normalizedRoute(request: Request): string {
  const routePath = request.route?.path;
  if (typeof routePath !== 'string') return '<unmatched>';
  const route = `${request.baseUrl}${routePath}`.replace(/\/{2,}/g, '/');
  return route.length > 1 ? route.replace(/\/+$/, '') : route;
}

export function createRequestLoggingMiddleware(
  slowRequestThresholdMs = getSlowRequestThresholdMs(),
): RequestHandler {
  return (request, response, next) => {
    const requestId = createRequestId();
    const startedAt = performance.now();
    let recorded = false;

    response.setHeader('X-Request-ID', requestId);
    applicationMetrics.requestStarted();

    const complete = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      const durationMs = Math.max(0, performance.now() - startedAt);
      const statusCode = aborted && !response.headersSent ? 499 : response.statusCode;
      applicationMetrics.requestCompleted(statusCode, durationMs);
      const slow = durationMs >= slowRequestThresholdMs;
      const fields = {
        operation: aborted ? 'http.request.aborted' : 'http.request.completed',
        requestId,
        method: request.method,
        route: normalizedRoute(request),
        statusCode,
        durationMs: Number(durationMs.toFixed(3)),
        ...(aborted ? { connectionAborted: true } : {}),
        ...(slow ? { slowRequest: true } : {}),
      };
      log(aborted || slow ? 'warn' : 'info', fields, aborted ? 'HTTP request aborted' : 'HTTP request completed');
    };

    response.once('finish', () => complete(false));
    response.once('close', () => {
      if (!response.writableFinished) complete(true);
    });

    runWithRequestContext(requestId, next);
  };
}
