import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  ComponentType,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getActivePunishmentService } from '../punishment/index.js';
import { getConsentManager } from '../punishment/services/consent-manager.js';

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

  const consentManager = getConsentManager();

  // SEC-CONSENT: Reject if a pending consent request already exists for this target
  if (consentManager.hasPendingRequest(interaction.guild.id, targetUser.id)) {
    await interaction.editReply({
      content: `❌ A consent request is already pending for <@${targetUser.id}>. Please wait for it to be accepted, declined, or expire.`,
    });
    return;
  }

  // Pre-validate channel availability before initiating consent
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

  let finalDurationMinutes = durationMinutes;
  let finalIntervalSeconds = intervalSeconds;

  // Explicit consent verification: if target is not the owner (not self-testing), require explicit consent
  if (targetUser.id !== interaction.user.id && typeof interaction.followUp === 'function') {
    const pending = consentManager.createPendingRequest({
      guildId: interaction.guild.id,
      targetUserId: targetUser.id,
      ownerId: interaction.user.id,
      durationMinutes,
      intervalSeconds: intervalSeconds ?? 120,
      orderedChannelIds: eligibleChannels.map((c) => c.id),
      ttlSeconds: 60,
    });

    const channelListDisplay = eligibleChannels
      .map((c, i) => `${i + 1}. \`${c.name}\``)
      .join('\n');

    const consentEmbed = new EmbedBuilder()
      .setTitle('⚠️ Pilot Test Consent Required')
      .setColor(0xf1c40f)
      .setDescription(
        `Hello <@${targetUser.id}>!\n\n` +
          `The server owner (<@${interaction.user.id}>) has invited you to participate in a **Voice Channel Rotation Pilot Test**.\n\n` +
          `• **Duration:** ${durationMinutes} minutes\n` +
          `• **Interval:** ${intervalSeconds ?? 120} seconds per channel\n` +
          `• **Allowed Test Channels:**\n${channelListDisplay}\n` +
          `• **Safety Policy:** Rotation is strictly restricted to these designated test voice channels.\n` +
          `• **Opt-Out Guarantee:** You may disconnect at any time to pause, or type \`/punish-stop member:@me\` to immediately terminate the session.\n\n` +
          `**Do you consent to participate in this test?**`,
      )
      .setFooter({
        text: `Request ID: ${pending.requestId} • Explicit consent required • Expires in 60s`,
      })
      .setTimestamp();

    const acceptBtn = new ButtonBuilder()
      .setCustomId(`punish_consent_accept:${pending.requestId}`)
      .setLabel('✅ I Consent & Opt In')
      .setStyle(ButtonStyle.Success);

    const declineBtn = new ButtonBuilder()
      .setCustomId(`punish_consent_decline:${pending.requestId}`)
      .setLabel('❌ Decline / Opt Out')
      .setStyle(ButtonStyle.Danger);

    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(acceptBtn, declineBtn);

    const consentPrompt = await interaction.followUp({
      content: `<@${targetUser.id}>, your explicit consent is required before voice rotation can begin:`,
      embeds: [consentEmbed],
      components: [actionRow],
    });

    try {
      const response = await consentPrompt.awaitMessageComponent({
        filter: async (btnInteraction) => {
          if (btnInteraction.user.id !== targetUser.id) {
            await btnInteraction.reply({
              content: `⛔ Only the targeted member (<@${targetUser.id}>) can respond to this consent prompt.`,
              flags: MessageFlags.Ephemeral,
            });
            return false;
          }
          return true;
        },
        time: 60_000,
        componentType: ComponentType.Button,
      });

      const isAccept = response.customId.startsWith('punish_consent_accept:');
      const consumeResult = consentManager.consumeResponse(
        pending.requestId,
        targetUser.id,
        isAccept ? 'accept' : 'decline',
      );

      if (consumeResult.status === 'accepted') {
        finalDurationMinutes = consumeResult.request.durationMinutes;
        finalIntervalSeconds = consumeResult.request.intervalSeconds;

        await response.update({
          content: `✅ <@${targetUser.id}> has **consented** to the pilot test. Initiating rotation...`,
          components: [],
        });
      } else {
        await response.update({
          content: `❌ <@${targetUser.id}> has **declined** consent. Pilot test aborted.`,
          components: [],
        });
        await interaction.editReply({
          content: `❌ Pilot test aborted: Target member <@${targetUser.id}> declined consent.`,
        });
        return;
      }
    } catch {
      consentManager.removeRequest(pending.requestId);
      await consentPrompt
        .edit({
          content: `⏰ Consent request timed out for <@${targetUser.id}>. Pilot test aborted.`,
          components: [],
        })
        .catch(() => {});
      await interaction.editReply({
        content: `⏰ Pilot test aborted: Target member <@${targetUser.id}> did not respond within 60 seconds.`,
      });
      return;
    }
  }

  const result = await punishmentService.startPunishment(interaction.guild, targetMember, {
    guildId: interaction.guild.id,
    targetUserId: targetUser.id,
    ownerId: interaction.user.id,
    durationMinutes: finalDurationMinutes,
    intervalSeconds: finalIntervalSeconds,
  });

  if (!result.success || !result.punishment) {
    await interaction.editReply({ content: result.message });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('⚖️ Voice Rotation Punishment Initiated')
    .setColor(0xe74c3c)
    .setDescription(result.message)
    .addFields(
      { name: 'Target Member', value: `<@${targetUser.id}>`, inline: true },
      {
        name: 'Channels in Rotation',
        value: `${result.punishment.orderedChannelIds.length}`,
        inline: true,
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
        value: `<t:${Math.floor(result.punishment.overallDeadlineAt.getTime() / 1000)}:R>`,
        inline: true,
      },
      { name: 'Punishment ID', value: `\`${result.punishment.id}\``, inline: true },
    )
    .setFooter({ text: 'Chief Meow Moderation • Voice Punishment' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const punishCommand: Command = {
  data: punishDefinition,
  execute: handlePunish,
};
