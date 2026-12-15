import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type { GuildSocialDirectoryPanel, MemberSocialProfile } from './types.js';

interface RawProfileRow {
  guild_id: string;
  user_id: string;
  github_username: string | null;
  github_url: string | null;
  github_avatar_url: string | null;
  github_name: string | null;
  github_bio: string | null;
  github_public_repos: number | null;
  github_followers: number | null;
  last_enriched_at: string | Date | null;
  linkedin_slug: string | null;
  linkedin_url: string | null;
  headline: string | null;
  updated_at: string | Date;
}

interface RawPanelRow {
  guild_id: string;
  channel_id: string;
  github_message_id: string | null;
  linkedin_message_id: string | null;
  target_role_id: string | null;
  announce_new_links: boolean;
  sticky_bottom?: boolean;
  updated_at: string | Date;
}

function mapProfile(row: RawProfileRow): MemberSocialProfile {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    githubUsername: row.github_username,
    githubUrl: row.github_url,
    githubAvatarUrl: row.github_avatar_url ?? null,
    githubName: row.github_name ?? null,
    githubBio: row.github_bio ?? null,
    githubPublicRepos:
      row.github_public_repos !== null && row.github_public_repos !== undefined
        ? Number(row.github_public_repos)
        : null,
    githubFollowers:
      row.github_followers !== null && row.github_followers !== undefined
        ? Number(row.github_followers)
        : null,
    lastEnrichedAt: row.last_enriched_at ? new Date(row.last_enriched_at) : null,
    linkedinSlug: row.linkedin_slug,
    linkedinUrl: row.linkedin_url,
    headline: row.headline,
    updatedAt: new Date(row.updated_at),
  };
}

function mapPanel(row: RawPanelRow): GuildSocialDirectoryPanel {
  return {
    guildId: row.guild_id,
    channelId: row.channel_id,
    githubMessageId: row.github_message_id,
    linkedinMessageId: row.linkedin_message_id,
    targetRoleId: row.target_role_id ?? null,
    announceNewLinks: row.announce_new_links !== false,
    stickyBottom: row.sticky_bottom !== false,
    updatedAt: new Date(row.updated_at),
  };
}

const panelConfigCache = new Map<
  string,
  { expiresAt: number; value: GuildSocialDirectoryPanel | null }
>();
const PANEL_CACHE_TTL_MS = 30_000;

