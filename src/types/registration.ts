import type { EventFormat } from './event';

export type RegistrationStatus = 'CONFIRMED' | 'CANCELLED';

export interface RegistrationSnapshot {
  eventId: number;
  registrationStatus: RegistrationStatus | null;
  registeredAt: string | null;
  cancelledAt: string | null;
  capacity: number;
  registeredCount: number;
  availableSpots: number;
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
}
