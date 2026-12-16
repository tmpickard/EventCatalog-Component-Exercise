# Operations runbook

## Locate and correlate a failed request

Every request gets a generated `X-Request-ID`; externally supplied IDs are
replaced. Ask the caller for the support reference shown by the application,
then inspect the backend output:

```sh
docker compose logs --no-color backend
docker compose logs --no-color backend | grep 'req-<uuid>'
```

In PowerShell, use:

```powershell
docker compose logs --no-color backend | Select-String 'req-<uuid>'
```

The same request ID associates request completion, unexpected error, service,
and PostgreSQL repository records. Search by `operation`, then compare the
same-ID `durationMs` values. A missing request ID is expected for startup,
migration, and shutdown events.

## Find slow and aborted requests

The default slow-request threshold is 500 ms. Set
`SLOW_REQUEST_THRESHOLD_MS` in the Compose environment to change this
diagnostic threshold; it is not an SLO. Slow completions use warning severity
and `slowRequest: true`. `http.request.aborted` indicates a client connection
closed before normal completion; status 499 is used if no response status was
sent.

Use the normalized `route` field, such as `/api/events/:eventId`, to group
requests. Raw URLs and query values are deliberately omitted.

## Inspect aggregate performance

Request and repository measurements are available without reading individual
logs:

```sh
curl http://localhost:8080/api/metrics
```

The JSON response includes total/active requests, response status
distributions, bounded duration buckets, and rolling p50/p95 values for
requests and selected repository operations. Percentiles expose a slow tail
that an average can hide. Samples are process-local, capped, and reset on
restart; metrics have no request-ID labels and contain no user identity.

Compare total request p95 with the matching repository-operation p95. A large
gap suggests work outside that database operation. The metrics endpoint is
unauthenticated and contains aggregate performance data only.

## Investigate database availability

Check backend and database service state:

```sh
docker compose ps
docker compose logs --no-color database migrations backend
```

The backend readiness check is available inside the backend container:

```sh
docker compose exec backend node -e "fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
```

Look for `DATABASE_UNAVAILABLE`, `DATABASE_OPERATION_FAILED`, safe SQLSTATE
fields, and the repository `operation`. Expected missing records and
business-rule constraints are informational outcomes rather than
infrastructure errors. A `503` should include the request ID that links the
HTTP record to the database failure. Avoid retrying writes blindly unless the
operation's existing idempotency behavior permits it.

## Logging configuration and lifecycle

`LOG_LEVEL` accepts `debug`, `info`, `warn`, or `error`; changing it changes
diagnostic verbosity only. Startup, migration completion/failure, and graceful
shutdown are structured records emitted to container standard output. Retrieve
them with `docker compose logs backend` and `docker compose logs migrations`.

The CI full-stack job retains `compose.log` with the browser and smoke-test
artifacts, including when startup or integration checks fail.

## Safely share diagnostics

Share only the request ID, UTC time, operation, normalized route, HTTP status,
duration, stable `errorCode`, and safe SQLSTATE/constraint classification that
are relevant to the investigation. The logger redacts sensitive nested
properties and does not serialize request bodies or exception messages and
stacks, but review excerpts before sharing them outside the team.

Never attach `.env` files, Compose configuration output, request/response
bodies, cookies, Authorization headers, passwords, password hashes, session
tokens or hashes, database URLs, SQL parameters, or unfiltered database and
exception output. Do not grant privileged container access to collect logs;
`docker compose logs` is sufficient.
