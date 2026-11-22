import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getActivePunishmentService } from '../punishment/index.js';
import { logger } from '../shared/logger.js';

export const punishDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('punish')
  .setDescription('Owner-only: Rotate a voice channel member through eligible voice channels')
  .addUserOption((opt) =>
    opt.setName('member').setDescription('Target member in voice').setRequired(true),
  )
  .addIntegerOption((opt) =>
    opt
      .setName('duration')
      .setDescription('Total punishment duration in minutes (2 to 180)')
      .setRequired(true)
      .setMinValue(2)
      .setMaxValue(180),
  )
  .addIntegerOption((opt) =>
    opt
      .setName('interval')
      .setDescription('Dwell time per channel in seconds (default: 120s / 2m)')
      .setRequired(false)
      .setMinValue(10)
      .setMaxValue(600),
  );

export const handlePunish: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!interaction.guild) {
    await interaction.editReply({
      content: '❌ The `/punish` command can only be executed within a server.',
    });
    return;
  }

  const punishmentService = getActivePunishmentService();

  // Strict server-side verification against BOT_OWNER_ID env var
  const auth = punishmentService.verifyOwner(interaction.user.id);
  if (!auth.authorized) {
    await interaction.editReply({
      content: `⛔ ${auth.reason ?? 'Unauthorized: Server-side owner verification failed.'}`,
    });
    return;
  }

  const targetUser = interaction.options.getUser('member', true);
  const durationMinutes = interaction.options.getInteger('duration', true);
  const intervalSeconds = interaction.options.getInteger('interval') ?? undefined;

  let targetMember: GuildMember;
  try {
    targetMember = await interaction.guild.members.fetch(targetUser.id);
  } catch {
    await interaction.editReply({
      content: `❌ Could not find member <@${targetUser.id}> in this server.`,
    });
    return;
  }

  // Pre-validate that target is connected to voice
  if (!targetMember.voice?.channel) {
    await interaction.editReply({
      content: `❌ Member <@${targetUser.id}> is not currently connected to any voice channel in this server.`,
    });
    return;
  }

  // Pre-validate channel availability
  const eligibleChannels = punishmentService.discoverEligibleVoiceChannels(interaction.guild);
  if (eligibleChannels.length < 2) {
    const isPilotMode = process.env.PUNISHMENT_PILOT_MODE === 'true';
    const failureMsg = isPilotMode
      ? `❌ Cannot start rotation: found only ${eligibleChannels.length} eligible voice channel(s). In pilot mode, PUNISHMENT_PILOT_VOICE_CHANNEL_IDS must contain at least 2 valid, accessible voice channels.`
      : `❌ Cannot start rotation: found only ${eligibleChannels.length} eligible voice channel(s). At least 2 accessible voice channels with Move Members permissions are required.`;
    await interaction.editReply({
      content: failureMsg,
    });
    return;
  }

  // Immediate execution: start punishment without consent prompt
  const result = await punishmentService.startPunishment(interaction.guild, targetMember, {
    guildId: interaction.guild.id,
    targetUserId: targetUser.id,
    ownerId: interaction.user.id,
    durationMinutes,
    intervalSeconds,
  });

  if (!result.success || !result.punishment) {
    await interaction.editReply({ content: result.message });
    return;
  }

  // Resolve channel names for display to eliminate any discrepancy
  const channelNames = result.punishment.orderedChannelIds
    .map((id) => {
      const ch = interaction.guild?.channels.cache.get(id);
      return ch?.name ? `\`${ch.name}\`` : `\`${id}\``;
    })
    .join(', ');

  // Ephemeral execution receipt to the owner
  const embed = new EmbedBuilder()
    .setTitle('⚖️ Voice Rotation Punishment Initiated')
    .setColor(0xe74c3c)
    .setDescription(result.message)
    .addFields(
      { name: 'Target Member', value: `<@${targetUser.id}>`, inline: true },
      { name: 'Session Status', value: '`Active`', inline: true },
      {
        name: 'Channels in Rotation',
        value: `${result.punishment.orderedChannelIds.length} (${channelNames})`,
        inline: false,
      },
      {
        name: 'Channel Interval',
        value: `${result.punishment.channelIntervalSeconds}s`,
        inline: true,
      },
      {
        name: 'Total Duration',
        value: `${Math.round(result.punishment.overallDurationSeconds / 60)} minutes`,
        inline: true,
      },
      {
        name: 'Absolute Deadline',
        value: result.punishment.overallDeadlineAt
          ? `<t:${Math.floor((result.punishment.overallDeadlineAt instanceof Date ? result.punishment.overallDeadlineAt.getTime() : new Date(result.punishment.overallDeadlineAt).getTime()) / 1000)}:R>`
          : 'N/A',
        inline: true,
      },
      { name: 'Punishment ID', value: `\`${result.punishment.id}\``, inline: true },
    )
    .setFooter({ text: 'Chief Meow Moderation • Voice Punishment' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });

  // Notify the target that voice rotation was initiated by the server owner (not a consent request)
  if (
    targetUser.id !== interaction.user.id &&
    interaction.channel &&
    'send' in interaction.channel &&
    typeof (interaction.channel as TextChannel).send === 'function'
  ) {
    try {
      await (interaction.channel as TextChannel).send({
        content: `⚖️ **Moderation Notice:** <@${targetUser.id}> has been placed into voice channel rotation by the server owner (<@${interaction.user.id}>). Rotation is now active across designated voice channels.\n*Opt-out guarantee: You may disconnect at any time to pause, or type \`/punish-stop member:@me\` to terminate.*`,
      });
    } catch (sendErr) {
      logger.debug('Could not send channel moderation notice to target', { sendErr });
    }
  }
};

export const punishCommand: Command = {
  data: punishDefinition,
  execute: handlePunish,
};
