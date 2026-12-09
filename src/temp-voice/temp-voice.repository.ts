import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type { ActiveTempVoiceChannel, TempVoiceHub } from './types.js';

const HUB_CACHE_TTL_MS = 30_000;
const hubsCache = new Map<string, { expiresAt: number; hubs: TempVoiceHub[] }>();

export function invalidateTempVoiceHubsCache(guildId?: string): void {
  if (guildId) hubsCache.delete(guildId);
  else hubsCache.clear();
}

interface RawHubRow {
  id: string;
  guild_id: string;
  trigger_channel_id: string;
  category_id: string;
  name_template: string;
  default_user_limit: number;
  default_bitrate: number;
  default_locked: boolean;
  enabled: boolean;
  created_by: string;
  created_at: Date;
}

interface RawActiveRow {
  channel_id: string;
  guild_id: string;
  hub_id: string | null;
  owner_id: string;
  control_message_id: string | null;
  is_locked: boolean;
  is_hidden: boolean;
  created_at: Date;
}

function mapHub(r: RawHubRow): TempVoiceHub {
  return {
    id: r.id,
    guildId: r.guild_id,
    triggerChannelId: r.trigger_channel_id,
    categoryId: r.category_id,
    nameTemplate: r.name_template,
    defaultUserLimit: Number(r.default_user_limit),
    defaultBitrate: Number(r.default_bitrate),
    defaultLocked: Boolean(r.default_locked),
    enabled: Boolean(r.enabled),
    createdBy: r.created_by,
    createdAt: new Date(r.created_at),
  };
}

function mapActive(r: RawActiveRow): ActiveTempVoiceChannel {
  return {
    channelId: r.channel_id,
    guildId: r.guild_id,
    hubId: r.hub_id,
    ownerId: r.owner_id,
    controlMessageId: r.control_message_id,
    isLocked: Boolean(r.is_locked),
    isHidden: Boolean(r.is_hidden),
    createdAt: new Date(r.created_at),
  };
}

export class TempVoiceRepository {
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

