import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionFlagsBits } from 'discord.js';
import {
  buildRankCardEmbed,
  buildXpLeaderboardEmbed,
  clearLevelsChatCooldownCache,
  computeLevelFromXp,
  LevelsRepository,
  LevelsService,
  renderAsciiProgressBar,
  xpForLevel,
} from '../src/levels/index.js';

describe('Unified XP & Level Progression System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearLevelsChatCooldownCache();
  });

  it('computes level curve (100 * level^2) and ASCII progress bar accurately', () => {
    expect(xpForLevel(0)).toBe(0);
    expect(xpForLevel(1)).toBe(100);
    expect(xpForLevel(2)).toBe(400);
    expect(xpForLevel(5)).toBe(2500);

    expect(computeLevelFromXp(0)).toBe(0);
    expect(computeLevelFromXp(99)).toBe(0);
    expect(computeLevelFromXp(100)).toBe(1);
    expect(computeLevelFromXp(399)).toBe(1);
    expect(computeLevelFromXp(400)).toBe(2);

    const bar = renderAsciiProgressBar(250, 1, 10);
    expect(bar.percent).toBe(50);
    expect(bar.bar).toBe('▰▰▰▰▰▱▱▱▱▱');
  });

  it('enforces chat message XP cooldown and skips spam within window', async () => {
    const repo = {
      getConfig: vi.fn().mockResolvedValue({
        guildId: '100',
        enabled: true,
        messageXpMin: 15,
        messageXpMax: 15,
        messageCooldownSeconds: 60,
        voiceXpPerMinute: 5,
        levelUpChannelId: null,
        leaderboardChannelId: null,
        leaderboardMessageId: null,
        stickyLeaderboard: true,
        updatedAt: new Date(),
      }),
      addXpAtomic: vi.fn().mockResolvedValue({
        awarded: true,
        oldLevel: 0,
        newLevel: 0,
        record: {
          guildId: '100',
          userId: '111',
          totalXp: 15,
          level: 0,
          chatXp: 15,
          voiceXp: 0,
          bountyXp: 0,
          messagesCount: 1,
          voiceMinutes: 0,
          lastMessageXpAt: new Date(),
          updatedAt: new Date(),
        },
      }),
    } as unknown as LevelsRepository;

    const service = new LevelsService(repo);
    const msg = {
      guild: { id: '100', name: 'IITJ BS' },
      guildId: '100',
      channelId: '200',
      author: { id: '111', bot: false },
      webhookId: null,
      system: false,
    } as never;

    const fakeClient = { guilds: { cache: new Map() } } as never;

    await service.handleChatMessage(msg, fakeClient);
    await service.handleChatMessage(msg, fakeClient);

    expect(repo.addXpAtomic).toHaveBeenCalledTimes(1);
  });

  it('unlocks milestone roles safely on level-up and posts rank promotion card', async () => {
    const roleAdd = vi.fn().mockResolvedValue(undefined);
    const channelSend = vi.fn().mockResolvedValue({ id: 'promo-1' });

    const safeRole = {
      id: '500',
      name: 'Level 2 Scholar',
      position: 3,
      managed: false,
      permissions: { has: () => false },
    };
    const unsafeAdminRole = {
      id: '999',
      name: 'Admin Trap',
      position: 2,
      managed: false,
      permissions: { has: (f: bigint) => f === PermissionFlagsBits.Administrator },
    };

    const repo = {
      addXpAtomic: vi.fn().mockResolvedValue({
        awarded: true,
        oldLevel: 1,
        newLevel: 2,
        record: {
          guildId: '100',
          userId: '111',
          totalXp: 420,
          level: 2,
          chatXp: 20,
          voiceXp: 0,
          bountyXp: 400,
          messagesCount: 1,
          voiceMinutes: 0,
          lastMessageXpAt: new Date(),
          updatedAt: new Date(),
        },
      }),
      listRoleRewards: vi.fn().mockResolvedValue([
        { guildId: '100', level: 2, roleId: '500', label: 'Level 2' },
        { guildId: '100', level: 2, roleId: '999', label: 'Admin Trap' },
      ]),
      getConfig: vi.fn().mockResolvedValue({
        guildId: '100',
        enabled: true,
        messageXpMin: 12,
        messageXpMax: 20,
        messageCooldownSeconds: 60,
        voiceXpPerMinute: 5,
        levelUpChannelId: '300',
        leaderboardChannelId: null,
        leaderboardMessageId: null,
        stickyLeaderboard: true,
        updatedAt: new Date(),
      }),
    } as unknown as LevelsRepository;

    const fakeMember = {
      roles: {
        cache: { has: () => false },
        add: roleAdd,
      },
    };
    const botMember = { roles: { highest: { position: 10 } } };
    const roleMap = new Map([
      ['500', safeRole],
      ['999', unsafeAdminRole],
    ]);

    const fakeGuild = {
      id: '100',
      members: {
        me: botMember,
        cache: new Map([['111', fakeMember]]),
        fetch: vi.fn(),
      },
      roles: {
        cache: roleMap,
        fetch: vi.fn(),
      },
      channels: {
        fetch: vi.fn().mockResolvedValue({ id: '300', send: channelSend }),
      },
    };

    const fakeClient = { guilds: { cache: new Map([['100', fakeGuild]]) } } as never;
    const service = new LevelsService(repo);

    await service.awardXp(fakeClient, {
      guildId: '100',
      userId: '111',
      amount: 150,
      source: 'bounty',
    });

    expect(roleAdd).toHaveBeenCalledTimes(1);
    expect(roleAdd).toHaveBeenCalledWith('500', expect.stringContaining('Level 2'));
    expect(channelSend).toHaveBeenCalledTimes(1);
    const promoPayload = channelSend.mock.calls[0]?.[0] as {
      embeds: Array<{ data: { title: string } }>;
    };
    expect(promoPayload.embeds[0]?.data.title).toBe('◈ RANK PROMOTION · LEVEL 02');
  });

  it('builds rank card and XP leaderboard embeds and repositions sticky leaderboard panel', async () => {
    const record = {
      guildId: '100',
      userId: '111',
      totalXp: 450,
      level: 2,
      chatXp: 100,
      voiceXp: 50,
      bountyXp: 300,
      messagesCount: 8,
      voiceMinutes: 10,
      lastMessageXpAt: new Date(),
      updatedAt: new Date(),
    };

    const rankCard = buildRankCardEmbed({
      username: 'priyanshu',
      avatarUrl: 'https://cdn.example.com/a.png',
      record,
      rank: 1,
      totalMembers: 12,
    });
    expect(rankCard.data.title).toBe('◈ PRIYANSHU');
    expect(rankCard.data.fields?.[0]?.value).toBe('`#1 / 12`');
    expect(rankCard.data.fields?.[3]?.value).toContain('Bounties: `300` · Chat: `100` · Voice: `50`');

    const lbEmbed = buildXpLeaderboardEmbed('BS IITJ', {
      entries: [{ ...record, rank: 1 }],
      totalMembers: 12,
      page: 1,
      totalPages: 2,
    });
    expect(lbEmbed.data.title).toBe('◈ SERVER XP & LEVEL LEADERBOARD');
    expect(lbEmbed.data.description).toContain('`#01` <@111> · `LVL 02` · **450 XP**');

    const oldDelete = vi.fn().mockResolvedValue(undefined);
    const chSend = vi.fn().mockResolvedValue({ id: 'lb-new-1' });
    const upsertConfig = vi.fn().mockResolvedValue({});

    const fakeRepo = {
      getConfig: vi.fn().mockResolvedValue({
        guildId: '100',
        enabled: true,
        messageXpMin: 12,
        messageXpMax: 20,
        messageCooldownSeconds: 60,
        voiceXpPerMinute: 5,
        levelUpChannelId: null,
        leaderboardChannelId: '400',
        leaderboardMessageId: 'lb-old-1',
        stickyLeaderboard: true,
        updatedAt: new Date(),
      }),
      listLeaderboard: vi.fn().mockResolvedValue({
        entries: [{ ...record, rank: 1 }],
        totalMembers: 1,
        page: 1,
        totalPages: 1,
      }),
      upsertConfig,
    } as unknown as LevelsRepository;

    const fakeGuild = {
      id: '100',
      name: 'BS IITJ',
      channels: {
        fetch: vi.fn().mockResolvedValue({
          id: '400',
          send: chSend,
          messages: {
            fetch: vi.fn().mockResolvedValue({ id: 'lb-old-1', delete: oldDelete }),
          },
        }),
      },
    };

    const service = new LevelsService(fakeRepo);
    const res = await service.repostStickyLeaderboardAtBottom(fakeGuild as never);
    expect(res.updated).toBe(true);
    expect(res.messageId).toBe('lb-new-1');
    expect(oldDelete).toHaveBeenCalledTimes(1);
    expect(chSend).toHaveBeenCalledTimes(1);
    expect(upsertConfig).toHaveBeenCalledWith(
      expect.objectContaining({ leaderboardMessageId: 'lb-new-1' }),
      'BS IITJ',
    );
  });
});
