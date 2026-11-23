import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  TextChannel,
  Guild,
} from 'discord.js';
import { sayDefinition, handleSay } from '../src/commands/say.js';
import * as permissionsModule from '../src/shared/permissions.js';

describe('Say Command (/say) Test Suite', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleStaffUserId = '111111111111111111';
  const sampleUnauthorizedUserId = '222222222222222222';

  let mockChannel: {
    send: ReturnType<typeof vi.fn>;
    permissionsIn: ReturnType<typeof vi.fn>;
  };
  let mockGuild: {
    id: string;
    members: {
      me: { id: string };
    };
  };

  beforeEach(() => {
    vi.restoreAllMocks();

    mockChannel = {
      send: vi.fn().mockResolvedValue({ id: 'msg-12345' }),
      permissionsIn: vi.fn().mockReturnValue(
        new PermissionsBitField([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
        ]),
      ),
    };

    mockGuild = {
      id: sampleGuildId,
      members: {
        me: { id: 'bot-123' },
      },
    };
  });

  describe('1. Command Definition', () => {
    it('defines /say with correct name, description, options, and permissions', () => {
      const json = sayDefinition.toJSON();
      expect(json.name).toBe('say');
      expect(json.description).toBeTruthy();
      expect(json.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));

      const options = json.options;
      expect(options).toHaveLength(1);
      const messageOpt = options?.[0] as {
        name: string;
        required: boolean;
        min_length?: number;
        max_length?: number;
      };
      expect(messageOpt.name).toBe('message');
      expect(messageOpt.required).toBe(true);
      expect(messageOpt.min_length).toBe(1);
      expect(messageOpt.max_length).toBe(2000);
    });
  });

  describe('2. Authorized Staff Execution', () => {
    it('allows authorized staff to send a normal plain text message and preserves newlines', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const replyMock = vi.fn().mockResolvedValue(undefined);
      const textToSend = 'Hello everyone!\nWelcome to the updated server.\n\nEnjoy your stay!';

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue(textToSend),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      // Verify message sent to channel with exact text preserving newlines
      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      expect(mockChannel.send).toHaveBeenCalledWith({
        content: textToSend,
        allowedMentions: {
          parse: ['users', 'roles'],
        },
      });

      // Verify ephemeral confirmation returned to staff
      expect(replyMock).toHaveBeenCalledWith({
        content: '✅ Message sent.',
        flags: MessageFlags.Ephemeral,
      });
    });
  });

  describe('3. Authorization & Permissions Enforcement', () => {
    it('rejects unauthorized users who lack staff permissions via checkStaffAuthorization', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockImplementation(() => {
        throw new Error(
          'You do not have permission to execute this staff command. Administrator or Manage Server permission required.',
        );
      });

      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleUnauthorizedUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue('Unauthorized announcement'),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await expect(handleSay(interaction)).rejects.toThrow(
        'You do not have permission to execute this staff command',
      );

      // Message was never sent
      expect(mockChannel.send).not.toHaveBeenCalled();
    });

    it('rejects execution when used outside of a guild', async () => {
      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: null,
        guild: null,
        user: { id: sampleStaffUserId },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(replyMock).toHaveBeenCalledWith({
        content: expect.stringContaining('inside a Discord server'),
        flags: MessageFlags.Ephemeral,
      });
      expect(mockChannel.send).not.toHaveBeenCalled();
    });
  });

  describe('4. Mass Mentions Safety', () => {
    it('does not trigger @everyone or @here mentions by omitting "everyone" from allowedMentions', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const replyMock = vi.fn().mockResolvedValue(undefined);
      const textWithMassMentions = '@everyone Please check this out @here!';

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue(textWithMassMentions),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      const sendPayload = mockChannel.send.mock.calls[0][0];

      // Content preserved
      expect(sendPayload.content).toBe(textWithMassMentions);

      // Disables mass mentions: 'everyone' must NOT be in parse array
      expect(sendPayload.allowedMentions).toBeDefined();
      expect(sendPayload.allowedMentions.parse).not.toContain('everyone');
      expect(sendPayload.allowedMentions.parse).toEqual(['users', 'roles']);
    });
  });

  describe('5. Message Content & Length Validation', () => {
    it('rejects empty or whitespace-only messages', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue('   \n\t   '),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(replyMock).toHaveBeenCalledWith({
        content: expect.stringContaining('empty or whitespace-only'),
        flags: MessageFlags.Ephemeral,
      });
      expect(mockChannel.send).not.toHaveBeenCalled();
    });

    it('rejects oversized messages exceeding 2000 characters', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const replyMock = vi.fn().mockResolvedValue(undefined);
      const oversizedText = 'A'.repeat(2001);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue(oversizedText),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(replyMock).toHaveBeenCalledWith({
        content: expect.stringContaining('2000'),
        flags: MessageFlags.Ephemeral,
      });
      expect(mockChannel.send).not.toHaveBeenCalled();
    });
  });

  describe('6. Channel Permissions & Error Handling', () => {
    it('handles missing SendMessages permission in channel gracefully', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      // Mock channel where bot lacks SendMessages permission
      mockChannel.permissionsIn.mockReturnValue(
        new PermissionsBitField([PermissionFlagsBits.ViewChannel]), // Missing SendMessages
      );

      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue('Test message'),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(replyMock).toHaveBeenCalledWith({
        content: expect.stringContaining('do not have permission to send messages'),
        flags: MessageFlags.Ephemeral,
      });
      expect(mockChannel.send).not.toHaveBeenCalled();
    });

    it('handles channel.send API exceptions gracefully without crashing', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      mockChannel.send.mockRejectedValue(new Error('Missing Permissions (50013)'));
      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: mockChannel as unknown as TextChannel,
        options: {
          getString: vi.fn().mockReturnValue('Test message'),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(replyMock).toHaveBeenCalledWith({
        content: expect.stringContaining('Failed to send message: Missing Permissions (50013)'),
        flags: MessageFlags.Ephemeral,
      });
    });

    it('handles non-text or non-sendable channel gracefully', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild as unknown as Guild,
        user: { id: sampleStaffUserId },
        channel: null, // No sendable channel
        options: {
          getString: vi.fn().mockReturnValue('Test message'),
        },
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleSay(interaction);

      expect(replyMock).toHaveBeenCalledWith({
        content: expect.stringContaining('Cannot send messages in this channel'),
        flags: MessageFlags.Ephemeral,
      });
    });
  });
});
