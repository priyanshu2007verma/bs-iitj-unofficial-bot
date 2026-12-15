import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type {
  LearningAttemptStatus,
  LearningModule,
  LearningModuleAttempt,
  LearningModuleWithStats,
  LearningQuestion,
  LearningRequirementType,
} from './types.js';

interface RawModuleRow {
  id: string | number;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  title: string;
  description: string;
  video_url: string;
  thumbnail_url: string | null;
  track_tag: string;
  requirement_type: LearningRequirementType;
  target_role_id: string | null;
  xp_reward: number;
  bucks_reward: number;
  time_limit_seconds: number;
  questions: LearningQuestion[];
  created_by: string;
  created_at: string | Date;
}

interface RawModuleStatsRow extends RawModuleRow {
  total_attempts: string | number;
  passed_count: string | number;
  failed_count: string | number;
}

interface RawAttemptRow {
  id: string | number;
  guild_id: string;
  module_id: string | number;
  user_id: string;
  status: LearningAttemptStatus;
  score: number;
  total_questions: number;
  started_at: string | Date;
  expires_at: string | Date;
  completed_at: string | Date | null;
  rewards_granted: boolean;
}

function mapModule(row: RawModuleRow): LearningModule {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    title: row.title,
    description: row.description,
    videoUrl: row.video_url,
    thumbnailUrl: row.thumbnail_url,
    trackTag: row.track_tag,
    requirementType: row.requirement_type,
    targetRoleId: row.target_role_id,
    xpReward: row.xp_reward,
    bucksReward: row.bucks_reward,
    timeLimitSeconds: row.time_limit_seconds,
    questions: Array.isArray(row.questions) ? row.questions : [],
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
  };
}

function mapAttempt(row: RawAttemptRow): LearningModuleAttempt {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    moduleId: Number(row.module_id),
    userId: row.user_id,
    status: row.status,
    score: row.score,
    totalQuestions: row.total_questions,
    startedAt: new Date(row.started_at),
    expiresAt: new Date(row.expires_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
    rewardsGranted: Boolean(row.rewards_granted),
  };
}

export class LearningRepository {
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

  async createModule(
    input: {
      guildId: string;
      channelId: string;
      title: string;
      description: string;
      videoUrl: string;
      thumbnailUrl: string | null;
      trackTag: string;
      requirementType: LearningRequirementType;
      targetRoleId: string | null;
      xpReward: number;
      bucksReward: number;
      timeLimitSeconds: number;
      questions: LearningQuestion[];
      createdBy: string;
    },
    guildName?: string,
  ): Promise<LearningModule> {
    await this.ensureGuildRow(input.guildId, guildName);
    const res = await this.pool.query<RawModuleRow>(
      `INSERT INTO learning_modules (
         guild_id, channel_id, title, description, video_url, thumbnail_url,
         track_tag, requirement_type, target_role_id, xp_reward, bucks_reward,
         time_limit_seconds, questions, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14)
       RETURNING *;`,
      [
        input.guildId,
        input.channelId,
        input.title,
        input.description,
        input.videoUrl,
        input.thumbnailUrl,
        input.trackTag,
        input.requirementType,
        input.targetRoleId,
        input.xpReward,
        input.bucksReward,
        input.timeLimitSeconds,
        JSON.stringify(input.questions),
        input.createdBy,
      ],
    );
    return mapModule(res.rows[0]!);
  }

  async attachMessageId(moduleId: number, messageId: string): Promise<void> {
    await this.pool.query(`UPDATE learning_modules SET message_id = $2 WHERE id = $1;`, [
      moduleId,
      messageId,
    ]);
  }

  async getModuleById(guildId: string, moduleId: number): Promise<LearningModule | null> {
    const res = await this.pool.query<RawModuleRow>(
      `SELECT * FROM learning_modules WHERE guild_id = $1 AND id = $2;`,
      [guildId, moduleId],
    );
    return res.rows[0] ? mapModule(res.rows[0]) : null;
  }

