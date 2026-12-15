import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDirectoryPanelComponents,
  buildGitHubDirectoryEmbed,
  buildLinkedInDirectoryEmbed,
  buildMyProfileCardEmbed,
  fetchGitHubProfileMetadata,
  normalizeGitHubInput,
  normalizeLinkedInInput,
  SocialsRepository,
  SocialsService,
  type GuildSocialDirectoryPanel,
  type MemberSocialProfile,
} from '../src/socials/index.js';

function makeProfile(idx: number, overrides?: Partial<MemberSocialProfile>): MemberSocialProfile {
  return {
    guildId: '100',
    userId: String(100000000000000000n + BigInt(idx)),
    githubUsername: `builder-${idx}`,
    githubUrl: `https://github.com/builder-${idx}`,
    githubAvatarUrl: `https://avatars.githubusercontent.com/u/${idx}?v=4`,
    githubName: `Builder ${idx}`,
    githubBio: 'Building distributed systems',
    githubPublicRepos: 18,
    githubFollowers: 42,
    lastEnrichedAt: new Date(),
    linkedinSlug: `student-${idx}`,
    linkedinUrl: `https://www.linkedin.com/in/student-${idx}`,
    headline: 'TypeScript · AI',
    updatedAt: new Date(),
    ...overrides,
  };
}

