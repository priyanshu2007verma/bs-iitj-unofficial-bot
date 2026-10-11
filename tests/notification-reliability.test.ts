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
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    Object.setPrototypeOf(mockChannel, (await import('discord.js')).TextChannel.prototype);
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
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    Object.setPrototypeOf(mockChannel, (await import('discord.js')).TextChannel.prototype);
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
      send: vi.fn().mockResolvedValue({ id: 'msg-channel-1' }),
    };
    Object.setPrototypeOf(mockChannel, (await import('discord.js')).TextChannel.prototype);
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
});
