import type { Session } from '../types/session.js';

export interface NewSessionRecord extends Session {}

export interface SessionRepository {
  create(session: NewSessionRecord, tokenHash: string): Promise<void>;
  findValidByTokenHash(tokenHash: string): Promise<Session | undefined>;
  revokeByTokenHash(tokenHash: string): Promise<void>;
}
