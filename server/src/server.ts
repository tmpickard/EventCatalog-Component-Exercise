import { Pool } from 'pg';
import { createApp } from './app.js';
import { PostgresEventRepository } from './repositories/PostgresEventRepository.js';
import { createEventService } from './services/eventService.js';

const storageMode = process.env.EVENT_STORAGE ?? 'memory';
if (storageMode !== 'memory' && storageMode !== 'postgres') {
  throw new Error('EVENT_STORAGE must be either "memory" or "postgres".');
}

let pool: Pool | undefined;
if (storageMode === 'postgres') {
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString.length === 0) {
    throw new Error('DATABASE_URL must be configured when EVENT_STORAGE=postgres.');
  }
  pool = new Pool({ connectionString });
}

const app =
  pool === undefined
    ? createApp()
    : createApp(createEventService(new PostgresEventRepository(pool)));
const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, () => {
  console.log(`Event Catalog API listening on port ${port} (${storageMode} event storage)`);
});

async function shutdown(): Promise<void> {
  server.close(async () => {
    await pool?.end();
    process.exitCode = 0;
  });
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
