import { ApiError, getJson, patchJson, postJson } from './apiClient';
import type { ApiEvent, CreateEventInput, Event } from '../types/event';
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

export async function getOrganizerEvents(signal?: AbortSignal): Promise<ApiEvent[]> {
  const response = await getJson('/organizer/events', signal);
  validateEnvelope(response);
  try {
    return validateApiEvents(response.data);
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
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
    if (event === undefined) {
      throw new ApiError('The event service returned invalid event data.', 'invalid_response');
    }
    return event;
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError('The event service returned invalid event data.', 'invalid_response');
  }
}

function validateApiEvent(value: unknown): ApiEvent {
  validateEnvelope({ data: value });
  const [event] = validateApiEvents([value]);
  if (event === undefined) {
    throw new ApiError('The event service returned invalid event data.', 'invalid_response');
  }
  return event;
}

export function isApiEventData(value: unknown): value is ApiEvent {
  try {
    validateApiEvent(value);
    return true;
  } catch {
    return false;
  }
}

export async function createEvent(
  input: CreateEventInput,
  idempotencyKey: string,
): Promise<ApiEvent> {
  const response = await postJson('/events', input, { 'Idempotency-Key': idempotencyKey });
  validateEnvelope(response);
  return validateApiEvent(response.data);
}

export type EventChanges = Partial<CreateEventInput>;

export async function updateEvent(
  eventId: number,
  changes: EventChanges,
): Promise<ApiEvent> {
  const response = await patchJson(`/events/${eventId}`, changes);
  validateEnvelope(response);
  return validateApiEvent(response.data);
}

export function notifyEventsMutated(event: ApiEvent): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new window.CustomEvent<ApiEvent>('events:mutated', { detail: event }));
  }
}

export function getConfirmedEventFromState(value: unknown): ApiEvent | null {
  if (!isRecord(value) || !('confirmedEvent' in value)) return null;
  try {
    return validateApiEvent(value.confirmedEvent);
  } catch {
    return null;
  }
}
