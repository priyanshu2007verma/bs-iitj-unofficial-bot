import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Guild,
  Message,
  MessageFlags,
  VoiceState,
  type TextBasedChannel,
} from 'discord.js';
import { assertSafeSelfRole } from '../reaction-roles/index.js';
import { logger } from '../shared/logger.js';
import { LevelsRepository } from './levels.repository.js';
import {
  renderAsciiProgressBar,
  xpForLevel,
  type GuildXpConfig,
  type MemberXpRecord,
  type XpSource,
} from './types.js';

export function buildRankPromotionEmbed(params: {
  userId: string;
  newLevel: number;
  totalXp: number;
  unlockedRoles: string[];
}): EmbedBuilder {
  const { bar, percent } = renderAsciiProgressBar(params.totalXp, params.newLevel, 10);
  const embed = new EmbedBuilder()
    .setAuthor({ name: 'PROGRESSION ENGINE · LEVEL UP' })
    .setTitle(`◈ RANK PROMOTION · LEVEL ${String(params.newLevel).padStart(2, '0')}`)
    .setColor(0x00e5ff)
    .setDescription(
      `▸ <@${params.userId}> reached **Level ${params.newLevel}**\n` +
        `\`${bar}\` **${percent}%** · \`${params.totalXp.toLocaleString()} Total XP\``,
    )
    .setTimestamp();

  if (params.unlockedRoles.length > 0) {
    embed.addFields({
      name: '◈ UNLOCKED ROLES',
      value: params.unlockedRoles.map((r) => `<@&${r}>`).join(' · '),
      inline: false,
    });
  }

  return embed;
}

export function buildRankCardEmbed(params: {
  username: string;
  avatarUrl: string | null;
  record: MemberXpRecord;
  rank: number;
  totalMembers: number;
}): EmbedBuilder {
  const { record, rank, totalMembers } = params;
  const { bar, percent, currentIntoLevel, levelSpan } = renderAsciiProgressBar(
    record.totalXp,
    record.level,
    12,
  );
  const nextLevelXp = xpForLevel(record.level + 1);

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'PROGRESSION ENGINE · RANK CARD' })
    .setTitle(`◈ ${params.username.toUpperCase()}`)
    .setColor(0x00e5ff)
    .setDescription(
      `\`${bar}\` **${percent}%** (${currentIntoLevel.toLocaleString()} / ${levelSpan.toLocaleString()} XP to Level ${record.level + 1})\n` +
        `Next Milestone: \`${nextLevelXp.toLocaleString()} XP\``,
    )
    .addFields(
      { name: '◉ RANK', value: `\`#${rank} / ${totalMembers}\``, inline: true },
      { name: '▸ LEVEL', value: `\`LVL ${String(record.level).padStart(2, '0')}\``, inline: true },
      { name: '◈ TOTAL XP', value: `\`${record.totalXp.toLocaleString()}\``, inline: true },
      {
        name: '▸ XP BREAKDOWN',
        value: `Bounties: \`${record.bountyXp}\` · Chat: \`${record.chatXp}\` · Voice: \`${record.voiceXp}\``,
        inline: false,
      },
    )
    .setTimestamp();

  if (params.avatarUrl) {
    embed.setThumbnail(params.avatarUrl);
  }
  return embed;
}

export function buildXpLeaderboardEmbed(
  guildName: string,
  data: {
    entries: Array<MemberXpRecord & { rank: number }>;
    totalMembers: number;
    page: number;
    totalPages: number;
  },
): EmbedBuilder {
  const lines =
    data.entries.length > 0
      ? data.entries.map((e) => {
          const rankTag = `\`#${String(e.rank).padStart(2, '0')}\``;
          const { bar } = renderAsciiProgressBar(e.totalXp, e.level, 8);
          return (
            `${rankTag} <@${e.userId}> · \`LVL ${String(e.level).padStart(2, '0')}\` · ` +
            `**${e.totalXp.toLocaleString()} XP** \`${bar}\``
          );
        })
      : ['*No XP recorded yet. Chat, join voice, or ship modules/projects to climb the ranks.*'];

  return new EmbedBuilder()
    .setAuthor({ name: `${guildName.toUpperCase()} · PROGRESSION REGISTRY` })
    .setTitle('◈ SERVER XP & LEVEL LEADERBOARD')
    .setColor(0x00e5ff)
    .setDescription(lines.join('\n'))
    .addFields(
      { name: '◉ INDEXED', value: `\`${data.totalMembers} Members\``, inline: true },
      { name: '▸ FORMULA', value: '`100 × Lvl²`', inline: true },
      { name: '◈ SOURCES', value: '`Chat · Voice · Bounties`', inline: true },
    )
    .setFooter({
      text: `◈ PAGE ${data.page}/${data.totalPages} · LIVE UNIFIED XP & LEVEL BOARD`,
    })
    .setTimestamp();
}

