import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import {
  computeLevelFromXp,
  type GuildLevelRoleReward,
  type GuildXpConfig,
  type MemberXpRecord,
  type XpSource,
} from './types.js';

interface RawXpRow {
  guild_id: string;
  user_id: string;
  total_xp: string | number;
  level: number;
  chat_xp: string | number;
  voice_xp: string | number;
  bounty_xp: string | number;
  messages_count: number;
  voice_minutes: number;
  last_message_xp_at: string | Date | null;
  updated_at: string | Date;
}

interface RawRoleRewardRow {
  guild_id: string;
  level: number;
  role_id: string;
  label: string | null;
}

interface RawConfigRow {
  guild_id: string;
  enabled: boolean;
  message_xp_min: number;
  message_xp_max: number;
  message_cooldown_seconds: number;
  voice_xp_per_minute: number;
  level_up_channel_id: string | null;
  leaderboard_channel_id: string | null;
  leaderboard_message_id: string | null;
  sticky_leaderboard: boolean;
  updated_at: string | Date;
}

function mapXp(row: RawXpRow): MemberXpRecord {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    totalXp: Number(row.total_xp),
    level: Number(row.level),
    chatXp: Number(row.chat_xp),
    voiceXp: Number(row.voice_xp),
    bountyXp: Number(row.bounty_xp),
    messagesCount: Number(row.messages_count),
    voiceMinutes: Number(row.voice_minutes),
    lastMessageXpAt: row.last_message_xp_at ? new Date(row.last_message_xp_at) : null,
    updatedAt: new Date(row.updated_at),
  };
}

function mapConfig(row: RawConfigRow): GuildXpConfig {
  return {
    guildId: row.guild_id,
    enabled: row.enabled !== false,
    messageXpMin: Number(row.message_xp_min),
    messageXpMax: Number(row.message_xp_max),
    messageCooldownSeconds: Number(row.message_cooldown_seconds),
    voiceXpPerMinute: Number(row.voice_xp_per_minute),
    levelUpChannelId: row.level_up_channel_id ?? null,
    leaderboardChannelId: row.leaderboard_channel_id ?? null,
    leaderboardMessageId: row.leaderboard_message_id ?? null,
    stickyLeaderboard: row.sticky_leaderboard !== false,
    updatedAt: new Date(row.updated_at),
  };
}

const configCache = new Map<string, { expiresAt: number; value: GuildXpConfig }>();
const CACHE_TTL_MS = 30_000;

export class LevelsRepository {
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

