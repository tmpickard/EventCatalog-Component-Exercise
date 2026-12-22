import { Pool } from 'pg';
import { createApp } from './app.js';
import { DrizzleEventRepository } from './repositories/DrizzleEventRepository.js';
import { PostgresEventRepository } from './repositories/PostgresEventRepository.js';
import { createEventService } from './services/eventService.js';
import { PostgresUserRepository } from './repositories/PostgresUserRepository.js';
import { PostgresSessionRepository } from './repositories/PostgresSessionRepository.js';
import { PostgresRegistrationRepository } from './repositories/PostgresRegistrationRepository.js';
import { PostgresAttendanceRepository } from './repositories/PostgresAttendanceRepository.js';
import { createUserService } from './services/userService.js';
import { createSessionService } from './services/sessionService.js';
import { loadRuntimeConfig } from './config.js';
import { log } from './observability/logger.js';

const config = loadRuntimeConfig();
const selectedRepository = config.repositoryMode ?? 'sql';

let pool: Pool | undefined;
if (config.databaseUrl !== undefined) {
  pool = new Pool({ connectionString: config.databaseUrl });
}

const sessionLifetimeMs = config.sessionTtlSeconds * 1000;
const sessionService =
  pool === undefined
    ? createSessionService(Date.now, undefined, sessionLifetimeMs)
    : createSessionService(
        Date.now,
        new PostgresSessionRepository(pool),
        sessionLifetimeMs,
      );
const app = createApp(
  config.databaseEnabled && pool !== undefined
    ? createEventService(
        selectedRepository === 'drizzle'
          ? new DrizzleEventRepository(pool)
          : new PostgresEventRepository(pool),
      )
    : createEventService(),
  {
    ...(pool === undefined
      ? {}
      : {
          userService: createUserService(() => new Date(), new PostgresUserRepository(pool)),
        }),
    sessionService,
    sessionLifetimeMs,
    slowRequestThresholdMs: config.slowRequestThresholdMs,
    ...(pool === undefined
      ? {}
      : {
          ...(config.databaseEnabled
            ? { registrationRepository: new PostgresRegistrationRepository(pool) }
            : {}),
          ...(config.databaseEnabled
            ? { attendanceRepository: new PostgresAttendanceRepository(pool) }
            : {}),
          readinessCheck: async () => {
            await pool.query('SELECT 1');
          },
        }),
  },
);
const port = config.port;
const server = app.listen(port, () => {
  log('info', {
    operation: 'application.startup',
    port,
    eventStorage: config.databaseEnabled ? 'postgres' : 'memory',
    repository: config.databaseEnabled ? selectedRepository : 'memory',
    authenticationStorage: pool === undefined ? 'memory' : 'postgres',
  }, 'Event Catalog API started');
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', { operation: 'application.shutdown' }, 'Graceful shutdown started');
  server.close(async (error) => {
    if (error !== undefined) {
      log('error', {
        operation: 'application.shutdown',
        errorCode: 'HTTP_SERVER_CLOSE_FAILED',
      }, 'HTTP server failed to close cleanly');
      process.exitCode = 1;
    }
    try {
      await pool?.end();
      log('info', { operation: 'application.shutdown' }, 'Graceful shutdown completed');
    } catch {
      log('error', {
        operation: 'application.shutdown',
        errorCode: 'DATABASE_POOL_CLOSE_FAILED',
      }, 'Database pool failed to close cleanly');
      process.exitCode = 1;
    }
  });
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
