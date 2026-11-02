import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Guild,
  Message,
  MessageFlags,
  PermissionFlagsBits,
  TextChannel,
} from 'discord.js';
import { logger } from '../../shared/logger.js';
import { LeaderboardPanelRepository } from '../repositories/leaderboard-panel.repository.js';
import { EconomyService } from './economy.service.js';
import {
  LEADERBOARD_AUTO_REFRESH_INTERVAL_MS,
  LEADERBOARD_BUTTON_COOLDOWN_SECONDS,
  LEADERBOARD_REFRESH_BUTTON_ID,
  LeaderboardEntry,
  LeaderboardPanelConfig,
} from '../types.js';

let activeLeaderboardServiceInstance: LeaderboardPanelService | null = null;

export function getActiveLeaderboardPanelService(): LeaderboardPanelService | null {
  return activeLeaderboardServiceInstance;
}

export function setActiveLeaderboardPanelService(service: LeaderboardPanelService | null): void {
  activeLeaderboardServiceInstance = service;
}

export class LeaderboardPanelService {
  private readonly panelRepo: LeaderboardPanelRepository;
  private readonly economyService: EconomyService;
  private readonly cooldowns: Map<string, number> = new Map();
  private autoRefreshTimer: NodeJS.Timeout | null = null;
  private isAutoRefreshing = false;

  constructor(
    panelRepo: LeaderboardPanelRepository = new LeaderboardPanelRepository(),
    economyService: EconomyService = new EconomyService(),
  ) {
    this.panelRepo = panelRepo;
    this.economyService = economyService;
  }

  /**
   * Generates the polished Chancellor Shiba leaderboard embed and interactive refresh button.
   */
  async renderLeaderboardPayload(
    guild: Guild,
    entries: LeaderboardEntry[],
  ): Promise<{ embed: EmbedBuilder; components: ActionRowBuilder<ButtonBuilder>[] }> {
    const medals = ['🥇', '🥈', '🥉'];
    const descriptionLines: string[] = [];

    if (entries.length === 0) {
      descriptionLines.push(
        '*No members have active Bucks accounts in this server yet! Run `/daily` or `/work` to join the leaderboard.*',
      );
    } else {
      for (const entry of entries) {
        let memberName = `<@${entry.userId}>`;
        try {
          const cachedMember = guild.members.cache.get(entry.userId);
          if (cachedMember) {
            memberName = cachedMember.displayName || cachedMember.user.username;
          } else {
            const fetchedMember = await guild.members.fetch(entry.userId).catch(() => null);
            if (fetchedMember) {
              memberName = fetchedMember.displayName || fetchedMember.user.username;
            }
          }
        } catch {
          // Fallback to mention format
        }

        const rankBadge = entry.rank <= 3 ? medals[entry.rank - 1] : `🏅 **#${entry.rank}**`;
        const formattedBalance = this.economyService.formatBucks(entry.balance);
        descriptionLines.push(`${rankBadge} • **${memberName}** — \`${formattedBalance}\``);
      }
    }

    const embed = new EmbedBuilder()
      .setTitle(`🏆 CHANCELLOR SHIBA — ${guild.name.toUpperCase()} BUCKS LEADERBOARD`)
      .setColor(0xf1c40f)
      .setDescription(
        `*Official real-time rankings of the top 10 Bucks holders in **${guild.name}**.*\n*Earn Bucks with \`/daily\`, \`/work\`, and server activities!*\n\n` +
          descriptionLines.join('\n\n'),
      )
      .setFooter({
        text: 'CHANCELLOR SHIBA ECONOMY • Auto-refreshes every 5 mins • Last updated',
      })
      .setTimestamp();

    if (typeof guild.iconURL === 'function' && guild.iconURL()) {
      embed.setThumbnail(guild.iconURL());
    }

    const refreshButton = new ButtonBuilder()
      .setCustomId(LEADERBOARD_REFRESH_BUTTON_ID)
      .setLabel('Refresh Leaderboard')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🔄');

    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(refreshButton);

    return {
      embed,
      components: [actionRow],
    };
  }

