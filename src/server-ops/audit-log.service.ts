import {
  AuditLogEvent,
  EmbedBuilder,
  Guild,
  GuildBan,
  GuildChannel,
  GuildMember,
  Message,
  PartialGuildMember,
  PartialMessage,
  Role,
  VoiceState,
  type TextBasedChannel,
} from 'discord.js';
import { logger } from '../shared/logger.js';
import { ServerOpsRepository } from './server-ops.repository.js';
import type { GuildLoggingConfig, LoggingEventKey } from './types.js';

export function resolveLogChannelForEvent(
  config: GuildLoggingConfig,
  eventKey: LoggingEventKey,
): string | null {
  if (!config.enabled || !config.enabledEvents[eventKey]) {
    return null;
  }
  switch (eventKey) {
    case 'messageDelete':
    case 'messageUpdate':
    case 'messageBulkDelete':
      return config.messageLogChannelId;
    case 'memberJoin':
    case 'memberLeave':
    case 'memberRoleUpdate':
    case 'memberNickUpdate':
      return config.memberLogChannelId;
    case 'voiceJoin':
    case 'voiceLeave':
    case 'voiceMove':
      return config.voiceLogChannelId;
    case 'channelUpdate':
    case 'roleUpdate':
    case 'banChange':
      return config.serverLogChannelId;
  }
}

export class AuditLogService {
  private readonly repo: ServerOpsRepository;

  constructor(repo: ServerOpsRepository = new ServerOpsRepository()) {
    this.repo = repo;
  }

