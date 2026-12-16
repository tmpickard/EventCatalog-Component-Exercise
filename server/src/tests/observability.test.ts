import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app.js';
import { createStructuredLogger } from '../observability/logger.js';
import { getRequestId, runWithRequestContext } from '../observability/requestContext.js';
import { createSessionService } from '../services/sessionService.js';
import { createUserService } from '../services/userService.js';

const trustedOrigin = 'http://localhost:5173';

describe('observability', () => {
  it('emits parseable JSON and redacts nested credentials and exception details', async () => {
    const records: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        records.push(chunk.toString('utf8'));
        callback();
      },
    });
    const testLogger = createStructuredLogger(destination, 'info');
    const fixturePassword = 'synthetic-observability-password-7f6a';
    const fixtureHash = 'synthetic-password-hash-31b9';
    const fixtureToken = 'synthetic-session-token-85ad';
    const fixtureDatabaseUrl = 'postgresql://synthetic:secret@db.invalid/test';
    const unexpected = Object.assign(new Error(fixturePassword), {
      cause: { passwordHash: fixtureHash, token: fixtureToken },
      connectionString: fixtureDatabaseUrl,
    });

    testLogger.info({
      operation: 'auth.redaction.test',
      requestId: 'req-00000000-0000-4000-8000-000000000001',
      auth: {
        password: fixturePassword,
        nested: { passwordHash: fixtureHash, sessionToken: fixtureToken },
      },
      databaseUrl: fixtureDatabaseUrl,
      err: unexpected,
    }, 'Synthetic authentication diagnostic');
    await new Promise<void>((resolve) => testLogger.flush(() => resolve()));

    assert.equal(records.length, 1);
    const record = JSON.parse(records[0] ?? '') as Record<string, unknown>;
    assert.equal(typeof record.timestamp, 'string');
    assert.equal(typeof record.level, 'string');
    assert.equal(record.service, 'event-api');
    assert.equal(record.message, 'Synthetic authentication diagnostic');
    assert.equal(record.operation, 'auth.redaction.test');
    const serialized = JSON.stringify(record);
    const secrets: Array<[string, string]> = [
      ['password', fixturePassword],
      ['password hash', fixtureHash],
      ['session token', fixtureToken],
      ['database URL', fixtureDatabaseUrl],
    ];
    for (const [name, secret] of secrets) {
      assert.equal(serialized.includes(secret), false, `${name} leaked`);
    }
    assert.match(serialized, /\[REDACTED\]/);
  });

  it('filters records according to the configured severity level', async () => {
    const records: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        records.push(chunk.toString('utf8'));
        callback();
      },
    });
    const previousLevel = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'warn';
    const testLogger = createStructuredLogger(destination);
    if (previousLevel === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = previousLevel;

    testLogger.info({ operation: 'test.level' }, 'Filtered information');
    testLogger.warn({ operation: 'test.level' }, 'Warning retained');
    await new Promise<void>((resolve) => testLogger.flush(() => resolve()));

    assert.equal(records.length, 1);
    assert.equal(JSON.parse(records[0] ?? '').message, 'Warning retained');
  });

  it('isolates request context across concurrent asynchronous work', async () => {
    const observed = await Promise.all([
      runWithRequestContext('req-first', async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return getRequestId();
      }),
      runWithRequestContext('req-second', async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return getRequestId();
      }),
    ]);

    assert.deepEqual(observed, ['req-first', 'req-second']);
    assert.equal(getRequestId(), undefined);
  });

  it('returns independent identifiers for successful and failed HTTP requests', async () => {
    const app = createApp(undefined, {
      trustedOrigin,
      userService: createUserService(),
      sessionService: createSessionService(),
    });
    const [success, missing] = await Promise.all([
      request(app).get('/api/events/17').set('X-Request-ID', 'req-client-controlled'),
      request(app).get('/does-not-exist'),
    ]);

    const successId = success.headers['x-request-id'];
    const missingId = missing.headers['x-request-id'];
    assert.ok(successId);
    assert.ok(missingId);
    assert.match(successId, /^req-[0-9a-f-]{36}$/i);
    assert.match(missingId, /^req-[0-9a-f-]{36}$/i);
    assert.notEqual(successId, missingId);
    assert.notEqual(successId, 'req-client-controlled');
    assert.equal(success.status, 200);
    assert.equal(missing.status, 404);
  });

  it('exposes bounded aggregate request and database metrics', async () => {
    const app = createApp();
    const response = await request(app).get('/api/metrics');

    assert.equal(response.status, 200);
    assert.equal(typeof response.body.totalRequests, 'number');
    assert.equal(typeof response.body.activeRequests, 'number');
    assert.equal(typeof response.body.requestDuration.p95Ms, 'number');
    assert.ok(response.body.databaseDuration['event.findAll']);
    assert.equal(JSON.stringify(response.body).includes('requestId'), false);
  });

  it('does not log synthetic authentication credentials on a failed login', async () => {
    const app = createApp(undefined, {
      trustedOrigin,
      userService: createUserService(),
      sessionService: createSessionService(),
    });
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', trustedOrigin)
      .send({
        email: 'redaction-fixture@example.invalid',
        password: 'synthetic-login-password-e4c8',
      });

    assert.equal(response.status, 401);
    assert.ok(response.headers['x-request-id']);
    assert.match(response.headers['x-request-id'], /^req-[0-9a-f-]{36}$/i);
    assert.equal(JSON.stringify(response.body).includes('synthetic-login-password-e4c8'), false);
  });
});
