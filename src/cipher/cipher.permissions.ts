import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Interaction,
  ModalSubmitInteraction,
} from 'discord.js';
import { isAuthorizedStaff } from '../shared/permissions.js';
import { logger } from '../shared/logger.js';

export type CipherInteraction =
  | ChatInputCommandInteraction
  | ButtonInteraction
  | ModalSubmitInteraction
  | Interaction;

function extractMemberRoleIds(interaction: CipherInteraction): string[] {
  const member = interaction.member;
  if (!member || !('roles' in member)) {
    return [];
  }
  const roles = member.roles;
  if (Array.isArray(roles)) {
    return roles;
  }
  if (roles && 'cache' in roles && roles.cache) {
    if (typeof roles.cache.map === 'function') {
      return roles.cache.map((r) => r.id);
    }
    return Array.from((roles.cache as Map<string, { id: string }>).keys());
  }
  return [];
}

/**
 * Grants cipher access if the member:
 * 1. Passes `isAuthorizedStaff` (Owner / Administrator / ManageGuild / DISCORD_STAFF_ROLE_ID), OR
 * 2. Holds `VIP_ROLE_ID`, OR
 * 3. Holds `CIPHER_ROLE_ID`.
 */
export function isCipherAuthorized(
  interaction: CipherInteraction,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!interaction.guild || !interaction.member) {
    return false;
  }

  if (isAuthorizedStaff(interaction)) {
    return true;
  }

  const memberRoles = extractMemberRoleIds(interaction);
  const vipRoleId = env.VIP_ROLE_ID?.trim();
  const cipherRoleId = env.CIPHER_ROLE_ID?.trim();

  if (vipRoleId && memberRoles.includes(vipRoleId)) {
    return true;
  }

  if (cipherRoleId && memberRoles.includes(cipherRoleId)) {
    return true;
  }

  return false;
}

/**
 * Throws an explicit authorization error if the member is not permitted to use Cipher features.
 */
export function checkCipherAuthorization(
  interaction: CipherInteraction,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isCipherAuthorized(interaction, env)) {
    logger.warn('[CIPHER] Unauthorized cipher access attempt', {
      userId: interaction.user?.id,
      guildId: interaction.guildId ?? 'DM',
    });
    throw new Error(
      'You are not authorized to use the Secret Cipher system. Staff, VIP, or Cipher role required.',
    );
  }
}
