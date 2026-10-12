import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  TextChannel,
} from 'discord.js';
import { reminderTestDefinition, handleReminderTest } from '../src/commands/reminder-test.js';
import { getCommandDefinitions, baseCommandDefinitions } from '../src/commands/index.js';
import * as poolModule from '../src/database/pool.js';
import { GuildConfigRepository } from '../src/database/repositories/guild-config.repository.js';
import { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';

describe('/reminder-test Command (Development-Only Diagnostic)', () => {
  const originalEnv = { ...process.env };
  const sampleGuildId = '123456789012345678';
  const sampleStaffUserId = '111111111111111111';
  const sampleTargetUserId = '222222222222222222';

  let mockPool: { query: ReturnType<typeof vi.fn> };
  let mockGuildConfigRepo: { getGuildConfig: ReturnType<typeof vi.fn> };
  let mockReminderRepo: { getMemberPreference: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.restoreAllMocks();

    mockPool = { query: vi.fn() };
    vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as import('pg').Pool);

    mockGuildConfigRepo = {
      getGuildConfig: vi.fn().mockResolvedValue({
        guildId: sampleGuildId,
        classesChannelId: 'channel-classes-123',
        testsChannelId: 'channel-tests-123',
        announcementsChannelId: null,
      }),
    };
    vi.spyOn(GuildConfigRepository.prototype, 'getGuildConfig').mockImplementation(
      mockGuildConfigRepo.getGuildConfig,
    );

    mockReminderRepo = {
      getMemberPreference: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(ReminderRepository.prototype, 'getMemberPreference').mockImplementation(
      mockReminderRepo.getMemberPreference,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function createMockInteraction(
    options: {
      isStaff?: boolean;
      targetUser?: { id: string; bot?: boolean } | null;
      eventType?: string | null;
    } = {},
  ) {
    const bitfield = new PermissionsBitField();
    if (options.isStaff !== false) {
      bitfield.add(PermissionFlagsBits.Administrator);
    }

    const member = {
      id: sampleStaffUserId,
      permissions: bitfield,
      roles: { cache: new Map() },
    };

    const targetUser =
      options.targetUser === undefined
        ? { id: sampleTargetUserId, bot: false }
        : options.targetUser;

    const mockMemberTarget = {
      id: sampleTargetUserId,
      user: targetUser,
      send: vi.fn().mockResolvedValue({ id: 'dm-msg-1' }),
    };

    const mockChannel = {
      id: 'channel-classes-123',
      isTextBased: () => true,
      send: vi.fn().mockResolvedValue({ id: 'ch-msg-1' }),
    };
    Object.setPrototypeOf(mockChannel, TextChannel.prototype);

    const replyMock = vi.fn().mockResolvedValue(undefined);
    const deferReplyMock = vi.fn().mockResolvedValue(undefined);
    const editReplyMock = vi.fn().mockResolvedValue(undefined);

    const guildFetchMemberMock = vi.fn().mockImplementation((userId: string) => {
      if (userId === sampleTargetUserId) {
        return Promise.resolve(mockMemberTarget);
      }
      return Promise.reject(new Error('Unknown Member'));
    });

    return {
      interaction: {
        guildId: sampleGuildId,
        user: { id: sampleStaffUserId, tag: 'StaffUser#0001' },
        guild: {
          id: sampleGuildId,
          ownerId: 'owner-id',
          members: { fetch: guildFetchMemberMock },
        },
        member,
        client: {
          channels: {
            fetch: vi.fn().mockResolvedValue(mockChannel),
          },
        },
        deferred: false,
        replied: false,
        options: {
          getUser: vi.fn((key: string) => (key === 'target_user' ? targetUser : null)),
          getString: vi.fn((key: string) =>
            key === 'event_type' ? (options.eventType ?? null) : null,
          ),
        },
        reply: replyMock,
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction,
      mockMemberTarget,
      mockChannel,
      replyMock,
      deferReplyMock,
      editReplyMock,
    };
  }

  describe('Disabled-by-Default Behavior', () => {
    it('refuses execution when ENABLE_REMINDER_TEST_COMMAND is not true', async () => {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'false';

      const { interaction, replyMock, deferReplyMock } = createMockInteraction();
      await handleReminderTest(interaction);

      expect(deferReplyMock).not.toHaveBeenCalled();
      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('currently disabled'),
          flags: MessageFlags.Ephemeral,
        }),
      );
    });

    it('refuses execution in production environment even if flag is set', async () => {
      process.env.NODE_ENV = 'production';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';

      const { interaction, replyMock } = createMockInteraction();
      await handleReminderTest(interaction);

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('currently disabled'),
          flags: MessageFlags.Ephemeral,
        }),
      );
    });

    it('refuses execution in test environment by default', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.ENABLE_REMINDER_TEST_COMMAND;

      const { interaction, replyMock } = createMockInteraction();
      await handleReminderTest(interaction);

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('currently disabled'),
        }),
      );
    });
  });

  describe('Authorization & Staff Enforcement', () => {
    it('rejects execution when invoked by non-staff user', async () => {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';

      const { interaction } = createMockInteraction({ isStaff: false });

      await expect(handleReminderTest(interaction)).rejects.toThrowError(
        /You do not have permission to execute this staff command/,
      );
    });
  });

  describe('Single-Recipient Enforcement', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';
    });

    it('rejects targeting a bot user and does not attempt DM dispatch', async () => {
      const { interaction, editReplyMock, mockMemberTarget } = createMockInteraction({
        targetUser: { id: 'bot-123', bot: true },
      });

      await handleReminderTest(interaction);

      expect(mockMemberTarget.send).not.toHaveBeenCalled();
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Cannot target a bot user'),
        }),
      );
    });

    it('rejects when the selected user is not a member of the current guild', async () => {
      const { interaction, editReplyMock, mockMemberTarget } = createMockInteraction({
        targetUser: { id: 'foreign-user-456', bot: false },
      });

      await handleReminderTest(interaction);

      expect(mockMemberTarget.send).not.toHaveBeenCalled();
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('is not a member of this server'),
        }),
      );
    });
  });

  describe('DM Preference & Opt-out Handling', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';
    });

    it('respects member DM opt-out without sending DM and reports channel delivery alongside opt-out status', async () => {
      // Member opted out in preferences
      mockReminderRepo.getMemberPreference.mockResolvedValue(false);

      const { interaction, mockChannel, mockMemberTarget, editReplyMock } = createMockInteraction();

      await handleReminderTest(interaction);

      // Channel was delivered
      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      // Member DM was NOT sent
      expect(mockMemberTarget.send).not.toHaveBeenCalled();

      // Report reflects channel delivered and DM opted out
      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const callArg = editReplyMock.mock.calls[0]?.[0];
      expect(callArg.embeds).toBeDefined();
      const embedData = callArg.embeds[0].data;

      expect(embedData.title).toContain('Reminder Test Completed Successfully');
      const allText = JSON.stringify(embedData);
      expect(allText).toContain('Opted Out');
      expect(allText).toContain('Delivered');
    });
  });

  describe('Independent Outcomes & Partial Failures', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';
    });

    it('delivers member DM when channel delivery fails (partial success)', async () => {
      const { interaction, mockChannel, mockMemberTarget, editReplyMock } = createMockInteraction();

      mockChannel.send.mockRejectedValue(new Error('Missing Permissions (50013)'));

      await handleReminderTest(interaction);

      // Channel send attempted and failed
      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      // DM was still sent independently!
      expect(mockMemberTarget.send).toHaveBeenCalledTimes(1);

      // Report reflects partial success
      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const embedData = editReplyMock.mock.calls[0]?.[0].embeds[0].data;
      expect(embedData.title).toContain('Partial Success');
      const allText = JSON.stringify(embedData);
      expect(allText).toContain('Missing Permissions');
      expect(allText).toContain('Delivered');
    });

    it('delivers channel announcement when member DM fails with closed DMs (partial success)', async () => {
      const { interaction, mockChannel, mockMemberTarget, editReplyMock } = createMockInteraction();

      mockMemberTarget.send.mockRejectedValue(
        new Error('Cannot send messages to this user (50007)'),
      );

      await handleReminderTest(interaction);

      // Channel was delivered
      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      // DM was attempted and failed
      expect(mockMemberTarget.send).toHaveBeenCalledTimes(1);

      // Report reflects partial success
      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const embedData = editReplyMock.mock.calls[0]?.[0].embeds[0].data;
      expect(embedData.title).toContain('Partial Success');
      const allText = JSON.stringify(embedData);
      expect(allText).toContain('Cannot send messages to this user');
    });

    it('reports failure when both channel and DM fail', async () => {
      const { interaction, mockChannel, mockMemberTarget, editReplyMock } = createMockInteraction();

      mockChannel.send.mockRejectedValue(new Error('Discord API Error 500'));
      mockMemberTarget.send.mockRejectedValue(new Error('Discord API Error 500'));

      await handleReminderTest(interaction);

      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const embedData = editReplyMock.mock.calls[0]?.[0].embeds[0].data;
      expect(embedData.title).toContain('Reminder Test Failed');
    });

    it('reports full success when both channel and DM deliver cleanly', async () => {
      const { interaction, mockChannel, mockMemberTarget, editReplyMock } = createMockInteraction();

      await handleReminderTest(interaction);

      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      expect(mockMemberTarget.send).toHaveBeenCalledTimes(1);

      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const embedData = editReplyMock.mock.calls[0]?.[0].embeds[0].data;
      expect(embedData.title).toContain('Reminder Test Completed Successfully');
    });
  });

  describe('Command Definition & Registration', () => {
    it('defines reminder-test with required target_user option', () => {
      const json = reminderTestDefinition.toJSON();
      expect(json.name).toBe('reminder-test');
      expect(json.description).toContain('Dev only');
      expect(json.options).toBeDefined();
      const userOpt = json.options?.find((o: { name: string }) => o.name === 'target_user');
      expect(userOpt).toBeDefined();
      expect(userOpt?.required).toBe(true);
    });

    it('dynamically includes reminder-test in getCommandDefinitions() only when enabled in development', () => {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';
      expect(getCommandDefinitions().some((c) => c.name === 'reminder-test')).toBe(true);

      process.env.ENABLE_REMINDER_TEST_COMMAND = 'TRUE';
      expect(getCommandDefinitions().some((c) => c.name === 'reminder-test')).toBe(true);

      process.env.NODE_ENV = 'production';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'true';
      expect(getCommandDefinitions().some((c) => c.name === 'reminder-test')).toBe(false);

      process.env.NODE_ENV = 'development';
      process.env.ENABLE_REMINDER_TEST_COMMAND = 'false';
      expect(getCommandDefinitions().some((c) => c.name === 'reminder-test')).toBe(false);
      expect(getCommandDefinitions()).toEqual(baseCommandDefinitions);
    });

    it('respects Config object passed into getCommandDefinitions(config)', () => {
      const mockDevEnabled = {
        NODE_ENV: 'development',
        ENABLE_REMINDER_TEST_COMMAND: true,
      } as unknown as import('../src/config/index.js').Config;

      const mockDevDisabled = {
        NODE_ENV: 'development',
        ENABLE_REMINDER_TEST_COMMAND: false,
      } as unknown as import('../src/config/index.js').Config;

      const mockProdEnabled = {
        NODE_ENV: 'production',
        ENABLE_REMINDER_TEST_COMMAND: true,
      } as unknown as import('../src/config/index.js').Config;

      expect(getCommandDefinitions(mockDevEnabled).some((c) => c.name === 'reminder-test')).toBe(
        true,
      );
      expect(getCommandDefinitions(mockDevDisabled).some((c) => c.name === 'reminder-test')).toBe(
        false,
      );
      expect(getCommandDefinitions(mockProdEnabled).some((c) => c.name === 'reminder-test')).toBe(
        false,
      );
    });
  });
});
