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

One `event_registrations` table represents confirmed, waitlisted, and cancelled
participation. This preserves participant history in one place, simplifies
event/user queries, and keeps foreign-key integrity shared. A partial unique
index on `(event_id, user_id)` for either active status guarantees one active
membership. Cancelled history remains immutable; re-registration creates a
fresh row. Separate waitlist storage would require unions for participant
history and cross-table coordination to prevent simultaneous confirmed and
waitlisted rows; the shared relation makes that invariant a normal unique
index and avoids duplicating lifecycle and foreign-key rules.

Waitlist ordering uses the immutable, database-generated registration `id`.
PostgreSQL timestamps have microsecond precision and can still tie; the insert
timestamp is captured with `clock_timestamp()` after the event lock is held.
The generated ID remains the authoritative ordering value and deterministic
tie-breaker, and persists across restarts. The timestamp remains the
human-readable join time; the generated ID is the persistent ordering value,
while a displayed position is calculated from currently active waitlisted
rows and changes as the queue changes.
Joining locks the event first, so concurrent arrivals are sequenced only after
the preceding join has completed its event-row lock acquisition.

Confirmed cancellation and FIFO promotion commit in one transaction.
Capacity increases and event-date changes run the same promotion routine in a
database trigger. A closed event (date before the database's current date)
retains its waitlist but does not promote. Reopening by moving the event date
to an eligible future date promotes existing members in order until capacity
is full. Direct registration cannot bypass an existing queue; joining is only
allowed for a full, eligible event. Rejoining after leaving creates a new ID
at the back of the queue.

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
