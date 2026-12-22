import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  isEventLifecycleStatus,
  type Event,
  type EventChanges,
  type EventFormat,
  type NewEvent,
} from '../types/event.js';
import type {
  CreateEventResult,
  DeleteEventResult,
  EventRepository,
  RepositoryFailure,
  RepositoryReadResult,
  UpdateEventResult,
} from './EventRepository.js';
import { createIdempotentEvent } from './idempotentEventCreation.js';
import { observeDatabaseOperation } from '../observability/databaseDiagnostics.js';
import { log } from '../observability/logger.js';

interface DatabaseEventRow extends QueryResultRow {
  id: string;
  organizer_id: string;
  name: string;
  city: string;
  state: string;
  date: string;
  capacity: number;
  registered: number;
  format: EventFormat;
  lifecycle_status: string;
}

interface DatabaseError extends Error {
  code?: string;
  constraint?: string;
}

const eventColumns = `
  id::text,
  organizer_id::text,
  name,
  city,
  state,
  event_date::text AS date,
  capacity,
  registered,
  format,
  lifecycle_status
`;

const editableColumns: ReadonlyArray<[keyof EventChanges, string, string]> = [
  ['name', 'name', 'varchar'],
  ['city', 'city', 'varchar'],
  ['state', 'state', 'char(2)'],
  ['date', 'event_date', 'date'],
  ['capacity', 'capacity', 'integer'],
  ['format', 'format', 'varchar'],
];

export class PostgresEventRepository implements EventRepository {
  constructor(private readonly pool: Pool) {}

  findAll(format?: EventFormat): Promise<RepositoryReadResult<readonly Event[]>> {
    return observeDatabaseOperation('event.findAll', () => this.findAllImpl(format));
  }

  findById(id: number): Promise<RepositoryReadResult<Event | undefined>> {
    return observeDatabaseOperation('event.findById', () => this.findByIdImpl(id));
  }

  findByOrganizer(
    organizerId: string,
    format?: EventFormat,
  ): Promise<RepositoryReadResult<readonly Event[]>> {
    return observeDatabaseOperation('event.findByOrganizer', () =>
      this.findByOrganizerImpl(organizerId, format),
    );
  }

  create(input: NewEvent, organizerId: string): Promise<CreateEventResult> {
    return observeDatabaseOperation('event.create', () => this.createImpl(input, organizerId));
  }

  update(
    id: number,
    organizerId: string,
    changes: EventChanges,
  ): Promise<UpdateEventResult> {
    return observeDatabaseOperation('event.update', () =>
      this.updateImpl(id, organizerId, changes),
    );
  }

  createIdempotent(
    input: NewEvent,
    organizerId: string,
    idempotencyKey: string,
  ): Promise<CreateEventResult> {
    return observeDatabaseOperation('event.create', () =>
      createIdempotentEvent(this.pool, input, organizerId, idempotencyKey),
    );
  }

  private async findAllImpl(format?: EventFormat): Promise<RepositoryReadResult<readonly Event[]>> {
    try {
      const values: unknown[] = [];
      const filter = format === undefined ? '' : 'WHERE format = $1';
      if (format !== undefined) values.push(format);
      const result = await this.pool.query<DatabaseEventRow>(
        `SELECT ${eventColumns} FROM events ${filter} ORDER BY id`,
        values,
      );
      return { status: 'ok', value: result.rows.map(toEvent) };
    } catch (error) {
      return { status: logAndClassifyFailure('findAll', error) };
    }
  }

  private async findByIdImpl(id: number): Promise<RepositoryReadResult<Event | undefined>> {
    try {
      const result = await this.pool.query<DatabaseEventRow>(
        `SELECT ${eventColumns} FROM events WHERE id = $1`,
        [id],
      );
      return { status: 'ok', value: result.rows[0] === undefined ? undefined : toEvent(result.rows[0]) };
    } catch (error) {
      return { status: logAndClassifyFailure('findById', error) };
    }
  }

