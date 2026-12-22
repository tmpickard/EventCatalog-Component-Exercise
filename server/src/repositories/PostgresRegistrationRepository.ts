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
  JoinWaitlistResult,
  LeaveWaitlistResult,
  FindOrganizerWaitlistsResult,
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
  lifecycle_status: string;
}

interface RegistrationRow extends QueryResultRow {
  id: string;
  status: RegistrationStatus;
  registered_at: Date | string;
  cancelled_at: Date | string | null;
  attendance_status?: string | null;
}

interface SnapshotRow extends QueryResultRow {
  id: string;
  capacity: number;
  registered: number;
  status: RegistrationStatus | null;
  registered_at: Date | string | null;
  cancelled_at: Date | string | null;
  waitlist_position: number | string | null;
  waitlist_count: number | string;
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
  waitlist_position: number | string | null;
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

  joinWaitlist(eventId: number, userId: string): Promise<JoinWaitlistResult> {
    return observeDatabaseOperation('waitlist.join', () =>
      this.joinWaitlistImpl(eventId, userId),
    );
  }

  leaveWaitlist(eventId: number, userId: string): Promise<LeaveWaitlistResult> {
    return observeDatabaseOperation('waitlist.leave', () =>
      this.leaveWaitlistImpl(eventId, userId),
    );
  }

  findWaitlistCountsForOrganizer(
    organizerId: string,
  ): Promise<FindOrganizerWaitlistsResult> {
    return observeDatabaseOperation('waitlist.findOrganizerCounts', async () => {
      try {
        const result = await this.pool.query<{
          event_id: string;
          capacity: number;
          registered: number;
          waitlist_count: string;
        }>(
          `SELECT e.id::text AS event_id, e.capacity, e.registered,
                  COUNT(r.id)::text AS waitlist_count
           FROM events e
           LEFT JOIN event_registrations r
             ON r.event_id = e.id AND r.status = 'WAITLISTED'
           WHERE e.organizer_id = $1
           GROUP BY e.id ORDER BY e.id`,
          [organizerId],
        );
        return {
          status: 'ok',
          value: result.rows.map((row) => ({
            eventId: safeId(row.event_id),
            capacity: row.capacity,
            registeredCount: row.registered,
            waitlistCount: safeCount(row.waitlist_count),
          })),
        };
      } catch (error) {
        if (isDatabaseError(error) && error.code === '23505') {
          log('error', { operation: 'waitlist.integrityViolation', workflow: 'findOrganizerCounts' },
            'Waitlist integrity constraint was violated');
        }
        return { status: logWaitlistFailure('findOrganizerCounts', error) };
      }
    });
  }

