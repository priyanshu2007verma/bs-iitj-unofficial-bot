import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDirectoryPanelComponents,
  buildGitHubDirectoryEmbed,
  buildLinkedInDirectoryEmbed,
  normalizeGitHubInput,
  normalizeLinkedInInput,
  SocialsRepository,
  SocialsService,
  type MemberSocialProfile,
} from '../src/socials/index.js';

function makeProfile(idx: number, overrides?: Partial<MemberSocialProfile>): MemberSocialProfile {
  return {
    guildId: '100',
    userId: String(100000000000000000n + BigInt(idx)),
    githubUsername: `builder-${idx}`,
    githubUrl: `https://github.com/builder-${idx}`,
    linkedinSlug: `student-${idx}`,
    linkedinUrl: `https://www.linkedin.com/in/student-${idx}`,
    headline: 'TypeScript · AI',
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

  it('builds dual minimalist studio embeds and paginates beyond 25 entries', () => {
    const profiles = Array.from({ length: 28 }, (_, i) => makeProfile(i + 1));

    const ghP1 = buildGitHubDirectoryEmbed(profiles, 1);
    expect(ghP1.embed.data.title).toBe('◈ GITHUB BUILDERS DIRECTORY');
    expect(ghP1.embed.data.color).toBe(0x00e5ff);
    expect(ghP1.embed.data.author?.name).toBe('BUILDERS ROSTER · 28 INDEXED');
    expect(ghP1.page).toBe(1);
    expect(ghP1.totalPages).toBe(2);

    const ghP2 = buildGitHubDirectoryEmbed(profiles, 2);
    expect(ghP2.page).toBe(2);
    expect(ghP2.embed.data.description).toContain('builder-28');
    expect(ghP2.embed.data.footer?.text).toContain('PAGE 2/2');

    const liP1 = buildLinkedInDirectoryEmbed(profiles, 1);
    expect(liP1.embed.data.title).toBe('◈ LINKEDIN NETWORK DIRECTORY');
    expect(liP1.embed.data.color).toBe(0x3b82f6);
    expect(liP1.embed.data.author?.name).toBe('PROFESSIONAL NETWORK · 28 INDEXED');

    const row = buildDirectoryPanelComponents('github', 1, 2)[0]!.toJSON();
    expect(row.components.map((c) => c.custom_id)).toEqual([
      'socials:open_github_modal',
      'socials:my_card',
      'socials:page:github:2',
      'socials:page:github:2', // Wait: prev disabled is socials:page:github:0
    ].slice(0, 2).concat(['socials:page:github:0', 'socials:page:github:2']));
  });

  it('refreshes both live panel messages in-place without posting duplicates', async () => {
    const ghEdit = vi.fn().mockResolvedValue(undefined);
    const liEdit = vi.fn().mockResolvedValue(undefined);

    const fakeRepo = {
      getPanelConfig: vi.fn().mockResolvedValue({
        guildId: '100',
        channelId: '200',
        githubMessageId: 'msg-gh',
        linkedinMessageId: 'msg-li',
        updatedAt: new Date(),
      }),
      listProfiles: vi.fn().mockResolvedValue([makeProfile(1)]),
    } as unknown as SocialsRepository;

    const fakeGuild = {
      id: '100',
      channels: {
        fetch: vi.fn().mockResolvedValue({
          id: '200',
          messages: {
            fetch: vi.fn(async (id: string) => {
              if (id === 'msg-gh') return { id: 'msg-gh', edit: ghEdit };
              if (id === 'msg-li') return { id: 'msg-li', edit: liEdit };
              return null;
            }),
          },
        }),
      },
    };

    const service = new SocialsService(fakeRepo);
    const res = await service.refreshLivePanels(fakeGuild as never);
    expect(res.refreshed).toBe(true);
    expect(ghEdit).toHaveBeenCalledTimes(1);
    expect(liEdit).toHaveBeenCalledTimes(1);
  });
});
