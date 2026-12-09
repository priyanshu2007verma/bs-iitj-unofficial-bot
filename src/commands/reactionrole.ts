import {
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { isManagementOrAbove } from '../shared/permissions.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import {
  assertSafeSelfRole,
  normalizeEmojiIdentifier,
  ReactionRoleRepository,
  type SelfRoleMode,
} from '../reaction-roles/index.js';

export const reactionroleDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('reactionrole')
  .setDescription('Bind emoji reaction roles to any existing message in the server')
  .addSubcommand((sub) =>
    sub
      .setName('create')
      .setDescription('Register a message for emoji reaction roles')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel containing the target message')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('message_id').setDescription('Discord message ID').setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('mode')
          .setDescription('Role assignment mode')
          .addChoices(
            { name: 'Toggle (add/remove freely)', value: 'toggle' },
            { name: 'Unique (only 1 role from panel at a time)', value: 'unique' },
            { name: 'Verify (one-way grant only)', value: 'verify' },
          )
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Optional panel label').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('add')
      .setDescription('Bind an emoji and role to an existing message')
      .addStringOption((opt) =>
        opt.setName('message_id').setDescription('Target Discord message ID').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('emoji').setDescription('Unicode or custom <:name:id> emoji').setRequired(true),
      )
      .addRoleOption((opt) =>
        opt.setName('role').setDescription('Role to grant on reaction').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('remove')
      .setDescription('Remove an emoji mapping from a reaction-role message')
      .addStringOption((opt) =>
        opt.setName('message_id').setDescription('Target Discord message ID').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('emoji').setDescription('Emoji to unbind').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('list').setDescription('List all configured reaction-role messages'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('delete')
      .setDescription('Delete a reaction-role binding from a message')
      .addStringOption((opt) =>
        opt.setName('message_id').setDescription('Target Discord message ID').setRequired(true),
      ),
  );

export const handleReactionRole: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/reactionrole` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);
  if (!isManagementOrAbove(interaction, guildConfig)) {
    await interaction.reply({
      content: 'You do not have permission to manage reaction roles.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new ReactionRoleRepository();

  if (sub === 'create') {
    const channel = interaction.options.getChannel('channel', true);
    const messageId = interaction.options.getString('message_id', true).trim();
    if (!/^\d{17,20}$/.test(messageId)) {
      await interaction.editReply('Invalid `message_id` snowflake.');
      return;
    }

    const mode = (interaction.options.getString('mode') as SelfRoleMode | null) ?? 'toggle';
    const name = interaction.options.getString('name')?.trim() || `Reaction Panel (${messageId.slice(-4)})`;

    const fetchedChannel = await interaction.guild.channels.fetch(channel.id).catch(() => null);
    if (!fetchedChannel || !('messages' in fetchedChannel)) {
      await interaction.editReply('Target channel is not a readable text channel.');
      return;
    }
    const targetMsg = await (fetchedChannel as unknown as TextBasedChannel).messages
      .fetch(messageId)
      .catch(() => null);
    if (!targetMsg) {
      await interaction.editReply(`Message \`${messageId}\` was not found in <#${channel.id}>.`);
      return;
    }

    const existing = await repo.getPanelByMessageId(interaction.guildId, messageId);
    const panel = await repo.upsertPanel({
      guildId: interaction.guildId,
      guildName: interaction.guild.name,
      channelId: channel.id,
      messageId,
      name,
      inputType: 'reactions',
      mode,
      mappings: existing?.mappings ?? [],
      createdBy: interaction.user.id,
    });

    await interaction.editReply(
      `◈ Registered reaction-role panel **${panel.name}** on message \`${panel.messageId}\` in <#${panel.channelId}> (mode: **${panel.mode}**). Use \`/reactionrole add\` to bind emojis and roles.`,
    );
    return;
  }

  if (sub === 'add') {
    const messageId = interaction.options.getString('message_id', true).trim();
    const rawEmoji = interaction.options.getString('emoji', true).trim();
    const roleOption = interaction.options.getRole('role', true);

    const panel = await repo.getPanelByMessageId(interaction.guildId, messageId);
    if (!panel) {
      await interaction.editReply(
        `No reaction-role panel found for message \`${messageId}\`. Run \`/reactionrole create\` first.`,
      );
      return;
    }

    const role =
      interaction.guild.roles.cache.get(roleOption.id) ??
      (await interaction.guild.roles.fetch(roleOption.id).catch(() => null));
    if (!role) {
      await interaction.editReply('Selected role could not be resolved in this server.');
      return;
    }

    const botMember =
      interaction.guild.members.me ??
      (await interaction.guild.members.fetchMe().catch(() => null));
    try {
      assertSafeSelfRole(role, botMember);
    } catch (err) {
      await interaction.editReply(
        `✕ ${err instanceof Error ? err.message : 'Role failed safety validation.'}`,
      );
      return;
    }

    const emojiKey = normalizeEmojiIdentifier(rawEmoji);
    if (!emojiKey) {
      await interaction.editReply('Invalid emoji provided.');
      return;
    }

    const updatedMappings = [
      ...panel.mappings.filter((m) => normalizeEmojiIdentifier(m.emoji) !== emojiKey),
      { emoji: rawEmoji, roleId: role.id, style: 'Secondary' as const, label: role.name },
    ];
    await repo.updateMappings(interaction.guildId, messageId, updatedMappings);

    const ch = await interaction.guild.channels.fetch(panel.channelId).catch(() => null);
    if (ch && 'messages' in ch) {
      const msg = await (ch as unknown as TextBasedChannel).messages.fetch(messageId).catch(() => null);
      if (msg) {
        await msg.react(rawEmoji).catch(() => {});
      }
    }

    await interaction.editReply(
      `◈ Bound ${rawEmoji} → **@${role.name}** on message \`${messageId}\` (${panel.mode} mode).`,
    );
    return;
  }

  if (sub === 'remove') {
    const messageId = interaction.options.getString('message_id', true).trim();
    const rawEmoji = interaction.options.getString('emoji', true).trim();
    const panel = await repo.getPanelByMessageId(interaction.guildId, messageId);
    if (!panel) {
      await interaction.editReply(`No reaction-role panel found for message \`${messageId}\`.`);
      return;
    }

    const emojiKey = normalizeEmojiIdentifier(rawEmoji);
    const filtered = panel.mappings.filter((m) => normalizeEmojiIdentifier(m.emoji) !== emojiKey);
    if (filtered.length === panel.mappings.length) {
      await interaction.editReply(`Emoji ${rawEmoji} is not bound to message \`${messageId}\`.`);
      return;
    }

    await repo.updateMappings(interaction.guildId, messageId, filtered);
    await interaction.editReply(`◈ Removed ${rawEmoji} from message \`${messageId}\`.`);
    return;
  }

  if (sub === 'list') {
    const panels = await repo.listPanels(interaction.guildId);
    if (panels.length === 0) {
      await interaction.editReply('No reaction-role panels configured in this server.');
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle('◈ Reaction Role Panels')
      .setColor(0x5865f2)
      .setDescription(
        panels
          .map((p) => {
            const bindings =
              p.mappings.length > 0
                ? p.mappings.map((m) => `${m.emoji} → <@&${m.roleId}>`).join(', ')
                : '*No emojis bound yet*';
            return `**${p.name}** • \`${p.mode.toUpperCase()}\` • <#${p.channelId}> (\`${p.messageId}\`)\n▸ ${bindings}`;
          })
          .join('\n\n'),
      );

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (sub === 'delete') {
    const messageId = interaction.options.getString('message_id', true).trim();
    const deleted = await repo.deletePanelByMessageId(interaction.guildId, messageId);
    await interaction.editReply(
      deleted
        ? `◈ Deleted reaction-role panel for message \`${messageId}\`.`
        : `No reaction-role panel found for message \`${messageId}\`.`,
    );
  }
};

export const reactionroleCommand: Command = {
  data: reactionroleDefinition,
  execute: handleReactionRole,
};
