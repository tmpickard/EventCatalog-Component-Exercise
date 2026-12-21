import type { RegistrationRepository } from '../repositories/RegistrationRepository.js';
import type {
  CancellationResult,
  FindRegistrationResult,
  FindUserRegistrationsResult,
  JoinWaitlistResult,
  LeaveWaitlistResult,
  FindOrganizerWaitlistsResult,
  RegistrationResult,
} from '../repositories/RegistrationRepository.js';

export interface RegistrationService {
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

export function createRegistrationService(
  repository: RegistrationRepository,
): RegistrationService {
  return {
    register(eventId, userId) {
      return repository.register(eventId, userId);
    },
    cancel(eventId, userId) {
      return repository.cancel(eventId, userId);
    },
    findForUser(eventId, userId) {
      return repository.findForUser(eventId, userId);
    },
    findAllForUser(userId) {
      return repository.findAllForUser(userId);
    },
    joinWaitlist(eventId, userId) {
      return repository.joinWaitlist(eventId, userId);
    },
    leaveWaitlist(eventId, userId) {
      return repository.leaveWaitlist(eventId, userId);
    },
    findWaitlistCountsForOrganizer(organizerId) {
      return repository.findWaitlistCountsForOrganizer(organizerId);
    },
  };
}