  private async registerImpl(eventId: number, userId: string): Promise<RegistrationResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text, lifecycle_status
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
         WHERE event_id = $1 AND user_id = $2 AND status IN ('CONFIRMED', 'WAITLISTED')
         ORDER BY id DESC
         LIMIT 1`,
        [eventId, userId],
      );
      const activeRow = active.rows[0];
      if (activeRow !== undefined) {
        if (activeRow.status === 'WAITLISTED') {
          await client.query('COMMIT');
          return { status: 'queue-ahead' };
        }
        const value = await this.loadSnapshot(client, eventId, userId);
        await client.query('COMMIT');
        return { status: 'already-confirmed', value };
      }

      if (eventRow.lifecycle_status !== 'REGISTRATION_OPEN') {
        await client.query('COMMIT');
        return { status: 'closed' };
      }

      const closed = await client.query<{ closed: boolean }>(
        'SELECT event_date < CURRENT_DATE AS closed FROM events WHERE id = $1',
        [eventId],
      );
      if (closed.rows[0]?.closed === true) {
        await client.query('COMMIT');
        return { status: 'closed' };
      }
      const waiting = await client.query(
        `SELECT 1 FROM event_registrations
         WHERE event_id = $1 AND status = 'WAITLISTED' LIMIT 1`,
        [eventId],
      );
      if (waiting.rowCount !== 0) {
        await client.query('COMMIT');
        return { status: 'queue-ahead' };
      }
      if (eventRow.registered >= eventRow.capacity) {
        await client.query('COMMIT');
        return { status: 'capacity-reached' };
      }

      const inserted = await client.query<RegistrationRow>(
        `INSERT INTO event_registrations (event_id, user_id, registered_at, status)
         VALUES ($1, $2, clock_timestamp(), 'CONFIRMED')
         RETURNING id::text, status, registered_at, cancelled_at`,
        [eventId, userId],
      );
      const registration = inserted.rows[0];
      if (registration === undefined) {
        throw new Error('Registration insert did not return a row.');
      }

      const updatedEvent = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text, lifecycle_status
         FROM events WHERE id = $1`,
        [eventId],
      );
      const currentEvent = updatedEvent.rows[0];
      if (currentEvent === undefined) {
        throw new Error('Event disappeared during registration.');
      }
      const value = await this.loadSnapshot(client, eventId, userId);
      await client.query('COMMIT');
      return { status: 'created', value };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'create');
      if (isCapacityError(error)) {
        return { status: 'capacity-reached' };
      }
      if (isDatabaseError(error) && error.code === '23505' &&
        error.constraint === 'event_registrations_one_active_per_user_event_uq') {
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
        `SELECT id::text, capacity, registered, event_date::text, lifecycle_status
         FROM events WHERE id = $1 FOR UPDATE`,
        [eventId],
      );
      if (event.rows[0] === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }

      const active = await client.query<RegistrationRow>(
        `SELECT r.id::text, r.status, r.registered_at, r.cancelled_at,
                a.attendance_status
         FROM event_registrations r
         LEFT JOIN registration_attendance a ON a.registration_id = r.id
         WHERE r.event_id = $1 AND r.user_id = $2 AND r.status = 'CONFIRMED'
         ORDER BY r.id DESC LIMIT 1`,
        [eventId, userId],
      );
      const registration = active.rows[0];
      if (registration?.attendance_status === 'CHECKED_IN') {
        const value = await this.loadSnapshot(client, eventId, userId);
        await client.query('COMMIT');
        return { status: 'attendance-verified', value };
      }
      if (registration === undefined) {
        const value = await this.loadSnapshot(client, eventId, userId);
        await client.query('COMMIT');
        log('info', {
          operation: 'registration.cancel',
          result: 'already-cancelled',
          eventId,
        }, 'Repeated registration cancellation made no change');
        return { status: 'already-cancelled', value };
      }

      const cancelled = await client.query<RegistrationRow>(
        `UPDATE event_registrations
         SET status = 'CANCELLED', cancelled_at = clock_timestamp()
         WHERE id = $1
         RETURNING id::text, status, registered_at, cancelled_at`,
        [registration.id],
      );
      const cancelledRow = cancelled.rows[0];
      if (cancelledRow === undefined) {
        throw new Error('Registration disappeared during cancellation.');
      }
      const promoted = await client.query<{ promoted: number }>(
        'SELECT promote_waitlisted_participants($1) AS promoted',
        [eventId],
      );
      const updatedEvent = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text
         FROM events WHERE id = $1`,
        [eventId],
      );
      const currentEvent = updatedEvent.rows[0];
      if (currentEvent === undefined) {
        throw new Error('Event disappeared during cancellation.');
      }
      const value = await this.loadSnapshot(client, eventId, userId);
      await client.query('COMMIT');
      const promotedCount = Number(promoted.rows[0]?.promoted ?? 0);
      log('info', {
        operation: 'waitlist.evaluatePromotion',
        trigger: 'registration.cancel',
        promotedCount,
        eventId,
      }, 'Waitlist promotion evaluation committed');
      if (promotedCount > 0) {
        log('info', {
          operation: 'waitlist.promote',
          trigger: 'registration.cancel',
          promotedCount,
          eventId,
        }, 'Waitlist participants promoted');
      }
      return { status: 'cancelled', value };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'promotion');
      return { status: logWaitlistFailure('promotion', error) };
    } finally {
      client?.release();
    }
  }

  private async joinWaitlistImpl(eventId: number, userId: string): Promise<JoinWaitlistResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = await client.query<EventRow>(
        `SELECT id::text, capacity, registered, event_date::text, lifecycle_status
         FROM events WHERE id = $1 FOR UPDATE`,
        [eventId],
      );
      const eventRow = event.rows[0];
      if (eventRow === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }

      const current = await client.query<RegistrationRow>(
        `SELECT id::text, status, registered_at, cancelled_at
         FROM event_registrations
         WHERE event_id = $1 AND user_id = $2
           AND status IN ('CONFIRMED', 'WAITLISTED')
         LIMIT 1`,
        [eventId, userId],
      );
      const currentRow = current.rows[0];
      if (currentRow?.status === 'CONFIRMED') {
        await client.query('COMMIT');
        log('info', { operation: 'waitlist.join', result: 'already-confirmed', eventId },
          'Waitlist join rejected for an already-confirmed participant');
        return { status: 'already-confirmed' };
      }
      if (currentRow?.status === 'WAITLISTED') {
        const value = await this.loadSnapshot(client, eventId, userId);
        await client.query('COMMIT');
        log('info', { operation: 'waitlist.join', result: 'already-waitlisted', eventId },
          'Existing waitlist membership returned');
        return { status: 'already-waitlisted', value };
      }

      if (eventRow.lifecycle_status !== 'REGISTRATION_OPEN') {
        await client.query('COMMIT');
        return { status: 'closed' };
      }

      const closed = await client.query<{ closed: boolean }>(
        'SELECT event_date < CURRENT_DATE AS closed FROM events WHERE id = $1',
        [eventId],
      );
      if (closed.rows[0]?.closed === true) {
        await client.query('COMMIT');
        log('info', { operation: 'waitlist.join', result: 'closed', eventId },
          'Waitlist join rejected for a closed event');
        return { status: 'closed' };
      }
      if (eventRow.registered < eventRow.capacity) {
        await client.query('COMMIT');
        log('info', { operation: 'waitlist.join', result: 'capacity-available', eventId },
          'Waitlist join rejected because capacity remains');
        return { status: 'capacity-available' };
      }

      await client.query(
        `INSERT INTO event_registrations (event_id, user_id, registered_at, status)
         VALUES ($1, $2, clock_timestamp(), 'WAITLISTED')`,
        [eventId, userId],
      );
      const value = await this.loadSnapshot(client, eventId, userId);
      await client.query('COMMIT');
      log('info', { operation: 'waitlist.join', result: 'joined', eventId }, 'Waitlist membership committed');
      return { status: 'joined', value };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'waitlist-join');
      return { status: logWaitlistFailure('join', error) };
    } finally {
      client?.release();
    }
  }

  private async leaveWaitlistImpl(eventId: number, userId: string): Promise<LeaveWaitlistResult> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = await client.query(
        'SELECT id FROM events WHERE id = $1 FOR UPDATE',
        [eventId],
      );
      if (event.rows[0] === undefined) {
        await client.query('COMMIT');
        return { status: 'not-found' };
      }
      const current = await client.query<RegistrationRow>(
        `SELECT id::text, status, registered_at, cancelled_at
         FROM event_registrations
         WHERE event_id = $1 AND user_id = $2
           AND status IN ('CONFIRMED', 'WAITLISTED')
         LIMIT 1`,
        [eventId, userId],
      );
      const row = current.rows[0];
      if (row?.status === 'CONFIRMED') {
        await client.query('COMMIT');
        log('info', { operation: 'waitlist.leave', result: 'already-confirmed', eventId },
          'Waitlist leave rejected for a confirmed participant');
        return { status: 'already-confirmed' };
      }
      if (row?.status === 'WAITLISTED') {
        await client.query(
          `UPDATE event_registrations
           SET status = 'CANCELLED', cancelled_at = clock_timestamp()
           WHERE id = $1`,
          [row.id],
        );
        const value = await this.loadSnapshot(client, eventId, userId);
        await client.query('COMMIT');
        log('info', { operation: 'waitlist.leave', result: 'left', eventId }, 'Waitlist membership cancelled');
        return { status: 'left', value };
      }
      const value = await this.loadSnapshot(client, eventId, userId);
      await client.query('COMMIT');
      log('info', { operation: 'waitlist.leave', result: 'already-left', eventId },
        'Repeated waitlist cancellation made no change');
      return { status: 'already-left', value };
    } catch (error) {
      if (client !== undefined) await rollback(client, 'waitlist-leave');
      return { status: logWaitlistFailure('leave', error) };
    } finally {
      client?.release();
    }
  }

  private async loadSnapshot(
    client: PoolClient,
    eventId: number,
    userId: string,
  ): Promise<RegistrationSnapshot> {
    const result = await client.query<SnapshotRow>(
      `SELECT e.id::text, e.capacity, e.registered,
              r.status, r.registered_at, r.cancelled_at,
              q.position AS waitlist_position,
              (SELECT COUNT(*) FROM event_registrations
               WHERE event_id = e.id AND status = 'WAITLISTED') AS waitlist_count
       FROM events e
       LEFT JOIN LATERAL (
         SELECT id, status, registered_at, cancelled_at
         FROM event_registrations
         WHERE event_id = e.id AND user_id = $2
         ORDER BY id DESC
         LIMIT 1
       ) r ON TRUE
       LEFT JOIN LATERAL (
         SELECT position FROM (
           SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS position
           FROM event_registrations
           WHERE event_id = e.id AND status = 'WAITLISTED'
         ) queued WHERE queued.id = r.id
       ) q ON TRUE
       WHERE e.id = $1`,
      [eventId, userId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error('Event disappeared while reading registration state.');
    return toSnapshot(row);
  }

  private async findForUserImpl(
    eventId: number,
    userId: string,
  ): Promise<FindRegistrationResult> {
    try {
      const result = await this.pool.query<SnapshotRow>(
        `SELECT e.id::text, e.capacity, e.registered,
                r.status, r.registered_at, r.cancelled_at,
                q.position AS waitlist_position,
                (SELECT COUNT(*) FROM event_registrations
                 WHERE event_id = e.id AND status = 'WAITLISTED') AS waitlist_count
         FROM events e
         LEFT JOIN LATERAL (
           SELECT id, status, registered_at, cancelled_at
           FROM event_registrations
           WHERE event_id = e.id AND user_id = $2
           ORDER BY id DESC
           LIMIT 1
         ) r ON TRUE
         LEFT JOIN LATERAL (
           SELECT position FROM (
             SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS position
             FROM event_registrations
             WHERE event_id = e.id AND status = 'WAITLISTED'
           ) queued WHERE queued.id = r.id
         ) q ON TRUE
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
        `WITH waitlist_positions AS (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY id) AS position
           FROM event_registrations
           WHERE status = 'WAITLISTED'
         )
         SELECT r.id::text, r.event_id::text, e.name AS event_name,
                e.event_date::text AS event_date, e.format AS event_format,
                r.status, r.registered_at, r.cancelled_at,
                wp.position AS waitlist_position
         FROM event_registrations r
         JOIN events e ON e.id = r.event_id
         LEFT JOIN waitlist_positions wp ON wp.id = r.id
         WHERE r.user_id = $1
         ORDER BY r.id DESC`,
        [userId],
      );
      return { status: 'ok', value: result.rows.map(toParticipantRegistration) };
    } catch (error) {
      return { status: logRegistrationFailure('findByUser', error) };
    }
  }
}

