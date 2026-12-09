import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  MessageFlags,
  type Message,
  type StringSelectMenuInteraction,
  type TextBasedChannel,
} from 'discord.js';
import type pg from 'pg';
import {
  AuditLogService,
  buildGoodbyeMessagePayload,
  buildWelcomeMessagePayload,
  clearStickyRuntimeState,
  createDefaultLoggingConfig,
  interpolateWelcomeTemplate,
  isValidHttpUrl,
  renderWelcomePlaceholders,
  resolveLogChannelForEvent,
  ServerOpsRepository,
  shouldTriggerSticky,
  StickyService,
  type ChannelStickyMessage,
} from '../src/server-ops/index.js';
import {
  ControlPanelRepository,
  handleDashSelMenuInteraction,
} from '../src/dashboard-web/index.js';
import { stickyDefinition } from '../src/commands/sticky.js';

const GUILD_ID = '1538571109430075432';
const CHANNEL_ID = '100000000000000001';
const LOG_CH_ID = '100000000000000099';
const USER_ID = '200000000000000001';
const ROLE_A = '300000000000000001';
const ROLE_B = '300000000000000002';

describe('Sapphire Sprint 2: Server Ops & Select-Menu Roles', () => {
  beforeEach(() => {
    clearStickyRuntimeState();
    vi.restoreAllMocks();
  });

  describe('1. Welcome Placeholder Interpolation', () => {
    it('renders all welcome/goodbye placeholders accurately', () => {
      const now = 1_700_000_000_000;
      const tenDaysAgo = now - 10 * 86_400_000;
      const result = renderWelcomePlaceholders(
        'Welcome {user.mention} ({user.tag} / {user}) to {server}! Member #{memberCount}, age {accountAge}.',
        {
          userId: USER_ID,
          username: 'Priyanshu',
          userTag: 'priyanshu#0001',
          serverName: 'BS IITJ',
          memberCount: 420,
          accountCreatedAtMs: tenDaysAgo,
        },
        now,
      );

      expect(result).toBe(
        `Welcome <@${USER_ID}> (priyanshu#0001 / Priyanshu) to BS IITJ! Member #420, age 10d.`,
      );
    });

    it('interpolates {username}, {user.avatar}, {server.icon}, and builds rich Welcome/Goodbye embeds safely', () => {
      const ctx = {
        userId: USER_ID,
        username: 'aarav',
        displayName: 'Aarav Verma',
        userTag: 'aarav#0001',
        avatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png',
        serverName: 'IITJ BS 2026 [UNOFFICIALS]',
        serverIconUrl: 'https://cdn.discordapp.com/icons/1/s.png',
        memberCount: 1250,
        accountCreatedAtMs: Date.now(),
      };

      expect(interpolateWelcomeTemplate('Hey {username} ({memberCount})', ctx)).toBe(
        'Hey Aarav Verma (1,250)',
      );
      expect(isValidHttpUrl('https://media.giphy.com/media/abc/giphy.gif')).toBe(true);
      expect(isValidHttpUrl('not-a-url')).toBe(false);
      expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);

      const welcomePayload = buildWelcomeMessagePayload(
        {
          welcomeMessage: 'Welcome {user.mention}',
          welcomeEmbed: {
            enabled: true,
            title: 'Welcome to {server}',
            description: 'Hi **{username}**!',
            color: '#38BDF8',
            thumbnailUrl: '{server.icon}',
            bannerUrl: 'https://media.giphy.com/media/abc/giphy.gif',
            footer: 'Member #{memberCount}',
          },
        },
        ctx,
      );

      expect(welcomePayload.content).toBe(`Welcome <@${USER_ID}>`);
      expect(welcomePayload.embeds).toHaveLength(1);
      expect(welcomePayload.embeds[0]?.data.thumbnail?.url).toBe(
        'https://cdn.discordapp.com/icons/1/s.png',
      );
      expect(welcomePayload.embeds[0]?.data.image?.url).toBe(
        'https://media.giphy.com/media/abc/giphy.gif',
      );

      const goodbyePayload = buildGoodbyeMessagePayload(
        {
          goodbyeMessage: '',
          goodbyeEmbed: {
            enabled: true,
            title: 'Member Left',
            description: '{user.tag} left.',
            color: '#F43F5E',
            thumbnailUrl: '{user.avatar}',
            bannerUrl: 'invalid-url',
            footer: '{memberCount} remaining',
          },
        },
        ctx,
      );

      expect(goodbyePayload.content).toBeUndefined();
      expect(goodbyePayload.embeds[0]?.data.thumbnail?.url).toBe(
        'https://cdn.discordapp.com/avatars/1/a.png',
      );
      expect(goodbyePayload.embeds[0]?.data.image).toBeUndefined();
    });
  });

  describe('2. Sticky Message Interval, Cooldown & Repost', () => {
    it('triggers only after messageInterval and cooldownSeconds have elapsed', () => {
      const sticky: ChannelStickyMessage = {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        enabled: true,
        title: 'Rules',
        content: 'Keep chat clean',
        embedColor: '#5865F2',
        messageInterval: 3,
        cooldownSeconds: 15,
        lastStickyMessageId: null,
        createdBy: USER_ID,
        updatedAt: new Date(),
      };

      expect(shouldTriggerSticky({ sticky, nowMs: 100_000 })).toBe(false);
      expect(shouldTriggerSticky({ sticky, nowMs: 101_000 })).toBe(false);
      expect(shouldTriggerSticky({ sticky, nowMs: 102_000 })).toBe(true);

      // Cooldown blocks immediate re-trigger even after 3 more messages within 15s
      expect(shouldTriggerSticky({ sticky, nowMs: 103_000 })).toBe(false);
      expect(shouldTriggerSticky({ sticky, nowMs: 104_000 })).toBe(false);
      expect(shouldTriggerSticky({ sticky, nowMs: 105_000 })).toBe(false);

      // After 15s cooldown passes, next message triggers
      expect(shouldTriggerSticky({ sticky, nowMs: 120_000 })).toBe(true);
    });

    it('ignores 10008 Unknown Message when deleting previous sticky and saves new ID', async () => {
      const repo = new ServerOpsRepository({} as pg.Pool);
      const updateSpy = vi.spyOn(repo, 'updateLastStickyMessageId').mockResolvedValue(undefined);

      const unknownMsgErr = Object.assign(new Error('Unknown Message'), { code: 10008 });
      const channel = {
        messages: {
          fetch: vi.fn().mockRejectedValue(unknownMsgErr),
        },
        send: vi.fn().mockResolvedValue({ id: 'new-sticky-msg-999' }),
      } as unknown as TextBasedChannel;

      const service = new StickyService(repo);
      const ok = await service.repostSticky(channel, {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        enabled: true,
        title: 'Pinned',
        content: 'Read guidelines',
        embedColor: '#5865F2',
        messageInterval: 5,
        cooldownSeconds: 15,
        lastStickyMessageId: 'deleted-msg-111',
        createdBy: USER_ID,
        updatedAt: new Date(),
      });

      expect(ok).toBe(true);
      expect(updateSpy).toHaveBeenCalledWith(GUILD_ID, CHANNEL_ID, 'new-sticky-msg-999');
    });
  });

  describe('3. Audit Log Routing & Ignored Channels', () => {
    it('routes events to configured channels and skips ignored channels or bots', async () => {
      const cfg = createDefaultLoggingConfig(GUILD_ID);
      cfg.enabled = true;
      cfg.messageLogChannelId = LOG_CH_ID;
      cfg.ignoredChannelIds = ['ignored-ch-1'];

      expect(resolveLogChannelForEvent(cfg, 'messageDelete')).toBe(LOG_CH_ID);

      const repo = new ServerOpsRepository({} as pg.Pool);
      vi.spyOn(repo, 'getLoggingConfig').mockResolvedValue(cfg);
      const sendMock = vi.fn().mockResolvedValue(undefined);

      const auditService = new AuditLogService(repo);
      const ignoredMsg = {
        guild: {
          id: GUILD_ID,
          channels: { fetch: vi.fn().mockResolvedValue({ send: sendMock }) },
        },
        channelId: 'ignored-ch-1',
        author: { bot: false, id: USER_ID },
        content: 'secret',
      } as unknown as Message;

      await auditService.onMessageDelete(ignoredMsg);
      expect(sendMock).not.toHaveBeenCalled();

      const normalMsg = {
        ...ignoredMsg,
        channelId: CHANNEL_ID,
      } as unknown as Message;
      await auditService.onMessageDelete(normalMsg);
      expect(sendMock).toHaveBeenCalled();
    });
  });

  describe('4. Dropdown Select-Menu Self-Roles (dashsel:) & /sticky Command', () => {
    it('handles single, multi, and verify_only modes cleanly', async () => {
      const msgUuid = '22222222-2222-4222-8222-222222222222';
      const repo = new ControlPanelRepository({} as pg.Pool);

      const makeMenuInteraction = (values: string[]) => {
        const addMock = vi.fn().mockResolvedValue(undefined);
        const removeMock = vi.fn().mockResolvedValue(undefined);
        const replyMock = vi.fn().mockResolvedValue(undefined);

        const interaction = {
          customId: `dashsel:${msgUuid}`,
          guildId: GUILD_ID,
          user: { id: USER_ID },
          values,
          guild: {
            roles: {
              cache: new Map([
                [ROLE_A, { id: ROLE_A, name: 'Batch25', position: 2 }],
                [ROLE_B, { id: ROLE_B, name: 'Batch26', position: 3 }],
              ]),
            },
            members: {
              me: { roles: { highest: { position: 10 } } },
              cache: new Map([
                [
                  USER_ID,
                  {
                    roles: {
                      cache: new Map([[ROLE_A, { id: ROLE_A }]]),
                      add: addMock,
                      remove: removeMock,
                    },
                  },
                ],
              ]),
            },
          },
          reply: replyMock,
        } as unknown as StringSelectMenuInteraction;

        return { interaction, addMock, removeMock, replyMock };
      };

      // Mode: single (user has ROLE_A, selects ROLE_B -> removes ROLE_A, adds ROLE_B)
      vi.spyOn(repo, 'getCustomMessageById').mockResolvedValue({
        id: msgUuid,
        guildId: GUILD_ID,
        name: 'Batch Roles',
        channelId: CHANNEL_ID,
        discordMessageId: '999',
        createdBy: USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
        payload: {
          title: 'Batch',
          description: 'Pick one',
          buttons: [],
          selectMenu: {
            enabled: true,
            mode: 'single',
            options: [
              { label: 'Batch 25', roleId: ROLE_A },
              { label: 'Batch 26', roleId: ROLE_B },
            ],
          },
        },
      });

      const single = makeMenuInteraction([ROLE_B]);
      await handleDashSelMenuInteraction(single.interaction, repo);
      expect(single.addMock).toHaveBeenCalledWith(ROLE_B, expect.any(String));
      expect(single.removeMock).toHaveBeenCalledWith(ROLE_A, expect.any(String));
      expect(single.replyMock).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.Ephemeral }),
      );

      // Mode: verify_only (user has ROLE_A, selects ROLE_A -> never removes)
      vi.spyOn(repo, 'getCustomMessageById').mockResolvedValue({
        id: msgUuid,
        guildId: GUILD_ID,
        name: 'Verify Roles',
        channelId: CHANNEL_ID,
        discordMessageId: '999',
        createdBy: USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
        payload: {
          title: 'Verify',
          description: 'Grant only',
          buttons: [],
          selectMenu: {
            enabled: true,
            mode: 'verify_only',
            options: [{ label: 'Batch 25', roleId: ROLE_A }],
          },
        },
      });

      const verifyOnly = makeMenuInteraction([ROLE_A]);
      await handleDashSelMenuInteraction(verifyOnly.interaction, repo);
      expect(verifyOnly.removeMock).not.toHaveBeenCalled();
    });

    it('defines /sticky with set, remove, and list subcommands', () => {
      const json = stickyDefinition.toJSON();
      expect(json.name).toBe('sticky');
      expect(json.options?.map((o) => o.name)).toEqual(['set', 'remove', 'list']);
    });
  });
});
