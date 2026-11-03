import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  PermissionsBitField,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getActivePunishmentService } from '../punishment/index.js';

export const punishResumeDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('punish-resume')
  .setDescription('Owner-only: Resume a paused voice channel rotation punishment for a member')
  .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
  .setDMPermission(false)
  .addUserOption((opt) =>
    opt.setName('member').setDescription('Target member to resume punishment for').setRequired(true),
  );

export const handlePunishResume: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply({
      content: '❌ The `/punish-resume` command can only be executed within a server.',
    });
    return;
  }

  const punishmentService = getActivePunishmentService();

  const auth = punishmentService.verifyOwner(interaction.user.id);
  if (!auth.authorized) {
    await interaction.editReply({
      content: `⛔ ${auth.reason ?? 'Unauthorized: Server-side owner verification failed.'}`,
    });
    return;
  }

  const targetUser = interaction.options.getUser('member', true);

  let targetMember: GuildMember;
  try {
    targetMember = await interaction.guild.members.fetch(targetUser.id);
  } catch {
    await interaction.editReply({
      content: `❌ Could not find member <@${targetUser.id}> in this server.`,
    });
    return;
  }

  const result = await punishmentService.resumePunishmentCommand(
    interaction.guild,
    targetMember,
    interaction.user.id,
  );

  if (!result.success) {
    await interaction.editReply({ content: result.message });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('▶️ Voice Punishment Resumed')
    .setColor(0x2ecc71)
    .setDescription(result.message)
    .addFields(
      { name: 'Target', value: `<@${targetUser.id}>`, inline: true },
      { name: 'Resumed By', value: `<@${interaction.user.id}>`, inline: true },
    )
    .setFooter({ text: 'Chief Meow Moderation • Voice Punishment' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const punishResumeCommand: Command = {
  data: punishResumeDefinition,
  execute: handlePunishResume,
};