function toSnapshot(row: SnapshotRow): RegistrationSnapshot {
  const capacity = Number(row.capacity);
  const registeredCount = Number(row.registered);
  const waitlistPosition =
    row.waitlist_position == null ? null : safeCount(row.waitlist_position);
  const waitlistCount = safeCount(row.waitlist_count);
  if (waitlistPosition !== null && waitlistPosition > waitlistCount) {
    throw new RangeError('Database waitlist position exceeds the active queue size.');
  }
  if (
    (row.status === 'WAITLISTED' && (waitlistPosition === null || waitlistPosition < 1)) ||
    (row.status !== 'WAITLISTED' && waitlistPosition !== null)
  ) {
    throw new RangeError('Database registration status and waitlist position are inconsistent.');
  }
  return {
    eventId: safeId(row.id),
    registrationStatus: row.status,
    registeredAt: row.registered_at == null ? null : toIsoString(row.registered_at),
    cancelledAt: row.cancelled_at == null ? null : toIsoString(row.cancelled_at),
    capacity,
    registeredCount,
    availableSpots: Math.max(0, capacity - registeredCount),
    waitlistPosition,
    waitlistCount,
  };
}

function toParticipantRegistration(row: ParticipantRegistrationRow): ParticipantRegistration {
  const waitlistPosition =
    row.waitlist_position == null ? null : safeCount(row.waitlist_position);
  if (
    (row.status === 'WAITLISTED' && (waitlistPosition === null || waitlistPosition < 1)) ||
    (row.status !== 'WAITLISTED' && waitlistPosition !== null)
  ) {
    throw new RangeError('Database registration history and waitlist position are inconsistent.');
  }
  return {
    id: safeId(row.id),
    eventId: safeId(row.event_id),
    eventName: row.event_name,
    eventDate: row.event_date,
    eventFormat: row.event_format,
    registrationStatus: row.status,
    registeredAt: toIsoString(row.registered_at),
    cancelledAt: row.cancelled_at == null ? null : toIsoString(row.cancelled_at),
    waitlistPosition,
  };
}

