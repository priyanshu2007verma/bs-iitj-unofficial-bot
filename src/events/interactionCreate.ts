import { Client, Events, Interaction } from 'discord.js';
import { commandMap } from '../commands/index.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { logger } from '../shared/logger.js';

export function registerInteractionCreateEvent(client: Client): void {
  client.on(Events.InteractionCreate, async (interaction: Interaction) => {
    // 1. Handle StringSelectMenu interactions (e.g. subject selection in /subjects)
    if (interaction.isStringSelectMenu()) {
      try {
        if (interaction.customId === 'select_subject_resources' && interaction.guildId) {
          const selectedSubject = interaction.values[0];
          if (selectedSubject) {
            const academicService = new AcademicService();
            const result = await academicService.searchResources({
              guildId: interaction.guildId,
              subjectCode: selectedSubject,
              page: 1,
              limit: 5,
            });

            const view = academicService.renderResourcesPage(
              result,
              `📚 Resources for ${selectedSubject}`,
              { subject: selectedSubject },
            );

            await interaction.reply({
              embeds: [view.embed],
              components: view.components,
              ephemeral: true,
            });
          }
        }
      } catch (selectError) {
        logger.error('Error handling select menu interaction', selectError);
      }
      return;
    }

    // 2. Handle Button interactions
    if (interaction.isButton()) {
      try {
        if (interaction.customId.startsWith('page_')) {
          await interaction.reply({
            content:
              'To navigate between pages, please rerun `/resources` or `/search` specifying the `page` option.',
            ephemeral: true,
          });
        }
      } catch (btnError) {
        logger.error('Error handling button interaction', btnError);
      }
      return;
    }

    // 3. Handle Slash Commands
    if (!interaction.isChatInputCommand()) {
      return;
    }

    const command = commandMap.get(interaction.commandName);

    if (!command) {
      logger.warn(`No command matching "${interaction.commandName}" was found.`, {
        commandName: interaction.commandName,
        userId: interaction.user.id,
      });
      await interaction.reply({
        content: `Unknown command: \`/${interaction.commandName}\``,
        ephemeral: true,
      });
      return;
    }

    try {
      logger.debug(`Executing command "/${interaction.commandName}"`, {
        commandName: interaction.commandName,
        userId: interaction.user.id,
        guildId: interaction.guildId ?? 'DM',
      });

      await command.execute(interaction);
    } catch (error) {
      logger.error(`Error executing command "/${interaction.commandName}"`, error);

      const errorMessage =
        error instanceof Error
          ? error.message
          : 'There was an error while executing this command. Please try again.';
      try {
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content: errorMessage, ephemeral: true });
        } else {
          await interaction.reply({ content: errorMessage, ephemeral: true });
        }
      } catch (replyError) {
        logger.error('Failed to send error response to interaction', replyError);
      }
    }
  });
}