  private async findByOrganizerImpl(
    organizerId: string,
    format?: EventFormat,
  ): Promise<RepositoryReadResult<readonly Event[]>> {
    if (!isUuid(organizerId)) {
      return { status: 'ok', value: [] };
    }
    try {
      const values: unknown[] = [organizerId];
      const formatFilter = format === undefined ? '' : 'AND format = $2';
      if (format !== undefined) values.push(format);
      const result = await this.pool.query<DatabaseEventRow>(
        `SELECT ${eventColumns} FROM events
         WHERE organizer_id = $1 ${formatFilter} ORDER BY id`,
        values,
      );
      return { status: 'ok', value: result.rows.map(toEvent) };
    } catch (error) {
      return { status: logAndClassifyFailure('findByOrganizer', error) };
    }
  }

  private async createImpl(input: NewEvent, organizerId: string): Promise<CreateEventResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const result = await client.query<DatabaseEventRow>(
        `INSERT INTO events
          (organizer_id, name, city, state, event_date, capacity, format, lifecycle_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'DRAFT')
         RETURNING ${eventColumns}`,
        [
          organizerId,
          input.name,
          input.city,
          input.state,
          input.date,
          input.capacity,
          input.format,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Missing returned event row.');
      }
      const event = toEvent(row);
      await client.query('COMMIT');
      return { status: 'created', event };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'create');
      const code = errorCode(error);
      const constraint = errorConstraint(error);
      if (
        (code === '23503' && constraint === 'events_organizer_id_fkey') ||
        code === '22P02'
      ) {
        logDatabaseError('create', error, true);
        return { status: 'organizer-not-found' };
      }
      return { status: logAndClassifyFailure('create', error) };
    } finally {
      client?.release();
    }
  }

  private async updateImpl(
    id: number,
    organizerId: string,
    changes: EventChanges,
  ): Promise<UpdateEventResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const locked = await client.query<Pick<
        DatabaseEventRow,
        'id' | 'organizer_id' | 'registered' | 'lifecycle_status' | 'date'
      >>(
        `SELECT id::text, organizer_id::text, event_date::text AS date,
                registered, lifecycle_status
         FROM events WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const current = locked.rows[0];
      if (current === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }
      if (current.organizer_id !== organizerId) {
        await client.query('COMMIT');
        return { status: 'forbidden' };
      }
      if (
        changes.date !== undefined &&
        changes.date !== current.date &&
        current.lifecycle_status !== 'DRAFT' &&
        current.lifecycle_status !== 'REGISTRATION_OPEN'
      ) {
        await client.query('COMMIT');
        return { status: 'lifecycle-conflict' };
      }
      if (changes.capacity !== undefined && changes.capacity < current.registered) {
        await client.query('COMMIT');
        return { status: 'capacity-conflict' };
      }

      const entries = editableColumns.flatMap(([field, column, sqlType]) => {
        const value = changes[field];
        return value === undefined ? [] : [{ column, sqlType, value }];
      });
      if (entries.length === 0) {
        await client.query('COMMIT');
        return { status: 'failure' };
      }
      const assignments = entries.map(
        (entry, index) => `${entry.column} = $${index + 2}::${entry.sqlType}`,
      );
      const changedChecks = entries.map(
        (entry, index) => `${entry.column} IS DISTINCT FROM $${index + 2}::${entry.sqlType}`,
      );
      const result = await client.query<DatabaseEventRow>(
        `UPDATE events
         SET ${assignments.join(', ')},
             updated_at = CASE WHEN ${changedChecks.join(' OR ')}
                               THEN CURRENT_TIMESTAMP ELSE updated_at END
         WHERE id = $1 AND organizer_id = $${entries.length + 2}
         RETURNING ${eventColumns}`,
        [id, ...entries.map((entry) => entry.value), organizerId],
      );
      if (result.rows[0] === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }
      const fresh = await client.query<DatabaseEventRow>(
        `SELECT ${eventColumns} FROM events WHERE id = $1`,
        [id],
      );
      const row = fresh.rows[0];
      if (row === undefined) {
        throw new Error('Event disappeared after update.');
      }
      const event = toEvent(row);
      const promotedCount = event.registered - current.registered;
      await client.query('COMMIT');
      if (changes.capacity !== undefined || changes.date !== undefined) {
        log('info', {
          operation: 'waitlist.evaluatePromotion',
          trigger: 'event.update',
          promotedCount,
          eventId: id,
        }, 'Waitlist promotion evaluation committed');
        if (promotedCount > 0) {
          log('info', {
            operation: 'waitlist.promote',
            trigger: 'event.update',
            promotedCount,
            eventId: id,
          }, 'Waitlist participants promoted');
        }
      }
      return { status: 'updated', event };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'update');
      if (
        errorCode(error) === '23514' &&
        errorConstraint(error) === 'events_registered_within_capacity'
      ) {
        logDatabaseError('update', error, true);
        return { status: 'capacity-conflict' };
      }
      if (changes.capacity !== undefined || changes.date !== undefined) {
        log('error', {
          operation: 'waitlist.promotionFailed',
          trigger: 'event.update',
          errorCode: isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
          eventId: id,
        }, 'Capacity or reopening promotion transaction failed');
      }
      return { status: logAndClassifyFailure('update', error) };
    } finally {
      client?.release();
    }
  }

  async delete(id: number, organizerId: string): Promise<DeleteEventResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const locked = await client.query<{ organizer_id: string }>(
        `SELECT organizer_id::text FROM events WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const current = locked.rows[0];
      if (current === undefined) {
        await client.query('COMMIT');
        return 'not-found';
      }
      if (current.organizer_id !== organizerId) {
        await client.query('COMMIT');
        return 'forbidden';
      }

      const registrations = await client.query(
        'SELECT 1 FROM event_registrations WHERE event_id = $1 LIMIT 1',
        [id],
      );
      if (registrations.rowCount !== 0) {
        await client.query('COMMIT');
        return 'has-registrations';
      }

      await client.query('DELETE FROM events WHERE id = $1', [id]);
      await client.query('COMMIT');
      return 'deleted';
    } catch (error) {
      if (client !== undefined) await rollback(client, 'delete');
      const constraint = errorConstraint(error);
      if (errorCode(error) === '23503' && constraint === 'event_registrations_event_id_fkey') {
        logDatabaseError('delete', error, true);
        return 'has-registrations';
      }
      return logAndClassifyFailure('delete', error);
    } finally {
      client?.release();
    }
  }
}

