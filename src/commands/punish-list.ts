import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getActivePunishmentService } from '../punishment/index.js';

export const punishListDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('punish-list')
  .setDescription('Owner-only: List all active and paused voice rotation punishments in this server');

export const handlePunishList: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply({
      content: '❌ The `/punish-list` command can only be executed within a server.',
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

  const punishments = await punishmentService.listPunishments(interaction.guild.id);

  if (punishments.length === 0) {
    await interaction.editReply({
      content: 'ℹ️ There are currently no active or paused voice rotation punishments in this server.',
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle(`Voice Rotation Punishments (${punishments.length})`)
    .setColor(0x9b59b6)
    .setDescription(
      punishments
        .map((p, idx) => {
          const statusBadge = p.status === 'active' ? '🟢 Active' : '⏸️ Paused';
          const deadlineUnix = Math.floor(p.overallDeadlineAt.getTime() / 1000);
          return `**${idx + 1}.** <@${p.targetUserId}> — ${statusBadge}\n` +
            `• Channel: \`${p.currentChannelIndex + 1}/${p.orderedChannelIds.length}\` (<#${p.orderedChannelIds[p.currentChannelIndex]}>)\n` +
            `• Interval: \`${p.channelIntervalSeconds}s\` | Deadline: <t:${deadlineUnix}:R>\n` +
            `• ID: \`${p.id}\``;
        })
        .join('\n\n'),
    )
    .setFooter({ text: 'Chief Meow Moderation • Voice Punishment' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const punishListCommand: Command = {
  data: punishListDefinition,
  execute: handlePunishList,
};
