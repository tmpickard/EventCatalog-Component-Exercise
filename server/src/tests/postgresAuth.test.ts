import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Pool } from 'pg';
import { createApp } from '../app.js';
import { PostgresSessionRepository } from '../repositories/PostgresSessionRepository.js';
import { PostgresUserRepository } from '../repositories/PostgresUserRepository.js';
import { hashSessionToken, createSessionService } from '../services/sessionService.js';
import { createUserService } from '../services/userService.js';
import { createEventService } from '../services/eventService.js';
import { PostgresEventRepository } from '../repositories/PostgresEventRepository.js';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL ?? process.env.EVENTS_TEST_DATABASE_URL;
const origin = 'http://localhost:5173';
const validRegistration = {
  email: 'organizer@example.test',
  displayName: 'Seattle Organizer',
  password: 'Example-Only-Password-2026!',
};
const validLogin = {
  email: validRegistration.email,
  password: validRegistration.password,
};
const validEvent = {
  name: 'Seattle Winter League',
  city: 'Seattle',
  state: 'WA',
  date: '2026-12-12',
  capacity: 24,
  format: 'League',
};

let adminPool: Pool;
let pool: Pool;
let schemaName: string;

function createPersistentApp(databasePool: Pool) {
  return createApp(
    createEventService(new PostgresEventRepository(databasePool)),
    {
      userService: createUserService(() => new Date(), new PostgresUserRepository(databasePool)),
      sessionService: createSessionService(
        Date.now,
        new PostgresSessionRepository(databasePool),
      ),
      trustedOrigin: origin,
      secureCookies: false,
    },
  );
}

function cookieFrom(response: request.Response): string {
  const cookie = response.headers['set-cookie']?.[0];
  if (cookie === undefined) throw new Error('Expected session cookie.');
  return cookie.split(';', 1)[0]!;
}

function rawToken(cookie: string): string {
  return cookie.slice('trainer_session='.length);
}

