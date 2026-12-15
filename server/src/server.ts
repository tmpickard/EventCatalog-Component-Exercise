import { Pool } from 'pg';
import { createApp } from './app.js';
import { DrizzleEventRepository } from './repositories/DrizzleEventRepository.js';
import { PostgresEventRepository } from './repositories/PostgresEventRepository.js';
import { createEventService } from './services/eventService.js';
import { PostgresUserRepository } from './repositories/PostgresUserRepository.js';
import { PostgresSessionRepository } from './repositories/PostgresSessionRepository.js';
import { createUserService } from './services/userService.js';
import { createSessionService } from './services/sessionService.js';
import { loadRuntimeConfig } from './config.js';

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
    ...(pool === undefined
      ? {}
      : {
          readinessCheck: async () => {
            await pool.query('SELECT 1');
          },
        }),
  },
);
const port = config.port;
const server = app.listen(port, () => {
  const backend = config.databaseEnabled
    ? `${selectedRepository} PostgreSQL repository`
    : 'memory event storage';
  const authentication = pool === undefined ? 'memory authentication' : 'PostgreSQL authentication';
  console.log(`Event Catalog API listening on port ${port} (${backend}; ${authentication})`);
});

async function shutdown(): Promise<void> {
  server.close(async () => {
    await pool?.end();
    process.exitCode = 0;
  });
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
