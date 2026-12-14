import { ApiError, getJson } from './apiClient';
import type { ApiEvent, Event } from '../types/event';
import validateEvents from '../utils/validateEvents';

interface EventsResponse {
  data: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateEnvelope(value: unknown): asserts value is EventsResponse {
  if (!isRecord(value) || !('data' in value)) {
    throw new ApiError('The event service returned an invalid response.', 'invalid_response');
  }
}

function hasApiOrganizer(event: Event): event is ApiEvent {
  const organizerIdPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return typeof event.organizerId === 'string' && organizerIdPattern.test(event.organizerId);
}

function validateApiEvents(value: unknown): ApiEvent[] {
  const events = validateEvents(value);
  const apiEvents = events.filter(hasApiOrganizer);

  if (apiEvents.length !== events.length) {
    throw new ApiError('The event service returned invalid event data.', 'invalid_response');
  }
  return apiEvents;
}

export async function getEvents(signal?: AbortSignal): Promise<ApiEvent[]> {
  const response = await getJson('/events', signal);
  validateEnvelope(response);
  try {
    return validateApiEvents(response.data);
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError('The event service returned invalid event data.', 'invalid_response');
  }
}

export async function getEvent(
  eventId: number,
  signal?: AbortSignal,
): Promise<ApiEvent> {
  const response = await getJson(`/events/${eventId}`, signal);
  validateEnvelope(response);
  try {
    const [event] = validateApiEvents([response.data]);
    return event;
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError('The event service returned invalid event data.', 'invalid_response');
  }
}
