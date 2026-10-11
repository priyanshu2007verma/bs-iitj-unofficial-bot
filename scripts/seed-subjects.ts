import { loadConfig } from '../src/config/index.js';
import { GuildConfigRepository } from '../src/database/repositories/guild-config.repository.js';
import { AcademicService } from '../src/academic/services/academic.service.js';
import { closeDatabasePool } from '../src/database/pool.js';
import { logger, setLogLevel } from '../src/shared/logger.js';

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    setLogLevel(config.LOG_LEVEL);

    // Parse target guild ID from CLI argument or default to DISCORD_DEVELOPMENT_GUILD_ID
    const guildArgIndex = process.argv.indexOf('--guild');
    const guildId =
      guildArgIndex !== -1 && process.argv[guildArgIndex + 1]
        ? process.argv[guildArgIndex + 1]!
        : config.DISCORD_DEVELOPMENT_GUILD_ID;

    logger.info(`Starting initial subject seeding for guild: ${guildId}...`);

    // Ensure parent guild record exists
    const guildRepo = new GuildConfigRepository();
    await guildRepo.upsertGuild({
      id: guildId,
      name: 'BS IITJ Development Guild',
    });

    const academicService = new AcademicService();
    const result = await academicService.seedInitialSubjects(guildId);

    logger.info('Subject seeding completed successfully.', {
      guildId,
      createdSubjects: result.created,
      existingSubjects: result.existing,
      totalCount: result.created.length + result.existing.length,
    });

    await closeDatabasePool();
    process.exit(0);
  } catch (error) {
    logger.error('Failed to seed initial subjects', error);
    await closeDatabasePool();
    process.exit(1);
  }
}

void main();
