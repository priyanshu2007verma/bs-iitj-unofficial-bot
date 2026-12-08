import { ChatInputCommandInteraction, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { logger } from './logger.js';

/**
 * Checks whether an interaction user has staff permissions within the guild.
 * Authorization is granted if:
 * 1. The member is the Guild Owner, OR
 * 2. The member has Administrator or ManageGuild permissions, OR
 * 3. The member possesses a configured staff role.
 */
export function isAuthorizedStaff(
  interaction:
    | ChatInputCommandInteraction
    | import('discord.js').ButtonInteraction
    | import('discord.js').Interaction,
): boolean {
  if (!interaction.guild || !interaction.member) {
    return false;
  }

  // Guild Owner check
  if (interaction.guild.ownerId === interaction.user?.id) {
    return true;
  }

  // GuildMember check with PermissionsBitField
  const member = interaction.member;

  if ('permissions' in member) {
    if (member.permissions instanceof PermissionsBitField) {
      if (
        member.permissions.has(PermissionFlagsBits.Administrator) ||
        member.permissions.has(PermissionFlagsBits.ManageGuild)
      ) {
        return true;
      }
    } else if (typeof member.permissions === 'string') {
      // APIInteractionGuildMember raw permissions bitfield string
      const bitfield = new PermissionsBitField(BigInt(member.permissions));
      if (
        bitfield.has(PermissionFlagsBits.Administrator) ||
        bitfield.has(PermissionFlagsBits.ManageGuild)
      ) {
        return true;
      }
    }
  }

  // Configured Staff Role ID check if set in environment
  const staffRoleId = process.env.DISCORD_STAFF_ROLE_ID;
  if (staffRoleId && 'roles' in member) {
    const roles = Array.isArray(member.roles) ? member.roles : member.roles.cache.map((r) => r.id);
    if (roles.includes(staffRoleId)) {
      return true;
    }
  }

  return false;
}

function getMemberRoleIds(
  interaction:
    | ChatInputCommandInteraction
    | import('discord.js').ButtonInteraction
    | import('discord.js').Interaction,
): string[] {
  const member = interaction.member;
  if (!member || !('roles' in member) || !member.roles) return [];
  if (Array.isArray(member.roles)) return member.roles;
  if ('cache' in member.roles && member.roles.cache) {
    return Array.from(member.roles.cache.keys());
  }
  return [];
}

export function isStaffOrNightMod(
  interaction:
    | ChatInputCommandInteraction
    | import('discord.js').ButtonInteraction
    | import('discord.js').Interaction,
  roleConfig?: {
    founderRoleId?: string | null;
    managementRoleId?: string | null;
    moderatorRoleId?: string | null;
    nightModRoleId?: string | null;
  } | null,
): boolean {
  if (isAuthorizedStaff(interaction)) return true;
  if (!roleConfig) return false;
  const roles = getMemberRoleIds(interaction);
  return [
    roleConfig.founderRoleId,
    roleConfig.managementRoleId,
    roleConfig.moderatorRoleId,
    roleConfig.nightModRoleId,
  ].some((id) => Boolean(id && roles.includes(id)));
}

export function isManagementOrAbove(
  interaction:
    | ChatInputCommandInteraction
    | import('discord.js').ButtonInteraction
    | import('discord.js').Interaction,
  roleConfig?: {
    founderRoleId?: string | null;
    managementRoleId?: string | null;
  } | null,
): boolean {
  if (isAuthorizedStaff(interaction)) return true;
  if (!roleConfig) return false;
  const roles = getMemberRoleIds(interaction);
  return [roleConfig.founderRoleId, roleConfig.managementRoleId].some((id) =>
    Boolean(id && roles.includes(id)),
  );
}

export function isFounderOrOwner(
  interaction:
    | ChatInputCommandInteraction
    | import('discord.js').ButtonInteraction
    | import('discord.js').Interaction,
  roleConfig?: { founderRoleId?: string | null } | null,
): boolean {
  if (!interaction.guild) return false;
  if (interaction.guild.ownerId === interaction.user?.id) return true;
  if (isAuthorizedStaff(interaction)) return true;
  if (!roleConfig?.founderRoleId) return false;
  return getMemberRoleIds(interaction).includes(roleConfig.founderRoleId);
}

/**
 * Throws an explicit error or logs an unauthorized attempt.
 */
export function checkStaffAuthorization(
  interaction:
    | ChatInputCommandInteraction
    | import('discord.js').ButtonInteraction
    | import('discord.js').Interaction,
): void {
  if (!isAuthorizedStaff(interaction)) {
    const commandName =
      'commandName' in interaction
        ? interaction.commandName
        : 'customId' in interaction
          ? (interaction as { customId: string }).customId
          : 'unknown';
    logger.warn('Unauthorized staff command execution attempt', {
      userId: interaction.user?.id,
      guildId: interaction.guildId ?? 'DM',
      commandName,
    });
    throw new Error(
      'You do not have permission to execute this staff command. Administrator or Manage Server permission required.',
    );
  }
}