  /**
   * Sets up or updates the persistent leaderboard panel in a target channel.
   * Guarantees at most one panel exists per guild.
   */
  async setupPanel(
    guild: Guild,
    targetChannel: TextChannel,
  ): Promise<{ message: Message; action: 'created' | 'updated' }> {
    // 1. Verify bot permissions in the target channel
    const botMember = guild.members.me;
    if (!botMember) {
      throw new Error('Bot member details could not be resolved in this server.');
    }

    const permissions = targetChannel.permissionsFor(botMember);
    if (
      !permissions.has(PermissionFlagsBits.ViewChannel) ||
      !permissions.has(PermissionFlagsBits.SendMessages) ||
      !permissions.has(PermissionFlagsBits.EmbedLinks)
    ) {
      throw new Error(
        `Missing permissions in <#${targetChannel.id}>. Required: View Channel, Send Messages, and Embed Links.`,
      );
    }

    // 2. Fetch existing panel configuration
    const existingConfig = await this.panelRepo.getPanel(guild.id);
    const entries = await this.economyService.getLeaderboard(guild.id, 10);
    const { embed, components } = await this.renderLeaderboardPayload(guild, entries);

    if (existingConfig) {
      // If same channel, attempt to edit existing message
      if (existingConfig.channelId === targetChannel.id) {
        try {
          const existingMessage = await targetChannel.messages
            .fetch(existingConfig.messageId)
            .catch(() => null);

          if (existingMessage) {
            await existingMessage.edit({
              embeds: [embed],
              components,
            });
            await this.panelRepo.upsertPanel(guild.id, targetChannel.id, existingMessage.id);
            return { message: existingMessage, action: 'updated' };
          }
        } catch (fetchErr) {
          logger.warn('Failed to fetch existing leaderboard panel message, recreating...', {
            error: fetchErr,
          });
        }
      } else {
        // Channel changed: attempt to clean up old message in former channel
        try {
          const oldChannel = await guild.channels.fetch(existingConfig.channelId).catch(() => null);
          if (oldChannel && oldChannel.type === ChannelType.GuildText) {
            const oldMsg = await (oldChannel as TextChannel).messages
              .fetch(existingConfig.messageId)
              .catch(() => null);
            if (oldMsg) {
              await oldMsg.delete().catch(() => {});
            }
          }
        } catch (cleanupErr) {
          logger.warn('Failed to delete old leaderboard panel in previous channel', {
            error: cleanupErr,
          });
        }
      }
    }

    // Post fresh panel in target channel
    const newMessage = await targetChannel.send({
      embeds: [embed],
      components,
    });

    await this.panelRepo.upsertPanel(guild.id, targetChannel.id, newMessage.id);

    return { message: newMessage, action: 'created' };
  }

  /**
   * Refreshes the existing leaderboard panel in a guild. Recreates if deleted.
   */
  async refreshPanel(guild: Guild): Promise<Message> {
    const config = await this.panelRepo.getPanel(guild.id);
    if (!config) {
      throw new Error(
        'No Bucks leaderboard panel is configured in this server. Use `/bucks-leaderboard setup` first.',
      );
    }

    const channel = await guild.channels.fetch(config.channelId).catch(() => null);
    if (!channel || channel.type !== ChannelType.GuildText) {
      throw new Error(
        `The configured channel <#${config.channelId}> is inaccessible or was deleted.`,
      );
    }

    const textChannel = channel as TextChannel;
    const entries = await this.economyService.getLeaderboard(guild.id, 10);
    const { embed, components } = await this.renderLeaderboardPayload(guild, entries);

    let message = await textChannel.messages.fetch(config.messageId).catch(() => null);

    if (message) {
      await message.edit({
        embeds: [embed],
        components,
      });
      return message;
    }

    // Message was deleted: safely recreate and persist new message ID
    logger.info('Leaderboard panel message was deleted; recreating safely in channel', {
      guildId: guild.id,
      channelId: config.channelId,
    });

    message = await textChannel.send({
      embeds: [embed],
      components,
    });

    await this.panelRepo.upsertPanel(guild.id, config.channelId, message.id);
    return message;
  }

