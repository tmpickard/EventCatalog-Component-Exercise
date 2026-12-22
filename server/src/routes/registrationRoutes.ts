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
      if (result.status === 'queue-ahead') {
        log('info', { operation: 'registration.queuePriorityConflict', eventId }, 'Registration rejected to preserve queue priority');
        response.status(409).json({
          error: {
            code: 'WAITLIST_PRIORITY',
            message: 'Participants already on the waitlist have priority for available positions.',
          },
        });
        return;
      }
      if (result.status === 'closed') {
        log('info', { operation: 'registration.closedConflict', eventId }, 'Registration rejected for a closed event');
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
      if (result.status === 'attendance-verified') {
        response.status(409).json({
          error: {
            code: 'ATTENDANCE_ALREADY_VERIFIED',
            message: 'A participant who has checked in must retain their confirmed position.',
          },
        });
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

  routes.put(
    '/events/:eventId/waitlist',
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

      const result = await registrationService.joinWaitlist(eventId, userId);
      if (result.status === 'not-found') {
        sendNotFound(response);
        return;
      }
      if (result.status === 'closed' || result.status === 'capacity-available' ||
        result.status === 'already-confirmed') {
        log('info', {
          operation: 'waitlist.join',
          result: result.status,
          eventId,
        }, 'Waitlist join rejected by event eligibility');
        const error = result.status === 'closed'
          ? {
              code: 'EVENT_REGISTRATION_CLOSED',
              message: 'Registration for this event is closed.',
            }
          : result.status === 'capacity-available'
            ? {
                code: 'EVENT_CAPACITY_AVAILABLE',
                message: 'This event has available positions; register directly instead.',
              }
            : {
                code: 'ALREADY_CONFIRMED',
                message: 'You already have a confirmed registration for this event.',
              };
        response.status(409).json({ error });
        return;
      }
      if (result.status === 'unavailable' || result.status === 'failure') {
        sendFailure(response, result.status);
        return;
      }
      if (result.status === 'joined' || result.status === 'already-waitlisted') {
        response.status(result.status === 'joined' ? 201 : 200).json({ data: result.value });
      }
    },
  );

  routes.delete(
    '/events/:eventId/waitlist',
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

      const result = await registrationService.leaveWaitlist(eventId, userId);
      if (result.status === 'not-found') {
        sendNotFound(response);
        return;
      }
      if (result.status === 'already-confirmed' || result.status === 'not-waitlisted') {
        log('info', {
          operation: 'waitlist.leave',
          result: result.status,
          eventId,
        }, 'Waitlist leave rejected because membership is not active');
        response.status(409).json({
          error: {
            code: 'WAITLIST_NOT_ACTIVE',
            message: 'You do not have an active waitlist membership for this event.',
          },
        });
        return;
      }
      if (result.status === 'unavailable' || result.status === 'failure') {
        sendFailure(response, result.status);
        return;
      }
      if (result.status === 'left' || result.status === 'already-left') {
        response.status(200).json({ data: result.value });
      }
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