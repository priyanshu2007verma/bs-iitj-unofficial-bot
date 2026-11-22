import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { MarketplaceService } from '../economy/services/marketplace.service.js';
import { AdminOperation } from '../economy/types.js';

export const bucksAdminDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('bucks-admin')
  .setDescription('Owner-only administrative controls for the Bucks economy and marketplace')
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
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('shoutouts')
      .setDescription('Review pending Hall of Fame shoutout redemption requests'),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('shoutout-review')
      .setDescription('Approve or reject a Hall of Fame shoutout redemption request')
      .addStringOption((opt) =>
        opt.setName('request_id').setDescription('The redemption request UUID').setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('action')
          .setDescription('Review decision')
          .setRequired(true)
          .addChoices(
            { name: 'Approve', value: 'approve' },
            { name: 'Reject', value: 'reject' },
          ),
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Notes or rejection reason').setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('refund')
          .setDescription('Refund B$3,000 to member if rejected (default: true)')
          .setRequired(false),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('shoutout-publish')
      .setDescription('Publish an approved Hall of Fame shoutout to the community channel')
      .addStringOption((opt) =>
        opt.setName('request_id').setDescription('The approved redemption UUID').setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('purchase-refund')
      .setDescription('Execute a compensatory refund for a marketplace purchase')
      .addStringOption((opt) =>
        opt.setName('purchase_id').setDescription('The purchase UUID to refund').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Administrative refund reason').setRequired(true),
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
  const marketplaceService = new MarketplaceService();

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
    // ----------------------------------------------------
    // Marketplace Admin Subcommands
    // ----------------------------------------------------
    if (subcommand === 'shoutouts') {
      const pending = await marketplaceService.getPendingShoutouts(interaction.guildId);

      const embed = new EmbedBuilder()
        .setTitle('🌟 Pending Hall of Fame Shoutouts Queue')
        .setColor(0xf1c40f)
        .setDescription(
          pending.length === 0
            ? '✅ No pending shoutout redemption requests awaiting moderation.'
            : `Found **${pending.length}** pending request(s):\n`,
        );

      for (const item of pending.slice(0, 10)) {
        embed.addFields({
          name: `Request ID: \`${item.id}\``,
          value:
            `**Member:** <@${item.userId}> (\`${item.userId}\`)\n` +
            `**Status:** \`${item.status.toUpperCase()}\`\n` +
            `**Message:** "${item.message ?? '*(Empty)*'}"\n` +
            `**Achievement:** ${item.achievement ? `*${item.achievement}*` : '*(None)*'}\n` +
            `*Created: <t:${Math.floor(item.createdAt.getTime() / 1000)}:R>*`,
          inline: false,
        });
      }

      embed.setFooter({ text: 'Use /bucks-admin shoutout-review to approve or reject' });
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    if (subcommand === 'shoutout-review') {
      const requestId = interaction.options.getString('request_id', true).trim();
      const action = interaction.options.getString('action', true);
      const reason = interaction.options.getString('reason')?.trim() ?? undefined;
      const refund = interaction.options.getBoolean('refund') ?? true;

      if (action === 'approve') {
        const approved = await marketplaceService.approveShoutout(
          interaction.guildId,
          interaction.user.id,
          requestId,
          reason,
        );

        await interaction.editReply({
          content: `✅ Shoutout request \`${requestId}\` for <@${approved.userId}> has been **approved**! Use \`/bucks-admin shoutout-publish request_id:${requestId}\` to post it to the announcements channel.`,
        });
        return;
      } else {
        const rejected = await marketplaceService.rejectShoutout(
          interaction.guildId,
          interaction.user.id,
          requestId,
          reason ?? 'Did not meet server guidelines',
          refund,
        );

        await interaction.editReply({
          content: `❌ Shoutout request \`${requestId}\` for <@${rejected.redemption.userId}> has been **rejected**.\n${
            rejected.refunded
              ? `💰 A refund of ${economyService.formatBucks(rejected.refundedAmount ?? 3000n)} was credited back to the member.`
              : '⚠️ No refund was issued.'
          }`,
        });
        return;
      }
    }

    if (subcommand === 'shoutout-publish') {
      const requestId = interaction.options.getString('request_id', true).trim();
      const published = await marketplaceService.publishShoutout(
        interaction.guild,
        interaction.user.id,
        requestId,
      );

      await interaction.editReply({
        content: `🎉 Successfully published Hall of Fame shoutout \`${requestId}\` for <@${published.redemption.userId}>! Discord message reference: \`${published.messageId}\`.`,
      });
      return;
    }

    if (subcommand === 'purchase-refund') {
      const purchaseId = interaction.options.getString('purchase_id', true).trim();
      const reason = interaction.options.getString('reason', true).trim();

      const result = await marketplaceService.refundPurchase(
        interaction.guild,
        interaction.guildId,
        interaction.user.id,
        purchaseId,
        reason,
      );

      await interaction.editReply({
        content: `✅ Successfully refunded purchase \`${purchaseId}\`!\nRefunded Amount: **${economyService.formatBucks(
          result.refundedAmount,
        )}**\nMember Resulting Balance: **${economyService.formatBucks(result.newBalance)}**`,
      });
      return;
    }

    // ----------------------------------------------------
    // Economy Balance Adjustment Subcommands (add, remove, set, give-me)
    // ----------------------------------------------------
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
      error instanceof Error ? error.message : 'Administrative operation failed.';
    await interaction.editReply({ content: `❌ ${errorMessage}` });
  }
};

export const bucksAdminCommand: Command = {
  data: bucksAdminDefinition,
  execute: handleBucksAdmin,
};
