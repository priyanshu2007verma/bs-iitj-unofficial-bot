import {
  ChannelType,
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { LeaderboardPanelService } from '../economy/services/leaderboard-panel.service.js';

export const bucksLeaderboardDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('bucks-leaderboard')
  .setDescription('Manage the persistent Bucks leaderboard panel (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('setup')
      .setDescription('Deploy or relocate the permanent Bucks leaderboard panel')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('The text channel where the leaderboard panel should be maintained')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('refresh')
      .setDescription('Force an immediate refresh of the existing permanent leaderboard panel'),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('remove')
      .setDescription('Remove the permanent leaderboard panel and stop tracking it'),
  );

export const handleBucksLeaderboard: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/bucks-leaderboard` command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Enforce staff authorization server-side
  checkStaffAuthorization(interaction);

  // Acknowledge ephemerally
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const subcommand = interaction.options.getSubcommand();
  const service = new LeaderboardPanelService();

  try {
    if (subcommand === 'setup') {
      const channelOption = interaction.options.getChannel('channel', true);

      if (channelOption.type !== ChannelType.GuildText) {
        await interaction.editReply({
          content: '❌ The leaderboard panel can only be set up in a standard text channel.',
        });
        return;
      }

      const textChannel = channelOption as TextChannel;
      const result = await service.setupPanel(interaction.guild, textChannel);

      const actionDesc =
        result.action === 'updated'
          ? `Updated existing leaderboard panel in <#${textChannel.id}>.`
          : `Deployed new permanent leaderboard panel in <#${textChannel.id}>.`;

      await interaction.editReply({
        content: `✅ **Success!** ${actionDesc}\n🔗 [Jump to Message](${result.message.url})`,
      });
      return;
    }

    if (subcommand === 'refresh') {
      const message = await service.refreshPanel(interaction.guild);
      await interaction.editReply({
        content: `✅ Leaderboard panel refreshed successfully!\n🔗 [Jump to Message](${message.url})`,
      });
      return;
    }

    if (subcommand === 'remove') {
      const removed = await service.removePanel(interaction.guild);
      if (removed) {
        await interaction.editReply({
          content: '🗑️ The permanent Bucks leaderboard panel has been removed from this server.',
        });
      } else {
        await interaction.editReply({
          content: 'ℹ️ No active leaderboard panel was found for this server.',
        });
      }
      return;
    }

    await interaction.editReply({ content: '❌ Unknown subcommand.' });
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Operation failed.';
    await interaction.editReply({ content: `❌ ${errorMsg}` });
  }
};

export const bucksLeaderboardCommand: Command = {
  data: bucksLeaderboardDefinition,
  execute: handleBucksLeaderboard,
};