  /**
   * Removes a guild's persistent leaderboard panel.
   */
  async removePanel(guild: Guild): Promise<boolean> {
    const config = await this.panelRepo.getPanel(guild.id);
    if (!config) {
      return false;
    }

    try {
      const channel = await guild.channels.fetch(config.channelId).catch(() => null);
      if (channel && channel.type === ChannelType.GuildText) {
        const message = await (channel as TextChannel).messages
          .fetch(config.messageId)
          .catch(() => null);
        if (message) {
          await message.delete().catch(() => {});
        }
      }
    } catch (delErr) {
      logger.warn('Failed to delete Discord message during panel removal', { error: delErr });
    }

    return this.panelRepo.deletePanel(guild.id);
  }

  /**
   * Handles user interaction with the 'Refresh' button on the panel.
   */
  async handleRefreshButton(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild) {
      await interaction.reply({
        content: 'This button can only be used within a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const guildId = interaction.guild.id;
    const lastRefresh = this.cooldowns.get(guildId) ?? 0;
    const cooldownMs = LEADERBOARD_BUTTON_COOLDOWN_SECONDS * 1000;
    const elapsed = Date.now() - lastRefresh;

    if (elapsed < cooldownMs) {
      const remainingSeconds = Math.ceil((cooldownMs - elapsed) / 1000);
      await interaction.reply({
        content: `⏳ The leaderboard was updated recently. Please wait ${remainingSeconds}s before requesting another refresh.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    this.cooldowns.set(guildId, Date.now());

    // Acknowledge update immediately
    await interaction.deferUpdate();

    try {
      await this.refreshPanel(interaction.guild);
    } catch (err) {
      logger.error('Failed to handle leaderboard panel refresh button', err);
      await interaction.followUp({
        content: `❌ Could not refresh panel: ${err instanceof Error ? err.message : String(err)}`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  /**
   * Starts the centralized auto-refresh background timer (default: every 5 minutes).
   */
  startAutoRefresh(client: Client, intervalMs = LEADERBOARD_AUTO_REFRESH_INTERVAL_MS): void {
    if (this.autoRefreshTimer) {
      return;
    }

    logger.info(
      `Starting LeaderboardPanelService background auto-refresher (interval: ${intervalMs}ms)...`,
    );

    this.autoRefreshTimer = setInterval(() => {
      void this.refreshAllPanels(client);
    }, intervalMs);

    // Initial refresh on startup
    void this.refreshAllPanels(client);
  }

  /**
   * Stops the auto-refresh background timer.
   */
  stopAutoRefresh(): void {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
      logger.info('LeaderboardPanelService background auto-refresher stopped cleanly.');
    }
  }

  /**
   * Iterates through all registered panels and safely updates them without overlapping.
   */
  async refreshAllPanels(client: Client): Promise<void> {
    if (this.isAutoRefreshing) {
      logger.debug('Leaderboard auto-refresh skipped: previous cycle still in progress.');
      return;
    }

    this.isAutoRefreshing = true;

    try {
      const panels = await this.panelRepo.getAllPanels();
      for (const panel of panels) {
        try {
          const guild = await client.guilds.fetch(panel.guildId).catch(() => null);
          if (guild) {
            await this.refreshPanel(guild);
          }
        } catch (panelErr) {
          logger.warn('Failed to auto-refresh leaderboard panel for guild', {
            guildId: panel.guildId,
            error: panelErr instanceof Error ? panelErr.message : String(panelErr),
          });
        }
      }
    } catch (err) {
      logger.error('Error in LeaderboardPanelService refreshAllPanels cycle', err);
    } finally {
      this.isAutoRefreshing = false;
    }
  }

  async getPanelConfig(guildId: string): Promise<LeaderboardPanelConfig | null> {
    return this.panelRepo.getPanel(guildId);
  }
}
