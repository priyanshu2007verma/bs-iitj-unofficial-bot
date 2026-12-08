import {
  ButtonInteraction,
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { isPoolInitialized } from '../database/pool.js';
import { isAuthorizedStaff } from '../shared/permissions.js';
import { logger } from '../shared/logger.js';
import {
  ControlPanelRepository,
  evaluateCommandRule,
} from './control-panel.repository.js';

function extractMemberRoleIds(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
): string[] {
  const member = interaction.member;
  if (!member || !('roles' in member) || !member.roles) {
    return [];
  }
  if (Array.isArray(member.roles)) {
    return member.roles;
  }
  if ('cache' in member.roles && member.roles.cache) {
    return Array.from(member.roles.cache.keys());
  }
  return [];
}

function hasAdminPermission(interaction: ChatInputCommandInteraction): boolean {
  const member = interaction.member;
  if (!member || !('permissions' in member)) return false;
  if (member.permissions instanceof PermissionsBitField) {
    return member.permissions.has(PermissionFlagsBits.Administrator);
  }
  if (typeof member.permissions === 'string') {
    return new PermissionsBitField(BigInt(member.permissions)).has(PermissionFlagsBits.Administrator);
  }
  return false;
}

/**
 * Checks guild_command_rules before executing a slash command.
 * Returns true if execution may proceed, or false after sending an ephemeral rejection.
 */
export async function enforceRuntimeCommandRule(
  interaction: ChatInputCommandInteraction,
  repoOverride?: ControlPanelRepository,
): Promise<boolean> {
  if (!interaction.guildId || !interaction.guild) {
    return true;
  }

  if (!repoOverride && !isPoolInitialized()) {
    return true;
  }

  try {
    const repo = repoOverride ?? new ControlPanelRepository();
    const rulesMap = await repo.getCommandRulesMap(interaction.guildId);
    const rule = rulesMap.get(interaction.commandName);
    if (!rule) {
      return true;
    }

    const isStaff = isAuthorizedStaff(interaction);
    const isFounder =
      interaction.guild.ownerId === interaction.user.id || hasAdminPermission(interaction);

    const check = evaluateCommandRule({
      rule,
      guildId: interaction.guildId,
      commandName: interaction.commandName,
      userId: interaction.user.id,
      channelId: interaction.channelId,
      memberRoleIds: extractMemberRoleIds(interaction),
      isStaff,
      isFounder,
    });

    if (!check.allowed) {
      await interaction.reply({
        content: check.reason,
        flags: MessageFlags.Ephemeral,
      });
      return false;
    }
  } catch (err) {
    logger.warn('[CONTROL_PANEL] Failed to evaluate runtime command rule; allowing fallback', {
      commandName: interaction.commandName,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return true;
}

/**
 * Handles `dashmsg:<messageUuid>:<buttonIndex>` button clicks for custom role/reply panels.
 */
export async function handleDashMsgButtonInteraction(
  interaction: ButtonInteraction,
  repoOverride?: ControlPanelRepository,
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'Custom panel buttons are only available inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const parts = interaction.customId.split(':');
  const messageUuid = parts[1];
  const rawIdx = parts[2];
  const buttonIndex = rawIdx !== undefined ? Number.parseInt(rawIdx, 10) : NaN;

  if (!messageUuid || Number.isNaN(buttonIndex) || buttonIndex < 0) {
    await interaction.reply({
      content: '❌ Invalid dashboard button payload.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const repo = repoOverride ?? new ControlPanelRepository();
  const customMsg = await repo.getCustomMessageById(interaction.guildId, messageUuid);
  if (!customMsg) {
    await interaction.reply({
      content: '❌ This custom message panel no longer exists.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const buttonDef = customMsg.payload.buttons?.[buttonIndex];
  if (!buttonDef) {
    await interaction.reply({
      content: '❌ Button configuration not found.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (buttonDef.actionType === 'reply') {
    await interaction.reply({
      content: buttonDef.replyText?.trim() || '✅ Action acknowledged.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // actionType === 'toggle_role'
  const roleId = buttonDef.roleId?.trim();
  if (!roleId) {
    await interaction.reply({
      content: '❌ No Discord role is configured for this button.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const role =
    interaction.guild.roles.cache.get(roleId) ??
    (await interaction.guild.roles.fetch(roleId).catch(() => null));
  if (!role) {
    await interaction.reply({
      content: '❌ Configured role no longer exists in this server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const botMember =
    interaction.guild.members.me ??
    (await interaction.guild.members.fetchMe().catch(() => null));
  if (botMember && role.position >= botMember.roles.highest.position) {
    await interaction.reply({
      content: `❌ Cannot toggle **@${role.name}** because it is positioned at or above my highest role.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member =
    interaction.guild.members.cache.get(interaction.user.id) ??
    (await interaction.guild.members.fetch(interaction.user.id));

  if (member.roles.cache.has(roleId)) {
    await member.roles.remove(roleId, 'Dashboard custom button role toggle');
    await interaction.reply({
      content: `➖ Removed role **@${role.name}**.`,
      flags: MessageFlags.Ephemeral,
    });
  } else {
    await member.roles.add(roleId, 'Dashboard custom button role toggle');
    await interaction.reply({
      content: `✅ Added role **@${role.name}**.`,
      flags: MessageFlags.Ephemeral,
    });
  }
}
