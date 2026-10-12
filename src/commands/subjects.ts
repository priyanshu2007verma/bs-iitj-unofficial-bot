import { ChatInputCommandInteraction, MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';

export const subjectsDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('subjects')
  .setDescription('List active Semester 1 subjects in the Academic Resource Hub')
  .addIntegerOption((opt) =>
    opt
      .setName('semester')
      .setDescription('Filter by semester (defaults to Semester 1)')
      .setMinValue(1)
      .setMaxValue(12)
      .setRequired(false),
  );

export const handleSubjects: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Acknowledge promptly within Discord's 3-second deadline before database queries
  await interaction.deferReply();

  const semester = interaction.options.getInteger('semester') ?? 1;
  const academicService = new AcademicService();

  const subjects = await academicService.listSubjects(interaction.guildId, semester);
  const view = academicService.renderSubjectsView(subjects, interaction.user?.id);

  await interaction.editReply({
    embeds: [view.embed],
    components: view.components,
  });
};

export const subjectsCommand: Command = {
  data: subjectsDefinition,
  execute: handleSubjects,
};
