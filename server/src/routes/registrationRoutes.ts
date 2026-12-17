import { Router, type Response } from 'express';
import type { RegistrationService } from '../services/registrationService.js';
import type { SessionService } from '../services/sessionService.js';
import { createAuthenticationMiddleware } from '../middleware/authentication.js';
import { createTrustedOriginMiddleware } from '../middleware/trustedOrigin.js';
import { log } from '../observability/logger.js';

function parseEventId(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function sendInvalidEventId(response: Response): void {
  response.status(400).json({
    error: {
      code: 'INVALID_EVENT_ID',
      message: 'The event ID must be a positive integer.',
    },
  });
}

function sendFailure(response: Response, status: 'unavailable' | 'failure'): void {
  response.status(status === 'unavailable' ? 503 : 500).json({
    error: {
      code: status === 'unavailable' ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_SERVER_ERROR',
      message: status === 'unavailable'
        ? 'The registration service is temporarily unavailable.'
        : 'An unexpected server error occurred.',
    },
  });
}

function sendNotFound(response: Response): void {
  response.status(404).json({
    error: {
      code: 'EVENT_NOT_FOUND',
      message: 'The requested event could not be found.',
    },
  });
}

export function createRegistrationRoutes(
  registrationService: RegistrationService | undefined,
  sessionService: SessionService,
  trustedOrigin: string | readonly string[],
): Router {
  const routes = Router();
  const requireAuthentication = createAuthenticationMiddleware(sessionService);
  const requireTrustedOrigin = createTrustedOriginMiddleware(trustedOrigin);

  routes.put(
    '/events/:eventId/registration',
    requireAuthentication,
    requireTrustedOrigin,
    async (request, response) => {
      const eventId = parseEventId(request.params.eventId);
      if (eventId === undefined) {
        sendInvalidEventId(response);
        return;
      }
      const userId = request.authenticatedUserId;
      if (userId === undefined) {
        response.status(401).json({
          error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' },
        });
        return;
      }
      if (registrationService === undefined) {
        sendFailure(response, 'unavailable');
        return;
      }

      const result = await registrationService.register(eventId, userId);
      if (result.status === 'not-found') {
        sendNotFound(response);
        return;
      }
      if (result.status === 'capacity-reached') {
        log('info', { operation: 'registration.capacityConflict' }, 'Registration rejected because event is full');
        response.status(409).json({
          error: {
            code: 'EVENT_CAPACITY_REACHED',
            message: 'This event has reached its maximum capacity.',
          },
        });
        return;
      }
      if (result.status === 'closed') {
        response.status(409).json({
          error: {
            code: 'EVENT_REGISTRATION_CLOSED',
            message: 'Registration for this event is closed.',
          },
        });
        return;
      }
      if (result.status === 'unavailable' || result.status === 'failure') {
        sendFailure(response, result.status);
        return;
      }

      response.status(result.status === 'created' ? 201 : 200).json({ data: result.value });
    },
  );

  routes.delete(
    '/events/:eventId/registration',
    requireAuthentication,
    requireTrustedOrigin,
    async (request, response) => {
      const eventId = parseEventId(request.params.eventId);
      if (eventId === undefined) {
        sendInvalidEventId(response);
        return;
      }
      const userId = request.authenticatedUserId;
      if (userId === undefined) {
        response.status(401).json({
          error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' },
        });
        return;
      }
      if (registrationService === undefined) {
        sendFailure(response, 'unavailable');
        return;
      }

      const result = await registrationService.cancel(eventId, userId);
      if (result.status === 'not-found') {
        sendNotFound(response);
        return;
      }
      if (result.status === 'unavailable' || result.status === 'failure') {
        sendFailure(response, result.status);
        return;
      }
      response.status(200).json({ data: result.value });
    },
  );

  routes.get(
    '/events/:eventId/registration',
    requireAuthentication,
    async (request, response) => {
      const eventId = parseEventId(request.params.eventId);
      if (eventId === undefined) {
        sendInvalidEventId(response);
        return;
      }
      const userId = request.authenticatedUserId;
      if (userId === undefined) {
        response.status(401).json({
          error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' },
        });
        return;
      }
      if (registrationService === undefined) {
        sendFailure(response, 'unavailable');
        return;
      }

      const result = await registrationService.findForUser(eventId, userId);
      if (result.status === 'not-found') {
        sendNotFound(response);
        return;
      }
      if (result.status === 'unavailable' || result.status === 'failure') {
        sendFailure(response, result.status);
        return;
      }
      response.json({ data: result.value });
    },
  );

  routes.get('/me/registrations', requireAuthentication, async (request, response) => {
    const userId = request.authenticatedUserId;
    if (userId === undefined) {
      response.status(401).json({
        error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' },
      });
      return;
    }
    if (registrationService === undefined) {
      sendFailure(response, 'unavailable');
      return;
    }

    const result = await registrationService.findAllForUser(userId);
    if (result.status === 'unavailable' || result.status === 'failure') {
      sendFailure(response, result.status);
      return;
    }
    response.json({ data: result.value });
  });

  return routes;
}