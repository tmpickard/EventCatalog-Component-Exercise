import { getJson, patchJson, postJson, putJson, ApiError } from './apiClient';

export type AttendanceStatus = 'NOT_CHECKED_IN' | 'CHECKED_IN' | 'NO_SHOW' | 'EXCUSED';
export type LifecycleStatus =
  | 'DRAFT'
  | 'REGISTRATION_OPEN'
  | 'REGISTRATION_CLOSED'
  | 'CHECK_IN_OPEN'
  | 'CHECK_IN_CLOSED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

export interface AttendanceParticipant {
  registrationId: number;
  participantId: string;
  participantName: string;
  registrationStatus: string;
  attendanceStatus: AttendanceStatus;
  attendancePeriod: 'INITIAL' | 'REPLACEMENT';
  checkInDeadline: string;
  checkedInAt: string | null;
}

export interface AttendanceSummary {
  eventId: number;
  lifecycleStatus: LifecycleStatus;
  capacity: number;
  confirmedParticipants: number;
  checkedInParticipants: number;
  noShowParticipants: number;
  awaitingCheckIn: number;
  availableSpots: number;
  initialFinalized: boolean;
  replacementFinalized: boolean;
}

export interface PersonalAttendance {
  eventId: number;
  registrationId: number;
  registrationStatus: string;
  attendanceStatus: AttendanceStatus;
  attendancePeriod: 'INITIAL' | 'REPLACEMENT';
  checkInDeadline: string;
  checkedInAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return value === 'NOT_CHECKED_IN' || value === 'CHECKED_IN' ||
    value === 'NO_SHOW' || value === 'EXCUSED';
}

function isLifecycleStatus(value: unknown): value is LifecycleStatus {
  return value === 'DRAFT' || value === 'REGISTRATION_OPEN' ||
    value === 'REGISTRATION_CLOSED' || value === 'CHECK_IN_OPEN' ||
    value === 'CHECK_IN_CLOSED' || value === 'IN_PROGRESS' ||
    value === 'COMPLETED' || value === 'CANCELLED';
}

function unwrap<T>(value: unknown, validate: (data: unknown) => data is T): T {
  if (!isRecord(value) || !validate(value.data)) {
    throw new ApiError('The attendance service returned an invalid response.', 'invalid_response');
  }
  return value.data;
}

function isSummary(value: unknown): value is AttendanceSummary {
  return isRecord(value) && typeof value.eventId === 'number' &&
    isLifecycleStatus(value.lifecycleStatus) && Number.isSafeInteger(value.capacity) &&
    Number.isSafeInteger(value.confirmedParticipants) &&
    Number.isSafeInteger(value.checkedInParticipants) &&
    Number.isSafeInteger(value.noShowParticipants) && Number.isSafeInteger(value.awaitingCheckIn) &&
    Number.isSafeInteger(value.availableSpots) && typeof value.initialFinalized === 'boolean' &&
    typeof value.replacementFinalized === 'boolean';
}

function isParticipant(value: unknown): value is AttendanceParticipant {
  return isRecord(value) && Number.isSafeInteger(value.registrationId) &&
    typeof value.participantId === 'string' && typeof value.participantName === 'string' &&
    (value.registrationStatus === 'CONFIRMED' || value.registrationStatus === 'CANCELLED') &&
    isAttendanceStatus(value.attendanceStatus) &&
    (value.attendancePeriod === 'INITIAL' || value.attendancePeriod === 'REPLACEMENT') &&
    typeof value.checkInDeadline === 'string' &&
    (value.checkedInAt === null || typeof value.checkedInAt === 'string');
}

export async function getAttendanceSummary(eventId: number, signal?: AbortSignal) {
  return unwrap(await getJson(`/events/${eventId}/attendance`, signal), isSummary);
}

export async function getAttendanceParticipants(eventId: number, signal?: AbortSignal) {
  const data = unwrap(await getJson(`/events/${eventId}/participants`, signal),
    (value): value is AttendanceParticipant[] => Array.isArray(value) && value.every(isParticipant));
  return data;
}

export async function verifyCheckIn(eventId: number, registrationId: number) {
  return unwrap(
    await putJson(`/events/${eventId}/participants/${registrationId}/check-in`),
    (value): value is {
      eventId: number;
      registrationId: number;
      registrationStatus: string;
      attendanceStatus: 'CHECKED_IN';
      checkedInAt: string;
    } => isRecord(value) && value.eventId === eventId &&
      value.registrationId === registrationId && value.attendanceStatus === 'CHECKED_IN' &&
      typeof value.checkedInAt === 'string' && typeof value.registrationStatus === 'string',
  );
}

export async function finalizeCheckIn(eventId: number) {
  const response = await postJson(`/events/${eventId}/check-in/finalize`);
  return unwrap(response, isRecord);
}

export async function transitionEvent(eventId: number, status: LifecycleStatus) {
  const result = unwrap(await patchJson(`/events/${eventId}/status`, { status }),
    (value): value is { eventId: number; status: LifecycleStatus } =>
      isRecord(value) && value.eventId === eventId && value.status === status);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('events:mutated'));
  return result;
}

export async function getMyAttendance(eventId: number, signal?: AbortSignal) {
  const response = await getJson(`/me/events/${eventId}/attendance`, signal);
  return unwrap(
    response,
    (value): value is PersonalAttendance => isRecord(value) &&
      typeof value.eventId === 'number' && typeof value.registrationId === 'number' &&
      typeof value.registrationStatus === 'string' &&
      (value.attendanceStatus === 'NOT_CHECKED_IN' || value.attendanceStatus === 'CHECKED_IN' ||
        value.attendanceStatus === 'NO_SHOW' || value.attendanceStatus === 'EXCUSED') &&
      (value.attendancePeriod === 'INITIAL' || value.attendancePeriod === 'REPLACEMENT') &&
      typeof value.checkInDeadline === 'string' &&
      (value.checkedInAt === null || typeof value.checkedInAt === 'string'),
  );
}
