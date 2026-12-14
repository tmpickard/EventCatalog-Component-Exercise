import type { Pool, QueryResultRow } from 'pg';
import type { Session } from '../types/session.js';
import type { SessionRepository } from './SessionRepository.js';
import { logDatabaseError, throwDatabaseError } from './databaseErrors.js';

interface DatabaseSessionRow extends QueryResultRow {
  user_id: string;
  created_at: Date;
  expires_at: Date;
}

export class PostgresSessionRepository implements SessionRepository {
  constructor(private readonly pool: Pool) {}

  async create(session: Session, tokenHash: string): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [tokenHash, session.userId, session.createdAt, session.expiresAt],
      );
    } catch (error) {
      logDatabaseError('sessions.create', error);
      throwDatabaseError(error);
    }
  }

  async findValidByTokenHash(tokenHash: string): Promise<Session | undefined> {
    try {
      const result = await this.pool.query<DatabaseSessionRow>(
        `SELECT user_id::text, created_at, expires_at
         FROM sessions WHERE token_hash = $1 AND expires_at > CURRENT_TIMESTAMP`,
        [tokenHash],
      );
      const row = result.rows[0];
      return row === undefined
        ? undefined
        : {
            id: '',
            userId: row.user_id,
            createdAt: row.created_at.toISOString(),
            expiresAt: row.expires_at.toISOString(),
          };
    } catch (error) {
      logDatabaseError('sessions.findValidByTokenHash', error);
      throwDatabaseError(error);
    }
  }

  async revokeByTokenHash(tokenHash: string): Promise<void> {
    try {
      await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    } catch (error) {
      logDatabaseError('sessions.revokeByTokenHash', error);
      throwDatabaseError(error);
    }
  }
}
