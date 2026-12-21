import { ApiError, deleteJson, getJson, putJson } from './apiClient';
import type {
  ParticipantRegistration,
  RegistrationSnapshot,
  RegistrationStatus,
} from '../types/registration';
import type { EventFormat } from '../types/event';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRegistrationStatus(value: unknown): value is RegistrationStatus {
  return value === 'CONFIRMED' || value === 'WAITLISTED' || value === 'CANCELLED';
}

function unwrapData(value: unknown): unknown {
  if (!isRecord(value) || !('data' in value)) {
    throw new ApiError('The registration service returned an invalid response.', 'invalid_response');
  }
  return value.data;
}

function asNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function validateSnapshot(value: unknown): RegistrationSnapshot {
  if (
    !isRecord(value) ||
    typeof value.eventId !== 'number' ||
    !Number.isSafeInteger(value.eventId) ||
    typeof value.capacity !== 'number' ||
    !Number.isSafeInteger(value.capacity) ||
    typeof value.registeredCount !== 'number' ||
    !Number.isSafeInteger(value.registeredCount) ||
    typeof value.availableSpots !== 'number' ||
    !Number.isSafeInteger(value.availableSpots) ||
    typeof value.waitlistCount !== 'number' ||
    !Number.isSafeInteger(value.waitlistCount) ||
    !(value.waitlistPosition === null ||
      (typeof value.waitlistPosition === 'number' && Number.isSafeInteger(value.waitlistPosition))) ||
    !(value.registrationStatus === null || isRegistrationStatus(value.registrationStatus)) ||
    !asNullableString(value.registeredAt) ||
    !asNullableString(value.cancelledAt)
  ) {
    throw new ApiError('The registration service returned invalid status data.', 'invalid_response');
  }
  if (
    value.capacity < 1 ||
    value.registeredCount < 0 ||
    value.registeredCount > value.capacity ||
    value.availableSpots !== value.capacity - value.registeredCount ||
    value.waitlistCount < 0 ||
    (value.waitlistPosition !== null &&
      (value.waitlistPosition < 1 || value.waitlistPosition > value.waitlistCount))
  ) {
    throw new ApiError('The registration service returned inconsistent capacity data.', 'invalid_response');
  }
  if (
    (value.registrationStatus === null &&
      (value.registeredAt !== null || value.cancelledAt !== null)) ||
    (value.registrationStatus === 'CONFIRMED' &&
      (value.registeredAt === null || value.cancelledAt !== null || value.waitlistPosition !== null)) ||
    (value.registrationStatus === 'WAITLISTED' &&
      (value.registeredAt === null || value.cancelledAt !== null || value.waitlistPosition === null)) ||
    (value.registrationStatus === 'CANCELLED' &&
      (value.registeredAt === null || value.cancelledAt === null || value.waitlistPosition !== null))
  ) {
    throw new ApiError('The registration service returned inconsistent history data.', 'invalid_response');
  }
  return {
    eventId: value.eventId,
    capacity: value.capacity,
    registeredCount: value.registeredCount,
    availableSpots: value.availableSpots,
    waitlistPosition: value.waitlistPosition,
    waitlistCount: value.waitlistCount,
    registrationStatus: value.registrationStatus,
    registeredAt: value.registeredAt,
    cancelledAt: value.cancelledAt,
  };
}

export async function getEventRegistration(
  eventId: number,
  signal?: AbortSignal,
): Promise<RegistrationSnapshot> {
  return validateSnapshot(unwrapData(await getJson(`/events/${eventId}/registration`, signal)));
}

export async function registerForEvent(eventId: number): Promise<RegistrationSnapshot> {
  return validateSnapshot(unwrapData(await putJson(`/events/${eventId}/registration`)));
}

export async function cancelEventRegistration(eventId: number): Promise<RegistrationSnapshot> {
  return validateSnapshot(unwrapData(await deleteJson(`/events/${eventId}/registration`)));
}

export async function joinEventWaitlist(eventId: number): Promise<RegistrationSnapshot> {
  return validateSnapshot(unwrapData(await putJson(`/events/${eventId}/waitlist`)));
}

export async function leaveEventWaitlist(eventId: number): Promise<RegistrationSnapshot> {
  return validateSnapshot(unwrapData(await deleteJson(`/events/${eventId}/waitlist`)));
}

function isEventFormat(value: unknown): value is EventFormat {
  return value === 'League' || value === 'Tournament' || value === 'Casual';
}

function validateParticipantRegistration(value: unknown): ParticipantRegistration {
  if (
    !isRecord(value) ||
    typeof value.id !== 'number' ||
    !Number.isSafeInteger(value.id) ||
    typeof value.eventId !== 'number' ||
    !Number.isSafeInteger(value.eventId) ||
    typeof value.eventName !== 'string' ||
    typeof value.eventDate !== 'string' ||
    !isEventFormat(value.eventFormat) ||
    !isRegistrationStatus(value.registrationStatus) ||
    typeof value.registeredAt !== 'string' ||
    !asNullableString(value.cancelledAt) ||
    !(value.waitlistPosition === null ||
      (typeof value.waitlistPosition === 'number' && Number.isSafeInteger(value.waitlistPosition)))
  ) {
    throw new ApiError('The registration service returned invalid history data.', 'invalid_response');
  }
  return {
    id: value.id,
    eventId: value.eventId,
    eventName: value.eventName,
    eventDate: value.eventDate,
    eventFormat: value.eventFormat,
    registrationStatus: value.registrationStatus,
    registeredAt: value.registeredAt,
    cancelledAt: value.cancelledAt,
    waitlistPosition: value.waitlistPosition,
  };
}

export async function getMyRegistrations(
  signal?: AbortSignal,
): Promise<ParticipantRegistration[]> {
  const data = unwrapData(await getJson('/me/registrations', signal));
  if (!Array.isArray(data)) {
    throw new ApiError('The registration service returned invalid history data.', 'invalid_response');
  }
  return data.map(validateParticipantRegistration);
}

export function notifyRegistrationsMutated(eventId: number): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new window.CustomEvent<{ eventId: number }>('registrations:mutated', {
        detail: { eventId },
      }),
    );
  }
}