  async listHubs(guildId: string, bypassCache = false): Promise<TempVoiceHub[]> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = hubsCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.hubs;
    }

    const res = await this.pool.query<RawHubRow>(
      `SELECT * FROM temp_voice_hubs WHERE guild_id = $1 ORDER BY created_at DESC;`,
      [guildId],
    );
    const hubs = res.rows.map(mapHub);
    hubsCache.set(guildId, { expiresAt: now + HUB_CACHE_TTL_MS, hubs });
    return hubs;
  }

  async createHub(input: {
    guildId: string;
    guildName?: string;
    triggerChannelId: string;
    categoryId: string;
    nameTemplate: string;
    defaultUserLimit: number;
    defaultBitrate: number;
    defaultLocked: boolean;
    enabled: boolean;
    createdBy: string;
  }): Promise<TempVoiceHub> {
    await this.ensureGuildRow(input.guildId, input.guildName);
    const res = await this.pool.query<RawHubRow>(
      `INSERT INTO temp_voice_hubs (
        guild_id, trigger_channel_id, category_id, name_template,
        default_user_limit, default_bitrate, default_locked, enabled, created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *;`,
      [
        input.guildId,
        input.triggerChannelId,
        input.categoryId,
        input.nameTemplate,
        input.defaultUserLimit,
        input.defaultBitrate,
        input.defaultLocked,
        input.enabled,
        input.createdBy,
      ],
    );
    invalidateTempVoiceHubsCache(input.guildId);
    return mapHub(res.rows[0]!);
  }

  async updateHub(
    guildId: string,
    hubId: string,
    updates: Partial<{
      triggerChannelId: string;
      categoryId: string;
      nameTemplate: string;
      defaultUserLimit: number;
      defaultBitrate: number;
      defaultLocked: boolean;
      enabled: boolean;
    }>,
  ): Promise<TempVoiceHub | null> {
    const res = await this.pool.query<RawHubRow>(
      `UPDATE temp_voice_hubs
       SET trigger_channel_id = COALESCE($3, trigger_channel_id),
           category_id = COALESCE($4, category_id),
           name_template = COALESCE($5, name_template),
           default_user_limit = COALESCE($6, default_user_limit),
           default_bitrate = COALESCE($7, default_bitrate),
           default_locked = COALESCE($8, default_locked),
           enabled = COALESCE($9, enabled)
       WHERE id = $1 AND guild_id = $2
       RETURNING *;`,
      [
        hubId,
        guildId,
        updates.triggerChannelId ?? null,
        updates.categoryId ?? null,
        updates.nameTemplate ?? null,
        updates.defaultUserLimit ?? null,
        updates.defaultBitrate ?? null,
        updates.defaultLocked ?? null,
        updates.enabled ?? null,
      ],
    );
    invalidateTempVoiceHubsCache(guildId);
    return res.rows[0] ? mapHub(res.rows[0]) : null;
  }

  async deleteHub(guildId: string, hubId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM temp_voice_hubs WHERE id = $1 AND guild_id = $2;`,
      [hubId, guildId],
    );
    invalidateTempVoiceHubsCache(guildId);
    return (res.rowCount ?? 0) > 0;
  }

  async createActiveChannel(input: {
    channelId: string;
    guildId: string;
    hubId: string | null;
    ownerId: string;
    controlMessageId: string | null;
    isLocked: boolean;
    isHidden: boolean;
  }): Promise<ActiveTempVoiceChannel> {
    const res = await this.pool.query<RawActiveRow>(
      `INSERT INTO active_temp_voice_channels (
        channel_id, guild_id, hub_id, owner_id, control_message_id, is_locked, is_hidden
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *;`,
      [
        input.channelId,
        input.guildId,
        input.hubId,
        input.ownerId,
        input.controlMessageId,
        input.isLocked,
        input.isHidden,
      ],
    );
    return mapActive(res.rows[0]!);
  }

  async getActiveChannel(channelId: string): Promise<ActiveTempVoiceChannel | null> {
    const res = await this.pool.query<RawActiveRow>(
      `SELECT * FROM active_temp_voice_channels WHERE channel_id = $1;`,
      [channelId],
    );
    return res.rows[0] ? mapActive(res.rows[0]) : null;
  }

  async listActiveChannels(guildId?: string): Promise<ActiveTempVoiceChannel[]> {
    const res = guildId
      ? await this.pool.query<RawActiveRow>(
          `SELECT * FROM active_temp_voice_channels WHERE guild_id = $1 ORDER BY created_at DESC;`,
          [guildId],
        )
      : await this.pool.query<RawActiveRow>(
          `SELECT * FROM active_temp_voice_channels ORDER BY created_at DESC;`,
        );
    return res.rows.map(mapActive);
  }

  async updateActiveChannelState(
    channelId: string,
    updates: Partial<{
      ownerId: string;
      controlMessageId: string | null;
      isLocked: boolean;
      isHidden: boolean;
    }>,
  ): Promise<ActiveTempVoiceChannel | null> {
    const res = await this.pool.query<RawActiveRow>(
      `UPDATE active_temp_voice_channels
       SET owner_id = COALESCE($2, owner_id),
           control_message_id = COALESCE($3, control_message_id),
           is_locked = COALESCE($4, is_locked),
           is_hidden = COALESCE($5, is_hidden)
       WHERE channel_id = $1
       RETURNING *;`,
      [
        channelId,
        updates.ownerId ?? null,
        updates.controlMessageId ?? null,
        updates.isLocked ?? null,
        updates.isHidden ?? null,
      ],
    );
    return res.rows[0] ? mapActive(res.rows[0]) : null;
  }

  async deleteActiveChannel(channelId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM active_temp_voice_channels WHERE channel_id = $1;`,
      [channelId],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
