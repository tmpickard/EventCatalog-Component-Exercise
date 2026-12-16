import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { log } from './observability/logger.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) {
  throw new Error('DATABASE_URL must be configured for migrations.');
}

const migrationsDirectory = resolve(process.env.MIGRATIONS_DIR ?? 'database/migrations');
const pool = new Pool({ connectionString: databaseUrl });

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const filenames = (await readdir(migrationsDirectory))
    .filter((filename) => /^[0-9]+_.+\.sql$/.test(filename))
    .sort();
  let appliedCount = 0;

  for (const filename of filenames) {
    const sql = await readFile(resolve(migrationsDirectory, filename), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existing = await pool.query<{ checksum: string }>(
      'SELECT checksum FROM schema_migrations WHERE filename = $1',
      [filename],
    );
    const applied = existing.rows[0];
    if (applied !== undefined) {
      if (applied.checksum !== checksum) {
        throw new Error(`Migration ${filename} has changed after it was applied.`);
      }
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
        [filename, checksum],
      );
      await client.query('COMMIT');
      appliedCount += 1;
      log('info', {
        operation: 'database.migration.completed',
        migration: filename,
      }, 'Database migration applied');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  log('info', {
    operation: 'database.migrations.completed',
    appliedCount,
  }, 'Database migrations completed');
} catch (error) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)
      ? error.code
      : undefined;
  log('error', {
    operation: 'database.migration.failed',
    errorCode: 'MIGRATION_FAILED',
    ...(code === undefined ? {} : { databaseCode: code }),
  }, 'Database migration failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