function toEvent(row: DatabaseEventRow): Event {
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError('Database event identifier is outside the API number range.');
  }
  return {
    id,
    name: row.name,
    city: row.city,
    state: row.state,
    date: row.date,
    capacity: row.capacity,
    registered: row.registered,
    format: row.format,
    organizerId: row.organizer_id,
    ...(isEventLifecycleStatus(row.lifecycle_status)
      ? { lifecycleStatus: row.lifecycle_status }
      : {}),
  };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function errorCode(error: unknown): string | undefined {
  return isDatabaseError(error) ? error.code : undefined;
}

function errorConstraint(error: unknown): string | undefined {
  return isDatabaseError(error) ? error.constraint : undefined;
}

function isDatabaseError(error: unknown): error is DatabaseError {
  return typeof error === 'object' && error !== null && 'code' in error;
}

function logDatabaseError(operation: string, error: unknown, expected = false): void {
  const code = errorCode(error);
  const constraint = errorConstraint(error);
  const name = error instanceof Error ? error.name : 'UnknownError';
  log(expected ? 'info' : 'error', {
    operation: `event.${operation}`,
    errorCode: expected ? 'DATABASE_CONSTRAINT' : isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
    ...(code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? { databaseCode: code } : {}),
    ...(constraint !== undefined && /^[a-z0-9_]+$/.test(constraint) ? { constraint } : {}),
    ...( /^[A-Za-z]+Error$/.test(name) ? { errorType: name } : {}),
  }, expected ? 'Expected database constraint encountered' : 'Database operation failed');
}

function isUnavailable(error: unknown): boolean {
  const code = errorCode(error);
  return (
    (code !== undefined &&
      (code.startsWith('08') || ['57P01', '57P02', '57P03', '53300'].includes(code))) ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string' &&
      ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND'].includes(
        error.code,
      ))
  );
}

function logAndClassifyFailure(operation: string, error: unknown): RepositoryFailure {
  logDatabaseError(operation, error);
  return isUnavailable(error) ? 'unavailable' : 'failure';
}

async function rollback(client: PoolClient, operation: string): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch (error) {
    logDatabaseError(`${operation}-rollback`, error);
  }
}