  private async postLog(
    guild: Guild,
    channelId: string | null,
    embed: EmbedBuilder,
  ): Promise<void> {
    if (!channelId) return;
    try {
      const ch = (await guild.channels.fetch(channelId).catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<unknown> })
        | null;
      if (ch && typeof ch.send === 'function') {
        await ch.send({ embeds: [embed] });
      }
    } catch (err) {
      logger.warn('[SERVER_LOGS] Failed to send audit log embed', {
        guildId: guild.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async fetchExecutorTag(
    guild: Guild,
    type: AuditLogEvent,
    targetId: string,
  ): Promise<string | null> {
    try {
      const logs = await guild.fetchAuditLogs({ type, limit: 3 });
      const entry = logs.entries.find(
        (e) => e.targetId === targetId && Date.now() - e.createdTimestamp < 10_000,
      );
      return entry?.executor ? `<@${entry.executor.id}>` : null;
    } catch {
      return null;
    }
  }

  async onMessageDelete(message: Message | PartialMessage): Promise<void> {
    if (!message.guild || message.author?.bot || message.webhookId) return;
    const cfg = await this.repo.getLoggingConfig(message.guild.id);
    if (cfg.ignoredChannelIds.includes(message.channelId)) return;
    const chId = resolveLogChannelForEvent(cfg, 'messageDelete');
    if (!chId) return;

    const embed = new EmbedBuilder()
      .setTitle('Message Deleted')
      .setColor(0xf43f5e)
      .addFields(
        { name: 'Author', value: message.author ? `<@${message.author.id}>` : 'Unknown', inline: true },
        { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
        {
          name: 'Content',
          value: (message.content?.trim() || '*No text content*').slice(0, 1000),
        },
      )
      .setTimestamp();
    await this.postLog(message.guild, chId, embed);
  }

  async onMessageUpdate(
    oldMessage: Message | PartialMessage,
    newMessage: Message | PartialMessage,
  ): Promise<void> {
    if (!newMessage.guild || newMessage.author?.bot || newMessage.webhookId) return;
    if (oldMessage.content === newMessage.content) return;
    const cfg = await this.repo.getLoggingConfig(newMessage.guild.id);
    if (cfg.ignoredChannelIds.includes(newMessage.channelId)) return;
    const chId = resolveLogChannelForEvent(cfg, 'messageUpdate');
    if (!chId) return;

    const embed = new EmbedBuilder()
      .setTitle('Message Edited')
      .setColor(0xf59e0b)
      .addFields(
        { name: 'Author', value: newMessage.author ? `<@${newMessage.author.id}>` : 'Unknown', inline: true },
        { name: 'Channel', value: `<#${newMessage.channelId}>`, inline: true },
        { name: 'Before', value: (oldMessage.content?.trim() || '*Uncached*').slice(0, 500) },
        { name: 'After', value: (newMessage.content?.trim() || '*Empty*').slice(0, 500) },
      )
      .setTimestamp();
    await this.postLog(newMessage.guild, chId, embed);
  }

  async onMessageBulkDelete(
    messages: { size: number },
    channelId: string,
    guild: Guild,
  ): Promise<void> {
    const cfg = await this.repo.getLoggingConfig(guild.id);
    if (cfg.ignoredChannelIds.includes(channelId)) return;
    const chId = resolveLogChannelForEvent(cfg, 'messageBulkDelete');
    if (!chId) return;

    const embed = new EmbedBuilder()
      .setTitle('Bulk Message Delete')
      .setColor(0xef4444)
      .addFields(
        { name: 'Channel', value: `<#${channelId}>`, inline: true },
        { name: 'Count', value: String(messages.size), inline: true },
      )
      .setTimestamp();
    await this.postLog(guild, chId, embed);
  }

  async onMemberJoin(member: GuildMember): Promise<void> {
    if (member.user.bot) return;
    const cfg = await this.repo.getLoggingConfig(member.guild.id);
    const chId = resolveLogChannelForEvent(cfg, 'memberJoin');
    if (!chId) return;

    const embed = new EmbedBuilder()
      .setTitle('Member Joined')
      .setColor(0x10b981)
      .setThumbnail(member.user.displayAvatarURL())
      .addFields(
        { name: 'Member', value: `<@${member.id}> (${member.user.tag})`, inline: true },
        { name: 'Account Created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
      )
      .setTimestamp();
    await this.postLog(member.guild, chId, embed);
  }

  async onMemberLeave(member: GuildMember | PartialGuildMember): Promise<void> {
    if (member.user?.bot) return;
    const cfg = await this.repo.getLoggingConfig(member.guild.id);
    const chId = resolveLogChannelForEvent(cfg, 'memberLeave');
    if (!chId) return;

    const rolesHeld =
      member.roles?.cache
        .filter((r) => r.id !== member.guild.id)
        .map((r) => `@${r.name}`)
        .join(', ') || 'None';

    const embed = new EmbedBuilder()
      .setTitle('Member Left')
      .setColor(0xf43f5e)
      .addFields(
        { name: 'Member', value: `<@${member.id}> (${member.user?.tag ?? member.id})`, inline: true },
        { name: 'Roles Held', value: rolesHeld.slice(0, 1000) },
      )
      .setTimestamp();
    await this.postLog(member.guild, chId, embed);
  }

  async onMemberUpdate(
    oldMember: GuildMember | PartialGuildMember,
    newMember: GuildMember,
  ): Promise<void> {
    if (newMember.user.bot) return;
    const cfg = await this.repo.getLoggingConfig(newMember.guild.id);

    if (oldMember.nickname !== newMember.nickname) {
      const nickCh = resolveLogChannelForEvent(cfg, 'memberNickUpdate');
      if (nickCh) {
        const embed = new EmbedBuilder()
          .setTitle('Nickname Updated')
          .setColor(0x6366f1)
          .addFields(
            { name: 'Member', value: `<@${newMember.id}>`, inline: true },
            { name: 'Before', value: oldMember.nickname ?? '*None*', inline: true },
            { name: 'After', value: newMember.nickname ?? '*None*', inline: true },
          )
          .setTimestamp();
        await this.postLog(newMember.guild, nickCh, embed);
      }
    }

    const oldRoles = new Set(oldMember.roles?.cache.keys() ?? []);
    const newRoles = new Set(newMember.roles.cache.keys());
    const added = Array.from(newRoles).filter((id) => !oldRoles.has(id) && id !== newMember.guild.id);
    const removed = Array.from(oldRoles).filter((id) => !newRoles.has(id) && id !== newMember.guild.id);

    if (added.length > 0 || removed.length > 0) {
      const roleCh = resolveLogChannelForEvent(cfg, 'memberRoleUpdate');
      if (roleCh) {
        const embed = new EmbedBuilder()
          .setTitle('Member Roles Updated')
          .setColor(0x6366f1)
          .addFields({ name: 'Member', value: `<@${newMember.id}>` });
        if (added.length > 0) {
          embed.addFields({ name: 'Added', value: added.map((id) => `<@&${id}>`).join(', ') });
        }
        if (removed.length > 0) {
          embed.addFields({ name: 'Removed', value: removed.map((id) => `<@&${id}>`).join(', ') });
        }
        embed.setTimestamp();
        await this.postLog(newMember.guild, roleCh, embed);
      }
    }
  }

  async onVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    const guild = newState.guild ?? oldState.guild;
    if (newState.member?.user.bot || oldState.member?.user.bot) return;
    const cfg = await this.repo.getLoggingConfig(guild.id);

    const oldCh = oldState.channelId;
    const newCh = newState.channelId;
    if (oldCh === newCh) return;

    let eventKey: LoggingEventKey = 'voiceJoin';
    let title = 'Voice Channel Joined';
    let color = 0x10b981;
    let desc = `<@${newState.id}> joined <#${newCh}>`;

    if (oldCh && !newCh) {
      eventKey = 'voiceLeave';
      title = 'Voice Channel Left';
      color = 0xf43f5e;
      desc = `<@${oldState.id}> left <#${oldCh}>`;
    } else if (oldCh && newCh) {
      eventKey = 'voiceMove';
      title = 'Voice Channel Switched';
      color = 0x6366f1;
      desc = `<@${newState.id}> moved from <#${oldCh}> to <#${newCh}>`;
    }

    const logChId = resolveLogChannelForEvent(cfg, eventKey);
    if (!logChId) return;

    const embed = new EmbedBuilder().setTitle(title).setColor(color).setDescription(desc).setTimestamp();
    await this.postLog(guild, logChId, embed);
  }

  async onChannelEvent(action: 'Created' | 'Deleted' | 'Updated', channel: GuildChannel): Promise<void> {
    const cfg = await this.repo.getLoggingConfig(channel.guild.id);
    const chId = resolveLogChannelForEvent(cfg, 'channelUpdate');
    if (!chId) return;

    const embed = new EmbedBuilder()
      .setTitle(`Channel ${action}`)
      .setColor(action === 'Deleted' ? 0xf43f5e : 0x6366f1)
      .addFields({ name: 'Channel', value: `#${channel.name} (\`${channel.id}\`)` })
      .setTimestamp();
    await this.postLog(channel.guild, chId, embed);
  }

  async onRoleEvent(action: 'Created' | 'Deleted' | 'Updated', role: Role): Promise<void> {
    const cfg = await this.repo.getLoggingConfig(role.guild.id);
    const chId = resolveLogChannelForEvent(cfg, 'roleUpdate');
    if (!chId) return;

    const embed = new EmbedBuilder()
      .setTitle(`Role ${action}`)
      .setColor(action === 'Deleted' ? 0xf43f5e : 0x6366f1)
      .addFields({ name: 'Role', value: `@${role.name} (\`${role.id}\`)` })
      .setTimestamp();
    await this.postLog(role.guild, chId, embed);
  }

  async onBanEvent(action: 'Banned' | 'Unbanned', ban: GuildBan): Promise<void> {
    const cfg = await this.repo.getLoggingConfig(ban.guild.id);
    const chId = resolveLogChannelForEvent(cfg, 'banChange');
    if (!chId) return;

    const executor = await this.fetchExecutorTag(
      ban.guild,
      action === 'Banned' ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberBanRemove,
      ban.user.id,
    );

    const embed = new EmbedBuilder()
      .setTitle(`Member ${action}`)
      .setColor(action === 'Banned' ? 0xdc2626 : 0x10b981)
      .addFields(
        { name: 'User', value: `<@${ban.user.id}> (${ban.user.tag})`, inline: true },
        { name: 'Executor', value: executor ?? 'Unknown', inline: true },
      )
      .setTimestamp();
    if (ban.reason) {
      embed.addFields({ name: 'Reason', value: ban.reason });
    }
    await this.postLog(ban.guild, chId, embed);
  }
}
