import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';

export const helpDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('help')
  .setDescription('Display available commands and bot information');

export const handleHelp: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  const embed = new EmbedBuilder()
    .setTitle('BS IITJ Unofficial Bot — Commands')
    .setDescription(
      'Welcome to **BS IITJ Unofficial**! Below are the commands currently available:',
    )
    .setColor(0x5865f2)
    .addFields(
      {
        name: '🤖 Core Commands',
        value:
          '• `/ping` — Check bot responsiveness, Gateway latency, and REST roundtrip time.\n• `/help` — Display this command overview.',
      },
      {
        name: '📚 Academic Resource Hub',
        value:
          '• `/subjects` — Browse active Semester 1 subjects (BDA, LANA, ATA, FSP).\n• `/resources` — Browse study materials with optional subject and category filters.\n• `/search` — Search resource titles and descriptions by keyword.',
      },
      {
        name: '📅 Academic Schedules & Notifications',
        value:
          '• `/classes` — View upcoming lectures, tutorials, and practicals.\n• `/tests` — View upcoming quizzes, exams, and assignment deadlines.\n• `/schedule` — Unified academic agenda for the coming week.\n• `/reminders` — Manage personal direct message (DM) alert settings.',
      },
      {
        name: '🛡️ Staff Commands',
        value:
          '• `/class-add` — Schedule a new class or recurring lecture series (Staff only).\n• `/test-add` — Schedule a quiz, exam, or deadline (Staff only).\n• `/schedule-remove` — Cancel an event series or occurrence (Staff only).\n• `/classes-clear` — Bulk clear upcoming class entries within a date range (Staff only).\n• `/membership-campaign` — Manage 7-day membership verification campaign (Staff only).\n• `/schedule-status` — Inspect background reminder queue metrics (Staff only).\n• `/resource-add` — Add a new study resource (Staff only).\n• `/resource-remove` — Deactivate a resource by ID (Staff only).',
      },
    )
    .setFooter({
      text: 'BS IITJ Unofficial • Academic Hub & Timetable Assistant',
    })
    .setTimestamp();

  await interaction.reply({
    embeds: [embed],
    flags: MessageFlags.Ephemeral,
  });
};

export const helpCommand: Command = {
  data: helpDefinition,
  execute: handleHelp,
};
