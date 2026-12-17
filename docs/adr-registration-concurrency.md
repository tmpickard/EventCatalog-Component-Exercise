# ADR: Registration lifecycle and capacity concurrency

## Status

Accepted

## Context

Registration and cancellation change both participant history and the event's
stored confirmed-registration count. Two application instances may handle
requests for the same event, while organizers can update capacity concurrently.
An in-process lock or a frontend count cannot enforce this invariant.

## Decision

PostgreSQL is authoritative. Registration, cancellation, and organizer event
updates acquire `SELECT ... FOR UPDATE` on the event row before checking or
changing registration state. At the default `READ COMMITTED` isolation level,
each operation then reads the latest committed count while holding the same
row lock. The registration trigger also changes `events.registered`
conditionally in the registration transaction, and the event check constraint
guards `registered <= capacity`.

A partial unique index permits one `CONFIRMED` registration per event/user.
Cancellation changes that row to `CANCELLED`, stamps `cancelled_at`, and
decrements the count exactly once. Repeating cancellation is a no-op. A later
registration creates a new row instead of reactivating or overwriting history.
Repeated registration returns the existing confirmed row. Full or closed
events return a typed conflict; closed means the event date is before the
database's current date.

The authenticated API exposes `PUT`, `DELETE`, and `GET
/api/events/:eventId/registration`, plus `GET /api/me/registrations`. New
registrations return `201`; already-confirmed registration, cancellation, and
repeated cancellation return `200`. Unknown events return `404`, capacity or
closed-registration conflicts return `409` with distinct error codes, missing
or invalid sessions return `401`, and database unavailability returns `503`.
Responses follow the existing `{ data: ... }` envelope. A participant can
only retrieve their own history because the user ID comes from the validated
session, never a request parameter.

Frontend mutations are pessimistic. The client never displays a new confirmed
registration based on a pending request. It consumes the response after the
database transaction commits, and invalidates participant history, event,
catalog, and organizer views. A capacity conflict refreshes both registration
status and event availability and suppresses the old availability count while
the refresh is pending. A failed operation does not leave a speculative
registration in client state.

## Consequences

- Correctness spans multiple Node.js processes because coordination and the
  unique/capacity guards live in PostgreSQL.
- Requests for one event serialize, trading some per-event write throughput
  for straightforward, auditable correctness.
- A database outage is reported separately from capacity and registration
  conflicts, with the HTTP request ID retained in structured logs.
- Cancelled history rows remain available to the participant dashboard and
  continue to prevent deleting the associated event.
- The client may briefly display a pending message during contention, but
  never presents unconfirmed registration as fact.

## Verification

The PostgreSQL integration test runs 50 independent authenticated requests
against capacity 10, expects exactly 10 creations and 40 capacity conflicts,
then verifies duplicate, cancellation, re-registration, history, and a
capacity-update race using the real database.
