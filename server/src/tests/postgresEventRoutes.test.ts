import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Pool } from 'pg';
import { createApp } from '../app.js';
import { PostgresEventRepository } from '../repositories/PostgresEventRepository.js';
import { PostgresSessionRepository } from '../repositories/PostgresSessionRepository.js';
import { PostgresUserRepository } from '../repositories/PostgresUserRepository.js';
import { createEventService } from '../services/eventService.js';
import { createSessionService } from '../services/sessionService.js';
import { createUserService } from '../services/userService.js';
import type { SessionService } from '../services/sessionService.js';

const databaseUrl = process.env.EVENTS_TEST_DATABASE_URL;
const aliceId = '11111111-1111-4111-8111-111111111111';
const bobId = '22222222-2222-4222-8222-222222222222';
const missingOrganizerId = '99999999-9999-4999-8999-999999999999';
const origin = 'http://localhost:5173';
const validEvent = {
  name: 'Seattle Winter Trainer League',
  city: 'Seattle',
  state: 'WA',
  date: '2026-12-12',
  capacity: 32,
  format: 'League',
};

let adminPool: Pool;
let databasePool: Pool;
let schemaName: string;
let app: ReturnType<typeof createApp>;
let sessions: SessionService;
let aliceCookie: string;
let bobCookie: string;

