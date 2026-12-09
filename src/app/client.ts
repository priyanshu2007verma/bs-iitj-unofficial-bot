import { Client, GatewayIntentBits, Partials } from 'discord.js';
import type { Config } from '../config/index.js';
import { registerEvents } from '../events/index.js';
import { runStartupGuildDiagnostics } from '../events/ready.js';
import { startHealthServer, type HealthServer } from './health.js';
import { createDashboardWebHandler } from '../dashboard-web/index.js';
import { logger } from '../shared/logger.js';
import { getPool, isPoolInitialized, closeDatabasePool } from '../database/pool.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { ScheduleRepository } from '../scheduling/repositories/schedule.repository.js';
import { ScheduleService } from '../scheduling/services/schedule.service.js';
import { NotificationService } from '../scheduling/services/notification.service.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { AnnouncementRepository } from '../announcements/repositories/announcement.repository.js';
import { AnnouncementService } from '../announcements/services/announcement.service.js';
import { RetentionRepository } from '../scheduling/repositories/retention.repository.js';
import { RetentionCleanupService } from '../scheduling/services/retention-cleanup.service.js';
import { MoodleCalendarSyncService } from '../calendar/services/moodle-sync.service.js';
import {
  SchedulerWorker,
  setActiveSchedulerWorker,
  getActiveSchedulerWorker,
} from '../scheduling/worker.js';
import {
  LeaderboardPanelService,
  setActiveLeaderboardPanelService,
  getActiveLeaderboardPanelService,
} from '../economy/services/leaderboard-panel.service.js';
import { getActivePunishmentService } from '../punishment/index.js';
import {
  MembershipCampaignRepository,
  MembershipCampaignService,
  getActiveMembershipCampaignService,
  setActiveMembershipCampaignService,
} from '../membership-campaign/index.js';
import {
  AiConversationService,
  getActiveAiConversationService,
  setActiveAiConversationService,
} from '../ai-conversation/index.js';
import {
  GamesRepository,
  GamesService,
  getActiveGamesService,
  setActiveGamesService,
} from '../games/index.js';
import {
  MusicRepository,
  MusicService,
  getActiveMusicService,
  setActiveMusicService,
} from '../music/index.js';
import { ModerationRepository, ModerationService } from '../moderation/index.js';

let activeWorker: SchedulerWorker | null = null;
let activeHealthServer: HealthServer | null = null;

export { getActiveSchedulerWorker, setActiveSchedulerWorker };

export function createDiscordClient(): Client {
  // Use required Gateway intents for slash commands, notifications, voice tracking, and AI conversations
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  });

  registerEvents(client);
  return client;
}

export function setupProcessErrorHandlers(): void {
  process.on('unhandledRejection', (reason: unknown) => {
    logger.error('Unhandled Promise Rejection', reason);
  });

  process.on('uncaughtException', (error: Error) => {
    logger.error('Uncaught Exception thrown', error);
    process.exit(1);
  });
}

