import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { log } from '../observability/logger.js';
import { observeDatabaseOperation } from '../observability/databaseDiagnostics.js';
import type {
  ParticipantRegistration,
  RegistrationSnapshot,
  RegistrationStatus,
} from '../types/registration.js';
import type {
  CancellationResult,
  FindRegistrationResult,
  FindUserRegistrationsResult,
  RegistrationFailure,
  RegistrationRepository,
  RegistrationResult,
} from './RegistrationRepository.js';

interface DatabaseError extends Error {
  code?: string;
  constraint?: string;
  detail?: string;
}

interface EventRow extends QueryResultRow {
  id: string;
  capacity: number;
  registered: number;
  event_date: string;
}

interface RegistrationRow extends QueryResultRow {
  id: string;
  status: RegistrationStatus;
  registered_at: Date | string;
  cancelled_at: Date | string | null;
}

interface SnapshotRow extends QueryResultRow {
  id: string;
  capacity: number;
  registered: number;
  status: RegistrationStatus | null;
  registered_at: Date | string | null;
  cancelled_at: Date | string | null;
}

interface ParticipantRegistrationRow extends QueryResultRow {
  id: string;
  event_id: string;
  event_name: string;
  event_date: string;
  event_format: ParticipantRegistration['eventFormat'];
  status: RegistrationStatus;
  registered_at: Date | string;
  cancelled_at: Date | string | null;
}

export class PostgresRegistrationRepository implements RegistrationRepository {
  constructor(private readonly pool: Pool) {}

  register(eventId: number, userId: string): Promise<RegistrationResult> {
    return observeDatabaseOperation('registration.create', () =>
      this.registerImpl(eventId, userId),
    );
  }

  cancel(eventId: number, userId: string): Promise<CancellationResult> {
    return observeDatabaseOperation('registration.cancel', () =>
      this.cancelImpl(eventId, userId),
    );
  }

  findForUser(eventId: number, userId: string): Promise<FindRegistrationResult> {
    return observeDatabaseOperation('registration.findForUser', () =>
      this.findForUserImpl(eventId, userId),
    );
  }

  findAllForUser(userId: string): Promise<FindUserRegistrationsResult> {
    return observeDatabaseOperation('registration.findByUser', () =>
      this.findAllForUserImpl(userId),
    );
  }

  private async registerImpl(eventId: number, userId: string): Promise<RegistrationResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text
         FROM events WHERE id = $1 FOR UPDATE`,
        [eventId],
      );
      const eventRow = event.rows[0];
      if (eventRow === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }

      const active = await client.query<RegistrationRow>(
        `SELECT id::text, status, registered_at, cancelled_at
         FROM event_registrations
         WHERE event_id = $1 AND user_id = $2 AND status = 'CONFIRMED'
         ORDER BY registered_at DESC, id DESC
         LIMIT 1`,
        [eventId, userId],
      );
      const activeRow = active.rows[0];
      if (activeRow !== undefined) {
        const value = snapshotForEvent(eventRow, activeRow);
        await client.query('COMMIT');
        return { status: 'already-confirmed', value };
      }

      const closed = await client.query<{ closed: boolean }>(
        'SELECT event_date < CURRENT_DATE AS closed FROM events WHERE id = $1',
        [eventId],
      );
      if (closed.rows[0]?.closed === true) {
        await client.query('COMMIT');
        return { status: 'closed' };
      }
      if (eventRow.registered >= eventRow.capacity) {
        await client.query('COMMIT');
        return { status: 'capacity-reached' };
      }

      const inserted = await client.query<RegistrationRow>(
        `INSERT INTO event_registrations (event_id, user_id, status)
         VALUES ($1, $2, 'CONFIRMED')
         RETURNING id::text, status, registered_at, cancelled_at`,
        [eventId, userId],
      );
      const registration = inserted.rows[0];
      if (registration === undefined) {
        throw new Error('Registration insert did not return a row.');
      }

      const updatedEvent = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text
         FROM events WHERE id = $1`,
        [eventId],
      );
      const currentEvent = updatedEvent.rows[0];
      if (currentEvent === undefined) {
        throw new Error('Event disappeared during registration.');
      }
      const value = snapshotForEvent(currentEvent, registration);
      await client.query('COMMIT');
      return { status: 'created', value };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'create');
      if (isCapacityError(error)) {
        return { status: 'capacity-reached' };
      }
      if (isDatabaseError(error) && error.code === '23505' &&
        error.constraint === 'event_registrations_one_confirmed_per_user_event_uq') {
        const existing = await this.findForUser(eventId, userId);
        if (existing.status === 'ok' && existing.value.registrationStatus === 'CONFIRMED') {
          return { status: 'already-confirmed', value: existing.value };
        }
      }
      return { status: logRegistrationFailure('create', error) };
    } finally {
      client?.release();
    }
  }

  private async cancelImpl(eventId: number, userId: string): Promise<CancellationResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text
         FROM events WHERE id = $1 FOR UPDATE`,
        [eventId],
      );
      const eventRow = event.rows[0];
      if (eventRow === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }

      const active = await client.query<RegistrationRow>(
        `SELECT id::text, status, registered_at, cancelled_at
         FROM event_registrations
         WHERE event_id = $1 AND user_id = $2 AND status = 'CONFIRMED'
         ORDER BY registered_at DESC, id DESC
         LIMIT 1`,
        [eventId, userId],
      );
      const registration = active.rows[0];
      if (registration === undefined) {
        const latest = await client.query<RegistrationRow>(
          `SELECT id::text, status, registered_at, cancelled_at
           FROM event_registrations
           WHERE event_id = $1 AND user_id = $2
           ORDER BY registered_at DESC, id DESC
           LIMIT 1`,
          [eventId, userId],
        );
        const value = snapshotForEvent(eventRow, latest.rows[0] ?? null);
        await client.query('COMMIT');
        return { status: 'already-cancelled', value };
      }

      const cancelled = await client.query<RegistrationRow>(
        `UPDATE event_registrations
         SET status = 'CANCELLED', cancelled_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING id::text, status, registered_at, cancelled_at`,
        [registration.id],
      );
      const cancelledRow = cancelled.rows[0];
      if (cancelledRow === undefined) {
        throw new Error('Registration disappeared during cancellation.');
      }
      const updatedEvent = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text
         FROM events WHERE id = $1`,
        [eventId],
      );
      const currentEvent = updatedEvent.rows[0];
      if (currentEvent === undefined) {
        throw new Error('Event disappeared during cancellation.');
      }
      const value = snapshotForEvent(currentEvent, cancelledRow);
      await client.query('COMMIT');
      return { status: 'cancelled', value };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'cancel');
      return { status: logRegistrationFailure('cancel', error) };
    } finally {
      client?.release();
    }
  }

  private async findForUserImpl(
    eventId: number,
    userId: string,
  ): Promise<FindRegistrationResult> {
    try {
      const result = await this.pool.query<SnapshotRow>(
        `SELECT e.id::text, e.capacity, e.registered,
                r.status, r.registered_at, r.cancelled_at
         FROM events e
         LEFT JOIN LATERAL (
           SELECT status, registered_at, cancelled_at
           FROM event_registrations
           WHERE event_id = e.id AND user_id = $2
           ORDER BY registered_at DESC, id DESC
           LIMIT 1
         ) r ON TRUE
         WHERE e.id = $1`,
        [eventId, userId],
      );
      const row = result.rows[0];
      if (row === undefined) return { status: 'not-found' };
      return { status: 'ok', value: toSnapshot(row) };
    } catch (error) {
      return { status: logRegistrationFailure('findForUser', error) };
    }
  }

  private async findAllForUserImpl(userId: string): Promise<FindUserRegistrationsResult> {
    try {
      const result = await this.pool.query<ParticipantRegistrationRow>(
        `SELECT r.id::text, r.event_id::text, e.name AS event_name,
                e.event_date::text AS event_date, e.format AS event_format,
                r.status, r.registered_at, r.cancelled_at
         FROM event_registrations r
         JOIN events e ON e.id = r.event_id
         WHERE r.user_id = $1
         ORDER BY r.registered_at DESC, r.id DESC`,
        [userId],
      );
      return { status: 'ok', value: result.rows.map(toParticipantRegistration) };
    } catch (error) {
      return { status: logRegistrationFailure('findByUser', error) };
    }
  }
}

