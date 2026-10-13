import { ChatInputCommandInteraction, MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';

export const resourcesDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resources')
  .setDescription('Browse published study resources in the Academic Resource Hub')
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Filter by subject code (e.g. BDA, LANA, ATA, FSP)')
      .addChoices(
        { name: 'BDA', value: 'BDA' },
        { name: 'LANA', value: 'LANA' },
        { name: 'ATA', value: 'ATA' },
        { name: 'FSP', value: 'FSP' },
      )
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('category')
      .setDescription('Filter by resource category')
      .addChoices(
        { name: 'Notes', value: 'Notes' },
        { name: 'Slides', value: 'Slides' },
        { name: 'Assignments', value: 'Assignments' },
        { name: 'Books', value: 'Books' },
        { name: 'PYQs', value: 'PYQs' },
        { name: 'Practicals', value: 'Practicals' },
        { name: 'Videos', value: 'Videos' },
      )
      .setRequired(false),
  )
  .addIntegerOption((opt) =>
    opt.setName('page').setDescription('Page number').setMinValue(1).setRequired(false),
  );

export const handleResources: CommandHandler = async (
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

  const subjectCode = interaction.options.getString('subject') ?? undefined;
  const category = interaction.options.getString('category') ?? undefined;
  const page = interaction.options.getInteger('page') ?? 1;

  const academicService = new AcademicService();
  const [result, subjects] = await Promise.all([
    academicService.searchResources({
      guildId: interaction.guildId,
      subjectCode,
      category,
      page,
      limit: 5,
    }),
    academicService.listSubjects(interaction.guildId, 1),
  ]);

  const view = academicService.renderDashboardPage(result, subjects, {
    subject: subjectCode,
    category,
    page,
    userId: interaction.user?.id,
  });

  await interaction.editReply({
    embeds: [view.embed],
    components: view.components,
  });
};

export const resourcesCommand: Command = {
  data: resourcesDefinition,
  execute: handleResources,
};
