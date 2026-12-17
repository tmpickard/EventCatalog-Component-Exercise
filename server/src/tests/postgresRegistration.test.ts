import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../app.js';
import { PostgresEventRepository } from '../repositories/PostgresEventRepository.js';
import { PostgresRegistrationRepository } from '../repositories/PostgresRegistrationRepository.js';
import { createEventService } from '../services/eventService.js';
import { createSessionService } from '../services/sessionService.js';

const databaseUrl = process.env.EVENTS_TEST_DATABASE_URL;
const origin = 'http://localhost:5173';

describe.skipIf(databaseUrl === undefined)('PostgreSQL participant registration', () => {
  let adminPool: Pool;
  let pool: Pool;
  let schemaName: string;

  beforeAll(async () => {
    if (databaseUrl === undefined) return;
    const parsedUrl = new URL(databaseUrl);
    if (!/_test(?:$|_)/i.test(decodeURIComponent(parsedUrl.pathname))) {
      throw new Error(
        'EVENTS_TEST_DATABASE_URL must point to a disposable database with "_test" in its name.',
      );
    }

    schemaName = `registration_${process.pid}_${randomBytes(4).toString('hex')}`;
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
    pool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schemaName}`,
    });
    const schemaSql = await readFile(
      fileURLToPath(new URL('../../../database/schema.sql', import.meta.url)),
      'utf8',
    );
    await pool.query(schemaSql);
  });

  afterAll(async () => {
    await pool?.end();
    if (schemaName !== undefined) await adminPool?.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await adminPool?.end();
  });

  it('serializes competing registrations and preserves lifecycle and capacity invariants', async () => {
    const organizerId = randomUUID();
    const participantIds = Array.from({ length: 51 }, () => randomUUID());
    await pool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       VALUES ($1, 'organizer@example.test', 'Organizer', 'test-hash')`,
      [organizerId],
    );
    await pool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       SELECT id::uuid, id || '@example.test', 'Participant', 'test-hash'
       FROM unnest($1::text[]) AS id`,
      [participantIds],
    );
    const insertedEvent = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format)
       VALUES ($1, 'Concurrency Test', 'Seattle', 'WA', '2099-12-12', 10, 'League')
       RETURNING id::text`,
      [organizerId],
    );
    const eventId = Number(insertedEvent.rows[0]?.id);
    const sessions = createSessionService();
    const cookies = await Promise.all(
      participantIds.map(async (participantId) =>
        `trainer_session=${(await sessions.createSession(participantId)).id}`,
      ),
    );
    const app = createApp(
      createEventService(new PostgresEventRepository(pool)),
      {
        sessionService: sessions,
        trustedOrigin: origin,
        registrationRepository: new PostgresRegistrationRepository(pool),
      },
    );
    const unauthenticatedHistory = await request(app).get('/api/me/registrations');
    expect(unauthenticatedHistory.status).toBe(401);
    const missingEvent = await request(app)
      .get('/api/events/999999/registration')
      .set('Cookie', cookies[0]!);
    expect(missingEvent.status).toBe(404);

    const closedEvent = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format)
       VALUES ($1, 'Closed Registration', 'Seattle', 'WA', '2000-01-01', 10, 'League')
       RETURNING id::text`,
      [organizerId],
    );
    const closedResponse = await request(app)
      .put(`/api/events/${Number(closedEvent.rows[0]?.id)}/registration`)
      .set('Cookie', cookies[0]!)
      .set('Origin', origin);
    expect(closedResponse.status).toBe(409);
    expect(closedResponse.body.error.code).toBe('EVENT_REGISTRATION_CLOSED');

    const attempts = await Promise.all(
      cookies.map((cookie) =>
        request(app)
          .put(`/api/events/${eventId}/registration`)
          .set('Cookie', cookie)
          .set('Origin', origin),
      ),
    );
    const created = attempts.filter((response) => response.status === 201);
    const full = attempts.filter((response) => response.status === 409);
    expect(created).toHaveLength(10);
    expect(full).toHaveLength(40);
    expect(full.every((response) =>
      response.body.error.code === 'EVENT_CAPACITY_REACHED')).toBe(true);

    const afterRace = await pool.query<{ capacity: number; registered: number }>(
      'SELECT capacity, registered FROM events WHERE id = $1',
      [eventId],
    );
    expect(afterRace.rows[0]?.registered).toBe(10);
    expect(afterRace.rows[0]?.registered).toBeLessThanOrEqual(afterRace.rows[0]?.capacity ?? 0);

    const participantIndex = attempts.findIndex((response) => response.status === 201);
    const participantCookie = cookies[participantIndex];
    expect(participantCookie).toBeDefined();
    const repeatedRegistration = await request(app)
      .put(`/api/events/${eventId}/registration`)
      .set('Cookie', participantCookie!)
      .set('Origin', origin);
    expect(repeatedRegistration.status).toBe(200);
    expect(repeatedRegistration.body.data.registeredCount).toBe(10);

    const firstCancellation = await request(app)
      .delete(`/api/events/${eventId}/registration`)
      .set('Cookie', participantCookie!)
      .set('Origin', origin);
    const repeatedCancellation = await request(app)
      .delete(`/api/events/${eventId}/registration`)
      .set('Cookie', participantCookie!)
      .set('Origin', origin);
    expect(firstCancellation.status).toBe(200);
    expect(firstCancellation.body.data.registrationStatus).toBe('CANCELLED');
    expect(firstCancellation.body.data.registeredCount).toBe(9);
    expect(repeatedCancellation.status).toBe(200);
    expect(repeatedCancellation.body.data.registeredCount).toBe(9);

    const reRegistration = await request(app)
      .put(`/api/events/${eventId}/registration`)
      .set('Cookie', participantCookie!)
      .set('Origin', origin);
    expect(reRegistration.status).toBe(201);
    expect(reRegistration.body.data.registeredCount).toBe(10);
    const history = await pool.query<{ status: string; registered_at: Date }>(
      `SELECT status, registered_at FROM event_registrations
       WHERE event_id = $1 AND user_id = $2 ORDER BY registered_at, id`,
      [eventId, participantIds[participantIndex]],
    );
    expect(history.rows.map((row) => row.status)).toEqual(['CANCELLED', 'CONFIRMED']);
    expect(history.rows[0]?.registered_at.getTime()).toBeLessThanOrEqual(
      history.rows[1]?.registered_at.getTime() ?? 0,
    );

    const privateHistory = await request(app)
      .get(`/api/me/registrations?userId=${participantIds[participantIndex + 1]}`)
      .set('Cookie', participantCookie!);
    expect(privateHistory.status).toBe(200);
    expect(privateHistory.body.data).toHaveLength(2);
    expect(privateHistory.body.data.every((row: { eventId: number }) =>
      row.eventId === eventId)).toBe(true);

    const rejectedCapacityReduction = await request(app)
      .patch(`/api/events/${eventId}`)
      .set('Cookie', `trainer_session=${(await sessions.createSession(organizerId)).id}`)
      .set('Origin', origin)
      .send({ capacity: 9 });
    expect(rejectedCapacityReduction.status).toBe(409);

    const finalParticipantCookie = cookies[50];
    const [capacityIncrease, finalRegistration] = await Promise.all([
      request(app)
        .patch(`/api/events/${eventId}`)
        .set('Cookie', `trainer_session=${(await sessions.createSession(organizerId)).id}`)
        .set('Origin', origin)
        .send({ capacity: 11 }),
      request(app)
        .put(`/api/events/${eventId}/registration`)
        .set('Cookie', finalParticipantCookie!)
        .set('Origin', origin),
    ]);
    expect(capacityIncrease.status).toBe(200);
    expect([201, 409]).toContain(finalRegistration.status);
    const afterCapacityRace = await pool.query<{ capacity: number; registered: number }>(
      'SELECT capacity, registered FROM events WHERE id = $1',
      [eventId],
    );
    expect(afterCapacityRace.rows[0]?.registered)
      .toBeLessThanOrEqual(afterCapacityRace.rows[0]?.capacity ?? 0);

    const reductionRaceEvent = await pool.query<{ id: string }>(
      `INSERT INTO events
        (organizer_id, name, city, state, event_date, capacity, format)
       VALUES ($1, 'Capacity Reduction Race', 'Seattle', 'WA', '2099-12-12', 32, 'League')
       RETURNING id::text`,
      [organizerId],
    );
    const reductionRaceEventId = Number(reductionRaceEvent.rows[0]?.id);
    await pool.query(
      `INSERT INTO event_registrations (event_id, user_id)
       SELECT $1, id::uuid FROM unnest($2::text[]) AS id`,
      [reductionRaceEventId, participantIds.slice(0, 31)],
    );
    const [capacityReduction, competingRegistration] = await Promise.all([
      request(app)
        .patch(`/api/events/${reductionRaceEventId}`)
        .set('Cookie', `trainer_session=${(await sessions.createSession(organizerId)).id}`)
        .set('Origin', origin)
        .send({ capacity: 31 }),
      request(app)
        .put(`/api/events/${reductionRaceEventId}/registration`)
        .set('Cookie', finalParticipantCookie!)
        .set('Origin', origin),
    ]);
    expect(
      [capacityReduction.status, competingRegistration.status],
    ).toEqual(
      capacityReduction.status === 200
        ? [200, 409]
        : [409, 201],
    );
    const afterReductionRace = await pool.query<{ capacity: number; registered: number }>(
      'SELECT capacity, registered FROM events WHERE id = $1',
      [reductionRaceEventId],
    );
    expect(afterReductionRace.rows[0]?.registered)
      .toBeLessThanOrEqual(afterReductionRace.rows[0]?.capacity ?? 0);
  });
});