describe.skipIf(databaseUrl === undefined)('PostgreSQL authentication integration', () => {
  beforeAll(async () => {
    if (databaseUrl === undefined) return;
    const parsedUrl = new URL(databaseUrl);
    if (!/_test(?:$|_)/i.test(decodeURIComponent(parsedUrl.pathname))) {
      throw new Error('AUTH_TEST_DATABASE_URL must point to a disposable database with "_test" in its name.');
    }

    schemaName = `event_auth_test_${process.pid}_${randomBytes(4).toString('hex')}`;
    adminPool = new Pool({ connectionString: databaseUrl });
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
    pool = new Pool({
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
    await pool.query(schema);
    await pool.query(sessionsMigration);
    await pool.query(attendanceMigration);
  });

  beforeEach(async () => {
    if (pool === undefined) return;
    await pool.query(
      'TRUNCATE sessions, event_registrations, events, users RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    await pool?.end();
    if (schemaName !== undefined) await adminPool?.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await adminPool?.end();
  });

  it('1. persists a valid account in PostgreSQL', async () => {
    const app = createPersistentApp(pool);
    const response = await request(app)
      .post('/api/auth/register')
      .set('Origin', origin)
      .send(validRegistration);
    const stored = await pool.query('SELECT id, email FROM users');

    expect(response.status).toBe(201);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].id).toBe(response.body.data.id);
    expect(stored.rows[0].email).toBe(validRegistration.email);
  });

  it('2. rejects duplicate normalized addresses', async () => {
    const app = createPersistentApp(pool);
    await request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration);
    const duplicate = await request(app).post('/api/auth/register')
      .set('Origin', origin)
      .send({ ...validRegistration, email: ' ORGANIZER@EXAMPLE.TEST ' });

    expect(duplicate.status).toBe(409);
  });

  it('3. permits exactly one account in concurrent duplicate registrations', async () => {
    const app = createPersistentApp(pool);
    const responses = await Promise.all([
      request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration),
      request(app).post('/api/auth/register')
        .set('Origin', origin)
        .send({ ...validRegistration, email: ' ORGANIZER@EXAMPLE.TEST ' }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(Number((await pool.query('SELECT count(*) FROM users')).rows[0].count)).toBe(1);
  });

  it('4. stores Argon2id hashes and omits credentials from API responses', async () => {
    const app = createPersistentApp(pool);
    const response = await request(app).post('/api/auth/register')
      .set('Origin', origin).send(validRegistration);
    const stored = await pool.query('SELECT password_hash FROM users');

    expect(stored.rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(stored.rows[0].password_hash).not.toContain(validRegistration.password);
    expect(response.body.data).not.toHaveProperty('passwordHash');
  });

  it('5. authenticates and issues the protected 24-hour cookie', async () => {
    const app = createPersistentApp(pool);
    await request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration);
    const response = await request(app).post('/api/auth/login')
      .set('Origin', origin).send(validLogin);
    const cookieHeader = response.headers['set-cookie']?.[0] ?? '';

    expect(response.status).toBe(200);
    expect(cookieHeader).toMatch(/HttpOnly/i);
    expect(cookieHeader).toMatch(/SameSite=Strict/i);
    expect(cookieHeader).toMatch(/Max-Age=86400/i);
  });

  it('6. rejects an incorrect password with generic credentials response', async () => {
    const app = createPersistentApp(pool);
    await request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration);
    const response = await request(app).post('/api/auth/login')
      .set('Origin', origin)
      .send({ email: validRegistration.email, password: 'Incorrect-Password-123!' });

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe('Invalid email or password.');
  });

  it('7. persists only the cryptographic session-token hash', async () => {
    const app = createPersistentApp(pool);
    await request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration);
    const login = await request(app).post('/api/auth/login')
      .set('Origin', origin).send(validLogin);
    const token = rawToken(cookieFrom(login));
    const stored = await pool.query('SELECT token_hash FROM sessions');

    expect(stored.rows[0].token_hash).toBe(hashSessionToken(token));
    expect(stored.rows[0].token_hash).not.toBe(token);
    expect(JSON.stringify(stored.rows)).not.toContain(token);
  });

  it('8. restores an unexpired session after constructing a new backend app', async () => {
    const firstApp = createPersistentApp(pool);
    const registered = await request(firstApp).post('/api/auth/register')
      .set('Origin', origin).send(validRegistration);
    const login = await request(firstApp).post('/api/auth/login')
      .set('Origin', origin).send(validLogin);
    const restartedApp = createPersistentApp(pool);
    const identity = await request(restartedApp).get('/api/auth/me').set('Cookie', cookieFrom(login));

    expect(identity.status).toBe(200);
    expect(identity.body.data.id).toBe(registered.body.data.id);
  });

  it('9. rejects an expired persisted session', async () => {
    const app = createPersistentApp(pool);
    await request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration);
    const login = await request(app).post('/api/auth/login')
      .set('Origin', origin).send(validLogin);
    await pool.query(
      `UPDATE sessions
       SET created_at = CURRENT_TIMESTAMP - interval '2 seconds',
           expires_at = CURRENT_TIMESTAMP - interval '1 second'
       WHERE token_hash = $1`,
      [hashSessionToken(rawToken(cookieFrom(login)))]);

    expect((await request(app).get('/api/auth/me').set('Cookie', cookieFrom(login))).status).toBe(401);
  });

  it('10. rejects a session after confirmed logout revocation', async () => {
    const app = createPersistentApp(pool);
    await request(app).post('/api/auth/register').set('Origin', origin).send(validRegistration);
    const login = await request(app).post('/api/auth/login')
      .set('Origin', origin).send(validLogin);
    const cookie = cookieFrom(login);
    const logout = await request(app).post('/api/auth/logout')
      .set('Origin', origin).set('Cookie', cookie);

    expect(logout.status).toBe(204);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('11. stores the registering organizer UUID on database-owned events', async () => {
    const app = createPersistentApp(pool);
    const registration = await request(app).post('/api/auth/register')
      .set('Origin', origin).send(validRegistration);
    const login = await request(app).post('/api/auth/login')
      .set('Origin', origin).send(validLogin);
    const event = await request(app).post('/api/events')
      .set('Origin', origin).set('Cookie', cookieFrom(login)).send(validEvent);
    const stored = await pool.query('SELECT organizer_id::text FROM events WHERE id = $1',
      [event.body.data.id]);

    expect(event.status).toBe(201);
    expect(stored.rows[0].organizer_id).toBe(registration.body.data.id);
  });

  it('12. reports database connection failures as 503', async () => {
    const unavailablePool = new Pool({
      host: '127.0.0.1',
      port: 1,
      user: 'auth_test',
      database: 'auth_test',
      connectionTimeoutMillis: 100,
    });
    try {
      const app = createApp(undefined, {
        userService: createUserService(() => new Date(), new PostgresUserRepository(unavailablePool)),
        sessionService: createSessionService(Date.now, new PostgresSessionRepository(unavailablePool)),
        trustedOrigin: origin,
      });
      const response = await request(app).post('/api/auth/register')
        .set('Origin', origin).send(validRegistration);

      expect(response.status).toBe(503);
    } finally {
      await unavailablePool.end();
    }
  });

  it('13. rejects persisted sessions that reference nonexistent users', async () => {
    await expect(pool.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP + interval '1 hour')`,
      [randomBytes(32).toString('hex'), '99999999-9999-4999-8999-999999999999'],
    )).rejects.toMatchObject({ code: '23503' });
  });
});
