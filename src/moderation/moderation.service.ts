import {
  Client,
  EmbedBuilder,
  Guild,
  GuildMember,
  type TextBasedChannel,
} from 'discord.js';
import { logger } from '../shared/logger.js';
import { ModerationRepository } from './moderation.repository.js';
import type { ModerationAction, ModerationCase } from './types.js';

export function resolveReasonAlias(
  rawReason: string,
  aliases: Record<string, string>,
): string {
  const trimmed = rawReason.trim();
  if (!trimmed) return 'No reason provided.';
  const lower = trimmed.toLowerCase();
  for (const [key, expanded] of Object.entries(aliases)) {
    if (key.toLowerCase() === lower) {
      return expanded;
    }
  }
  return trimmed;
}

export function parseDurationMs(input: string): number {
  const match = input.trim().toLowerCase().match(/^(\d+)\s*(m|min|mins|h|hr|hrs|d|day|days)$/);
  if (!match) {
    throw new Error('Invalid duration format. Use e.g. `10m`, `2h`, or `1d` (max 28d).');
  }
  const value = Number.parseInt(match[1]!, 10);
  const unit = match[2]!;
  let ms = 0;
  if (unit.startsWith('m')) ms = value * 60_000;
  else if (unit.startsWith('h')) ms = value * 3_600_000;
  else ms = value * 86_400_000;

  const maxMs = 28 * 86_400_000;
  if (ms <= 0 || ms > maxMs) {
    throw new Error('Timeout duration must be between 1 minute and 28 days.');
  }
  return ms;
}

const ACTION_COLORS: Record<ModerationAction, number> = {
  WARN: 0xf59e0b,
  TIMEOUT: 0xf97316,
  KICK: 0xef4444,
  BAN: 0xdc2626,
  UNBAN: 0x10b981,
  AUTOMOD_DELETE: 0x6366f1,
  AUTOMOD_WARN: 0xf59e0b,
  AUTOMOD_TIMEOUT: 0xf97316,
};

export class ModerationService {
  private readonly repo: ModerationRepository;

  constructor(repo: ModerationRepository = new ModerationRepository()) {
    this.repo = repo;
  }

  async sendLogEmbed(
    guild: Guild,
    modLogChannelId: string | null,
    embed: EmbedBuilder,
  ): Promise<void> {
    if (!modLogChannelId) return;
    try {
      const channel = (await guild.channels.fetch(modLogChannelId).catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<unknown> })
        | null;
      if (channel && typeof channel.send === 'function') {
        await channel.send({ embeds: [embed] });
      }
    } catch (err) {
      logger.warn('[MODERATION] Failed to post mod log embed', {
        guildId: guild.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async dmUserSafely(
    client: Client,
    userId: string,
    guildName: string,
    modCase: ModerationCase,
  ): Promise<void> {
    try {
      const user = await client.users.fetch(userId);
      const embed = new EmbedBuilder()
        .setTitle(`Moderation Notice — ${guildName}`)
        .setColor(ACTION_COLORS[modCase.action])
        .addFields(
          { name: 'Action', value: modCase.action, inline: true },
          { name: 'Case', value: `#${modCase.caseNumber}`, inline: true },
          { name: 'Reason', value: modCase.reason },
        )
        .setTimestamp();
      await user.send({ embeds: [embed] });
    } catch {
      // Closed DMs are expected for some members
    }
  }

  private buildCaseEmbed(modCase: ModerationCase): EmbedBuilder {
    return new EmbedBuilder()
      .setTitle(`Case #${modCase.caseNumber} • ${modCase.action}`)
      .setColor(ACTION_COLORS[modCase.action])
      .addFields(
        { name: 'Member', value: `<@${modCase.userId}> (\`${modCase.userId}\`)`, inline: true },
        {
          name: 'Moderator',
          value:
            modCase.moderatorId === 'AUTOMOD'
              ? 'Chancellor Shiba Auto-Mod'
              : `<@${modCase.moderatorId}>`,
          inline: true,
        },
        { name: 'Reason', value: modCase.reason },
      )
      .setTimestamp(modCase.createdAt);
  }

  async warn(params: {
    guild: Guild;
    client: Client;
    targetUserId: string;
    moderatorId: string;
    rawReason: string;
  }): Promise<ModerationCase> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);
    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.targetUserId,
      moderatorId: params.moderatorId,
      action: 'WARN',
      reason,
    });

