import { loadConfig } from '../src/config/index.js';
import {
  GuildConfigRepository,
  snowflakeSchema,
} from '../src/database/repositories/guild-config.repository.js';
import { logger, setLogLevel } from '../src/shared/logger.js';

interface CliArgs {
  guildId?: string;
  classesChannelId?: string;
  testsChannelId?: string;
  announcementsChannelId?: string;
  resourcesChannelId?: string;
  force: boolean;
}

function parseArgs(args: string[]): CliArgs {
  const result: CliArgs = { force: false };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--guild' && args[i + 1]) {
      result.guildId = args[++i];
    } else if (arg === '--classes' && args[i + 1]) {
      result.classesChannelId = args[++i];
    } else if (arg === '--tests' && args[i + 1]) {
      result.testsChannelId = args[++i];
    } else if (arg === '--announcements' && args[i + 1]) {
      result.announcementsChannelId = args[++i];
    } else if (arg === '--resources' && args[i + 1]) {
      result.resourcesChannelId = args[++i];
    } else if (arg === '--force') {
      result.force = true;
    }
  }

  return result;
}

export async function configureGuildChannels(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.LOG_LEVEL);

  const rawArgs = process.argv.slice(2);
  const parsed = parseArgs(rawArgs);

  const guildId = parsed.guildId || config.DISCORD_DEVELOPMENT_GUILD_ID;

  if (!guildId) {
    logger.error(
      'No guild ID provided. Specify --guild <snowflake> or set DISCORD_DEVELOPMENT_GUILD_ID.',
    );
    process.exit(1);
  }

  // Validate guildId format
  const guildValidation = snowflakeSchema.safeParse(guildId);
  if (!guildValidation.success) {
    logger.error(`Invalid guild ID "${guildId}": must be a 17-20 digit snowflake.`);
    process.exit(1);
  }

  // Validate channel IDs if provided
  const channelUpdates: {
    classesChannelId?: string;
    testsChannelId?: string;
    announcementsChannelId?: string;
    resourcesChannelId?: string;
  } = {};

  if (parsed.classesChannelId) {
    const val = snowflakeSchema.safeParse(parsed.classesChannelId);
    if (!val.success) {
      logger.error(
        `Invalid --classes channel ID "${parsed.classesChannelId}": must be a 17-20 digit snowflake.`,
      );
      process.exit(1);
    }
    channelUpdates.classesChannelId = parsed.classesChannelId;
  }

  if (parsed.testsChannelId) {
    const val = snowflakeSchema.safeParse(parsed.testsChannelId);
    if (!val.success) {
      logger.error(
        `Invalid --tests channel ID "${parsed.testsChannelId}": must be a 17-20 digit snowflake.`,
      );
      process.exit(1);
    }
    channelUpdates.testsChannelId = parsed.testsChannelId;
  }

  if (parsed.announcementsChannelId) {
    const val = snowflakeSchema.safeParse(parsed.announcementsChannelId);
    if (!val.success) {
      logger.error(
        `Invalid --announcements channel ID "${parsed.announcementsChannelId}": must be a 17-20 digit snowflake.`,
      );
      process.exit(1);
    }
    channelUpdates.announcementsChannelId = parsed.announcementsChannelId;
  }

  if (parsed.resourcesChannelId) {
    const val = snowflakeSchema.safeParse(parsed.resourcesChannelId);
    if (!val.success) {
      logger.error(
        `Invalid --resources channel ID "${parsed.resourcesChannelId}": must be a 17-20 digit snowflake.`,
      );
      process.exit(1);
    }
    channelUpdates.resourcesChannelId = parsed.resourcesChannelId;
  }

  if (Object.keys(channelUpdates).length === 0) {
    logger.error('No channel IDs provided to configure. Specify at least one of:');
    logger.error('  --classes <channelId>       Channel for class reminders');
    logger.error('  --tests <channelId>         Channel for test/exam/deadline reminders');
    logger.error('  --announcements <channelId> General announcements channel (fallback)');
    logger.error('  --resources <channelId>     Resources channel');
    logger.error('Optional flags:');
    logger.error('  --guild <guildId>           Target Discord guild ID (defaults to dev guild)');
    logger.error('  --force                     Overwrite existing non-null channel mappings');
    process.exit(1);
  }

  const repo = new GuildConfigRepository();

  // Check existing config to prevent unintended overwrites unless --force is given
  const existing = await repo.getGuildConfig(guildId);
  if (existing && !parsed.force) {
    const conflicts: string[] = [];
    if (
      channelUpdates.classesChannelId &&
      existing.classesChannelId &&
      existing.classesChannelId !== channelUpdates.classesChannelId
    ) {
      conflicts.push(
        `classes (${existing.classesChannelId} -> ${channelUpdates.classesChannelId})`,
      );
    }
    if (
      channelUpdates.testsChannelId &&
      existing.testsChannelId &&
      existing.testsChannelId !== channelUpdates.testsChannelId
    ) {
      conflicts.push(`tests (${existing.testsChannelId} -> ${channelUpdates.testsChannelId})`);
    }
    if (
      channelUpdates.announcementsChannelId &&
      existing.announcementsChannelId &&
      existing.announcementsChannelId !== channelUpdates.announcementsChannelId
    ) {
      conflicts.push(
        `announcements (${existing.announcementsChannelId} -> ${channelUpdates.announcementsChannelId})`,
      );
    }
    if (
      channelUpdates.resourcesChannelId &&
      existing.resourcesChannelId &&
      existing.resourcesChannelId !== channelUpdates.resourcesChannelId
    ) {
      conflicts.push(
        `resources (${existing.resourcesChannelId} -> ${channelUpdates.resourcesChannelId})`,
      );
    }

    if (conflicts.length > 0) {
      logger.error(
        `Guild ${guildId} already has configured channels that differ from input: ${conflicts.join(', ')}. Pass --force to overwrite.`,
      );
      process.exit(1);
    }
  }

  logger.info(`Applying channel configuration for guild ${guildId}...`, channelUpdates);

  const updated = await repo.upsertGuildConfig(
    guildId,
    channelUpdates,
    'BS IITJ Development Guild',
  );

  logger.info(`Successfully configured channels for guild ${guildId}:`, {
    classesChannelId: updated.classesChannelId,
    testsChannelId: updated.testsChannelId,
    announcementsChannelId: updated.announcementsChannelId,
    resourcesChannelId: updated.resourcesChannelId,
    updatedAt: updated.updatedAt,
  });
}

if (process.argv[1]?.includes('configure-guild-channels')) {
  configureGuildChannels()
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error('Failed to configure guild channels', { error: err });
      process.exit(1);
    });
}
