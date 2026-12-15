import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type {
  ProjectShowcase,
  ProjectShowcaseConfig,
  ProjectShowcaseStatus,
} from './types.js';

interface RawConfigRow {
  guild_id: string;
  channel_id: string;
  launcher_message_id: string | null;
  xp_reward: number;
  bucks_reward: number;
  cooldown_hours: number;
  require_approval: boolean;
  sticky_launcher: boolean;
  updated_at: string | Date;
}

interface RawProjectRow {
  id: number | string;
  guild_id: string;
  user_id: string;
  channel_id: string;
  message_id: string | null;
  thread_id: string | null;
  title: string;
  stack: string;
  project_url: string;
  normalized_url: string;
  summary: string;
  cover_image_url: string | null;
  github_stars: number | null;
  github_language: string | null;
  github_owner_avatar: string | null;
  status: ProjectShowcaseStatus;
  upvotes_count: number;
  rewards_granted: boolean;
  xp_awarded: number;
  bucks_awarded: number;
  created_at: string | Date;
}

function mapConfig(row: RawConfigRow): ProjectShowcaseConfig {
  return {
    guildId: row.guild_id,
    channelId: row.channel_id,
    launcherMessageId: row.launcher_message_id ?? null,
    xpReward: Number(row.xp_reward),
    bucksReward: Number(row.bucks_reward),
    cooldownHours: Number(row.cooldown_hours),
    requireApproval: Boolean(row.require_approval),
    stickyLauncher: row.sticky_launcher !== false,
    updatedAt: new Date(row.updated_at),
  };
}

function mapProject(row: RawProjectRow): ProjectShowcase {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    userId: row.user_id,
    channelId: row.channel_id,
    messageId: row.message_id ?? null,
    threadId: row.thread_id ?? null,
    title: row.title,
    stack: row.stack,
    projectUrl: row.project_url,
    normalizedUrl: row.normalized_url,
    summary: row.summary,
    coverImageUrl: row.cover_image_url ?? null,
    githubStars:
      row.github_stars !== null && row.github_stars !== undefined
        ? Number(row.github_stars)
        : null,
    githubLanguage: row.github_language ?? null,
    githubOwnerAvatar: row.github_owner_avatar ?? null,
    status: row.status,
    upvotesCount: Number(row.upvotes_count ?? 0),
    rewardsGranted: Boolean(row.rewards_granted),
    xpAwarded: Number(row.xp_awarded ?? 0),
    bucksAwarded: Number(row.bucks_awarded ?? 0),
    createdAt: new Date(row.created_at),
  };
}

const configCache = new Map<
  string,
  { expiresAt: number; value: ProjectShowcaseConfig | null }
>();
const CACHE_TTL_MS = 30_000;

export class ProjectsRepository {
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

