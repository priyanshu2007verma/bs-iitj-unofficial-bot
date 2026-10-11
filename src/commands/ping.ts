import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';

export const pingDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('ping')
  .setDescription('Check the bot latency and operational status');

export const handlePing: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  const sent = await interaction.reply({
    content: 'Pinging...',
    fetchReply: true,
  });

  const restLatency = sent.createdTimestamp - interaction.createdTimestamp;
  const gatewayLatency = interaction.client.ws.ping;

  const embed = new EmbedBuilder()
    .setTitle('🏓 Pong!')
    .setColor(0x00ae86)
    .addFields(
      {
        name: 'Gateway Latency',
        value: gatewayLatency >= 0 ? `${gatewayLatency}ms` : 'Calculating...',
        inline: true,
      },
      {
        name: 'REST Roundtrip',
        value: `${restLatency}ms`,
        inline: true,
      },
      {
        name: 'Status',
        value: '🟢 Operational',
        inline: true,
      },
    )
    .setTimestamp();

  await interaction.editReply({
    content: '',
    embeds: [embed],
  });
};

export const pingCommand: Command = {
  data: pingDefinition,
  execute: handlePing,
};
