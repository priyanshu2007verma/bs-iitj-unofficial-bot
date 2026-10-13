import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { checkStaffAuthorization } from '../shared/permissions.js';

export const resourceAddDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-add')
  .setDescription('Add a new study resource to the catalog (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('title')
      .setDescription('Resource title (e.g. "Week 1 Lecture Slides")')
      .setMinLength(3)
      .setMaxLength(150)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('url')
      .setDescription('Resource URL (Google Drive, Docs, or HTTP/HTTPS link)')
      .setMaxLength(2048)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Subject code')
      .addChoices(
        { name: 'BDA', value: 'BDA' },
        { name: 'LANA', value: 'LANA' },
        { name: 'ATA', value: 'ATA' },
        { name: 'FSP', value: 'FSP' },
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('category')
      .setDescription(
        'Category label (e.g. Notes, Slides, Assignment, Video, Code, Practice, Other)',
      )
      .setMinLength(2)
      .setMaxLength(50)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('description')
      .setDescription('Optional description or additional details')
      .setMaxLength(1000)
      .setRequired(false),
  );

export const handleResourceAdd: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Centralized staff authorization check before deferring
  checkStaffAuthorization(interaction);

  // Acknowledge promptly as ephemeral response before database operations
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const title = interaction.options.getString('title', true);
  const url = interaction.options.getString('url', true);
  const subject = interaction.options.getString('subject', true);
  const category = interaction.options.getString('category', true);
  const description = interaction.options.getString('description') ?? null;

  const academicService = new AcademicService();

  const created = await academicService.addResource({
    guildId: interaction.guildId,
    subjectCodeOrId: subject,
    title,
    url,
    category,
    description,
    contributorId: interaction.user.id,
    isStaffVerified: true,
  });

  const embed = new EmbedBuilder()
    .setTitle('✅ Resource Added Successfully')
    .setColor(0x00ae86)
    .addFields(
      { name: 'Title', value: created.title, inline: false },
      { name: 'Subject', value: subject.toUpperCase(), inline: true },
      { name: 'Category', value: created.category, inline: true },
      { name: 'URL', value: `[🔗 Open Link](${created.url})`, inline: true },
      { name: 'Resource ID', value: `\`${created.id}\``, inline: false },
    )
    .setFooter({ text: `Added by ${interaction.user.tag}` })
    .setTimestamp();

  if (description) {
    embed.addFields({ name: 'Description', value: description });
  }

  await interaction.editReply({
    embeds: [embed],
  });
};

export const resourceAddCommand: Command = {
  data: resourceAddDefinition,
  execute: handleResourceAdd,
};
