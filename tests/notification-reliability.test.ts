import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Client } from 'discord.js';
import { NotificationService } from '../src/scheduling/services/notification.service.js';
import type { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import type { GuildConfigRepository } from '../src/database/repositories/guild-config.repository.js';
import { ReminderJobWithDetails } from '../src/scheduling/types.js';

describe('Notification Queue Reliability & Independent Delivery', () => {
  let mockClient: {
    channels: { fetch: ReturnType<typeof vi.fn> };
    guilds: { fetch: ReturnType<typeof vi.fn> };
  };
  let mockReminderRepo: {
    finalizeJob: ReturnType<typeof vi.fn>;
    recordMemberDmDelivery: ReturnType<typeof vi.fn>;
    getMemberPreference: ReturnType<typeof vi.fn>;
  };
  let mockGuildConfigRepo: {
    getGuildConfig: ReturnType<typeof vi.fn>;
  };
  let notificationService: NotificationService;

  const sampleJob: ReminderJobWithDetails = {
    id: 'job-uuid-1',
    guild_id: 'guild-123456789012345678',
    event_id: 'evt-uuid-1',
    occurrence_id: 'occ-uuid-1',
    lead_time_minutes: 60,
    scheduled_for: new Date('2026-10-15T09:00:00.000Z'),
    status: 'processing',
    attempts: 1,
    max_attempts: 3,
    channel_delivery_status: 'pending',
    channel_message_id: null,
    error_message: null,
    locked_at: new Date(),
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    event_title: 'Introduction to Algorithms',
    event_type: 'lecture',
    subject_code: 'BDA',
    subject_name: 'Big Data Analytics',
    occurrence_start_time: new Date('2026-10-15T10:00:00.000Z'),
    occurrence_end_time: new Date('2026-10-15T11:00:00.000Z'),
    occurrence_location: 'Room 101',
    occurrence_meet_url: null,
    occurrence_status: 'scheduled',
  };

  beforeEach(() => {
    mockClient = {
      channels: {
        fetch: vi.fn(),
      },
      guilds: {
        fetch: vi.fn(),
      },
    };

    mockReminderRepo = {
      finalizeJob: vi.fn().mockResolvedValue(undefined),
      recordMemberDmDelivery: vi.fn().mockResolvedValue(undefined),
      getMemberPreference: vi.fn().mockResolvedValue(true),
      getDeliveredMemberIdsForJob: vi.fn().mockResolvedValue(new Set<string>()),
    };

    mockGuildConfigRepo = {
      getGuildConfig: vi.fn().mockResolvedValue({
        guildId: 'guild-123456789012345678',
        classesChannelId: 'channel-classes-123',
        testsChannelId: 'channel-tests-123',
        announcementsChannelId: null,
      }),
    };

    notificationService = new NotificationService(
      mockClient as unknown as Client,
      mockReminderRepo as unknown as ReminderRepository,
      mockGuildConfigRepo as unknown as GuildConfigRepository,
    );
  });

  it('delivers channel announcement and member DMs independently', async () => {
    // Channel succeeds
    const mockChannel = {
      isTextBased: () => true,
      isSendable: () => true,
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    mockClient.channels.fetch.mockResolvedValue(mockChannel);

    // Guild members
    const memberAlice = {
      id: 'user-alice',
      user: { bot: false },
      send: vi.fn().mockResolvedValue({}),
    };
    const memberBob = { id: 'user-bob', user: { bot: false }, send: vi.fn().mockResolvedValue({}) };
    const memberBot = { id: 'user-bot', user: { bot: true }, send: vi.fn() };

    const membersMap = new Map([
      ['user-alice', memberAlice],
      ['user-bob', memberBob],
      ['user-bot', memberBot],
    ]);

    mockClient.guilds.fetch.mockResolvedValue({
      members: {
        fetch: vi.fn().mockResolvedValue(membersMap),
      },
    });

    await notificationService.processJob(sampleJob);

    // Channel was sent
    expect(mockChannel.send).toHaveBeenCalledTimes(1);
    // DMs sent to non-bot members
    expect(memberAlice.send).toHaveBeenCalledTimes(1);
    expect(memberBob.send).toHaveBeenCalledTimes(1);
    expect(memberBot.send).not.toHaveBeenCalled();

    // Finalize recorded
    expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
      'job-uuid-1',
      expect.objectContaining({
        status: 'completed',
        channelDeliveryStatus: 'delivered',
        channelMessageId: 'msg-channel-1',
      }),
    );
  });

  it('delivers member DMs even if channel delivery fails (channel failure does not block DMs)', async () => {
    // Channel fails with 403 Forbidden
    const channelError = Object.assign(new Error('Missing Permissions'), { code: 50013 });
    mockClient.channels.fetch.mockRejectedValue(channelError);

    // Guild members
    const memberAlice = {
      id: 'user-alice',
      user: { bot: false },
      send: vi.fn().mockResolvedValue({}),
    };
    const membersMap = new Map([['user-alice', memberAlice]]);
    mockClient.guilds.fetch.mockResolvedValue({
      members: {
        fetch: vi.fn().mockResolvedValue(membersMap),
      },
    });

    await notificationService.processJob(sampleJob);

    // Member DM was delivered despite channel failure!
    expect(memberAlice.send).toHaveBeenCalledTimes(1);
    expect(mockReminderRepo.recordMemberDmDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-alice',
        status: 'delivered',
      }),
    );

    // Permanent channel failure does not block completion of remaining destinations
    expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
      'job-uuid-1',
      expect.objectContaining({
        channelDeliveryStatus: 'failed',
      }),
    );
  });

  it('respects member DM opt-out at dispatch time and records opted_out status without sending DM', async () => {
    const mockChannel = {
      isTextBased: () => true,
      isSendable: () => true,
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    mockClient.channels.fetch.mockResolvedValue(mockChannel);

    const memberAlice = { id: 'user-alice', user: { bot: false }, send: vi.fn() };
    const membersMap = new Map([['user-alice', memberAlice]]);
    mockClient.guilds.fetch.mockResolvedValue({
      members: {
        fetch: vi.fn().mockResolvedValue(membersMap),
      },
    });

    // Member opted out
    mockReminderRepo.getMemberPreference.mockResolvedValue(false);

    await notificationService.processJob(sampleJob);

    // DM should NOT be sent
    expect(memberAlice.send).not.toHaveBeenCalled();
    // Opt-out delivery status recorded in DB
    expect(mockReminderRepo.recordMemberDmDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-alice',
        status: 'opted_out',
      }),
    );
  });

  it('handles member closed DMs (50007) gracefully without throwing or crashing job', async () => {
    const mockChannel = {
      isTextBased: () => true,
      isSendable: () => true,
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    mockClient.channels.fetch.mockResolvedValue(mockChannel);

    const dmError = Object.assign(new Error('Cannot send messages to this user'), { code: 50007 });

    const memberAlice = {
      id: 'user-alice',
      user: { bot: false },
      send: vi.fn().mockRejectedValue(dmError),
    };
    const membersMap = new Map([['user-alice', memberAlice]]);
    mockClient.guilds.fetch.mockResolvedValue({
      members: {
        fetch: vi.fn().mockResolvedValue(membersMap),
      },
    });

    await notificationService.processJob(sampleJob);

    expect(memberAlice.send).toHaveBeenCalledTimes(1);
    expect(mockReminderRepo.recordMemberDmDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-alice',
        status: 'failed',
        error_message: 'Cannot send messages to this user',
      }),
    );
  });

  it('skips recipients who already received DM during a previous attempt when retrying a job', async () => {
    const mockChannel = {
      isTextBased: () => true,
      isSendable: () => true,
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    mockClient.channels.fetch.mockResolvedValue(mockChannel);

    const memberAlice = { id: 'user-alice', user: { bot: false }, send: vi.fn() };
    const memberBob = { id: 'user-bob', user: { bot: false }, send: vi.fn().mockResolvedValue({}) };
    const membersMap = new Map([
      ['user-alice', memberAlice],
      ['user-bob', memberBob],
    ]);
    mockClient.guilds.fetch.mockResolvedValue({
      members: { fetch: vi.fn().mockResolvedValue(membersMap) },
    });

    // Alice already successfully received the DM on a previous attempt
    mockReminderRepo.getDeliveredMemberIdsForJob.mockResolvedValue(new Set(['user-alice']));

    await notificationService.processJob(sampleJob);

    // Alice should be skipped (no duplicate DM)
    expect(memberAlice.send).not.toHaveBeenCalled();
    // Bob should receive the DM
    expect(memberBob.send).toHaveBeenCalledTimes(1);
    expect(mockReminderRepo.recordMemberDmDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        job_id: 'job-uuid-1',
        user_id: 'user-bob',
        status: 'delivered',
      }),
    );
  });

  it('schedules retry with exponential backoff on transient channel failures (e.g. 500 or network timeout)', async () => {
    const networkError = new Error('FetchError: request timeout');
    mockClient.channels.fetch.mockRejectedValue(networkError);

    mockClient.guilds.fetch.mockResolvedValue({
      members: { fetch: vi.fn().mockResolvedValue(new Map()) },
    });

    await notificationService.processJob({ ...sampleJob, attempts: 1, max_attempts: 3 });

    // Job rescheduled for retry with backoffSeconds
    expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
      'job-uuid-1',
      expect.objectContaining({
        status: 'pending',
        channelDeliveryStatus: 'failed',
        retryBackoffSeconds: expect.any(Number),
      }),
    );
  });

  it('marks channel delivery as skipped when guild_config does not exist', async () => {
    mockGuildConfigRepo.getGuildConfig.mockResolvedValue(null);

    mockClient.guilds.fetch.mockResolvedValue({
      members: { fetch: vi.fn().mockResolvedValue(new Map()) },
    });

    await notificationService.processJob(sampleJob);

    expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
      'job-uuid-1',
      expect.objectContaining({
        status: 'completed',
        channelDeliveryStatus: 'skipped',
        channelMessageId: null,
      }),
    );
  });

  it('marks channel delivery as skipped when channel IDs are not configured in guild_config', async () => {
    mockGuildConfigRepo.getGuildConfig.mockResolvedValue({
      guildId: sampleJob.guild_id,
      classesChannelId: null,
      testsChannelId: null,
      announcementsChannelId: null,
    });

    mockClient.guilds.fetch.mockResolvedValue({
      members: { fetch: vi.fn().mockResolvedValue(new Map()) },
    });

    await notificationService.processJob(sampleJob);

    expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
      'job-uuid-1',
      expect.objectContaining({
        status: 'completed',
        channelDeliveryStatus: 'skipped',
        channelMessageId: null,
      }),
    );
  });

  it('isolates DM database tracking errors so successful Discord Gateway DMs are not retried or failed', async () => {
    const mockChannel = {
      isTextBased: () => true,
      isSendable: () => true,
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    mockClient.channels.fetch.mockResolvedValue(mockChannel);

    const memberAlice = {
      id: 'user-alice',
      user: { bot: false },
      send: vi.fn().mockResolvedValue({}),
    };
    const membersMap = new Map([['user-alice', memberAlice]]);
    mockClient.guilds.fetch.mockResolvedValue({
      members: {
        fetch: vi.fn().mockResolvedValue(membersMap),
      },
    });

    // Simulating database error when recording the successful DM delivery
    mockReminderRepo.recordMemberDmDelivery.mockRejectedValue(
      new Error('column "delivered_at" of relation "reminder_dm_deliveries" does not exist'),
    );

    // Should not throw or crash
    await expect(notificationService.processJob(sampleJob)).resolves.not.toThrow();

    // The member DID receive the DM from Discord Gateway
    expect(memberAlice.send).toHaveBeenCalledTimes(1);

    // Job completes cleanly rather than entering a retry loop that would spam DMs
    expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
      'job-uuid-1',
      expect.objectContaining({
        status: 'completed',
        channelDeliveryStatus: 'delivered',
      }),
    );
  });

  describe('Channel Validation Regression Tests', () => {
    it('successfully delivers to a standard guild text channel', async () => {
      const mockTextChannel = {
        id: 'channel-classes-123',
        isTextBased: () => true,
        isSendable: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-standard-text-1' }),
      };
      mockClient.channels.fetch.mockResolvedValue(mockTextChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      await notificationService.processJob(sampleJob);

      expect(mockTextChannel.send).toHaveBeenCalledTimes(1);
      expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          status: 'completed',
          channelDeliveryStatus: 'delivered',
          channelMessageId: 'msg-standard-text-1',
        }),
      );
    });

    it('successfully delivers to a guild announcement/news channel (NewsChannel, type 5)', async () => {
      const mockNewsChannel = {
        id: '1538622874586321037',
        isTextBased: () => true,
        isSendable: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-announcement-1' }),
      };
      mockClient.channels.fetch.mockResolvedValue(mockNewsChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      await notificationService.processJob(sampleJob);

      expect(mockNewsChannel.send).toHaveBeenCalledTimes(1);
      expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          status: 'completed',
          channelDeliveryStatus: 'delivered',
          channelMessageId: 'msg-announcement-1',
        }),
      );
    });

    it('handles a null channel fetch and records non-transient channel failure', async () => {
      mockClient.channels.fetch.mockResolvedValue(null);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      await notificationService.processJob(sampleJob);

      expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          channelDeliveryStatus: 'failed',
          channelMessageId: null,
          errorMessage: 'Target channel was not found or is not a sendable text-based channel',
        }),
      );
    });

    it('handles a non-text or non-sendable channel (e.g. voice, category, forum) without throwing', async () => {
      const mockVoiceChannel = {
        id: 'voice-channel-123',
        isTextBased: () => false,
        isSendable: () => false,
      };
      mockClient.channels.fetch.mockResolvedValue(mockVoiceChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      await notificationService.processJob(sampleJob);

      expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          channelDeliveryStatus: 'failed',
          channelMessageId: null,
          errorMessage: 'Target channel was not found or is not a sendable text-based channel',
        }),
      );
    });

    it('handles an object channel missing isTextBased or isSendable methods gracefully', async () => {
      const brokenChannel = {
        id: 'broken-channel-123',
      };
      mockClient.channels.fetch.mockResolvedValue(brokenChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      await notificationService.processJob(sampleJob);

      expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          channelDeliveryStatus: 'failed',
          channelMessageId: null,
          errorMessage: 'Target channel was not found or is not a sendable text-based channel',
        }),
      );
    });

    it('handles Discord channel.send failure and tracks permanent failure properly', async () => {
      const permError = Object.assign(new Error('Missing Access to channel'), { code: 50001 });
      const mockChannel = {
        id: 'channel-classes-123',
        isTextBased: () => true,
        isSendable: () => true,
        send: vi.fn().mockRejectedValue(permError),
      };
      mockClient.channels.fetch.mockResolvedValue(mockChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      await notificationService.processJob(sampleJob);

      expect(mockReminderRepo.finalizeJob).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          channelDeliveryStatus: 'failed',
          channelMessageId: null,
          errorMessage: 'Missing Access to channel',
        }),
      );
    });

    it('includes role mention and strictly scoped allowedMentions when target_role_id is configured', async () => {
      const mockChannel = {
        isTextBased: () => true,
        isSendable: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-role-1' }),
      };
      mockClient.channels.fetch.mockResolvedValue(mockChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      const jobWithRole: ReminderJobWithDetails = {
        ...sampleJob,
        target_role_id: '123456789012345678',
      };

      await notificationService.processJob(jobWithRole);

      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      const sendPayload = mockChannel.send.mock.calls[0]?.[0];
      expect(sendPayload.content).toBe('<@&123456789012345678>');
      expect(sendPayload.allowedMentions).toEqual({
        roles: ['123456789012345678'],
        parse: [],
      });
      // Confirm @everyone and arbitrary pings cannot be parsed
      expect(sendPayload.allowedMentions.parse).not.toContain('everyone');
      expect(sendPayload.allowedMentions.parse).not.toContain('users');
    });

    it('omits role mention and keeps allowedMentions empty when target_role_id is missing or null', async () => {
      const mockChannel = {
        isTextBased: () => true,
        isSendable: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-norole-1' }),
      };
      mockClient.channels.fetch.mockResolvedValue(mockChannel);
      mockClient.guilds.fetch.mockResolvedValue({
        members: { fetch: vi.fn().mockResolvedValue(new Map()) },
      });

      const jobWithoutRole: ReminderJobWithDetails = {
        ...sampleJob,
        target_role_id: null,
      };

      await notificationService.processJob(jobWithoutRole);

      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      const sendPayload = mockChannel.send.mock.calls[0]?.[0];
      expect(sendPayload.content).toBeUndefined();
      expect(sendPayload.allowedMentions).toEqual({
        roles: [],
        parse: [],
      });
    });
  });
});