export class SocialsRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  async ensureGuildRow(guildId: string, guildName = 'BS IITJ'): Promise<void> {
    await this.pool.query(
      `INSERT INTO guilds (id, name, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (id) DO NOTHING;`,
      [guildId, guildName],
    );
  }

  async getProfile(guildId: string, userId: string): Promise<MemberSocialProfile | null> {
    const res = await this.pool.query<RawProfileRow>(
      `SELECT * FROM member_social_profiles WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );
    return res.rows[0] ? mapProfile(res.rows[0]) : null;
  }

  async listProfiles(guildId: string): Promise<MemberSocialProfile[]> {
    const res = await this.pool.query<RawProfileRow>(
      `SELECT * FROM member_social_profiles
       WHERE guild_id = $1
       ORDER BY updated_at DESC;`,
      [guildId],
    );
    return res.rows.map(mapProfile);
  }

  async upsertProfile(
    input: {
      guildId: string;
      userId: string;
      githubUsername?: string | null;
      githubUrl?: string | null;
      githubAvatarUrl?: string | null;
      githubName?: string | null;
      githubBio?: string | null;
      githubPublicRepos?: number | null;
      githubFollowers?: number | null;
      lastEnrichedAt?: Date | null;
      linkedinSlug?: string | null;
      linkedinUrl?: string | null;
      headline?: string | null;
    },
    guildName?: string,
  ): Promise<{ profile: MemberSocialProfile; isNewGitHub: boolean; isNewLinkedIn: boolean }> {
    await this.ensureGuildRow(input.guildId, guildName);
    const existing = await this.getProfile(input.guildId, input.userId);

    const nextGithubUser =
      input.githubUsername !== undefined
        ? input.githubUsername
        : (existing?.githubUsername ?? null);
    const nextGithubUrl =
      input.githubUrl !== undefined ? input.githubUrl : (existing?.githubUrl ?? null);
    const nextGithubAvatar =
      input.githubAvatarUrl !== undefined
        ? input.githubAvatarUrl
        : (existing?.githubAvatarUrl ?? null);
    const nextGithubName =
      input.githubName !== undefined ? input.githubName : (existing?.githubName ?? null);
    const nextGithubBio =
      input.githubBio !== undefined ? input.githubBio : (existing?.githubBio ?? null);
    const nextGithubRepos =
      input.githubPublicRepos !== undefined
        ? input.githubPublicRepos
        : (existing?.githubPublicRepos ?? null);
    const nextGithubFollowers =
      input.githubFollowers !== undefined
        ? input.githubFollowers
        : (existing?.githubFollowers ?? null);
    const nextLastEnriched =
      input.lastEnrichedAt !== undefined
        ? input.lastEnrichedAt
        : (existing?.lastEnrichedAt ?? null);
    const nextLinkedinSlug =
      input.linkedinSlug !== undefined ? input.linkedinSlug : (existing?.linkedinSlug ?? null);
    const nextLinkedinUrl =
      input.linkedinUrl !== undefined ? input.linkedinUrl : (existing?.linkedinUrl ?? null);
    const nextHeadline =
      input.headline !== undefined ? input.headline : (existing?.headline ?? null);

    const isNewGitHub = Boolean(input.githubUrl) && !existing?.githubUrl;
    const isNewLinkedIn = Boolean(input.linkedinUrl) && !existing?.linkedinUrl;

    const res = await this.pool.query<RawProfileRow>(
      `INSERT INTO member_social_profiles (
         guild_id, user_id,
         github_username, github_url, github_avatar_url, github_name, github_bio,
         github_public_repos, github_followers, last_enriched_at,
         linkedin_slug, linkedin_url, headline, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         github_username = EXCLUDED.github_username,
         github_url = EXCLUDED.github_url,
         github_avatar_url = EXCLUDED.github_avatar_url,
         github_name = EXCLUDED.github_name,
         github_bio = EXCLUDED.github_bio,
         github_public_repos = EXCLUDED.github_public_repos,
         github_followers = EXCLUDED.github_followers,
         last_enriched_at = EXCLUDED.last_enriched_at,
         linkedin_slug = EXCLUDED.linkedin_slug,
         linkedin_url = EXCLUDED.linkedin_url,
         headline = EXCLUDED.headline,
         updated_at = NOW()
       RETURNING *;`,
      [
        input.guildId,
        input.userId,
        nextGithubUser,
        nextGithubUrl,
        nextGithubAvatar,
        nextGithubName,
        nextGithubBio,
        nextGithubRepos,
        nextGithubFollowers,
        nextLastEnriched,
        nextLinkedinSlug,
        nextLinkedinUrl,
        nextHeadline,
      ],
    );

    return {
      profile: mapProfile(res.rows[0]!),
      isNewGitHub,
      isNewLinkedIn,
    };
  }

  async removePlatform(
    guildId: string,
    userId: string,
    target: 'github' | 'linkedin' | 'both',
  ): Promise<boolean> {
    if (target === 'both') {
      const res = await this.pool.query(
        `DELETE FROM member_social_profiles WHERE guild_id = $1 AND user_id = $2;`,
        [guildId, userId],
      );
      return (res.rowCount ?? 0) > 0;
    }

    const existing = await this.getProfile(guildId, userId);
    if (!existing) return false;

    const remainingOther =
      target === 'github' ? Boolean(existing.linkedinUrl) : Boolean(existing.githubUrl);

    if (!remainingOther) {
      const res = await this.pool.query(
        `DELETE FROM member_social_profiles WHERE guild_id = $1 AND user_id = $2;`,
        [guildId, userId],
      );
      return (res.rowCount ?? 0) > 0;
    }

    await this.upsertProfile({
      guildId,
      userId,
      githubUsername: target === 'github' ? null : undefined,
      githubUrl: target === 'github' ? null : undefined,
      githubAvatarUrl: target === 'github' ? null : undefined,
      githubName: target === 'github' ? null : undefined,
      githubBio: target === 'github' ? null : undefined,
      githubPublicRepos: target === 'github' ? null : undefined,
      githubFollowers: target === 'github' ? null : undefined,
      lastEnrichedAt: target === 'github' ? null : undefined,
      linkedinSlug: target === 'linkedin' ? null : undefined,
      linkedinUrl: target === 'linkedin' ? null : undefined,
    });
    return true;
  }

  async getPanelConfig(
    guildId: string,
    bypassCache = false,
  ): Promise<GuildSocialDirectoryPanel | null> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = panelConfigCache.get(guildId);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }
    }

    const res = await this.pool.query<RawPanelRow>(
      `SELECT * FROM guild_social_directory_panels WHERE guild_id = $1;`,
      [guildId],
    );
    const value = res.rows[0] ? mapPanel(res.rows[0]) : null;
    panelConfigCache.set(guildId, { expiresAt: now + PANEL_CACHE_TTL_MS, value });
    return value;
  }

  async upsertPanelConfig(
    input: {
      guildId: string;
      channelId?: string;
      githubMessageId?: string | null;
      linkedinMessageId?: string | null;
      targetRoleId?: string | null;
      announceNewLinks?: boolean;
      stickyBottom?: boolean;
    },
    guildName?: string,
  ): Promise<GuildSocialDirectoryPanel> {
    await this.ensureGuildRow(input.guildId, guildName);
    const existing = await this.getPanelConfig(input.guildId, true);
    const channelId = input.channelId ?? existing?.channelId;
    if (!channelId) {
      throw new Error('Directory channel_id is required when deploying panels for the first time.');
    }

    const res = await this.pool.query<RawPanelRow>(
      `INSERT INTO guild_social_directory_panels (
         guild_id, channel_id, github_message_id, linkedin_message_id,
         target_role_id, announce_new_links, sticky_bottom, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         channel_id = EXCLUDED.channel_id,
         github_message_id = EXCLUDED.github_message_id,
         linkedin_message_id = EXCLUDED.linkedin_message_id,
         target_role_id = EXCLUDED.target_role_id,
         announce_new_links = EXCLUDED.announce_new_links,
         sticky_bottom = EXCLUDED.sticky_bottom,
         updated_at = NOW()
       RETURNING *;`,
      [
        input.guildId,
        channelId,
        input.githubMessageId !== undefined
          ? input.githubMessageId
          : (existing?.githubMessageId ?? null),
        input.linkedinMessageId !== undefined
          ? input.linkedinMessageId
          : (existing?.linkedinMessageId ?? null),
        input.targetRoleId !== undefined
          ? input.targetRoleId
          : (existing?.targetRoleId ?? null),
        input.announceNewLinks !== undefined
          ? input.announceNewLinks
          : (existing?.announceNewLinks ?? true),
        input.stickyBottom !== undefined
          ? input.stickyBottom
          : (existing?.stickyBottom ?? true),
      ],
    );
    const mapped = mapPanel(res.rows[0]!);
    panelConfigCache.set(input.guildId, {
      expiresAt: Date.now() + PANEL_CACHE_TTL_MS,
      value: mapped,
    });
    return mapped;
  }
}
