import { Router, type Response } from 'express';
import type { EventService } from '../services/eventService.js';
import type { SessionService } from '../services/sessionService.js';
import { isEventFormat } from '../types/event.js';
import { createAuthenticationMiddleware } from '../middleware/authentication.js';
import { createTrustedOriginMiddleware } from '../middleware/trustedOrigin.js';
import {
  invalidEventDataError,
  isValidOrganizerId,
  validateEventChanges,
  validateNewEvent,
} from '../validation/eventValidation.js';

function parseEventId(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    return undefined;
  }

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

function sendEventAccessDenied(response: Response): void {
  response.status(403).json({
    error: {
      code: 'EVENT_ACCESS_DENIED',
      message: 'You do not have permission to modify this event.',
    },
  });
}

function sendPersistenceFailure(response: Response, failure: 'unavailable' | 'failure'): void {
  if (failure === 'unavailable') {
    response.status(503).json({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'The event service is temporarily unavailable.',
      },
    });
    return;
  }
  response.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected server error occurred.',
    },
  });
}

function sendEventNotFound(response: Response): void {
  response.status(404).json({
    error: {
      code: 'EVENT_NOT_FOUND',
      message: 'The requested event could not be found.',
    },
  });
}

export function createEventRoutes(
  eventService: EventService,
  sessionService: SessionService,
  trustedOrigin: string | readonly string[],
): Router {
  const eventRoutes = Router();
  const requireAuthentication = createAuthenticationMiddleware(sessionService);
  const requireTrustedOrigin = createTrustedOriginMiddleware(trustedOrigin);

  eventRoutes.get('/', async (request, response) => {
    const { format, organizerId } = request.query;

    if (format !== undefined && !isEventFormat(format)) {
      response.status(400).json({
        error: {
          code: 'INVALID_EVENT_FORMAT',
          message: 'The format must be League, Tournament, or Casual.',
        },
      });
      return;
    }

    if (organizerId !== undefined && !isValidOrganizerId(organizerId)) {
      response.status(400).json({
        error: {
          code: 'INVALID_ORGANIZER_ID',
          message: 'The organizer ID is invalid.',
        },
      });
      return;
    }

    const result = await eventService.getEvents(format, organizerId);
    if (result.status !== 'ok') {
      sendPersistenceFailure(response, result.status);
      return;
    }
    response.json({ data: result.value });
  });

  eventRoutes.post('/', requireAuthentication, requireTrustedOrigin, async (request, response) => {
    const organizerId = request.authenticatedUserId;
    if (organizerId === undefined) {
      response.status(401).json({
        error: {
          code: 'AUTHENTICATION_REQUIRED',
          message: 'Authentication is required.',
        },
      });
      return;
    }

    const input = validateNewEvent(request.body);
    if (input === undefined) {
      response.status(400).json(invalidEventDataError);
      return;
    }

    const idempotencyKey = request.get('Idempotency-Key');
    if (
      idempotencyKey !== undefined &&
      !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)
    ) {
      response.status(400).json({
        error: {
          code: 'INVALID_IDEMPOTENCY_KEY',
          message: 'The idempotency key must be 1 to 128 safe characters.',
        },
      });
      return;
    }

    const result = await eventService.createEvent(input, organizerId, idempotencyKey);
    if (result.status === 'idempotency-conflict') {
      response.status(409).json({
        error: {
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'This idempotency key was already used with different event information.',
        },
      });
      return;
    }
    if (result.status === 'organizer-not-found') {
      response.status(400).json({
        error: {
          code: 'ORGANIZER_NOT_FOUND',
          message: 'The authenticated organizer is not available for event creation.',
        },
      });
      return;
    }
    if (result.status !== 'created') {
      sendPersistenceFailure(response, result.status);
      return;
    }
    response.location(`/api/events/${result.event.id}`).status(201).json({ data: result.event });
  });

  eventRoutes.patch(
    '/:eventId',
    requireAuthentication,
    requireTrustedOrigin,
    async (request, response) => {
      const organizerId = request.authenticatedUserId;
      if (organizerId === undefined) {
        response.status(401).json({
          error: {
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Authentication is required.',
          },
        });
        return;
      }

      const id = parseEventId(request.params.eventId);
      if (id === undefined) {
        sendInvalidEventId(response);
        return;
      }

      const current = await eventService.getEventById(id);
      if (current.status !== 'ok') {
        sendPersistenceFailure(response, current.status);
        return;
      }
      if (current.value === undefined) {
        sendEventNotFound(response);
        return;
      }
      if (current.value.organizerId !== organizerId) {
        sendEventAccessDenied(response);
        return;
      }

      const changes = validateEventChanges(request.body);
      if (changes === undefined) {
        response.status(400).json(invalidEventDataError);
        return;
      }

      const result = await eventService.updateEvent(id, organizerId, changes);
      if (result.status === 'not-found') {
        sendEventNotFound(response);
        return;
      }
      if (result.status === 'forbidden') {
        sendEventAccessDenied(response);
        return;
      }
      if (result.status === 'capacity-conflict') {
        response.status(409).json({
          error: {
            code: 'CAPACITY_CONFLICT',
            message: 'Event capacity cannot be lower than the current registration count.',
          },
        });
        return;
      }
      if (result.status === 'lifecycle-conflict') {
        response.status(409).json({
          error: {
            code: 'EVENT_DATE_LOCKED',
            message: 'The event date cannot change after registration closes.',
          },
        });
        return;
      }
      if (result.status !== 'updated') {
        sendPersistenceFailure(response, result.status);
        return;
      }

      response.json({ data: result.event });
    },
  );

  eventRoutes.delete(
    '/:eventId',
    requireAuthentication,
    requireTrustedOrigin,
    async (request, response) => {
      const organizerId = request.authenticatedUserId;
      if (organizerId === undefined) {
        response.status(401).json({
          error: {
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Authentication is required.',
          },
        });
        return;
      }

      const id = parseEventId(request.params.eventId);
      if (id === undefined) {
        sendInvalidEventId(response);
        return;
      }

      const result = await eventService.deleteEvent(id, organizerId);
      if (result === 'not-found') {
        sendEventNotFound(response);
        return;
      }
      if (result === 'forbidden') {
        sendEventAccessDenied(response);
        return;
      }
      if (result === 'has-registrations') {
        response.status(409).json({
          error: {
            code: 'EVENT_HAS_REGISTRATIONS',
            message: 'Events with registrations cannot be deleted.',
          },
        });
        return;
      }
      if (result === 'unavailable' || result === 'failure') {
        sendPersistenceFailure(response, result);
        return;
      }

      response.status(204).end();
    },
  );

  eventRoutes.get('/:eventId', async (request, response) => {
    const id = parseEventId(request.params.eventId);
    if (id === undefined) {
      sendInvalidEventId(response);
      return;
    }

    const result = await eventService.getEventById(id);
    if (result.status !== 'ok') {
      sendPersistenceFailure(response, result.status);
      return;
    }
    if (result.value === undefined) {
      sendEventNotFound(response);
      return;
    }

    response.json({ data: result.value });
  });

  return eventRoutes;
}
