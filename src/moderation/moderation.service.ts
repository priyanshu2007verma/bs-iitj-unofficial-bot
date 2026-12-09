import {
  Client,
  EmbedBuilder,
  Guild,
  GuildMember,
  Message,
  type TextBasedChannel,
} from 'discord.js';
import { logger } from '../shared/logger.js';
import { ModerationRepository } from './moderation.repository.js';
import type {
  EscalationRule,
  ModerationAction,
  ModerationCase,
  UserNote,
} from './types.js';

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

export function parseExtendedDurationMs(input: string): number {
  const match = input
    .trim()
    .toLowerCase()
    .match(/^(\d+)\s*(m|min|mins|h|hr|hrs|d|day|days|w|wk|wks)$/);
  if (!match) {
    throw new Error('Invalid duration format. Use e.g. `30m`, `2h`, `7d`, or `2w` (max 365d).');
  }
  const value = Number.parseInt(match[1]!, 10);
  const unit = match[2]!;
  let ms = 0;
  if (unit.startsWith('m')) ms = value * 60_000;
  else if (unit.startsWith('h')) ms = value * 3_600_000;
  else if (unit.startsWith('w')) ms = value * 7 * 86_400_000;
  else ms = value * 86_400_000;

  const maxMs = 365 * 86_400_000;
  if (ms <= 0 || ms > maxMs) {
    throw new Error('Duration must be between 1 minute and 365 days.');
  }
  return ms;
}

export interface HierarchyMemberLike {
  id: string;
  roles: {
    highest: { position: number };
    cache?: { has: (id: string) => boolean };
  };
}

export function assertModerationHierarchy(params: {
  guildOwnerId: string;
  moderator: HierarchyMemberLike;
  target: HierarchyMemberLike;
  botMember?: HierarchyMemberLike | null;
  managementRoleId?: string | null;
  founderRoleId?: string | null;
}): void {
  const { guildOwnerId, moderator, target, botMember, managementRoleId, founderRoleId } = params;

  if (moderator.id === target.id) {
    throw new Error('You cannot run moderation actions on yourself.');
  }
  if (target.id === guildOwnerId) {
    throw new Error('You cannot moderate the server owner.');
  }

  const isGuildOwner = moderator.id === guildOwnerId;
  const isFounder = Boolean(founderRoleId && moderator.roles.cache?.has(founderRoleId));

  if (!isGuildOwner && !isFounder) {
    if (
      (founderRoleId && target.roles.cache?.has(founderRoleId)) ||
      (managementRoleId && target.roles.cache?.has(managementRoleId))
    ) {
      throw new Error('You cannot moderate Management or Founder staff.');
    }
  }

  if (!isGuildOwner && moderator.roles.highest.position <= target.roles.highest.position) {
    throw new Error('You cannot moderate a member with an equal or higher role than yours.');
  }

  if (botMember && botMember.roles.highest.position <= target.roles.highest.position) {
    throw new Error('My highest role must be above the target member to perform this action.');
  }
}

export interface PurgeFilterOptions {
  userId?: string;
  botsOnly?: boolean;
  linksOnly?: boolean;
  contains?: string;
  nowMs?: number;
}

export function filterPurgeMessages<
  T extends Pick<Message, 'createdTimestamp' | 'author' | 'content' | 'embeds'>,
>(messages: T[], opts: PurgeFilterOptions): T[] {
  const nowMs = opts.nowMs ?? Date.now();
  const maxAgeMs = 14 * 86_400_000 - 60_000;
  const needle = opts.contains?.trim().toLowerCase();

  return messages.filter((m) => {
    if (nowMs - m.createdTimestamp >= maxAgeMs) return false;
    if (opts.userId && m.author?.id !== opts.userId) return false;
    if (opts.botsOnly && !m.author?.bot) return false;
    if (opts.linksOnly && !/https?:\/\/\S+/i.test(m.content ?? '')) return false;
    if (needle && !(m.content ?? '').toLowerCase().includes(needle)) return false;
    return true;
  });
}

export function findMatchingEscalation(
  activeWarnCount: number,
  rules: EscalationRule[],
): EscalationRule | null {
  const sorted = [...rules].sort((a, b) => b.threshold - a.threshold);
  return sorted.find((r) => activeWarnCount === r.threshold) ?? null;
}

