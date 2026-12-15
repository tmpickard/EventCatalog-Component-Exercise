import { createHash, randomBytes } from 'node:crypto';
import type { Session } from '../types/session.js';
import type { SessionRepository } from '../repositories/SessionRepository.js';
import { MemorySessionRepository } from '../repositories/MemorySessionRepository.js';

export const SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;

export interface SessionService {
  createSession(userId: string): Promise<Session>;
  getValidSession(id: string): Promise<Session | undefined>;
  revokeSession(id: string): Promise<void>;
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createSessionService(
  now: () => number = Date.now,
  repository: SessionRepository = new MemorySessionRepository(now),
  lifetimeMs: number = SESSION_LIFETIME_MS,
): SessionService {
  return {
    async createSession(userId) {
      const createdAt = now();
      const session: Session = {
        id: randomBytes(32).toString('base64url'),
        userId,
        createdAt: new Date(createdAt).toISOString(),
        expiresAt: new Date(createdAt + lifetimeMs).toISOString(),
      };
      await repository.create(session, hashSessionToken(session.id));
      return session;
    },

    async getValidSession(id) {
      const session = await repository.findValidByTokenHash(hashSessionToken(id));
      if (session === undefined) return undefined;
      return { ...session, id };
    },

    async revokeSession(id) {
      await repository.revokeByTokenHash(hashSessionToken(id));
    },
  };
}