function safeId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError('Database registration identifier is outside the API number range.');
  }
  return id;
}

function safeCount(value: number | string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('Database waitlist count is outside the API number range.');
  }
  return count;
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

function logWaitlistFailure(operation: string, error: unknown): RegistrationFailure {
  const code = isDatabaseError(error) ? error.code : undefined;
  const constraint = isDatabaseError(error) ? error.constraint : undefined;
  const promotion = operation === 'promotion';
  const integrityViolation = code === '23505' || code === '23514';
  log('error', {
    operation: integrityViolation
      ? 'waitlist.integrityViolation'
      : promotion
        ? 'waitlist.promotionFailed'
        : 'waitlist.transactionFailed',
    workflow: operation,
    errorCode: isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
    ...(code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? { databaseCode: code } : {}),
    ...(constraint !== undefined && /^[a-z0-9_]+$/.test(constraint) ? { constraint } : {}),
  }, integrityViolation
    ? 'Waitlist integrity constraint was violated'
    : promotion
      ? 'Waitlist promotion transaction failed'
      : 'Waitlist transaction failed');
  return isUnavailable(error) ? 'unavailable' : 'failure';
}

async function rollback(client: PoolClient, operation: string): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch (error) {
    log('error', {
      operation: operation === 'promotion'
        ? 'waitlist.promotionFailed'
        : operation.startsWith('waitlist-')
          ? 'waitlist.transactionFailed'
          : 'registration.transactionFailed',
      workflow: operation,
      phase: 'rollback',
      errorCode: isUnavailable(error) ? 'DATABASE_UNAVAILABLE' : 'DATABASE_OPERATION_FAILED',
    }, 'Registration transaction rollback failed');
  }
}