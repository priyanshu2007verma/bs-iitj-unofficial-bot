import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import {
  ChannelType,
  ChatInputCommandInteraction,
  Message,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  TextChannel,
  Guild,
  ButtonInteraction,
  Client,
} from 'discord.js';
import { LeaderboardPanelRepository } from '../src/economy/repositories/leaderboard-panel.repository.js';
import { LeaderboardPanelService } from '../src/economy/services/leaderboard-panel.service.js';
import { EconomyService } from '../src/economy/services/economy.service.js';
import { handleBucksLeaderboard } from '../src/commands/bucks-leaderboard.js';
import { LEADERBOARD_REFRESH_BUTTON_ID, LeaderboardPanelConfig } from '../src/economy/types.js';

describe('Persistent Bucks Leaderboard Panel System', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;
  let panelRepo: LeaderboardPanelRepository;
  let economyService: EconomyService;
  let panelService: LeaderboardPanelService;

  const sampleGuildId = '1538571109430075432';
  const sampleChannelId = '1538622874586321037';
  const sampleMessageId = '999888777666555444';
  const sampleStaffId = '111111111111111111';

  beforeEach(() => {
    vi.restoreAllMocks();
    queryMock = vi.fn();
    fakePool = { query: queryMock } as unknown as pg.Pool;
    panelRepo = new LeaderboardPanelRepository(fakePool);
    economyService = new EconomyService();
    panelService = new LeaderboardPanelService(panelRepo, economyService);
  });

  describe('1. LeaderboardPanelRepository', () => {
    it('returns panel configuration when found', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            guild_id: sampleGuildId,
            channel_id: sampleChannelId,
            message_id: sampleMessageId,
            created_at: '2026-11-01T00:00:00Z',
            updated_at: '2026-11-01T00:00:00Z',
          },
        ],
      });

      const panel = await panelRepo.getPanel(sampleGuildId);
      expect(panel).not.toBeNull();
      expect(panel?.guildId).toBe(sampleGuildId);
      expect(panel?.channelId).toBe(sampleChannelId);
      expect(panel?.messageId).toBe(sampleMessageId);
      expect(panel?.createdAt).toBeInstanceOf(Date);
    });

    it('returns null when no panel is registered for a guild', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] });
      const panel = await panelRepo.getPanel(sampleGuildId);
      expect(panel).toBeNull();
    });

    it('upserts a panel configuration enforcing one panel per guild', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            guild_id: sampleGuildId,
            channel_id: sampleChannelId,
            message_id: sampleMessageId,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      const panel = await panelRepo.upsertPanel(sampleGuildId, sampleChannelId, sampleMessageId);
      expect(panel.guildId).toBe(sampleGuildId);
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(queryMock.mock.calls[0][0]).toContain('ON CONFLICT (guild_id)');
    });

    it('deletes a panel record for a guild', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });
      const deleted = await panelRepo.deletePanel(sampleGuildId);
      expect(deleted).toBe(true);
      expect(queryMock.mock.calls[0][0]).toContain('DELETE FROM bucks_leaderboard_panels');
    });

    it('retrieves all panels across guilds for auto-refresh', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            guild_id: 'guild-1',
            channel_id: 'chan-1',
            message_id: 'msg-1',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          {
            guild_id: 'guild-2',
            channel_id: 'chan-2',
            message_id: 'msg-2',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      const panels = await panelRepo.getAllPanels();
      expect(panels.length).toBe(2);
      expect(panels[0].guildId).toBe('guild-1');
      expect(panels[1].guildId).toBe('guild-2');
    });
  });

  describe('2. Panel Rendering and Payload', () => {
    it('renders top 10 members with medals and formatted balances', async () => {
      const mockGuild = {
        name: 'IITJ BS Community',
        iconURL: () => 'https://cdn.discordapp.com/icons/sample.png',
        members: {
          cache: new Map([
            ['u1', { displayName: 'Alice', user: { username: 'alice' } }],
            ['u2', { displayName: 'Bob', user: { username: 'bob' } }],
            ['u3', { displayName: 'Charlie', user: { username: 'charlie' } }],
          ]),
          fetch: vi.fn(),
        },
      } as unknown as Guild;

      const entries = [
        { userId: 'u1', balance: 5000n, rank: 1 },
        { userId: 'u2', balance: 3500n, rank: 2 },
        { userId: 'u3', balance: 2000n, rank: 3 },
        { userId: 'u4', balance: 1000n, rank: 4 },
      ];

      const { embed, components } = await panelService.renderLeaderboardPayload(mockGuild, entries);

      expect(embed.data.title).toContain('BUCKS LEADERBOARD');
      expect(embed.data.description).toContain('🥇 • **Alice** — `B$5,000`');
      expect(embed.data.description).toContain('🥈 • **Bob** — `B$3,500`');
      expect(embed.data.description).toContain('🥉 • **Charlie** — `B$2,000`');
      expect(embed.data.description).toContain('🏅 **#4** • **<@u4>** — `B$1,000`');
      expect(components.length).toBe(1);
      expect(components[0].components[0].data).toMatchObject({
        custom_id: LEADERBOARD_REFRESH_BUTTON_ID,
        label: 'Refresh Leaderboard',
      });
    });

    it('renders empty leaderboard state gracefully', async () => {
      const mockGuild = {
        name: 'IITJ BS Community',
        iconURL: () => null,
        members: { cache: new Map(), fetch: vi.fn() },
      } as unknown as Guild;

      const { embed } = await panelService.renderLeaderboardPayload(mockGuild, []);
      expect(embed.data.description).toContain('No members have active Bucks accounts');
    });
  });

  describe('3. Setup, Relocation, and Re-creation Logic', () => {
    function createMockTextChannel(permissionsValid = true) {
      const permissions = {
        has: vi.fn((bit: bigint) => {
          if (!permissionsValid) return false;
          return (
            bit === PermissionFlagsBits.ViewChannel ||
            bit === PermissionFlagsBits.SendMessages ||
            bit === PermissionFlagsBits.EmbedLinks
          );
        }),
      };

      const send = vi.fn();
      const messages = {
        fetch: vi.fn(),
      };

      return {
        id: sampleChannelId,
        type: ChannelType.GuildText,
        permissionsFor: vi.fn().mockReturnValue(permissions),
        send,
        messages,
      } as unknown as TextChannel;
    }

    it('rejects setup when bot lacks permissions in target channel', async () => {
      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: { me: { id: 'bot_id' } },
      } as unknown as Guild;

      const channel = createMockTextChannel(false);

      await expect(panelService.setupPanel(mockGuild, channel)).rejects.toThrow(
        /Missing permissions in/,
      );
    });

    it('deploys a new panel when none exists', async () => {
      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: { me: { id: 'bot_id' }, cache: new Map() },
      } as unknown as Guild;

      const channel = createMockTextChannel(true);
      const fakeMsg = { id: 'new_msg_id', url: 'https://discord.com/msg' } as Message;
      channel.send = vi.fn().mockResolvedValue(fakeMsg);

      vi.spyOn(panelRepo, 'getPanel').mockResolvedValueOnce(null);
      vi.spyOn(panelRepo, 'upsertPanel').mockResolvedValueOnce({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        messageId: 'new_msg_id',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(economyService, 'getLeaderboard').mockResolvedValueOnce([]);

      const result = await panelService.setupPanel(mockGuild, channel);
      expect(result.action).toBe('created');
      expect(channel.send).toHaveBeenCalledTimes(1);
      expect(panelRepo.upsertPanel).toHaveBeenCalledWith(
        sampleGuildId,
        sampleChannelId,
        'new_msg_id',
      );
    });

    it('edits existing message when setup is run on the same channel', async () => {
      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: { me: { id: 'bot_id' }, cache: new Map() },
      } as unknown as Guild;

      const channel = createMockTextChannel(true);
      const existingMsg = {
        id: sampleMessageId,
        edit: vi.fn().mockResolvedValue(undefined),
      } as unknown as Message;
      channel.messages.fetch = vi.fn().mockResolvedValue(existingMsg);

      vi.spyOn(panelRepo, 'getPanel').mockResolvedValueOnce({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        messageId: sampleMessageId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(panelRepo, 'upsertPanel').mockResolvedValueOnce(
        {} as unknown as LeaderboardPanelConfig,
      );
      vi.spyOn(economyService, 'getLeaderboard').mockResolvedValueOnce([]);

      const result = await panelService.setupPanel(mockGuild, channel);
      expect(result.action).toBe('updated');
      expect(existingMsg.edit).toHaveBeenCalledTimes(1);
      expect(channel.send).not.toHaveBeenCalled();
    });

    it('cleans up old message and posts in new channel when relocating panel', async () => {
      const oldChannelId = '111111111111111111';
      const oldMsg = { delete: vi.fn().mockResolvedValue(undefined) };
      const oldChannel = {
        type: ChannelType.GuildText,
        messages: { fetch: vi.fn().mockResolvedValue(oldMsg) },
      };

      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: { me: { id: 'bot_id' }, cache: new Map() },
        channels: { fetch: vi.fn().mockResolvedValue(oldChannel) },
      } as unknown as Guild;

      const targetChannel = createMockTextChannel(true);
      const newMsg = { id: 'relocated_msg_id' } as Message;
      targetChannel.send = vi.fn().mockResolvedValue(newMsg);

      vi.spyOn(panelRepo, 'getPanel').mockResolvedValueOnce({
        guildId: sampleGuildId,
        channelId: oldChannelId,
        messageId: sampleMessageId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(panelRepo, 'upsertPanel').mockResolvedValueOnce(
        {} as unknown as LeaderboardPanelConfig,
      );
      vi.spyOn(economyService, 'getLeaderboard').mockResolvedValueOnce([]);

      const result = await panelService.setupPanel(mockGuild, targetChannel);
      expect(result.action).toBe('created');
      expect(oldMsg.delete).toHaveBeenCalledTimes(1);
      expect(targetChannel.send).toHaveBeenCalledTimes(1);
    });

    it('safely recreates message on refresh if previous message was deleted', async () => {
      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: { cache: new Map() },
        channels: { fetch: vi.fn() },
      } as unknown as Guild;

      const channel = createMockTextChannel(true);
      mockGuild.channels.fetch = vi.fn().mockResolvedValue(channel);
      // message fetch throws (deleted message)
      channel.messages.fetch = vi.fn().mockRejectedValue(new Error('Unknown Message'));
      const newMsg = { id: 'recreated_msg_id' } as Message;
      channel.send = vi.fn().mockResolvedValue(newMsg);

      vi.spyOn(panelRepo, 'getPanel').mockResolvedValueOnce({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        messageId: sampleMessageId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(panelRepo, 'upsertPanel').mockResolvedValueOnce(
        {} as unknown as LeaderboardPanelConfig,
      );
      vi.spyOn(economyService, 'getLeaderboard').mockResolvedValueOnce([]);

      const res = await panelService.refreshPanel(mockGuild);
      expect(res.id).toBe('recreated_msg_id');
      expect(channel.send).toHaveBeenCalledTimes(1);
      expect(panelRepo.upsertPanel).toHaveBeenCalledWith(
        sampleGuildId,
        sampleChannelId,
        'recreated_msg_id',
      );
    });
  });

  describe('4. Button Interaction and Spam Cooldown', () => {
    it('applies a 15-second spam cooldown to refresh button clicks', async () => {
      const interaction = {
        guild: { id: sampleGuildId } as Guild,
        reply: vi.fn().mockResolvedValue(undefined),
        deferUpdate: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      vi.spyOn(panelService, 'refreshPanel').mockResolvedValue({} as Message);

      // First click succeeds
      await panelService.handleRefreshButton(interaction);
      expect(interaction.deferUpdate).toHaveBeenCalledTimes(1);

      // Rapid second click within 15 seconds hits cooldown
      const secondInteraction = {
        guild: { id: sampleGuildId } as Guild,
        reply: vi.fn().mockResolvedValue(undefined),
        deferUpdate: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      await panelService.handleRefreshButton(secondInteraction);
      expect(secondInteraction.reply).toHaveBeenCalledTimes(1);
      expect(secondInteraction.reply).toHaveBeenCalledWith({
        content: expect.stringContaining('Please wait'),
        flags: MessageFlags.Ephemeral,
      });
      expect(secondInteraction.deferUpdate).not.toHaveBeenCalled();
    });
  });

  describe('5. Auto-Refresh Concurrency Protection', () => {
    it('prevents overlapping refresh cycles when cycle is in progress', async () => {
      const fakeClient = {
        guilds: { fetch: vi.fn() },
      } as unknown as Client;

      vi.spyOn(panelRepo, 'getAllPanels').mockImplementation(async () => {
        // simulate slow DB query
        await new Promise((r) => setTimeout(r, 50));
        return [];
      });

      // Launch two concurrent refresh cycles
      const p1 = panelService.refreshAllPanels(fakeClient);
      const p2 = panelService.refreshAllPanels(fakeClient);

      await Promise.all([p1, p2]);
      // Only 1 cycle should have executed DB query
      expect(panelRepo.getAllPanels).toHaveBeenCalledTimes(1);
    });
  });

  describe('6. Slash Command Staff Permissions and Subcommands', () => {
    function createMockStaffInteraction(
      subcommand: string,
      isStaff = true,
      channelType = ChannelType.GuildText,
    ) {
      const bitfield = new PermissionsBitField();
      if (isStaff) {
        bitfield.add(PermissionFlagsBits.ManageGuild);
      }

      const reply = vi.fn().mockResolvedValue(undefined);
      const deferReply = vi.fn().mockResolvedValue(undefined);
      const editReply = vi.fn().mockResolvedValue(undefined);

      return {
        id: 'interaction_id',
        guildId: sampleGuildId,
        guild: {
          id: sampleGuildId,
          ownerId: 'owner_id',
        } as unknown as Guild,
        member: {
          id: sampleStaffId,
          permissions: bitfield,
          roles: { cache: new Map() },
        },
        user: { id: sampleStaffId },
        options: {
          getSubcommand: () => subcommand,
          getChannel: (_name: string) => ({
            id: sampleChannelId,
            type: channelType,
            permissionsFor: () => ({
              has: () => true,
            }),
            send: vi.fn().mockResolvedValue({ id: 'msg_1', url: 'https://discord.com/msg' }),
            messages: { fetch: vi.fn().mockResolvedValue(null) },
          }),
        },
        reply,
        deferReply,
        editReply,
      } as unknown as ChatInputCommandInteraction;
    }

    it('rejects non-staff members from running /bucks-leaderboard', async () => {
      const nonStaff = createMockStaffInteraction('setup', false);
      await expect(handleBucksLeaderboard(nonStaff)).rejects.toThrow(
        /Administrator or Manage Server permission required/,
      );
    });

    it('executes setup subcommand successfully for staff', async () => {
      const interaction = createMockStaffInteraction('setup', true);
      vi.spyOn(LeaderboardPanelService.prototype, 'setupPanel').mockResolvedValueOnce({
        message: { url: 'https://discord.com/msg' } as unknown as Message,
        action: 'created',
      });

      await handleBucksLeaderboard(interaction);
      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith({
        content: expect.stringContaining('Deployed new permanent leaderboard panel'),
      });
    });

    it('executes refresh subcommand successfully for staff', async () => {
      const interaction = createMockStaffInteraction('refresh', true);
      vi.spyOn(LeaderboardPanelService.prototype, 'refreshPanel').mockResolvedValueOnce({
        url: 'https://discord.com/msg',
      } as unknown as Message);

      await handleBucksLeaderboard(interaction);
      expect(interaction.editReply).toHaveBeenCalledWith({
        content: expect.stringContaining('Leaderboard panel refreshed successfully'),
      });
    });

    it('executes remove subcommand successfully for staff', async () => {
      const interaction = createMockStaffInteraction('remove', true);
      vi.spyOn(LeaderboardPanelService.prototype, 'removePanel').mockResolvedValueOnce(true);

      await handleBucksLeaderboard(interaction);
      expect(interaction.editReply).toHaveBeenCalledWith({
        content: expect.stringContaining('The permanent Bucks leaderboard panel has been removed'),
      });
    });
  });
});