  async listModulesWithStats(guildId: string): Promise<LearningModuleWithStats[]> {
    const res = await this.pool.query<RawModuleStatsRow>(
      `SELECT m.*,
         COUNT(a.id)::int AS total_attempts,
         COUNT(a.id) FILTER (WHERE a.status = 'passed')::int AS passed_count,
         COUNT(a.id) FILTER (WHERE a.status IN ('failed', 'expired'))::int AS failed_count
       FROM learning_modules m
       LEFT JOIN learning_module_attempts a ON a.module_id = m.id
       WHERE m.guild_id = $1
       GROUP BY m.id
       ORDER BY m.created_at DESC;`,
      [guildId],
    );
    return res.rows.map((r) => ({
      ...mapModule(r),
      totalAttempts: Number(r.total_attempts ?? 0),
      passedCount: Number(r.passed_count ?? 0),
      failedCount: Number(r.failed_count ?? 0),
    }));
  }

  async deleteModule(guildId: string, moduleId: number): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM learning_modules WHERE guild_id = $1 AND id = $2;`,
      [guildId, moduleId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getAttempt(
    guildId: string,
    moduleId: number,
    userId: string,
  ): Promise<LearningModuleAttempt | null> {
    const res = await this.pool.query<RawAttemptRow>(
      `SELECT * FROM learning_module_attempts
       WHERE guild_id = $1 AND module_id = $2 AND user_id = $3;`,
      [guildId, moduleId, userId],
    );
    return res.rows[0] ? mapAttempt(res.rows[0]) : null;
  }

  /**
   * Atomically inserts a one-time `in_progress` attempt row.
   * Returns `{ created: true, attempt }` if fresh, or `{ created: false, existing }` if already attempted.
   */
  async startOneTimeAttempt(params: {
    guildId: string;
    moduleId: number;
    userId: string;
    timeLimitSeconds: number;
    totalQuestions: number;
  }): Promise<
    | { created: true; attempt: LearningModuleAttempt }
    | { created: false; existing: LearningModuleAttempt }
  > {
    const ins = await this.pool.query<RawAttemptRow>(
      `INSERT INTO learning_module_attempts (
         guild_id, module_id, user_id, status, score, total_questions, started_at, expires_at
       ) VALUES (
         $1, $2, $3, 'in_progress', 0, $4, NOW(), NOW() + make_interval(secs => $5)
       )
       ON CONFLICT (module_id, user_id) DO NOTHING
       RETURNING *;`,
      [
        params.guildId,
        params.moduleId,
        params.userId,
        params.totalQuestions,
        params.timeLimitSeconds,
      ],
    );

    if (ins.rows[0]) {
      return { created: true, attempt: mapAttempt(ins.rows[0]) };
    }

    const existing = await this.getAttempt(params.guildId, params.moduleId, params.userId);
    if (!existing) {
      throw new Error('Failed to resolve existing learning attempt.');
    }
    return { created: false, existing };
  }

  async updateAttemptScore(
    guildId: string,
    moduleId: number,
    userId: string,
    score: number,
  ): Promise<LearningModuleAttempt> {
    const res = await this.pool.query<RawAttemptRow>(
      `UPDATE learning_module_attempts
       SET score = $4
       WHERE guild_id = $1 AND module_id = $2 AND user_id = $3 AND status = 'in_progress'
       RETURNING *;`,
      [guildId, moduleId, userId, score],
    );
    if (!res.rows[0]) {
      throw new Error('Active attempt not found.');
    }
    return mapAttempt(res.rows[0]);
  }

  async finalizeAttempt(params: {
    guildId: string;
    moduleId: number;
    userId: string;
    status: 'passed' | 'failed' | 'expired';
    score: number;
    xpReward: number;
  }): Promise<{ attempt: LearningModuleAttempt; newlyGrantedRewards: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<RawAttemptRow>(
        `SELECT * FROM learning_module_attempts
         WHERE guild_id = $1 AND module_id = $2 AND user_id = $3
         FOR UPDATE;`,
        [params.guildId, params.moduleId, params.userId],
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new Error('Learning attempt not found.');
      }
      if (current.status !== 'in_progress') {
        await client.query('COMMIT');
        return { attempt: mapAttempt(current), newlyGrantedRewards: false };
      }

      const shouldGrant = params.status === 'passed' && !current.rewards_granted;
      const updRes = await client.query<RawAttemptRow>(
        `UPDATE learning_module_attempts
         SET status = $4,
             score = $5,
             completed_at = NOW(),
             rewards_granted = $6
         WHERE guild_id = $1 AND module_id = $2 AND user_id = $3
         RETURNING *;`,
        [params.guildId, params.moduleId, params.userId, params.status, params.score, shouldGrant],
      );

      if (shouldGrant && params.xpReward > 0) {
        await client.query(
          `INSERT INTO learning_member_xp (guild_id, user_id, total_xp, updated_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (guild_id, user_id) DO UPDATE SET
             total_xp = learning_member_xp.total_xp + $3,
             updated_at = NOW();`,
          [params.guildId, params.userId, params.xpReward],
        );
        await client.query(
          `INSERT INTO member_xp_levels (guild_id, user_id, total_xp, level, bounty_xp, updated_at)
           VALUES ($1, $2, $3, FLOOR(SQRT($3::numeric / 100.0))::int, $3, NOW())
           ON CONFLICT (guild_id, user_id) DO UPDATE SET
             total_xp = member_xp_levels.total_xp + $3,
             bounty_xp = member_xp_levels.bounty_xp + $3,
             level = FLOOR(SQRT((member_xp_levels.total_xp + $3)::numeric / 100.0))::int,
             updated_at = NOW();`,
          [params.guildId, params.userId, params.xpReward],
        );
      }

      await client.query('COMMIT');
      return { attempt: mapAttempt(updRes.rows[0]!), newlyGrantedRewards: shouldGrant };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async addMemberXp(guildId: string, userId: string, xpAmount: number): Promise<number> {
    if (xpAmount <= 0) return 0;
    const res = await this.pool.query<{ total_xp: number }>(
      `INSERT INTO learning_member_xp (guild_id, user_id, total_xp, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         total_xp = learning_member_xp.total_xp + $3,
         updated_at = NOW()
       RETURNING total_xp;`,
      [guildId, userId, xpAmount],
    );
    await this.pool.query(
      `INSERT INTO member_xp_levels (guild_id, user_id, total_xp, level, bounty_xp, updated_at)
       VALUES ($1, $2, $3, FLOOR(SQRT($3::numeric / 100.0))::int, $3, NOW())
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         total_xp = member_xp_levels.total_xp + $3,
         bounty_xp = member_xp_levels.bounty_xp + $3,
         level = FLOOR(SQRT((member_xp_levels.total_xp + $3)::numeric / 100.0))::int,
         updated_at = NOW();`,
      [guildId, userId, xpAmount],
    );
    return Number(res.rows[0]?.total_xp ?? xpAmount);
  }

  async resetAttempt(guildId: string, moduleId: number, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM learning_module_attempts
       WHERE guild_id = $1 AND module_id = $2 AND user_id = $3;`,
      [guildId, moduleId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getUserProgress(
    guildId: string,
    userId: string,
  ): Promise<{
    totalXp: number;
    attempts: LearningModuleAttempt[];
    modules: LearningModuleWithStats[];
  }> {
    const [xpRes, attemptsRes, modules] = await Promise.all([
      this.pool.query<{ total_xp: number }>(
        `SELECT total_xp FROM learning_member_xp WHERE guild_id = $1 AND user_id = $2;`,
        [guildId, userId],
      ),
      this.pool.query<RawAttemptRow>(
        `SELECT * FROM learning_module_attempts
         WHERE guild_id = $1 AND user_id = $2
         ORDER BY started_at DESC;`,
        [guildId, userId],
      ),
      this.listModulesWithStats(guildId),
    ]);

    return {
      totalXp: Number(xpRes.rows[0]?.total_xp ?? 0),
      attempts: attemptsRes.rows.map(mapAttempt),
      modules,
    };
  }
}
