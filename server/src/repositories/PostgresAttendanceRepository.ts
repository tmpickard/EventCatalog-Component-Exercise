import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { getRequestId } from '../observability/requestContext.js';
import { log } from '../observability/logger.js';
import { logDatabaseError } from './databaseErrors.js';

export type LifecycleStatus =
  | 'DRAFT'
  | 'REGISTRATION_OPEN'
  | 'REGISTRATION_CLOSED'
  | 'CHECK_IN_OPEN'
  | 'CHECK_IN_CLOSED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

export type AttendanceStatus = 'NOT_CHECKED_IN' | 'CHECKED_IN' | 'NO_SHOW' | 'EXCUSED';
export type AttendanceResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'conflict'; reason: 'deadline' | 'lifecycle' | 'premature' | 'ineligible' | 'transition' }
  | { status: 'unavailable' | 'failure' };

export interface AttendanceRosterEntry {
  registrationId: number;
  participantId: string;
  participantName: string;
  registrationStatus: string;
  attendanceStatus: AttendanceStatus;
  attendancePeriod: 'INITIAL' | 'REPLACEMENT';
  checkInDeadline: string;
  checkedInAt: string | null;
}

export interface AttendanceSummary {
  eventId: number;
  lifecycleStatus: LifecycleStatus;
  capacity: number;
  confirmedParticipants: number;
  checkedInParticipants: number;
  noShowParticipants: number;
  awaitingCheckIn: number;
  availableSpots: number;
  initialFinalized: boolean;
  replacementFinalized: boolean;
  participants: AttendanceRosterEntry[];
}

interface EventRow extends QueryResultRow {
  id: string;
  organizer_id: string;
  lifecycle_status: LifecycleStatus;
  event_date: string;
  capacity: number;
  registered: number;
  initial_check_in_finalized_at: Date | null;
  replacement_check_in_finalized_at: Date | null;
}

interface AttendanceRow extends QueryResultRow {
  id: string;
  event_id: string;
  user_id: string;
  display_name: string;
  registration_status: string;
  attendance_status: AttendanceStatus;
  attendance_period: 'INITIAL' | 'REPLACEMENT';
  check_in_deadline: Date | null;
  checked_in_at: Date | null;
  promoted_at: Date | null;
}

const eventSelect = `
  SELECT id::text, organizer_id::text, lifecycle_status, event_date::text,
         capacity, registered, initial_check_in_finalized_at,
         replacement_check_in_finalized_at
  FROM events WHERE id = $1 FOR UPDATE`;

function safeId(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error('Invalid database identifier.');
  return parsed;
}

function utcTime(eventDate: string, time: string): Date {
  return new Date(`${eventDate}T${time}.000Z`);
}

function classify(operation: string, error: unknown): 'unavailable' | 'failure' {
  logDatabaseError(`attendance.${operation}`, error);
  const code = typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string' ? error.code : undefined;
  return code !== undefined && (
    code.startsWith('08') ||
    ['57P01', '57P02', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET',
      'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND'].includes(code)
  ) ? 'unavailable' : 'failure';
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch (error) {
    logDatabaseError('attendance.rollbackFailed', error);
  }
}

