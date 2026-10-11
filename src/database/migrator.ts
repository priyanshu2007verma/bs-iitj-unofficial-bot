import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { getDatabasePool } from './pool.js';
import { logger } from '../shared/logger.js';

// Postgres advisory lock ID for migrations to prevent concurrent executions
export const MIGRATION_ADVISORY_LOCK_ID = 894371928;

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export interface MigrationStatus {
  name: string;
  applied: boolean;
  appliedAt?: Date;
}

/**
 * Scans a directory and returns all .sql files in deterministic ascending order.
 */
export function getMigrationFiles(migrationsDir: string): string[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found at: ${migrationsDir}`);
  }

  return fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Creates the schema_migrations tracking table if it does not exist.
 */
export async function ensureMigrationTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

/**
 * Retrieves the set of already applied migration names.
 */
export async function getAppliedMigrations(client: pg.PoolClient): Promise<Map<string, Date>> {
  await ensureMigrationTable(client);
  const result = await client.query<{ name: string; applied_at: Date }>(
    'SELECT name, applied_at FROM schema_migrations ORDER BY id ASC;',
  );
  return new Map(result.rows.map((row) => [row.name, row.applied_at]));
}

/**
 * Runs pending migrations against the database.
 * Uses advisory locks for concurrency prevention and individual transactions per migration.
 */
export async function runMigrations(
  pool: pg.Pool = getDatabasePool(),
  migrationsDir: string = path.resolve(process.cwd(), 'database/migrations'),
): Promise<MigrationResult> {
  const files = getMigrationFiles(migrationsDir);
  const client = await pool.connect();

  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    logger.info('Acquiring migration advisory lock...');
    await client.query('SELECT pg_advisory_lock($1);', [MIGRATION_ADVISORY_LOCK_ID]);
    logger.info('Advisory lock acquired.');

    const appliedMap = await getAppliedMigrations(client);

    for (const file of files) {
      if (appliedMap.has(file)) {
        skipped.push(file);
        continue;
      }

      const filePath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(filePath, 'utf-8');

      logger.info(`Applying migration: ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1);', [file]);
        await client.query('COMMIT');
        applied.push(file);
        logger.info(`Successfully applied migration: ${file}`);
      } catch (migrationError) {
        await client.query('ROLLBACK');
        logger.error(`Migration failed on "${file}". Transaction rolled back.`, migrationError);
        throw migrationError;
      }
    }

    return { applied, skipped };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1);', [MIGRATION_ADVISORY_LOCK_ID]);
      logger.info('Migration advisory lock released.');
    } catch (unlockError) {
      logger.error('Failed to release migration advisory lock', unlockError);
    }
    client.release();
  }
}
