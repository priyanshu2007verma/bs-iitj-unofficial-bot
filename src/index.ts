import { loadConfig } from './config/index.js';
import { logger, setLogLevel } from './shared/logger.js';
import { startBot } from './app/client.js';

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    setLogLevel(config.LOG_LEVEL);

    logger.info('Starting BS IITJ Unofficial Bot (Phase 1)...', {
      nodeEnv: config.NODE_ENV,
      logLevel: config.LOG_LEVEL,
      appId: config.DISCORD_APPLICATION_ID,
    });

    await startBot(config);
  } catch (error) {
    logger.error('Failed to start BS IITJ Unofficial Bot', error);
    process.exit(1);
  }
}

void main();
