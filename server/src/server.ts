import { Pool } from 'pg';
import { createApp } from './app.js';
import { DrizzleEventRepository } from './repositories/DrizzleEventRepository.js';
import { PostgresEventRepository } from './repositories/PostgresEventRepository.js';
import { createEventService } from './services/eventService.js';
import { PostgresUserRepository } from './repositories/PostgresUserRepository.js';
import { PostgresSessionRepository } from './repositories/PostgresSessionRepository.js';
import { createUserService } from './services/userService.js';
import { createSessionService } from './services/sessionService.js';

const storageMode = process.env.EVENT_STORAGE ?? 'memory';
if (storageMode !== 'memory' && storageMode !== 'postgres') {
  throw new Error('EVENT_STORAGE must be either "memory" or "postgres".');
}
const repositoryMode = process.env.EVENT_REPOSITORY;
if (repositoryMode !== undefined && repositoryMode !== 'sql' && repositoryMode !== 'drizzle') {
  throw new Error('EVENT_REPOSITORY must be either "sql" or "drizzle".');
}
const databaseEnabled = storageMode === 'postgres' || repositoryMode !== undefined;
const authDatabaseEnabled =
  databaseEnabled || (process.env.DATABASE_URL !== undefined && process.env.DATABASE_URL.length > 0);
const selectedRepository = repositoryMode ?? 'sql';

let pool: Pool | undefined;
if (authDatabaseEnabled) {
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString.length === 0) {
    throw new Error('DATABASE_URL must be configured when using PostgreSQL persistence.');
  }
  pool = new Pool({ connectionString });
}

const app = createApp(
  databaseEnabled && pool !== undefined
    ? createEventService(
        selectedRepository === 'drizzle'
          ? new DrizzleEventRepository(pool)
          : new PostgresEventRepository(pool),
      )
    : createEventService(),
  pool === undefined
    ? {}
    : {
        userService: createUserService(() => new Date(), new PostgresUserRepository(pool)),
        sessionService: createSessionService(Date.now, new PostgresSessionRepository(pool)),
      },
);
const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, () => {
  const backend = databaseEnabled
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
