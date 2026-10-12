import { describe, it, expect, vi } from 'vitest';
import {
  PermissionsBitField,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
} from 'discord.js';
import type { Pool } from 'pg';
import { handleAnnouncementCreate } from '../src/commands/announcement-create.js';
import { handleAnnouncementStatus } from '../src/commands/announcement-status.js';
import { handleAnnouncementRetry } from '../src/commands/announcement-retry.js';
import * as permissions from '../src/shared/permissions.js';
import * as poolModule from '../src/database/pool.js';
import { registerInteractionCreateEvent } from '../src/events/interactionCreate.js';

describe('General Announcement Slash Commands & Staff Workflow', () => {
  const staffBitfield = new PermissionsBitField([PermissionFlagsBits.Administrator]);
  const regularBitfield = new PermissionsBitField();

  const staffMember = {
    id: 'staff-user-1',
    user: { id: 'staff-user-1', tag: 'StaffMember#0001' },
    permissions: staffBitfield,
    roles: { cache: new Map() },
  };

  const regularMember = {
    id: 'regular-user-2',
    user: { id: 'regular-user-2', tag: 'RegularMember#0002' },
    permissions: regularBitfield,
    roles: { cache: new Map() },
  };

  const sampleDraftRow = {
    id: 'ann-uuid-1',
    guild_id: 'guild-123',
    creator_id: 'staff-user-1',
    title: 'Midterm Announcement',
    content: 'Midterm schedules are now published.',
    target_channel_id: 'channel-ann',
    channel_message_id: null,
    target_role_id: null,
    dm_broadcast: false,
    status: 'draft',
    channel_status: 'pending',
    channel_error: null,
    total_recipients: 0,
    delivered_count: 0,
    failed_count: 0,
    locked_by: null,
    locked_at: null,
    lease_expires_at: null,
    created_at: new Date(),
    updated_at: new Date(),
  };

  function createMockInteraction(options: Record<string, unknown> = {}, isStaff = true) {
    const bitfield = new PermissionsBitField();
    if (isStaff) {
      bitfield.add(PermissionFlagsBits.Administrator);
    }

    const member = {
      id: staffMember.id,
      user: { id: staffMember.id, tag: 'StaffMember#0001' },
      permissions: bitfield,
      roles: { cache: new Map() },
    };

    const replyMock = vi.fn().mockResolvedValue(undefined);
    const deferReplyMock = vi.fn().mockResolvedValue(undefined);
    const editReplyMock = vi.fn().mockResolvedValue(undefined);
    const deferUpdateMock = vi.fn().mockResolvedValue(undefined);

    return {
      guildId: 'guild-123',
      user: { id: staffMember.id, tag: 'StaffMember#0001' },
      guild: {
        id: 'guild-123',
        ownerId: 'owner-id',
        members: {
          fetchMe: vi.fn().mockResolvedValue({ id: 'bot-id' }),
        },
      },
      member: isStaff ? member : { ...regularMember, permissions: new PermissionsBitField() },
      deferred: false,
      replied: false,
      isRepliable: () => true,
      options: {
        getString: vi.fn((key: string) => (options[key] as string) ?? null),
        getInteger: vi.fn((key: string) => (options[key] as number) ?? null),
        getChannel: vi.fn((key: string) => (options[key] as unknown) ?? null),
        getRole: vi.fn((key: string) => (options[key] as unknown) ?? null),
        getBoolean: vi.fn((key: string) => (options[key] as boolean) ?? null),
      },
      reply: replyMock,
      deferReply: deferReplyMock,
      editReply: editReplyMock,
      deferUpdate: deferUpdateMock,
    };
  }

  describe('/announcement-create command', () => {
    it('rejects execution by non-staff users', async () => {
      const interaction = createMockInteraction({}, false);

      await expect(
        handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction),
      ).rejects.toThrow(/You do not have permission to execute this staff command/);
      expect(interaction.deferReply).not.toHaveBeenCalled();
    });

    it('rejects execution in DM outside a server', async () => {
      const interaction = createMockInteraction();
      interaction.guildId = null as unknown as string;
      interaction.guild = null as unknown as typeof interaction.guild;

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: 'This command can only be used inside a Discord server.',
        }),
      );
    });

    it('creates draft, builds ephemeral preview, and attaches Confirm/Cancel action row', async () => {
      const mockChannel = {
        id: 'channel-ann',
        isTextBased: () => true,
        isSendable: () => true,
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(true),
        }),
      };

      const interaction = createMockInteraction({
        title: 'Midterm Announcement',
        content: 'Midterm schedules are now published.',
        channel: { id: 'channel-ann' },
        dm_broadcast: false,
      });

      (interaction as unknown as { client: unknown }).client = {
        channels: {
          fetch: vi.fn().mockResolvedValue(mockChannel),
        },
      };

      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [sampleDraftRow],
          rowCount: 1,
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.deferReply).toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([expect.any(Object)]),
          components: expect.arrayContaining([expect.any(Object)]),
        }),
      );

      const [replyPayload] = (
        interaction.editReply as unknown as { mock: { calls: Array<[unknown]> } }
      ).mock.calls[0];
      const components = (
        replyPayload as {
          components: Array<{ components: Array<{ data: { custom_id: string } }> }>;
        }
      ).components;
      const buttons = components[0].components;
      expect(buttons[0].data.custom_id).toBe('ann_confirm:ann-uuid-1:staff-user-1');
      expect(buttons[1].data.custom_id).toBe('ann_cancel:ann-uuid-1:staff-user-1');
    });

    it('rejects channel without sendable permissions', async () => {
      const mockChannel = {
        id: 'channel-readonly',
        isTextBased: () => true,
        isSendable: () => true,
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(false), // Missing send/embed perms
        }),
      };

      const interaction = createMockInteraction({
        title: 'Some Title',
        content: 'Some Text Content',
        channel: { id: 'channel-readonly' },
        dm_broadcast: false,
      });

      (interaction as unknown as { client: unknown }).client = {
        channels: { fetch: vi.fn().mockResolvedValue(mockChannel) },
      };

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Missing permissions in <#channel-readonly>'),
        }),
      );
    });

    it('handles member snapshot resolution failure gracefully and does not send buttons', async () => {
      const mockChannel = {
        id: 'channel-ann',
        isTextBased: () => true,
        isSendable: () => true,
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(true),
        }),
      };

      const interaction = createMockInteraction({
        title: 'Midterm Announcement',
        content: 'Midterm schedules are now published.',
        channel: { id: 'channel-ann' },
        dm_broadcast: true,
      });

      (interaction as unknown as { client: unknown }).client = {
        channels: { fetch: vi.fn().mockResolvedValue(mockChannel) },
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            members: {
              fetch: vi
                .fn()
                .mockRejectedValue(new Error('Discord API 500 error fetching guild members')),
            },
          }),
        },
      };

      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [sampleDraftRow],
          rowCount: 1,
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementCreate(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Failed to resolve server member recipient snapshot'),
        }),
      );

      const lastCall = (
        interaction.editReply as unknown as { mock: { calls: Array<[Record<string, unknown>]> } }
      ).mock.calls.at(-1);
      expect(lastCall?.[0].components).toBeUndefined();
    });
  });

  describe('/announcement-status command', () => {
    it('displays status badge, channel delivery state, and recipient breakdown', async () => {
      const interaction = createMockInteraction({
        announcement_id: 'ann-uuid-1',
      });

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [
                {
                  ...sampleDraftRow,
                  status: 'completed',
                  channel_status: 'delivered',
                  channel_message_id: 'msg-999',
                  dm_broadcast: true,
                },
              ],
              rowCount: 1,
            });
          }
          if (sql.includes('FROM announcement_deliveries')) {
            return Promise.resolve({
              rows: [
                {
                  total: '50',
                  pending: '0',
                  delivered: '48',
                  failed: '2',
                  opted_out: '5',
                  skipped: '1',
                },
              ],
              rowCount: 1,
            });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementStatus(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.deferReply).toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([expect.any(Object)]),
        }),
      );

      const [reply] = (interaction.editReply as unknown as { mock: { calls: Array<[unknown]> } })
        .mock.calls[0];
      const embedData = (
        reply as {
          embeds: Array<{
            data: { title: string; fields: Array<{ name: string; value: string }> };
          }>;
        }
      ).embeds[0].data;
      expect(embedData.title).toContain('Midterm Announcement');

      const statusField = embedData.fields.find((f) => f.name === 'Status');
      expect(statusField?.value).toContain('COMPLETED');

      const channelField = embedData.fields.find((f) => f.name === 'Channel Publication');
      expect(channelField?.value).toContain('Delivered');

      const breakdownField = embedData.fields.find((f) => f.name === '📨 DM Delivery Breakdown');
      expect(breakdownField?.value).toContain('Delivered**: 48');
      expect(breakdownField?.value).toContain('Failed**: 2');
    });

    it('returns error when announcement is not found in server', async () => {
      const interaction = createMockInteraction({
        announcement_id: 'non-existent-id',
      });

      const mockPool = {
        query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementStatus(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('was not found in this server'),
        }),
      );
    });
  });

  describe('/announcement-retry command', () => {
    it('rejects retrying an announcement actively in processing state', async () => {
      const interaction = createMockInteraction({
        announcement_id: 'ann-uuid-1',
        retry_channel: true,
      });

      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [{ ...sampleDraftRow, status: 'processing' }],
          rowCount: 1,
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementRetry(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'currently being actively processed by the background dispatcher',
          ),
        }),
      );
    });

    it('rejects retry if there are no failed recipients or failed channel publications', async () => {
      const interaction = createMockInteraction({
        announcement_id: 'ann-uuid-1',
        retry_channel: true,
      });

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, status: 'completed', channel_status: 'delivered' }],
              rowCount: 1,
            });
          }
          if (sql.includes("AND d.status = 'failed'")) {
            return Promise.resolve({ rows: [], rowCount: 0 }); // 0 failed
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementRetry(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'has no eligible failed recipients or failed channel publications to retry',
          ),
        }),
      );
    });

    it('atomically resets failed recipients and transitions status to queued', async () => {
      const interaction = createMockInteraction({
        announcement_id: 'ann-uuid-1',
        retry_channel: true,
      });

      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [{ ...sampleDraftRow, status: 'failed', channel_status: 'failed' }],
            rowCount: 1,
          }) // SELECT FOR UPDATE
          .mockResolvedValueOnce({ rowCount: 4 }) // UPDATE deliveries SET status = 'pending'
          .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE announcements SET status = 'queued'
          .mockResolvedValueOnce({}), // COMMIT
        release: vi.fn(),
      };

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, status: 'failed', channel_status: 'failed' }],
              rowCount: 1,
            });
          }
          if (sql.includes("AND d.status = 'failed'")) {
            return Promise.resolve({
              rows: [{ user_id: 'u1' }, { user_id: 'u2' }],
              rowCount: 2,
            });
          }
          return Promise.resolve({ rows: [] });
        }),
        connect: vi.fn().mockResolvedValue(mockClient),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementRetry(interaction as unknown as ChatInputCommandInteraction);

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([expect.any(Object)]),
        }),
      );
    });

    it('handles database race when announcement is claimed by dispatcher during retry transaction', async () => {
      const interaction = createMockInteraction({
        announcement_id: 'ann-uuid-1',
        retry_channel: true,
      });

      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [{ ...sampleDraftRow, status: 'processing' }], // Caught actively processing under lock
            rowCount: 1,
          })
          .mockResolvedValueOnce({}), // ROLLBACK
        release: vi.fn(),
      };

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, status: 'failed', channel_status: 'failed' }],
              rowCount: 1,
            });
          }
          if (sql.includes("AND d.status = 'failed'")) {
            return Promise.resolve({
              rows: [{ user_id: 'u1' }],
              rowCount: 1,
            });
          }
          return Promise.resolve({ rows: [] });
        }),
        connect: vi.fn().mockResolvedValue(mockClient),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      await handleAnnouncementRetry(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'Cannot retry announcement while active dispatch is in progress',
          ),
        }),
      );
    });
  });

  describe('Component interaction confirmation and cancellation routing', () => {
    it('confirms draft and transitions to queued atomically when clicked by authoring staff', async () => {
      let registeredListener: ((interaction: unknown) => Promise<void>) | null = null;
      const fakeClient = {
        on: vi.fn().mockImplementation((event: string, handler: (i: unknown) => Promise<void>) => {
          if (event === 'interactionCreate') {
            registeredListener = handler;
          }
        }),
      };

      registerInteractionCreateEvent(fakeClient as unknown as import('discord.js').Client);
      expect(registeredListener).not.toBeNull();

      vi.spyOn(permissions, 'isAuthorizedStaff').mockReturnValue(true);

      const buttonInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: 'guild-123',
        guild: { id: 'guild-123', ownerId: 'owner-id' },
        customId: 'ann_confirm:ann-uuid-1:staff-user-1',
        user: { id: 'staff-user-1', tag: 'Staff#0001' },
        member: staffMember,
        deferred: false,
        replied: false,
        deferUpdate: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined),
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, status: 'draft' }],
              rowCount: 1,
            });
          }
          if (sql.includes('SET status = $1')) {
            return Promise.resolve({ rowCount: 1 });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      if (registeredListener) {
        await (registeredListener as (i: unknown) => Promise<void>)(buttonInteraction);
      }

      expect(buttonInteraction.deferUpdate).toHaveBeenCalled();
      expect(buttonInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([expect.any(Object)]),
          components: [],
        }),
      );
    });

    it('rejects confirmation click by a different staff member', async () => {
      let registeredListener: ((interaction: unknown) => Promise<void>) | null = null;
      const fakeClient = {
        on: vi.fn().mockImplementation((event: string, handler: (i: unknown) => Promise<void>) => {
          if (event === 'interactionCreate') {
            registeredListener = handler;
          }
        }),
      };

      registerInteractionCreateEvent(fakeClient as unknown as import('discord.js').Client);

      const otherStaffInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: 'guild-123',
        guild: { id: 'guild-123', ownerId: 'owner-id' },
        customId: 'ann_confirm:ann-uuid-1:staff-user-1',
        user: { id: 'other-staff-999', tag: 'OtherStaff#9999' },
        member: regularMember,
        deferred: false,
        replied: false,
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      if (registeredListener) {
        await (registeredListener as (i: unknown) => Promise<void>)(otherStaffInteraction);
      }

      expect(otherStaffInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'Only the staff member who composed this draft can submit it',
          ),
        }),
      );
    });

    it('cancels draft and transitions to cancelled status', async () => {
      let registeredListener: ((interaction: unknown) => Promise<void>) | null = null;
      const fakeClient = {
        on: vi.fn().mockImplementation((event: string, handler: (i: unknown) => Promise<void>) => {
          if (event === 'interactionCreate') {
            registeredListener = handler;
          }
        }),
      };

      registerInteractionCreateEvent(fakeClient as unknown as import('discord.js').Client);

      vi.spyOn(permissions, 'isAuthorizedStaff').mockReturnValue(true);

      const cancelInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: 'guild-123',
        guild: { id: 'guild-123', ownerId: 'owner-id' },
        customId: 'ann_cancel:ann-uuid-1:staff-user-1',
        user: { id: 'staff-user-1', tag: 'Staff#0001' },
        member: staffMember,
        deferred: false,
        replied: false,
        deferUpdate: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined),
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, status: 'draft' }],
              rowCount: 1,
            });
          }
          if (sql.includes('SET status = $1')) {
            return Promise.resolve({ rowCount: 1 });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      if (registeredListener) {
        await (registeredListener as (i: unknown) => Promise<void>)(cancelInteraction);
      }

      expect(cancelInteraction.deferUpdate).toHaveBeenCalled();
      expect(cancelInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([expect.any(Object)]),
          components: [],
        }),
      );
    });

    it('rejects duplicate confirmation or stale button click when status is no longer draft', async () => {
      let registeredListener: ((interaction: unknown) => Promise<void>) | null = null;
      const fakeClient = {
        on: vi.fn().mockImplementation((event: string, handler: (i: unknown) => Promise<void>) => {
          if (event === 'interactionCreate') {
            registeredListener = handler;
          }
        }),
      };

      registerInteractionCreateEvent(fakeClient as unknown as import('discord.js').Client);
      vi.spyOn(permissions, 'isAuthorizedStaff').mockReturnValue(true);

      const duplicateInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: 'guild-123',
        guild: { id: 'guild-123', ownerId: 'owner-id' },
        customId: 'ann_confirm:ann-uuid-1:staff-user-1',
        user: { id: 'staff-user-1', tag: 'Staff#0001' },
        member: staffMember,
        deferred: false,
        replied: false,
        deferUpdate: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined),
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, status: 'draft' }],
              rowCount: 1,
            });
          }
          if (sql.includes("status = 'draft'")) {
            // Already updated or concurrent execution won the race
            return Promise.resolve({ rowCount: 0 });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      if (registeredListener) {
        await (registeredListener as (i: unknown) => Promise<void>)(duplicateInteraction);
      }

      expect(duplicateInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'This announcement is no longer a draft or was already updated by another interaction',
          ),
        }),
      );
    });

    it('rejects button interaction when database record creator does not match caller', async () => {
      let registeredListener: ((interaction: unknown) => Promise<void>) | null = null;
      const fakeClient = {
        on: vi.fn().mockImplementation((event: string, handler: (i: unknown) => Promise<void>) => {
          if (event === 'interactionCreate') {
            registeredListener = handler;
          }
        }),
      };

      registerInteractionCreateEvent(fakeClient as unknown as import('discord.js').Client);
      vi.spyOn(permissions, 'isAuthorizedStaff').mockReturnValue(true);

      // CustomId matches caller user id, but DB record has a different creator
      const spoofedInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: 'guild-123',
        guild: { id: 'guild-123', ownerId: 'owner-id' },
        customId: 'ann_confirm:ann-uuid-1:staff-user-1',
        user: { id: 'staff-user-1', tag: 'Staff#0001' },
        member: staffMember,
        deferred: false,
        replied: false,
        deferUpdate: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined),
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('FROM announcements')) {
            return Promise.resolve({
              rows: [{ ...sampleDraftRow, creator_id: 'real-author-999' }],
              rowCount: 1,
            });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

      if (registeredListener) {
        await (registeredListener as (i: unknown) => Promise<void>)(spoofedInteraction);
      }

      expect(spoofedInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'Only the staff member who composed this draft can submit it',
          ),
        }),
      );
    });

    it('rejects button interaction by unauthorized non-staff user', async () => {
      let registeredListener: ((interaction: unknown) => Promise<void>) | null = null;
      const fakeClient = {
        on: vi.fn().mockImplementation((event: string, handler: (i: unknown) => Promise<void>) => {
          if (event === 'interactionCreate') {
            registeredListener = handler;
          }
        }),
      };

      registerInteractionCreateEvent(fakeClient as unknown as import('discord.js').Client);
      vi.spyOn(permissions, 'isAuthorizedStaff').mockReturnValue(false);

      const unauthorizedInteraction = {
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isChatInputCommand: () => false,
        isRepliable: () => true,
        guildId: 'guild-123',
        guild: { id: 'guild-123', ownerId: 'owner-id' },
        customId: 'ann_confirm:ann-uuid-1:regular-user-2',
        user: { id: 'regular-user-2', tag: 'Regular#0002' },
        member: regularMember,
        deferred: false,
        replied: false,
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      if (registeredListener) {
        await (registeredListener as (i: unknown) => Promise<void>)(unauthorizedInteraction);
      }

      expect(unauthorizedInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(
            'You do not have permission to execute this staff command',
          ),
        }),
      );
    });
  });
});
