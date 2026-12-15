import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type { GuildSocialDirectoryPanel, MemberSocialProfile } from './types.js';

interface RawProfileRow {
  guild_id: string;
  user_id: string;
  github_username: string | null;
  github_url: string | null;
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
  updated_at: string | Date;
}

function mapProfile(row: RawProfileRow): MemberSocialProfile {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    githubUsername: row.github_username,
    githubUrl: row.github_url,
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
    updatedAt: new Date(row.updated_at),
  };
}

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
      linkedinSlug?: string | null;
      linkedinUrl?: string | null;
      headline?: string | null;
    },
    guildName?: string,
  ): Promise<MemberSocialProfile> {
    await this.ensureGuildRow(input.guildId, guildName);
    const existing = await this.getProfile(input.guildId, input.userId);

    const nextGithubUser =
      input.githubUsername !== undefined
        ? input.githubUsername
        : (existing?.githubUsername ?? null);
    const nextGithubUrl =
      input.githubUrl !== undefined ? input.githubUrl : (existing?.githubUrl ?? null);
    const nextLinkedinSlug =
      input.linkedinSlug !== undefined ? input.linkedinSlug : (existing?.linkedinSlug ?? null);
    const nextLinkedinUrl =
      input.linkedinUrl !== undefined ? input.linkedinUrl : (existing?.linkedinUrl ?? null);
    const nextHeadline =
      input.headline !== undefined ? input.headline : (existing?.headline ?? null);

    const res = await this.pool.query<RawProfileRow>(
      `INSERT INTO member_social_profiles (
         guild_id, user_id, github_username, github_url, linkedin_slug, linkedin_url, headline, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         github_username = EXCLUDED.github_username,
         github_url = EXCLUDED.github_url,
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
        nextLinkedinSlug,
        nextLinkedinUrl,
        nextHeadline,
      ],
    );

    return mapProfile(res.rows[0]!);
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
      linkedinSlug: target === 'linkedin' ? null : undefined,
      linkedinUrl: target === 'linkedin' ? null : undefined,
    });
    return true;
  }

  async getPanelConfig(guildId: string): Promise<GuildSocialDirectoryPanel | null> {
    const res = await this.pool.query<RawPanelRow>(
      `SELECT * FROM guild_social_directory_panels WHERE guild_id = $1;`,
      [guildId],
    );
    return res.rows[0] ? mapPanel(res.rows[0]) : null;
  }

  async upsertPanelConfig(
    input: {
      guildId: string;
      channelId: string;
      githubMessageId: string | null;
      linkedinMessageId: string | null;
    },
    guildName?: string,
  ): Promise<GuildSocialDirectoryPanel> {
    await this.ensureGuildRow(input.guildId, guildName);
    const res = await this.pool.query<RawPanelRow>(
      `INSERT INTO guild_social_directory_panels (
         guild_id, channel_id, github_message_id, linkedin_message_id, updated_at
       ) VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         channel_id = EXCLUDED.channel_id,
         github_message_id = EXCLUDED.github_message_id,
         linkedin_message_id = EXCLUDED.linkedin_message_id,
         updated_at = NOW()
       RETURNING *;`,
      [input.guildId, input.channelId, input.githubMessageId, input.linkedinMessageId],
    );
    return mapPanel(res.rows[0]!);
  }
}
