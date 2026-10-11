import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';

export const remindersDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('reminders')
  .setDescription('Manage your personal direct message (DM) notification preferences')
  .addStringOption((opt) =>
    opt
      .setName('action')
      .setDescription('Enable, disable, or view current DM reminder setting')
      .addChoices(
        { name: 'Enable DMs', value: 'enable' },
        { name: 'Disable DMs (Opt-out)', value: 'disable' },
        { name: 'Check Status', value: 'status' },
      )
      .setRequired(true),
  );

export const handleReminders: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const action = interaction.options.getString('action', true);
  const pool = getPool();
  const reminderRepo = new ReminderRepository(pool);

  if (action === 'enable') {
    await reminderRepo.setMemberPreference(interaction.guildId, interaction.user.id, true);
    const embed = new EmbedBuilder()
      .setTitle('🔔 Direct Message Reminders Enabled')
      .setColor(0x00ae86)
      .setDescription(
        'You will now receive personal DM alerts 24h and 1h prior to scheduled classes and tests.\n\n*Make sure your Discord privacy settings allow DMs from server members!*',
      );
    await interaction.editReply({ embeds: [embed] });
  } else if (action === 'disable') {
    await reminderRepo.setMemberPreference(interaction.guildId, interaction.user.id, false);
    const embed = new EmbedBuilder()
      .setTitle('🔕 Direct Message Reminders Disabled')
      .setColor(0xff9900)
      .setDescription(
        'You have opted out of personal DM alerts. Channel announcements in the server will continue as normal.',
      );
    await interaction.editReply({ embeds: [embed] });
  } else {
    const isEnabled = await reminderRepo.getMemberPreference(
      interaction.guildId,
      interaction.user.id,
    );
    const embed = new EmbedBuilder()
      .setTitle('⚙️ Reminder Preferences')
      .setColor(0x5865f2)
      .addFields({
        name: 'Direct Message (DM) Alerts',
        value: isEnabled ? '✅ **Enabled**' : '❌ **Disabled (Opted out)**',
      })
      .setDescription(
        'Use `/reminders action:enable` or `/reminders action:disable` to adjust your preference.',
      );
    await interaction.editReply({ embeds: [embed] });
  }
};

export const remindersCommand: Command = {
  data: remindersDefinition,
  execute: handleReminders,
};
