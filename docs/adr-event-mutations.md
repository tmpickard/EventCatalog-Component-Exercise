# ADR: Organizer event mutations and synchronization

## Status

Accepted

## Decision

Organizer pages use the existing cookie-backed authentication and the existing
event service/repository contracts. `GET /api/organizer/events` derives its
organizer filter exclusively from the authenticated session. Creation and
partial editing remain server-authoritative: the browser validates for
usability, submits only changed fields for edits, and renders the complete
event representation returned by the API.

After a confirmed create or update, the API client emits one
`events:mutated` notification. Mounted catalog, detail, and organizer hooks
refetch their resources. A new request generation invalidates any older
outstanding GET before it can update visible data. Failed mutations do not
emit notifications or replace previously loaded data. This intentionally
uses the existing custom hooks rather than introducing another query cache.

POST requests include a random `Idempotency-Key`. PostgreSQL stores the
organizer-scoped key, SHA-256 hash of normalized permitted fields, and original
created event response in the same transaction as the event row. Equivalent
retries return the stored response; different input under the same key returns
409. Concurrent requests serialize through the composite primary key. The
in-memory repository implements the same API behavior for local development,
but durable retry guarantees require a PostgreSQL repository.

Idempotency records are valid for 24 hours. An expired record is eligible for
removal and key reuse; an expired row is removed when that organizer reuses
that key. Operators may also periodically delete expired rows in batches:

```sql
DELETE FROM event_creation_idempotency
WHERE expires_at <= CURRENT_TIMESTAMP;
```

The stored response is independent of the event's later edits and is not a
second event record. Event persistence remains authoritative for current
resource reads. The idempotency record only replays the original creation
confirmation during its lifetime.

## Consequences

- Creation and editing do not use optimistic updates; only successful server
  responses trigger synchronization.
- A network failure during creation can be retried with the same key without
  creating a duplicate. The browser does not automatically retry POST.
- The database migration `0003_event_creation_idempotency.sql` must be applied
  to existing installations before enabling PostgreSQL-backed mutations.
- A 409 capacity conflict reloads the server event while retaining form input,
  so the organizer can revise the proposed capacity explicitly.
