import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import { createDefaultMusicConfig, type GuildMusicConfig } from './types.js';

const CACHE_TTL_MS = 30_000;
const musicConfigCache = new Map<string, { expiresAt: number; config: GuildMusicConfig }>();

export function invalidateMusicConfigCache(guildId?: string): void {
  if (guildId) musicConfigCache.delete(guildId);
  else musicConfigCache.clear();
}

export class MusicRepository {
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

  async getMusicConfig(guildId: string, bypassCache = false): Promise<GuildMusicConfig> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = musicConfigCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.config;
    }

    const res = await this.pool.query<{
      guild_id: string;
      enabled: boolean;
      request_channel_id: string | null;
      dj_role_id: string | null;
      default_volume: number;
      max_queue_size: number;
      idle_disconnect_seconds: number;
      delete_user_messages: boolean;
      updated_by: string | null;
      updated_at: Date;
    }>(`SELECT * FROM guild_music_config WHERE guild_id = $1;`, [guildId]);

    const defaults = createDefaultMusicConfig(guildId);
    const row = res.rows[0];
    const config: GuildMusicConfig = row
      ? {
          guildId: row.guild_id,
          enabled: Boolean(row.enabled),
          requestChannelId: row.request_channel_id,
          djRoleId: row.dj_role_id,
          defaultVolume: Number(row.default_volume),
          maxQueueSize: Number(row.max_queue_size),
          idleDisconnectSeconds: Number(row.idle_disconnect_seconds),
          deleteUserMessages: Boolean(row.delete_user_messages),
          updatedBy: row.updated_by,
          updatedAt: new Date(row.updated_at),
        }
      : defaults;

    musicConfigCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, config });
    return config;
  }

  async upsertMusicConfig(
    config: Omit<GuildMusicConfig, 'updatedAt'>,
    guildName?: string,
  ): Promise<GuildMusicConfig> {
    await this.ensureGuildRow(config.guildId, guildName);
    const res = await this.pool.query<{ updated_at: Date }>(
      `INSERT INTO guild_music_config (
        guild_id, enabled, request_channel_id, dj_role_id,
        default_volume, max_queue_size, idle_disconnect_seconds,
        delete_user_messages, updated_by, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        request_channel_id = EXCLUDED.request_channel_id,
        dj_role_id = EXCLUDED.dj_role_id,
        default_volume = EXCLUDED.default_volume,
        max_queue_size = EXCLUDED.max_queue_size,
        idle_disconnect_seconds = EXCLUDED.idle_disconnect_seconds,
        delete_user_messages = EXCLUDED.delete_user_messages,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING updated_at;`,
      [
        config.guildId,
        config.enabled,
        config.requestChannelId,
        config.djRoleId,
        config.defaultVolume,
        config.maxQueueSize,
        config.idleDisconnectSeconds,
        config.deleteUserMessages,
        config.updatedBy,
      ],
    );

    musicConfigCache.delete(config.guildId);
    return {
      ...config,
      updatedAt: new Date(res.rows[0]?.updated_at ?? Date.now()),
    };
  }
}
