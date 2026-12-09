import {
  ChatInputCommandInteraction,
  GuildMember,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js';
import { GuildConfigRepository } from '../../database/repositories/guild-config.repository.js';
import { assertModerationHierarchy } from '../../moderation/moderation.service.js';
import { isStaffOrNightMod } from '../../shared/permissions.js';

export async function ensureModPermission(
  interaction: ChatInputCommandInteraction,
  requiredPerm: bigint,
): Promise<boolean> {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '■ Moderation commands are only available inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }

  const member = interaction.member;
  let hasDiscordPerm = false;
  if (member && 'permissions' in member) {
    if (member.permissions instanceof PermissionsBitField) {
      hasDiscordPerm =
        member.permissions.has(PermissionsBitField.Flags.Administrator) ||
        member.permissions.has(requiredPerm);
    } else if (typeof member.permissions === 'string') {
      const bf = new PermissionsBitField(BigInt(member.permissions));
      hasDiscordPerm = bf.has(PermissionsBitField.Flags.Administrator) || bf.has(requiredPerm);
    }
  }

  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);
  const isStaff = isStaffOrNightMod(interaction, guildConfig);

  if (!hasDiscordPerm && !isStaff) {
    await interaction.reply({
      content: '■ You do not have permission to use this moderation command.',
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }

  return true;
}

export async function checkTargetHierarchy(
  interaction: ChatInputCommandInteraction,
  targetMember: GuildMember,
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) {
    throw new Error('Server context is required.');
  }

  const moderator =
    interaction.guild.members.cache.get(interaction.user.id) ??
    (await interaction.guild.members.fetch(interaction.user.id));
  const botMember =
    interaction.guild.members.me ?? (await interaction.guild.members.fetchMe().catch(() => null));
  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);

  assertModerationHierarchy({
    guildOwnerId: interaction.guild.ownerId,
    moderator,
    target: targetMember,
    botMember,
    managementRoleId: guildConfig?.managementRoleId,
    founderRoleId: guildConfig?.founderRoleId,
  });
}
