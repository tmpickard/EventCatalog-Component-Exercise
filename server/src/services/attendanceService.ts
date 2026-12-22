import type { PostgresAttendanceRepository } from '../repositories/PostgresAttendanceRepository.js';

export type AttendanceService = Pick<
  PostgresAttendanceRepository,
  'roster' | 'personal' | 'auditHistory' | 'checkIn' | 'finalize' | 'transition'
>;

export function createAttendanceService(
  repository: PostgresAttendanceRepository,
): AttendanceService {
  return {
    roster: (eventId, actorId) => repository.roster(eventId, actorId),
    personal: (eventId, userId) => repository.personal(eventId, userId),
    auditHistory: (eventId, actorId) => repository.auditHistory(eventId, actorId),
    checkIn: (eventId, registrationId, actorId) =>
      repository.checkIn(eventId, registrationId, actorId),
    finalize: (eventId, actorId) => repository.finalize(eventId, actorId),
    transition: (eventId, actorId, status) =>
      repository.transition(eventId, actorId, status),
  };
}
