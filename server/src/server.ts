import { Pool } from 'pg';
import { createApp } from './app.js';
import { DrizzleEventRepository } from './repositories/DrizzleEventRepository.js';
import { PostgresEventRepository } from './repositories/PostgresEventRepository.js';
import { createEventService } from './services/eventService.js';

const storageMode = process.env.EVENT_STORAGE ?? 'memory';
if (storageMode !== 'memory' && storageMode !== 'postgres') {
  throw new Error('EVENT_STORAGE must be either "memory" or "postgres".');
}
const repositoryMode = process.env.EVENT_REPOSITORY;
if (repositoryMode !== undefined && repositoryMode !== 'sql' && repositoryMode !== 'drizzle') {
  throw new Error('EVENT_REPOSITORY must be either "sql" or "drizzle".');
}
const databaseEnabled = storageMode === 'postgres' || repositoryMode !== undefined;
const selectedRepository = repositoryMode ?? 'sql';

let pool: Pool | undefined;
if (databaseEnabled) {
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString.length === 0) {
    throw new Error('DATABASE_URL must be configured when using a PostgreSQL event repository.');
  }
  pool = new Pool({ connectionString });
}

const app =
  pool === undefined
    ? createApp()
    : createApp(
        createEventService(
          selectedRepository === 'drizzle'
            ? new DrizzleEventRepository(pool)
            : new PostgresEventRepository(pool),
        ),
      );
const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, () => {
  const backend = databaseEnabled
    ? `${selectedRepository} PostgreSQL repository`
    : 'memory event storage';
  console.log(`Event Catalog API listening on port ${port} (${backend})`);
});

async function shutdown(): Promise<void> {
  server.close(async () => {
    await pool?.end();
    process.exitCode = 0;
  });
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
