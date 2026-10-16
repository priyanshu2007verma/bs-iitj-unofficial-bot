import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PermissionsBitField,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Client,
} from 'discord.js';
import type { Pool } from 'pg';
import { NotificationService } from '../src/scheduling/services/notification.service.js';
import { AnnouncementService } from '../src/announcements/services/announcement.service.js';
import { handleAnnouncementCreate } from '../src/commands/announcement-create.js';
import type { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import type { GuildConfigRepository } from '../src/database/repositories/guild-config.repository.js';
import type { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';
import type { ReminderJobWithDetails } from '../src/scheduling/types.js';
import type { Announcement } from '../src/announcements/types.js';
import * as poolModule from '../src/database/pool.js';

describe('Step 2: Role Mentions and Event-Specific Notification Wording', () => {
  const baseJob: ReminderJobWithDetails = {
    id: 'job-uuid-1',
    guild_id: 'guild-111111111111111111',
    event_id: 'evt-uuid-1',
    occurrence_id: 'occ-uuid-1',
    lead_time_minutes: 60,
    scheduled_for: new Date('2026-10-25T09:00:00.000Z'),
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
    event_title: 'Mathematics Lecture',
    event_type: 'lecture',
    subject_code: 'MATH101',
    subject_name: 'Calculus I',
    target_role_id: null,
    occurrence_start_time: new Date('2026-10-25T10:00:00.000Z'),
    occurrence_end_time: new Date('2026-10-25T11:00:00.000Z'),
    occurrence_location: 'Room 301',
    occurrence_meet_url: 'https://meet.google.com/xyz',
    occurrence_status: 'scheduled',
  };

  describe('1. Channel Announcement Role Mentions & allowedMentions Scoping', () => {
    it('sends explicit role mention content and restricts allowedMentions to only that role when targetRoleId is valid', async () => {
      const sendMock = vi.fn().mockResolvedValue({ id: 'msg-ann-1' });
      const mockChannel = {
        isTextBased: () => true,
        isSendable: () => true,
        send: sendMock,
      };

      const mockClient = {
        channels: { fetch: vi.fn().mockResolvedValue(mockChannel) },
      } as unknown as Client;

      const mockAnnouncementRepo = {
        updateChannelPublication: vi.fn().mockResolvedValue(true),
      } as unknown as AnnouncementRepository;

      const service = new AnnouncementService(
        mockClient,
        {} as Pool,
        mockAnnouncementRepo,
        {} as ReminderRepository,
      );

      const announcementWithRole: Announcement = {
        id: 'ann-1',
        guildId: 'guild-111111111111111111',
        creatorId: 'user-admin',
        title: 'Batch A Notice',
        content: 'Check lab assignment submission.',
        targetChannelId: 'channel-ann-1',
        channelMessageId: null,
        targetRoleId: '222222222222222222',
        dmBroadcast: false,
        status: 'processing',
        channelStatus: 'pending',
        channelError: null,
        totalRecipients: 0,
        deliveredCount: 0,
        failedCount: 0,
        lockedBy: null,
        lockedAt: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await service.deliverToChannel(announcementWithRole);
      expect(result.status).toBe('delivered');
      expect(sendMock).toHaveBeenCalledTimes(1);

      const payload = sendMock.mock.calls[0][0];
      expect(payload.content).toBe('<@&222222222222222222>');
      expect(payload.allowedMentions).toEqual({
        roles: ['222222222222222222'],
        parse: [],
      });
      // Guarantees no @everyone or @here is parsed
      expect(payload.allowedMentions.parse).not.toContain('everyone');
      expect(payload.allowedMentions.parse).not.toContain('roles');
      expect(payload.allowedMentions.parse).not.toContain('users');
    });

    it('omits content and uses empty allowedMentions when targetRoleId is null or matching guildId (@everyone)', async () => {
      const sendMock = vi.fn().mockResolvedValue({ id: 'msg-ann-2' });
      const mockChannel = {
        isTextBased: () => true,
        isSendable: () => true,
        send: sendMock,
      };

      const mockClient = {
        channels: { fetch: vi.fn().mockResolvedValue(mockChannel) },
      } as unknown as Client;

      const mockAnnouncementRepo = {
        updateChannelPublication: vi.fn().mockResolvedValue(true),
      } as unknown as AnnouncementRepository;

      const service = new AnnouncementService(
        mockClient,
        {} as Pool,
        mockAnnouncementRepo,
        {} as ReminderRepository,
      );

      const announcementEveryoneRole: Announcement = {
        id: 'ann-2',
        guildId: 'guild-111111111111111111',
        creatorId: 'user-admin',
        title: 'General Notice',
        content: 'No class tomorrow.',
        targetChannelId: 'channel-ann-1',
        channelMessageId: null,
        targetRoleId: 'guild-111111111111111111', // @everyone id matches guild id
        dmBroadcast: false,
        status: 'processing',
        channelStatus: 'pending',
        channelError: null,
        totalRecipients: 0,
        deliveredCount: 0,
        failedCount: 0,
        lockedBy: null,
        lockedAt: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await service.deliverToChannel(announcementEveryoneRole);
      expect(result.status).toBe('delivered');

      const payload = sendMock.mock.calls[0][0];
      expect(payload.content).toBeUndefined();
      expect(payload.allowedMentions).toEqual({
        roles: [],
        parse: [],
      });
    });
  });

  describe('2. /announcement-create Target Role Validation & Mention Permissions', () => {
    function createMockInteraction(options: Record<string, unknown> = {}) {
      const bitfield = new PermissionsBitField([PermissionFlagsBits.Administrator]);
      const member = {
        id: 'staff-1',
        user: { id: 'staff-1', tag: 'Staff#0001' },
        permissions: bitfield,
        roles: { cache: new Map() },
      };

      return {
        guildId: 'guild-111111111111111111',
        user: { id: 'staff-1', tag: 'Staff#0001' },
        guild: {
          id: 'guild-111111111111111111',
          ownerId: 'owner-1',
          members: {
            fetchMe: vi.fn().mockResolvedValue({ id: 'bot-1' }),
          },
        },
        member,
        deferred: false,
        replied: false,
        isRepliable: () => true,
        options: {
          getString: vi.fn((key: string) => (options[key] as string) ?? null),
          getChannel: vi.fn((key: string) => (options[key] as unknown) ?? null),
          getRole: vi.fn((key: string) => (options[key] as unknown) ?? null),
          getBoolean: vi.fn((key: string) => (options[key] as boolean) ?? null),
        },
        reply: vi.fn().mockResolvedValue(undefined),
        deferReply: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined),
      };
    }

    it('rejects @everyone as the target role', async () => {
      const interaction = createMockInteraction({
        title: 'Title',
        content: 'Content text 12345',
        channel: { id: 'channel-1' },
        role: { id: 'guild-111111111111111111', name: '@everyone' },
      });

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('The `@everyone` role cannot be targeted directly'),
        }),
      );
    });

    it('rejects malformed non-snowflake target role IDs', async () => {
      const interaction = createMockInteraction({
        title: 'Title',
        content: 'Content text 12345',
        channel: { id: 'channel-1' },
        role: { id: 'invalid-role-id', name: 'SomeRole' },
      });

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Invalid target role ID provided'),
        }),
      );
    });

    it('warns when target role is non-mentionable and bot lacks MentionEveryone permission', async () => {
      const mockChannel = {
        id: 'channel-1',
        isTextBased: () => true,
        isSendable: () => true,
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockImplementation((perms: bigint[]) => {
            // Has basic send/embed perms, but lacks MentionEveryone
            if (perms.includes(PermissionFlagsBits.MentionEveryone)) return false;
            return true;
          }),
        }),
      };

      const interaction = createMockInteraction({
        title: 'Title',
        content: 'Content text 12345',
        channel: { id: 'channel-1' },
        role: { id: '333333333333333333', name: 'SecretRole', mentionable: false },
      });

      (interaction as unknown as { client: unknown }).client = {
        channels: { fetch: vi.fn().mockResolvedValue(mockChannel) },
      };

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('is not set as mentionable, and the bot lacks the **Mention Everyone** permission'),
        }),
      );
    });
  });

  describe('3. Event-Specific Reminder Wording Templates', () => {
    let service: NotificationService;

    beforeEach(() => {
      service = new NotificationService(
        {} as Client,
        {} as ReminderRepository,
        {} as GuildConfigRepository,
      );
    });

    it('formats lecture classes with "is scheduled for [date/time]" and removes notification settings sentence', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'lecture',
          event_title: 'Algorithms Lecture 5',
          lead_time_minutes: 60,
        },
        true, // isDm
      );

      const data = embed.data;
      expect(data.title).toBe('🔔 Reminder: [MATH101] Algorithms Lecture 5');
      expect(data.description).toContain('Your Calculus I class is scheduled for');
      expect(data.description).toContain('begins in approximately **1 hour(s)**');
      expect(data.description).not.toContain('You are receiving this DM based on your notification settings');

      const timeField = data.fields?.find((f) => f.name === '📅 Date & Time');
      expect(timeField).toBeDefined();
    });

    it('formats practical sessions with "practical session is scheduled for [date/time]"', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'practical',
          event_title: 'Physics Lab 3',
          subject_name: 'Physics I',
          subject_code: 'PHY101',
          lead_time_minutes: 1440,
        },
        false,
      );

      const data = embed.data;
      expect(data.description).toContain('Your Physics I practical session is scheduled for');
      expect(data.description).toContain('begins in approximately **24 hour(s)**');
    });

    it('formats tutorial sessions with "session begins in approximately [duration]"', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'tutorial',
          event_title: 'Doubt Clearing Session',
          subject_name: 'Linear Algebra',
          subject_code: 'MATH102',
          lead_time_minutes: 60,
        },
        true,
      );

      const data = embed.data;
      expect(data.description).toContain('Your Linear Algebra tutorial session begins in approximately **1 hour(s)**');
      expect(data.description).not.toContain('You are receiving this DM based on your notification settings');
    });

    it('formats assignment deadlines with "closes on [date/time]. Submit before the deadline." and Closes At field', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'assignment_deadline',
          event_title: 'Assignment 2 Submission',
          lead_time_minutes: 120,
        },
        false,
      );

      const data = embed.data;
      expect(data.title).toContain('⏰ Deadline Reminder:');
      expect(data.description).toContain('Your assignment closes on');
      expect(data.description).toContain('Submit before the deadline.');
      expect(data.description).not.toContain('begins in');

      const closesField = data.fields?.find((f) => f.name === '⏰ Closes At / Deadline');
      expect(closesField).toBeDefined();
    });

    it('formats quiz closing markers with "quiz closes on [date/time]. Submit before the deadline."', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'quiz',
          event_title: 'Quiz 1 closes',
          lead_time_minutes: 120,
        },
        true,
      );

      const data = embed.data;
      expect(data.title).toContain('⏰ Deadline Reminder:');
      expect(data.description).toContain('Your quiz closes on');
      expect(data.description).toContain('Submit before the deadline.');
      expect(data.description).not.toContain('You are receiving this DM based on your notification settings');

      const closesField = data.fields?.find((f) => f.name === '⏰ Closes At / Deadline');
      expect(closesField).toBeDefined();
    });

    it('formats scheduled live quizzes (not marked as closes) as timed quiz sessions', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'quiz',
          event_title: 'Midterm Quiz 1',
          lead_time_minutes: 60,
        },
        false,
      );

      const data = embed.data;
      expect(data.title).toContain('🔔 Reminder:');
      expect(data.description).toContain('Your Calculus I quiz session begins in approximately **1 hour(s)**');

      const timeField = data.fields?.find((f) => f.name === '📅 Date & Time');
      expect(timeField).toBeDefined();
    });

    it('formats opening markers with "is now open" and Opens At field', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          event_type: 'assignment_deadline',
          event_title: 'Assignment 3 opens',
          lead_time_minutes: 0,
        },
        false,
      );

      const data = embed.data;
      expect(data.title).toContain('📢 Now Open:');
      expect(data.description).toContain('Your assignment is now open.');

      const opensField = data.fields?.find((f) => f.name === '🟢 Opens At');
      expect(opensField).toBeDefined();
    });

    it('formats rescheduled sessions clearly indicating the change', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          occurrence_status: 'rescheduled',
          event_title: 'Weekly Tutorial',
          lead_time_minutes: 60,
        },
        false,
      );

      const data = embed.data;
      expect(data.title).toContain('⚠️ Rescheduled:');
      expect(data.description).toContain('This session has been rescheduled. Updated schedule:');

      const reschedField = data.fields?.find((f) => f.name === '📅 Updated Date & Time');
      expect(reschedField).toBeDefined();
    });

    it('formats cancelled sessions clearly stating cancellation', () => {
      const embed = service.buildNotificationEmbed(
        {
          ...baseJob,
          occurrence_status: 'cancelled',
          event_title: 'Physics Lab 4',
        },
        false,
      );

      const data = embed.data;
      expect(data.title).toContain('❌ Cancelled:');
      expect(data.description).toContain('This session has been cancelled.');

      const origField = data.fields?.find((f) => f.name === '📅 Original Date & Time');
      expect(origField).toBeDefined();
    });
  });

  describe('4. Role-based Member DM Recipient Filtering', () => {
    it('filters DM recipients to only members who hold target_role_id when configured on reminder job', async () => {
      const memberInRole = {
        id: 'user-in-role',
        user: { bot: false },
        roles: { cache: new Map([['role-target-123', { id: 'role-target-123' }]]) },
        send: vi.fn().mockResolvedValue({}),
      };

      const memberNotInRole = {
        id: 'user-not-in-role',
        user: { bot: false },
        roles: { cache: new Map() },
        send: vi.fn().mockResolvedValue({}),
      };

      const membersMap = new Map([
        ['user-in-role', memberInRole],
        ['user-not-in-role', memberNotInRole],
      ]);

      const mockClient = {
        channels: {
          fetch: vi.fn().mockResolvedValue({
            isTextBased: () => true,
            isSendable: () => true,
            send: vi.fn().mockResolvedValue({ id: 'msg-ch-1' }),
          }),
        },
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            members: {
              fetch: vi.fn().mockResolvedValue(membersMap),
            },
          }),
        },
      } as unknown as Client;

      const mockReminderRepo = {
        finalizeJob: vi.fn().mockResolvedValue(undefined),
        recordMemberDmDelivery: vi.fn().mockResolvedValue(undefined),
        getMemberPreference: vi.fn().mockResolvedValue(true),
        getDeliveredMemberIdsForJob: vi.fn().mockResolvedValue(new Set<string>()),
      } as unknown as ReminderRepository;

      const mockGuildConfigRepo = {
        getGuildConfig: vi.fn().mockResolvedValue({
          classesChannelId: 'channel-1',
          testsChannelId: 'channel-1',
        }),
      } as unknown as GuildConfigRepository;

      const service = new NotificationService(mockClient, mockReminderRepo, mockGuildConfigRepo);

      const jobWithTargetRole: ReminderJobWithDetails = {
        ...baseJob,
        target_role_id: '444444444444444444',
      };
      // Give member the exact role
      memberInRole.roles.cache.set('444444444444444444', { id: '444444444444444444' });

      await service.processJob(jobWithTargetRole);

      // Only member with target role receives DM
      expect(memberInRole.send).toHaveBeenCalledTimes(1);
      expect(memberNotInRole.send).not.toHaveBeenCalled();
    });

    it('suppresses DM delivery when target_role_id is null or unmapped (fail-closed policy)', async () => {
      const member = {
        id: 'user-1',
        user: { bot: false },
        roles: { cache: new Map() },
        send: vi.fn().mockResolvedValue({}),
      };

      const mockClient = {
        channels: {
          fetch: vi.fn().mockResolvedValue({
            isTextBased: () => true,
            isSendable: () => true,
            send: vi.fn().mockResolvedValue({ id: 'msg-ch-1' }),
          }),
        },
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            members: {
              fetch: vi.fn().mockResolvedValue(new Map([['user-1', member]])),
            },
          }),
        },
      } as unknown as Client;

      const mockReminderRepo = {
        finalizeJob: vi.fn().mockResolvedValue(undefined),
        recordMemberDmDelivery: vi.fn().mockResolvedValue(undefined),
        getMemberPreference: vi.fn().mockResolvedValue(true),
        getDeliveredMemberIdsForJob: vi.fn().mockResolvedValue(new Set<string>()),
      } as unknown as ReminderRepository;

      const mockGuildConfigRepo = {
        getGuildConfig: vi.fn().mockResolvedValue({
          classesChannelId: 'channel-1',
          testsChannelId: 'channel-1',
        }),
      } as unknown as GuildConfigRepository;

      const service = new NotificationService(mockClient, mockReminderRepo, mockGuildConfigRepo);

      const jobWithoutRole: ReminderJobWithDetails = {
        ...baseJob,
        target_role_id: null, // Untargeted
      };

      await service.processJob(jobWithoutRole);

      // DM was not sent under fail-closed policy
      expect(member.send).not.toHaveBeenCalled();
    });
  });
});
