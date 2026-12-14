import type { Session } from '../types/session.js';
import type { SessionRepository } from './SessionRepository.js';

export class MemorySessionRepository implements SessionRepository {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly now: () => number = Date.now) {}

  async create(session: Session, tokenHash: string): Promise<void> {
    this.sessions.set(tokenHash, { ...session, id: '' });
  }

  async findValidByTokenHash(tokenHash: string): Promise<Session | undefined> {
    const session = this.sessions.get(tokenHash);
    if (session === undefined || Date.parse(session.expiresAt) <= this.now()) {
      this.sessions.delete(tokenHash);
      return undefined;
    }
    return { ...session };
  }

  async revokeByTokenHash(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }
}
