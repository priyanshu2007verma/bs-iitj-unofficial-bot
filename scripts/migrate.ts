import { loadConfig } from '../src/config/index.js';
import { runMigrations } from '../src/database/migrator.js';
import { closeDatabasePool } from '../src/database/pool.js';
import { logger, setLogLevel } from '../src/shared/logger.js';

function parseOnlyArg(): string | undefined {
  const args = process.argv.slice(2);
  const onlyIndex = args.indexOf('--only');
  if (onlyIndex !== -1) {
    const val = args[onlyIndex + 1];
    if (!val || val.startsWith('--')) {
      throw new Error(
        'Flag --only requires a migration filename argument (e.g. --only 017_harden_bucks_perimeter.sql)',
      );
    }
    return val;
  }
  return undefined;
}

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    setLogLevel(config.LOG_LEVEL);

    const only = parseOnlyArg();
    logger.info(`Starting database migration runner${only ? ` (target: ${only})` : ''}...`);
    const result = await runMigrations(undefined, { only });

    logger.info('Database migrations finished.', {
      appliedCount: result.applied.length,
      skippedCount: result.skipped.length,
      applied: result.applied,
      skipped: result.skipped,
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
