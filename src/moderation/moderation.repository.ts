import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import {
  createDefaultAutoModConfig,
  type GuildAutoModConfig,
  type ModerationAction,
  type ModerationCase,
} from './types.js';

const AUTOMOD_CACHE_TTL_MS = 30_000;
const automodConfigCache = new Map<string, { expiresAt: number; config: GuildAutoModConfig }>();

export function invalidateAutoModConfigCache(guildId?: string): void {
  if (guildId) automodConfigCache.delete(guildId);
  else automodConfigCache.clear();
}

export class ModerationRepository {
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

  async getAutoModConfig(guildId: string, bypassCache = false): Promise<GuildAutoModConfig> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = automodConfigCache.get(guildId);
      if (cached && cached.expiresAt > now) {
        return cached.config;
      }
    }

    const res = await this.pool.query<{
      guild_id: string;
      enabled: boolean;
      mod_log_channel_id: string | null;
      dm_on_punish: boolean;
      reason_aliases: Record<string, string>;
      rules: Partial<GuildAutoModConfig['rules']>;
      join_gate: Partial<GuildAutoModConfig['joinGate']>;
      updated_by: string | null;
      updated_at: Date;
    }>(`SELECT * FROM guild_automod_config WHERE guild_id = $1;`, [guildId]);

    const defaults = createDefaultAutoModConfig(guildId);
    const row = res.rows[0];
    const merged: GuildAutoModConfig = row
      ? {
          guildId: row.guild_id,
          enabled: Boolean(row.enabled),
          modLogChannelId: row.mod_log_channel_id,
          dmOnPunish: Boolean(row.dm_on_punish),
          reasonAliases:
            row.reason_aliases && Object.keys(row.reason_aliases).length > 0
              ? row.reason_aliases
              : defaults.reasonAliases,
          rules: {
            antiInvite: { ...defaults.rules.antiInvite, ...(row.rules?.antiInvite ?? {}) },
            antiLink: { ...defaults.rules.antiLink, ...(row.rules?.antiLink ?? {}) },
            antiSpam: { ...defaults.rules.antiSpam, ...(row.rules?.antiSpam ?? {}) },
            antiMassMention: {
              ...defaults.rules.antiMassMention,
              ...(row.rules?.antiMassMention ?? {}),
            },
            badWords: { ...defaults.rules.badWords, ...(row.rules?.badWords ?? {}) },
            capsFilter: { ...defaults.rules.capsFilter, ...(row.rules?.capsFilter ?? {}) },
          },
          joinGate: { ...defaults.joinGate, ...(row.join_gate ?? {}) },
          updatedBy: row.updated_by,
          updatedAt: new Date(row.updated_at),
        }
      : defaults;

    automodConfigCache.set(guildId, { expiresAt: now + AUTOMOD_CACHE_TTL_MS, config: merged });
    return merged;
  }

  async upsertAutoModConfig(
    config: Omit<GuildAutoModConfig, 'updatedAt'>,
    guildName?: string,
  ): Promise<GuildAutoModConfig> {
    await this.ensureGuildRow(config.guildId, guildName);
    const res = await this.pool.query<{ updated_at: Date }>(
      `INSERT INTO guild_automod_config (
        guild_id, enabled, mod_log_channel_id, dm_on_punish, reason_aliases, rules, join_gate, updated_by, updated_at
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        mod_log_channel_id = EXCLUDED.mod_log_channel_id,
        dm_on_punish = EXCLUDED.dm_on_punish,
        reason_aliases = EXCLUDED.reason_aliases,
        rules = EXCLUDED.rules,
        join_gate = EXCLUDED.join_gate,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING updated_at;`,
      [
        config.guildId,
        config.enabled,
        config.modLogChannelId,
        config.dmOnPunish,
        JSON.stringify(config.reasonAliases),
        JSON.stringify(config.rules),
        JSON.stringify(config.joinGate),
        config.updatedBy,
      ],
    );

    invalidateAutoModConfigCache(config.guildId);
    return {
      ...config,
      updatedAt: new Date(res.rows[0]?.updated_at ?? Date.now()),
    };
  }

  async createCase(input: {
    guildId: string;
    guildName?: string;
    userId: string;
    moderatorId: string;
    action: ModerationAction;
    reason: string;
    metadata?: Record<string, unknown>;
  }): Promise<ModerationCase> {
    await this.ensureGuildRow(input.guildId, input.guildName);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1));`, [`mod_case:${input.guildId}`]);

      const nextRes = await client.query<{ next_num: number }>(
        `SELECT COALESCE(MAX(case_number), 0) + 1 AS next_num
         FROM moderation_cases
         WHERE guild_id = $1;`,
        [input.guildId],
      );
      const caseNumber = Number(nextRes.rows[0]?.next_num ?? 1);

      const insRes = await client.query<{
        id: string;
        guild_id: string;
        case_number: number;
        user_id: string;
        moderator_id: string;
        action: ModerationAction;
        reason: string;
        active: boolean;
        metadata: Record<string, unknown>;
        created_at: Date;
      }>(
        `INSERT INTO moderation_cases (
          guild_id, case_number, user_id, moderator_id, action, reason, active, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7::jsonb)
        RETURNING id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, metadata, created_at;`,
        [
          input.guildId,
          caseNumber,
          input.userId,
          input.moderatorId,
          input.action,
          input.reason,
          JSON.stringify(input.metadata ?? {}),
        ],
      );

      await client.query('COMMIT');
      const r = insRes.rows[0]!;
      return {
        id: r.id,
        guildId: r.guild_id,
        caseNumber: Number(r.case_number),
        userId: r.user_id,
        moderatorId: r.moderator_id,
        action: r.action,
        reason: r.reason,
        active: Boolean(r.active),
        metadata: r.metadata ?? {},
        createdAt: new Date(r.created_at),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async getUserCases(guildId: string, userId: string, limit = 25): Promise<ModerationCase[]> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      case_number: number;
      user_id: string;
      moderator_id: string;
      action: ModerationAction;
      reason: string;
      active: boolean;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, metadata, created_at
       FROM moderation_cases
       WHERE guild_id = $1 AND user_id = $2
       ORDER BY case_number DESC
       LIMIT $3;`,
      [guildId, userId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      guildId: r.guild_id,
      caseNumber: Number(r.case_number),
      userId: r.user_id,
      moderatorId: r.moderator_id,
      action: r.action,
      reason: r.reason,
      active: Boolean(r.active),
      metadata: r.metadata ?? {},
      createdAt: new Date(r.created_at),
    }));
  }

  async getRecentCases(guildId: string, limit = 50): Promise<ModerationCase[]> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      case_number: number;
      user_id: string;
      moderator_id: string;
      action: ModerationAction;
      reason: string;
      active: boolean;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, metadata, created_at
       FROM moderation_cases
       WHERE guild_id = $1
       ORDER BY case_number DESC
       LIMIT $2;`,
      [guildId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      guildId: r.guild_id,
      caseNumber: Number(r.case_number),
      userId: r.user_id,
      moderatorId: r.moderator_id,
      action: r.action,
      reason: r.reason,
      active: Boolean(r.active),
      metadata: r.metadata ?? {},
      createdAt: new Date(r.created_at),
    }));
  }

  async pardonCase(
    guildId: string,
    caseNumber: number,
    moderatorId: string,
    pardonReason: string,
  ): Promise<ModerationCase | null> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      case_number: number;
      user_id: string;
      moderator_id: string;
      action: ModerationAction;
      reason: string;
      active: boolean;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `UPDATE moderation_cases
       SET active = FALSE,
           metadata = metadata || jsonb_build_object('pardonedBy', $3::text, 'pardonReason', $4::text, 'pardonedAt', NOW()::text)
       WHERE guild_id = $1 AND case_number = $2
       RETURNING id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, metadata, created_at;`,
      [guildId, caseNumber, moderatorId, pardonReason],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      guildId: r.guild_id,
      caseNumber: Number(r.case_number),
      userId: r.user_id,
      moderatorId: r.moderator_id,
      action: r.action,
      reason: r.reason,
      active: Boolean(r.active),
      metadata: r.metadata ?? {},
      createdAt: new Date(r.created_at),
    };
  }
}
