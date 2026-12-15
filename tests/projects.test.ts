import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildProjectShowcaseComponents,
  buildProjectShowcaseEmbed,
  buildStickyLauncherEmbed,
  fetchGitHubRepoMetadata,
  normalizeProjectUrl,
  ProjectsRepository,
  ProjectsService,
  type ProjectShowcase,
  type ProjectShowcaseConfig,
} from '../src/projects/index.js';
import type { LearningRepository } from '../src/learning/learning.repository.js';
import type { EconomyRepository } from '../src/economy/repositories/economy.repository.js';

function makeConfig(overrides?: Partial<ProjectShowcaseConfig>): ProjectShowcaseConfig {
  return {
    guildId: '100',
    channelId: '200',
    launcherMessageId: 'msg-launcher-old',
    xpReward: 150,
    bucksReward: 60,
    cooldownHours: 168,
    requireApproval: false,
    stickyLauncher: true,
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeProject(overrides?: Partial<ProjectShowcase>): ProjectShowcase {
  return {
    id: 1,
    guildId: '100',
    userId: '111',
    channelId: '200',
    messageId: 'msg-proj-1',
    threadId: 'thread-1',
    title: 'Chief Meow Bot',
    stack: 'TypeScript · PostgreSQL · React',
    projectUrl: 'https://github.com/priyanshu2007verma/bs-iitj-unofficial-bot',
    normalizedUrl: 'https://github.com/priyanshu2007verma/bs-iitj-unofficial-bot',
    summary: 'Full-stack community automation bot and control center.',
    coverImageUrl: null,
    githubStars: 42,
    githubLanguage: 'TypeScript',
    githubOwnerAvatar: 'https://avatars.githubusercontent.com/u/1?v=4',
    status: 'published',
    upvotesCount: 3,
    rewardsGranted: true,
    xpAwarded: 150,
    bucksAwarded: 60,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('Project Showcase & Builder Bounty System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes URLs, strips tracking params, and extracts GitHub owner/repo', () => {
    const res = normalizeProjectUrl(
      'https://www.github.com/Priyanshu2007Verma/bs-iitj-unofficial-bot/?utm_source=discord&ref=home',
    );
    expect(res.normalizedUrl).toBe(
      'https://github.com/priyanshu2007verma/bs-iitj-unofficial-bot',
    );
    expect(res.githubRepo).toEqual({
      owner: 'Priyanshu2007Verma',
      repo: 'bs-iitj-unofficial-bot',
    });

    expect(() => normalizeProjectUrl('http://insecure.example.com')).toThrow(/https:\/\//i);
  });

  it('enriches GitHub repo metadata and degrades gracefully on error or timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          stargazers_count: 88,
          language: 'TypeScript',
          owner: { avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
        }),
      })),
    );

    const meta = await fetchGitHubRepoMetadata('octocat', 'hello-world');
    expect(meta).toEqual({
      stars: 88,
      language: 'TypeScript',
      ownerAvatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
    expect(await fetchGitHubRepoMetadata('octocat', 'missing')).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Timed out');
      }),
    );
    expect(await fetchGitHubRepoMetadata('octocat', 'timeout')).toBeNull();

    vi.unstubAllGlobals();
  });

  it('builds studio showcase & sticky launcher embeds and components', () => {
    const proj = makeProject();
    const embed = buildProjectShowcaseEmbed(proj);
    expect(embed.data.author?.name).toBe('NETWORK SHOWCASE · BUILD #01');
    expect(embed.data.title).toBe('CHIEF MEOW BOT');
    expect(embed.data.fields?.map((f) => f.name)).toEqual([
      '▸ STACK',
      '◉ GITHUB / LINK',
      '◈ BOUNTY',
    ]);
    expect(embed.data.fields?.[1]?.value).toBe('`★ 42 · TypeScript`');
    expect(embed.data.fields?.[2]?.value).toBe('`+150 XP · +60 B$`');

    const row = buildProjectShowcaseComponents(proj)[0]!.toJSON();
    expect(row.components.map((c) => c.label)).toEqual(['▸ Open Project', '◈ Upvote (3)']);

    const launcher = buildStickyLauncherEmbed(
      { totalBuilds: 5, totalUpvotes: 19 },
      makeConfig(),
    );
    expect(launcher.data.title).toBe('◈ PROJECT SHOWCASE · SUBMIT YOUR BUILD');
    expect(launcher.data.fields?.map((f) => f.name)).toEqual([
      '◉ BUILDS SHIPPED',
      '▸ TOTAL UPVOTES',
      '◈ BOUNTY',
    ]);
  });

  it('blocks duplicate URLs, awards XP + Bucks once outside cooldown, skips bounty during cooldown, and repositions sticky launcher', async () => {
    const createdProj = makeProject({ rewardsGranted: false, xpAwarded: 0, bucksAwarded: 0 });
    const rewardedProj = makeProject({ rewardsGranted: true, xpAwarded: 150, bucksAwarded: 60 });

    const callOrder: string[] = [];
    const threadSend = vi.fn().mockResolvedValue(undefined);
    const startThread = vi.fn(async () => {
      callOrder.push('startThread');
      return { id: 'thread-1', send: threadSend };
    });
    const oldLauncherDelete = vi.fn(async () => {
      callOrder.push('deleteOldLauncher');
    });
    const channelSend = vi.fn(async (payload: { embeds?: Array<{ data?: { title?: string } }> }) => {
      const title = payload.embeds?.[0]?.data?.title ?? 'unknown';
      callOrder.push(`send:${title}`);
      return { id: 'msg-new', startThread };
    });

    const fakeRepo = {
      findByNormalizedUrl: vi
        .fn()
        .mockResolvedValueOnce(createdProj) // 1st call: duplicate check rejects
        .mockResolvedValueOnce(null) // 2nd call: allowed
        .mockResolvedValueOnce(null), // 3rd call: cooldown check
      getConfig: vi.fn().mockResolvedValue(makeConfig()),
      upsertConfig: vi.fn().mockResolvedValue(makeConfig({ launcherMessageId: 'msg-new' })),
      createProject: vi.fn().mockResolvedValue(createdProj),
      hasClaimedBountyWithinCooldown: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
      markRewardsGranted: vi.fn().mockResolvedValue(rewardedProj),
      attachDiscordIds: vi.fn().mockResolvedValue(undefined),
      getGuildAggregateStats: vi.fn().mockResolvedValue({ totalBuilds: 1, totalUpvotes: 0 }),
    } as unknown as ProjectsRepository;

    const addMemberXp = vi.fn().mockResolvedValue(150);
    const adminAdjust = vi.fn().mockResolvedValue({});

    const service = new ProjectsService(
      fakeRepo,
      { addMemberXp } as unknown as LearningRepository,
      { adminAdjust } as unknown as EconomyRepository,
    );

    const fakeGuild = {
      id: '100',
      name: 'IITJ BS',
      channels: {
        fetch: vi.fn().mockResolvedValue({
          id: '200',
          send: channelSend,
          messages: {
            fetch: vi.fn(async (id: string) =>
              id === 'msg-launcher-old' ? { id, delete: oldLauncherDelete } : null,
            ),
          },
        }),
      },
    };

    // 1. Duplicate URL rejected
    await expect(
      service.submitProject({
        guild: fakeGuild as never,
        userId: '111',
        fallbackChannelId: '200',
        title: 'Dup',
        stack: 'TS',
        projectUrl: 'https://github.com/priyanshu2007verma/bs-iitj-unofficial-bot/',
        summary: 'Dup summary',
      }),
    ).rejects.toThrow(/Duplicate project URL/i);

    // 2. Fresh submission -> grants XP & Bucks, starts auto-thread, deletes & reposts sticky launcher
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const first = await service.submitProject({
      guild: fakeGuild as never,
      userId: '111',
      fallbackChannelId: '200',
      title: 'Chief Meow Bot',
      stack: 'TS',
      projectUrl: 'https://example.com/build-1',
      summary: 'Awesome build',
    });

    expect(first.bountyGranted).toBe(true);
    expect(addMemberXp).toHaveBeenCalledWith('100', '111', 150);
    expect(adminAdjust).toHaveBeenCalledWith(
      '100',
      'SYSTEM_PROJECTS',
      '111',
      60n,
      'ADD',
      expect.stringContaining('Project Showcase #1'),
    );
    expect(callOrder).toEqual([
      'send:CHIEF MEOW BOT',
      'startThread',
      'deleteOldLauncher',
      'send:◈ PROJECT SHOWCASE · SUBMIT YOUR BUILD',
    ]);

    // 3. Submission within cooldown -> publishes without granting extra bounty
    addMemberXp.mockClear();
    adminAdjust.mockClear();
    const second = await service.submitProject({
      guild: fakeGuild as never,
      userId: '111',
      fallbackChannelId: '200',
      title: 'Second Build',
      stack: 'TS',
      projectUrl: 'https://example.com/build-2',
      summary: 'Cooldown build',
    });
    expect(second.bountyGranted).toBe(false);
    expect(addMemberXp).not.toHaveBeenCalled();
    expect(adminAdjust).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it('prevents self-upvoting and toggles/deduplicates upvotes atomically', async () => {
    const clientQuery = vi.fn();
    const pool = {
      query: vi.fn(),
      connect: vi.fn().mockResolvedValue({
        query: clientQuery,
        release: vi.fn(),
      }),
    };
    const repo = new ProjectsRepository(pool as never);

    // Self-upvote blocked
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [{ id: 1, guild_id: '100', user_id: '111', status: 'published' }],
      })
      .mockResolvedValueOnce({}); // ROLLBACK

    await expect(repo.toggleUpvoteAtomic('100', 1, '111')).rejects.toThrow(
      /cannot upvote your own project/i,
    );

    // Non-owner upvote inserts into project_showcase_upvotes and recalculates count
    clientQuery.mockClear();
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [{ id: 1, guild_id: '100', user_id: '111', status: 'published' }],
      })
      .mockResolvedValueOnce({ rowCount: 0 }) // DELETE (not yet upvoted)
      .mockResolvedValueOnce({}) // INSERT
      .mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            guild_id: '100',
            user_id: '111',
            channel_id: '200',
            title: 'Chief Meow Bot',
            stack: 'TS',
            project_url: 'https://example.com',
            normalized_url: 'https://example.com',
            summary: 'Summary',
            status: 'published',
            upvotes_count: 1,
            rewards_granted: true,
            xp_awarded: 150,
            bucks_awarded: 60,
            created_at: new Date(),
          },
        ],
      })
      .mockResolvedValueOnce({}); // COMMIT

    const up = await repo.toggleUpvoteAtomic('100', 1, '222');
    expect(up.upvoted).toBe(true);
    expect(up.project.upvotesCount).toBe(1);
  });
});