export function buildXpLeaderboardComponents(
  page: number,
  totalPages: number,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons: ButtonBuilder[] = [
    new ButtonBuilder()
      .setCustomId('levels:my_rank')
      .setLabel('◉ My Rank')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`levels:lb_page:${page - 1}`)
      .setLabel('◂ Prev')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`levels:lb_page:${page + 1}`)
      .setLabel('Next ▸')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages),
  ];
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)];
}

const chatCooldownMemory = new Map<string, number>();
const leaderboardTimers = new Map<string, NodeJS.Timeout>();
const leaderboardRepostInFlight = new Set<string>();

export class LevelsService {
  private readonly repo: LevelsRepository;
  private voiceInterval: NodeJS.Timeout | null = null;

  constructor(repo: LevelsRepository = new LevelsRepository()) {
    this.repo = repo;
  }

  async awardXp(
    client: Client | null,
    params: {
      guildId: string;
      guildName?: string;
      userId: string;
      amount: number;
      source: XpSource;
      announceChannelId?: string | null;
      voiceMinutesDelta?: number;
      checkChatCooldownSeconds?: number;
    },
  ): Promise<{ awarded: boolean; oldLevel: number; newLevel: number; record: MemberXpRecord }> {
    const res = await this.repo.addXpAtomic(params);
    if (!res.awarded) return res;

    const guild = client?.guilds.cache.get(params.guildId);
    const unlockedRoles: string[] = [];

    if (res.newLevel > res.oldLevel) {
      const rewards = await this.repo.listRoleRewards(params.guildId);
      const eligible = rewards.filter((r) => r.level <= res.newLevel);

      if (guild && eligible.length > 0) {
        const member =
          guild.members.cache.get(params.userId) ??
          (await guild.members.fetch(params.userId).catch(() => null));
        const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));

        if (member) {
          for (const reward of eligible) {
            if (member.roles.cache.has(reward.roleId)) continue;
            const role =
              guild.roles.cache.get(reward.roleId) ??
              (await guild.roles.fetch(reward.roleId).catch(() => null));
            if (!role) continue;
            try {
              assertSafeSelfRole(role, botMember);
              await member.roles.add(role.id, `Level ${res.newLevel} milestone unlock`);
              unlockedRoles.push(role.id);
            } catch (err) {
              logger.warn('[LEVELS] Skipped unsafe milestone role', {
                guildId: params.guildId,
                roleId: reward.roleId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }
        }
      }

      const config = await this.repo.getConfig(params.guildId);
      const targetChId = config.levelUpChannelId ?? params.announceChannelId ?? null;
      if (guild && targetChId) {
        const ch = await guild.channels.fetch(targetChId).catch(() => null);
        if (ch && 'send' in ch && typeof ch.send === 'function') {
          await (ch as unknown as { send: (d: unknown) => Promise<unknown> })
            .send({
              content: `<@${params.userId}>`,
              embeds: [
                buildRankPromotionEmbed({
                  userId: params.userId,
                  newLevel: res.newLevel,
                  totalXp: res.record.totalXp,
                  unlockedRoles,
                }),
              ],
              allowedMentions: { users: [params.userId], roles: [] },
            })
            .catch(() => {});
        }
      }
    }

    if (client) {
      const config = await this.repo.getConfig(params.guildId);
      if (config.leaderboardChannelId) {
        this.scheduleStickyLeaderboardReposition(client, params.guildId);
      }
    }

    return res;
  }

  async handleChatMessage(message: Message, client: Client): Promise<void> {
    if (!message.guild || !message.guildId) return;
    if (message.author.bot || message.webhookId || message.system) return;

    const config = await this.repo.getConfig(message.guildId);
    if (!config.enabled || config.messageXpMax <= 0) return;

    // Fast in-memory cooldown guard before opening a DB transaction
    const memKey = `${message.guildId}:${message.author.id}`;
    const lastMs = chatCooldownMemory.get(memKey) ?? 0;
    const nowMs = Date.now();
    if (config.messageCooldownSeconds > 0 && nowMs - lastMs < config.messageCooldownSeconds * 1000) {
      return;
    }

    const span = Math.max(0, config.messageXpMax - config.messageXpMin);
    const amount = config.messageXpMin + Math.floor(Math.random() * (span + 1));

    const res = await this.awardXp(client, {
      guildId: message.guildId,
      guildName: message.guild.name,
      userId: message.author.id,
      amount,
      source: 'chat',
      announceChannelId: message.channelId,
      checkChatCooldownSeconds: config.messageCooldownSeconds,
    });

    if (res.awarded) {
      chatCooldownMemory.set(memKey, nowMs);
    }
  }

  startVoiceXpLoop(client: Client): void {
    if (this.voiceInterval) return;
    this.voiceInterval = setInterval(() => {
      void this.accrueVoiceXpTick(client).catch(() => {});
    }, 60_000);
    if (typeof this.voiceInterval.unref === 'function') {
      this.voiceInterval.unref();
    }
  }

  stopVoiceXpLoop(): void {
    if (this.voiceInterval) {
      clearInterval(this.voiceInterval);
      this.voiceInterval = null;
    }
  }

  async accrueVoiceXpTick(client: Client): Promise<void> {
    for (const guild of client.guilds.cache.values()) {
      const config = await this.repo.getConfig(guild.id);
      if (!config.enabled || config.voiceXpPerMinute <= 0) continue;

      for (const vs of guild.voiceStates.cache.values()) {
        if (!vs.channelId || !vs.channel) continue;
        if (vs.member?.user?.bot) continue;
        if (vs.mute || vs.deaf || vs.selfMute || vs.selfDeaf) continue;

        const activeHumans = vs.channel.members.filter((m) => !m.user.bot).size;
        if (activeHumans < 2) continue;

        await this.awardXp(client, {
          guildId: guild.id,
          guildName: guild.name,
          userId: vs.id,
          amount: config.voiceXpPerMinute,
          source: 'voice',
          voiceMinutesDelta: 1,
        });
      }
    }
  }

  async deployLeaderboardPanel(
    guild: Guild,
    channel: TextBasedChannel,
  ): Promise<GuildXpConfig> {
    if (!('send' in channel) || typeof channel.send !== 'function') {
      throw new Error('Target channel does not support sending messages.');
    }

    const data = await this.repo.listLeaderboard(guild.id, 1, 10);
    const msg = await channel.send({
      embeds: [buildXpLeaderboardEmbed(guild.name, data)],
      components: buildXpLeaderboardComponents(data.page, data.totalPages),
    });

    return this.repo.upsertConfig(
      {
        guildId: guild.id,
        leaderboardChannelId: (channel as { id: string }).id,
        leaderboardMessageId: msg.id,
      },
      guild.name,
    );
  }

  scheduleStickyLeaderboardReposition(
    clientOrGuild: Client | Guild,
    guildId: string,
    delayMs = 5000,
  ): void {
    const existing = leaderboardTimers.get(guildId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      leaderboardTimers.delete(guildId);
      void this.repostStickyLeaderboardAtBottom(clientOrGuild, guildId).catch((err) => {
        logger.warn('[LEVELS] Scheduled sticky XP leaderboard update failed', {
          guildId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    leaderboardTimers.set(guildId, timer);
  }

  async repostStickyLeaderboardAtBottom(
    clientOrGuild: Client | Guild,
    guildIdArg?: string,
  ): Promise<{ updated: boolean; messageId?: string }> {
    const guild: Guild | undefined =
      'channels' in clientOrGuild && 'id' in clientOrGuild && !('guilds' in clientOrGuild)
        ? (clientOrGuild as Guild)
        : guildIdArg
          ? (clientOrGuild as Client).guilds.cache.get(guildIdArg)
          : undefined;

    if (!guild) return { updated: false };
    if (leaderboardRepostInFlight.has(guild.id)) return { updated: false };

    const config = await this.repo.getConfig(guild.id, true);
    if (!config.leaderboardChannelId) return { updated: false };

    leaderboardRepostInFlight.add(guild.id);
    try {
      const ch = await guild.channels.fetch(config.leaderboardChannelId).catch(() => null);
      if (!ch || !('send' in ch) || typeof ch.send !== 'function') {
        return { updated: false };
      }

      const data = await this.repo.listLeaderboard(guild.id, 1, 10);
      const payload = {
        embeds: [buildXpLeaderboardEmbed(guild.name, data)],
        components: buildXpLeaderboardComponents(data.page, data.totalPages),
      };

      const textChannel = ch as unknown as TextBasedChannel & {
        send: (d: unknown) => Promise<{ id: string }>;
      };

      if (!config.stickyLeaderboard && config.leaderboardMessageId) {
        const existingMsg = await textChannel.messages
          ?.fetch(config.leaderboardMessageId)
          .catch(() => null);
        if (existingMsg && typeof existingMsg.edit === 'function') {
          await existingMsg.edit(payload).catch(() => {});
          return { updated: true, messageId: existingMsg.id };
        }
      }

      if (config.leaderboardMessageId) {
        const oldMsg = await textChannel.messages
          ?.fetch(config.leaderboardMessageId)
          .catch(() => null);
        if (oldMsg && typeof oldMsg.delete === 'function') {
          await oldMsg.delete().catch(() => {});
        }
      }

      const sent = await textChannel.send(payload);
      await this.repo.upsertConfig(
        {
          guildId: guild.id,
          leaderboardChannelId: config.leaderboardChannelId,
          leaderboardMessageId: sent.id,
        },
        guild.name,
      );
      return { updated: true, messageId: sent.id };
    } finally {
      leaderboardRepostInFlight.delete(guild.id);
    }
  }

  async handleChannelMessageForSticky(message: Message, client: Client): Promise<void> {
    if (!message.guildId || !message.guild) return;
    const config = await this.repo.getConfig(message.guildId);
    if (
      !config.leaderboardChannelId ||
      !config.stickyLeaderboard ||
      config.leaderboardChannelId !== message.channelId
    ) {
      return;
    }
    if (message.id === config.leaderboardMessageId) return;
    if (
      message.author?.id === client.user?.id &&
      message.embeds?.[0]?.title?.includes('XP & LEVEL LEADERBOARD')
    ) {
      return;
    }
    this.scheduleStickyLeaderboardReposition(client, message.guildId, 3000);
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;

    if (interaction.customId === 'levels:my_rank') {
      const { record, rank, totalMembers } = await this.repo.getMemberRank(
        interaction.guildId,
        interaction.user.id,
      );
      const embed = buildRankCardEmbed({
        username: interaction.user.username,
        avatarUrl: interaction.user.displayAvatarURL({ size: 256 }),
        record,
        rank,
        totalMembers,
      });
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    if (interaction.customId.startsWith('levels:lb_page:')) {
      const requestedPage = Number.parseInt(interaction.customId.split(':')[2] ?? '1', 10) || 1;
      const data = await this.repo.listLeaderboard(interaction.guildId, requestedPage, 10);
      await interaction.update({
        embeds: [buildXpLeaderboardEmbed(interaction.guild.name, data)],
        components: buildXpLeaderboardComponents(data.page, data.totalPages),
      });
    }
  }
}

let activeLevelsService: LevelsService | null = null;

export function setActiveLevelsService(service: LevelsService | null): void {
  activeLevelsService = service;
}

export function getActiveLevelsService(): LevelsService | null {
  return activeLevelsService;
}

export function clearLevelsChatCooldownCache(): void {
  chatCooldownMemory.clear();
}

export type { VoiceState };
