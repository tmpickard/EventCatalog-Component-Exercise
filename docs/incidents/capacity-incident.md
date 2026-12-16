# Incident report: elevated event-update latency

## Scenario

This is a synthetic incident exercise, not a report of a production outage.
It demonstrates how to investigate a burst of slow event updates with the
application's request and repository diagnostics. The example request IDs
and timings below are illustrative and are not measurements from a live
system.

## Symptoms and evidence

Assume the metrics endpoint reports that request p95 has risen while most
requests remain fast. The `PATCH /api/events/:eventId` request duration is
larger than the associated `event.update` repository duration. A matching
request log could resemble:

```json
{
  "timestamp": "2026-12-07T16:30:00.000Z",
  "level": "warn",
  "service": "event-api",
  "message": "HTTP request completed",
  "requestId": "req-8f29c000-0000-4000-8000-000000000001",
  "operation": "http.request.completed",
  "method": "PATCH",
  "route": "/api/events/:eventId",
  "statusCode": 200,
  "durationMs": 740,
  "slowRequest": true
}
```

The associated repository record uses the same request ID and a separate
`durationMs`. If `event.update` accounts for nearly all request time, inspect
database availability and query latency. If it is short, the delay is likely
outside the repository (for example request parsing, authentication, or other
application work). A `DATABASE_UNAVAILABLE` classification or PostgreSQL
connection SQLSTATE points to availability rather than a slow successful
query.

## Investigation procedure

1. Retrieve the aggregate request and database percentiles from
   `/api/metrics`. Compare p50 and p95 rather than relying on the mean: a small
   number of lock waits or slow connections can dominate p95 while leaving the
   average deceptively normal.
2. Locate a slow request record and search backend logs for its request ID.
   Compare the request duration with its `event.update` duration and outcome.
3. If repository durations are elevated, check `health/ready`, PostgreSQL
   service health, and matching `DATABASE_UNAVAILABLE` or SQLSTATE diagnostics.
   Review database-side query plans and lock activity using the established
   database procedures; application logs intentionally do not contain SQL
   parameters.
4. If the operation is fast but the request is slow, continue with the
   correlated request lifecycle and service logs. Do not infer a database
   problem from total request duration alone.
5. After mitigation, compare subsequent p95 values and error classifications.
   The rolling metrics window is bounded and process-local, so preserve the
   relevant sanitized log lines with the incident record if longer retention
   is required.

## Findings and follow-up

This exercise cannot establish a real root cause without real measurements.
Record the actual request ID, UTC time range, sanitized operation durations,
status distribution, and database availability evidence during a real
investigation. Do not include passwords, tokens, cookies, user emails, raw
request bodies, connection strings, SQL parameters, or unfiltered exception
details in an incident report.
