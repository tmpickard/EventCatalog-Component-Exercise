import type { Pool, QueryResultRow } from 'pg';
import type { UserRecord } from '../types/user.js';
import type { NewUserRecord, UserRepository } from './UserRepository.js';
import { DuplicateEmailError } from './UserRepository.js';
import { logDatabaseError, throwDatabaseError } from './databaseErrors.js';

interface DatabaseUserRow extends QueryResultRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  created_at: Date;
}

const userColumns = 'id::text, email, display_name, password_hash, created_at';

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async create(user: NewUserRecord): Promise<UserRecord> {
    try {
      const result = await this.pool.query<DatabaseUserRow>(
        `INSERT INTO users (id, email, display_name, password_hash, created_at)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, CURRENT_TIMESTAMP))
         RETURNING ${userColumns}`,
        [user.id, user.email.trim().toLowerCase(), user.displayName, user.passwordHash, user.createdAt ?? null],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error('Missing returned user row.');
      return toUser(row);
    } catch (error) {
      if (isEmailUniqueViolation(error)) {
        throw new DuplicateEmailError();
      }
      logDatabaseError('users.create', error);
      throwDatabaseError(error);
    }
  }

  async findById(id: string): Promise<UserRecord | undefined> {
    try {
      const result = await this.pool.query<DatabaseUserRow>(
        `SELECT ${userColumns} FROM users WHERE id = $1`,
        [id],
      );
      return result.rows[0] === undefined ? undefined : toUser(result.rows[0]);
    } catch (error) {
      logDatabaseError('users.findById', error);
      throwDatabaseError(error);
    }
  }

  async findByEmail(normalizedEmail: string): Promise<UserRecord | undefined> {
    try {
      const result = await this.pool.query<DatabaseUserRow>(
        `SELECT ${userColumns} FROM users WHERE lower(btrim(email)) = $1`,
        [normalizedEmail.trim().toLowerCase()],
      );
      return result.rows[0] === undefined ? undefined : toUser(result.rows[0]);
    } catch (error) {
      logDatabaseError('users.findByEmail', error);
      throwDatabaseError(error);
    }
  }
}

function toUser(row: DatabaseUserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    createdAt: row.created_at.toISOString(),
  };
}

function isEmailUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    error.code === '23505' && 'constraint' in error &&
    error.constraint === 'users_email_normalized_uq';
}