export class PostgresAttendanceRepository {
  constructor(
    private readonly pool: Pool,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async roster(eventId: number, actorId: string): Promise<AttendanceResult<AttendanceSummary>> {
    try {
      const eventResult = await this.pool.query<EventRow>(
        `SELECT id::text, organizer_id::text, lifecycle_status, event_date::text,
                capacity, registered, initial_check_in_finalized_at,
                replacement_check_in_finalized_at
         FROM events WHERE id = $1`,
        [eventId],
      );
      const event = eventResult.rows[0];
      if (event === undefined) return { status: 'not-found' };
      if (event.organizer_id !== actorId) return { status: 'forbidden' };

      const roster = await this.pool.query<AttendanceRow>(
        `SELECT r.id::text, r.event_id::text, r.user_id::text, u.display_name,
                r.status AS registration_status,
                COALESCE(a.attendance_status, 'NOT_CHECKED_IN') AS attendance_status,
                COALESCE(a.attendance_period, 'INITIAL') AS attendance_period,
                COALESCE(a.check_in_deadline,
                  ((e.event_date + TIME '10:00:00') AT TIME ZONE 'UTC')) AS check_in_deadline,
                a.checked_in_at, r.promoted_at
         FROM event_registrations r
         JOIN events e ON e.id = r.event_id
         JOIN users u ON u.id = r.user_id
         LEFT JOIN registration_attendance a ON a.registration_id = r.id
         WHERE r.event_id = $1 AND r.status IN ('CONFIRMED', 'CANCELLED')
         ORDER BY r.id`,
        [eventId],
      );
      const participants = roster.rows.map((row) => ({
        registrationId: safeId(row.id),
        participantId: row.user_id,
        participantName: row.display_name,
        registrationStatus: row.registration_status,
        attendanceStatus: row.attendance_status,
        attendancePeriod: row.attendance_period,
        checkInDeadline: row.check_in_deadline?.toISOString() ?? '',
        checkedInAt: row.checked_in_at?.toISOString() ?? null,
      }));
      const checkedInParticipants = participants.filter((person) =>
        person.attendanceStatus === 'CHECKED_IN').length;
      const noShowParticipants = participants.filter((person) =>
        person.attendanceStatus === 'NO_SHOW').length;
      return {
        status: 'ok',
        value: {
          eventId,
          lifecycleStatus: event.lifecycle_status,
          capacity: event.capacity,
          confirmedParticipants: event.registered,
          checkedInParticipants,
          noShowParticipants,
          awaitingCheckIn: participants.filter((person) =>
            person.registrationStatus === 'CONFIRMED' &&
            person.attendanceStatus === 'NOT_CHECKED_IN').length,
          availableSpots: event.capacity - event.registered,
          initialFinalized: event.initial_check_in_finalized_at !== null,
          replacementFinalized: event.replacement_check_in_finalized_at !== null,
          participants,
        },
      };
    } catch (error) {
      return { status: classify('rosterFailed', error) };
    }
  }

  async personal(eventId: number, userId: string): Promise<AttendanceResult<{
    eventId: number;
    registrationId: number;
    registrationStatus: string;
    attendanceStatus: AttendanceStatus;
    attendancePeriod: 'INITIAL' | 'REPLACEMENT';
    checkInDeadline: string;
    checkedInAt: string | null;
  } | null>> {
    try {
      const result = await this.pool.query<AttendanceRow>(
        `SELECT r.id::text, r.event_id::text, r.user_id::text, u.display_name,
                r.status AS registration_status,
                COALESCE(a.attendance_status, 'NOT_CHECKED_IN') AS attendance_status,
                COALESCE(a.attendance_period, 'INITIAL') AS attendance_period,
                a.check_in_deadline,
                a.checked_in_at, r.promoted_at
         FROM event_registrations r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN registration_attendance a ON a.registration_id = r.id
         WHERE r.event_id = $1 AND r.user_id = $2
         ORDER BY r.id DESC LIMIT 1`,
        [eventId, userId],
      );
      const row = result.rows[0];
      if (row === undefined) return { status: 'not-found' };
      if (row.check_in_deadline === null) {
        return {
          status: 'ok',
          value: {
            eventId,
            registrationId: safeId(row.id),
            registrationStatus: row.registration_status,
            attendanceStatus: 'NOT_CHECKED_IN',
            attendancePeriod: 'INITIAL',
            checkInDeadline: '',
            checkedInAt: null,
          },
        };
      }
      return {
        status: 'ok',
        value: {
          eventId,
          registrationId: safeId(row.id),
          registrationStatus: row.registration_status,
          attendanceStatus: row.attendance_status,
          attendancePeriod: row.attendance_period,
          checkInDeadline: row.check_in_deadline.toISOString(),
          checkedInAt: row.checked_in_at?.toISOString() ?? null,
        },
      };
    } catch (error) {
      return { status: classify('personalReadFailed', error) };
    }
  }

  async auditHistory(eventId: number, actorId: string): Promise<AttendanceResult<Array<{
    registrationId: number | null;
    entityType: 'EVENT' | 'ATTENDANCE';
    previousState: string | null;
    resultingState: string;
    actorId: string;
    operationAt: string;
    requestId: string | null;
  }>>> {
    try {
      const event = await this.pool.query<{ organizer_id: string }>(
        'SELECT organizer_id::text FROM events WHERE id = $1',
        [eventId],
      );
      if (event.rows[0] === undefined) return { status: 'not-found' };
      if (event.rows[0].organizer_id !== actorId) return { status: 'forbidden' };
      const result = await this.pool.query<{
        registration_id: string | null;
        entity_type: 'EVENT' | 'ATTENDANCE';
        previous_state: string | null;
        resulting_state: string;
        actor_id: string;
        operation_at: Date;
        request_id: string | null;
      }>(
        `SELECT registration_id::text, entity_type, previous_state, resulting_state,
                actor_id::text, operation_at, request_id
         FROM event_audit_history
         WHERE event_id = $1 ORDER BY operation_at, id`,
        [eventId],
      );
      return {
        status: 'ok',
        value: result.rows.map((row) => ({
          registrationId: row.registration_id === null ? null : safeId(row.registration_id),
          entityType: row.entity_type,
          previousState: row.previous_state,
          resultingState: row.resulting_state,
          actorId: row.actor_id,
          operationAt: row.operation_at.toISOString(),
          requestId: row.request_id,
        })),
      };
    } catch (error) {
      return { status: classify('auditReadFailed', error) };
    }
  }

  async checkIn(
    eventId: number,
    registrationId: number,
    actorId: string,
  ): Promise<AttendanceResult<{
    eventId: number;
    registrationId: number;
    registrationStatus: string;
    attendanceStatus: 'CHECKED_IN';
    checkedInAt: string;
  }>> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = (await client.query<EventRow>(eventSelect, [eventId])).rows[0];
      if (event === undefined) {
        await client.query('ROLLBACK');
        return { status: 'not-found' };
      }
      if (event.organizer_id !== actorId) {
        await client.query('ROLLBACK');
        return { status: 'forbidden' };
      }
      const result = await client.query<AttendanceRow>(
        `SELECT r.id::text, r.event_id::text, r.user_id::text, u.display_name,
                r.status AS registration_status, a.attendance_status,
                a.attendance_period, a.check_in_deadline, a.checked_in_at, r.promoted_at
         FROM event_registrations r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN registration_attendance a ON a.registration_id = r.id
         WHERE r.event_id = $1 AND r.id = $2
         FOR UPDATE OF r`,
        [eventId, registrationId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        await client.query('ROLLBACK');
        return { status: 'not-found' };
      }
      if (row.registration_status !== 'CONFIRMED' || row.attendance_status === 'NO_SHOW') {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'ineligible' };
      }
      if (row.attendance_status === 'CHECKED_IN') {
        await client.query('COMMIT');
        log('info', {
          operation: 'attendance.checkIn',
          eventId,
          registrationId,
          outcome: 'already-checked-in',
          evaluatedAt: this.clock().toISOString(),
          applicableDeadline: row.check_in_deadline?.toISOString(),
        }, 'Repeated participant check-in returned the committed result');
        return {
          status: 'ok',
          value: {
            eventId,
            registrationId,
            registrationStatus: row.registration_status,
            attendanceStatus: 'CHECKED_IN',
            checkedInAt: row.checked_in_at!.toISOString(),
          },
        };
      }
      if (event.lifecycle_status !== 'CHECK_IN_OPEN') {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'lifecycle' };
      }
      if (row.attendance_status !== 'NOT_CHECKED_IN' || row.check_in_deadline === null) {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'ineligible' };
      }

      const now = this.clock();
      const opening = utcTime(event.event_date, row.promoted_at === null ? '09:00:00' : '10:05:00');
      if (now < opening || now >= row.check_in_deadline) {
        const expired = now >= row.check_in_deadline;
        log('warn', {
          operation: expired ? 'attendance.deadlineExpired' : 'attendance.checkIn',
          eventId,
          registrationId,
          evaluatedAt: now.toISOString(),
          applicableDeadline: row.check_in_deadline.toISOString(),
          applicableOpening: opening.toISOString(),
          outcome: expired ? 'deadline-expired' : 'too-early',
        }, 'Check-in rejected outside the participant window');
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'deadline' };
      }
      const updated = await client.query<{ checked_in_at: Date }>(
        `UPDATE registration_attendance
         SET attendance_status = 'CHECKED_IN', checked_in_at = $2,
             checked_in_by = $3, updated_at = $2
         WHERE registration_id = $1 AND attendance_status = 'NOT_CHECKED_IN'
         RETURNING checked_in_at`,
        [registrationId, now, actorId],
      );
      if (updated.rows[0] === undefined) {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'ineligible' };
      }
      await this.audit(client, eventId, registrationId, 'ATTENDANCE', 'NOT_CHECKED_IN', 'CHECKED_IN', actorId, now);
      await client.query('COMMIT');
      log('info', {
        operation: 'attendance.checkIn',
        eventId,
        registrationId,
        outcome: 'checked-in',
        evaluatedAt: now.toISOString(),
        applicableDeadline: row.check_in_deadline.toISOString(),
      }, 'Participant attendance verification committed');
      return {
        status: 'ok',
        value: {
          eventId,
          registrationId,
          registrationStatus: row.registration_status,
          attendanceStatus: 'CHECKED_IN',
          checkedInAt: now.toISOString(),
        },
      };
    } catch (error) {
      if (client !== undefined) await rollback(client);
      return { status: classify('checkInFailed', error) };
    } finally {
      client?.release();
    }
  }

  async finalize(
    eventId: number,
    actorId: string,
  ): Promise<AttendanceResult<{
    eventId: number;
    phase: 'INITIAL' | 'REPLACEMENT';
    processedNoShows: number;
    promotedParticipants: number;
    checkedInParticipants: number;
    awaitingReplacementCheckIn: number;
    availableSpots: number;
  }>> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = (await client.query<EventRow>(eventSelect, [eventId])).rows[0];
      if (event === undefined) {
        await client.query('ROLLBACK');
        return { status: 'not-found' };
      }
      if (event.organizer_id !== actorId) {
        await client.query('ROLLBACK');
        return { status: 'forbidden' };
      }
      if (event.lifecycle_status !== 'CHECK_IN_OPEN') {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'lifecycle' };
      }

      const now = this.clock();
      let phase: 'INITIAL' | 'REPLACEMENT';
      let processedNoShows = 0;
      let promotedParticipants = 0;
      if (event.initial_check_in_finalized_at === null) {
        phase = 'INITIAL';
        if (now < utcTime(event.event_date, '10:00:00')) {
          await client.query('ROLLBACK');
          return { status: 'conflict', reason: 'premature' };
        }
        const absent = await client.query<{ registration_id: string }>(
          `SELECT a.registration_id::text
           FROM registration_attendance a
           JOIN event_registrations r ON r.id = a.registration_id
           WHERE r.event_id = $1 AND r.status = 'CONFIRMED'
             AND a.attendance_period = 'INITIAL'
             AND a.attendance_status = 'NOT_CHECKED_IN'
           FOR UPDATE OF a, r`,
          [eventId],
        );
        for (const row of absent.rows) {
          const registrationId = safeId(row.registration_id);
          await client.query(
            `UPDATE registration_attendance
             SET attendance_status = 'NO_SHOW', updated_at = $2
             WHERE registration_id = $1 AND attendance_status = 'NOT_CHECKED_IN'`,
            [registrationId, now],
          );
          await client.query(
            `UPDATE event_registrations
             SET status = 'CANCELLED', cancelled_at = $2
             WHERE id = $1 AND status = 'CONFIRMED'`,
            [registrationId, now],
          );
          await this.audit(client, eventId, registrationId, 'ATTENDANCE', 'NOT_CHECKED_IN', 'NO_SHOW', actorId, now);
        }
        processedNoShows = absent.rowCount ?? 0;
        const promotionCandidates = await client.query<{ id: string }>(
          `SELECT r.id::text AS id
           FROM event_registrations r
           JOIN events e ON e.id = r.event_id
           WHERE r.event_id = $1 AND r.status = 'WAITLISTED'
           ORDER BY r.id
           LIMIT (SELECT GREATEST(capacity - registered, 0) FROM events WHERE id = $1)
           FOR UPDATE OF r`,
          [eventId],
        );
        const promotion = await client.query<{ promoted: number }>(
          'SELECT promote_waitlisted_for_replacement($1) AS promoted',
          [eventId],
        );
        promotedParticipants = Number(promotion.rows[0]?.promoted ?? 0);
        for (const candidate of promotionCandidates.rows) {
          await this.audit(
            client,
            eventId,
            safeId(candidate.id),
            'ATTENDANCE',
            null,
            'NOT_CHECKED_IN',
            actorId,
            now,
          );
        }
        await client.query(
          'UPDATE events SET initial_check_in_finalized_at = $2 WHERE id = $1',
          [eventId, now],
        );
      } else {
        if (
          event.replacement_check_in_finalized_at === null &&
          now < utcTime(event.event_date, '10:15:00')
        ) {
          await client.query('COMMIT');
          const summary = await this.counts(client, eventId);
          return {
            status: 'ok',
            value: { eventId, phase: 'INITIAL', processedNoShows: 0, promotedParticipants: 0, ...summary },
          };
        }
        phase = 'REPLACEMENT';
        if (event.replacement_check_in_finalized_at !== null) {
          await client.query('COMMIT');
          const summary = await this.counts(client, eventId);
          return { status: 'ok', value: { eventId, phase, processedNoShows: 0, promotedParticipants: 0, ...summary } };
        }
        if (now < utcTime(event.event_date, '10:15:00')) {
          await client.query('ROLLBACK');
          return { status: 'conflict', reason: 'premature' };
        }
        const absent = await client.query<{ registration_id: string }>(
          `SELECT a.registration_id::text
           FROM registration_attendance a
           JOIN event_registrations r ON r.id = a.registration_id
           WHERE r.event_id = $1 AND r.status = 'CONFIRMED'
             AND a.attendance_period = 'REPLACEMENT'
             AND a.attendance_status = 'NOT_CHECKED_IN'
           FOR UPDATE OF a, r`,
          [eventId],
        );
        for (const row of absent.rows) {
          const registrationId = safeId(row.registration_id);
          await client.query(
            `UPDATE registration_attendance SET attendance_status = 'NO_SHOW', updated_at = $2
             WHERE registration_id = $1 AND attendance_status = 'NOT_CHECKED_IN'`,
            [registrationId, now],
          );
          await client.query(
            `UPDATE event_registrations SET status = 'CANCELLED', cancelled_at = $2
             WHERE id = $1 AND status = 'CONFIRMED'`,
            [registrationId, now],
          );
          await this.audit(client, eventId, registrationId, 'ATTENDANCE', 'NOT_CHECKED_IN', 'NO_SHOW', actorId, now);
        }
        processedNoShows = absent.rowCount ?? 0;
        await client.query(
          'UPDATE events SET replacement_check_in_finalized_at = $2 WHERE id = $1',
          [eventId, now],
        );
      }
      const counts = await this.counts(client, eventId);
      await client.query('COMMIT');
      if (phase === 'INITIAL') {
        log('info', {
          operation: 'attendance.processNoShows',
          eventId,
          processedNoShows,
          outcome: 'committed',
          evaluatedAt: now.toISOString(),
        }, 'Initial no-show processing committed');
        if (promotedParticipants > 0) {
          log('info', {
            operation: 'attendance.promoteReplacement',
            eventId,
            promotedParticipants,
            outcome: 'committed',
            evaluatedAt: now.toISOString(),
          }, 'Replacement participants promoted');
        }
      } else {
        log('info', {
          operation: 'attendance.processNoShows',
          eventId,
          phase,
          processedNoShows,
          outcome: 'committed',
          evaluatedAt: now.toISOString(),
        }, 'Replacement no-show processing committed');
      }
      return { status: 'ok', value: { eventId, phase, processedNoShows, promotedParticipants, ...counts } };
    } catch (error) {
      if (client !== undefined) await rollback(client);
      return { status: classify('finalizationFailed', error) };
    } finally {
      client?.release();
    }
  }

  async transition(
    eventId: number,
    actorId: string,
    requested: LifecycleStatus,
  ): Promise<AttendanceResult<{ eventId: number; previousStatus: LifecycleStatus; status: LifecycleStatus }>> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const event = (await client.query<EventRow>(eventSelect, [eventId])).rows[0];
      if (event === undefined) {
        await client.query('ROLLBACK');
        return { status: 'not-found' };
      }
      if (event.organizer_id !== actorId) {
        await client.query('ROLLBACK');
        return { status: 'forbidden' };
      }
      const now = this.clock();
      const allowed: Record<LifecycleStatus, LifecycleStatus[]> = {
        DRAFT: ['REGISTRATION_OPEN', 'CANCELLED'],
        REGISTRATION_OPEN: ['REGISTRATION_CLOSED', 'CANCELLED'],
        REGISTRATION_CLOSED: ['CHECK_IN_OPEN', 'CANCELLED'],
        CHECK_IN_OPEN: ['CHECK_IN_CLOSED', 'CANCELLED'],
        CHECK_IN_CLOSED: ['IN_PROGRESS', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: [],
      };
      if (!allowed[event.lifecycle_status].includes(requested)) {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'transition' };
      }
      if (
        requested === 'CHECK_IN_OPEN' &&
        (now < utcTime(event.event_date, '09:00:00') || now >= utcTime(event.event_date, '10:00:00'))
      ) {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'premature' };
      }
      if (requested === 'CHECK_IN_CLOSED' && event.replacement_check_in_finalized_at === null) {
        await client.query('ROLLBACK');
        return { status: 'conflict', reason: 'premature' };
      }
      if (requested === 'IN_PROGRESS') {
        const ready = await client.query<{ ready: boolean }>(
          `SELECT
             COUNT(*) FILTER (WHERE a.attendance_status = 'NOT_CHECKED_IN') = 0
             AND COUNT(*) FILTER (WHERE a.attendance_status = 'CHECKED_IN') > 0 AS ready
           FROM event_registrations r
           JOIN registration_attendance a ON a.registration_id = r.id
           WHERE r.event_id = $1 AND r.status = 'CONFIRMED'`,
          [eventId],
        );
        if (!ready.rows[0]?.ready || now < utcTime(event.event_date, '10:15:00')) {
          await client.query('ROLLBACK');
          return { status: 'conflict', reason: 'premature' };
        }
      }
      await client.query(
        'UPDATE events SET lifecycle_status = $2, updated_at = $3 WHERE id = $1',
        [eventId, requested, now],
      );
      await this.audit(client, eventId, null, 'EVENT', event.lifecycle_status, requested, actorId, now);
      await client.query('COMMIT');
      return {
        status: 'ok',
        value: { eventId, previousStatus: event.lifecycle_status, status: requested },
      };
    } catch (error) {
      if (client !== undefined) await rollback(client);
      return { status: classify('transitionFailed', error) };
    } finally {
      client?.release();
    }
  }

  private async counts(client: PoolClient, eventId: number): Promise<{
    checkedInParticipants: number;
    awaitingReplacementCheckIn: number;
    availableSpots: number;
  }> {
    const result = await client.query<{
      checked_in: string;
      awaiting_replacement: string;
      available: number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE a.attendance_status = 'CHECKED_IN')::text AS checked_in,
         COUNT(*) FILTER (WHERE a.attendance_period = 'REPLACEMENT'
           AND a.attendance_status = 'NOT_CHECKED_IN'
           AND r.status = 'CONFIRMED')::text AS awaiting_replacement,
         e.capacity - e.registered AS available
       FROM events e
       LEFT JOIN event_registrations r ON r.event_id = e.id
       LEFT JOIN registration_attendance a ON a.registration_id = r.id
       WHERE e.id = $1
       GROUP BY e.id`,
      [eventId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error('Event disappeared during attendance finalization.');
    return {
      checkedInParticipants: Number(row.checked_in),
      awaitingReplacementCheckIn: Number(row.awaiting_replacement),
      availableSpots: row.available,
    };
  }

  private async audit(
    client: PoolClient,
    eventId: number,
    registrationId: number | null,
    entity: 'EVENT' | 'ATTENDANCE',
    previous: string | null,
    resulting: string,
    actorId: string,
    at: Date,
  ): Promise<void> {
    await client.query(
      `INSERT INTO event_audit_history
        (event_id, registration_id, entity_type, previous_state, resulting_state,
         actor_id, operation_at, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [eventId, registrationId, entity, previous, resulting, actorId, at, getRequestId() ?? null],
    );
  }
}
