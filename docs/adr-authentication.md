# ADR: Persistent authentication

## Status

Accepted

## Context

Accounts must use the existing `users` table so the UUID returned during
registration is also the identifier stored by `events.organizer_id`. The event
backend uses handwritten SQL repositories behind service contracts; auth
repositories follow that same query-layer boundary.

## Decisions

- User records, password hashes, and sessions are persisted in PostgreSQL.
  `users_email_normalized_uq` is the authoritative duplicate-email guard,
  including for concurrent registrations.
- Passwords are human-chosen, low-entropy secrets. They are hashed with
  Argon2id using a per-password salt and deliberately expensive parameters to
  make offline guessing costly.
- Session tokens are 256-bit cryptographically random values, not human-chosen
  secrets. The server stores only their SHA-256 digest; a fast cryptographic
  hash permits deterministic lookup and brute-force preimage search is
  infeasible at this entropy. The raw value is sent only in an HTTP-only
  `trainer_session` cookie and is never logged.
- Sessions last 24 hours. Every lookup checks expiry in PostgreSQL, and logout
  deletes the corresponding hash. A foreign key prevents sessions from
  referencing missing accounts.
- Browser state is held in one React context. The cookie remains browser-only;
  verification results are guarded against stale responses. Cross-tab
  notifications carry no identity or credentials and prompt backend
  verification.
- Registration and login require an exact trusted Origin; logout verifies that
  same Origin before revoking a valid session. Development allows the Vite
  `localhost` and `127.0.0.1` origins, while production requires an explicitly
  configured HTTPS origin.
  Cookies are HttpOnly, SameSite=Strict, scoped to `/`, and Secure in
  production HTTPS configuration. The Vite `/api` proxy keeps local requests
  same-origin.

## Consequences

Apply `database/migrations/0002_persistent_sessions.sql` after the existing
`users` schema is installed. The API continues returning only the public user
fields. Frontend route protection improves navigation UX; backend middleware
and ownership checks remain the authorization boundary.
