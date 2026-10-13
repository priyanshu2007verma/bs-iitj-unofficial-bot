import { ChatInputCommandInteraction, MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';

export const searchDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('search')
  .setDescription('Search study resources by keyword in title and description')
  .addStringOption((opt) =>
    opt
      .setName('query')
      .setDescription('Keyword to search for (e.g. "linear algebra", "lecture 3", "practice")')
      .setMaxLength(100)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Filter by subject code')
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
      .setDescription('Filter by category')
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

export const handleSearch: CommandHandler = async (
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

  const query = interaction.options.getString('query', true);
  const subjectCode = interaction.options.getString('subject') ?? undefined;
  const category = interaction.options.getString('category') ?? undefined;
  const page = interaction.options.getInteger('page') ?? 1;

  const academicService = new AcademicService();
  const result = await academicService.searchResources({
    guildId: interaction.guildId,
    query,
    subjectCode,
    category,
    page,
    limit: 5,
  });

  const view = academicService.renderResourcesPage(
    result,
    '🔍 Search Results — Academic Resource Hub',
    { query, subject: subjectCode, category, userId: interaction.user?.id },
  );

  await interaction.editReply({
    embeds: [view.embed],
    components: view.components,
  });
};

export const searchCommand: Command = {
  data: searchDefinition,
  execute: handleSearch,
};
