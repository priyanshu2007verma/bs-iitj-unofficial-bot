import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { getDatabasePool } from './pool.js';
import { logger } from '../shared/logger.js';
import {
  FORWARD_MIGRATION_PATTERN,
  validatePendingMigrationsSecurity,
} from './migration-validator.js';

// Postgres advisory lock ID for migrations to prevent concurrent executions
export const MIGRATION_ADVISORY_LOCK_ID = 894371928;
export { FORWARD_MIGRATION_PATTERN };

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export interface MigrationStatus {
  name: string;
  applied: boolean;
  appliedAt?: Date;
}

export interface RunMigrationsOptions {
  migrationsDir?: string;
  only?: string;
}

/**
 * Scans a directory and returns all forward migration .sql files in deterministic ascending order.
 * Files not matching FORWARD_MIGRATION_PATTERN (e.g. rollback_*.sql) are strictly excluded.
 */
export function getMigrationFiles(migrationsDir: string): string[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found at: ${migrationsDir}`);
  }

  return fs
    .readdirSync(migrationsDir)
    .filter((file) => FORWARD_MIGRATION_PATTERN.test(file))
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
 * Supports optional single-migration execution via options.only.
 */
export async function runMigrations(
  pool: pg.Pool = getDatabasePool(),
  migrationsDirOrOptions?: string | RunMigrationsOptions,
): Promise<MigrationResult> {
  const migrationsDir =
    typeof migrationsDirOrOptions === 'string'
      ? migrationsDirOrOptions
      : (migrationsDirOrOptions?.migrationsDir ??
        path.resolve(process.cwd(), 'database/migrations'));

  const only =
    typeof migrationsDirOrOptions === 'object' ? migrationsDirOrOptions.only : undefined;

  const files = getMigrationFiles(migrationsDir);

  // Validate --only parameter before acquiring connection or locks
  if (only !== undefined) {
    if (only.includes('/') || only.includes('\\') || path.basename(only) !== only) {
      throw new Error(`Invalid migration filename: "${only}". Path separators are not allowed.`);
    }
    if (!FORWARD_MIGRATION_PATTERN.test(only)) {
      throw new Error(
        `Invalid migration filename: "${only}". Must match forward migration pattern (${FORWARD_MIGRATION_PATTERN}).`,
      );
    }
    if (!files.includes(only)) {
      throw new Error(`Unknown migration: "${only}". File not found in forward migrations.`);
    }
  }

  const client = await pool.connect();

  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    logger.info('Acquiring migration advisory lock...');
    await client.query('SELECT pg_advisory_lock($1);', [MIGRATION_ADVISORY_LOCK_ID]);
    logger.info('Advisory lock acquired.');

    const appliedMap = await getAppliedMigrations(client);
    const pendingFiles = files.filter((file) => !appliedMap.has(file));

    // Determine target files to apply
    let filesToApply: string[];
    if (only !== undefined) {
      if (appliedMap.has(only)) {
        logger.info(`Target migration "${only}" is already applied.`);
        return { applied: [], skipped: [only] };
      }

      if (pendingFiles.length === 0 || pendingFiles[0] !== only) {
        const expectedNext = pendingFiles[0] ?? 'none (all applied)';
        throw new Error(
          `Cannot apply migration "${only}" out of order. Next pending migration is "${expectedNext}".`,
        );
      }
      filesToApply = [only];
    } else {
      filesToApply = pendingFiles;
      for (const file of files) {
        if (appliedMap.has(file)) {
          skipped.push(file);
        }
      }
    }

    // Offline security validation BEFORE opening migration transaction
    if (filesToApply.length > 0) {
      logger.info(
        `Running offline security validation on ${filesToApply.length} pending migration(s)...`,
      );
      validatePendingMigrationsSecurity(migrationsDir, filesToApply);
      logger.info('Offline migration security validation passed.');
    }

    for (const file of filesToApply) {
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
