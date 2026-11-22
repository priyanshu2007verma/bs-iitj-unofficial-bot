import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { MarketplaceService } from '../economy/services/marketplace.service.js';

export const bucksHistoryDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('bucks-history')
  .setDescription("View your Bucks transaction and purchase history")
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('Target member (owner only: inspect another member history)')
      .setRequired(false),
  );

export const handleBucksHistory: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/bucks-history` command can only be used within a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const targetUser = interaction.options.getUser('member') ?? interaction.user;
  const isSelf = targetUser.id === interaction.user.id;

  const economyService = new EconomyService();
  const marketplaceService = new MarketplaceService();

  // If inspecting another member's history, enforce strict bot owner authorization
  if (!isSelf) {
    const auth = economyService.verifyBotOwner(interaction.user.id);
    if (!auth.authorized) {
      await interaction.editReply({
        content: '⛔ Unauthorized: Only the bot owner can inspect another member detailed financial history.',
      });
      return;
    }
  }

  try {
    const transactions = await marketplaceService.getTransactionHistory(
      interaction.guildId,
      targetUser.id,
      10,
      0,
    );

    const balanceRecord = await economyService.getBalance(interaction.guildId, targetUser.id);
    const flair = await marketplaceService.getUserProfileFlair(interaction.guildId, targetUser.id);

    const embed = new EmbedBuilder()
      .setTitle(`📜 Bucks Financial History — ${targetUser.username}`)
      .setColor(flair.colorInt)
      .setDescription(
        `Current Balance: **${economyService.formatBucks(balanceRecord.balance)}**\n` +
          `Showing the last ${transactions.length} transaction records:\n`,
      );

    if (transactions.length === 0) {
      embed.addFields({
        name: 'No Transactions',
        value: 'No recorded transaction ledger entries found for this account.',
      });
    } else {
      for (const tx of transactions) {
        const sign = tx.isCredit ? '➕' : '➖';
        const formattedAmount = `${sign} ${economyService.formatBucks(tx.amount)}`;
        const dateStr = `<t:${Math.floor(tx.createdAt.getTime() / 1000)}:R>`;

        embed.addFields({
          name: `${formattedAmount} — \`${tx.type}\` (${dateStr})`,
          value: `Reason: *${tx.reason ?? 'N/A'}*\nRef ID: \`tx-${tx.id}\``,
          inline: false,
        });
      }
    }

    embed
      .setFooter({ text: 'Chief Meow Economy • Immutable Audit Ledger' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to retrieve transaction history.';
    await interaction.editReply({ content: `❌ ${msg}` });
  }
};

export const bucksHistoryCommand: Command = {
  data: bucksHistoryDefinition,
  execute: handleBucksHistory,
};
