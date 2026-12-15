export interface MemberSocialProfile {
  guildId: string;
  userId: string;
  githubUsername: string | null;
  githubUrl: string | null;
  githubAvatarUrl: string | null;
  githubName: string | null;
  githubBio: string | null;
  githubPublicRepos: number | null;
  githubFollowers: number | null;
  lastEnrichedAt: Date | null;
  linkedinSlug: string | null;
  linkedinUrl: string | null;
  headline: string | null;
  updatedAt: Date;
}

export interface GuildSocialDirectoryPanel {
  guildId: string;
  channelId: string;
  githubMessageId: string | null;
  linkedinMessageId: string | null;
  targetRoleId: string | null;
  announceNewLinks: boolean;
  stickyBottom: boolean;
  updatedAt: Date;
}

export interface GitHubEnrichmentMetadata {
  avatarUrl: string | null;
  name: string | null;
  bio: string | null;
  publicRepos: number | null;
  followers: number | null;
  enrichedAt: Date;
}

export type SocialPlatform = 'github' | 'linkedin';

export const SOCIALS_PAGE_SIZE = 25;

const GITHUB_USERNAME_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const LINKEDIN_SLUG_REGEX = /^[a-zA-Z0-9-]{3,100}$/;
const RESERVED_GITHUB_PATHS = new Set([
  'settings',
  'orgs',
  'topics',
  'explore',
  'trending',
  'login',
  'join',
  'features',
  'marketplace',
]);

export function normalizeGitHubInput(rawInput: string): { username: string; url: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('GitHub username or profile URL is required.');
  }

  let candidate = trimmed.replace(/^@/, '');
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('.')) {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(withProto);
    } catch {
      throw new Error('Invalid GitHub profile URL.');
    }

    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      throw new Error('Only github.com URLs or valid GitHub usernames are accepted.');
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      throw new Error('GitHub URL must include your username (e.g. https://github.com/octocat).');
    }
    candidate = segments[0]!;
  }

  if (RESERVED_GITHUB_PATHS.has(candidate.toLowerCase()) || !GITHUB_USERNAME_REGEX.test(candidate)) {
    throw new Error(
      'Invalid GitHub username. Use 1-39 alphanumeric characters or single hyphens.',
    );
  }

  return {
    username: candidate,
    url: `https://github.com/${candidate}`,
  };
}

export function normalizeLinkedInInput(rawInput: string): { slug: string; url: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('LinkedIn slug or /in/ profile URL is required.');
  }

  let candidate = trimmed.replace(/^\/?in\//i, '').replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('.')) {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(withProto);
    } catch {
      throw new Error('Invalid LinkedIn profile URL.');
    }

    const host = parsed.hostname.toLowerCase();
    const isLinkedInHost =
      host === 'linkedin.com' ||
      host === 'www.linkedin.com' ||
      /^[a-z]{2}\.linkedin\.com$/.test(host);

    if (!isLinkedInHost) {
      throw new Error('Only linkedin.com/in/<slug> URLs or profile slugs are accepted.');
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0]?.toLowerCase() !== 'in' || !segments[1]) {
      throw new Error(
        'LinkedIn URL must point to a personal profile (/in/<your-slug>).',
      );
    }
    candidate = decodeURIComponent(segments[1]);
  }

  if (!LINKEDIN_SLUG_REGEX.test(candidate)) {
    throw new Error(
      'Invalid LinkedIn slug. Use 3-100 letters, numbers, or hyphens (e.g. john-doe).',
    );
  }

  return {
    slug: candidate,
    url: `https://www.linkedin.com/in/${candidate}`,
  };
}
