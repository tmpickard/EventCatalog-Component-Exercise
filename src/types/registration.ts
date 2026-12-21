import type { EventFormat } from './event';

export type RegistrationStatus = 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';

export interface RegistrationSnapshot {
  eventId: number;
  registrationStatus: RegistrationStatus | null;
  registeredAt: string | null;
  cancelledAt: string | null;
  capacity: number;
  registeredCount: number;
  availableSpots: number;
  waitlistPosition: number | null;
  waitlistCount: number;
}

export interface ParticipantRegistration {
  id: number;
  eventId: number;
  eventName: string;
  eventDate: string;
  eventFormat: EventFormat;
  registrationStatus: RegistrationStatus;
  registeredAt: string;
  cancelledAt: string | null;
  waitlistPosition: number | null;
}