const ACTION_COLORS: Record<ModerationAction, number> = {
  WARN: 0xf59e0b,
  TIMEOUT: 0xf97316,
  UNTIMEOUT: 0x10b981,
  KICK: 0xef4444,
  BAN: 0xdc2626,
  UNBAN: 0x10b981,
  SOFTBAN: 0xef4444,
  TEMPBAN: 0xdc2626,
  TEMPROLE: 0x6366f1,
  PURGE: 0x6366f1,
  LOCK: 0xf59e0b,
  UNLOCK: 0x10b981,
  SLOWMODE: 0x6366f1,
  NUKE: 0xef4444,
  VKICK: 0xf97316,
  VMOVE: 0x6366f1,
  AUTOMOD_DELETE: 0x6366f1,
  AUTOMOD_WARN: 0xf59e0b,
  AUTOMOD_TIMEOUT: 0xf97316,
};

let activeSweeperTimer: NodeJS.Timeout | null = null;
let isSweepingTempPunishments = false;

export class ModerationService {
  private readonly repo: ModerationRepository;

  constructor(repo: ModerationRepository = new ModerationRepository()) {
    this.repo = repo;
  }

  async sendLogEmbed(
    guild: Guild,
    modLogChannelId: string | null,
    embed: EmbedBuilder,
  ): Promise<{ channelId: string; messageId: string } | null> {
    if (!modLogChannelId) return null;
    try {
      const channel = (await guild.channels.fetch(modLogChannelId).catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<{ id: string }> })
        | null;
      if (channel && typeof channel.send === 'function') {
        const sent = await channel.send({ embeds: [embed] });
        return { channelId: modLogChannelId, messageId: sent.id };
      }
    } catch (err) {
      logger.warn('[MODERATION] Failed to post mod log embed', {
        guildId: guild.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return null;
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
        .setTitle(`◈ Moderation Notice — ${guildName}`)
        .setColor(ACTION_COLORS[modCase.action] ?? 0x5865f2)
        .addFields(
          { name: '▸ Action', value: modCase.action, inline: true },
          { name: '◉ Case', value: `#${modCase.caseNumber}`, inline: true },
          { name: '▸ Reason', value: modCase.reason },
        )
        .setTimestamp();
      await user.send({ embeds: [embed] });
    } catch {
      // Closed DMs are expected for some members
    }
  }

  buildCaseEmbed(modCase: ModerationCase): EmbedBuilder {
    const embed = new EmbedBuilder()
      .setTitle(`◈ Case #${modCase.caseNumber}  •  ${modCase.action}`)
      .setColor(ACTION_COLORS[modCase.action] ?? 0x5865f2)
      .addFields(
        { name: '◉ Member', value: `<@${modCase.userId}> (\`${modCase.userId}\`)`, inline: true },
        {
          name: '◈ Moderator',
          value:
            modCase.moderatorId === 'AUTOMOD'
              ? 'Chancellor Shiba Auto-Mod'
              : `<@${modCase.moderatorId}>`,
          inline: true,
        },
        { name: '▸ Reason', value: modCase.reason },
      )
      .setTimestamp(modCase.createdAt);

    if (!modCase.active) {
      embed.setFooter({ text: 'Status: Pardoned / Inactive' });
    }
    return embed;
  }

  private async postAndLinkCaseLog(guild: Guild, modLogChannelId: string | null, modCase: ModerationCase): Promise<void> {
    const sent = await this.sendLogEmbed(guild, modLogChannelId, this.buildCaseEmbed(modCase));
    if (sent) {
      await this.repo
        .updateCaseLogMessage(guild.id, modCase.caseNumber, sent.channelId, sent.messageId)
        .catch(() => {});
    }
  }

  async warn(params: {
    guild: Guild;
    client: Client;
    targetUserId: string;
    moderatorId: string;
    rawReason: string;
    member?: GuildMember | null;
  }): Promise<{ modCase: ModerationCase; escalationCase?: ModerationCase | null }> {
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
    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);

    let escalationCase: ModerationCase | null = null;
    const rules = cfg.escalationRules ?? [];
    if (rules.length > 0) {
      const warnCount = await this.repo.countActiveWarnings(params.guild.id, params.targetUserId);
      const matched = findMatchingEscalation(warnCount, rules);
      if (matched) {
        const escReason = `Auto-escalation (${warnCount} active warnings)`;
        const targetMember =
          params.member ??
          params.guild.members.cache.get(params.targetUserId) ??
          (await params.guild.members.fetch(params.targetUserId).catch(() => null));

        try {
          if (matched.action === 'TIMEOUT' && targetMember) {
            escalationCase = await this.timeout({
              guild: params.guild,
              client: params.client,
              member: targetMember,
              moderatorId: params.client.user?.id ?? 'AUTOMOD',
              durationInput: matched.duration ?? '1h',
              rawReason: escReason,
            });
          } else if (matched.action === 'KICK' && targetMember) {
            escalationCase = await this.kick({
              guild: params.guild,
              client: params.client,
              member: targetMember,
              moderatorId: params.client.user?.id ?? 'AUTOMOD',
              rawReason: escReason,
            });
          } else if (matched.action === 'BAN') {
            escalationCase = await this.ban({
              guild: params.guild,
              client: params.client,
              targetUserId: params.targetUserId,
              moderatorId: params.client.user?.id ?? 'AUTOMOD',
              rawReason: escReason,
            });
          }
        } catch (err) {
          logger.warn('[MODERATION] Warning escalation action failed', {
            guildId: params.guild.id,
            targetUserId: params.targetUserId,
            action: matched.action,
            err: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return { modCase, escalationCase };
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
    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
    return modCase;
  }

  async untimeout(params: {
    guild: Guild;
    member: GuildMember;
    moderatorId: string;
    rawReason: string;
  }): Promise<ModerationCase> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);

    await params.member.timeout(null, reason);
    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.member.id,
      moderatorId: params.moderatorId,
      action: 'UNTIMEOUT',
      reason,
    });

    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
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
    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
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
    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
    return modCase;
  }

  async softban(params: {
    guild: Guild;
    client: Client;
    targetUserId: string;
    moderatorId: string;
    rawReason: string;
    deleteDays?: number;
  }): Promise<ModerationCase> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);
    const deleteMessageSeconds = Math.max(1, Math.min(7, params.deleteDays ?? 1)) * 86400;

    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.targetUserId,
      moderatorId: params.moderatorId,
      action: 'SOFTBAN',
      reason,
      metadata: { deleteDays: params.deleteDays ?? 1 },
    });

    if (cfg.dmOnPunish) {
      await this.dmUserSafely(params.client, params.targetUserId, params.guild.name, modCase);
    }
    await params.guild.members.ban(params.targetUserId, { reason, deleteMessageSeconds });
    await params.guild.members.unban(params.targetUserId, `Softban release: ${reason}`);
    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
    return modCase;
  }

  async tempban(params: {
    guild: Guild;
    client: Client;
    targetUserId: string;
    moderatorId: string;
    durationInput: string;
    rawReason: string;
  }): Promise<{ modCase: ModerationCase; expiresAt: Date }> {
    const durationMs = parseExtendedDurationMs(params.durationInput);
    const expiresAt = new Date(Date.now() + durationMs);
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);

    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.targetUserId,
      moderatorId: params.moderatorId,
      action: 'TEMPBAN',
      reason,
      metadata: { durationInput: params.durationInput, expiresAt: expiresAt.toISOString() },
    });

    if (cfg.dmOnPunish) {
      await this.dmUserSafely(params.client, params.targetUserId, params.guild.name, modCase);
    }
    await params.guild.members.ban(params.targetUserId, { reason });
    await this.repo.createTempPunishment({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.targetUserId,
      moderatorId: params.moderatorId,
      type: 'TEMPBAN',
      caseNumber: modCase.caseNumber,
      reason,
      expiresAt,
    });

    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
    return { modCase, expiresAt };
  }

  async temprole(params: {
    guild: Guild;
    member: GuildMember;
    roleId: string;
    moderatorId: string;
    durationInput: string;
    rawReason: string;
  }): Promise<{ modCase: ModerationCase; expiresAt: Date }> {
    const durationMs = parseExtendedDurationMs(params.durationInput);
    const expiresAt = new Date(Date.now() + durationMs);
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const reason = resolveReasonAlias(params.rawReason, cfg.reasonAliases);

    await params.member.roles.add(params.roleId, reason);
    const modCase = await this.repo.createCase({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.member.id,
      moderatorId: params.moderatorId,
      action: 'TEMPROLE',
      reason,
      metadata: { roleId: params.roleId, durationInput: params.durationInput, expiresAt: expiresAt.toISOString() },
    });

    await this.repo.createTempPunishment({
      guildId: params.guild.id,
      guildName: params.guild.name,
      userId: params.member.id,
      moderatorId: params.moderatorId,
      type: 'TEMPROLE',
      roleId: params.roleId,
      caseNumber: modCase.caseNumber,
      reason,
      expiresAt,
    });

    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
    return { modCase, expiresAt };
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

    await this.postAndLinkCaseLog(params.guild, cfg.modLogChannelId, modCase);
    return modCase;
  }

  async getCaseByNumber(guildId: string, caseNumber: number): Promise<ModerationCase | null> {
    return this.repo.getCaseByNumber(guildId, caseNumber);
  }

  async updateCaseReasonAndLog(
    guild: Guild,
    caseNumber: number,
    newReason: string,
  ): Promise<ModerationCase | null> {
    const cfg = await this.repo.getAutoModConfig(guild.id);
    const resolved = resolveReasonAlias(newReason, cfg.reasonAliases);
    const updated = await this.repo.updateCaseReason(guild.id, caseNumber, resolved);
    if (!updated) return null;

    if (updated.logChannelId && updated.logMessageId) {
      try {
        const ch = (await guild.channels.fetch(updated.logChannelId).catch(() => null)) as
          | (TextBasedChannel & {
              messages?: { fetch: (id: string) => Promise<{ edit: (d: unknown) => Promise<unknown> }> };
            })
          | null;
        if (ch?.messages) {
          const msg = await ch.messages.fetch(updated.logMessageId);
          await msg.edit({ embeds: [this.buildCaseEmbed(updated)] });
        }
      } catch {
        // Log message deleted or unreachable
      }
    }

    return updated;
  }

  async delwarn(guildId: string, caseNumber: number): Promise<boolean> {
    return this.repo.softDeleteWarning(guildId, caseNumber);
  }

  async clearwarns(guildId: string, userId: string): Promise<number> {
    return this.repo.clearWarnings(guildId, userId);
  }

  async addNote(
    guildId: string,
    userId: string,
    authorId: string,
    note: string,
    guildName?: string,
  ): Promise<UserNote> {
    return this.repo.addNote(guildId, userId, authorId, note, guildName);
  }

  async listNotes(guildId: string, userId: string): Promise<UserNote[]> {
    return this.repo.listNotes(guildId, userId);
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
        .setTitle(`◈ Case #${updated.caseNumber} Pardoned`)
        .setColor(0x10b981)
        .addFields(
          { name: '◉ Member', value: `<@${updated.userId}>`, inline: true },
          { name: '◈ Pardoned By', value: `<@${params.moderatorId}>`, inline: true },
          { name: '▸ Pardon Reason', value: params.reason },
        )
        .setTimestamp();
      await this.sendLogEmbed(params.guild, cfg.modLogChannelId, embed);
    }
    return updated;
  }

  async logSimpleModAction(params: {
    guild: Guild;
    title: string;
    color?: number;
    fields: Array<{ name: string; value: string; inline?: boolean }>;
  }): Promise<void> {
    const cfg = await this.repo.getAutoModConfig(params.guild.id);
    const embed = new EmbedBuilder()
      .setTitle(`◈ ${params.title}`)
      .setColor(params.color ?? 0x6366f1)
      .addFields(params.fields)
      .setTimestamp();
    await this.sendLogEmbed(params.guild, cfg.modLogChannelId, embed);
  }

  async logPurgeSummary(params: {
    guild: Guild;
    channelId: string;
    moderatorId: string;
    deletedCount: number;
    filter: string;
  }): Promise<void> {
    await this.logSimpleModAction({
      guild: params.guild,
      title: 'Bulk Message Purge',
      color: 0x6366f1,
      fields: [
        { name: '◉ Channel', value: `<#${params.channelId}>`, inline: true },
        { name: '◈ Moderator', value: `<@${params.moderatorId}>`, inline: true },
        {
          name: '▸ Deleted',
          value: `${params.deletedCount} messages (${params.filter})`,
          inline: true,
        },
      ],
    });
  }

  // ---------------------------------------------------------------------------
  // Scheduled Temp-Punishment Expiry Worker (Tempbans & Temproles)
  // ---------------------------------------------------------------------------

  async processDueTempPunishments(client: Client): Promise<number> {
    const due = await this.repo.getDueTempPunishments(25);
    let processed = 0;

    for (const item of due) {
      try {
        const guild = client.guilds.cache.get(item.guildId) ?? (await client.guilds.fetch(item.guildId).catch(() => null));
        if (guild) {
          if (item.type === 'TEMPBAN') {
            await guild.members.unban(item.userId, 'Tempban expired').catch(() => {});
          } else if (item.type === 'TEMPROLE' && item.roleId) {
            const member =
              guild.members.cache.get(item.userId) ??
              (await guild.members.fetch(item.userId).catch(() => null));
            if (member) {
              await member.roles.remove(item.roleId, 'Temprole expired').catch(() => {});
            }
          }
        }
        await this.repo.markTempPunishmentCompleted(item.id);
        processed++;
      } catch (err) {
        logger.warn('[MODERATION] Failed to process due temp punishment', {
          id: item.id,
          type: item.type,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return processed;
  }

  startTempPunishmentSweeper(client: Client): void {
    if (activeSweeperTimer) return;
    activeSweeperTimer = setInterval(() => {
      if (isSweepingTempPunishments) return;
      isSweepingTempPunishments = true;
      void this.processDueTempPunishments(client)
        .catch(() => {})
        .finally(() => {
          isSweepingTempPunishments = false;
        });
    }, 30_000);
    activeSweeperTimer.unref();
  }

  stopTempPunishmentSweeper(): void {
    if (activeSweeperTimer) {
      clearInterval(activeSweeperTimer);
      activeSweeperTimer = null;
    }
  }
}
