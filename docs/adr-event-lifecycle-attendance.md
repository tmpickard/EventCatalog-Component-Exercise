# ADR: Event lifecycle and participant attendance

## Status

Accepted

## Decision

Event lifecycle is stored on the event and transitions are performed only by
the authenticated event organizer through a PostgreSQL transaction. The event
row is locked before checking the transition, its time conditions, or
attendance readiness. Every successful transition is written to the audit
table in the same transaction. Invalid transitions return a conflict without
changing the event.

Attendance is a separate one-to-one relation keyed by registration ID.
Registration continues to represent a participant's position and retains its
existing capacity triggers. Attendance can move to `NO_SHOW` while its
registration is forfeited, leaving both registration history and attendance
history available. Attendance and lifecycle audit entries are appended in the
same transaction as the business operation; database triggers reject audit
updates and deletes.

PostgreSQL event-row locks serialize check-in, finalization, and lifecycle
changes across API instances. Check-in and finalization use the same lock order
(event, then registration/attendance rows), and finalization updates attendance,
forfeits positions, promotes the existing FIFO waitlist, and records the
finalization timestamp atomically. Initial and replacement finalization are
idempotent. Replacement no-shows do not start a second promotion cycle.

The championship schedule is interpreted as UTC because the current event
model has a calendar date but no venue timezone. Original check-in is open
from 09:00 inclusive until 10:00 exclusive. Replacement check-in is open from
10:05 inclusive until 10:15 exclusive. Time comparisons use the backend
injected clock, while persisted deadlines and operation timestamps are
`TIMESTAMPTZ`. A future change that collects venue timezones must update this
decision and migrate schedule calculation rather than relying on browser
timezone settings.

Events created through the API start in `DRAFT`. Existing events are migrated
to `REGISTRATION_OPEN` to preserve their prior registration availability.
Ordinary registration and waitlist entry are accepted only in
`REGISTRATION_OPEN`; replacements promoted during initial finalization are
the narrowly scoped exception.

## Consequences

- Correctness does not depend on frontend state, browser clocks, or
  process-local locks.
- The application deploys no scheduler or background service; an authorized
  organizer explicitly finalizes each attendance window.
- Existing production events remain open after migration, while newly created
  events must move through the lifecycle.
- Organizer roster and audit-history reads are event-owner authorized.
- Append-only history is transactionally consistent with committed business
  changes and cannot record operations that later roll back.
