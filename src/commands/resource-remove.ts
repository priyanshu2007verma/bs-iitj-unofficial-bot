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

export const resourceRemoveDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-remove')
  .setDescription('Deactivate a resource from the Academic Resource Hub (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('resource_id')
      .setDescription('The ID of the resource to deactivate (found in search/list results)')
      .setRequired(true),
  );

export const handleResourceRemove: CommandHandler = async (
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

  const resourceId = interaction.options.getString('resource_id', true);
  const academicService = new AcademicService();

  const deactivated = await academicService.deactivateResource(interaction.guildId, resourceId);

  const embed = new EmbedBuilder()
    .setTitle('🗑️ Resource Deactivated')
    .setColor(0xed4245)
    .setDescription(
      `Resource **"${deactivated.title}"** (ID: \`${deactivated.id}\`) has been deactivated. It will no longer appear in student searches.`,
    )
    .setFooter({ text: `Deactivated by ${interaction.user.tag}` })
    .setTimestamp();

  await interaction.editReply({
    embeds: [embed],
  });
};

export const resourceRemoveCommand: Command = {
  data: resourceRemoveDefinition,
  execute: handleResourceRemove,
};
