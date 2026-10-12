import {
  ActionRowBuilder,
  Client,
  Events,
  Interaction,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { commandMap } from '../commands/index.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { parseDashboardCustomId } from '../academic/types.js';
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
    // 1. Handle StringSelectMenu interactions (e.g. subject selection in /subjects or dashboard)
    if (interaction.isStringSelectMenu()) {
      try {
        if (!interaction.guildId) {
          await interaction.reply({
            content: 'Resource Hub interactions are only available inside a server.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        // Check for dashboard custom ID (rhub:*)
        const state = parseDashboardCustomId(interaction.customId);
        if (state) {
          // Verify user permission if dashboard is session-locked
          if (state.userId && state.userId !== interaction.user.id) {
            await interaction.reply({
              content:
                'This dashboard was opened by another user. Run `/resources` to open your own interactive dashboard.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const selectedValue = interaction.values[0];
          const newSubject = selectedValue === 'ALL' || !selectedValue ? undefined : selectedValue;

          // Acknowledge update immediately
          await interaction.deferUpdate();

          const academicService = new AcademicService();
          const [result, subjects] = await Promise.all([
            academicService.searchResources({
              guildId: interaction.guildId,
              subjectCode: newSubject,
              category: state.category,
              page: 1,
              limit: 5,
            }),
            academicService.listSubjects(interaction.guildId, 1),
          ]);

          const view = academicService.renderDashboardPage(result, subjects, {
            subject: newSubject,
            category: state.category,
            page: 1,
            userId: state.userId,
          });

          await interaction.editReply({
            embeds: [view.embed],
            components: view.components,
          });
          return;
        }

        // Backward-compatible fallback for legacy select_subject_resources
        if (interaction.customId === 'select_subject_resources') {
          const selectedSubject = interaction.values[0];
          if (selectedSubject) {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            const academicService = new AcademicService();
            const [result, subjects] = await Promise.all([
              academicService.searchResources({
                guildId: interaction.guildId,
                subjectCode: selectedSubject,
                page: 1,
                limit: 5,
              }),
              academicService.listSubjects(interaction.guildId, 1),
            ]);

            const view = academicService.renderDashboardPage(result, subjects, {
              subject: selectedSubject,
              page: 1,
              userId: interaction.user.id,
            });

            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
          }
          return;
        }
      } catch (selectError) {
        logger.error('Error handling select menu interaction', selectError);
        await sendSafeInteractionError(interaction, selectError);
      }
      return;
    }

    // 2. Handle Modal Submissions (e.g. Search Modal)
    if (interaction.isModalSubmit()) {
      try {
        if (!interaction.guildId) {
          await interaction.reply({
            content: 'Modal interactions are only available inside a server.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        if (interaction.customId.startsWith('rhub_modal_search:')) {
          const query = interaction.fields.getTextInputValue('search_query').trim();
          const parts = interaction.customId.split(':');
          const subjFilter = parts[1] && parts[1] !== '_' ? parts[1] : undefined;
          const catFilter = parts[2] && parts[2] !== '_' ? parts[2] : undefined;
          const ownerId = parts[3] && parts[3] !== '_' ? parts[3] : undefined;

          if (ownerId && ownerId !== interaction.user.id) {
            await interaction.reply({
              content:
                'This search was initiated by another user. Use `/search` or `/resources` for your own queries.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // Acknowledge: if opened from ephemeral session or dashboard message, deferReply/deferUpdate accordingly
          try {
            await interaction.deferUpdate();
          } catch {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          }

          const academicService = new AcademicService();
          const [result, subjects] = await Promise.all([
            academicService.searchResources({
              guildId: interaction.guildId,
              query: query.length > 0 ? query : undefined,
              subjectCode: subjFilter,
              category: catFilter,
              page: 1,
              limit: 5,
            }),
            academicService.listSubjects(interaction.guildId, 1),
          ]);

          const view = academicService.renderDashboardPage(result, subjects, {
            subject: subjFilter,
            category: catFilter,
            page: 1,
            userId: ownerId ?? interaction.user.id,
            query: query.length > 0 ? query : undefined,
          });

          await interaction.editReply({
            embeds: [view.embed],
            components: view.components,
          });
          return;
        }
      } catch (modalError) {
        logger.error('Error handling modal submit interaction', modalError);
        await sendSafeInteractionError(interaction, modalError);
      }
      return;
    }

    // 3. Handle Button interactions
    if (interaction.isButton()) {
      try {
        if (!interaction.guildId) {
          await interaction.reply({
            content: 'Resource Hub buttons are only available inside a server.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        const state = parseDashboardCustomId(interaction.customId);
        if (state) {
          // Check user lock
          if (state.userId && state.userId !== interaction.user.id) {
            await interaction.reply({
              content:
                'This dashboard was opened by another user. Run `/resources` to open your own interactive dashboard.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const academicService = new AcademicService();

          // Permanent Panel Entry Actions (launches private ephemeral session without touching permanent shared message)
          if (state.action === 'panel_search') {
            const modal = new ModalBuilder()
              .setCustomId(`rhub_modal_search:_:${state.category ?? '_'}:${interaction.user.id}`)
              .setTitle('Search Academic Resources');

            const queryInput = new TextInputBuilder()
              .setCustomId('search_query')
              .setLabel('Keywords (Title or Description)')
              .setPlaceholder('e.g. Linear Algebra, Lecture 3, Quiz, Midterm')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(100)
              .setRequired(true);

            modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(queryInput));
            await interaction.showModal(modal);
            return;
          }

          if (state.action === 'panel_sub' || state.action === 'panel_all') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            const targetSub = state.action === 'panel_all' ? undefined : state.subject;
            const [result, subjects] = await Promise.all([
              academicService.searchResources({
                guildId: interaction.guildId,
                subjectCode: targetSub,
                page: 1,
                limit: 5,
              }),
              academicService.listSubjects(interaction.guildId, 1),
            ]);

            const view = academicService.renderDashboardPage(result, subjects, {
              subject: targetSub,
              page: 1,
              userId: interaction.user.id,
            });

            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          // Action: search -> show modal (cannot defer before showModal!)
          if (state.action === 'search') {
            const modal = new ModalBuilder()
              .setCustomId(
                `rhub_modal_search:${state.subject ?? '_'}:${state.category ?? '_'}:${state.userId ?? '_'}`,
              )
              .setTitle('Search Academic Resources');

            const queryInput = new TextInputBuilder()
              .setCustomId('search_query')
              .setLabel('Keywords (Title or Description)')
              .setPlaceholder('e.g. Linear Algebra, Lecture 3, Quiz, Midterm')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(100)
              .setRequired(true);

            modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(queryInput));
            await interaction.showModal(modal);
            return;
          }

          // Action: home -> return to student's private home view (renderPermanentHomePanel rendered privately)
          if (state.action === 'home') {
            await interaction.deferUpdate();
            const view = academicService.renderPermanentHomePanel();
            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          // Action: view_subs -> Show subjects overview
          if (state.action === 'view_subs') {
            await interaction.deferUpdate();
            const subjects = await academicService.listSubjects(interaction.guildId, 1);
            const view = academicService.renderSubjectsView(subjects, state.userId);
            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          // Action: nav, cat, reset
          await interaction.deferUpdate();

          const targetSub = state.action === 'reset' ? undefined : state.subject;
          const targetCat = state.action === 'reset' ? undefined : state.category;
          const targetPage = state.action === 'reset' ? 1 : state.page;

          const [result, subjects] = await Promise.all([
            academicService.searchResources({
              guildId: interaction.guildId,
              subjectCode: targetSub,
              category: targetCat,
              page: targetPage,
              limit: 5,
            }),
            academicService.listSubjects(interaction.guildId, 1),
          ]);

          const view = academicService.renderDashboardPage(result, subjects, {
            subject: targetSub,
            category: targetCat,
            page: targetPage,
            userId: state.userId,
          });

          await interaction.editReply({
            embeds: [view.embed],
            components: view.components,
          });
          return;
        }

        // Backward compatibility for old page_ buttons
        if (interaction.customId.startsWith('page_')) {
          await interaction.reply({
            content:
              'Please click the new navigation buttons or rerun `/resources` to use the interactive dashboard.',
            flags: MessageFlags.Ephemeral,
          });
          return;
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
