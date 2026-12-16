# ADR: Application observability

## Status

Accepted

## Context

The API needs correlated, privacy-preserving diagnostics without changing the
existing Express, service, repository, PostgreSQL, or React boundaries.
Passing request IDs through every function would couple application logic to
diagnostics, and logging raw request/response data would expose credentials.

## Decisions

- Use Pino as the centralized backend logger. It emits one JSON object per
  line to standard output with UTC `timestamp`, `level`, `service`, `message`,
  and `operation`; request-scoped entries also include `requestId`.
  `LOG_LEVEL` controls verbosity (`debug`, `info`, `warn`, or `error`).
- Generate a cryptographically random `req-<UUID>` for every request. Ignore
  client-supplied `X-Request-ID` values so untrusted callers cannot spoof or
  collide with support references. Return the generated value in the
  `X-Request-ID` header on success and error responses.
- Use `AsyncLocalStorage` to associate request context through asynchronous
  service and repository work. Code that runs outside a request (startup,
  shutdown, and migrations) logs without a request ID.
- Do not serialize HTTP bodies, headers, SQL parameters, connection strings,
  or exception messages/stacks. The logger recursively redacts sensitive
  property names and serializes exceptions to a safe type only. Database
  diagnostics use stable error classifications and, when safe, PostgreSQL
  SQLSTATE and constraint identifiers.
- Log normalized Express route templates rather than raw URLs. Route
  templates avoid unique event IDs and query values that create noisy,
  high-cardinality diagnostics or reveal user-supplied values. Unmatched
  requests use `<unmatched>`.
- Measure request and repository-operation durations independently with a
  monotonic clock. The default slow-request threshold is 500 ms and can be
  changed with `SLOW_REQUEST_THRESHOLD_MS`.
- Expose process-local aggregate metrics at `/metrics` and `/api/metrics`.
  Fixed duration buckets and a bounded rolling sample support p50/p95
  summaries. Request IDs are never metric labels. Metrics reset when the
  process restarts and are intended for lightweight operational inspection,
  not durable telemetry.
- Always record request completion; a connection closed before response
  completion is reported as `http.request.aborted` and uses status 499 when
  no response status was sent. Normal HTTP business-rule failures are not
  logged as unexpected infrastructure errors.

## Consequences

Correlated diagnostics are available from container output using
`docker compose logs backend`. The frontend can display a backend-issued
support reference for server failures while preserving generic user-facing
messages. The request correlation mechanism remains independent of service
and repository signatures. Metrics are intentionally process-local and do
not require an external monitoring service.
