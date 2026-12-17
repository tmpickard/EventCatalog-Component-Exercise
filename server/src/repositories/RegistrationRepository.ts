import type {
  ParticipantRegistration,
  RegistrationSnapshot,
  RegistrationStatus,
} from '../types/registration.js';

export type RegistrationFailure = 'unavailable' | 'failure';

export type RegistrationResult =
  | { status: 'created' | 'already-confirmed'; value: RegistrationSnapshot }
  | { status: 'capacity-reached' }
  | { status: 'closed' }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'failure' };

export type CancellationResult =
  | { status: 'cancelled' | 'already-cancelled'; value: RegistrationSnapshot }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'failure' };

export type FindRegistrationResult =
  | { status: 'ok'; value: RegistrationSnapshot }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'failure' };

export type FindUserRegistrationsResult =
  | { status: 'ok'; value: readonly ParticipantRegistration[] }
  | { status: 'unavailable' }
  | { status: 'failure' };

export interface RegistrationRepository {
  register(eventId: number, userId: string): Promise<RegistrationResult>;
  cancel(eventId: number, userId: string): Promise<CancellationResult>;
  findForUser(eventId: number, userId: string): Promise<FindRegistrationResult>;
  findAllForUser(userId: string): Promise<FindUserRegistrationsResult>;
}

export function isRegistrationStatus(value: unknown): value is RegistrationStatus {
  return value === 'CONFIRMED' || value === 'CANCELLED';
}