function makePanelConfig(overrides?: Partial<GuildSocialDirectoryPanel>): GuildSocialDirectoryPanel {
  return {
    guildId: '100',
    channelId: '200',
    githubMessageId: 'msg-gh',
    linkedinMessageId: 'msg-li',
    targetRoleId: '777777777777777777',
    announceNewLinks: true,
    stickyBottom: true,
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('Dual GitHub & LinkedIn Directory System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes GitHub and LinkedIn inputs and strips tracking query parameters', () => {
    expect(normalizeGitHubInput('octocat')).toEqual({
      username: 'octocat',
      url: 'https://github.com/octocat',
    });
    expect(normalizeGitHubInput('https://github.com/priyanshu2007verma/?tab=repositories')).toEqual({
      username: 'priyanshu2007verma',
      url: 'https://github.com/priyanshu2007verma',
    });

    expect(normalizeLinkedInInput('john-doe-123')).toEqual({
      slug: 'john-doe-123',
      url: 'https://www.linkedin.com/in/john-doe-123',
    });
    expect(
      normalizeLinkedInInput('https://in.linkedin.com/in/jane-smith/?utm_source=share&trk=123'),
    ).toEqual({
      slug: 'jane-smith',
      url: 'https://www.linkedin.com/in/jane-smith',
    });
  });

  it('rejects malicious or non-GitHub / non-LinkedIn domains', () => {
    expect(() => normalizeGitHubInput('https://evil.com/octocat')).toThrow(/github\.com/i);
    expect(() => normalizeGitHubInput('https://gitlab.com/octocat')).toThrow(/github\.com/i);
    expect(() => normalizeGitHubInput('https://github.com/settings')).toThrow(/Invalid GitHub/i);

    expect(() => normalizeLinkedInInput('https://evil.com/in/john-doe')).toThrow(/linkedin\.com/i);
    expect(() => normalizeLinkedInInput('https://www.linkedin.com/company/openai')).toThrow(
      /\/in\//i,
    );
  });

  it('enriches GitHub profile metadata and degrades gracefully on rate limit or timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
          name: 'Priyanshu Verma',
          bio: 'BS IITJ Student',
          public_repos: 24,
          followers: 55,
        }),
      })),
    );

    const meta = await fetchGitHubProfileMetadata('priyanshu2007verma');
    expect(meta).not.toBeNull();
    expect(meta?.avatarUrl).toBe('https://avatars.githubusercontent.com/u/1?v=4');
    expect(meta?.publicRepos).toBe(24);
    expect(meta?.followers).toBe(55);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 403 })),
    );
    expect(await fetchGitHubProfileMetadata('priyanshu2007verma')).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Request timed out');
      }),
    );
    expect(await fetchGitHubProfileMetadata('priyanshu2007verma')).toBeNull();

    vi.unstubAllGlobals();
  });

  it('builds upgraded studio embeds with telemetry headers, DP thumbnail, target role, and profile card', () => {
    const profiles = Array.from({ length: 28 }, (_, i) => makeProfile(i + 1));
    const panelCfg = makePanelConfig();

    const ghP1 = buildGitHubDirectoryEmbed(profiles, 1, panelCfg);
    expect(ghP1.embed.data.author?.name).toBe('NETWORK REGISTRY · GITHUB');
    expect(ghP1.embed.data.title).toBe('◈ GITHUB BUILDERS DIRECTORY');
    expect(ghP1.embed.data.color).toBe(0x00e5ff);
    expect(ghP1.embed.data.thumbnail?.url).toBe('https://avatars.githubusercontent.com/u/1?v=4');
    expect(ghP1.embed.data.fields?.map((f) => f.name)).toEqual([
      '◉ INDEXED',
      '▸ TARGET ROLE',
      '◈ STATS',
    ]);
    expect(ghP1.embed.data.fields?.[1]?.value).toBe('<@&777777777777777777>');
    expect(ghP1.embed.data.description).toContain('`18 repos · 42 followers`');
    expect(ghP1.page).toBe(1);
    expect(ghP1.totalPages).toBe(2);

    const liP1 = buildLinkedInDirectoryEmbed(profiles, 1, panelCfg);
    expect(liP1.embed.data.author?.name).toBe('NETWORK REGISTRY · LINKEDIN');
    expect(liP1.embed.data.title).toBe('◈ LINKEDIN NETWORK DIRECTORY');
    expect(liP1.embed.data.color).toBe(0x3b82f6);

    const card = buildMyProfileCardEmbed('builder', profiles[0]!);
    expect(card.data.thumbnail?.url).toBe('https://avatars.githubusercontent.com/u/1?v=4');
    expect(card.data.fields?.map((f) => f.name)).toEqual(['◉ REPOS', '▸ FOLLOWERS', '◈ LINKS']);

    const row = buildDirectoryPanelComponents('github', 1, 2)[0]!.toJSON();
    expect(row.components.map((c) => c.custom_id)).toEqual([
      'socials:open_github_modal',
      'socials:my_card',
      'socials:page:github:0',
      'socials:page:github:2',
    ]);
  });

  it('pings target role first, then deletes and reposts sticky panels at the bottom (and coalesces debounced bursts)', async () => {
    const callOrder: string[] = [];
    let sendSeq = 0;
    const channelSend = vi.fn(async (payload: { content?: string; embeds?: Array<{ data?: { title?: string } }> }) => {
      sendSeq++;
      if (payload.content) {
        callOrder.push('send:spotlight');
      } else {
        callOrder.push(`send:${payload.embeds?.[0]?.data?.title ?? sendSeq}`);
      }
      return { id: `new-msg-${sendSeq}` };
    });
    const ghDelete = vi.fn(async () => {
      callOrder.push('delete:msg-gh');
    });
    const liDelete = vi.fn(async () => {
      callOrder.push('delete:msg-li');
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
          name: 'Builder 1',
          bio: 'Bio',
          public_repos: 12,
          followers: 10,
        }),
      })),
    );

    const profile = makeProfile(1);
    const upsertPanelConfig = vi.fn().mockResolvedValue(makePanelConfig());
    const fakeRepo = {
      upsertProfile: vi
        .fn()
        .mockResolvedValueOnce({ profile, isNewGitHub: true, isNewLinkedIn: false })
        .mockResolvedValueOnce({ profile, isNewGitHub: false, isNewLinkedIn: false }),
      getPanelConfig: vi.fn().mockResolvedValue(makePanelConfig({ stickyBottom: true })),
      upsertPanelConfig,
      listProfiles: vi.fn().mockResolvedValue([profile]),
    } as unknown as SocialsRepository;

    const fakeGuild = {
      id: '100',
      name: 'IITJ BS',
      channels: {
        fetch: vi.fn().mockResolvedValue({
          id: '200',
          send: channelSend,
          messages: {
            fetch: vi.fn(async (id: string) => {
              if (id === 'msg-gh') return { id: 'msg-gh', delete: ghDelete };
              if (id === 'msg-li') return { id: 'msg-li', delete: liDelete };
              return null;
            }),
          },
        }),
      },
    };

    const service = new SocialsService(fakeRepo);

    // 1. First-time GitHub link -> posts spotlight FIRST, then deletes old panels and reposts both at bottom
    await service.saveProfileAndRefresh({
      guild: fakeGuild as never,
      userId: profile.userId,
      githubInput: 'builder-1',
    });

    expect(callOrder).toEqual([
      'send:spotlight',
      'delete:msg-gh',
      'delete:msg-li',
      'send:◈ GITHUB BUILDERS DIRECTORY',
      'send:◈ LINKEDIN NETWORK DIRECTORY',
    ]);
    expect(upsertPanelConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        githubMessageId: 'new-msg-2',
        linkedinMessageId: 'new-msg-3',
      }),
      'IITJ BS',
    );

    // 2. Subsequent edit -> reposts sticky panels without re-pinging spotlight
    await service.saveProfileAndRefresh({
      guild: fakeGuild as never,
      userId: profile.userId,
      githubInput: 'builder-1',
    });
    expect(channelSend.mock.calls.filter((c) => Boolean(c[0]?.content))).toHaveLength(1);

    // 3. Debounced burst coalesces into a single reposition
    vi.useFakeTimers();
    const repostSpy = vi
      .spyOn(service, 'repostStickyPanelsAtBottom')
      .mockResolvedValue({ reposted: true });
    service.scheduleStickyReposition(fakeGuild as never, '100', 2500);
    service.scheduleStickyReposition(fakeGuild as never, '100', 2500);
    service.scheduleStickyReposition(fakeGuild as never, '100', 2500);
    await vi.advanceTimersByTimeAsync(2500);
    expect(repostSpy).toHaveBeenCalledTimes(1);
    vi.useRealTimers();

    vi.unstubAllGlobals();
  });
});
