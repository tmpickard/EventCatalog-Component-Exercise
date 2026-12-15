import express, { type ErrorRequestHandler } from 'express';
import { createEventRoutes } from './routes/eventRoutes.js';
import { createOrganizerRoutes } from './routes/organizerRoutes.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createEventService } from './services/eventService.js';
import type { EventService } from './services/eventService.js';
import {
  createSessionService,
  SESSION_LIFETIME_MS,
} from './services/sessionService.js';
import type { SessionService } from './services/sessionService.js';
import { createUserService } from './services/userService.js';
import type { UserService } from './services/userService.js';
import { invalidEventDataError } from './validation/eventValidation.js';
import { DatabaseUnavailableError } from './repositories/databaseErrors.js';

export interface AppOptions {
  userService?: UserService;
  sessionService?: SessionService;
  trustedOrigin?: string | readonly string[];
  secureCookies?: boolean;
  sessionLifetimeMs?: number;
  readinessCheck?: () => Promise<void>;
}

export function createApp(
  eventService: EventService = createEventService(),
  options: AppOptions = {},
) {
  const app = express();
  const isProduction = process.env.NODE_ENV === 'production';
  const configuredOrigin =
    options.trustedOrigin ?? process.env.APP_ORIGIN ?? process.env.TRUSTED_ORIGIN;
  const trustedOrigins =
    configuredOrigin !== undefined
      ? typeof configuredOrigin === 'string' ? [configuredOrigin] : configuredOrigin
      : isProduction
        ? undefined
        : ['http://localhost:5173', 'http://127.0.0.1:5173'];
  const secureCookies = options.secureCookies ?? isProduction;

  if (trustedOrigins === undefined || trustedOrigins.length === 0) {
    throw new Error('TRUSTED_ORIGIN must be configured for production.');
  }
  for (const trustedOrigin of trustedOrigins) {
    const parsedTrustedOrigin = new URL(trustedOrigin);
    if (
      parsedTrustedOrigin.origin !== trustedOrigin ||
      (isProduction && (parsedTrustedOrigin.protocol !== 'https:' || !secureCookies))
    ) {
      throw new Error('Production authentication requires an HTTPS trusted origin and secure cookies.');
    }
  }

  app.use(express.json());

  app.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/health/live', (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/health/ready', async (_request, response) => {
    try {
      await options.readinessCheck?.();
      response.json({ status: 'ok' });
    } catch {
      response.status(503).json({ status: 'unready' });
    }
  });

  const sessionService = options.sessionService ?? createSessionService();
  app.use('/api/events', createEventRoutes(eventService, sessionService, trustedOrigins));
  app.use('/api/organizer', createOrganizerRoutes(eventService, sessionService));
  app.use(
    '/api/auth',
    createAuthRoutes(
      options.userService ?? createUserService(),
      sessionService,
      {
        secureCookies,
        trustedOrigin: trustedOrigins,
        sessionLifetimeMs: options.sessionLifetimeMs ?? SESSION_LIFETIME_MS,
      },
    ),
  );

  app.use((_request, response) => {
    response.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'The requested resource could not be found.',
      },
    });
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof DatabaseUnavailableError) {
      response.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'The authentication service is temporarily unavailable.',
        },
      });
      return;
    }

    if (
      typeof error === 'object' &&
      error !== null &&
      'type' in error &&
      error.type === 'entity.parse.failed'
    ) {
      response.status(400).json(invalidEventDataError);
      return;
    }

    console.error(
      'Unhandled HTTP request error:',
      error instanceof Error ? error.name : 'Unknown error',
    );
    response.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  };

  app.use(errorHandler);
  return app;
}

export const app = createApp();
