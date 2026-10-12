import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { getActiveSchedulerWorker } from '../scheduling/worker.js';

export const scheduleStatusDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('schedule-status')
  .setDescription('View background reminder queue metrics and delivery health (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export const handleScheduleStatus: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  checkStaffAuthorization(interaction);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const pool = getPool();
  const reminderRepo = new ReminderRepository(pool);
  const stats = await reminderRepo.getDeliveryStats(interaction.guildId);

  // Retrieve in-memory worker status
  const worker = getActiveSchedulerWorker();
  const workerStatus = worker ? worker.getStatus() : null;

  // Format worker operational status
  let workerStateText = '⚪ Stopped / Not Initialized';
  let embedColor = 0x5865f2; // Discord Blurple default

  if (workerStatus?.isRunning) {
    if (workerStatus.consecutiveTickErrors > 0) {
      workerStateText = `⚠️ Running with Errors (${workerStatus.consecutiveTickErrors} consecutive failure${
        workerStatus.consecutiveTickErrors > 1 ? 's' : ''
      })`;
      embedColor = 0xfee75c; // Yellow / Warning
    } else if (workerStatus.isProcessing) {
      workerStateText = '🔄 Running (Processing active batch)';
      embedColor = 0x57f287; // Green
    } else {
      workerStateText = '🟢 Running (Active & Polling)';
      embedColor = 0x57f287; // Green
    }
  } else if (workerStatus && !workerStatus.isRunning) {
    workerStateText = '🔴 Stopped (Gracefully shut down)';
    embedColor = 0xed4245; // Red
  }

  const formatTimestamp = (date: Date | null): string => {
    if (!date) return 'Never / None';
    const unix = Math.floor(date.getTime() / 1000);
    return `<t:${unix}:R> (<t:${unix}:T>)`;
  };

  const lastSuccessfulTickStr = formatTimestamp(workerStatus?.lastSuccessfulTickAt ?? null);
  const lastErrorStr = workerStatus?.lastTickError
    ? `\`${workerStatus.lastTickError.slice(0, 100)}\` (${formatTimestamp(
        workerStatus.lastTickErrorAt,
      )})`
    : 'None';

  // Projection metrics summary
  let projectionSummary = 'Not yet executed';
  if (workerStatus?.projection.lastAttemptAt) {
    const projTime = formatTimestamp(workerStatus.projection.lastSuccessAt);
    const projGen = workerStatus.projection.totalGenerated;
    const projGuilds = workerStatus.projection.guildsProcessed;
    const projFailed = workerStatus.projection.failedGuilds;

    if (projFailed > 0) {
      projectionSummary = `⚠️ Last success: ${projTime}\nGenerated: ${projGen} in ${projGuilds} guild(s) (${projFailed} failed)`;
    } else {
      projectionSummary = `✅ Last success: ${projTime}\nGenerated: ${projGen} occurrences in ${projGuilds} guild(s)`;
    }
  }

  const embed = new EmbedBuilder()
    .setTitle('📊 Academic Scheduling & Queue Health')
    .setColor(embedColor)
    .setDescription(`**Worker Status:** ${workerStateText}`)
    .addFields(
      // Section 1: Operational Worker State
      { name: '⚙️ Worker State', value: workerStateText, inline: true },
      { name: '⏱️ Last Successful Tick', value: lastSuccessfulTickStr, inline: true },
      {
        name: '📦 Total Jobs Claimed',
        value: `${workerStatus?.totalJobsProcessed ?? 0}`,
        inline: true,
      },
      { name: '⚠️ Last Tick Error', value: lastErrorStr, inline: false },
      { name: '🔁 Rolling 28-day Projection', value: projectionSummary, inline: false },

      // Section 2: Guild Queue Metrics
      { name: '⏳ Pending Queue Jobs', value: `${stats.pendingJobs}`, inline: true },
      { name: '✅ Completed Queue Jobs', value: `${stats.completedJobs}`, inline: true },
      { name: '❌ Failed Queue Jobs', value: `${stats.failedJobs}`, inline: true },
      { name: '🚫 Cancelled Queue Jobs', value: `${stats.cancelledJobs}`, inline: true },
      { name: '📢 Channel Delivered', value: `${stats.channelDelivered}`, inline: true },
      { name: '⚠️ Channel Failed', value: `${stats.channelFailed}`, inline: true },
      { name: '📬 Member DMs Delivered', value: `${stats.deliveredDms}`, inline: true },
      { name: '⚠️ Member DMs Failed', value: `${stats.failedDms}`, inline: true },
      { name: '🔕 Member DMs Opted Out', value: `${stats.optedOutDms}`, inline: true },
    )
    .setFooter({ text: 'BS IITJ Unofficial Bot • Background Queue Status' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const scheduleStatusCommand: Command = {
  data: scheduleStatusDefinition,
  execute: handleScheduleStatus,
};
