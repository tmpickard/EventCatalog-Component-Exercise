import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../app.js';
import { PostgresAttendanceRepository } from '../repositories/PostgresAttendanceRepository.js';
import { PostgresEventRepository } from '../repositories/PostgresEventRepository.js';
import { createSessionService } from '../services/sessionService.js';

const databaseUrl = process.env.EVENTS_TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)('PostgreSQL attendance lifecycle', () => {
  let adminPool: Pool;
  let pool: Pool;
  let schemaName: string;

  beforeAll(async () => {
    if (databaseUrl === undefined) return;
    const parsedUrl = new URL(databaseUrl);
    if (!/_test(?:$|_)/i.test(decodeURIComponent(parsedUrl.pathname))) {
      throw new Error('EVENTS_TEST_DATABASE_URL must point to a disposable database with "_test" in its name.');
    }
    schemaName = `attendance_${process.pid}_${randomBytes(4).toString('hex')}`;
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schemaName}` });
    const schema = await readFile(
      fileURLToPath(new URL('../../../database/schema.sql', import.meta.url)),
      'utf8',
    );
    const migration = await readFile(
      fileURLToPath(new URL('../../../database/migrations/0006_event_lifecycle_attendance.sql', import.meta.url)),
      'utf8',
    );
    await pool.query(schema);
    await pool.query(migration);
  });

  afterAll(async () => {
    await pool?.end();
    if (schemaName !== undefined) await adminPool?.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await adminPool?.end();
  });

  it('rejects skipped lifecycle transitions without changing stored state', async () => {
    const organizerId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       VALUES ($1, 'lifecycle@example.test', 'Lifecycle Organizer', 'test-hash')`,
      [organizerId],
    );
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format, lifecycle_status)
       VALUES ($1, 'Lifecycle Test', 'Seattle', 'WA', '2099-12-19', 1, 'League', 'DRAFT')
       RETURNING id::text`,
      [organizerId],
    );
    const eventId = Number(inserted.rows[0]?.id);
    const repository = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T09:00:00.000Z'),
    );
    const sessions = createSessionService();
    const organizerCookie = `trainer_session=${(await sessions.createSession(organizerId)).id}`;
    const participantCookie = `trainer_session=${(await sessions.createSession(randomUUID())).id}`;
    const app = createApp(undefined, {
      sessionService: sessions,
      trustedOrigin: 'http://localhost:5173',
      attendanceRepository: repository,
    });

    expect((await request(app).get(`/api/events/${eventId}/attendance`)).status).toBe(401);
    expect((await request(app)
      .get(`/api/events/${eventId}/attendance`)
      .set('Cookie', participantCookie)).status).toBe(403);
    const rejectedTransition = await request(app)
      .patch(`/api/events/${eventId}/status`)
      .set('Cookie', organizerCookie)
      .set('Origin', 'http://localhost:5173')
      .send({ status: 'IN_PROGRESS' });
    expect(rejectedTransition.status).toBe(409);
    expect(await repository.transition(eventId, organizerId, 'IN_PROGRESS')).toEqual({
      status: 'conflict',
      reason: 'transition',
    });
    const unchanged = await pool.query<{ lifecycle_status: string }>(
      'SELECT lifecycle_status FROM events WHERE id = $1',
      [eventId],
    );
    expect(unchanged.rows[0]?.lifecycle_status).toBe('DRAFT');
    expect((await repository.transition(eventId, organizerId, 'REGISTRATION_OPEN')).status).toBe('ok');
    expect((await repository.transition(eventId, organizerId, 'REGISTRATION_CLOSED')).status).toBe('ok');
    const eventUpdates = new PostgresEventRepository(pool);
    expect(await eventUpdates.update(eventId, organizerId, { date: '2099-12-20' })).toEqual({
      status: 'lifecycle-conflict',
    });
  });

  it('serializes original no-show processing, FIFO replacement promotion, and replacement check-in', async () => {
    const organizerId = randomUUID();
    const originalParticipantId = randomUUID();
    const replacementParticipantId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       VALUES
         ($1, 'organizer-attendance@example.test', 'Organizer', 'test-hash'),
         ($2, 'original-attendance@example.test', 'Original Participant', 'test-hash'),
         ($3, 'replacement-attendance@example.test', 'Replacement Participant', 'test-hash')`,
      [organizerId, originalParticipantId, replacementParticipantId],
    );
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format, lifecycle_status)
       VALUES ($1, 'Attendance Test', 'Seattle', 'WA', '2099-12-19', 1, 'League', 'CHECK_IN_OPEN')
       RETURNING id::text`,
      [organizerId],
    );
    const eventId = Number(inserted.rows[0]?.id);
    await pool.query(
      `INSERT INTO event_registrations (event_id, user_id, status)
       VALUES ($1, $2, 'CONFIRMED'), ($1, $3, 'WAITLISTED')`,
      [eventId, originalParticipantId, replacementParticipantId],
    );
    const original = await pool.query<{ id: string }>(
      'SELECT id::text FROM event_registrations WHERE event_id = $1 AND user_id = $2',
      [eventId, originalParticipantId],
    );
    const replacement = await pool.query<{ id: string }>(
      'SELECT id::text FROM event_registrations WHERE event_id = $1 AND user_id = $2',
      [eventId, replacementParticipantId],
    );
    const originalRegistrationId = Number(original.rows[0]?.id);
    const replacementRegistrationId = Number(replacement.rows[0]?.id);
    const repository = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T10:00:00.000Z'),
    );

    const [initial, originalCheckIn] = await Promise.all([
      repository.finalize(eventId, organizerId),
      repository.checkIn(eventId, originalRegistrationId, organizerId),
    ]);
    expect(originalCheckIn.status).toBe('conflict');
    expect(initial.status).toBe('ok');
    if (initial.status !== 'ok') return;
    expect(initial.value.phase).toBe('INITIAL');
    expect(initial.value.processedNoShows).toBe(1);
    expect(initial.value.promotedParticipants).toBe(1);
    expect(initial.value.availableSpots).toBe(0);

    const afterInitial = await pool.query<{
      registration_id: string;
      registration_status: string;
      attendance_status: string;
      attendance_period: string;
      check_in_deadline: Date;
    }>(
      `SELECT r.id::text AS registration_id, r.status AS registration_status,
              a.attendance_status, a.attendance_period, a.check_in_deadline
       FROM event_registrations r
       JOIN registration_attendance a ON a.registration_id = r.id
       WHERE r.event_id = $1 ORDER BY r.id`,
      [eventId],
    );
    expect(afterInitial.rows.map((row) => row.registration_status)).toEqual(['CANCELLED', 'CONFIRMED']);
    expect(afterInitial.rows[0]?.attendance_status).toBe('NO_SHOW');
    expect(afterInitial.rows[1]?.attendance_period).toBe('REPLACEMENT');
    expect(afterInitial.rows[1]?.check_in_deadline.toISOString()).toBe('2099-12-19T10:15:00.000Z');

    const tooEarlyRepository = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T10:04:59.999Z'),
    );
    expect((await tooEarlyRepository.checkIn(eventId, replacementRegistrationId, organizerId)).status)
      .toBe('conflict');

    const replacementRepository = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T10:05:00.000Z'),
    );
    expect((await replacementRepository.checkIn(eventId, replacementRegistrationId, organizerId)).status)
      .toBe('ok');
    const atDeadlineRepository = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T10:15:00.000Z'),
    );
    const finalization = await atDeadlineRepository.finalize(eventId, organizerId);
    expect(finalization.status).toBe('ok');
    if (finalization.status === 'ok') expect(finalization.value.processedNoShows).toBe(0);
    expect((await pool.query<{ attendance_status: string }>(
      'SELECT attendance_status FROM registration_attendance WHERE registration_id = $1',
      [replacementRegistrationId],
    )).rows[0]?.attendance_status).toBe('CHECKED_IN');
    expect((await pool.query<{ attendance_status: string }>(
      'SELECT attendance_status FROM registration_attendance WHERE registration_id = $1',
      [originalRegistrationId],
    )).rows[0]?.attendance_status).toBe('NO_SHOW');
  });

  it('uses inclusive openings and exclusive original deadlines from the injected server clock', async () => {
    const organizerId = randomUUID();
    const participantIds = Array.from({ length: 3 }, () => randomUUID());
    await pool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       SELECT id::uuid, id || '@example.test', 'Boundary Participant', 'test-hash'
       FROM unnest($1::text[]) AS id`,
      [[organizerId, ...participantIds]],
    );
    const event = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format, lifecycle_status)
       VALUES ($1, 'Boundary Test', 'Seattle', 'WA', '2099-12-19', 3, 'League', 'CHECK_IN_OPEN')
       RETURNING id::text`,
      [organizerId],
    );
    const eventId = Number(event.rows[0]?.id);
    await pool.query(
      `INSERT INTO event_registrations (event_id, user_id)
       SELECT $1, id::uuid FROM unnest($2::text[]) AS id`,
      [eventId, participantIds],
    );
    const registrations = await pool.query<{ id: string; user_id: string }>(
      `SELECT id::text, user_id::text FROM event_registrations
       WHERE event_id = $1 ORDER BY id`,
      [eventId],
    );
    const registrationByParticipant = new Map(
      registrations.rows.map((row) => [row.user_id, Number(row.id)]),
    );
    const beforeOpening = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T08:59:59.000Z'),
    );
    expect((await beforeOpening.checkIn(
      eventId,
      registrationByParticipant.get(participantIds[0]!)!,
      organizerId,
    )).status).toBe('conflict');

    const atOpening = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T09:00:00.000Z'),
    );
    expect((await atOpening.checkIn(
      eventId,
      registrationByParticipant.get(participantIds[0]!)!,
      organizerId,
    )).status).toBe('ok');

    const beforeDeadline = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T09:59:59.000Z'),
    );
    expect((await beforeDeadline.checkIn(
      eventId,
      registrationByParticipant.get(participantIds[1]!)!,
      organizerId,
    )).status).toBe('ok');

    const atDeadline = new PostgresAttendanceRepository(
      pool,
      () => new Date('2099-12-19T10:00:00.000Z'),
    );
    expect(await atDeadline.checkIn(
      eventId,
      registrationByParticipant.get(participantIds[2]!)!,
      organizerId,
    )).toEqual({ status: 'conflict', reason: 'deadline' });
  });

  it('keeps ordinary registration-time waitlist promotions eligible for initial check-in', async () => {
    const organizerId = randomUUID();
    const participantIds = [randomUUID(), randomUUID()];
    await pool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       SELECT id::uuid, id || '@example.test', 'Waitlist Participant', 'test-hash'
       FROM unnest($1::text[]) AS id`,
      [[organizerId, ...participantIds]],
    );
    const event = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format)
       VALUES ($1, 'Normal Promotion Test', 'Seattle', 'WA', '2099-12-19', 1, 'League')
       RETURNING id::text`,
      [organizerId],
    );
    const eventId = Number(event.rows[0]?.id);
    await pool.query(
      `INSERT INTO event_registrations (event_id, user_id, status)
       VALUES ($1, $2, 'CONFIRMED'), ($1, $3, 'WAITLISTED')`,
      [eventId, ...participantIds],
    );
    await pool.query(
      `UPDATE event_registrations SET status = 'CANCELLED'
       WHERE event_id = $1 AND user_id = $2`,
      [eventId, participantIds[0]],
    );
    await pool.query('SELECT promote_waitlisted_participants($1)', [eventId]);
    const promoted = await pool.query<{
      promoted_at: Date | null;
      attendance_period: string;
      check_in_deadline: Date;
    }>(
      `SELECT r.promoted_at, a.attendance_period, a.check_in_deadline
       FROM event_registrations r
       JOIN registration_attendance a ON a.registration_id = r.id
       WHERE r.event_id = $1 AND r.user_id = $2`,
      [eventId, participantIds[1]],
    );
    expect(promoted.rows[0]?.promoted_at).toBeNull();
    expect(promoted.rows[0]?.attendance_period).toBe('INITIAL');
    expect(promoted.rows[0]?.check_in_deadline.toISOString()).toBe('2099-12-19T10:00:00.000Z');
  });
});
