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
import { ResourceSubmissionRepository } from '../academic/repositories/resource-submission.repository.js';
import { parseDashboardCustomId } from '../academic/types.js';
import { parseStudentDashboardCustomId } from '../dashboard/types.js';
import { StudentDashboardService } from '../dashboard/services/student-dashboard.service.js';
import { LEADERBOARD_REFRESH_BUTTON_ID, LeaderboardPanelService } from '../economy/index.js';
import {
  parseMembershipVerificationCustomId,
  parseCampaignLaunchCustomId,
  parseFounderOverrideCustomId,
  getActiveMembershipCampaignService,
  MembershipCampaignRepository,
  MembershipCampaignService,
} from '../membership-campaign/index.js';
import { GamesService, getActiveGamesService } from '../games/index.js';
import { ProxyService } from '../proxy/index.js';
import { LearningService } from '../learning/index.js';
import { SocialsService } from '../socials/index.js';
import { ProjectsService } from '../projects/index.js';
import {
  CIPHER_MODAL_ID,
  handleCipherButtonInteraction,
  handleCipherModalSubmit,
} from '../commands/cipher.js';
import {
  enforceRuntimeCommandRule,
  handleDashMsgButtonInteraction,
  handleDashSelMenuInteraction,
} from '../dashboard-web/interaction-guards.js';
import { TempVoiceService } from '../temp-voice/index.js';
import { TicketService } from '../tickets/index.js';
import { getActiveMusicService } from '../music/index.js';
import { handleNukeConfirmButton } from '../commands/moderation/index.js';
import { getPool } from '../database/pool.js';
import { logger } from '../shared/logger.js';

/**
 * Checks whether an error is a Discord interaction expiration or already-acknowledged error.
 * Code 10062: Unknown interaction (expired after 3s deadline)
 * Code 40060: Interaction has already been acknowledged
 */
