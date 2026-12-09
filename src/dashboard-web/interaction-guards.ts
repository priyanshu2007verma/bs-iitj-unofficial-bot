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
import {
  applySelfRoleAction,
  assertSafeSelfRole,
  type SelfRoleMode,
} from '../reaction-roles/index.js';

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
  try {
    assertSafeSelfRole(role, botMember);
  } catch (err) {
    await interaction.reply({
      content: `❌ ${err instanceof Error ? err.message : 'Role cannot be self-assigned.'}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member =
    interaction.guild.members.cache.get(interaction.user.id) ??
    (await interaction.guild.members.fetch(interaction.user.id));

  const mode: SelfRoleMode =
    (customMsg.payload as { mode?: SelfRoleMode }).mode ?? 'toggle';
  const siblingRoleIds = customMsg.payload.buttons
    .filter((b) => b.actionType === 'toggle_role' && typeof b.roleId === 'string')
    .map((b) => b.roleId as string);

  const outcome = await applySelfRoleAction({
    guild: interaction.guild,
    member,
    roleId,
    mode,
    action: 'toggle',
    siblingRoleIds,
  });

  if (outcome.removed.includes(roleId)) {
    await interaction.reply({
      content: `➖ Removed role **@${role.name}**.`,
      flags: MessageFlags.Ephemeral,
    });
  } else if (outcome.added.includes(roleId)) {
    const removedSiblings = outcome.removed.filter((id) => id !== roleId);
    const removedSuffix =
      removedSiblings.length > 0 ? ' (previous panel role removed)' : '';
    await interaction.reply({
      content: `✅ Added role **@${role.name}**${removedSuffix}.`,
      flags: MessageFlags.Ephemeral,
    });
  } else {
    await interaction.reply({
      content: `ℹ️ You already have **@${role.name}** (Verify-only panel).`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

/**
 * Handles `dashsel:<messageUuid>` StringSelectMenu interactions for self-role dropdowns.
 */
export async function handleDashSelMenuInteraction(
  interaction: import('discord.js').StringSelectMenuInteraction,
  repoOverride?: ControlPanelRepository,
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'Role select menus are only available inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const parts = interaction.customId.split(':');
  const messageUuid = parts[1];
  if (!messageUuid) {
    await interaction.reply({
      content: '❌ Invalid select menu payload.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const repo = repoOverride ?? new ControlPanelRepository();
  const customMsg = await repo.getCustomMessageById(interaction.guildId, messageUuid);
  const menu = customMsg?.payload.selectMenu;
  if (!customMsg || !menu || !menu.enabled) {
    await interaction.reply({
      content: '❌ This role menu is no longer active.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const botMember =
    interaction.guild.members.me ??
    (await interaction.guild.members.fetchMe().catch(() => null));

  const member =
    interaction.guild.members.cache.get(interaction.user.id) ??
    (await interaction.guild.members.fetch(interaction.user.id));

  const validMenuRoleIds = new Set(menu.options.map((o) => o.roleId));
  const selectedIds = interaction.values.filter((v) => validMenuRoleIds.has(v));

  const addedNames: string[] = [];
  const removedNames: string[] = [];
  const blockedNames: string[] = [];

  const canManageRole = (roleId: string): { ok: boolean; name: string } => {
    const r = interaction.guild!.roles.cache.get(roleId);
    if (!r) return { ok: false, name: roleId };
    try {
      assertSafeSelfRole(r, botMember);
      return { ok: true, name: r.name };
    } catch {
      blockedNames.push(r.name);
      return { ok: false, name: r.name };
    }
  };

  const normalizedMode = (menu.mode as string) === 'unique' ? 'single' : menu.mode;

  if (normalizedMode === 'single' || normalizedMode === 'multi') {
    for (const roleId of validMenuRoleIds) {
      const has = member.roles.cache.has(roleId);
      const shouldHave =
        normalizedMode === 'single' ? selectedIds[0] === roleId : selectedIds.includes(roleId);

      if (shouldHave && !has) {
        const check = canManageRole(roleId);
        if (check.ok) {
          await member.roles.add(roleId, 'Dashboard select menu role assignment');
          addedNames.push(`@${check.name}`);
        }
      } else if (!shouldHave && has) {
        const check = canManageRole(roleId);
        if (check.ok) {
          await member.roles.remove(roleId, 'Dashboard select menu role removal');
          removedNames.push(`@${check.name}`);
        }
      }
    }
  } else {
    // 'toggle' or 'verify_only'
    for (const roleId of selectedIds) {
      const has = member.roles.cache.has(roleId);
      const check = canManageRole(roleId);
      if (!check.ok) continue;

      if (has && menu.mode === 'toggle') {
        await member.roles.remove(roleId, 'Dashboard select menu role toggle');
        removedNames.push(`@${check.name}`);
      } else if (!has) {
        await member.roles.add(roleId, 'Dashboard select menu role grant');
        addedNames.push(`@${check.name}`);
      }
    }
  }

  const lines: string[] = [];
  if (addedNames.length > 0) lines.push(`✅ Added: **${addedNames.join(', ')}**`);
  if (removedNames.length > 0) lines.push(`➖ Removed: **${removedNames.join(', ')}**`);
  if (blockedNames.length > 0) {
    lines.push(`⚠️ Skipped (above bot role): **${blockedNames.join(', ')}**`);
  }
  if (lines.length === 0) {
    lines.push('ℹ️ No role changes were needed.');
  }

  await interaction.reply({
    content: lines.join('\n'),
    flags: MessageFlags.Ephemeral,
  });
}
