import express, { type ErrorRequestHandler } from 'express';
import { createEventRoutes } from './routes/eventRoutes.js';
import { createRegistrationRoutes } from './routes/registrationRoutes.js';
import { createAttendanceRoutes } from './routes/attendanceRoutes.js';
import { createOrganizerRoutes } from './routes/organizerRoutes.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createEventService } from './services/eventService.js';
import type { EventService } from './services/eventService.js';
import { createRegistrationService } from './services/registrationService.js';
import { createAttendanceService } from './services/attendanceService.js';
import {
  createSessionService,
  SESSION_LIFETIME_MS,
} from './services/sessionService.js';
import type { SessionService } from './services/sessionService.js';
import { createUserService } from './services/userService.js';
import type { UserService } from './services/userService.js';
import { invalidEventDataError } from './validation/eventValidation.js';
import {
  DatabaseOperationError,
  DatabaseUnavailableError,
} from './repositories/databaseErrors.js';
import { log } from './observability/logger.js';
import { applicationMetrics } from './observability/metrics.js';
import { createRequestLoggingMiddleware } from './middleware/requestLoggingMiddleware.js';
import type { RegistrationRepository } from './repositories/RegistrationRepository.js';
import type { PostgresAttendanceRepository } from './repositories/PostgresAttendanceRepository.js';

export interface AppOptions {
  userService?: UserService;
  sessionService?: SessionService;
  trustedOrigin?: string | readonly string[];
  secureCookies?: boolean;
  sessionLifetimeMs?: number;
  slowRequestThresholdMs?: number;
  readinessCheck?: () => Promise<void>;
  registrationRepository?: RegistrationRepository;
  attendanceRepository?: PostgresAttendanceRepository;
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

  app.use(createRequestLoggingMiddleware(options.slowRequestThresholdMs));
  app.use(express.json());

  const metricsHandler = (_request: express.Request, response: express.Response) => {
    response.json(applicationMetrics.snapshot());
  };
  app.get('/metrics', metricsHandler);
  app.get('/api/metrics', metricsHandler);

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
      log('warn', {
        operation: 'health.readiness',
        errorCode: 'DEPENDENCY_UNAVAILABLE',
      }, 'Readiness check failed');
      response.status(503).json({ status: 'unready' });
    }
  });

  const sessionService = options.sessionService ?? createSessionService();
  const registrationService = options.registrationRepository === undefined
    ? undefined
    : createRegistrationService(options.registrationRepository);
  const attendanceService = options.attendanceRepository === undefined
    ? undefined
    : createAttendanceService(options.attendanceRepository);
  app.use(
    '/api',
    createAttendanceRoutes(attendanceService, sessionService, trustedOrigins),
  );
  app.use(
    '/api',
    createRegistrationRoutes(registrationService, sessionService, trustedOrigins),
  );
  app.use('/api/events', createEventRoutes(eventService, sessionService, trustedOrigins));
  app.use(
    '/api/organizer',
    createOrganizerRoutes(eventService, sessionService, registrationService),
  );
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
      log('error', {
        operation: 'http.error',
        errorCode: 'DATABASE_UNAVAILABLE',
      }, 'Database dependency unavailable');
      response.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'The authentication service is temporarily unavailable.',
        },
      });
      return;
    }

    if (error instanceof DatabaseOperationError) {
      log('error', {
        operation: 'http.error',
        errorCode: 'DATABASE_OPERATION_FAILED',
      }, 'Database operation failed');
      response.status(500).json({
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected server error occurred.',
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

    log('error', {
      operation: 'http.error',
      errorCode: 'INTERNAL_SERVER_ERROR',
      errorType: error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)
        ? error.name
        : 'UnknownError',
    }, 'Unhandled HTTP request error');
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
