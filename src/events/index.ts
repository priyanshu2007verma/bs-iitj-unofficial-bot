import { Client, Events } from 'discord.js';
import { registerReadyEvent } from './ready.js';
import { registerInteractionCreateEvent } from './interactionCreate.js';
import { registerVoiceStateUpdateEvent } from './voiceStateUpdate.js';
import { registerMessageCreateEvent } from './messageCreate.js';
import { isPoolInitialized } from '../database/pool.js';
import { AutoModService } from '../moderation/index.js';
import { AuditLogService, WelcomeService } from '../server-ops/index.js';
import { ReactionRoleService } from '../reaction-roles/index.js';
import { logger } from '../shared/logger.js';
import type { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';

export function registerEvents(
  client: Client,
  guildConfigRepo?: GuildConfigRepository,
  devGuildId?: string,
): void {
  registerReadyEvent(client, guildConfigRepo, devGuildId);
  registerInteractionCreateEvent(client);
  registerVoiceStateUpdateEvent(client);
  registerMessageCreateEvent(client);

  const autoMod = new AutoModService();
  const auditLog = new AuditLogService();
  const welcome = new WelcomeService();
  const reactionRoles = new ReactionRoleService();

  client.on(Events.GuildMemberAdd, async (member) => {
    try {
      if (isPoolInitialized()) {
        await autoMod.handleGuildMemberAdd(member);
        await welcome.handleMemberJoin(member);
        await auditLog.onMemberJoin(member);
      }
    } catch (err) {
      logger.error('[GUILD_MEMBER_ADD] Unhandled error', err);
    }
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    try {
      if (isPoolInitialized()) {
        await welcome.handleMemberLeave(member);
        await auditLog.onMemberLeave(member);
      }
    } catch (err) {
      logger.error('[GUILD_MEMBER_REMOVE] Unhandled error', err);
    }
  });

  client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
    try {
      if (isPoolInitialized()) {
        await auditLog.onMemberUpdate(oldMember, newMember);
      }
    } catch (err) {
      logger.error('[GUILD_MEMBER_UPDATE] Unhandled error', err);
    }
  });

  client.on(Events.ChannelCreate, async (ch) => {
    if (isPoolInitialized() && 'guild' in ch) await auditLog.onChannelEvent('Created', ch).catch(() => {});
  });
  client.on(Events.ChannelDelete, async (ch) => {
    if (isPoolInitialized() && 'guild' in ch && !ch.isDMBased()) await auditLog.onChannelEvent('Deleted', ch).catch(() => {});
  });
  client.on(Events.ChannelUpdate, async (_oldCh, newCh) => {
    if (isPoolInitialized() && 'guild' in newCh && !newCh.isDMBased()) await auditLog.onChannelEvent('Updated', newCh).catch(() => {});
  });

  client.on(Events.GuildRoleCreate, async (role) => {
    if (isPoolInitialized()) await auditLog.onRoleEvent('Created', role).catch(() => {});
  });
  client.on(Events.GuildRoleDelete, async (role) => {
    if (isPoolInitialized()) await auditLog.onRoleEvent('Deleted', role).catch(() => {});
  });
  client.on(Events.GuildRoleUpdate, async (_oldRole, newRole) => {
    if (isPoolInitialized()) await auditLog.onRoleEvent('Updated', newRole).catch(() => {});
  });

  client.on(Events.GuildBanAdd, async (ban) => {
    if (isPoolInitialized()) await auditLog.onBanEvent('Banned', ban).catch(() => {});
  });
  client.on(Events.GuildBanRemove, async (ban) => {
    if (isPoolInitialized()) await auditLog.onBanEvent('Unbanned', ban).catch(() => {});
  });
  client.on(Events.MessageReactionAdd, async (reaction, user) => {
    if (isPoolInitialized()) {
      await reactionRoles.handleReactionAdd(reaction, user).catch((err) => {
        logger.warn('MessageReactionAdd handler failed', { error: String(err) });
      });
    }
  });
  client.on(Events.MessageReactionRemove, async (reaction, user) => {
    if (isPoolInitialized()) {
      await reactionRoles.handleReactionRemove(reaction, user).catch((err) => {
        logger.warn('MessageReactionRemove handler failed', { error: String(err) });
      });
    }
  });
}

export * from './messageCreate.js';
