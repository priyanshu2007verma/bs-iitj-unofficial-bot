import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import {
  type ChannelStickyMessage,
  createDefaultLoggingConfig,
  createDefaultWelcomeConfig,
  type GuildLoggingConfig,
  type GuildWelcomeConfig,
} from './types.js';

const CACHE_TTL_MS = 30_000;
const loggingCache = new Map<string, { expiresAt: number; config: GuildLoggingConfig }>();
const welcomeCache = new Map<string, { expiresAt: number; config: GuildWelcomeConfig }>();
const stickyCache = new Map<string, { expiresAt: number; map: Map<string, ChannelStickyMessage> }>();

export function invalidateServerOpsCaches(guildId?: string): void {
  if (guildId) {
    loggingCache.delete(guildId);
    welcomeCache.delete(guildId);
    stickyCache.delete(guildId);
  } else {
    loggingCache.clear();
    welcomeCache.clear();
    stickyCache.clear();
  }
}

export class ServerOpsRepository {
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

  // ---------------------------------------------------------------------------
  // Guild Logging Config
  // ---------------------------------------------------------------------------
  async getLoggingConfig(guildId: string, bypassCache = false): Promise<GuildLoggingConfig> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = loggingCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.config;
    }

    const res = await this.pool.query<{
      guild_id: string;
      enabled: boolean;
      message_log_channel_id: string | null;
      member_log_channel_id: string | null;
      voice_log_channel_id: string | null;
      server_log_channel_id: string | null;
      ignored_channel_ids: string[];
      enabled_events: Partial<GuildLoggingConfig['enabledEvents']>;
      updated_by: string | null;
      updated_at: Date;
    }>(`SELECT * FROM guild_logging_config WHERE guild_id = $1;`, [guildId]);

    const defaults = createDefaultLoggingConfig(guildId);
    const row = res.rows[0];
    const config: GuildLoggingConfig = row
      ? {
          guildId: row.guild_id,
          enabled: Boolean(row.enabled),
          messageLogChannelId: row.message_log_channel_id,
          memberLogChannelId: row.member_log_channel_id,
          voiceLogChannelId: row.voice_log_channel_id,
          serverLogChannelId: row.server_log_channel_id,
          ignoredChannelIds: row.ignored_channel_ids ?? [],
          enabledEvents: { ...defaults.enabledEvents, ...(row.enabled_events ?? {}) },
          updatedBy: row.updated_by,
          updatedAt: new Date(row.updated_at),
        }
      : defaults;

    loggingCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, config });
    return config;
  }

  async upsertLoggingConfig(
    config: Omit<GuildLoggingConfig, 'updatedAt'>,
    guildName?: string,
  ): Promise<GuildLoggingConfig> {
    await this.ensureGuildRow(config.guildId, guildName);
    const res = await this.pool.query<{ updated_at: Date }>(
      `INSERT INTO guild_logging_config (
        guild_id, enabled, message_log_channel_id, member_log_channel_id, voice_log_channel_id,
        server_log_channel_id, ignored_channel_ids, enabled_events, updated_by, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::jsonb, $9, NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        message_log_channel_id = EXCLUDED.message_log_channel_id,
        member_log_channel_id = EXCLUDED.member_log_channel_id,
        voice_log_channel_id = EXCLUDED.voice_log_channel_id,
        server_log_channel_id = EXCLUDED.server_log_channel_id,
        ignored_channel_ids = EXCLUDED.ignored_channel_ids,
        enabled_events = EXCLUDED.enabled_events,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING updated_at;`,
      [
        config.guildId,
        config.enabled,
        config.messageLogChannelId,
        config.memberLogChannelId,
        config.voiceLogChannelId,
        config.serverLogChannelId,
        config.ignoredChannelIds,
        JSON.stringify(config.enabledEvents),
        config.updatedBy,
      ],
    );

    loggingCache.delete(config.guildId);
    return {
      ...config,
      updatedAt: new Date(res.rows[0]?.updated_at ?? Date.now()),
    };
  }

  // ---------------------------------------------------------------------------
  // Guild Welcome / Goodbye Config
  // ---------------------------------------------------------------------------
  async getWelcomeConfig(guildId: string, bypassCache = false): Promise<GuildWelcomeConfig> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = welcomeCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.config;
    }

    const res = await this.pool.query<{
      guild_id: string;
      welcome_enabled: boolean;
      welcome_channel_id: string | null;
      welcome_message: string;
      welcome_embed: Partial<GuildWelcomeConfig['welcomeEmbed']>;
      welcome_content?: string | null;
      welcome_embed_enabled?: boolean | null;
      welcome_embed_title?: string | null;
      welcome_embed_description?: string | null;
      welcome_embed_color?: string | null;
      welcome_thumbnail_url?: string | null;
      welcome_image_url?: string | null;
      welcome_footer_text?: string | null;
      goodbye_enabled: boolean;
      goodbye_channel_id: string | null;
      goodbye_message: string;
      goodbye_embed: Partial<GuildWelcomeConfig['goodbyeEmbed']>;
      goodbye_content?: string | null;
      goodbye_embed_enabled?: boolean | null;
      goodbye_embed_title?: string | null;
      goodbye_embed_description?: string | null;
      goodbye_embed_color?: string | null;
      goodbye_thumbnail_url?: string | null;
      goodbye_image_url?: string | null;
      goodbye_footer_text?: string | null;
      updated_by: string | null;
      updated_at: Date;
    }>(`SELECT * FROM guild_welcome_config WHERE guild_id = $1;`, [guildId]);

    const defaults = createDefaultWelcomeConfig(guildId);
    const row = res.rows[0];
    const config: GuildWelcomeConfig = row
      ? {
          guildId: row.guild_id,
          welcomeEnabled: Boolean(row.welcome_enabled),
          welcomeChannelId: row.welcome_channel_id,
          welcomeMessage: row.welcome_content ?? row.welcome_message ?? defaults.welcomeMessage,
          welcomeEmbed: {
            ...defaults.welcomeEmbed,
            ...(row.welcome_embed ?? {}),
            ...(row.welcome_embed_enabled !== undefined && row.welcome_embed_enabled !== null
              ? { enabled: Boolean(row.welcome_embed_enabled) }
              : {}),
            ...(row.welcome_embed_title !== undefined && row.welcome_embed_title !== null
              ? { title: row.welcome_embed_title }
              : {}),
            ...(row.welcome_embed_description !== undefined &&
            row.welcome_embed_description !== null
              ? { description: row.welcome_embed_description }
              : {}),
            ...(row.welcome_embed_color !== undefined && row.welcome_embed_color !== null
              ? { color: row.welcome_embed_color }
              : {}),
            ...(row.welcome_thumbnail_url !== undefined && row.welcome_thumbnail_url !== null
              ? { thumbnailUrl: row.welcome_thumbnail_url }
              : {}),
            ...(row.welcome_image_url !== undefined && row.welcome_image_url !== null
              ? { bannerUrl: row.welcome_image_url }
              : {}),
            ...(row.welcome_footer_text !== undefined && row.welcome_footer_text !== null
              ? { footer: row.welcome_footer_text }
              : {}),
          },
          goodbyeEnabled: Boolean(row.goodbye_enabled),
          goodbyeChannelId: row.goodbye_channel_id,
          goodbyeMessage: row.goodbye_content ?? row.goodbye_message ?? defaults.goodbyeMessage,
          goodbyeEmbed: {
            ...defaults.goodbyeEmbed,
            ...(row.goodbye_embed ?? {}),
            ...(row.goodbye_embed_enabled !== undefined && row.goodbye_embed_enabled !== null
              ? { enabled: Boolean(row.goodbye_embed_enabled) }
              : {}),
            ...(row.goodbye_embed_title !== undefined && row.goodbye_embed_title !== null
              ? { title: row.goodbye_embed_title }
              : {}),
            ...(row.goodbye_embed_description !== undefined &&
            row.goodbye_embed_description !== null
              ? { description: row.goodbye_embed_description }
              : {}),
            ...(row.goodbye_embed_color !== undefined && row.goodbye_embed_color !== null
              ? { color: row.goodbye_embed_color }
              : {}),
            ...(row.goodbye_thumbnail_url !== undefined && row.goodbye_thumbnail_url !== null
              ? { thumbnailUrl: row.goodbye_thumbnail_url }
              : {}),
            ...(row.goodbye_image_url !== undefined && row.goodbye_image_url !== null
              ? { bannerUrl: row.goodbye_image_url }
              : {}),
            ...(row.goodbye_footer_text !== undefined && row.goodbye_footer_text !== null
              ? { footer: row.goodbye_footer_text }
              : {}),
          },
          updatedBy: row.updated_by,
          updatedAt: new Date(row.updated_at),
        }
      : defaults;

    welcomeCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, config });
    return config;
  }

  async upsertWelcomeConfig(
    config: Omit<GuildWelcomeConfig, 'updatedAt'>,
    guildName?: string,
  ): Promise<GuildWelcomeConfig> {
    await this.ensureGuildRow(config.guildId, guildName);
    const res = await this.pool.query<{ updated_at: Date }>(
      `INSERT INTO guild_welcome_config (
        guild_id, welcome_enabled, welcome_channel_id, welcome_message, welcome_embed,
        welcome_content, welcome_embed_enabled, welcome_embed_title, welcome_embed_description,
        welcome_embed_color, welcome_thumbnail_url, welcome_image_url, welcome_footer_text,
        goodbye_enabled, goodbye_channel_id, goodbye_message, goodbye_embed,
        goodbye_content, goodbye_embed_enabled, goodbye_embed_title, goodbye_embed_description,
        goodbye_embed_color, goodbye_thumbnail_url, goodbye_image_url, goodbye_footer_text,
        updated_by, updated_at
      )
      VALUES (
        $1, $2, $3, $4, $5::jsonb,
        $4, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15, $16::jsonb,
        $15, $17, $18, $19,
        $20, $21, $22, $23,
        $24, NOW()
      )
      ON CONFLICT (guild_id) DO UPDATE SET
        welcome_enabled = EXCLUDED.welcome_enabled,
        welcome_channel_id = EXCLUDED.welcome_channel_id,
        welcome_message = EXCLUDED.welcome_message,
        welcome_embed = EXCLUDED.welcome_embed,
        welcome_content = EXCLUDED.welcome_content,
        welcome_embed_enabled = EXCLUDED.welcome_embed_enabled,
        welcome_embed_title = EXCLUDED.welcome_embed_title,
        welcome_embed_description = EXCLUDED.welcome_embed_description,
        welcome_embed_color = EXCLUDED.welcome_embed_color,
        welcome_thumbnail_url = EXCLUDED.welcome_thumbnail_url,
        welcome_image_url = EXCLUDED.welcome_image_url,
        welcome_footer_text = EXCLUDED.welcome_footer_text,
        goodbye_enabled = EXCLUDED.goodbye_enabled,
        goodbye_channel_id = EXCLUDED.goodbye_channel_id,
        goodbye_message = EXCLUDED.goodbye_message,
        goodbye_embed = EXCLUDED.goodbye_embed,
        goodbye_content = EXCLUDED.goodbye_content,
        goodbye_embed_enabled = EXCLUDED.goodbye_embed_enabled,
        goodbye_embed_title = EXCLUDED.goodbye_embed_title,
        goodbye_embed_description = EXCLUDED.goodbye_embed_description,
        goodbye_embed_color = EXCLUDED.goodbye_embed_color,
        goodbye_thumbnail_url = EXCLUDED.goodbye_thumbnail_url,
        goodbye_image_url = EXCLUDED.goodbye_image_url,
        goodbye_footer_text = EXCLUDED.goodbye_footer_text,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING updated_at;`,
      [
        config.guildId,
        config.welcomeEnabled,
        config.welcomeChannelId,
        config.welcomeMessage,
        JSON.stringify(config.welcomeEmbed),
        config.welcomeEmbed.enabled,
        config.welcomeEmbed.title ?? '',
        config.welcomeEmbed.description ?? '',
        config.welcomeEmbed.color ?? '#38BDF8',
        config.welcomeEmbed.thumbnailUrl ?? '',
        config.welcomeEmbed.bannerUrl ?? '',
        config.welcomeEmbed.footer ?? '',
        config.goodbyeEnabled,
        config.goodbyeChannelId,
        config.goodbyeMessage,
        JSON.stringify(config.goodbyeEmbed),
        config.goodbyeEmbed.enabled,
        config.goodbyeEmbed.title ?? '',
        config.goodbyeEmbed.description ?? '',
        config.goodbyeEmbed.color ?? '#F43F5E',
        config.goodbyeEmbed.thumbnailUrl ?? '',
        config.goodbyeEmbed.bannerUrl ?? '',
        config.goodbyeEmbed.footer ?? '',
        config.updatedBy,
      ],
    );

    welcomeCache.delete(config.guildId);
    return {
      ...config,
      updatedAt: new Date(res.rows[0]?.updated_at ?? Date.now()),
    };
  }

  // ---------------------------------------------------------------------------
  // Channel Sticky Messages
  // ---------------------------------------------------------------------------
  async getStickyMap(
    guildId: string,
    bypassCache = false,
  ): Promise<Map<string, ChannelStickyMessage>> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = stickyCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.map;
    }

    const res = await this.pool.query<{
      guild_id: string;
      channel_id: string;
      enabled: boolean;
      title: string | null;
      content: string;
      embed_color: string | null;
      message_interval: number;
      cooldown_seconds: number;
      last_sticky_message_id: string | null;
      created_by: string;
      updated_at: Date;
    }>(`SELECT * FROM channel_sticky_messages WHERE guild_id = $1 ORDER BY channel_id ASC;`, [
      guildId,
    ]);

    const map = new Map<string, ChannelStickyMessage>();
    for (const r of res.rows) {
      map.set(r.channel_id, {
        guildId: r.guild_id,
        channelId: r.channel_id,
        enabled: Boolean(r.enabled),
        title: r.title,
        content: r.content,
        embedColor: r.embed_color ?? '#5865F2',
        messageInterval: Number(r.message_interval),
        cooldownSeconds: Number(r.cooldown_seconds),
        lastStickyMessageId: r.last_sticky_message_id,
        createdBy: r.created_by,
        updatedAt: new Date(r.updated_at),
      });
    }

    stickyCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, map });
    return map;
  }

  async listStickyMessages(guildId: string): Promise<ChannelStickyMessage[]> {
    const map = await this.getStickyMap(guildId, true);
    return Array.from(map.values());
  }

  async upsertStickyMessage(
    input: {
      guildId: string;
      guildName?: string;
      channelId: string;
      enabled: boolean;
      title?: string | null;
      content: string;
      embedColor: string;
      messageInterval: number;
      cooldownSeconds: number;
      createdBy: string;
    },
  ): Promise<ChannelStickyMessage> {
    await this.ensureGuildRow(input.guildId, input.guildName);
    const res = await this.pool.query<{
      last_sticky_message_id: string | null;
      updated_at: Date;
    }>(
      `INSERT INTO channel_sticky_messages (
        guild_id, channel_id, enabled, title, content, embed_color, message_interval, cooldown_seconds, created_by, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
      ON CONFLICT (guild_id, channel_id) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        title = EXCLUDED.title,
        content = EXCLUDED.content,
        embed_color = EXCLUDED.embed_color,
        message_interval = EXCLUDED.message_interval,
        cooldown_seconds = EXCLUDED.cooldown_seconds,
        updated_at = NOW()
      RETURNING last_sticky_message_id, updated_at;`,
      [
        input.guildId,
        input.channelId,
        input.enabled,
        input.title ?? null,
        input.content,
        input.embedColor,
        input.messageInterval,
        input.cooldownSeconds,
        input.createdBy,
      ],
    );

    stickyCache.delete(input.guildId);
    return {
      guildId: input.guildId,
      channelId: input.channelId,
      enabled: input.enabled,
      title: input.title ?? null,
      content: input.content,
      embedColor: input.embedColor,
      messageInterval: input.messageInterval,
      cooldownSeconds: input.cooldownSeconds,
      lastStickyMessageId: res.rows[0]?.last_sticky_message_id ?? null,
      createdBy: input.createdBy,
      updatedAt: new Date(res.rows[0]?.updated_at ?? Date.now()),
    };
  }

  async updateLastStickyMessageId(
    guildId: string,
    channelId: string,
    messageId: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE channel_sticky_messages
       SET last_sticky_message_id = $3, updated_at = NOW()
       WHERE guild_id = $1 AND channel_id = $2;`,
      [guildId, channelId, messageId],
    );
    const cached = stickyCache.get(guildId);
    const entry = cached?.map.get(channelId);
    if (entry) {
      entry.lastStickyMessageId = messageId;
    }
  }

  async deleteStickyMessage(guildId: string, channelId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM channel_sticky_messages WHERE guild_id = $1 AND channel_id = $2;`,
      [guildId, channelId],
    );
    stickyCache.delete(guildId);
    return (res.rowCount ?? 0) > 0;
  }
}
