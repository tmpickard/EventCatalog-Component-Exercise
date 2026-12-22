# Event Catalog React Exercise

[![Continuous Integration](https://github.com/tmpickard/EventCatalog-Component-Exercise/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tmpickard/EventCatalog-Component-Exercise/actions/workflows/ci.yml)

This project demonstrates a React event catalog backed by an Express REST API and PostgreSQL. It focuses on reusable component design, typed API communication, asynchronous request lifecycle handling, filtering, and route-based event details.

The purpose of this repository is to serve as a learning project that can evolve over time into a stronger portfolio artifact. Each feature is intentionally structured to show thoughtful React patterns, reusable components, and a clear path for continued expansion.

## Why this project is valuable

This exercise is ideal for resume-building because it showcases:

- React component architecture
- State and event handling with hooks
- Reusable UI patterns
- Client-side filtering and summary logic
- Route-based navigation between views
- Database-backed event records
- Accessible loading, refresh, empty, and error states

These are all common skills employers look for in front-end developers and can be described clearly in interviews and portfolio narratives.

## Project overview

The application provides an event management dashboard where users can:

- View a list of events
- See each event's key details
- Filter events by status and type
- Review summary metrics for the currently visible dataset
- Navigate directly to event details
- Search, filter, and sort records retrieved from the backend

This gives the project a realistic product feel while remaining small enough to learn from and iterate on quickly.

## Docker Compose quick start

The containerized stack requires Git, Docker, and Docker Compose. It does not
require a host-installed Node.js or PostgreSQL.

```bash
cp .env.example .env
# Edit .env and replace the example database credentials.
docker compose up --build
```

Compose waits for migrations to complete successfully before starting the
backend. In another terminal, run bounded container health, homepage, and
frontend API-proxy checks with `node scripts/smoke-compose.mjs`.

Open `http://localhost:8080`. The frontend and `/api` requests share the same
origin, so the HTTP-only session cookie continues to work. The database is
internal to the Compose network and does not publish a host port.

The Compose stack contains:

- `frontend`: production React assets served by Nginx
- `backend`: compiled Express/TypeScript API
- `database`: PostgreSQL with a named `postgres_data` volume
- `migrations`: a short-lived migration runner

The migration runner applies all version-controlled migrations in order,
including `0006_event_lifecycle_attendance.sql`. It records checksums
in `schema_migrations`, recognizes previously applied migrations, and exits
nonzero if a migration fails. The backend does not start until the migration
service completes successfully.

### Environment configuration

Copy `.env.example` to `.env` before starting. Actual credentials belong only
in `.env`, which is ignored by Git. `DATABASE_URL` must use the Compose service
name `database`, not `localhost`, for container-to-container access.

The supported variables are:

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `development` for local HTTP or `production` for HTTPS deployments |
| `PORT` | Backend listener port inside the container |
| `DATABASE_URL` | PostgreSQL connection string for the backend and migration runner |
| `POSTGRES_DB` | Database name created by PostgreSQL |
| `POSTGRES_USER` | PostgreSQL role |
| `POSTGRES_PASSWORD` | PostgreSQL credential |
| `SESSION_TTL_SECONDS` | Server-enforced session lifetime |
| `APP_ORIGIN` | Exact trusted browser origin |
| `LOG_LEVEL` | `debug`, `info`, `warn`, or `error` |
| `FRONTEND_PORT` | Host port for the frontend |

The local Compose configuration uses `NODE_ENV=development`,
`APP_ORIGIN=http://localhost:8080`, and a non-Secure session cookie. A real
production HTTPS deployment must set `NODE_ENV=production`,
`APP_ORIGIN` to the exact HTTPS origin, and terminate TLS at a reverse proxy.
The backend then emits Secure cookies.

### Lifecycle and troubleshooting

```bash
docker compose ps                 # inspect service status
docker compose logs               # all service logs
docker compose logs backend       # one service
docker compose restart backend    # restart the API
docker compose stop               # stop containers without removing them
docker compose down               # remove containers and the Compose network
```

If the backend is unhealthy, inspect `docker compose logs migrations` and
`docker compose logs backend`. A migration failure prevents backend readiness.
If configuration is rejected, verify `.env` and confirm `DATABASE_URL` uses
the `database` service hostname. To confirm frontend routing, refresh a direct
URL such as `/events/17`; Nginx serves `index.html` for client-side routes while
proxying `/api` to the backend.

### Development profile

The default Compose configuration builds production-like static frontend assets
and a compiled backend. To enable source mounts and hot reload:

```bash
docker compose -f compose.yaml -f compose.dev.yaml up --build
```

The development frontend is served by Vite at the same host URL, and its `/api`
proxy reaches the backend service. The development backend runs `tsx watch`.

### Database reset and tests

Ordinary `docker compose stop` and `docker compose down` preserve the named
database volume. To deliberately delete all application data and migration
history:

```bash
docker compose down --volumes
```

Run frontend and backend unit tests in the development containers:

```bash
docker compose -f compose.yaml -f compose.dev.yaml run --rm frontend npm run test:run
docker compose -f compose.yaml -f compose.dev.yaml run --rm backend npm test
```

PostgreSQL integration tests must use a disposable database whose name contains
`_test`. They create temporary schemas and must not target the development
volume. Set `EVENTS_TEST_DATABASE_URL` or `AUTH_TEST_DATABASE_URL` to that
isolated database when invoking `npm run test:postgres`.

## Unit tests

Run the frontend tests in watch mode while developing:

```bash
npm run test
```

Run the complete test suite once and exit with a success or failure status:

```bash
npm run test:run
```

Vitest, React Testing Library, and Mock Service Worker test the real API parsing and React request lifecycle without requiring a running backend. Run `npm run test:run` for the one-shot test suite.

## CI validation commands

The GitHub Actions workflow runs the same one-shot commands used locally. From
the repository root:

```bash
npm ci
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
```

`test:unit` runs domain/state, organizer, and authentication component tests
and creates a coverage report. `test:integration` runs the MSW HTTP simulation
tests; neither command needs a backend or PostgreSQL. Browser tests run
against the local Vite server by default:

```bash
npm run typecheck:e2e
npx playwright install chromium
npm run test:e2e
```

For backend validation, from `server/` run `npm ci`, `npm run lint`,
`npm run typecheck`, `npm run test:unit`, and `npm run build`. PostgreSQL
integration tests use the separate `npm run test:integration` command with
`EVENTS_TEST_DATABASE_URL` and `AUTH_TEST_DATABASE_URL` set to a disposable
database whose name includes `_test`.

The `Continuous Integration` workflow also builds both production Docker
images, starts a fresh Compose database, checks migrations and health/API
proxying, and executes the real-browser organizer workflow. GitHub retains
test reports, coverage, Playwright traces/screenshots, and Compose logs for
seven days. To require these results before merging, a repository administrator
must enable branch protection or a ruleset for `main` and require the four
workflow jobs shown in [the CI decision record](./docs/adr-continuous-integration.md).

## Backend API

The Node.js/Express backend is in `server/`; it does not import React application state. Vite forwards `/api` requests to `http://localhost:3001` by default. Override the development proxy target with `API_PROXY_TARGET`. For a separately hosted API, set `VITE_API_BASE_URL` to its origin and configure that server to allow the frontend origin; the local backend uses the Vite proxy and does not require CORS.

### Start the PostgreSQL-backed application

After creating and seeding the local PostgreSQL database using the instructions
below, make sure its schema migrations are applied before starting the API.
`npm run dev` does not apply migrations. Then use three terminals from the
repository root:

```powershell
# Terminal 1: API, using the existing PostgreSQL repository
$env:EVENT_REPOSITORY = 'sql'
$env:DATABASE_URL = 'postgresql://trainer_events_app@localhost:5432/trainer_events_dev'
npm --prefix server run dev
```

```powershell
# Terminal 2: Vite frontend (proxies /api to localhost:3001)
npm run dev
```

```powershell
# Terminal 3: automated frontend tests (MSW; no backend or database required)
npm run test:run
```

The backend defaults to in-memory storage if `EVENT_REPOSITORY` is not set.
Use PostgreSQL mode for persistent catalog data. The API reads the event
collection on initial catalog navigation and again when the user chooses
**Refresh events**.

### Setup and commands

```bash
cd server
npm install
npm run dev
```

The development command starts the HTTP server on port `3001` by default (override with `PORT`). In a separate terminal, use:

```bash
npm run build
npm start
npm test
```

`npm run build` compiles the strict TypeScript backend to `server/dist/`. `npm start` executes that compiled JavaScript. `npm test` type-checks and runs the backend HTTP tests without starting the React app or requiring external services.

### Endpoints

| Method and path | Success response | Other status codes |
| --- | --- | --- |
| `GET /health` | `200` — `{ "status": "ok" }` | — |
| `GET /health/live` | `200` — `{ "status": "ok" }` | — |
| `GET /health/ready` | `200` when the process and database are ready | `503` when the database is unavailable |
| `GET /api/events` | `200` — `{ "data": [Event, ...] }` | `400` for an unsupported `format`; `503`/`500` for persistence failures |
| `GET /api/events?format=League\|Tournament\|Casual` | `200` — `{ "data": [Event, ...] }` containing matching events | `400` for an unsupported `format`; `503`/`500` for persistence failures |
| `GET /api/events/:eventId` | `200` — `{ "data": Event }` | `400` for an invalid ID; `404` when no event exists; `503`/`500` for persistence failures |
| `GET /api/organizer/events` | `200` — `{ "data": [Event, ...] }` owned by the authenticated organizer | `401` unauthenticated; `503`/`500` for persistence failures |
| `POST /api/events` | `201` — `{ "data": Event }` and a `Location` header; accepts `Idempotency-Key` | `401` when unauthenticated; `400` for invalid data or a missing PostgreSQL organizer; `409` if the key is reused with different input; `503`/`500` for persistence failures |
| `PATCH /api/events/:eventId` | `200` — `{ "data": Event }` containing the complete updated event | `400` for invalid data or ID; `401` unauthenticated; `403` for a non-owner; `404` when missing; `409` if capacity would be below registrations; `503`/`500` for persistence failures |
| `DELETE /api/events/:eventId` | `204` — no response body | `400` for an invalid ID; `401` unauthenticated; `403` for a non-owner; `404` when missing; `409` when registrations exist |
| `POST /api/auth/register` | `201` — `{ "data": PublicUser }` | `400` for invalid data; `409` when the normalized email is already registered |
| `POST /api/auth/login` | `200` — `{ "data": PublicUser }` and an HTTP-only session cookie | `400` for malformed input; `401` for invalid credentials |
| `GET /api/auth/me` | `200` — `{ "data": PublicUser }` | `401` when the session is missing, invalid, or expired |
| `POST /api/auth/logout` | `204` — no response body and the session cookie is cleared | `403` for an absent or untrusted Origin on an authenticated request |

An event has numeric `id`, string `name`, `city`, `state`, and ISO calendar `date`, numeric `capacity` and `registered`, and `format` of `League`, `Tournament`, or `Casual`. API errors use `{ "error": { "code": "...", "message": "..." } }`. Invalid event IDs return `INVALID_EVENT_ID`; missing events return `EVENT_NOT_FOUND`. Unexpected server failures return `500` with `INTERNAL_SERVER_ERROR` and do not expose internal details.

Event creation accepts `name`, `city`, `state`, `date`, `capacity`, and `format`; IDs are assigned by the server and registrations start at zero. Updates accept only those editable fields, preserve omitted values, and cannot change IDs or registrations. The in-memory backend uses the same event service for reads and mutations; backend tests create an isolated service for each HTTP test.

Organizer dashboard reads use the session identity rather than a client-supplied organizer ID. PostgreSQL installations created before idempotent event creation must apply `database/migrations/0003_event_creation_idempotency.sql`; new databases include the table in `database/schema.sql`. Idempotency keys are scoped to an organizer and retained for 24 hours. Expired records are removed when the key is reused; operators can periodically delete all rows whose `expires_at` has passed. A retained idempotency response does not replace or alter the event row, which remains the source of truth for current details. See [docs/adr-event-mutations.md](./docs/adr-event-mutations.md) for the synchronization and retry decision.

Authentication uses PostgreSQL persistence when `DATABASE_URL` is configured,
including in the containerized stack; registration does not log in the new
user. User identifiers are UUIDs so they can be used as PostgreSQL organizer
identifiers. Passwords are hashed with Argon2id at 19 MiB memory, two
iterations, and parallelism one (the Argon2 library's default variant is
Argon2id). These exercise parameters should be benchmarked for production.
Sessions use a configurable server-enforced lifetime and an HTTP-only,
SameSite=Strict cookie. In development the cookie is not Secure; production
requires `APP_ORIGIN` to be an HTTPS origin and enables Secure cookies.
Authenticated logout requests require an exact matching `Origin`.

The backend defaults to in-memory event storage. To select a PostgreSQL repository for all event reads, creation, updates, and deletion, configure `EVENT_REPOSITORY=sql` or `EVENT_REPOSITORY=drizzle`, together with `DATABASE_URL`, before starting the server. Both implementations use the existing `database/schema.sql` schema and the same event service. For backward compatibility, `EVENT_STORAGE=postgres` still selects the handwritten SQL repository when `EVENT_REPOSITORY` is unset. Apply the schema and grant the app role access to the event tables and identity sequences as described below. Neither implementation automatically applies migrations. Updates use transactions and lock the event row while checking its owner and current registration count, coordinating with the registration trigger. Delete requests are rejected with `409 EVENT_HAS_REGISTRATIONS` when an event has registrations, preserving participant records and foreign-key integrity.

When `DATABASE_URL` is configured, authentication accounts and sessions are
persisted in PostgreSQL. Creating an event for an identity absent from the
`users` table is rejected with `400 ORGANIZER_NOT_FOUND`. The database must
contain the same UUID as the trusted session identity.

PostgreSQL mutation integration tests use a separate disposable database and isolate their objects in a temporary schema:

Create the test database once as a PostgreSQL administrator:

```sql
CREATE DATABASE trainer_events_test OWNER trainer_events_owner;
```

Run the integration suite as the database owner (it creates and removes a
temporary schema):

```powershell
$env:EVENTS_TEST_DATABASE_URL = 'postgresql://trainer_events_owner@localhost:5432/trainer_events_test'
npm --prefix server run test:postgres
```

The test database name must contain `_test`; test fixtures and schema are cleaned up afterward. The tests use real PostgreSQL, Vitest, and Supertest. Shared repository contract and concurrency tests run against both repositories; the API integration tests exercise the SQL-backed service. They are skipped when `EVENTS_TEST_DATABASE_URL` is unset.

## PostgreSQL development database

The database can be used by the Express event API by selecting PostgreSQL event
storage as described above. Authentication remains in memory. Use a currently
supported PostgreSQL release (17 or newer; this workspace has PostgreSQL 18
installed). Docker is not required. The optional Drizzle repository uses the
existing `pg` connection pool and schema; it does not apply migrations at
startup.

### Create the development database and roles

Connect as a local PostgreSQL administrator using an interactive password
prompt. On Windows with the standard PostgreSQL 18 installer:

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U postgres -d postgres
```

In the `psql` prompt, create a database/schema owner and a separate application
role. Set passwords interactively with `\password`; do not put real passwords
in this README, SQL files, or command-line arguments. If the local server is
configured for passwordless trusted connections, omit the `\password` lines
and keep that authentication limited to local development.

```sql
CREATE ROLE trainer_events_owner LOGIN;
CREATE ROLE trainer_events_app LOGIN;
\password trainer_events_owner
\password trainer_events_app
CREATE DATABASE trainer_events_dev OWNER trainer_events_owner;
\connect trainer_events_dev
SELECT current_database(), current_setting('server_version');
\dt
\q
```

The new database should initially have no application tables. `trainer_events_owner`
owns the schema objects and applies DDL; routine application access uses the
non-owner `trainer_events_app` role.

From the repository root, apply the schema, deterministic development seed,
and integrity checks:

```powershell
$psql = 'C:\Program Files\PostgreSQL\18\bin\psql.exe'
& $psql -U trainer_events_owner -d trainer_events_dev -v ON_ERROR_STOP=1 -f database/schema.sql
& $psql -U trainer_events_owner -d trainer_events_dev -v ON_ERROR_STOP=1 -f database/transactions/register_for_event.sql
& $psql -U trainer_events_owner -d trainer_events_dev -v ON_ERROR_STOP=1 -f database/seed.sql
& $psql -U trainer_events_owner -d trainer_events_dev -v ON_ERROR_STOP=1 -f database/tests/integrity.sql
```

For a database managed by the migration runner, run
`npm --prefix server run migrate` after configuring `DATABASE_URL` and
`MIGRATIONS_DIR` to the migration directory. For a database bootstrapped
manually, apply only migrations for structures that are still missing, in
version order, as `trainer_events_owner`. Do not run the migration runner
against a manually bootstrapped database without first recording its existing
migration baseline.

If PostgreSQL-backed account creation succeeds but login returns a support
reference, check whether the `sessions` table exists:

```sql
SELECT to_regclass('public.sessions');
```

If the result is `NULL`, apply the session migration as `trainer_events_owner`:

```powershell
& $psql -U trainer_events_owner -d trainer_events_dev -v ON_ERROR_STOP=1 -f database/migrations/0002_persistent_sessions.sql
```

Login must persist a session after validating the user; a missing table causes
a server error rather than an invalid-credentials response. New databases
created from `database/schema.sql` include `sessions`. The connection prompts
for the role's password when needed. Apply any other missing migrations
(`0003_event_creation_idempotency.sql`,
`0004_participant_registration_lifecycle.sql`,
`0006_event_lifecycle_attendance.sql`) before using those features.
The integrity script prints a `PASS` notice for each check and rolls back all test records.
Run `database/tests/queries.sql` as well; it rolls back its fixture. The
registration concurrency test must use a separate disposable database because
its separate `dblink` sessions need committed fixture rows:

```sql
CREATE DATABASE trainer_events_registration_test OWNER trainer_events_owner;
```

Apply the schema and registration function to that database, then run
`database/tests/registration_transactions.sql` as described in
[database/README.md](./database/README.md). It exercises real concurrent
connections and removes its fixtures on success. Install PostgreSQL's `dblink`
extension in that disposable database first, and run the test harness as an
administrator there; its independent connections require this to avoid
embedding passwords in the test script.
For routine application permissions, connect as the database owner and run:

```sql
GRANT CONNECT ON DATABASE trainer_events_dev TO trainer_events_app;
GRANT USAGE ON SCHEMA public TO trainer_events_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO trainer_events_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO trainer_events_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO trainer_events_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO trainer_events_app;
```

Verify the seeded records and database-generated event IDs with:

```sql
SELECT (SELECT count(*) FROM users) AS users,
       (SELECT count(*) FROM events) AS events,
       (SELECT count(*) FROM event_registrations) AS registrations;
SELECT id, name, organizer_id FROM events ORDER BY id;
```

On the current Windows workspace, the PostgreSQL 18 service is running and
`psql.exe` is installed at the path above. Local administrator and development
role connections currently use the machine's passwordless local authentication
configuration; keep it restricted to local development. Do not use the
superuser for routine app access.

See [database/README.md](./database/README.md) for the relational model,
constraints, identifier transition, and registration-concurrency design.

## End-to-End Testing

Run the browser suite with:

```bash
npm run test:e2e
```

Playwright automatically starts the Vite development server and runs the TypeScript tests in Chromium, Firefox, and WebKit. Install the browser binaries once on a new machine with `npx playwright install`. The suite reports each test's pass/fail result in the terminal; screenshots and traces are retained for failures in `test-results`.

The Playwright browser suite uses deterministic API route fixtures. Frontend unit and integration tests use MSW and do not require a live API or PostgreSQL.

To type-check the Playwright configuration and E2E tests independently, run `npm run typecheck:e2e`. The existing Vitest commands remain independent: they do not start a browser or development server.

## Features

### Event dashboard
- Displays event cards with information such as city, date, capacity, and registration count
- Provides a quick visual summary of how full or active the catalog is
- Keeps the UI organized by separating display logic into components

### Filtering
- Allows users to filter events by status
- Allows users to filter events by format and location
- Searches and sorts the events retrieved from the API
- Updates the visible list based on the current filters

### Navigation
- Uses React Router for catalog and independently retrieved event-detail pages
- Supports direct links and browser refresh on event-detail URLs

## Accessibility

- Navigation and event-detail actions use links; actions such as submitting a form, retrying a request, and resetting the catalog use buttons.
- Keyboard users can reach and operate links, retry and refresh buttons, search, and filter controls. Focus indicators remain visible, and background refresh does not move focus.
- Loading, refresh, request failures, and catalog result counts are announced through accessible live regions. Error states provide text descriptions rather than relying on color.

Known limitations: announcements and keyboard focus have not been tested against every browser and screen reader combination. If the originating event is no longer displayed when returning from its details page, focus falls back to the catalog heading.

## Performance

### Dataset

`public/events.json` and its generator remain as deterministic fixture resources for exercises and tests. The production React application does not request this file; its authoritative event data is returned by `/api/events` and `/api/events/:eventId`.

### Historical profiling baseline

These measurements were taken before API integration with the 500-event fixture. They are historical and do not include API request or response parsing time; remeasure against a representative database response before using them as current performance claims.

The integrated browser did not expose the React DevTools Profiler panel. For reproducibility, temporary React `<Profiler>` boundaries around the application and cards collected render durations, and a temporary development-only counter confirmed `EventCard` function invocations. That instrumentation was removed after profiling. The React Profiler API does not report a separate commit-duration measurement, so these results describe render work, not a DevTools commit-phase breakdown.

| Interaction | Five runs (ms) | Median (ms) | Baseline findings |
| --- | --- | ---: | --- |
| Initial catalog rendering | 155.6, 149.6, 171.9, 192.2, 163.0 | 163.0 | All 500 cards mounted. |
| Search input | 51.5, 49.5, 65.5, 67.3, 34.5 | 51.5 | Alternating `League` and `Tournament` queries showed 167 results; the query and visible collection changed. |
| Format filtering | 33.7, 167.2, 21.1, 104.4, 12.1 | 33.7 | Alternating all formats and League changed the visible collection between 500 and 167 cards. |
| Sorting | 64.5, 41.6, 26.9, 94.4, 63.1 | 63.1 | All 500 `EventCard` functions ran even though sorting changed only order and all event props were unchanged. |
| Editing one event | 191.7, 127.8, 94.8, 80.3, 81.5 | 94.8 | Saving an edit returned to the catalog route, which had unmounted; all 500 cards mounted again. |
| Catalog → details | 2.1, 1.6, 0.8, 0.9, 0.5 | 0.9 | The details view is small compared with the catalog. |
| Details → catalog | 194.9, 111.5, 93.4, 81.8, 85.6 | 93.4 | Returning remounted all 500 cards. |

The current catalog keeps one server-retrieved collection in `useEvents`; search, filters, summary values, and sorting are derived during render rather than copied into additional event state. Sorting uses the event ID as a deterministic tie-breaker.

## Tech stack

- React
- Vite
- React Router DOM
- TypeScript
- CSS

## Project structure

```text
src/
├── App.tsx
├── App.css
├── index.css
├── main.tsx
├── api/
│   ├── apiClient.ts
│   └── eventApi.ts
├── hooks/
│   ├── useEvent.ts
│   ├── useEvents.ts
│   └── useCatalogPreferences.tsx
├── types/
│   └── event.ts
├── assets/
└── components/
    ├── EventCard.tsx
    ├── EventCatalog.tsx
    ├── EventDetails.tsx
    ├── EventFilter.tsx
    ├── EventSummary.tsx
    ├── SearchAndSortControls.tsx
    └── StatusLabels.tsx
```

## Getting started

1. Install dependencies:

```bash
npm install
npm --prefix server install
```

2. Create and seed the PostgreSQL development database using the instructions in [PostgreSQL development database](#postgresql-development-database).

3. Start the PostgreSQL-backed API and Vite frontend using the three-terminal instructions in [Start the PostgreSQL-backed application](#start-the-postgresql-backed-application).

4. Open the Vite local URL in your browser to view the application.

## Resume-ready project summary

A strong resume description for this project could be:

> Built a React event catalog that retrieves persistent PostgreSQL data through a typed Express API, with reusable request hooks, accessible asynchronous states, client-side filtering, and directly addressable event details.

## Possible future improvements

This project is intentionally designed to grow. Future enhancements could include:

- API-backed event creation and editing
- Authentication integration
- Server-side pagination and filtering
- More advanced dashboard analytics

## Summary

This repository is a practical, beginner-to-intermediate React exercise with clear portfolio value. It is intentionally structured to be extensible, making it a strong foundation for demonstrating real front-end skill growth over time.
