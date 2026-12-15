import { z } from 'zod';

export type ProjectShowcaseStatus = 'pending' | 'published' | 'rejected';

export interface ProjectShowcaseConfig {
  guildId: string;
  channelId: string;
  launcherMessageId: string | null;
  xpReward: number;
  bucksReward: number;
  cooldownHours: number;
  requireApproval: boolean;
  stickyLauncher: boolean;
  updatedAt: Date;
}

export interface ProjectShowcase {
  id: number;
  guildId: string;
  userId: string;
  channelId: string;
  messageId: string | null;
  threadId: string | null;
  title: string;
  stack: string;
  projectUrl: string;
  normalizedUrl: string;
  summary: string;
  coverImageUrl: string | null;
  githubStars: number | null;
  githubLanguage: string | null;
  githubOwnerAvatar: string | null;
  status: ProjectShowcaseStatus;
  upvotesCount: number;
  rewardsGranted: boolean;
  xpAwarded: number;
  bucksAwarded: number;
  createdAt: Date;
}

export interface GitHubRepoMetadata {
  stars: number;
  language: string | null;
  ownerAvatarUrl: string | null;
}

export const ProjectShowcaseConfigUpdateSchema = z.object({
  channelId: z.string().regex(/^\d{17,20}$/).optional(),
  xpReward: z.number().int().min(0).max(5000).optional(),
  bucksReward: z.number().int().min(0).max(5000).optional(),
  cooldownHours: z.number().int().min(0).max(8760).optional(),
  requireApproval: z.boolean().optional(),
  stickyLauncher: z.boolean().optional(),
});

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'fbclid',
  'gclid',
]);

export function normalizeProjectUrl(rawUrl: string): {
  url: string;
  normalizedUrl: string;
  githubRepo: { owner: string; repo: string } | null;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Project URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid project URL. Must be a valid https:// URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Project URL must use https://.');
  }

  parsed.hash = '';
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }

  const cleanHost = parsed.hostname.toLowerCase();
  const cleanPath = parsed.pathname.replace(/\/+$/, '') || '';
  const searchStr = parsed.searchParams.toString();
  const url = `https://${parsed.hostname}${cleanPath}${searchStr ? `?${searchStr}` : ''}`;
  const normalizedUrl = `https://${cleanHost.replace(/^www\./, '')}${cleanPath.toLowerCase()}${
    searchStr ? `?${searchStr}` : ''
  }`;

  let githubRepo: { owner: string; repo: string } | null = null;
  if (cleanHost === 'github.com' || cleanHost === 'www.github.com') {
    const parts = cleanPath.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const owner = parts[0]!;
      const repo = parts[1]!.replace(/\.git$/i, '');
      if (owner && repo) {
        githubRepo = { owner, repo };
      }
    }
  }

  return { url, normalizedUrl, githubRepo };
}
