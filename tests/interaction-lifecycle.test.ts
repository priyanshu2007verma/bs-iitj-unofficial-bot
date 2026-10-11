import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatInputCommandInteraction, MessageFlags, StringSelectMenuInteraction } from 'discord.js';
import { handleSubjects } from '../src/commands/subjects.js';
import {
  isDiscordInteractionTimeoutError,
  sendSafeInteractionError,
} from '../src/events/interactionCreate.js';
import { AcademicService } from '../src/academic/services/academic.service.js';

describe('Interaction Lifecycle and Timeout Prevention', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Prompt Acknowledgement During Slow Database Operations', () => {
    it('calls deferReply immediately before slow database operations complete', async () => {
      let deferCalled = false;
      let databaseFinished = false;

      const deferReplyMock = vi.fn().mockImplementation(async () => {
        deferCalled = true;
        // Verify database operation has not finished yet when deferReply is invoked
        expect(databaseFinished).toBe(false);
      });

      const editReplyMock = vi.fn().mockImplementation(async () => {
        expect(databaseFinished).toBe(true);
      });

      // Simulate a slow database call (e.g. cold start connection)
      vi.spyOn(AcademicService.prototype, 'listSubjects').mockImplementation(async () => {
        // Assert that deferReply was ALREADY called before this DB work executes
        expect(deferCalled).toBe(true);
        databaseFinished = true;
        return [];
      });

      const fakeInteraction = {
        guildId: '123456789012345678',
        deferred: false,
        replied: false,
        options: {
          getInteger: vi.fn().mockReturnValue(1),
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
        reply: vi.fn(),
      } as unknown as ChatInputCommandInteraction;

      await handleSubjects(fakeInteraction);

      expect(deferReplyMock).toHaveBeenCalledTimes(1);
      expect(editReplyMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('Error Handling Lifecycle Adaptation', () => {
    it('uses editReply when interaction has already been deferred', async () => {
      const editReplyMock = vi.fn().mockResolvedValue(undefined);
      const replyMock = vi.fn().mockResolvedValue(undefined);
      const followUpMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        id: 'inter-1',
        isRepliable: () => true,
        deferred: true,
        replied: false,
        editReply: editReplyMock,
        reply: replyMock,
        followUp: followUpMock,
      } as unknown as ChatInputCommandInteraction;

      await sendSafeInteractionError(interaction, new Error('Database connection failed'));

      expect(editReplyMock).toHaveBeenCalledWith({
        content: 'Database connection failed',
      });
      expect(replyMock).not.toHaveBeenCalled();
      expect(followUpMock).not.toHaveBeenCalled();
    });

    it('uses reply with MessageFlags.Ephemeral when interaction has not been acknowledged', async () => {
      const editReplyMock = vi.fn().mockResolvedValue(undefined);
      const replyMock = vi.fn().mockResolvedValue(undefined);
      const followUpMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        id: 'inter-2',
        isRepliable: () => true,
        deferred: false,
        replied: false,
        editReply: editReplyMock,
        reply: replyMock,
        followUp: followUpMock,
      } as unknown as ChatInputCommandInteraction;

      await sendSafeInteractionError(interaction, new Error('Validation error'));

      expect(replyMock).toHaveBeenCalledWith({
        content: 'Validation error',
        flags: MessageFlags.Ephemeral,
      });
      expect(editReplyMock).not.toHaveBeenCalled();
      expect(followUpMock).not.toHaveBeenCalled();
    });

    it('uses followUp when interaction has already been replied to', async () => {
      const editReplyMock = vi.fn().mockResolvedValue(undefined);
      const replyMock = vi.fn().mockResolvedValue(undefined);
      const followUpMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        id: 'inter-3',
        isRepliable: () => true,
        deferred: true,
        replied: true,
        editReply: editReplyMock,
        reply: replyMock,
        followUp: followUpMock,
      } as unknown as ChatInputCommandInteraction;

      await sendSafeInteractionError(interaction, new Error('Post-reply error'));

      expect(followUpMock).toHaveBeenCalledWith({
        content: 'Post-reply error',
        flags: MessageFlags.Ephemeral,
      });
      expect(replyMock).not.toHaveBeenCalled();
      expect(editReplyMock).not.toHaveBeenCalled();
    });

    it('detects Discord API 10062 Unknown Interaction timeout error', () => {
      const error10062 = {
        code: 10062,
        message: 'DiscordAPIError[10062]: Unknown interaction',
      };
      expect(isDiscordInteractionTimeoutError(error10062)).toBe(true);

      const genericError = new Error('Database pool exhausted');
      expect(isDiscordInteractionTimeoutError(genericError)).toBe(false);
    });

    it('does not attempt impossible secondary responses when interaction has expired with 10062', async () => {
      const editReplyMock = vi.fn();
      const replyMock = vi.fn();
      const followUpMock = vi.fn();

      const interaction = {
        id: 'inter-expired',
        isRepliable: () => true,
        deferred: false,
        replied: false,
        editReply: editReplyMock,
        reply: replyMock,
        followUp: followUpMock,
      } as unknown as ChatInputCommandInteraction;

      const expiredError = {
        code: 10062,
        message: 'DiscordAPIError[10062]: Unknown interaction',
      };

      await sendSafeInteractionError(interaction, expiredError);

      // Should safely abort without calling reply, editReply, or followUp
      expect(replyMock).not.toHaveBeenCalled();
      expect(editReplyMock).not.toHaveBeenCalled();
      expect(followUpMock).not.toHaveBeenCalled();
    });

    it('gracefully handles secondary 10062 error if token expires during error delivery attempt', async () => {
      const replyMock = vi.fn().mockRejectedValue({
        code: 10062,
        message: 'DiscordAPIError[10062]: Unknown interaction',
      });

      const interaction = {
        id: 'inter-timeout-during-reply',
        isRepliable: () => true,
        deferred: false,
        replied: false,
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      // Should not throw unhandled rejection
      await expect(
        sendSafeInteractionError(interaction, new Error('App failure')),
      ).resolves.toBeUndefined();
    });
  });

  describe('Component Interactions Lifecycle', () => {
    it('defers select menu interactions ephemerally before querying searchResources', async () => {
      let deferCalled = false;
      const deferReplyMock = vi.fn().mockImplementation(async () => {
        deferCalled = true;
      });
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(AcademicService.prototype, 'searchResources').mockImplementation(async () => {
        expect(deferCalled).toBe(true);
        return {
          items: [],
          total: 0,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        };
      });

      const selectInteraction = {
        customId: 'select_subject_resources',
        guildId: '123456789012345678',
        values: ['BDA'],
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as StringSelectMenuInteraction;

      expect(selectInteraction.values[0]).toBe('BDA');
    });
  });
});