export function isDiscordInteractionTimeoutError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const err = error as {
      code?: number | string;
      message?: string;
      rawError?: { code?: number | string; message?: string };
    };
    if (err.code === 10062 || err.code === '10062') return true;
    if (err.code === 40060 || err.code === '40060') return true;
    if (err.rawError?.code === 10062 || err.rawError?.code === '10062') return true;
    if (err.rawError?.code === 40060 || err.rawError?.code === '40060') return true;
    if (
      typeof err.message === 'string' &&
      /Unknown interaction|already been acknowledged/i.test(err.message)
    )
      return true;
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

  if (typeof interaction.isRepliable !== 'function' || !interaction.isRepliable()) {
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
    // 0. Handle UserSelectMenu interactions (e.g. Temp Voice permit/kick)
    if (interaction.isUserSelectMenu()) {
      try {
        if (!interaction.guildId) {
          await interaction.reply({
            content: 'User select interactions are only available inside a server.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (interaction.customId.startsWith('tempvc:select:')) {
          await new TempVoiceService().handleUserSelectMenu(interaction);
          return;
        }
        if (interaction.customId.startsWith('ticket:select:')) {
          await new TicketService().handleUserSelectMenu(interaction);
          return;
        }
      } catch (selectError) {
        if (isDiscordInteractionTimeoutError(selectError)) {
          logger.warn('User select menu interaction expired or unknown token', {
            interactionId: interaction.id,
            customId: interaction.customId,
            userId: interaction.user.id,
          });
          return;
        }
        logger.error('Error handling user select menu interaction', selectError);
        await sendSafeInteractionError(interaction, selectError);
      }
      return;
    }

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

        // Handle Dashboard Custom Message Select Menus (dashsel:*)
        if (interaction.customId.startsWith('dashsel:')) {
          await handleDashSelMenuInteraction(interaction);
          return;
        }

        // Handle Ticket Panel Select Menus (ticket:open_select:*)
        if (interaction.customId.startsWith('ticket:open_select:')) {
          await new TicketService().handleStringSelectMenu(interaction);
          return;
        }

        // Handle Temp Voice String Select Menus (tempvc:select:bitrate:*)
        if (interaction.customId.startsWith('tempvc:select:')) {
          await new TempVoiceService().handleStringSelectMenu(interaction);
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
          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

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

        // Check for Student Dashboard custom ID (sdash:*)
        const sDashState = parseStudentDashboardCustomId(interaction.customId);
        if (sDashState) {
          if (sDashState.userId && sDashState.userId !== interaction.user.id) {
            await interaction.reply({
              content:
                'This dashboard was opened by another user. Run `/my-dashboard` to open your own private session.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const targetTab = (interaction.values[0] ||
            'home') as import('../dashboard/types.js').StudentDashboardTab;
          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

          const dashboardService = StudentDashboardService.createDefault();
          const displayName =
            interaction.guild?.members.me?.displayName ||
            (interaction.member && 'displayName' in interaction.member
              ? (interaction.member as { displayName: string }).displayName
              : interaction.user.globalName || interaction.user.username);
          const avatarUrl = interaction.user.displayAvatarURL();

          if (targetTab === 'resources') {
            const academicService = new AcademicService();
            const subjectCounts = await academicService
              .getSubjectResourceCounts(interaction.guildId)
              .catch(() => undefined);
            const view = academicService.renderPermanentHomePanel(
              subjectCounts,
              interaction.user.id,
            );
            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          let view;
          if (targetTab === 'schedule') {
            view = await dashboardService.renderScheduleView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
            });
          } else if (targetTab === 'tests') {
            view = await dashboardService.renderTestsView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
            });
          } else if (targetTab === 'announcements') {
            view = await dashboardService.renderAnnouncementsView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
            });
          } else if (targetTab === 'activity') {
            view = await dashboardService.renderMyActivityView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
              page: 1,
            });
          } else {
            view = await dashboardService.renderHomeView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
              displayName,
              avatarUrl,
            });
          }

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
            if (!interaction.deferred && !interaction.replied) {
              await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            }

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
        if (isDiscordInteractionTimeoutError(selectError)) {
          logger.warn('Select menu interaction expired or unknown token', {
            interactionId: interaction.id,
            customId: interaction.customId,
            userId: interaction.user.id,
          });
          return;
        }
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

        if (interaction.customId === CIPHER_MODAL_ID) {
          await handleCipherModalSubmit(interaction);
          return;
        }

        if (interaction.customId.startsWith('tempvc:modal:')) {
          await new TempVoiceService().handleModalSubmit(interaction);
          return;
        }

        if (interaction.customId.startsWith('ticket:modal:')) {
          await new TicketService().handleModalSubmit(interaction);
          return;
        }

        if (interaction.customId.startsWith('socials:modal:')) {
          await new SocialsService().handleModalSubmit(interaction);
          return;
        }

        if (interaction.customId.startsWith('projects:modal:')) {
          await new ProjectsService().handleModalSubmit(interaction);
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
          if (!interaction.deferred && !interaction.replied) {
            try {
              await interaction.deferUpdate();
            } catch (err) {
              if (isDiscordInteractionTimeoutError(err)) throw err;
              await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            }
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
        if (isDiscordInteractionTimeoutError(modalError)) {
          logger.warn('Modal submit interaction expired or unknown token', {
            interactionId: interaction.id,
            customId: interaction.customId,
            userId: interaction.user.id,
          });
          return;
        }
        logger.error('Error handling modal submit interaction', modalError);
        await sendSafeInteractionError(interaction, modalError);
      }
      return;
    }

    // 3. Handle Button interactions
    if (interaction.isButton()) {
      try {
        // 3a. Handle persistent 7-Day Membership Verification Campaign DM & Guild buttons
        const mvState = parseMembershipVerificationCustomId(interaction.customId);
        if (mvState) {
          let campaignService = getActiveMembershipCampaignService();
          if (!campaignService) {
            const pool = getPool();
            const repo = new MembershipCampaignRepository(pool);
            campaignService = new MembershipCampaignService(pool, repo);
          }
          await campaignService.handleButtonInteraction(interaction, mvState, client);
          return;
        }

        // 3b. Handle persistent 7-Day Membership Campaign Launch Confirmation buttons
        const launchState = parseCampaignLaunchCustomId(interaction.customId);
        if (launchState) {
          let campaignService = getActiveMembershipCampaignService();
          if (!campaignService) {
            const pool = getPool();
            const repo = new MembershipCampaignRepository(pool);
            campaignService = new MembershipCampaignService(pool, repo);
          }
          await campaignService.handleLaunchConfirmationInteraction(
            interaction,
            launchState,
            client,
          );
          return;
        }

        // 3c. Handle persistent Founder Verification Override buttons
        const founderState = parseFounderOverrideCustomId(interaction.customId);
        if (founderState) {
          let campaignService = getActiveMembershipCampaignService();
          if (!campaignService) {
            const pool = getPool();
            const repo = new MembershipCampaignRepository(pool);
            campaignService = new MembershipCampaignService(pool, repo);
          }
          await campaignService.handleFounderOverrideButtonInteraction(
            interaction,
            founderState,
            client,
          );
          return;
        }

        if (!interaction.guildId) {
          await interaction.reply({
            content: 'Resource Hub buttons are only available inside a server.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        // Handle persistent Bucks Leaderboard refresh button
        if (interaction.customId === LEADERBOARD_REFRESH_BUTTON_ID) {
          const leaderboardService = new LeaderboardPanelService();
          await leaderboardService.handleRefreshButton(interaction);
          return;
        }

        // Handle Games System interactive buttons (game:*)
        if (interaction.customId.startsWith('game:')) {
          const gamesService = getActiveGamesService() ?? new GamesService();
          await gamesService.handleButtonInteraction(interaction);
          return;
        }

        // Handle Appeal-Based Proxy System interactive buttons (proxy:*)
        if (interaction.customId.startsWith('proxy:')) {
          await new ProxyService().handleButtonInteraction(interaction);
          return;
        }

        // Handle Video Learning Module buttons (learn:*)
        if (interaction.customId.startsWith('learn:')) {
          await new LearningService().handleButtonInteraction(interaction);
          return;
        }

        // Handle GitHub & LinkedIn Directory Panel buttons (socials:*)
        if (interaction.customId.startsWith('socials:')) {
          await new SocialsService().handleButtonInteraction(interaction);
          return;
        }

        // Handle Project Showcase buttons (projects:*)
        if (interaction.customId.startsWith('projects:')) {
          await new ProjectsService().handleButtonInteraction(interaction);
          return;
        }

        // Handle Role-Gated Secret Cipher buttons (cipher:*)
        if (interaction.customId.startsWith('cipher:')) {
          await handleCipherButtonInteraction(interaction);
          return;
        }

        // Handle Dashboard Custom Message buttons (dashmsg:*)
        if (interaction.customId.startsWith('dashmsg:')) {
          await handleDashMsgButtonInteraction(interaction);
          return;
        }

        // Handle Temp Voice Panel buttons (tempvc:*)
        if (interaction.customId.startsWith('tempvc:')) {
          await new TempVoiceService().handleButtonInteraction(interaction);
          return;
        }

        // Handle Ticket Panel & In-Ticket buttons (ticket:*)
        if (interaction.customId.startsWith('ticket:')) {
          await new TicketService().handleButtonInteraction(interaction);
          return;
        }

        // Handle Music Player control buttons (music:*)
        if (interaction.customId.startsWith('music:')) {
          const musicService = getActiveMusicService();
          if (musicService) {
            await musicService.handleButtonInteraction(interaction);
          }
          return;
        }

        // Handle /nuke confirmation button
        if (interaction.customId.startsWith('mod:nuke_confirm:')) {
          await handleNukeConfirmButton(interaction);
          return;
        }

        // 3a. Handle Student Dashboard button interactions (sdash:*)
        const sDashState = parseStudentDashboardCustomId(interaction.customId);
        if (sDashState) {
          if (sDashState.userId && sDashState.userId !== interaction.user.id) {
            await interaction.reply({
              content:
                'This dashboard was opened by another user. Run `/my-dashboard` to open your own private session.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

          const dashboardService = StudentDashboardService.createDefault();
          const displayName =
            interaction.guild?.members.me?.displayName ||
            (interaction.member && 'displayName' in interaction.member
              ? (interaction.member as { displayName: string }).displayName
              : interaction.user.globalName || interaction.user.username);
          const avatarUrl = interaction.user.displayAvatarURL();

          let view;
          if (sDashState.tab === 'schedule') {
            view = await dashboardService.renderScheduleView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
            });
          } else if (sDashState.tab === 'tests') {
            view = await dashboardService.renderTestsView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
            });
          } else if (sDashState.tab === 'announcements') {
            view = await dashboardService.renderAnnouncementsView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
            });
          } else if (sDashState.tab === 'activity') {
            view = await dashboardService.renderMyActivityView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
              page: sDashState.page || 1,
            });
          } else if (sDashState.tab === 'resources') {
            const academicService = new AcademicService();
            const subjectCounts = await academicService
              .getSubjectResourceCounts(interaction.guildId)
              .catch(() => undefined);
            const rHubView = academicService.renderPermanentHomePanel(
              subjectCounts,
              interaction.user.id,
            );
            await interaction.editReply({
              embeds: [rHubView.embed],
              components: rHubView.components,
            });
            return;
          } else {
            view = await dashboardService.renderHomeView({
              guildId: interaction.guildId,
              userId: interaction.user.id,
              displayName,
              avatarUrl,
            });
          }

          await interaction.editReply({
            embeds: [view.embed],
            components: view.components,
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

          // Action: panel_sub or sub_landing -> open dedicated Course Landing Page
          if (state.action === 'panel_sub' || state.action === 'sub_landing') {
            const isFromPanel = state.action === 'panel_sub';
            if (!interaction.deferred && !interaction.replied) {
              if (isFromPanel) {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
              } else {
                await interaction.deferUpdate();
              }
            }

            const subjectCode = state.subject ?? 'BDA';
            const subject = await academicService.getSubjectByCodeOrId(
              interaction.guildId,
              subjectCode,
            );

            if (!subject) {
              await interaction.editReply({
                content: `❌ Subject "${subjectCode}" was not found in this server.`,
              });
              return;
            }

            const categoryCounts = await academicService
              .getSubjectCategoryResourceCounts(interaction.guildId, subject.id)
              .catch(() => undefined);

            const view = academicService.renderSubjectLandingPage(
              subject,
              categoryCounts,
              interaction.user.id,
            );
            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          if (state.action === 'panel_all') {
            if (!interaction.deferred && !interaction.replied) {
              await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            }

            const [result, subjects] = await Promise.all([
              academicService.searchResources({
                guildId: interaction.guildId,
                subjectCode: undefined,
                page: 1,
                limit: 5,
              }),
              academicService.listSubjects(interaction.guildId, 1),
            ]);

            const view = academicService.renderDashboardPage(result, subjects, {
              subject: undefined,
              page: 1,
              userId: interaction.user.id,
            });

            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          // Action: my_sub -> View student's own submissions
          if (state.action === 'my_sub') {
            if (!interaction.deferred && !interaction.replied) {
              try {
                await interaction.deferUpdate();
              } catch (err) {
                if (isDiscordInteractionTimeoutError(err)) throw err;
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
              }
            }

            const page = state.page || 1;
            const limit = 5;
            const offset = (page - 1) * limit;

            const { items, total } = await academicService.listUserSubmissions(
              interaction.guildId,
              interaction.user.id,
              limit,
              offset,
            );

            const totalPages = Math.ceil(total / limit) || 1;
            const view = academicService.renderMySubmissionsPage(
              items,
              page,
              totalPages,
              total,
              interaction.user.id,
            );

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
            if (!interaction.deferred && !interaction.replied) {
              await interaction.deferUpdate();
            }
            const subjectCounts = await academicService
              .getSubjectResourceCounts(interaction.guildId)
              .catch(() => undefined);
            const view = academicService.renderPermanentHomePanel(
              subjectCounts,
              interaction.user.id,
            );
            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          // Action: view_subs -> Show subjects overview
          if (state.action === 'view_subs') {
            if (!interaction.deferred && !interaction.replied) {
              await interaction.deferUpdate();
            }
            const subjects = await academicService.listSubjects(interaction.guildId, 1);
            const view = academicService.renderSubjectsView(subjects, state.userId);
            await interaction.editReply({
              embeds: [view.embed],
              components: view.components,
            });
            return;
          }

          // Action: nav, cat, reset
          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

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

        // Announcement Confirmation & Cancellation Actions
        if (
          interaction.customId.startsWith('ann_confirm:') ||
          interaction.customId.startsWith('ann_cancel:')
        ) {
          const parts = interaction.customId.split(':');
          const action = parts[0]; // 'ann_confirm' or 'ann_cancel'
          const announcementId = parts[1];
          const creatorStaffId = parts[2];

          if (!interaction.guildId || !announcementId) {
            await interaction.reply({
              content: '❌ Invalid announcement interaction context.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // 1. Enforce creator matching: only the staff member who prepared the draft can confirm/cancel
          if (!creatorStaffId || creatorStaffId !== interaction.user.id) {
            await interaction.reply({
              content:
                '❌ You cannot confirm or cancel this announcement. Only the staff member who composed this draft can submit it.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // 2. Centralized staff authorization check for current interaction
          const { checkStaffAuthorization } = await import('../shared/permissions.js');
          checkStaffAuthorization(
            interaction as unknown as import('discord.js').ChatInputCommandInteraction,
          );

          // Acknowledge update immediately
          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

          const { getPool } = await import('../database/pool.js');
          const { AnnouncementRepository } =
            await import('../announcements/repositories/announcement.repository.js');
          const pool = getPool();
          const repo = new AnnouncementRepository(pool);

          // 3. Guild-scoped lookup and creator verification from database
          const announcement = await repo.getById(interaction.guildId, announcementId);
          if (!announcement) {
            await interaction.editReply({
              content: `❌ Announcement with ID \`${announcementId}\` was not found in this server.`,
              components: [],
            });
            return;
          }

          // Defense-in-depth: Enforce that database record creator matches interaction caller
          if (announcement.creatorId !== interaction.user.id) {
            await interaction.editReply({
              content:
                '❌ You cannot confirm or cancel this announcement. Only the staff member who composed this draft can submit it.',
              components: [],
            });
            return;
          }

          if (announcement.status !== 'draft') {
            await interaction.editReply({
              content: `⚠️ This announcement is no longer a draft (current status: \`${announcement.status}\`). Action ignored.`,
              components: [],
            });
            return;
          }

          if (action === 'ann_confirm') {
            // Conditionally and atomically transition status from draft -> queued in SQL
            const updated = await repo.transitionDraftStatus(
              interaction.guildId,
              announcement.id,
              'queued',
            );
            if (!updated) {
              await interaction.editReply({
                content:
                  '⚠️ This announcement is no longer a draft or was already updated by another interaction. Action ignored.',
                components: [],
              });
              return;
            }

            const { EmbedBuilder } = await import('discord.js');
            const confirmedEmbed = new EmbedBuilder()
              .setTitle('📢 Announcement Queued for Broadcast')
              .setColor(0x2ecc71)
              .setDescription(
                `Announcement **${announcement.title}** has been confirmed and placed in the broadcast queue.\nThe background dispatcher will deliver it to <#${announcement.targetChannelId}>${
                  announcement.dmBroadcast ? ' and eligible member DMs' : ''
                }.`,
              )
              .addFields(
                { name: 'Announcement ID', value: `\`${announcement.id}\``, inline: true },
                { name: 'Status', value: '📥 `queued`', inline: true },
              )
              .setFooter({ text: `Confirmed by ${interaction.user.tag}` })
              .setTimestamp();

            await interaction.editReply({
              embeds: [confirmedEmbed],
              components: [],
            });
            return;
          }

          if (action === 'ann_cancel') {
            // Conditionally and atomically transition status from draft -> cancelled in SQL
            const updated = await repo.transitionDraftStatus(
              interaction.guildId,
              announcement.id,
              'cancelled',
            );
            if (!updated) {
              await interaction.editReply({
                content:
                  '⚠️ This announcement is no longer a draft or was already updated by another interaction. Action ignored.',
                components: [],
              });
              return;
            }

            const { EmbedBuilder } = await import('discord.js');
            const cancelledEmbed = new EmbedBuilder()
              .setTitle('🚫 Announcement Draft Cancelled')
              .setColor(0xed4245)
              .setDescription(
                `Draft **${announcement.title}** has been discarded. No messages will be sent.`,
              )
              .addFields({ name: 'Draft ID', value: `\`${announcement.id}\``, inline: true })
              .setFooter({ text: `Cancelled by ${interaction.user.tag}` })
              .setTimestamp();

            await interaction.editReply({
              embeds: [cancelledEmbed],
              components: [],
            });
            return;
          }
        }

        // Resource Review Moderation Queue Pagination (rhub_rev:q:<page>:<userId>)
        if (interaction.customId.startsWith('rhub_rev:q:')) {
          const parts = interaction.customId.split(':');
          if (parts.length < 4) {
            await interaction.reply({
              content: '❌ Malformed review queue pagination request.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const [, , pageStr, ownerStaffId] = parts;
          const targetPage = parseInt(pageStr ?? '1', 10);

          if (!Number.isFinite(targetPage) || targetPage < 1) {
            await interaction.reply({
              content: '❌ Invalid review queue page number.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // 1. Session ownership: Only the staff member who opened this queue page can navigate it
          if (ownerStaffId && ownerStaffId !== '_' && ownerStaffId !== interaction.user.id) {
            await interaction.reply({
              content:
                '❌ This moderation queue view was opened by another staff member. Run `/resource-review queue` to open your own view.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // 2. Fresh staff authorization recheck on EVERY component interaction
          const { checkStaffAuthorization } = await import('../shared/permissions.js');
          checkStaffAuthorization(
            interaction as unknown as import('discord.js').ChatInputCommandInteraction,
          );

          // Acknowledge update immediately
          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

          const academicService = new AcademicService();
          const limit = 5;
          const offset = (targetPage - 1) * limit;

          const [totalPending, pendingItems] = await Promise.all([
            academicService.countPendingSubmissions(interaction.guildId, true),
            academicService.listPendingSubmissions(interaction.guildId, true, limit, offset),
          ]);

          const totalPages = Math.ceil(totalPending / limit) || 1;
          const boundedPage = Math.min(Math.max(1, targetPage), totalPages);

          const view = academicService.renderPendingQueuePage(
            pendingItems,
            boundedPage,
            totalPages,
            totalPending,
            interaction.user.id,
          );

          await interaction.editReply({
            embeds: [view.embed],
            components: view.components,
          });
          return;
        }

        // Resource Recovery Queue Pagination (rhub_rec:q:<page>:<userId>)
        if (interaction.customId.startsWith('rhub_rec:q:')) {
          const parts = interaction.customId.split(':');
          if (parts.length < 4) {
            await interaction.reply({
              content: '❌ Malformed recovery queue pagination request.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const [, , pageStr, ownerStaffId] = parts;
          const targetPage = parseInt(pageStr ?? '1', 10);

          if (!Number.isFinite(targetPage) || targetPage < 1) {
            await interaction.reply({
              content: '❌ Invalid recovery queue page number.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // 1. Session ownership: Only the staff member who opened this recovery view can navigate it
          if (ownerStaffId && ownerStaffId !== '_' && ownerStaffId !== interaction.user.id) {
            await interaction.reply({
              content:
                '❌ This recovery queue view was opened by another staff member. Run `/resource-recover` to open your own view.',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          // 2. Fresh staff authorization recheck on EVERY component interaction
          const { checkStaffAuthorization } = await import('../shared/permissions.js');
          checkStaffAuthorization(
            interaction as unknown as import('discord.js').ChatInputCommandInteraction,
          );

          // Acknowledge update immediately
          if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
          }

          const academicService = new AcademicService(
            undefined,
            undefined,
            undefined,
            new ResourceSubmissionRepository(),
          );
          const limit = 50;
          const allRecoveries = await academicService.listSubmissionsForRecovery(
            interaction.guildId,
            true,
            limit,
          );

          const totalCount = allRecoveries.length;
          const pageSize = 5;
          const totalPages = Math.ceil(totalCount / pageSize) || 1;
          const safePage = Math.min(Math.max(1, targetPage), totalPages);
          const startIndex = (safePage - 1) * pageSize;
          const pageItems = allRecoveries.slice(startIndex, startIndex + pageSize);

          const view = academicService.renderRecoveryPage(
            pageItems,
            safePage,
            totalPages,
            totalCount,
            interaction.user.id,
          );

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
        if (isDiscordInteractionTimeoutError(btnError)) {
          logger.warn('Button interaction expired or unknown token', {
            interactionId: interaction.id,
            customId: interaction.customId,
            userId: interaction.user.id,
          });
          return;
        }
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
      const ruleAllowed = await enforceRuntimeCommandRule(interaction);
      if (!ruleAllowed) {
        return;
      }

      logger.debug(`Executing command "/${interaction.commandName}"`, {
        commandName: interaction.commandName,
        userId: interaction.user.id,
        guildId: interaction.guildId ?? 'DM',
      });

      await command.execute(interaction);
    } catch (error) {
      if (isDiscordInteractionTimeoutError(error)) {
        logger.warn(`Command "/${interaction.commandName}" interaction expired or unknown token`, {
          interactionId: interaction.id,
          commandName: interaction.commandName,
          userId: interaction.user.id,
        });
        return;
      }
      logger.error(`Error executing command "/${interaction.commandName}"`, error);
      await sendSafeInteractionError(interaction, error);
    }
  });
}
