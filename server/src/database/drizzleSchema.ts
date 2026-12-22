import {
  bigint,
  check,
  char,
  date,
  foreignKey,
  integer,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    email: varchar('email', { length: 254 }).notNull(),
    displayName: varchar('display_name', { length: 60 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('users_email_nonblank', sql`btrim(${table.email}) <> ''`),
    check('users_display_name_nonblank', sql`btrim(${table.displayName}) <> ''`),
    check('users_password_hash_nonblank', sql`btrim(${table.passwordHash}) <> ''`),
    uniqueIndex('users_email_normalized_uq').on(sql`lower(btrim(${table.email}))`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'sessions_user_id_fkey',
      columns: [table.userId],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
    check('sessions_token_hash_nonblank', sql`btrim(${table.tokenHash}) <> ''`),
    check('sessions_expiration_after_creation', sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

export const events = pgTable(
  'events',
  {
    id: bigint('id', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
    organizerId: uuid('organizer_id').notNull(),
    name: varchar('name', { length: 150 }).notNull(),
    city: varchar('city', { length: 100 }).notNull(),
    state: char('state', { length: 2 }).notNull(),
    date: date('event_date', { mode: 'string' }).notNull(),
    capacity: integer('capacity').notNull(),
    registered: integer('registered').notNull().default(0),
    format: varchar('format', { length: 20 }).notNull(),
    lifecycleStatus: varchar('lifecycle_status', { length: 24 })
      .notNull()
      .default('REGISTRATION_OPEN'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'events_organizer_id_fkey',
      columns: [table.organizerId],
      foreignColumns: [users.id],
    }).onDelete('restrict'),
    check('events_name_nonblank', sql`btrim(${table.name}) <> ''`),
    check('events_city_nonblank', sql`btrim(${table.city}) <> ''`),
    check('events_state_nonblank', sql`btrim(${table.state}) <> ''`),
    check('events_capacity_positive', sql`${table.capacity} > 0`),
    check('events_registered_nonnegative', sql`${table.registered} >= 0`),
    check('events_registered_within_capacity', sql`${table.registered} <= ${table.capacity}`),
    check(
      'events_format_supported',
      sql`${table.format} IN ('League', 'Tournament', 'Casual')`,
    ),
  ],
);

export const eventRegistrations = pgTable(
  'event_registrations',
  {
    id: bigint('id', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
    eventId: bigint('event_id', { mode: 'bigint' }).notNull(),
    userId: uuid('user_id').notNull(),
    registeredAt: timestamp('registered_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    status: varchar('status', { length: 20 }).notNull().default('CONFIRMED'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'event_registrations_status_supported',
      sql`${table.status} IN ('CONFIRMED', 'WAITLISTED', 'CANCELLED')`,
    ),
    check(
      'event_registrations_cancellation_timestamp_consistent',
      sql`(${table.status} IN ('CONFIRMED', 'WAITLISTED') AND ${table.cancelledAt} IS NULL)
        OR (${table.status} = 'CANCELLED' AND ${table.cancelledAt} IS NOT NULL)`,
    ),
    uniqueIndex('event_registrations_one_active_per_user_event_uq')
      .on(table.eventId, table.userId)
      .where(sql`${table.status} IN ('CONFIRMED', 'WAITLISTED')`),
    index('event_registrations_user_history_idx')
      .on(table.userId, table.registeredAt, table.id),
    index('event_registrations_event_user_history_idx')
      .on(table.eventId, table.userId, table.registeredAt, table.id),
    index('event_registrations_waitlist_fifo_idx')
      .on(table.eventId, table.id)
      .where(sql`${table.status} = 'WAITLISTED'`),
    foreignKey({
      name: 'event_registrations_event_id_fkey',
      columns: [table.eventId],
      foreignColumns: [events.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'event_registrations_user_id_fkey',
      columns: [table.userId],
      foreignColumns: [users.id],
    }).onDelete('restrict'),
  ],
);

export const eventCreationIdempotency = pgTable(
  'event_creation_idempotency',
  {
    organizerId: uuid('organizer_id').notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    responseBody: jsonb('response_body'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'event_creation_idempotency_pkey',
      columns: [table.organizerId, table.idempotencyKey],
    }),
    index('event_creation_idempotency_expires_at_idx').on(table.expiresAt),
    foreignKey({
      name: 'event_creation_idempotency_organizer_id_fkey',
      columns: [table.organizerId],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
    check('event_creation_idempotency_key_nonblank', sql`btrim(${table.idempotencyKey}) <> ''`),
    check('event_creation_idempotency_hash_length', sql`length(${table.requestHash}) = 64`),
    check(
      'event_creation_idempotency_expiration_after_creation',
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);
