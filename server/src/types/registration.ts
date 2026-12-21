import type { EventFormat } from './event.js';

export const registrationStatuses = ['CONFIRMED', 'WAITLISTED', 'CANCELLED'] as const;
export type RegistrationStatus = (typeof registrationStatuses)[number];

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