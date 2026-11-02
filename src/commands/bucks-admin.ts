import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { AdminOperation } from '../economy/types.js';

export const bucksAdminDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('bucks-admin')
  .setDescription('Owner-only administrative controls for the Bucks economy')
  .addSubcommand((subcommand) =>
    subcommand
      .setName('add')
      .setDescription('Add Bucks to a member account')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Target member').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount to add').setRequired(true).setMinValue(1),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Administrative reason for this adjustment')
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('remove')
      .setDescription('Deduct Bucks from a member account')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Target member').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount to deduct').setRequired(true).setMinValue(1),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Administrative reason for this adjustment')
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('set')
      .setDescription('Set a member account balance to an exact amount')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Target member').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('New exact balance').setRequired(true).setMinValue(0),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Administrative reason for this adjustment')
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('give-me')
      .setDescription('Grant Bucks to the bot owner account')
      .addIntegerOption((opt) =>
        opt
          .setName('amount')
          .setDescription('Amount to grant yourself')
          .setRequired(true)
          .setMinValue(1),
      ),
  );

export const handleBucksAdmin: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  // Always reply ephemerally for security
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guildId || !interaction.guild) {
    await interaction.editReply({
      content: '❌ The `/bucks-admin` command can only be executed within a server.',
    });
    return;
  }

  const economyService = new EconomyService();

  // Strict server-side verification against BOT_OWNER_ID env var
  const auth = economyService.verifyBotOwner(interaction.user.id);
  if (!auth.authorized) {
    await interaction.editReply({
      content: `⛔ ${auth.reason ?? 'Unauthorized: Server-side owner verification failed.'}`,
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand();

  try {
    let operation: AdminOperation;
    let targetUser = interaction.user;
    let amount: bigint;
    let reason: string;

    if (subcommand === 'give-me') {
      operation = 'GIVE_ME';
      const inputAmount = interaction.options.getInteger('amount', true);
      amount = BigInt(inputAmount);
      reason = 'Owner self-grant via /bucks-admin give-me';
    } else {
      targetUser = interaction.options.getUser('member', true);
      const inputAmount = interaction.options.getInteger('amount', true);
      amount = BigInt(inputAmount);
      const inputReason = interaction.options.getString('reason', true);

      if (!inputReason || inputReason.trim().length === 0) {
        await interaction.editReply({
          content: '❌ A non-empty reason is strictly required for this administrative action.',
        });
        return;
      }
      reason = inputReason.trim();

      if (subcommand === 'add') {
        operation = 'ADD';
      } else if (subcommand === 'remove') {
        operation = 'REMOVE';
      } else if (subcommand === 'set') {
        operation = 'SET';
      } else {
        await interaction.editReply({ content: '❌ Unknown subcommand.' });
        return;
      }
    }

    if (targetUser.bot) {
      await interaction.editReply({
        content: '🤖 Bots cannot have economy accounts or balances.',
      });
      return;
    }

    const result = await economyService.executeAdminAdjustment({
      guildId: interaction.guildId,
      adminId: interaction.user.id,
      targetId: targetUser.id,
      amount,
      operation,
      reason,
      isTargetBot: targetUser.bot,
    });

    const embed = new EmbedBuilder()
      .setTitle('🛡️ Bucks Admin Action Executed')
      .setColor(0x8e44ad)
      .setDescription(`Successfully completed **${operation}** operation.`)
      .addFields(
        {
          name: 'Target Account',
          value: `<@${targetUser.id}> (\`${targetUser.id}\`)`,
          inline: true,
        },
        {
          name: 'Operation',
          value: `\`${operation}\``,
          inline: true,
        },
        {
          name: 'Amount',
          value: economyService.formatBucks(amount),
          inline: true,
        },
        {
          name: 'Resulting Balance',
          value: `**${economyService.formatBucks(result.resultingBalance)}**`,
          inline: true,
        },
        {
          name: 'Reason',
          value: reason,
          inline: false,
        },
      )
      .setFooter({
        text: `Admin: ${interaction.user.tag} (${interaction.user.id}) | Action logged to audit ledger`,
      })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Administrative adjustment failed.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const bucksAdminCommand: Command = {
  data: bucksAdminDefinition,
  execute: handleBucksAdmin,
};
