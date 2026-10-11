import { Client, Events, Interaction, MessageFlags } from 'discord.js';
import { commandMap } from '../commands/index.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { logger } from '../shared/logger.js';

/**
 * Checks whether an error is a Discord interaction expiration or already-acknowledged error.
 * Code 10062: Unknown interaction (expired after 3s deadline)
 * Code 40060: Interaction has already been acknowledged
 */
export function isDiscordInteractionTimeoutError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const err = error as { code?: number | string; message?: string };
    if (err.code === 10062 || err.code === '10062') return true;
    if (err.code === 40060 || err.code === '40060') return true;
    if (typeof err.message === 'string' && /Unknown interaction/i.test(err.message)) return true;
  }
  return false;
}

/**
 * Safely sends an error message back to the interaction user according to lifecycle state.
 * Never attempts reply() on already-deferred interactions, and prevents secondary errors on expired tokens.
 */
export async function sendSafeInteractionError(
  interaction: Interaction,
  error: unknown,
): Promise<void> {
  // If the interaction itself has expired/timed out, sending an error response to Discord is impossible
  if (isDiscordInteractionTimeoutError(error)) {
    logger.warn('Interaction token expired or unknown; cannot send error response.', {
      interactionId: interaction.id,
    });
    return;
  }

  if (!interaction.isRepliable()) {
    return;
  }

  const errorMessage =
    error instanceof Error
      ? error.message
      : 'There was an error while executing this command. Please try again.';

  try {
    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply({ content: errorMessage });
    } else if (interaction.replied) {
      await interaction.followUp({ content: errorMessage, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content: errorMessage, flags: MessageFlags.Ephemeral });
    }
  } catch (replyError) {
    if (isDiscordInteractionTimeoutError(replyError)) {
      logger.warn('Interaction expired while attempting to deliver error response.', {
        interactionId: interaction.id,
      });
    } else {
      logger.error('Failed to send error response to interaction', replyError);
    }
  }
}

export function registerInteractionCreateEvent(client: Client): void {
  client.on(Events.InteractionCreate, async (interaction: Interaction) => {
    // 1. Handle StringSelectMenu interactions (e.g. subject selection in /subjects)
    if (interaction.isStringSelectMenu()) {
      try {
        if (interaction.customId === 'select_subject_resources' && interaction.guildId) {
          const selectedSubject = interaction.values[0];
          if (selectedSubject) {
            // Prompt acknowledgement before performing database queries
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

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

            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
          }
        }
      } catch (selectError) {
        logger.error('Error handling select menu interaction', selectError);
        await sendSafeInteractionError(interaction, selectError);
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
            flags: MessageFlags.Ephemeral,
          });
        }
      } catch (btnError) {
        logger.error('Error handling button interaction', btnError);
        await sendSafeInteractionError(interaction, btnError);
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
        flags: MessageFlags.Ephemeral,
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
      await sendSafeInteractionError(interaction, error);
    }
  });
}
