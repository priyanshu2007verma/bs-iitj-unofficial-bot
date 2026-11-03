import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getActivePunishmentService } from '../punishment/index.js';

export const punishStopDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('punish-stop')
  .setDescription('Owner-only: Stop and cancel an active or paused voice rotation punishment')
  .addUserOption((opt) =>
    opt.setName('member').setDescription('Target member').setRequired(true),
  )
  .addStringOption((opt) =>
    opt.setName('reason').setDescription('Reason for stopping the punishment').setRequired(false),
  );

export const handlePunishStop: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply({
      content: '❌ The `/punish-stop` command can only be executed within a server.',
    });
    return;
  }

  const punishmentService = getActivePunishmentService();

  const targetUser = interaction.options.getUser('member', true);
  const isTargetSelfOptOut = interaction.user.id === targetUser.id;

  const auth = punishmentService.verifyOwner(interaction.user.id);
  if (!auth.authorized && !isTargetSelfOptOut) {
    await interaction.editReply({
      content:
        "⛔ Unauthorized: You are not authorized to stop this member's punishment session. Only the bot owner or the participant themselves can stop a session.",
    });
    return;
  }
  const reason = interaction.options.getString('reason') ?? undefined;

  const result = await punishmentService.stopPunishment(
    interaction.guild.id,
    targetUser.id,
    interaction.user.id,
    reason,
  );

  if (!result.success) {
    await interaction.editReply({ content: result.message });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('🛑 Voice Punishment Terminated')
    .setColor(0x3498db)
    .setDescription(result.message)
    .addFields(
      { name: 'Target', value: `<@${targetUser.id}>`, inline: true },
      { name: 'Stopped By', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Reason', value: reason?.trim() || 'No reason specified', inline: true },
    )
    .setFooter({ text: 'Chief Meow Moderation • Voice Punishment' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const punishStopCommand: Command = {
  data: punishStopDefinition,
  execute: handlePunishStop,
};
