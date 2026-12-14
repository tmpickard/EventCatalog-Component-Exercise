import { Router } from 'express';
import type { EventService } from '../services/eventService.js';
import type { SessionService } from '../services/sessionService.js';
import { createAuthenticationMiddleware } from '../middleware/authentication.js';

export function createOrganizerRoutes(
  eventService: EventService,
  sessionService: SessionService,
): Router {
  const routes = Router();
  const requireAuthentication = createAuthenticationMiddleware(sessionService);

  routes.get('/events', requireAuthentication, async (request, response) => {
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

    const result = await eventService.getEvents(undefined, organizerId);
    if (result.status !== 'ok') {
      response.status(result.status === 'unavailable' ? 503 : 500).json({
        error: {
          code: result.status === 'unavailable' ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_SERVER_ERROR',
          message: result.status === 'unavailable'
            ? 'The event service is temporarily unavailable.'
            : 'An unexpected server error occurred.',
        },
      });
      return;
    }

    response.json({ data: result.value });
  });

  return routes;
}