  async getConfig(
    guildId: string,
    bypassCache = false,
  ): Promise<ProjectShowcaseConfig | null> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = configCache.get(guildId);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }
    }

    const res = await this.pool.query<RawConfigRow>(
      `SELECT * FROM guild_project_showcase_config WHERE guild_id = $1;`,
      [guildId],
    );
    const val = res.rows[0] ? mapConfig(res.rows[0]) : null;
    configCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, value: val });
    return val;
  }

  async upsertConfig(
    input: {
      guildId: string;
      channelId?: string;
      launcherMessageId?: string | null;
      xpReward?: number;
      bucksReward?: number;
      cooldownHours?: number;
      requireApproval?: boolean;
      stickyLauncher?: boolean;
    },
    guildName?: string,
  ): Promise<ProjectShowcaseConfig> {
    await this.ensureGuildRow(input.guildId, guildName);
    const existing = await this.getConfig(input.guildId, true);
    const channelId = input.channelId ?? existing?.channelId;
    if (!channelId) {
      throw new Error('Showcase channel_id is required when configuring for the first time.');
    }

    const res = await this.pool.query<RawConfigRow>(
      `INSERT INTO guild_project_showcase_config (
         guild_id, channel_id, launcher_message_id,
         xp_reward, bucks_reward, cooldown_hours, require_approval, sticky_launcher, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         channel_id = EXCLUDED.channel_id,
         launcher_message_id = EXCLUDED.launcher_message_id,
         xp_reward = EXCLUDED.xp_reward,
         bucks_reward = EXCLUDED.bucks_reward,
         cooldown_hours = EXCLUDED.cooldown_hours,
         require_approval = EXCLUDED.require_approval,
         sticky_launcher = EXCLUDED.sticky_launcher,
         updated_at = NOW()
       RETURNING *;`,
      [
        input.guildId,
        channelId,
        input.launcherMessageId !== undefined
          ? input.launcherMessageId
          : (existing?.launcherMessageId ?? null),
        input.xpReward ?? existing?.xpReward ?? 150,
        input.bucksReward ?? existing?.bucksReward ?? 60,
        input.cooldownHours ?? existing?.cooldownHours ?? 168,
        input.requireApproval ?? existing?.requireApproval ?? false,
        input.stickyLauncher ?? existing?.stickyLauncher ?? true,
      ],
    );
    const mapped = mapConfig(res.rows[0]!);
    configCache.set(input.guildId, { expiresAt: Date.now() + CACHE_TTL_MS, value: mapped });
    return mapped;
  }

  async findByNormalizedUrl(
    guildId: string,
    normalizedUrl: string,
  ): Promise<ProjectShowcase | null> {
    const res = await this.pool.query<RawProjectRow>(
      `SELECT * FROM project_showcases WHERE guild_id = $1 AND normalized_url = $2;`,
      [guildId, normalizedUrl],
    );
    return res.rows[0] ? mapProject(res.rows[0]) : null;
  }

  async hasClaimedBountyWithinCooldown(
    guildId: string,
    userId: string,
    cooldownHours: number,
  ): Promise<boolean> {
    if (cooldownHours <= 0) return false;
    const res = await this.pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM project_showcases
         WHERE guild_id = $1
           AND user_id = $2
           AND rewards_granted = TRUE
           AND created_at > NOW() - make_interval(hours => $3)
       ) AS exists;`,
      [guildId, userId, cooldownHours],
    );
    return Boolean(res.rows[0]?.exists);
  }

  async createProject(
    input: {
      guildId: string;
      userId: string;
      channelId: string;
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
    },
    guildName?: string,
  ): Promise<ProjectShowcase> {
    await this.ensureGuildRow(input.guildId, guildName);
    const res = await this.pool.query<RawProjectRow>(
      `INSERT INTO project_showcases (
         guild_id, user_id, channel_id, title, stack, project_url, normalized_url,
         summary, cover_image_url, github_stars, github_language, github_owner_avatar, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *;`,
      [
        input.guildId,
        input.userId,
        input.channelId,
        input.title,
        input.stack,
        input.projectUrl,
        input.normalizedUrl,
        input.summary,
        input.coverImageUrl,
        input.githubStars,
        input.githubLanguage,
        input.githubOwnerAvatar,
        input.status,
      ],
    );
    return mapProject(res.rows[0]!);
  }

  async attachDiscordIds(
    projectId: number,
    messageId: string,
    threadId: string | null,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE project_showcases SET message_id = $2, thread_id = $3 WHERE id = $1;`,
      [projectId, messageId, threadId],
    );
  }

  async getProjectById(guildId: string, projectId: number): Promise<ProjectShowcase | null> {
    const res = await this.pool.query<RawProjectRow>(
      `SELECT * FROM project_showcases WHERE guild_id = $1 AND id = $2;`,
      [guildId, projectId],
    );
    return res.rows[0] ? mapProject(res.rows[0]) : null;
  }

  async listProjects(guildId: string, limit = 50): Promise<ProjectShowcase[]> {
    const res = await this.pool.query<RawProjectRow>(
      `SELECT * FROM project_showcases
       WHERE guild_id = $1
       ORDER BY created_at DESC
       LIMIT $2;`,
      [guildId, limit],
    );
    return res.rows.map(mapProject);
  }

  async listUserProjects(guildId: string, userId: string): Promise<ProjectShowcase[]> {
    const res = await this.pool.query<RawProjectRow>(
      `SELECT * FROM project_showcases
       WHERE guild_id = $1 AND user_id = $2
       ORDER BY created_at DESC
       LIMIT 15;`,
      [guildId, userId],
    );
    return res.rows.map(mapProject);
  }

  async getGuildAggregateStats(
    guildId: string,
  ): Promise<{ totalBuilds: number; totalUpvotes: number }> {
    const res = await this.pool.query<{ total_builds: string; total_upvotes: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'published')::text AS total_builds,
         COALESCE(SUM(upvotes_count) FILTER (WHERE status = 'published'), 0)::text AS total_upvotes
       FROM project_showcases
       WHERE guild_id = $1;`,
      [guildId],
    );
    return {
      totalBuilds: Number.parseInt(res.rows[0]?.total_builds ?? '0', 10),
      totalUpvotes: Number.parseInt(res.rows[0]?.total_upvotes ?? '0', 10),
    };
  }

  async markRewardsGranted(
    guildId: string,
    projectId: number,
    xpAwarded: number,
    bucksAwarded: number,
  ): Promise<ProjectShowcase> {
    const res = await this.pool.query<RawProjectRow>(
      `UPDATE project_showcases
       SET rewards_granted = TRUE, xp_awarded = $3, bucks_awarded = $4
       WHERE guild_id = $1 AND id = $2 AND rewards_granted = FALSE
       RETURNING *;`,
      [guildId, projectId, xpAwarded, bucksAwarded],
    );
    if (!res.rows[0]) {
      const existing = await this.getProjectById(guildId, projectId);
      if (!existing) throw new Error(`Project #${projectId} not found.`);
      return existing;
    }
    return mapProject(res.rows[0]);
  }

  async updateStatus(
    guildId: string,
    projectId: number,
    status: ProjectShowcaseStatus,
  ): Promise<ProjectShowcase> {
    const res = await this.pool.query<RawProjectRow>(
      `UPDATE project_showcases SET status = $3 WHERE guild_id = $1 AND id = $2 RETURNING *;`,
      [guildId, projectId, status],
    );
    if (!res.rows[0]) throw new Error(`Project #${projectId} not found.`);
    return mapProject(res.rows[0]);
  }

  async deleteProject(guildId: string, projectId: number): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM project_showcases WHERE guild_id = $1 AND id = $2;`,
      [guildId, projectId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async toggleUpvoteAtomic(
    guildId: string,
    projectId: number,
    userId: string,
  ): Promise<{ project: ProjectShowcase; upvoted: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<RawProjectRow>(
        `SELECT * FROM project_showcases WHERE guild_id = $1 AND id = $2 FOR UPDATE;`,
        [guildId, projectId],
      );
      const proj = lockRes.rows[0];
      if (!proj) {
        throw new Error(`Project #${projectId} not found.`);
      }
      if (proj.user_id === userId) {
        throw new Error('You cannot upvote your own project.');
      }
      if (proj.status !== 'published') {
        throw new Error('Only published projects can be upvoted.');
      }

      const delRes = await client.query(
        `DELETE FROM project_showcase_upvotes WHERE project_id = $1 AND user_id = $2;`,
        [projectId, userId],
      );
      let upvoted: boolean;
      if ((delRes.rowCount ?? 0) > 0) {
        upvoted = false;
      } else {
        await client.query(
          `INSERT INTO project_showcase_upvotes (project_id, user_id) VALUES ($1, $2);`,
          [projectId, userId],
        );
        upvoted = true;
      }

      const updRes = await client.query<RawProjectRow>(
        `UPDATE project_showcases
         SET upvotes_count = (
           SELECT COUNT(*)::int FROM project_showcase_upvotes WHERE project_id = $1
         )
         WHERE id = $1
         RETURNING *;`,
        [projectId],
      );
      await client.query('COMMIT');
      return { project: mapProject(updRes.rows[0]!), upvoted };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}
