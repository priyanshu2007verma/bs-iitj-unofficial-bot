import { loadConfig } from '../src/config/index.js';
import { syncApplicationCommands } from '../src/commands/sync.js';
import { logger, setLogLevel } from '../src/shared/logger.js';

export async function registerCommands(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.LOG_LEVEL);
  await syncApplicationCommands({ config });
}

// Execute directly if run as a script
if (process.argv[1]?.includes('register-commands')) {
  registerCommands()
    .then(() => {
      logger.info('Command registration completed successfully.');
      process.exit(0);
    })
    .catch((error) => {
      logger.error('Command registration failed', error);
      process.exit(1);
    });
}