describe.skipIf(databaseUrl === undefined)('PostgreSQL event API integration', () => {
  beforeAll(async () => {
    if (databaseUrl === undefined) return;
    const parsedUrl = new URL(databaseUrl);
    if (!/_test(?:$|_)/i.test(decodeURIComponent(parsedUrl.pathname))) {
      throw new Error('EVENTS_TEST_DATABASE_URL must point to a disposable database with "_test" in its name.');
    }

    schemaName = `event_catalog_test_${process.pid}_${randomBytes(4).toString('hex')}`;
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
    databasePool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schemaName}`,
    });
    const schema = await readFile(
      fileURLToPath(new URL('../../../database/schema.sql', import.meta.url)),
      'utf8',
    );
    const sessionsMigration = await readFile(
      fileURLToPath(new URL('../../../database/migrations/0002_persistent_sessions.sql', import.meta.url)),
      'utf8',
    );
    const attendanceMigration = await readFile(
      fileURLToPath(new URL('../../../database/migrations/0006_event_lifecycle_attendance.sql', import.meta.url)),
      'utf8',
    );
    await databasePool.query(schema);
    await databasePool.query(sessionsMigration);
    await databasePool.query(attendanceMigration);
  });

  beforeEach(async () => {
    await databasePool.query(
      'TRUNCATE event_registrations, events, users RESTART IDENTITY CASCADE',
    );
    await databasePool.query(
      `INSERT INTO users (id, email, display_name, password_hash)
       VALUES
         ($1, 'alice@example.test', 'Alice', 'test-hash'),
         ($2, 'bob@example.test', 'Bob', 'test-hash')`,
      [aliceId, bobId],
    );
    sessions = createSessionService();
    aliceCookie = `trainer_session=${(await sessions.createSession(aliceId)).id}`;
    bobCookie = `trainer_session=${(await sessions.createSession(bobId)).id}`;
    app = createApp(createEventService(new PostgresEventRepository(databasePool)), {
      sessionService: sessions,
      trustedOrigin: origin,
    });
  });

  afterAll(async () => {
    await databasePool?.end();
    if (schemaName !== undefined) {
      await adminPool?.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    }
    await adminPool?.end();
  });

  it('creates a valid event for its authenticated owner with 201 and a Location header', async () => {
    const response = await authenticatedPost().send(validEvent);
    expect(response.status).toBe(201);
    expect(response.headers.location).toBe(`/api/events/${response.body.data.id}`);
    expect(response.body.data.name).toBe(validEvent.name);
  });

  it('uses the database-generated event identifier', async () => {
    const response = await authenticatedPost().send(validEvent);
    expect(response.body.data.id).toBeGreaterThan(0);
    expect(Number.isSafeInteger(response.body.data.id)).toBe(true);
    const result = await databasePool.query('SELECT id FROM events');
    expect(result.rows).toHaveLength(1);
    expect(response.body.data.id).toBe(Number(result.rows[0].id));
  });

  it('initializes registration count to zero on creation', async () => {
    const response = await authenticatedPost().send(validEvent);
    expect(response.body.data.registered).toBe(0);
  });

  it('takes the organizer UUID from the authenticated session', async () => {
    const response = await authenticatedPost().send(validEvent);
    expect(response.body.data.organizerId).toBe(aliceId);
  });

  it('replays an idempotent creation after constructing a fresh API instance', async () => {
    const first = await authenticatedPost()
      .set('Idempotency-Key', 'restart-persistent-key')
      .send(validEvent);
    const restartedApp = createApp(
      createEventService(new PostgresEventRepository(databasePool)),
      { sessionService: sessions, trustedOrigin: origin },
    );
    const retry = await request(restartedApp)
      .post('/api/events')
      .set('Cookie', aliceCookie)
      .set('Origin', origin)
      .set('Idempotency-Key', 'restart-persistent-key')
      .send(validEvent);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body.data).toEqual(first.body.data);
    expect(await eventCount()).toBe(1);
  });

  it('rejects a persistent idempotency key reused for different input', async () => {
    await authenticatedPost().set('Idempotency-Key', 'persistent-conflict').send(validEvent);
    const response = await authenticatedPost()
      .set('Idempotency-Key', 'persistent-conflict')
      .send({ ...validEvent, capacity: 48 });
    expect(response.status).toBe(409);
    expect(await eventCount()).toBe(1);
  });

  it('serializes concurrent PostgreSQL creation retries with the same key', async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        authenticatedPost().set('Idempotency-Key', 'postgres-race').send(validEvent),
      ),
    );
    expect(responses.every((response) => response.status === 201)).toBe(true);
    expect(new Set(responses.map((response) => response.body.data.id)).size).toBe(1);
    expect(await eventCount()).toBe(1);
  });

  it('smokes persistent registration, login, creation, editing, public reads, and restart persistence', async () => {
    const smokeUserService = createUserService(
      () => new Date(),
      new PostgresUserRepository(databasePool),
    );
    const smokeSessionService = createSessionService(
      Date.now,
      new PostgresSessionRepository(databasePool),
    );
    const smokeApp = createApp(
      createEventService(new PostgresEventRepository(databasePool)),
      {
        userService: smokeUserService,
        sessionService: smokeSessionService,
        trustedOrigin: origin,
      },
    );
    const email = `smoke-${randomBytes(6).toString('hex')}@example.test`;
    const registration = await request(smokeApp)
      .post('/api/auth/register')
      .set('Origin', origin)
      .send({ email, displayName: 'Full Stack Smoke', password: 'a-secure-smoke-password' });
    expect(registration.status).toBe(201);

    const login = await request(smokeApp)
      .post('/api/auth/login')
      .set('Origin', origin)
      .send({ email, password: 'a-secure-smoke-password' });
    expect(login.status).toBe(200);
    const setCookie = login.headers['set-cookie'];
    const sessionCookie = Array.isArray(setCookie)
      ? setCookie[0]?.split(';')[0]
      : undefined;
    if (sessionCookie === undefined) throw new Error('Login did not return a session cookie.');

    const created = await request(smokeApp)
      .post('/api/events')
      .set('Cookie', sessionCookie)
      .set('Origin', origin)
      .set('Idempotency-Key', 'full-stack-smoke')
      .send(validEvent);
    expect(created.status).toBe(201);
    const eventId: unknown = created.body.data.id;
    if (typeof eventId !== 'number' || !Number.isSafeInteger(eventId)) {
      throw new Error('Creation response did not contain a valid event ID.');
    }
    const id = eventId;

    const edited = await request(smokeApp)
      .patch(`/api/events/${id}`)
      .set('Cookie', sessionCookie)
      .set('Origin', origin)
      .send({ name: 'Persistent Smoke Event Edited' });
    expect(edited.status).toBe(200);
    expect(edited.body.data.name).toBe('Persistent Smoke Event Edited');

    const publicResponse = await request(smokeApp).get(`/api/events/${id}`);
    expect(publicResponse.body.data).toEqual(edited.body.data);

    const restartedPool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schemaName}`,
    });
    try {
      const restartedApp = createApp(
        createEventService(new PostgresEventRepository(restartedPool)),
        {
          userService: createUserService(
            () => new Date(),
            new PostgresUserRepository(restartedPool),
          ),
          sessionService: createSessionService(
            Date.now,
            new PostgresSessionRepository(restartedPool),
          ),
          trustedOrigin: origin,
        },
      );
      const persistedEvent = await request(restartedApp).get(`/api/events/${id}`);
      const persistedDashboard = await request(restartedApp)
        .get('/api/organizer/events')
        .set('Cookie', sessionCookie);
      expect(persistedEvent.body.data).toEqual(edited.body.data);
      expect(persistedDashboard.body.data).toContainEqual(edited.body.data);
    } finally {
      await restartedPool.end();
    }
  });

  it('makes a newly created event immediately retrievable', async () => {
    const created = await authenticatedPost().send(validEvent);
    const retrieved = await request(app).get(`/api/events/${created.body.data.id}`);
    expect(retrieved.status).toBe(200);
    expect(retrieved.body.data).toEqual(created.body.data);
  });

  it('retains the event when a fresh backend instance reads the database', async () => {
    const created = await authenticatedPost().send(validEvent);
    const restartedPool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schemaName}`,
    });
    try {
      const restartedApp = createApp(
        createEventService(new PostgresEventRepository(restartedPool)),
        { sessionService: sessions, trustedOrigin: origin },
      );
      const response = await request(restartedApp).get(`/api/events/${created.body.data.id}`);
      expect(response.status).toBe(200);
      expect(response.body.data).toEqual(created.body.data);
    } finally {
      await restartedPool.end();
    }
  });

  it('rejects anonymous event creation', async () => {
    expect((await request(app).post('/api/events').send(validEvent)).status).toBe(401);
  });

  it('rejects a client-supplied organizer ID without inserting an event', async () => {
    const response = await authenticatedPost().send({ ...validEvent, organizerId: bobId });
    expect(response.status).toBe(400);
    expect(await eventCount()).toBe(0);
  });

  it('rejects an authenticated organizer missing from PostgreSQL without inserting an event', async () => {
    const missingCookie = `trainer_session=${(await sessions.createSession(missingOrganizerId)).id}`;
    const response = await authenticatedPost(missingCookie).send(validEvent);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('ORGANIZER_NOT_FOUND');
    expect(await eventCount()).toBe(0);
  });

  it('allows the event owner to update its name', async () => {
    const event = await createEvent();
    const response = await authenticatedPatch(event.id).send({ name: 'Winter Championship' });
    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe('Winter Championship');
  });

  it('allows the event owner to update capacity', async () => {
    const event = await createEvent();
    const response = await authenticatedPatch(event.id).send({ capacity: 48 });
    expect(response.status).toBe(200);
    expect(response.body.data.capacity).toBe(48);
  });

  it('preserves every omitted field during a partial update', async () => {
    const event = await createEvent();
    const response = await authenticatedPatch(event.id).send({ name: 'Renamed event' });
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ ...event, name: 'Renamed event' });
  });

  it('rejects a non-owner update without changing the event', async () => {
    const event = await createEvent();
    const response = await authenticatedPatch(event.id, bobCookie).send({ name: 'Not allowed' });
    expect(response.status).toBe(403);
    expect(await getEvent(event.id)).toEqual(event);
  });

  it('returns 404 when updating a nonexistent event', async () => {
    const response = await authenticatedPatch(99999).send({ name: 'Missing' });
    expect(response.status).toBe(404);
  });

  it('rejects a capacity below current registrations without changing the event', async () => {
    const event = await createEvent();
    await addRegistrations(event.id, 25);
    const before = await getEvent(event.id);
    const response = await authenticatedPatch(event.id).send({ capacity: 22 });
    expect(response.status).toBe(409);
    expect(await getEvent(event.id)).toEqual(before);
  });

  it('serializes registration and capacity changes so registered never exceeds capacity', async () => {
    const event = await createEvent();
    await addRegistrations(event.id, 20);
    const newRegistrationIds = await addUsers(5, 100);
    const registration = databasePool.query(
      `INSERT INTO event_registrations (event_id, user_id)
       SELECT $1, id FROM users WHERE id = ANY($2::uuid[])`,
      [event.id, newRegistrationIds],
    );
    const capacityUpdate = authenticatedPatch(event.id).send({ capacity: 22 });
    await Promise.allSettled([registration, capacityUpdate]);

    const result = await databasePool.query(
      'SELECT capacity, registered, (SELECT count(*) FROM event_registrations WHERE event_id = $1) AS rows FROM events WHERE id = $1',
      [event.id],
    );
    expect(result.rows).toHaveLength(1);
    expect(Number(result.rows[0].registered)).toBeLessThanOrEqual(Number(result.rows[0].capacity));
    expect(Number(result.rows[0].registered)).toBe(Number(result.rows[0].rows));
  });

  it('returns 503 when PostgreSQL is unavailable', async () => {
    const unavailablePool = new Pool({
      host: '127.0.0.1',
      port: 1,
      user: 'event_test',
      database: 'event_test',
      connectionTimeoutMillis: 100,
    });
    try {
      const outageSessions = createSessionService();
      const outageCookie = `trainer_session=${(await outageSessions.createSession(aliceId)).id}`;
      const outageApp = createApp(
        createEventService(new PostgresEventRepository(unavailablePool)),
        { sessionService: outageSessions, trustedOrigin: origin },
      );
      const response = await request(outageApp)
        .post('/api/events')
        .set('Cookie', outageCookie)
        .set('Origin', origin)
        .send(validEvent);
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe('SERVICE_UNAVAILABLE');
    } finally {
      await unavailablePool.end();
    }
  });

  it('leaves the original event untouched after an invalid update followed by GET', async () => {
    const event = await createEvent();
    const response = await authenticatedPatch(event.id).send({ name: 'Changed', capacity: 0 });
    expect(response.status).toBe(400);
    expect(await getEvent(event.id)).toEqual(event);
  });

  it('updates updated_at after a successful modification', async () => {
    const event = await createEvent();
    await databasePool.query(
      "UPDATE events SET updated_at = '2000-01-01T00:00:00Z' WHERE id = $1",
      [event.id],
    );
    const response = await authenticatedPatch(event.id).send({ name: 'Changed timestamp' });
    const timestamp = await databasePool.query('SELECT updated_at FROM events WHERE id = $1', [
      event.id,
    ]);
    expect(response.status).toBe(200);
    expect(new Date(timestamp.rows[0].updated_at).toISOString()).not.toBe('2000-01-01T00:00:00.000Z');
  });

  it('does not change updated_at for a valid no-op update', async () => {
    const event = await createEvent();
    await databasePool.query(
      "UPDATE events SET updated_at = '2000-01-01T00:00:00Z' WHERE id = $1",
      [event.id],
    );
    const response = await authenticatedPatch(event.id).send({ name: event.name });
    const timestamp = await databasePool.query('SELECT updated_at FROM events WHERE id = $1', [
      event.id,
    ]);
    expect(response.status).toBe(200);
    expect(new Date(timestamp.rows[0].updated_at).toISOString()).toBe(
      '2000-01-01T00:00:00.000Z',
    );
  });

  it('preserves collection and organizer-filter read contracts', async () => {
    await createEvent();
    const allEvents = await request(app).get('/api/events');
    const organizerEvents = await request(app).get(`/api/events?organizerId=${aliceId}`);
    expect(allEvents.status).toBe(200);
    expect(allEvents.body.data).toHaveLength(1);
    expect(organizerEvents.status).toBe(200);
    expect(organizerEvents.body.data).toHaveLength(1);
    expect(organizerEvents.body.data[0].organizerId).toBe(aliceId);
    const legacyOrganizer = await request(app).get('/api/events?organizerId=user_alice');
    expect(legacyOrganizer.status).toBe(200);
    expect(legacyOrganizer.body.data).toEqual([]);
  });

  it('deletes an event for its authenticated owner', async () => {
    const event = await createEvent();
    expect((await authenticatedDelete(event.id)).status).toBe(204);
    expect((await request(app).get(`/api/events/${event.id}`)).status).toBe(404);
  });

  it('rejects event deletion by an authenticated non-owner', async () => {
    const event = await createEvent();
    expect((await authenticatedDelete(event.id, bobCookie)).status).toBe(403);
    expect(await getEvent(event.id)).toEqual(event);
  });

  it('blocks deletion when registration rows exist', async () => {
    const event = await createEvent();
    await addRegistrations(event.id, 1);
    const before = await getEvent(event.id);
    expect((await authenticatedDelete(event.id)).status).toBe(409);
    expect(await getEvent(event.id)).toEqual(before);
  });
});

function authenticatedPost(cookie = aliceCookie) {
  return request(app).post('/api/events').set('Cookie', cookie).set('Origin', origin);
}

function authenticatedPatch(id: number, cookie = aliceCookie) {
  return request(app)
    .patch(`/api/events/${id}`)
    .set('Cookie', cookie)
    .set('Origin', origin);
}

function authenticatedDelete(id: number, cookie = aliceCookie) {
  return request(app)
    .delete(`/api/events/${id}`)
    .set('Cookie', cookie)
    .set('Origin', origin);
}

async function createEvent(): Promise<Record<string, unknown> & { id: number }> {
  const response = await authenticatedPost().send(validEvent);
  expect(response.status).toBe(201);
  return response.body.data;
}

async function getEvent(id: number): Promise<unknown> {
  const response = await request(app).get(`/api/events/${id}`);
  return response.body.data;
}

async function eventCount(): Promise<number> {
  const result = await databasePool.query('SELECT count(*) FROM events');
  return Number(result.rows[0].count);
}

async function addUsers(count: number, start: number): Promise<string[]> {
  const ids = Array.from({ length: count }, (_value, index) =>
    `00000000-0000-4000-8000-${String(start + index).padStart(12, '0')}`,
  );
  await databasePool.query(
    `INSERT INTO users (id, email, display_name, password_hash)
     SELECT id::uuid, id || '@example.test', 'Participant', 'test-hash'
     FROM unnest($1::text[]) AS id`,
    [ids],
  );
  return ids;
}

async function addRegistrations(eventId: number, count: number): Promise<void> {
  const ids = await addUsers(count, 2000 + eventId * 100);
  await databasePool.query(
    `INSERT INTO event_registrations (event_id, user_id)
     SELECT $1, id::uuid FROM unnest($2::text[]) AS id`,
    [eventId, ids],
  );
}
