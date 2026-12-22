import { createHash } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  isEventFormat,
  isEventLifecycleStatus,
  type Event,
  type NewEvent,
} from '../types/event.js';
import type { CreateEventResult } from './EventRepository.js';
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
  format: string;
  lifecycle_status: string;
}

interface IdempotencyRow extends QueryResultRow {
  request_hash: string;
  response_body: unknown;
}

function requestHash(input: NewEvent): string {
  return createHash('sha256')
    .update(JSON.stringify([
      input.name,
      input.city,
      input.state,
      input.date,
      input.capacity,
      input.format,
    ]))
    .digest('hex');
}

function toEvent(row: DatabaseEventRow): Event {
  const id = Number(row.id);
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    !Number.isSafeInteger(row.capacity) ||
    !Number.isSafeInteger(row.registered) ||
    row.capacity <= 0 ||
    row.registered < 0 ||
    row.registered > row.capacity ||
    !isEventFormat(row.format)
  ) {
    throw new Error('Invalid event returned from persistence.');
  }
  return {
    id,
    organizerId: row.organizer_id,
    name: row.name,
    city: row.city,
    state: row.state,
    date: row.date,
    capacity: row.capacity,
    registered: row.registered,
    format: row.format,
    ...(isEventLifecycleStatus(row.lifecycle_status)
      ? { lifecycleStatus: row.lifecycle_status }
      : {}),
  };
}

function toStoredEvent(value: unknown): Event {
  if (!isRecord(value)) {
    throw new Error('Invalid idempotency response stored in persistence.');
  }
  const event = value;
  if (
    typeof event.id !== 'number' ||
    !Number.isSafeInteger(event.id) ||
    event.id <= 0 ||
    typeof event.organizerId !== 'string' ||
    typeof event.name !== 'string' ||
    typeof event.city !== 'string' ||
    typeof event.state !== 'string' ||
    typeof event.date !== 'string' ||
    typeof event.capacity !== 'number' ||
    !Number.isSafeInteger(event.capacity) ||
    event.capacity <= 0 ||
    typeof event.registered !== 'number' ||
    !Number.isSafeInteger(event.registered) ||
    event.registered < 0 ||
    event.registered > event.capacity ||
    !isEventFormat(event.format) ||
    (event.lifecycleStatus !== undefined &&
      !isEventLifecycleStatus(event.lifecycleStatus))
  ) {
    throw new Error('Invalid idempotency response stored in persistence.');
  }
  return {
    id: event.id,
    organizerId: event.organizerId,
    name: event.name,
    city: event.city,
    state: event.state,
    date: event.date,
    capacity: event.capacity,
    registered: event.registered,
    format: event.format,
    ...(isEventLifecycleStatus(event.lifecycleStatus)
      ? { lifecycleStatus: event.lifecycleStatus }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function createIdempotentEvent(
  pool: Pool,
  input: NewEvent,
  organizerId: string,
  idempotencyKey: string,
): Promise<CreateEventResult> {
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const hash = requestHash(input);
    await client.query(
      `DELETE FROM event_creation_idempotency
       WHERE organizer_id = $1 AND idempotency_key = $2 AND expires_at <= CURRENT_TIMESTAMP`,
      [organizerId, idempotencyKey],
    );
    const reserved = await client.query(
      `INSERT INTO event_creation_idempotency
         (organizer_id, idempotency_key, request_hash, response_body, expires_at)
       VALUES ($1, $2, $3, NULL, CURRENT_TIMESTAMP + INTERVAL '24 hours')
       ON CONFLICT (organizer_id, idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [organizerId, idempotencyKey, hash],
    );

    if (reserved.rowCount === 0) {
      const existing = await client.query<IdempotencyRow>(
        `SELECT request_hash, response_body
         FROM event_creation_idempotency
         WHERE organizer_id = $1 AND idempotency_key = $2
         FOR UPDATE`,
        [organizerId, idempotencyKey],
      );
      const record = existing.rows[0];
      if (record === undefined) throw new Error('Idempotency record disappeared during creation.');
      if (record.request_hash !== hash) {
        await client.query('COMMIT');
        return { status: 'idempotency-conflict' };
      }
      const event = toStoredEvent(record.response_body);
      await client.query('COMMIT');
      return { status: 'created', event };
    }

    const inserted = await client.query<DatabaseEventRow>(
      `INSERT INTO events
         (organizer_id, name, city, state, event_date, capacity, format, lifecycle_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'DRAFT')
       RETURNING id::text, organizer_id::text, name, city, state,
         event_date::text AS date, capacity, registered, format, lifecycle_status`,
      [organizerId, input.name, input.city, input.state, input.date, input.capacity, input.format],
    );
    const row = inserted.rows[0];
    if (row === undefined) throw new Error('Missing returned event row.');
    const event = toEvent(row);
    await client.query(
      `UPDATE event_creation_idempotency
       SET response_body = $3::jsonb
       WHERE organizer_id = $1 AND idempotency_key = $2`,
      [organizerId, idempotencyKey, JSON.stringify(event)],
    );
    await client.query('COMMIT');
    return { status: 'created', event };
  } catch (error: unknown) {
    if (client !== undefined) await rollback(client);
    const code = getErrorCode(error);
    const constraint = getErrorConstraint(error);
    if (code === '23503' && constraint === 'events_organizer_id_fkey') {
      return { status: 'organizer-not-found' };
    }
    log('error', {
      operation: 'event.create',
      errorCode: code !== undefined && isConnectionFailure(code)
        ? 'DATABASE_UNAVAILABLE'
        : 'DATABASE_OPERATION_FAILED',
      ...(code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? { databaseCode: code } : {}),
      ...(error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)
        ? { errorType: error.name }
        : {}),
    }, 'Idempotent event creation failed');
    return {
      status: code !== undefined && isConnectionFailure(code) ? 'unavailable' : 'failure',
    };
  } finally {
    client?.release();
  }
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    log('error', {
      operation: 'event.create.rollback',
      errorCode: 'DATABASE_ROLLBACK_FAILED',
    }, 'Unable to roll back event creation transaction');
  }
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string') return error.code;
  return undefined;
}

function getErrorConstraint(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'constraint' in error &&
    typeof error.constraint === 'string') return error.constraint;
  return undefined;
}

function isConnectionFailure(code: string): boolean {
  return code.startsWith('08') || [
    '57P01', '57P02', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET',
    'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND',
  ].includes(code);
}
