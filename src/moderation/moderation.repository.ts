import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import {
  createDefaultAutoModConfig,
  DEFAULT_ESCALATION_RULES,
  type EscalationRule,
  type GuildAutoModConfig,
  type ModerationAction,
  type ModerationCase,
  type TempPunishment,
  type UserNote,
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
      escalation_rules?: EscalationRule[];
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
          escalationRules:
            Array.isArray(row.escalation_rules) && row.escalation_rules.length > 0
              ? row.escalation_rules
              : [...DEFAULT_ESCALATION_RULES],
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
        guild_id, enabled, mod_log_channel_id, dm_on_punish, reason_aliases, rules, join_gate, escalation_rules, updated_by, updated_at
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9, NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        mod_log_channel_id = EXCLUDED.mod_log_channel_id,
        dm_on_punish = EXCLUDED.dm_on_punish,
        reason_aliases = EXCLUDED.reason_aliases,
        rules = EXCLUDED.rules,
        join_gate = EXCLUDED.join_gate,
        escalation_rules = EXCLUDED.escalation_rules,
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
        JSON.stringify(config.escalationRules ?? DEFAULT_ESCALATION_RULES),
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
      `SELECT id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, COALESCE(deleted, FALSE) AS deleted, log_channel_id, log_message_id, metadata, created_at
       FROM moderation_cases
       WHERE guild_id = $1 AND user_id = $2 AND COALESCE(deleted, FALSE) = FALSE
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
      `SELECT id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, COALESCE(deleted, FALSE) AS deleted, log_channel_id, log_message_id, metadata, created_at
       FROM moderation_cases
       WHERE guild_id = $1 AND COALESCE(deleted, FALSE) = FALSE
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

  async getCaseByNumber(guildId: string, caseNumber: number): Promise<ModerationCase | null> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      case_number: number;
      user_id: string;
      moderator_id: string;
      action: ModerationAction;
      reason: string;
      active: boolean;
      deleted?: boolean;
      log_channel_id?: string | null;
      log_message_id?: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, COALESCE(deleted, FALSE) AS deleted, log_channel_id, log_message_id, metadata, created_at
       FROM moderation_cases
       WHERE guild_id = $1 AND case_number = $2;`,
      [guildId, caseNumber],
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
      deleted: Boolean(r.deleted),
      logChannelId: r.log_channel_id ?? null,
      logMessageId: r.log_message_id ?? null,
      metadata: r.metadata ?? {},
      createdAt: new Date(r.created_at),
    };
  }

  async updateCaseLogMessage(
    guildId: string,
    caseNumber: number,
    logChannelId: string,
    logMessageId: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE moderation_cases
       SET log_channel_id = $3, log_message_id = $4
       WHERE guild_id = $1 AND case_number = $2;`,
      [guildId, caseNumber, logChannelId, logMessageId],
    );
  }

  async updateCaseReason(
    guildId: string,
    caseNumber: number,
    reason: string,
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
      log_channel_id?: string | null;
      log_message_id?: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `UPDATE moderation_cases
       SET reason = $3
       WHERE guild_id = $1 AND case_number = $2
       RETURNING id::text, guild_id, case_number, user_id, moderator_id, action, reason, active, log_channel_id, log_message_id, metadata, created_at;`,
      [guildId, caseNumber, reason],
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
      logChannelId: r.log_channel_id ?? null,
      logMessageId: r.log_message_id ?? null,
      metadata: r.metadata ?? {},
      createdAt: new Date(r.created_at),
    };
  }

  async softDeleteWarning(guildId: string, caseNumber: number): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE moderation_cases
       SET deleted = TRUE, active = FALSE
       WHERE guild_id = $1 AND case_number = $2 AND action IN ('WARN', 'AUTOMOD_WARN') AND COALESCE(deleted, FALSE) = FALSE;`,
      [guildId, caseNumber],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async clearWarnings(guildId: string, userId: string): Promise<number> {
    const res = await this.pool.query(
      `UPDATE moderation_cases
       SET deleted = TRUE, active = FALSE
       WHERE guild_id = $1 AND user_id = $2 AND action IN ('WARN', 'AUTOMOD_WARN') AND COALESCE(deleted, FALSE) = FALSE;`,
      [guildId, userId],
    );
    return res.rowCount ?? 0;
  }

  async countActiveWarnings(guildId: string, userId: string): Promise<number> {
    const res = await this.pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM moderation_cases
       WHERE guild_id = $1 AND user_id = $2 AND action IN ('WARN', 'AUTOMOD_WARN') AND active = TRUE AND COALESCE(deleted, FALSE) = FALSE;`,
      [guildId, userId],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async addNote(guildId: string, userId: string, authorId: string, note: string, guildName?: string): Promise<UserNote> {
    await this.ensureGuildRow(guildId, guildName);
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      user_id: string;
      author_id: string;
      note: string;
      created_at: Date;
    }>(
      `INSERT INTO user_notes (guild_id, user_id, author_id, note)
       VALUES ($1, $2, $3, $4)
       RETURNING id::text, guild_id, user_id, author_id, note, created_at;`,
      [guildId, userId, authorId, note],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      guildId: r.guild_id,
      userId: r.user_id,
      authorId: r.author_id,
      note: r.note,
      createdAt: new Date(r.created_at),
    };
  }

  async listNotes(guildId: string, userId: string, limit = 25): Promise<UserNote[]> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      user_id: string;
      author_id: string;
      note: string;
      created_at: Date;
    }>(
      `SELECT id::text, guild_id, user_id, author_id, note, created_at
       FROM user_notes
       WHERE guild_id = $1 AND user_id = $2
       ORDER BY created_at DESC
       LIMIT $3;`,
      [guildId, userId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      guildId: r.guild_id,
      userId: r.user_id,
      authorId: r.author_id,
      note: r.note,
      createdAt: new Date(r.created_at),
    }));
  }

  async createTempPunishment(input: {
    guildId: string;
    guildName?: string;
    userId: string;
    moderatorId: string;
    type: 'TEMPBAN' | 'TEMPROLE';
    roleId?: string | null;
    caseNumber?: number | null;
    reason?: string | null;
    expiresAt: Date;
  }): Promise<TempPunishment> {
    await this.ensureGuildRow(input.guildId, input.guildName);
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      user_id: string;
      moderator_id: string;
      type: 'TEMPBAN' | 'TEMPROLE';
      role_id: string | null;
      case_number: number | null;
      reason: string | null;
      expires_at: Date;
      completed: boolean;
      created_at: Date;
    }>(
      `INSERT INTO temp_punishments (guild_id, user_id, moderator_id, type, role_id, case_number, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id::text, guild_id, user_id, moderator_id, type, role_id, case_number, reason, expires_at, completed, created_at;`,
      [
        input.guildId,
        input.userId,
        input.moderatorId,
        input.type,
        input.roleId ?? null,
        input.caseNumber ?? null,
        input.reason ?? null,
        input.expiresAt,
      ],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      guildId: r.guild_id,
      userId: r.user_id,
      moderatorId: r.moderator_id,
      type: r.type,
      roleId: r.role_id,
      caseNumber: r.case_number !== null ? Number(r.case_number) : null,
      reason: r.reason,
      expiresAt: new Date(r.expires_at),
      completed: Boolean(r.completed),
      createdAt: new Date(r.created_at),
    };
  }

  async getDueTempPunishments(limit = 25): Promise<TempPunishment[]> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      user_id: string;
      moderator_id: string;
      type: 'TEMPBAN' | 'TEMPROLE';
      role_id: string | null;
      case_number: number | null;
      reason: string | null;
      expires_at: Date;
      completed: boolean;
      created_at: Date;
    }>(
      `SELECT id::text, guild_id, user_id, moderator_id, type, role_id, case_number, reason, expires_at, completed, created_at
       FROM temp_punishments
       WHERE completed = FALSE AND expires_at <= NOW()
       ORDER BY expires_at ASC
       LIMIT $1;`,
      [limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      guildId: r.guild_id,
      userId: r.user_id,
      moderatorId: r.moderator_id,
      type: r.type,
      roleId: r.role_id,
      caseNumber: r.case_number !== null ? Number(r.case_number) : null,
      reason: r.reason,
      expiresAt: new Date(r.expires_at),
      completed: Boolean(r.completed),
      createdAt: new Date(r.created_at),
    }));
  }

  async markTempPunishmentCompleted(id: string): Promise<void> {
    await this.pool.query(`UPDATE temp_punishments SET completed = TRUE WHERE id = $1::bigint;`, [id]);
  }
}
