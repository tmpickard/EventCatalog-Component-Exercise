import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../app.js';
import { DrizzleEventRepository } from '../repositories/DrizzleEventRepository.js';
import type { EventRepository } from '../repositories/EventRepository.js';
import { PostgresEventRepository } from '../repositories/PostgresEventRepository.js';
import { createEventService } from '../services/eventService.js';
import { createSessionService } from '../services/sessionService.js';
import type { Event, NewEvent } from '../types/event.js';

const databaseUrl = process.env.EVENTS_TEST_DATABASE_URL;
const aliceId = '11111111-1111-4111-8111-111111111111';
const bobId = '22222222-2222-4222-8222-222222222222';
const validEvent: NewEvent = {
  name: 'Seattle Winter Trainer League',
  city: 'Seattle',
  state: 'WA',
  date: '2026-12-12',
  capacity: 32,
  format: 'League',
};

type RepositoryFactory = (pool: Pool) => EventRepository;

function defineRepositoryContract(name: string, createRepository: RepositoryFactory): void {
  describe.skipIf(databaseUrl === undefined)(`${name} event repository contract`, () => {
    let adminPool: Pool;
    let pool: Pool;
    let schemaName: string;
    let repository: EventRepository;

    beforeAll(async () => {
      if (databaseUrl === undefined) return;
      const parsedUrl = new URL(databaseUrl);
      if (!/_test(?:$|_)/i.test(decodeURIComponent(parsedUrl.pathname))) {
        throw new Error(
          'EVENTS_TEST_DATABASE_URL must point to a disposable database with "_test" in its name.',
        );
      }

      schemaName = `event_contract_${process.pid}_${randomBytes(4).toString('hex')}`;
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
      const attendanceMigration = await readFile(
        fileURLToPath(new URL('../../../database/migrations/0006_event_lifecycle_attendance.sql', import.meta.url)),
        'utf8',
      );
      await pool.query(schemaSql);
      await pool.query(attendanceMigration);
      repository = createRepository(pool);
    });

    beforeEach(async () => {
      await pool.query('TRUNCATE event_registrations, events, users RESTART IDENTITY CASCADE');
      await pool.query(
        `INSERT INTO users (id, email, display_name, password_hash)
         VALUES
           ($1, 'alice@example.test', 'Alice', 'test-hash'),
           ($2, 'bob@example.test', 'Bob', 'test-hash')`,
        [aliceId, bobId],
      );
    });

    afterAll(async () => {
      await pool?.end();
      if (schemaName !== undefined) await adminPool?.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await adminPool?.end();
    });

    it('retrieves all events in deterministic ID order', async () => {
      const first = await createEvent(aliceId);
      const second = await createEvent(bobId, { ...validEvent, format: 'Casual' });
      const result = await repository.findAll();
      expect(result).toEqual({ status: 'ok', value: [first, second] });
    });

    it('retrieves one equivalent domain object by ID', async () => {
      const created = await createEvent(aliceId);
      expect(await repository.findById(created.id)).toEqual({ status: 'ok', value: created });
    });

    it('returns an explicit missing-event result', async () => {
      expect(await repository.findById(999999)).toEqual({ status: 'ok', value: undefined });
    });

    it('filters events by organizer', async () => {
      const owned = await createEvent(aliceId);
      await createEvent(bobId, { ...validEvent, name: 'Bob event' });
      expect(await repository.findByOrganizer(aliceId)).toEqual({
        status: 'ok',
        value: [owned],
      });
    });

    it('returns an empty array for an organizer with no events', async () => {
      expect(await repository.findByOrganizer(bobId)).toEqual({ status: 'ok', value: [] });
    });

    it('creates an event with a database-generated identifier', async () => {
      const created = await createEvent(aliceId);
      const stored = await pool.query<{ id: string }>('SELECT id::text FROM events');
      expect(created.id).toBeGreaterThan(0);
      expect(stored.rows[0]?.id).toBe(String(created.id));
    });

    it('initializes the registration count to zero on creation', async () => {
      expect((await createEvent(aliceId)).registered).toBe(0);
    });

    it('persists the organizer identity supplied by the service', async () => {
      expect((await createEvent(aliceId)).organizerId).toBe(aliceId);
    });

    it('persists an owner name update', async () => {
      const created = await createEvent(aliceId);
      expect(await repository.update(created.id, aliceId, { name: 'Winter Championship' })).toEqual({
        status: 'updated',
        event: { ...created, name: 'Winter Championship' },
      });
      expect(await repository.findById(created.id)).toEqual({
        status: 'ok',
        value: { ...created, name: 'Winter Championship' },
      });
    });

    it('allows a valid capacity update', async () => {
      const created = await createEvent(aliceId);
      const result = await repository.update(created.id, aliceId, { capacity: 48 });
      expect(result.status).toBe('updated');
      if (result.status === 'updated') expect(result.event.capacity).toBe(48);
    });

    it('rejects capacity below registrations without modifying the record', async () => {
      const created = await createEvent(aliceId);
      await addRegistrations(created.id, 25);
      const before = await repository.findById(created.id);
      expect(await repository.update(created.id, aliceId, { capacity: 24 })).toEqual({
        status: 'capacity-conflict',
      });
      expect(await repository.findById(created.id)).toEqual(before);
    });

    it('rejects updates by a non-owner without modifying the record', async () => {
      const created = await createEvent(aliceId);
      expect(await repository.update(created.id, bobId, { name: 'Not allowed' })).toEqual({
        status: 'forbidden',
      });
      expect(await repository.findById(created.id)).toEqual({ status: 'ok', value: created });
    });

    it('does not mutate the database for invalid event data', async () => {
      const failure = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        expect(await repository.create({ ...validEvent, name: '' }, aliceId)).toEqual({
          status: 'failure',
        });
        expect(await eventCount()).toBe(0);
      } finally {
        failure.mockRestore();
      }
    });

    it('fails in a controlled way for BIGINT identifiers outside the safe number range', async () => {
      await pool.query(
        `INSERT INTO events
          (id, organizer_id, name, city, state, event_date, capacity, format)
         OVERRIDING SYSTEM VALUE
         VALUES ('9007199254740993', $1, 'Large ID', 'Seattle', 'WA', '2026-12-12', 32, 'League')`,
        [aliceId],
      );
      const failure = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        expect(await repository.findAll()).toEqual({ status: 'failure' });
      } finally {
        failure.mockRestore();
      }
    });

    it('preserves calendar dates independently of the configured timezone', async () => {
      const created = await createEvent(aliceId);
      const originalTimezone = process.env.TZ;
      try {
        process.env.TZ = 'Pacific/Honolulu';
        const honolulu = await repository.findById(created.id);
        process.env.TZ = 'America/Los_Angeles';
        const losAngeles = await repository.findById(created.id);
        expect(honolulu).toEqual({ status: 'ok', value: created });
        expect(losAngeles).toEqual(honolulu);
      } finally {
        if (originalTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimezone;
      }
    });

    it('preserves the HTTP status and domain response contract', async () => {
      const sessions = createSessionService();
      const aliceCookie = `trainer_session=${(await sessions.createSession(aliceId)).id}`;
      const bobCookie = `trainer_session=${(await sessions.createSession(bobId)).id}`;
      const origin = 'http://localhost:5173';
      const app = createApp(createEventService(repository), {
        sessionService: sessions,
        trustedOrigin: origin,
      });

      expect((await request(app).post('/api/events').send(validEvent)).status).toBe(401);
      const created = await request(app)
        .post('/api/events')
        .set('Cookie', aliceCookie)
        .set('Origin', origin)
        .send(validEvent);
      expect(created.status).toBe(201);
      expect(created.body.data.organizerId).toBe(aliceId);
      expect((await request(app).get(`/api/events/${created.body.data.id}`)).status).toBe(200);
      expect((await request(app).get('/api/events/999999')).status).toBe(404);

      const unauthorized = await request(app)
        .patch(`/api/events/${created.body.data.id}`)
        .set('Cookie', bobCookie)
        .set('Origin', origin)
        .send({ name: 'Not allowed' });
      expect(unauthorized.status).toBe(403);

      const invalid = await request(app)
        .patch(`/api/events/${created.body.data.id}`)
        .set('Cookie', aliceCookie)
        .set('Origin', origin)
        .send({ capacity: 0 });
      expect(invalid.status).toBe(400);

      const updated = await request(app)
        .patch(`/api/events/${created.body.data.id}`)
        .set('Cookie', aliceCookie)
        .set('Origin', origin)
        .send({ name: 'Updated through API' });
      expect(updated.status).toBe(200);
      expect(updated.body.data.name).toBe('Updated through API');

      await addRegistrations(created.body.data.id, 25);
      const capacityConflict = await request(app)
        .patch(`/api/events/${created.body.data.id}`)
        .set('Cookie', aliceCookie)
        .set('Origin', origin)
        .send({ capacity: 24 });
      expect(capacityConflict.status).toBe(409);
    });

    it('returns the established unavailable response when PostgreSQL cannot be reached', async () => {
      const unavailablePool = new Pool({
        host: '127.0.0.1',
        port: 1,
        user: 'event_test',
        database: 'event_test',
        connectionTimeoutMillis: 100,
      });
      try {
        const app = createApp(createEventService(createRepository(unavailablePool)), {
          trustedOrigin: 'http://localhost:5173',
        });
        const response = await request(app).get('/api/events');
        expect(response.status).toBe(503);
        expect(response.body.error.code).toBe('SERVICE_UNAVAILABLE');
      } finally {
        await unavailablePool.end();
      }
    });

    it('preserves capacity when registration and capacity update race', async () => {
      const created = await createEvent(aliceId);
      await addRegistrations(created.id, 25);
      const participantId = '00000000-0000-4000-8000-000000000001';
      await pool.query(
        `INSERT INTO users (id, email, display_name, password_hash)
         VALUES ($1, 'participant@example.test', 'Participant', 'test-hash')`,
        [participantId],
      );
      const [updateResult] = await Promise.all([
        repository.update(created.id, aliceId, { capacity: 24 }),
        pool.query('INSERT INTO event_registrations (event_id, user_id) VALUES ($1, $2)', [
          created.id,
          participantId,
        ]),
      ]);
      const stored = await pool.query<{ capacity: number; registered: number }>(
        'SELECT capacity, registered FROM events WHERE id = $1',
        [created.id],
      );
      expect(updateResult).toEqual({ status: 'capacity-conflict' });
      expect(stored.rows[0]?.registered).toBe(26);
      expect(stored.rows[0]?.registered).toBeLessThanOrEqual(stored.rows[0]?.capacity ?? 0);
    });

    async function createEvent(
      organizerId: string,
      input: NewEvent = validEvent,
    ): Promise<Event> {
      const result = await repository.create(input, organizerId);
      if (result.status !== 'created') {
        throw new Error(`Event creation failed with ${result.status}.`);
      }
      return result.event;
    }

    async function eventCount(): Promise<number> {
      const result = await pool.query<{ count: string }>('SELECT count(*)::text FROM events');
      return Number(result.rows[0]?.count);
    }

    async function addRegistrations(eventId: number, count: number): Promise<void> {
      const ids = Array.from({ length: count }, (_value, index) =>
        `00000000-0000-4000-8000-${String(1000 + index).padStart(12, '0')}`,
      );
      await pool.query(
        `INSERT INTO users (id, email, display_name, password_hash)
         SELECT id::uuid, id || '@example.test', 'Participant', 'test-hash'
         FROM unnest($1::text[]) AS id`,
        [ids],
      );
      await pool.query(
        `INSERT INTO event_registrations (event_id, user_id)
         SELECT $1, id::uuid FROM unnest($2::text[]) AS id`,
        [eventId, ids],
      );
    }
  });
}

defineRepositoryContract('Handwritten SQL', (pool) => new PostgresEventRepository(pool));
defineRepositoryContract('Drizzle', (pool) => new DrizzleEventRepository(pool));
