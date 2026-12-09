import {
  Guild,
  GuildMember,
  MessageReaction,
  PartialMessageReaction,
  PartialUser,
  User,
} from 'discord.js';
import { logger } from '../shared/logger.js';
import { ReactionRoleRepository } from './reaction-role.repository.js';
import {
  DANGEROUS_ROLE_PERMISSIONS,
  normalizeEmojiIdentifier,
  type SelfRoleMode,
} from './types.js';

export interface RoleSafetyLike {
  id: string;
  name?: string;
  managed?: boolean;
  position: number;
  permissions?: { has: (perm: bigint) => boolean };
}

export interface BotMemberHierarchyLike {
  roles: { highest: { position: number } };
}

export function assertSafeSelfRole(
  role: RoleSafetyLike,
  botMember?: BotMemberHierarchyLike | null,
): void {
  if (role.managed) {
    throw new Error(`Role "${role.name ?? role.id}" is managed by an integration and cannot be self-assigned.`);
  }

  if (botMember && role.position >= botMember.roles.highest.position) {
    throw new Error(
      `Role "${role.name ?? role.id}" is at or above my highest role in the server hierarchy.`,
    );
  }

  if (role.permissions) {
    for (const danger of DANGEROUS_ROLE_PERMISSIONS) {
      if (role.permissions.has(danger.flag)) {
        throw new Error(
          `Role "${role.name ?? role.id}" holds dangerous permission (${danger.label}) and cannot be self-assigned.`,
        );
      }
    }
  }
}

export async function applySelfRoleAction(params: {
  guild: Guild;
  member: GuildMember;
  roleId: string;
  mode: SelfRoleMode;
  action: 'add' | 'remove' | 'toggle';
  siblingRoleIds: string[];
}): Promise<{ added: string[]; removed: string[]; unchanged: boolean }> {
  const { guild, member, roleId, mode, action, siblingRoleIds } = params;

  const role =
    guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null));
  if (!role) {
    throw new Error('Configured role no longer exists in this server.');
  }

  const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  assertSafeSelfRole(role, botMember);

  const hasRole = member.roles.cache.has(roleId);
  const added: string[] = [];
  const removed: string[] = [];

  if (mode === 'verify') {
    // One-way grant only: removing reaction or re-clicking never strips the role
    if (action === 'remove' || hasRole) {
      return { added, removed, unchanged: true };
    }
    await member.roles.add(roleId, 'Self-Role verify grant');
    added.push(roleId);
    return { added, removed, unchanged: false };
  }

  if (action === 'remove' || (action === 'toggle' && hasRole)) {
    if (hasRole) {
      await member.roles.remove(roleId, `Self-Role ${mode} remove`);
      removed.push(roleId);
      return { added, removed, unchanged: false };
    }
    return { added, removed, unchanged: true };
  }

  // Adding (action === 'add' or toggle-on)
  if (mode === 'unique') {
    for (const sibId of siblingRoleIds) {
      if (sibId !== roleId && member.roles.cache.has(sibId)) {
        await member.roles.remove(sibId, 'Self-Role unique mode replacement').catch(() => {});
        removed.push(sibId);
      }
    }
  }

  if (!hasRole) {
    await member.roles.add(roleId, `Self-Role ${mode} add`);
    added.push(roleId);
  }

  return { added, removed, unchanged: added.length === 0 && removed.length === 0 };
}

export class ReactionRoleService {
  private readonly repo: ReactionRoleRepository;

  constructor(repo: ReactionRoleRepository = new ReactionRoleRepository()) {
    this.repo = repo;
  }

  private async resolveReactionAndPanel(
    reaction: MessageReaction | PartialMessageReaction,
    user: User | PartialUser,
  ) {
    if (user.bot) return null;

    let fullReaction = reaction;
    if (fullReaction.partial) {
      try {
        fullReaction = await fullReaction.fetch();
      } catch {
        return null;
      }
    }

    const msg = fullReaction.message;
    if (!msg.guild || !msg.guildId) return null;

    const panel = await this.repo.getPanelByMessageId(msg.guildId, msg.id);
    if (!panel || panel.mappings.length === 0) return null;

    const emojiKey = fullReaction.emoji.id ?? fullReaction.emoji.name ?? '';
    const mapping = panel.mappings.find(
      (m) => normalizeEmojiIdentifier(m.emoji) === emojiKey || m.emoji === fullReaction.emoji.toString(),
    );
    if (!mapping) return null;

    const member =
      msg.guild.members.cache.get(user.id) ??
      (await msg.guild.members.fetch(user.id).catch(() => null));
    if (!member) return null;

    return { fullReaction, msg, guild: msg.guild, panel, mapping, member };
  }

  async handleReactionAdd(
    reaction: MessageReaction | PartialMessageReaction,
    user: User | PartialUser,
  ): Promise<void> {
    const resolved = await this.resolveReactionAndPanel(reaction, user);
    if (!resolved) return;

    const { msg, guild, panel, mapping, member, fullReaction } = resolved;
    const siblingRoleIds = panel.mappings.map((m) => m.roleId);

    try {
      await applySelfRoleAction({
        guild,
        member,
        roleId: mapping.roleId,
        mode: panel.mode,
        action: 'add',
        siblingRoleIds,
      });

      // In unique mode, remove the user's previous sibling reactions on this message
      if (panel.mode === 'unique' && msg.reactions?.cache) {
        const currentKey = fullReaction.emoji.id ?? fullReaction.emoji.name ?? '';
        for (const msgReaction of msg.reactions.cache.values()) {
          const rKey = msgReaction.emoji.id ?? msgReaction.emoji.name ?? '';
          if (rKey && rKey !== currentKey) {
            await msgReaction.users.remove(user.id).catch(() => {});
          }
        }
      }
    } catch (err) {
      logger.warn('[REACTION_ROLES] Failed on messageReactionAdd', {
        guildId: guild.id,
        messageId: msg.id,
        userId: user.id,
        roleId: mapping.roleId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async handleReactionRemove(
    reaction: MessageReaction | PartialMessageReaction,
    user: User | PartialUser,
  ): Promise<void> {
    const resolved = await this.resolveReactionAndPanel(reaction, user);
    if (!resolved) return;

    const { msg, guild, panel, mapping, member } = resolved;
    if (panel.mode === 'verify') {
      // Verify mode is one-way grant only
      return;
    }

    try {
      await applySelfRoleAction({
        guild,
        member,
        roleId: mapping.roleId,
        mode: panel.mode,
        action: 'remove',
        siblingRoleIds: panel.mappings.map((m) => m.roleId),
      });
    } catch (err) {
      logger.warn('[REACTION_ROLES] Failed on messageReactionRemove', {
        guildId: guild.id,
        messageId: msg.id,
        userId: user.id,
        roleId: mapping.roleId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