function snapshotForEvent(
  event: EventRow,
  registration: RegistrationRow | null,
): RegistrationSnapshot {
  const capacity = Number(event.capacity);
  const registeredCount = Number(event.registered);
  return {
    eventId: safeId(event.id),
    registrationStatus: registration?.status ?? null,
    registeredAt: registration === null ? null : toIsoString(registration.registered_at),
    cancelledAt:
      registration?.cancelled_at == null ? null : toIsoString(registration.cancelled_at),
    capacity,
    registeredCount,
    availableSpots: Math.max(0, capacity - registeredCount),
  };
}

function toSnapshot(row: SnapshotRow): RegistrationSnapshot {
  const capacity = Number(row.capacity);
  const registeredCount = Number(row.registered);
  return {
    eventId: safeId(row.id),
    registrationStatus: row.status,
    registeredAt: row.registered_at == null ? null : toIsoString(row.registered_at),
    cancelledAt: row.cancelled_at == null ? null : toIsoString(row.cancelled_at),
    capacity,
    registeredCount,
    availableSpots: Math.max(0, capacity - registeredCount),
  };
}

function toParticipantRegistration(row: ParticipantRegistrationRow): ParticipantRegistration {
  return {
    id: safeId(row.id),
    eventId: safeId(row.event_id),
    eventName: row.event_name,
    eventDate: row.event_date,
    eventFormat: row.event_format,
    registrationStatus: row.status,
    registeredAt: toIsoString(row.registered_at),
    cancelledAt: row.cancelled_at == null ? null : toIsoString(row.cancelled_at),
  };
}

function safeId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError('Database registration identifier is outside the API number range.');
  }
  return id;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isDatabaseError(error: unknown): error is DatabaseError {
  return typeof error === 'object' && error !== null && 'code' in error;
}

function isCapacityError(error: unknown): boolean {
  return isDatabaseError(error) && error.code === 'P0001' && error.detail === 'EVENT_FULL';
}

function isUnavailable(error: unknown): boolean {
  if (!isDatabaseError(error) || error.code === undefined) return false;
  return error.code.startsWith('08') ||
    ['57P01', '57P02', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET',
      'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND'].includes(error.code);
}

function logRegistrationFailure(operation: string, error: unknown): RegistrationFailure {
  const code = isDatabaseError(error) ? error.code : undefined;
  const constraint = isDatabaseError(error) ? error.constraint : undefined;
  log('error', {
    operation: 'registration.transactionFailed',
    workflow: operation,
    errorCode: isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
    ...(code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? { databaseCode: code } : {}),
    ...(constraint !== undefined && /^[a-z0-9_]+$/.test(constraint) ? { constraint } : {}),
    ...(error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)
      ? { errorType: error.name }
      : {}),
  }, 'Registration transaction failed');
  return isUnavailable(error) ? 'unavailable' : 'failure';
}

async function rollback(client: PoolClient, operation: string): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch (error) {
    log('error', {
      operation: 'registration.transactionFailed',
      workflow: operation,
      phase: 'rollback',
      errorCode: isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
    }, 'Registration transaction rollback failed');
  }
}