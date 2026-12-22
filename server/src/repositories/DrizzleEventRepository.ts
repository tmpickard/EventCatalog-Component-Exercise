import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import * as schema from '../database/drizzleSchema.js';
import { eventRegistrations, events } from '../database/drizzleSchema.js';
import { isEventFormat, isEventLifecycleStatus } from '../types/event.js';
import type { Event, EventChanges, EventFormat, NewEvent } from '../types/event.js';
import type {
  CreateEventResult,
  DeleteEventResult,
  EventRepository,
  RepositoryFailure,
  RepositoryReadResult,
  UpdateEventResult,
} from './EventRepository.js';
import { createIdempotentEvent } from './idempotentEventCreation.js';
import { log } from '../observability/logger.js';
import { observeDatabaseOperation } from '../observability/databaseDiagnostics.js';

interface DatabaseError extends Error {
  code?: string;
  constraint?: string;
}

export class DrizzleEventRepository implements EventRepository {
  private readonly db: NodePgDatabase<typeof schema>;

  constructor(private readonly pool: Pool) {
    this.db = drizzle(pool, { schema });
  }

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

  delete(id: number, organizerId: string): Promise<DeleteEventResult> {
    return observeDatabaseOperation('event.delete', () => this.deleteImpl(id, organizerId));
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
      const rows =
        format === undefined
          ? await this.db.select().from(events).orderBy(asc(events.id))
          : await this.db
              .select()
              .from(events)
              .where(eq(events.format, format))
              .orderBy(asc(events.id));
      return { status: 'ok', value: rows.map(toEvent) };
    } catch (error) {
      return { status: logAndClassifyFailure('findAll', error) };
    }
  }

  private async findByIdImpl(id: number): Promise<RepositoryReadResult<Event | undefined>> {
    try {
      const rows = await this.db
        .select()
        .from(events)
        .where(eq(events.id, toDatabaseId(id)))
        .limit(1);
      return { status: 'ok', value: rows[0] === undefined ? undefined : toEvent(rows[0]) };
    } catch (error) {
      return { status: logAndClassifyFailure('findById', error) };
    }
  }

  private async findByOrganizerImpl(
    organizerId: string,
    format?: EventFormat,
  ): Promise<RepositoryReadResult<readonly Event[]>> {
    if (!isUuid(organizerId)) return { status: 'ok', value: [] };
    try {
      const conditions =
        format === undefined
          ? eq(events.organizerId, organizerId)
          : and(eq(events.organizerId, organizerId), eq(events.format, format));
      const rows = await this.db
        .select()
        .from(events)
        .where(conditions)
        .orderBy(asc(events.id));
      return { status: 'ok', value: rows.map(toEvent) };
    } catch (error) {
      return { status: logAndClassifyFailure('findByOrganizer', error) };
    }
  }

  private async createImpl(input: NewEvent, organizerId: string): Promise<CreateEventResult> {
    try {
      const rows = await this.db
        .insert(events)
        .values({
          organizerId,
          name: input.name,
          city: input.city,
          state: input.state,
          date: input.date,
          capacity: input.capacity,
          format: input.format,
          lifecycleStatus: 'DRAFT',
        })
        .returning();
      const row = rows[0];
      if (row === undefined) throw new Error('Missing returned event row.');
      return { status: 'created', event: toEvent(row) };
    } catch (error) {
      if (
        (errorCode(error) === '23503' && errorConstraint(error) === 'events_organizer_id_fkey') ||
        errorCode(error) === '22P02'
      ) {
        logDatabaseError('create', error, true);
        return { status: 'organizer-not-found' };
      }
      return { status: logAndClassifyFailure('create', error) };
    }
  }

  private async updateImpl(
    id: number,
    organizerId: string,
    changes: EventChanges,
  ): Promise<UpdateEventResult> {
    try {
      let promotionCount: number | undefined;
      let evaluatePromotion = false;
      const result = await this.db.transaction<UpdateEventResult>(async (tx) => {
        const eventId = toDatabaseId(id);
        const lockedRows = await tx
          .select()
          .from(events)
          .where(eq(events.id, eventId))
          .for('update');
        const current = lockedRows[0];
        if (current === undefined) return { status: 'not-found' };
        if (current.organizerId !== organizerId) return { status: 'forbidden' };
        if (
          changes.date !== undefined &&
          changes.date !== current.date &&
          current.lifecycleStatus !== 'DRAFT' &&
          current.lifecycleStatus !== 'REGISTRATION_OPEN'
        ) {
          return { status: 'lifecycle-conflict' };
        }
        if (changes.capacity !== undefined && changes.capacity < current.registered) {
          return { status: 'capacity-conflict' };
        }

        const values: Partial<typeof events.$inferInsert> = {};
        if (changes.name !== undefined) values.name = changes.name;
        if (changes.city !== undefined) values.city = changes.city;
        if (changes.state !== undefined) values.state = changes.state;
        if (changes.date !== undefined) values.date = changes.date;
        if (changes.capacity !== undefined) values.capacity = changes.capacity;
        if (changes.format !== undefined) values.format = changes.format;
        if (Object.keys(values).length === 0) return { status: 'failure' };

        const changed =
          (changes.name !== undefined && changes.name !== current.name) ||
          (changes.city !== undefined && changes.city !== current.city) ||
          (changes.state !== undefined && changes.state !== current.state) ||
          (changes.date !== undefined && changes.date !== current.date) ||
          (changes.capacity !== undefined && changes.capacity !== current.capacity) ||
          (changes.format !== undefined && changes.format !== current.format);
        const updatedRows = await tx
          .update(events)
          .set(changed ? { ...values, updatedAt: sql`CURRENT_TIMESTAMP` } : values)
          .where(and(eq(events.id, eventId), eq(events.organizerId, organizerId)))
          .returning();
        const updated = updatedRows[0];
        if (updated === undefined) return { status: 'not-found' };
        const freshRows = await tx.select().from(events).where(eq(events.id, eventId)).limit(1);
        const fresh = freshRows[0];
        if (fresh === undefined) throw new Error('Event disappeared after update.');
        const event = toEvent(fresh);
        promotionCount = event.registered - current.registered;
        evaluatePromotion = changes.capacity !== undefined || changes.date !== undefined;
        return { status: 'updated', event };
      });
      if (result.status === 'updated' && evaluatePromotion) {
        log('info', {
          operation: 'waitlist.evaluatePromotion',
          trigger: 'event.update',
          promotedCount: promotionCount ?? 0,
          eventId: id,
        }, 'Waitlist promotion evaluation committed');
        if ((promotionCount ?? 0) > 0) {
          log('info', {
            operation: 'waitlist.promote',
            trigger: 'event.update',
            promotedCount: promotionCount,
            eventId: id,
          }, 'Waitlist participants promoted');
        }
      }
      return result;
    } catch (error) {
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
    }
  }

  private async deleteImpl(id: number, organizerId: string): Promise<DeleteEventResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const eventId = toDatabaseId(id);
        const lockedRows = await tx
          .select()
          .from(events)
          .where(eq(events.id, eventId))
          .for('update');
        const current = lockedRows[0];
        if (current === undefined) return 'not-found';
        if (current.organizerId !== organizerId) return 'forbidden';

        const registrations = await tx
          .select({ id: eventRegistrations.id })
          .from(eventRegistrations)
          .where(eq(eventRegistrations.eventId, eventId))
          .limit(1);
        if (registrations.length > 0) return 'has-registrations';

        const deleted = await tx
          .delete(events)
          .where(and(eq(events.id, eventId), eq(events.organizerId, organizerId)))
          .returning({ id: events.id });
        return deleted.length === 0 ? 'not-found' : 'deleted';
      });
    } catch (error) {
      if (
        errorCode(error) === '23503' &&
        errorConstraint(error) === 'event_registrations_event_id_fkey'
      ) {
        logDatabaseError('delete', error, true);
        return 'has-registrations';
      }
      return logAndClassifyFailure('delete', error);
    }
  }
}

