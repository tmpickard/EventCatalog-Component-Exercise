import { Router, type Response } from 'express';
import type { SessionService } from '../services/sessionService.js';
import { createAuthenticationMiddleware } from '../middleware/authentication.js';
import { createTrustedOriginMiddleware } from '../middleware/trustedOrigin.js';
import { log } from '../observability/logger.js';
import type { AttendanceResult, LifecycleStatus } from '../repositories/PostgresAttendanceRepository.js';
import type { AttendanceService } from '../services/attendanceService.js';

const lifecycleStates: readonly LifecycleStatus[] = [
  'DRAFT',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
  'CHECK_IN_OPEN',
  'CHECK_IN_CLOSED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
];

function parseId(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function sendResult<T>(response: Response, result: AttendanceResult<T>): boolean {
  if (result.status === 'ok') {
    response.json({ data: result.value });
    return true;
  }
  if (result.status === 'not-found') {
    response.status(404).json({
      error: { code: 'NOT_FOUND', message: 'The requested event or registration was not found.' },
    });
    return true;
  }
  if (result.status === 'forbidden') {
    response.status(403).json({
      error: { code: 'EVENT_ACCESS_DENIED', message: 'You do not have permission to manage this event.' },
    });
    return true;
  }
  if (result.status === 'conflict') {
    const messages = {
      deadline: ['CHECK_IN_DEADLINE_EXPIRED', 'The applicable check-in window is not open.'],
      lifecycle: ['EVENT_LIFECYCLE_CONFLICT', 'The event lifecycle does not permit this operation.'],
      premature: ['ATTENDANCE_FINALIZATION_PREMATURE', 'The applicable attendance window is not ready to finalize.'],
      ineligible: ['PARTICIPANT_NOT_ELIGIBLE', 'This confirmed participant is not eligible for check-in.'],
      transition: ['INVALID_EVENT_TRANSITION', 'The requested event state transition is not permitted.'],
    } as const;
    const [code, message] = messages[result.reason];
    response.status(409).json({ error: { code, message } });
    return true;
  }
  response.status(result.status === 'unavailable' ? 503 : 500).json({
    error: {
      code: result.status === 'unavailable' ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_SERVER_ERROR',
      message: 'The attendance service could not complete the request.',
    },
  });
  return true;
}

export function createAttendanceRoutes(
  repository: AttendanceService | undefined,
  sessions: SessionService,
  trustedOrigin: string | readonly string[],
): Router {
  const routes = Router();
  const authenticate = createAuthenticationMiddleware(sessions);
  const trusted = createTrustedOriginMiddleware(trustedOrigin);

  routes.get('/events/:eventId/attendance', authenticate, async (request, response) => {
    const eventId = parseId(request.params.eventId);
    if (eventId === undefined) {
      response.status(400).json({ error: { code: 'INVALID_EVENT_ID', message: 'The event ID is invalid.' } });
      return;
    }
    if (repository === undefined) {
      response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Attendance is unavailable.' } });
      return;
    }
    const actorId = request.authenticatedUserId;
    if (actorId === undefined) {
      response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const result = await repository.roster(eventId, actorId);
    if (result.status === 'ok') {
      const { participants: _participants, ...summary } = result.value;
      response.json({ data: summary });
      return;
    }
    sendResult(response, result);
  });

  routes.get('/events/:eventId/participants', authenticate, async (request, response) => {
    const eventId = parseId(request.params.eventId);
    if (eventId === undefined) {
      response.status(400).json({ error: { code: 'INVALID_EVENT_ID', message: 'The event ID is invalid.' } });
      return;
    }
    if (repository === undefined) {
      response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Attendance is unavailable.' } });
      return;
    }
    const actorId = request.authenticatedUserId;
    if (actorId === undefined) {
      response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const result = await repository.roster(eventId, actorId);
    if (result.status === 'ok') {
      response.json({ data: result.value.participants });
      return;
    }
    sendResult(response, result);
  });

  routes.get('/events/:eventId/attendance/history', authenticate, async (request, response) => {
    const eventId = parseId(request.params.eventId);
    if (eventId === undefined) {
      response.status(400).json({ error: { code: 'INVALID_EVENT_ID', message: 'The event ID is invalid.' } });
      return;
    }
    if (repository === undefined) {
      response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Attendance history is unavailable.' } });
      return;
    }
    const actorId = request.authenticatedUserId;
    if (actorId === undefined) {
      response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const result = await repository.auditHistory(eventId, actorId);
    sendResult(response, result);
  });

  routes.put(
    '/events/:eventId/participants/:registrationId/check-in',
    authenticate,
    trusted,
    async (request, response) => {
      const eventId = parseId(request.params.eventId);
      const registrationId = parseId(request.params.registrationId);
      if (eventId === undefined || registrationId === undefined) {
        response.status(400).json({ error: { code: 'INVALID_ID', message: 'Event and registration IDs must be positive integers.' } });
        return;
      }
      if (repository === undefined) {
        response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Attendance is unavailable.' } });
        return;
      }
      const actorId = request.authenticatedUserId;
      if (actorId === undefined) {
        response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
        return;
      }
      const result = await repository.checkIn(eventId, registrationId, actorId);
      if (result.status === 'ok') {
        response.status(200).json({ data: result.value });
        return;
      }
      if (result.status !== 'conflict' || result.reason !== 'deadline') {
        log('warn', {
          operation: 'attendance.checkIn',
          eventId,
          registrationId,
          outcome: result.status === 'conflict' ? result.reason : result.status,
        }, 'Participant check-in rejected');
      }
      sendResult(response, result);
    },
  );

  routes.post('/events/:eventId/check-in/finalize', authenticate, trusted, async (request, response) => {
    const eventId = parseId(request.params.eventId);
    if (eventId === undefined) {
      response.status(400).json({ error: { code: 'INVALID_EVENT_ID', message: 'The event ID is invalid.' } });
      return;
    }
    if (repository === undefined) {
      response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Attendance is unavailable.' } });
      return;
    }
    const actorId = request.authenticatedUserId;
    if (actorId === undefined) {
      response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const result = await repository.finalize(eventId, actorId);
    log(result.status === 'ok' ? 'info' : 'warn', {
      operation: 'attendance.finalize',
      eventId,
      outcome: result.status,
      ...(result.status === 'ok' ? {
        phase: result.value.phase,
        processedNoShows: result.value.processedNoShows,
        promotedParticipants: result.value.promotedParticipants,
      } : {}),
    }, result.status === 'ok' ? 'Attendance window finalized' : 'Attendance finalization rejected');
    if (result.status === 'ok') {
      response.status(200).json({ data: result.value });
      return;
    }
    sendResult(response, result);
  });

  routes.patch('/events/:eventId/status', authenticate, trusted, async (request, response) => {
    const eventId = parseId(request.params.eventId);
    const state = typeof request.body === 'object' && request.body !== null &&
      'status' in request.body ? request.body.status : undefined;
    if (eventId === undefined || typeof state !== 'string' ||
        !lifecycleStates.includes(state as LifecycleStatus) ||
        Object.keys(request.body as object).length !== 1) {
      response.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Provide a valid event status.' } });
      return;
    }
    if (repository === undefined) {
      response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Event lifecycle is unavailable.' } });
      return;
    }
    const actorId = request.authenticatedUserId;
    if (actorId === undefined) {
      response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const result = await repository.transition(eventId, actorId, state as LifecycleStatus);
    log(result.status === 'ok' ? 'info' : 'warn', {
      operation: result.status === 'conflict' && result.reason === 'transition'
        ? 'event.invalidTransition' : 'event.transition',
      eventId,
      outcome: result.status,
      requestedState: state,
      ...(result.status === 'ok' ? { previousState: result.value.previousStatus } : {}),
    }, result.status === 'ok' ? 'Event lifecycle transition completed' : 'Event lifecycle transition rejected');
    if (result.status === 'ok') {
      response.json({ data: result.value });
      return;
    }
    sendResult(response, result);
  });

  routes.get('/me/events/:eventId/attendance', authenticate, async (request, response) => {
    const eventId = parseId(request.params.eventId);
    const userId = request.authenticatedUserId;
    if (eventId === undefined) {
      response.status(400).json({ error: { code: 'INVALID_EVENT_ID', message: 'The event ID is invalid.' } });
      return;
    }
    if (repository === undefined) {
      response.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Attendance is unavailable.' } });
      return;
    }
    if (userId === undefined) {
      response.status(401).json({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const result = await repository.personal(eventId, userId);
    if (result.status === 'ok') {
      if (result.value === null) {
        response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Attendance was not found.' } });
        return;
      }
      response.json({ data: result.value });
      return;
    }
    sendResult(response, result);
  });

  return routes;
}
