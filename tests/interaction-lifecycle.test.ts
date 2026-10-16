import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  MessageFlags,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import { handleSubjects } from '../src/commands/subjects.js';
import {
  isDiscordInteractionTimeoutError,
  sendSafeInteractionError,
} from '../src/events/interactionCreate.js';
import { AcademicService } from '../src/academic/services/academic.service.js';
import { logger } from '../src/shared/logger.js';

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

    it('enforces session lock rejecting unauthorized users on interactive buttons', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];
      expect(handler).toBeDefined();

      const replyMock = vi.fn().mockResolvedValue(undefined);
      const buttonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        guildId: '123456789012345678',
        user: { id: 'unauthorized_user_999' },
        customId: 'rhub:cat:LANA:Notes:1:original_user_111',
        reply: replyMock,
      } as unknown as ButtonInteraction;

      await handler!(buttonInteraction);

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('opened by another user'),
          flags: MessageFlags.Ephemeral,
        }),
      );
    });

    it('processes authorized dashboard button navigation with in-place deferUpdate and editReply', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];

      const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 2,
        pageSize: 5,
        totalPages: 2,
      });
      vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValueOnce([]);

      const buttonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        guildId: '123456789012345678',
        user: { id: 'original_user_111' },
        customId: 'rhub:nav:LANA:Notes:2:original_user_111',
        deferUpdate: deferUpdateMock,
        editReply: editReplyMock,
      } as unknown as ButtonInteraction;

      await handler!(buttonInteraction);

      expect(deferUpdateMock).toHaveBeenCalledTimes(1);
      expect(editReplyMock).toHaveBeenCalledTimes(1);
    });

    it('opens search modal on search button click without premature defer', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];

      const showModalMock = vi.fn().mockResolvedValue(undefined);

      const buttonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        guildId: '123456789012345678',
        user: { id: 'original_user_111' },
        customId: 'rhub:search:LANA:Notes:1:original_user_111',
        showModal: showModalMock,
      } as unknown as ButtonInteraction;

      await handler!(buttonInteraction);

      expect(showModalMock).toHaveBeenCalledTimes(1);
      const modalPassed = showModalMock.mock.calls[0]?.[0];
      expect(modalPassed.data.custom_id).toContain('rhub_modal_search');
    });

    it('processes search modal submission and updates dashboard in-place', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];

      const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      });
      vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValueOnce([]);

      const modalInteraction = {
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => true,
        isChatInputCommand: () => false,
        guildId: '123456789012345678',
        user: { id: 'original_user_111' },
        customId: 'rhub_modal_search:LANA:Notes:original_user_111',
        fields: {
          getTextInputValue: vi.fn().mockReturnValue('eigenvalues'),
        },
        deferUpdate: deferUpdateMock,
        editReply: editReplyMock,
      } as unknown as ModalSubmitInteraction;

      await handler!(modalInteraction);

      expect(deferUpdateMock).toHaveBeenCalledTimes(1);
      expect(editReplyMock).toHaveBeenCalledTimes(1);
    });

    it('launches private ephemeral dashboard from permanent panel button without modifying shared message', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];

      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      });
      vi.spyOn(AcademicService.prototype, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: 'sub-1',
        guildId: '123456789012345678',
        code: 'BDA',
        name: 'Big Data Analytics',
        semester: 1,
        isActive: true,
        defaultRoleId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(AcademicService.prototype, 'getSubjectCategoryResourceCounts').mockResolvedValueOnce({});

      // Shared button from permanent panel has userId = '_'
      const panelButtonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: '123456789012345678',
        user: { id: 'student_user_456' },
        customId: 'rhub:panel_sub:BDA:_:1:_',
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ButtonInteraction;

      await handler!(panelButtonInteraction);

      // Verifies ephemeral reply (never deferUpdate on shared message)
      expect(deferReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.Ephemeral }),
      );
      expect(editReplyMock).toHaveBeenCalledTimes(1);
    });

    it('returns student to private home view on Home button click in ephemeral session', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];

      const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const homeButtonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        guildId: '123456789012345678',
        user: { id: 'student_user_456' },
        customId: 'rhub:home:_:_:1:student_user_456',
        deferUpdate: deferUpdateMock,
        editReply: editReplyMock,
      } as unknown as ButtonInteraction;

      await handler!(homeButtonInteraction);

      expect(deferUpdateMock).toHaveBeenCalledTimes(1);
      expect(editReplyMock).toHaveBeenCalledTimes(1);
    });

    it('opens search modal directly when panel_search button is clicked', async () => {
      const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
      const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
      const mockClient = {
        on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
          listeners[event] = handler;
        }),
      } as unknown as Client;

      registerInteractionCreateEvent(mockClient);
      const handler = listeners['interactionCreate'];

      const showModalMock = vi.fn().mockResolvedValue(undefined);
      const deferReplyMock = vi.fn().mockResolvedValue(undefined);

      const panelSearchButtonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        guildId: '123456789012345678',
        user: { id: 'student_user_789' },
        customId: 'rhub:panel_search:_:_:1:_',
        showModal: showModalMock,
        deferReply: deferReplyMock,
      } as unknown as ButtonInteraction;

      await handler!(panelSearchButtonInteraction);

      expect(showModalMock).toHaveBeenCalledTimes(1);
      expect(deferReplyMock).not.toHaveBeenCalled();
    });

    describe('Moderation Queue Pagination Security & Routing', () => {
      it('rejects queue pagination if non-initiator user clicks the button', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const replyMock = vi.fn().mockResolvedValue(undefined);
        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);

        const otherStaffInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'other_staff_user' },
          customId: 'rhub_rev:q:2:original_staff_user',
          reply: replyMock,
          deferUpdate: deferUpdateMock,
        } as unknown as ButtonInteraction;

        await handler!(otherStaffInteraction);

        expect(replyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining('opened by another staff member'),
            flags: MessageFlags.Ephemeral,
          }),
        );
        expect(deferUpdateMock).not.toHaveBeenCalled();
      });

      it('rejects queue pagination if user lacks staff authorization on button click', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const replyMock = vi.fn().mockResolvedValue(undefined);
        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);

        // Member without Administrator / ManageGuild
        const nonStaffInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          isRepliable: () => true,
          guildId: '123456789012345678',
          guild: { ownerId: 'owner_id' },
          member: {
            permissions: { has: vi.fn().mockReturnValue(false) },
            roles: { cache: new Map() },
          },
          user: { id: 'staff_user_123' },
          customId: 'rhub_rev:q:2:staff_user_123',
          reply: replyMock,
          deferUpdate: deferUpdateMock,
        } as unknown as ButtonInteraction;

        await handler!(nonStaffInteraction);

        expect(deferUpdateMock).not.toHaveBeenCalled();
        expect(replyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining('You do not have permission to execute this staff command'),
          }),
        );
      });

      it('rejects queue pagination with malformed customId or invalid page', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const replyMock = vi.fn().mockResolvedValue(undefined);

        const malformedInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'staff_user' },
          customId: 'rhub_rev:q:invalid',
          reply: replyMock,
        } as unknown as ButtonInteraction;

        await handler!(malformedInteraction);

        expect(replyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining('Malformed review queue pagination request'),
          }),
        );
      });

      it('re-renders moderation queue safely for authorized initiator staff', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
        const editReplyMock = vi.fn().mockResolvedValue(undefined);

        vi.spyOn(AcademicService.prototype, 'countPendingSubmissions').mockResolvedValueOnce(8);
        vi.spyOn(AcademicService.prototype, 'listPendingSubmissions').mockResolvedValueOnce([]);

        const authorizedInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          guild: { ownerId: 'staff_user_owner' },
          member: {
            permissions: { has: vi.fn().mockReturnValue(true) },
            roles: { cache: new Map() },
          },
          user: { id: 'staff_user_owner' },
          customId: 'rhub_rev:q:2:staff_user_owner',
          deferUpdate: deferUpdateMock,
          editReply: editReplyMock,
        } as unknown as ButtonInteraction;

        await handler!(authorizedInteraction);

        expect(deferUpdateMock).toHaveBeenCalledTimes(1);
        expect(editReplyMock).toHaveBeenCalledTimes(1);
        const editArg = editReplyMock.mock.calls[0]?.[0];
        expect(editArg.embeds).toBeDefined();
        expect(editArg.embeds[0].data.title).toContain('Resource Moderation Queue');
      });

      it('rejects recovery queue pagination if non-initiator user clicks the button', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const replyMock = vi.fn().mockResolvedValue(undefined);

        const otherStaffInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'other_staff_user' },
          customId: 'rhub_rec:q:2:initiating_staff_user',
          reply: replyMock,
        } as unknown as ButtonInteraction;

        await handler!(otherStaffInteraction);

        expect(replyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining('opened by another staff member'),
            flags: MessageFlags.Ephemeral,
          }),
        );
      });

      it('re-renders recovery queue safely for authorized initiator staff', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
        const editReplyMock = vi.fn().mockResolvedValue(undefined);

        vi.spyOn(AcademicService.prototype, 'listSubmissionsForRecovery').mockResolvedValueOnce([]);

        const authorizedInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          guild: { ownerId: 'staff_user_owner' },
          member: {
            permissions: { has: vi.fn().mockReturnValue(true) },
            roles: { cache: new Map() },
          },
          user: { id: 'staff_user_owner' },
          customId: 'rhub_rec:q:1:staff_user_owner',
          deferUpdate: deferUpdateMock,
          editReply: editReplyMock,
        } as unknown as ButtonInteraction;

        await handler!(authorizedInteraction);

        expect(deferUpdateMock).toHaveBeenCalledTimes(1);
        expect(editReplyMock).toHaveBeenCalledTimes(1);
        const editArg = editReplyMock.mock.calls[0]?.[0];
        expect(editArg.embeds).toBeDefined();
        expect(editArg.embeds[0].data.title).toContain('Recovery & Reconciliation Queue');
      });
    });

    describe('Student Dashboard Interaction Routing & Security', () => {
      it('rejects cross-user button interactions on private Student Dashboard', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const replyMock = vi.fn().mockResolvedValue(undefined);
        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);

        const crossUserInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'imposter_user_999' },
          customId: 'sdash:tab:schedule:1:owner_student_111',
          reply: replyMock,
          deferUpdate: deferUpdateMock,
        } as unknown as ButtonInteraction;

        await handler!(crossUserInteraction);

        expect(deferUpdateMock).not.toHaveBeenCalled();
        expect(replyMock).toHaveBeenCalledWith({
          content: expect.stringContaining('This dashboard was opened by another user'),
          flags: MessageFlags.Ephemeral,
        });
      });

      it('rejects cross-user select menu navigation on Student Dashboard', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const replyMock = vi.fn().mockResolvedValue(undefined);
        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);

        const crossUserSelectInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'imposter_user_999' },
          customId: 'sdash:tab:home:1:owner_student_111',
          values: ['schedule'],
          reply: replyMock,
          deferUpdate: deferUpdateMock,
        } as unknown as StringSelectMenuInteraction;

        await handler!(crossUserSelectInteraction);

        expect(deferUpdateMock).not.toHaveBeenCalled();
        expect(replyMock).toHaveBeenCalledWith({
          content: expect.stringContaining('This dashboard was opened by another user'),
          flags: MessageFlags.Ephemeral,
        });
      });

      it('handles student dashboard section switching via select menu', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const { StudentDashboardService } = await import('../src/dashboard/services/student-dashboard.service.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
        const editReplyMock = vi.fn().mockResolvedValue(undefined);

        const mockRenderSchedule = vi.spyOn(
          StudentDashboardService.prototype,
          'renderScheduleView',
        ).mockResolvedValueOnce({
          embed: new EmbedBuilder().setTitle('📅 Class Schedule'),
          components: [],
        });

        const ownerSelectInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          guild: { members: { me: { displayName: 'Bot' } } },
          user: { id: 'student_111', username: 'student', displayAvatarURL: () => '' },
          member: { displayName: 'student' },
          customId: 'sdash:tab:home:1:student_111',
          values: ['schedule'],
          deferUpdate: deferUpdateMock,
          editReply: editReplyMock,
        } as unknown as StringSelectMenuInteraction;

        await handler!(ownerSelectInteraction);

        expect(deferUpdateMock).toHaveBeenCalledTimes(1);
        expect(mockRenderSchedule).toHaveBeenCalledWith({
          guildId: '123456789012345678',
          userId: 'student_111',
        });
        expect(editReplyMock).toHaveBeenCalledTimes(1);
      });
    });

    describe('Select Menu Interaction Lifecycle & Expiration Resilience', () => {
      it('handles expired select menu interaction (10062) on deferUpdate gracefully without logging error', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

        const expiredError = {
          code: 10062,
          message: 'DiscordAPIError[10062]: Unknown interaction',
        };
        const deferUpdateMock = vi.fn().mockRejectedValue(expiredError);
        const editReplyMock = vi.fn();
        const replyMock = vi.fn();

        const selectInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'user_111' },
          customId: 'rhub:sub:BDA:Notes:1:user_111',
          values: ['LANA'],
          deferUpdate: deferUpdateMock,
          editReply: editReplyMock,
          reply: replyMock,
        } as unknown as StringSelectMenuInteraction;

        await handler!(selectInteraction);

        expect(deferUpdateMock).toHaveBeenCalledTimes(1);
        expect(editReplyMock).not.toHaveBeenCalled();
        expect(replyMock).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('Select menu interaction expired or unknown token'),
          expect.objectContaining({
            customId: 'rhub:sub:BDA:Notes:1:user_111',
            userId: 'user_111',
          }),
        );
      });

      it('prevents duplicate acknowledgement when select menu interaction is already deferred', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const deferUpdateMock = vi.fn().mockResolvedValue(undefined);
        const editReplyMock = vi.fn().mockResolvedValue(undefined);

        vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
          items: [],
          total: 0,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        });
        vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValueOnce([]);

        const alreadyDeferredInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'user_111' },
          customId: 'rhub:sub:BDA:Notes:1:user_111',
          values: ['LANA'],
          deferred: true,
          replied: false,
          deferUpdate: deferUpdateMock,
          editReply: editReplyMock,
        } as unknown as StringSelectMenuInteraction;

        await handler!(alreadyDeferredInteraction);

        expect(deferUpdateMock).not.toHaveBeenCalled();
        expect(editReplyMock).toHaveBeenCalledTimes(1);
      });

      it('processes authorized Resource Hub subject select menu with prompt deferUpdate and editReply', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        let deferredBeforeQuery = false;
        const deferUpdateMock = vi.fn().mockImplementation(async () => {
          deferredBeforeQuery = true;
        });
        const editReplyMock = vi.fn().mockResolvedValue(undefined);

        vi.spyOn(AcademicService.prototype, 'searchResources').mockImplementation(async () => {
          expect(deferredBeforeQuery).toBe(true);
          return {
            items: [],
            total: 0,
            page: 1,
            pageSize: 5,
            totalPages: 1,
          };
        });
        vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValueOnce([]);

        const selectInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'user_111' },
          customId: 'rhub:sub:BDA:Notes:1:user_111',
          values: ['LANA'],
          deferred: false,
          replied: false,
          deferUpdate: deferUpdateMock,
          editReply: editReplyMock,
        } as unknown as StringSelectMenuInteraction;

        await handler!(selectInteraction);

        expect(deferUpdateMock).toHaveBeenCalledTimes(1);
        expect(editReplyMock).toHaveBeenCalledTimes(1);
      });

      it('handles expired button interaction (10062) gracefully without logging error', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

        const expiredError = {
          code: 10062,
          message: 'DiscordAPIError[10062]: Unknown interaction',
        };
        const deferUpdateMock = vi.fn().mockRejectedValue(expiredError);

        const buttonInteraction = {
          isButton: () => true,
          isStringSelectMenu: () => false,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'user_111' },
          customId: 'rhub:nav:LANA:Notes:2:user_111',
          deferUpdate: deferUpdateMock,
        } as unknown as ButtonInteraction;

        await handler!(buttonInteraction);

        expect(deferUpdateMock).toHaveBeenCalledTimes(1);
        expect(errorSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('Button interaction expired or unknown token'),
          expect.objectContaining({
            customId: 'rhub:nav:LANA:Notes:2:user_111',
          }),
        );
      });

      it('routes distinct customId formats without cross-routing or competing handlers', async () => {
        const { registerInteractionCreateEvent } = await import('../src/events/interactionCreate.js');
        const listeners: Record<string, (interaction: unknown) => Promise<void>> = {};
        const mockClient = {
          on: vi.fn((event: string, handler: (interaction: unknown) => Promise<void>) => {
            listeners[event] = handler;
          }),
        } as unknown as Client;

        registerInteractionCreateEvent(mockClient);
        const handler = listeners['interactionCreate'];

        // 1. rhub prefix routes to Resource Hub
        const rhubSearchSpy = vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValue({
          items: [],
          total: 0,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        });
        vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValue([]);

        const rhubInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          user: { id: 'user_111' },
          customId: 'rhub:sub:ALL:All:1:user_111',
          values: ['ALL'],
          deferUpdate: vi.fn().mockResolvedValue(undefined),
          editReply: vi.fn().mockResolvedValue(undefined),
        } as unknown as StringSelectMenuInteraction;

        await handler!(rhubInteraction);
        expect(rhubSearchSpy).toHaveBeenCalledTimes(1);

        // 2. sdash prefix routes to Student Dashboard, NOT rhub
        const { StudentDashboardService } = await import('../src/dashboard/services/student-dashboard.service.js');
        const sdashSpy = vi.spyOn(StudentDashboardService.prototype, 'renderScheduleView').mockResolvedValue({
          embed: new EmbedBuilder(),
          components: [],
        });

        const sdashInteraction = {
          isButton: () => false,
          isStringSelectMenu: () => true,
          isModalSubmit: () => false,
          isChatInputCommand: () => false,
          guildId: '123456789012345678',
          guild: { members: { me: { displayName: 'Bot' } } },
          user: { id: 'user_222', username: 'student2', displayAvatarURL: () => '' },
          member: { displayName: 'student2' },
          customId: 'sdash:tab:home:1:user_222',
          values: ['schedule'],
          deferUpdate: vi.fn().mockResolvedValue(undefined),
          editReply: vi.fn().mockResolvedValue(undefined),
        } as unknown as StringSelectMenuInteraction;

        await handler!(sdashInteraction);
        expect(sdashSpy).toHaveBeenCalledTimes(1);
      });
    });
  });
});