function toDatabaseId(id: number): bigint {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError('Event identifier must be a positive safe integer.');
  }
  return BigInt(id);
}

function toEvent(row: typeof events.$inferSelect): Event {
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError('Database event identifier is outside the API number range.');
  }
  if (
    !Number.isSafeInteger(row.capacity) ||
    !Number.isSafeInteger(row.registered) ||
    row.capacity <= 0 ||
    row.registered < 0 ||
    row.registered > row.capacity
  ) {
    throw new RangeError('Database event counts do not satisfy the application invariants.');
  }
  if (!isCalendarDate(row.date)) {
    throw new RangeError('Database event date is not a valid calendar date.');
  }
  if (!isEventFormat(row.format)) {
    throw new RangeError('Database event format is not supported.');
  }
  if (!isEventLifecycleStatus(row.lifecycleStatus)) {
    throw new RangeError('Database event lifecycle status is not supported.');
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
    organizerId: row.organizerId,
    lifecycleStatus: row.lifecycleStatus,
  };
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 0));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month ?? 1) - 1 &&
    date.getUTCDate() === day
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function errorCode(error: unknown): string | undefined {
  return findDatabaseError(error)?.code;
}

function errorConstraint(error: unknown): string | undefined {
  return findDatabaseError(error)?.constraint;
}

function isDatabaseError(error: unknown): error is DatabaseError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  );
}

function findDatabaseError(error: unknown, seen = new Set<object>()): DatabaseError | undefined {
  if (typeof error !== 'object' || error === null || seen.has(error)) return undefined;
  seen.add(error);
  if (isDatabaseError(error)) return error;
  return 'cause' in error ? findDatabaseError(error.cause, seen) : undefined;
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
      (code.startsWith('08') ||
        ['57P01', '57P02', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND'].includes(
          code,
        )))
  );
}

function logAndClassifyFailure(operation: string, error: unknown): RepositoryFailure {
  logDatabaseError(operation, error);
  return isUnavailable(error) ? 'unavailable' : 'failure';
}