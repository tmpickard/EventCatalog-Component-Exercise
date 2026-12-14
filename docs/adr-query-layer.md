# ADR: PostgreSQL query layer

## Status

Accepted

## Context

The backend already has a handwritten PostgreSQL repository using the `pg` connection pool. Its existing schema is maintained in `database/schema.sql`; it includes generated-always BIGINT identifiers, UUID foreign keys, a calendar DATE, timestamp-with-time-zone columns, named checks and constraints, a normalized-email unique index, and a registration trigger. Updates must serialize with registration changes to preserve the capacity invariant and enforce organizer ownership.

The service and HTTP layers expose domain objects and repository result statuses. Replacing those contracts or applying a generated schema to an existing database would risk API or data compatibility.

## Decision

Support both handwritten SQL and Drizzle repositories behind the existing `EventRepository` contract. Select the backend once at process startup with `EVENT_REPOSITORY=sql` or `EVENT_REPOSITORY=drizzle`; both use the same `DATABASE_URL`, `pg.Pool`, database schema, event service, and API routes. The legacy `EVENT_STORAGE=postgres` setting remains an alias for the SQL implementation when `EVENT_REPOSITORY` is absent.

`server/src/database/drizzleSchema.ts` maps the existing tables and database constraints. It is a typed description only: startup does not generate or apply migrations. BIGINT identifiers remain `bigint` in Drizzle queries and are converted to the public numeric event ID only after a safe-integer check. PostgreSQL DATE uses Drizzle's string mode to preserve the calendar date. UUIDs remain strings, and timestamp-with-time-zone values are represented as JavaScript `Date` instances in the schema even though those timestamps are not part of the public event object.

Repository reads map database rows to the existing `Event` domain type. Updates acquire a row lock inside a database transaction before checking the organizer and registered count, and perform the update before committing. This uses the same event-row lock as the registration trigger and prevents a stale read from bypassing the database capacity invariant. Database constraints remain the final guard.

## Consequences

- The API and service do not expose Drizzle query or inferred table types.
- Existing records are not modified by introducing the mapping; schema changes remain an explicit database operation.
- Both persistence implementations can be run against the same disposable PostgreSQL schema through shared behavioral contract tests.
- Drizzle offers typed query construction, but the repository still validates numeric conversions and mapped domain invariants at runtime.
- The handwritten SQL repository remains available as a comparison and fallback. Maintaining two implementations adds test and maintenance cost.
- The registration-maintenance trigger is an existing database behavior that Drizzle schema declarations do not model or replace.