  async getConfig(guildId: string, bypassCache = false): Promise<GuildXpConfig> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = configCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.value;
    }

    const res = await this.pool.query<RawConfigRow>(
      `SELECT * FROM guild_xp_config WHERE guild_id = $1;`,
      [guildId],
    );
    const val: GuildXpConfig = res.rows[0]
      ? mapConfig(res.rows[0])
      : {
          guildId,
          enabled: true,
          messageXpMin: 12,
          messageXpMax: 20,
          messageCooldownSeconds: 60,
          voiceXpPerMinute: 5,
          levelUpChannelId: null,
          leaderboardChannelId: null,
          leaderboardMessageId: null,
          stickyLeaderboard: true,
          updatedAt: new Date(),
        };
    configCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, value: val });
    return val;
  }

  async upsertConfig(
    input: Partial<Omit<GuildXpConfig, 'updatedAt'>> & { guildId: string },
    guildName?: string,
  ): Promise<GuildXpConfig> {
    await this.ensureGuildRow(input.guildId, guildName);
    const cur = await this.getConfig(input.guildId, true);
    const minXp = input.messageXpMin ?? cur.messageXpMin;
    const maxXp = Math.max(minXp, input.messageXpMax ?? cur.messageXpMax);

    const res = await this.pool.query<RawConfigRow>(
      `INSERT INTO guild_xp_config (
         guild_id, enabled, message_xp_min, message_xp_max, message_cooldown_seconds,
         voice_xp_per_minute, level_up_channel_id, leaderboard_channel_id,
         leaderboard_message_id, sticky_leaderboard, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         message_xp_min = EXCLUDED.message_xp_min,
         message_xp_max = EXCLUDED.message_xp_max,
         message_cooldown_seconds = EXCLUDED.message_cooldown_seconds,
         voice_xp_per_minute = EXCLUDED.voice_xp_per_minute,
         level_up_channel_id = EXCLUDED.level_up_channel_id,
         leaderboard_channel_id = EXCLUDED.leaderboard_channel_id,
         leaderboard_message_id = EXCLUDED.leaderboard_message_id,
         sticky_leaderboard = EXCLUDED.sticky_leaderboard,
         updated_at = NOW()
       RETURNING *;`,
      [
        input.guildId,
        input.enabled ?? cur.enabled,
        minXp,
        maxXp,
        input.messageCooldownSeconds ?? cur.messageCooldownSeconds,
        input.voiceXpPerMinute ?? cur.voiceXpPerMinute,
        input.levelUpChannelId !== undefined ? input.levelUpChannelId : cur.levelUpChannelId,
        input.leaderboardChannelId !== undefined
          ? input.leaderboardChannelId
          : cur.leaderboardChannelId,
        input.leaderboardMessageId !== undefined
          ? input.leaderboardMessageId
          : cur.leaderboardMessageId,
        input.stickyLeaderboard ?? cur.stickyLeaderboard,
      ],
    );
    const mapped = mapConfig(res.rows[0]!);
    configCache.set(input.guildId, { expiresAt: Date.now() + CACHE_TTL_MS, value: mapped });
    return mapped;
  }

  async addXpAtomic(params: {
    guildId: string;
    guildName?: string;
    userId: string;
    amount: number;
    source: XpSource;
    voiceMinutesDelta?: number;
    checkChatCooldownSeconds?: number;
  }): Promise<{
    awarded: boolean;
    oldLevel: number;
    newLevel: number;
    record: MemberXpRecord;
  }> {
    await this.ensureGuildRow(params.guildId, params.guildName);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO member_xp_levels (guild_id, user_id)
         VALUES ($1, $2)
         ON CONFLICT (guild_id, user_id) DO NOTHING;`,
        [params.guildId, params.userId],
      );

      const lockRes = await client.query<RawXpRow>(
        `SELECT * FROM member_xp_levels WHERE guild_id = $1 AND user_id = $2 FOR UPDATE;`,
        [params.guildId, params.userId],
      );
      const current = mapXp(lockRes.rows[0]!);

      if (
        params.source === 'chat' &&
        params.checkChatCooldownSeconds &&
        params.checkChatCooldownSeconds > 0 &&
        current.lastMessageXpAt
      ) {
        const elapsedMs = Date.now() - current.lastMessageXpAt.getTime();
        if (elapsedMs < params.checkChatCooldownSeconds * 1000) {
          await client.query('COMMIT');
          return {
            awarded: false,
            oldLevel: current.level,
            newLevel: current.level,
            record: current,
          };
        }
      }

      const nextTotalXp = Math.max(0, current.totalXp + params.amount);
      const nextLevel = computeLevelFromXp(nextTotalXp);
      const chatDelta = params.source === 'chat' ? params.amount : 0;
      const voiceDelta = params.source === 'voice' ? params.amount : 0;
      const bountyDelta = params.source === 'bounty' ? params.amount : 0;
      const msgDelta = params.source === 'chat' ? 1 : 0;
      const voiceMinDelta = params.source === 'voice' ? (params.voiceMinutesDelta ?? 1) : 0;

      const updRes = await client.query<RawXpRow>(
        `UPDATE member_xp_levels
         SET total_xp = $3,
             level = $4,
             chat_xp = GREATEST(0, chat_xp + $5),
             voice_xp = GREATEST(0, voice_xp + $6),
             bounty_xp = GREATEST(0, bounty_xp + $7),
             messages_count = messages_count + $8,
             voice_minutes = voice_minutes + $9,
             last_message_xp_at = CASE WHEN $10 THEN NOW() ELSE last_message_xp_at END,
             updated_at = NOW()
         WHERE guild_id = $1 AND user_id = $2
         RETURNING *;`,
        [
          params.guildId,
          params.userId,
          nextTotalXp,
          nextLevel,
          chatDelta,
          voiceDelta,
          bountyDelta,
          msgDelta,
          voiceMinDelta,
          params.source === 'chat',
        ],
      );
      await client.query('COMMIT');
      const updated = mapXp(updRes.rows[0]!);
      return {
        awarded: true,
        oldLevel: current.level,
        newLevel: updated.level,
        record: updated,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async setMemberXp(guildId: string, userId: string, totalXp: number): Promise<MemberXpRecord> {
    await this.ensureGuildRow(guildId);
    const safeXp = Math.max(0, Math.floor(totalXp));
    const level = computeLevelFromXp(safeXp);
    const res = await this.pool.query<RawXpRow>(
      `INSERT INTO member_xp_levels (guild_id, user_id, total_xp, level, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         total_xp = EXCLUDED.total_xp,
         level = EXCLUDED.level,
         updated_at = NOW()
       RETURNING *;`,
      [guildId, userId, safeXp, level],
    );
    return mapXp(res.rows[0]!);
  }

  async resetMemberXp(guildId: string, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM member_xp_levels WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getMemberXp(guildId: string, userId: string): Promise<MemberXpRecord> {
    const res = await this.pool.query<RawXpRow>(
      `SELECT * FROM member_xp_levels WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );
    if (res.rows[0]) return mapXp(res.rows[0]);
    return {
      guildId,
      userId,
      totalXp: 0,
      level: 0,
      chatXp: 0,
      voiceXp: 0,
      bountyXp: 0,
      messagesCount: 0,
      voiceMinutes: 0,
      lastMessageXpAt: null,
      updatedAt: new Date(),
    };
  }

  async getMemberRank(
    guildId: string,
    userId: string,
  ): Promise<{ record: MemberXpRecord; rank: number; totalMembers: number }> {
    const record = await this.getMemberXp(guildId, userId);
    const res = await this.pool.query<{ rank: string; total: string }>(
      `SELECT
         (SELECT COUNT(*) + 1 FROM member_xp_levels
          WHERE guild_id = $1 AND total_xp > $2)::text AS rank,
         (SELECT COUNT(*) FROM member_xp_levels WHERE guild_id = $1)::text AS total;`,
      [guildId, record.totalXp],
    );
    const totalMembers = Math.max(1, Number.parseInt(res.rows[0]?.total ?? '0', 10));
    const rank = Number.parseInt(res.rows[0]?.rank ?? '1', 10);
    return { record, rank, totalMembers };
  }

  async listLeaderboard(
    guildId: string,
    requestedPage = 1,
    pageSize = 10,
  ): Promise<{
    entries: Array<MemberXpRecord & { rank: number }>;
    totalMembers: number;
    page: number;
    totalPages: number;
  }> {
    const countRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM member_xp_levels WHERE guild_id = $1;`,
      [guildId],
    );
    const totalMembers = Number.parseInt(countRes.rows[0]?.count ?? '0', 10);
    const totalPages = Math.max(1, Math.ceil(totalMembers / pageSize));
    const page = Math.min(Math.max(1, requestedPage), totalPages);
    const offset = (page - 1) * pageSize;

    const res = await this.pool.query<RawXpRow>(
      `SELECT * FROM member_xp_levels
       WHERE guild_id = $1
       ORDER BY total_xp DESC, updated_at ASC
       LIMIT $2 OFFSET $3;`,
      [guildId, pageSize, offset],
    );

    return {
      entries: res.rows.map((r, idx) => ({ ...mapXp(r), rank: offset + idx + 1 })),
      totalMembers,
      page,
      totalPages,
    };
  }

  async listRoleRewards(guildId: string): Promise<GuildLevelRoleReward[]> {
    const res = await this.pool.query<RawRoleRewardRow>(
      `SELECT * FROM guild_level_role_rewards WHERE guild_id = $1 ORDER BY level ASC;`,
      [guildId],
    );
    return res.rows.map((r) => ({
      guildId: r.guild_id,
      level: Number(r.level),
      roleId: r.role_id,
      label: r.label ?? null,
    }));
  }

  async upsertRoleReward(
    guildId: string,
    level: number,
    roleId: string,
    label?: string | null,
  ): Promise<GuildLevelRoleReward> {
    await this.ensureGuildRow(guildId);
    const res = await this.pool.query<RawRoleRewardRow>(
      `INSERT INTO guild_level_role_rewards (guild_id, level, role_id, label)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (guild_id, level) DO UPDATE SET
         role_id = EXCLUDED.role_id,
         label = EXCLUDED.label
       RETURNING *;`,
      [guildId, level, roleId, label ?? null],
    );
    const r = res.rows[0]!;
    return {
      guildId: r.guild_id,
      level: Number(r.level),
      roleId: r.role_id,
      label: r.label ?? null,
    };
  }

  async deleteRoleReward(guildId: string, level: number): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM guild_level_role_rewards WHERE guild_id = $1 AND level = $2;`,
      [guildId, level],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
