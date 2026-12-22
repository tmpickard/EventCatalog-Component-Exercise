import type {
  ParticipantRegistration,
  RegistrationSnapshot,
  RegistrationStatus,
} from '../types/registration.js';

export type RegistrationFailure = 'unavailable' | 'failure';

export type RegistrationResult =
  | { status: 'created' | 'already-confirmed'; value: RegistrationSnapshot }
  | { status: 'capacity-reached' }
  | { status: 'queue-ahead' }
  | { status: 'closed' }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'failure' };

export type CancellationResult =
  | { status: 'cancelled' | 'already-cancelled'; value: RegistrationSnapshot }
  | { status: 'attendance-verified'; value: RegistrationSnapshot }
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

export type JoinWaitlistResult =
  | { status: 'joined'; value: RegistrationSnapshot }
  | { status: 'already-waitlisted'; value: RegistrationSnapshot }
  | { status: 'already-confirmed' }
  | { status: 'capacity-available' }
  | { status: 'closed' }
  | { status: 'not-found' | 'unavailable' | 'failure' };

export type LeaveWaitlistResult =
  | { status: 'left'; value: RegistrationSnapshot }
  | { status: 'already-left'; value: RegistrationSnapshot }
  | { status: 'already-confirmed' }
  | { status: 'not-waitlisted' }
  | { status: 'not-found' | 'unavailable' | 'failure' };

export interface OrganizerWaitlistCount {
  eventId: number;
  capacity: number;
  registeredCount: number;
  waitlistCount: number;
}

export type FindOrganizerWaitlistsResult =
  | { status: 'ok'; value: readonly OrganizerWaitlistCount[] }
  | { status: 'unavailable' | 'failure' };

export interface RegistrationRepository {
  register(eventId: number, userId: string): Promise<RegistrationResult>;
  cancel(eventId: number, userId: string): Promise<CancellationResult>;
  findForUser(eventId: number, userId: string): Promise<FindRegistrationResult>;
  findAllForUser(userId: string): Promise<FindUserRegistrationsResult>;
  joinWaitlist(eventId: number, userId: string): Promise<JoinWaitlistResult>;
  leaveWaitlist(eventId: number, userId: string): Promise<LeaveWaitlistResult>;
  findWaitlistCountsForOrganizer(
    organizerId: string,
  ): Promise<FindOrganizerWaitlistsResult>;
}

export function isRegistrationStatus(value: unknown): value is RegistrationStatus {
  return value === 'CONFIRMED' || value === 'WAITLISTED' || value === 'CANCELLED';
}