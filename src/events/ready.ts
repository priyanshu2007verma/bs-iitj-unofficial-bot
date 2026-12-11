import { Client, Events } from 'discord.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { isPoolInitialized } from '../database/pool.js';
import { TempVoiceService } from '../temp-voice/index.js';
import { safeSyncApplicationCommandsOnStartup } from '../commands/sync.js';
import { logger } from '../shared/logger.js';

export async function runStartupGuildDiagnostics(
  guildConfigRepo: GuildConfigRepository,
  guildId?: string,
): Promise<void> {
  if (!guildId) {
    logger.info('No development guild configured for startup diagnostics.');
    return;
  }

  try {
    const config = await guildConfigRepo.getGuildConfig(guildId);
    if (!config) {
      logger.warn(
        `Guild configuration does not exist in guild_config for guild ${guildId}. Channel announcements will be skipped until configured.`,
        { guildId },
      );
      return;
    }

    const channelStatus = {
      classesChannelConfigured: Boolean(config.classesChannelId),
      testsChannelConfigured: Boolean(config.testsChannelId),
      announcementsChannelConfigured: Boolean(config.announcementsChannelId),
    };

    logger.info(`Startup guild channel configuration diagnostic for guild ${guildId}:`, {
      guildId,
      classesChannel: config.classesChannelId ?? 'MISSING',
      testsChannel: config.testsChannelId ?? 'MISSING',
      announcementsChannel: config.announcementsChannelId ?? 'MISSING',
      ...channelStatus,
    });

    if (!config.classesChannelId && !config.testsChannelId && !config.announcementsChannelId) {
      logger.warn(
        `No notification channels configured for guild ${guildId}. Please configure classes_channel_id, tests_channel_id, or announcements_channel_id using configure-guild-channels.`,
        { guildId },
      );
    }
  } catch (err) {
    logger.error('Failed to query guild configuration during startup diagnostics', {
      guildId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export function registerReadyEvent(
  client: Client,
  guildConfigRepo?: GuildConfigRepository,
  devGuildId?: string,
): void {
  client.once(Events.ClientReady, async (readyClient) => {
    const hasMembersIntent = readyClient.options.intents.has('GuildMembers');
    logger.info(`Logged in and ready as ${readyClient.user.tag}`, {
      userId: readyClient.user.id,
      guildCount: readyClient.guilds.cache.size,
      hasGuildMembersIntent: hasMembersIntent,
    });
    if (!hasMembersIntent) {
      logger.warn(
        'Privileged GuildMembers intent is not enabled on Discord client. DM reminder broadcasts may not reach uncached members.',
      );
    }

    if (guildConfigRepo && devGuildId) {
      await runStartupGuildDiagnostics(guildConfigRepo, devGuildId);
    }

    // Non-blocking startup command sync so newly deployed commands register automatically
    void safeSyncApplicationCommandsOnStartup({
      applicationId: readyClient.user.id,
      guildId: devGuildId || process.env.DISCORD_GUILD_ID || undefined,
    });

    if (isPoolInitialized()) {
      await new TempVoiceService().cleanupOrphanTempChannels(readyClient);
    }
  });
}
