import type { RequestHandler } from 'express';

export const originNotAllowedError = {
  error: {
    code: 'ORIGIN_NOT_ALLOWED',
    message: 'The request origin is not allowed.',
  },
};

export function createTrustedOriginMiddleware(
  trustedOrigin: string | readonly string[],
): RequestHandler {
  const allowedOrigins = typeof trustedOrigin === 'string' ? [trustedOrigin] : trustedOrigin;
  return (request, response, next) => {
    if (!allowedOrigins.includes(request.get('origin') ?? '')) {
      response.status(403).json(originNotAllowedError);
      return;
    }

    next();
  };
}