export function setupGracefulShutdown(client: Client): void {
  let isShuttingDown = false;

  const handleShutdown = async (signal: string) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    logger.info(`Received ${signal}. Initiating graceful shutdown...`);

    try {
      // 1. Close HTTP health server to stop accepting new requests
      if (activeHealthServer) {
        await activeHealthServer.close();
        activeHealthServer = null;
      }

      // 2. Stop scheduler worker gracefully
      if (activeWorker) {
        await activeWorker.stop();
        setActiveSchedulerWorker(null);
        activeWorker = null;
      }

      // 2b. Stop Bucks leaderboard auto-refresher
      const activeLeaderboardService = getActiveLeaderboardPanelService();
      if (activeLeaderboardService) {
        activeLeaderboardService.stopAutoRefresh();
        setActiveLeaderboardPanelService(null);
      }

      // 2c. Stop Voice Punishment timers & sweeper
      try {
        const punishmentService = getActivePunishmentService();
        punishmentService.stopAllTimers();
        punishmentService.stopExpirationSweeper();
      } catch {
        // Ignored during shutdown if not initialized
      }

      // 2d. Stop Membership Campaign auto-checker
      try {
        const activeCampaignService = getActiveMembershipCampaignService();
        if (activeCampaignService) {
          activeCampaignService.stopAutoChecker();
          setActiveMembershipCampaignService(null);
        }
      } catch {
        // Ignored during shutdown
      }

      // 2e. Stop Chief Meow AI Conversation service
      try {
        const activeAiService = getActiveAiConversationService();
        if (activeAiService) {
          activeAiService.stop();
          setActiveAiConversationService(null);
        }
      } catch {
        // Ignored during shutdown
      }

      // 2f. Stop Games System expiration sweeper
      try {
        const activeGamesService = getActiveGamesService();
        if (activeGamesService) {
          activeGamesService.stopExpirationSweeper();
          setActiveGamesService(null);
        }
      } catch {
        // Ignored during shutdown
      }

      // 2g. Stop Multi-Bot Music Worker Pool
      try {
        const activeMusicService = getActiveMusicService();
        if (activeMusicService) {
          await activeMusicService.shutdown();
          setActiveMusicService(null);
        }
      } catch {
        // Ignored during shutdown
      }

      // 2h. Stop Temp-Punishment Expiry Sweeper
      try {
        new ModerationService().stopTempPunishmentSweeper();
      } catch {
        // Ignored during shutdown
      }

      // 3. Destroy Discord client
      await client.destroy();
      logger.info('Discord client destroyed cleanly.');

      // 4. Close database pool
      if (isPoolInitialized()) {
        await closeDatabasePool();
      }

      process.exit(0);
    } catch (err) {
      logger.error('Error during shutdown', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void handleShutdown('SIGINT'));
  process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
}

export async function startBot(config: Config): Promise<Client> {
  setupProcessErrorHandlers();

  logger.info('Initializing Discord bot client...');
  const client = createDiscordClient();

  setupGracefulShutdown(client);

  // 1. Start HTTP health check & Web Dashboard server for Render Web Service
  const dashboardWebHandler = createDashboardWebHandler({
    config,
    client,
    getPool,
  });

  try {
    activeHealthServer = await startHealthServer(config.PORT, {
      checkDiscord: () => client.isReady(),
      checkDb: async () => {
        try {
          const pool = getPool();
          const res = await pool.query('SELECT 1 AS health');
          return res.rows?.[0]?.health === 1;
        } catch {
          return false;
        }
      },
      dbTimeoutMs: 2500,
      onRequest: dashboardWebHandler,
    });
  } catch (healthErr) {
    logger.error('Failed to start HTTP health server on startup', {
      error: healthErr instanceof Error ? healthErr.message : String(healthErr),
    });
    throw healthErr;
  }

  try {
    logger.info('Logging in to Discord...');
    await client.login(config.DISCORD_BOT_TOKEN);

    try {
      const pool = getPool();
      const reminderRepo = new ReminderRepository(pool);
      const scheduleRepo = new ScheduleRepository(pool);
      const guildConfigRepo = new GuildConfigRepository(pool);
      const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);
      const notificationService = new NotificationService(client, reminderRepo, guildConfigRepo);
      const announcementRepo = new AnnouncementRepository(pool);
      const announcementService = new AnnouncementService(
        client,
        pool,
        announcementRepo,
        reminderRepo,
      );

      // Run startup diagnostics on configured development guild
      if (config.DISCORD_DEVELOPMENT_GUILD_ID) {
        await runStartupGuildDiagnostics(guildConfigRepo, config.DISCORD_DEVELOPMENT_GUILD_ID);
      }

      const retentionRepo = new RetentionRepository(pool);
      const retentionService = new RetentionCleanupService(retentionRepo, {
        isEnabled: config.ENABLE_DATA_RETENTION_CLEANUP,
        isDryRun: config.DATA_RETENTION_DRY_RUN,
        retentionDays: config.DATA_RETENTION_DAYS,
        batchSize: config.DATA_RETENTION_BATCH_SIZE,
      });

      const calendarSyncService = new MoodleCalendarSyncService(pool);

      activeWorker = new SchedulerWorker(
        reminderRepo,
        scheduleService,
        notificationService,
        announcementService,
        {
          pollIntervalMs: 30000,
          batchSize: 10,
          retentionService,
          calendarSyncService,
          calendarSyncIntervalMs: (config.MOODLE_CALENDAR_SYNC_INTERVAL_MINUTES || 60) * 60 * 1000,
          enableCalendarSync: config.ENABLE_MOODLE_CALENDAR_SYNC,
        },
      );
      setActiveSchedulerWorker(activeWorker);
      activeWorker.start();

      // Start Bucks Leaderboard panel auto-refresher (every 5 minutes)
      const leaderboardPanelService = new LeaderboardPanelService();
      leaderboardPanelService.startAutoRefresh(client);
      setActiveLeaderboardPanelService(leaderboardPanelService);

      // Recover active voice punishments on startup and start expiration sweeper
      try {
        const punishmentService = getActivePunishmentService();
        await punishmentService.recoverActivePunishments(client);
        punishmentService.startExpirationSweeper(client);
      } catch (punishErr) {
        logger.warn('Failed to recover active voice punishments on startup', {
          error: punishErr instanceof Error ? punishErr.message : String(punishErr),
        });
      }

      // Start 7-Day Membership Verification Campaign background checker
      try {
        const campaignRepo = new MembershipCampaignRepository(pool);
        const campaignService = new MembershipCampaignService(pool, campaignRepo, config);
        campaignService.startAutoChecker(client);
        setActiveMembershipCampaignService(campaignService);
      } catch (campaignErr) {
        logger.warn('Failed to start Membership Campaign background checker on startup', {
          error: campaignErr instanceof Error ? campaignErr.message : String(campaignErr),
        });
      }

      // Initialize Chief Meow Savage Batchmate AI Conversation Service
      try {
        const aiService = new AiConversationService({
          enabled: config.AI_CONVERSATION_ENABLED,
          provider: config.AI_PROVIDER,
          apiKey: config.AI_API_KEY,
          model: config.AI_MODEL,
          baseUrl: config.AI_BASE_URL,
          timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
          userCooldownSeconds: config.AI_USER_COOLDOWN_SECONDS,
          maxContextExchanges: config.AI_MAX_CONTEXT_EXCHANGES,
          maxResponseTokens: config.AI_MAX_RESPONSE_TOKENS,
          dailyUserLimit: config.AI_DAILY_USER_LIMIT,
        });
        setActiveAiConversationService(aiService);
        if (aiService.isEnabled()) {
          logger.info('Chief Meow AI Conversation system initialized and active', {
            provider: config.AI_PROVIDER,
            model: config.AI_MODEL,
          });
        } else {
          logger.info(
            'Chief Meow AI Conversation system initialized (inactive: disabled or missing API key)',
          );
        }
      } catch (aiErr) {
        logger.warn('Failed to initialize AI Conversation Service on startup', {
          error: aiErr instanceof Error ? aiErr.message : String(aiErr),
        });
      }

      // Start Games System expiration sweeper
      try {
        const gamesRepo = new GamesRepository(pool);
        const gamesService = new GamesService(gamesRepo);
        gamesService.startExpirationSweeper(client);
        setActiveGamesService(gamesService);
      } catch (gamesErr) {
        logger.warn('Failed to start Games System expiration sweeper on startup', {
          error: gamesErr instanceof Error ? gamesErr.message : String(gamesErr),
        });
      }

      // Initialize Diva-Style Multi-Bot Music System
      try {
        const musicRepo = new MusicRepository(pool);
        const musicService = new MusicService(musicRepo);
        await musicService.initialize(client, config);
        setActiveMusicService(musicService);
      } catch (musicErr) {
        logger.warn('Failed to initialize Music System on startup', {
          error: musicErr instanceof Error ? musicErr.message : String(musicErr),
        });
      }

      // Start Temp-Punishment (tempbans & temproles) expiry sweeper
      try {
        new ModerationService(new ModerationRepository(pool)).startTempPunishmentSweeper(client);
      } catch (modErr) {
        logger.warn('Failed to start Temp-Punishment sweeper on startup', {
          error: modErr instanceof Error ? modErr.message : String(modErr),
        });
      }
    } catch (err) {
      logger.warn('Failed to initialize background SchedulerWorker on startup', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return client;
  } catch (startupErr) {
    // If login or startup fails, close health server so process does not hang
    if (activeHealthServer) {
      await activeHealthServer.close().catch(() => {});
      activeHealthServer = null;
    }
    throw startupErr;
  }
}