    if (cfg.dmOnPunish) {
      await this.dmUserSafely(params.client, params.targetUserId, params.guild.name, modCase);
    }
    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, this.buildCaseEmbed(modCase));
    return modCase;
  }

  async timeout(params: {
    guild: Guild;
    client: Client;
    member: GuildMember;
    moderatorId: string;
    durationInput: string;
    rawReason: string;
  }): Promise<ModerationCase> {
    const durationMs = parseDurationMs(params.durationInput);
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);

    await params.member.timeout(durationMs, reason);
    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.member.id,
      moderatorId: params.moderatorId,
      action: 'TIMEOUT',
      reason,
      metadata: { durationInput: params.durationInput, durationMs },
    });

    if (cfg.dmOnPunish) {
      await this.dmUserSafely(params.client, params.member.id, params.guild.name, modCase);
    }
    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, this.buildCaseEmbed(modCase));
    return modCase;
  }

  async kick(params: {
    guild: Guild;
    client: Client;
    member: GuildMember;
    moderatorId: string;
    rawReason: string;
  }): Promise<ModerationCase> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);

    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.member.id,
      moderatorId: params.moderatorId,
      action: 'KICK',
      reason,
    });

    if (cfg.dmOnPunish) {
      await this.dmUserSafely(params.client, params.member.id, params.guild.name, modCase);
    }
    await params.member.kick(reason);
    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, this.buildCaseEmbed(modCase));
    return modCase;
  }

  async ban(params: {
    guild: Guild;
    client: Client;
    targetUserId: string;
    moderatorId: string;
    rawReason: string;
    deleteDays?: number;
  }): Promise<ModerationCase> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);
    const deleteMessageSeconds = Math.max(0, Math.min(7, params.deleteDays ?? 0)) * 86400;

    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.targetUserId,
      moderatorId: params.moderatorId,
      action: 'BAN',
      reason,
      metadata: { deleteDays: params.deleteDays ?? 0 },
    });

    if (cfg.dmOnPunish) {
      await this.dmUserSafely(params.client, params.targetUserId, params.guild.name, modCase);
    }
    await params.guild.members.ban(params.targetUserId, {
      reason,
      deleteMessageSeconds,
    });
    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, this.buildCaseEmbed(modCase));
    return modCase;
  }

  async unban(params: {
    guild: Guild;
    targetUserId: string;
    moderatorId: string;
    rawReason: string;
  }): Promise<ModerationCase> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);

    await params.guild.members.unban(params.targetUserId, reason);
    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.targetUserId,
      moderatorId: params.moderatorId,
      action: 'UNBAN',
      reason,
    });

    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, this.buildCaseEmbed(modCase));
    return modCase;
  }

  async getUserCases(guildId: string, userId: string): Promise<ModerationCase[]> {
    return this.repo.getUserCases(guildId, userId);
  }

  async getRecentCases(guildId: string): Promise<ModerationCase[]> {
    return this.repo.getRecentCases(guildId);
  }

  async pardonCase(params: {
    guild: Guild;
    caseNumber: number;
    moderatorId: string;
    reason: string;
  }): Promise<ModerationCase | null> {
    const updated = await this.repo.pardonCase(
      params.guild.id,
      params.caseNumber,
      params.moderatorId,
      params.reason,
    );
    if (updated) {
      const cfg = await this.repo.getAutoModConfig(params.guild.id);
      const embed = new EmbedBuilder()
        .setTitle(`Case #${updated.caseNumber} Pardoned`)
        .setColor(0x10b981)
        .addFields(
          { name: 'Member', value: `<@${updated.userId}>`, inline: true },
          { name: 'Pardoned By', value: `<@${params.moderatorId}>`, inline: true },
          { name: 'Pardon Reason', value: params.reason },
        )
        .setTimestamp();
      await this.sendLogEmbed(params.guild, cfg.modLogChannelId, embed);
    }
    return updated;
  }

  async logPurgeSummary(params: {
    guild: Guild;
    channelId: string;
    moderatorId: string;
    deletedCount: number;
    filter: string;
  }): Promise<void> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const embed = new EmbedBuilder()
      .setTitle('Bulk Message Purge')
      .setColor(0x6366f1)
      .addFields(
        { name: 'Channel', value: `<#${params.channelId}>`, inline: true },
        { name: 'Moderator', value: `<@${params.moderatorId}>`, inline: true },
        { name: 'Deleted', value: `${params.deletedCount} messages (${params.filter})`, inline: true },
      )
      .setTimestamp();
    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, embed);
  }
}
