import { loadConfig } from '../src/config/index.js';
import { runMigrations } from '../src/database/migrator.js';
import { closeDatabasePool } from '../src/database/pool.js';
import { logger, setLogLevel } from '../src/shared/logger.js';

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    setLogLevel(config.LOG_LEVEL);

    logger.info('Starting database migration runner...');
    const result = await runMigrations();

    logger.info('Database migrations finished.', {
      appliedCount: result.applied.length,
      skippedCount: result.skipped.length,
      applied: result.applied,
    });

    await closeDatabasePool();
    process.exit(0);
  } catch (error) {
    logger.error('Database migration run failed', error);
    await closeDatabasePool();
    process.exit(1);
  }
}

void main();
