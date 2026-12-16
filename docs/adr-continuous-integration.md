# ADR: Continuous integration and validation gates

- Status: Accepted
- Date: 2026-12-16

## Context

The application has independently testable React and Node.js/TypeScript
projects, PostgreSQL persistence, version-controlled migrations, production
Docker images, and a Compose deployment. Validation needs to cover each layer
without requiring a developer database or production credentials.

## Decisions

- `.github/workflows/ci.yml` runs for pull requests targeting `main`, pushes to
  `main`, and manual dispatch. Every job has a timeout and the workflow grants
  only `contents: read`.
- The workflow uses Node.js 22.12.0, matching the runtime in both Dockerfiles.
  `setup-node` caches npm downloads using each project's committed lockfile;
  `npm ci` remains the reproducible installation command.
- Frontend, backend, and PostgreSQL integration checks run as independent
  jobs. Frontend component/API tests use Vitest and MSW; isolated backend
  tests use in-memory repositories and test doubles. Neither unit job needs
  PostgreSQL.
- PostgreSQL integration runs against a new `postgres:18-alpine` service and
  the dedicated `event_catalog_test` database with temporary CI-only
  credentials. The migration runner executes before integration tests.
  Existing persistence tests create unique schemas, clear their fixtures, and
  drop those schemas after completion.
- The full-stack job builds both production images, starts a new Compose
  project and database, waits for migration completion, then performs bounded
  liveness/readiness and frontend/API-proxy checks. The browser test uses that
  actual stack and session-cookie authentication; it does not mock backend
  requests. The job removes containers, network, and database volume even
  after a failure. Smoke checks and browser tests share this job so the images
  are built only once per workflow run.
- CI runs Chromium to keep browser coverage useful without tripling the
  runtime. Playwright retains traces for the unauthenticated catalog tests and
  screenshots on failure. Tracing is disabled for the organizer workflow so
  its registration/login request bodies and session cookie cannot enter an
  uploaded trace. Test output, coverage, migration output, and Compose logs
  are uploaded for seven days; environment dumps and database credentials
  are not collected.
- Workflow concurrency cancels an older run for the same pull request or
  branch when a newer commit is submitted. No validation job is path-filtered
  or marked `continue-on-error`.
- Docker images are built for validation only and are not published.

## Branch protection and merge gates

Workflow YAML cannot enable repository branch protection. A repository
administrator must configure a branch rule or ruleset for `main` and require
these status checks before merging:

- `Frontend validation`
- `Backend validation`
- `PostgreSQL integration`
- `Full-stack Docker and Playwright`

The checks are separate jobs so reviewers can identify the failing stage. This
workspace does not have permission or a GitHub-side settings interface to
inspect or enforce the repository rule, so enforcement remains an
administrator action.

## Performance and cache observations

The first GitHub Actions execution, cross-run cache hit rate, lockfile cache
invalidation, and cancellation of obsolete runs cannot be observed until this
workflow runs in GitHub Actions. No remote duration or cache improvement is
claimed here. Record the observed durations and cache result from the Actions
run summary when available.

The workflow is structured to make those experiments observable:

| Experiment | Observation available from |
| --- | --- |
| First-run baseline and concurrent job duration | Actions run summary |
| Unchanged lockfile cache reuse | setup-node output in a subsequent run |
| Modified lockfile cache invalidation | setup-node cache key and dependency install output |
| Frontend-only / backend-only changes | Actions run job list; all correctness jobs intentionally still run |
| Rapid commits | Superseded run status and concurrency cancellation |

Dependency caching avoids re-downloading npm packages where a cache is
available, but does not replace lockfile installation. The workflow retains
full validation for frontend-only and backend-only changes because changes
can affect shared Docker images, proxy integration, and the complete user
journey. Separate jobs allow independent validation to run concurrently.
Docker image dependencies are still installed by the Dockerfiles during the
full-stack build; cross-run BuildKit caching is not configured. This avoids
adding cache-export configuration before a GitHub baseline shows that image
build time warrants the extra maintenance.

## Consequences

- Pull requests fail on lint, type, unit/component, PostgreSQL integration,
  production build, Docker startup, migration, API proxy, or browser workflow
  regressions.
- PostgreSQL and full-stack jobs have separate fresh databases and cleanup
  lifecycles; integration fixtures cannot leak into the browser test.
- GitHub Actions branch protection must be configured separately by a
  repository administrator.
- Remote timing and cache behavior must be recorded after the workflow is
  enabled; local test timings are not a substitute for Actions observations.
