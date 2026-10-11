import { z } from 'zod';
import type pg from 'pg';
import { getDatabasePool } from '../pool.js';

export const snowflakeSchema = z
  .string()
  .regex(/^\d{17,20}$/, 'Must be a valid Discord snowflake ID (17-20 digits)');

export const guildInputSchema = z.object({
  id: snowflakeSchema,
  name: z.string().min(1, 'Guild name must not be empty'),
});

export const updateGuildConfigSchema = z.object({
  announcementsChannelId: snowflakeSchema.nullable().optional(),
  resourcesChannelId: snowflakeSchema.nullable().optional(),
  classesChannelId: snowflakeSchema.nullable().optional(),
  testsChannelId: snowflakeSchema.nullable().optional(),
});

export type GuildInput = z.infer<typeof guildInputSchema>;
export type UpdateGuildConfigInput = z.infer<typeof updateGuildConfigSchema>;

export interface Guild {
  id: string;
  name: string;
  joinedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface GuildConfig {
  guildId: string;
  announcementsChannelId: string | null;
  resourcesChannelId: string | null;
  classesChannelId: string | null;
  testsChannelId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface RawGuildRow {
  id: string;
  name: string;
  joined_at: Date;
  created_at: Date;
  updated_at: Date;
}

interface RawGuildConfigRow {
  guild_id: string;
  announcements_channel_id: string | null;
  resources_channel_id: string | null;
  classes_channel_id: string | null;
  tests_channel_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapGuildRow(row: RawGuildRow): Guild {
  return {
    id: row.id,
    name: row.name,
    joinedAt: row.joined_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapGuildConfigRow(row: RawGuildConfigRow): GuildConfig {
  return {
    guildId: row.guild_id,
    announcementsChannelId: row.announcements_channel_id,
    resourcesChannelId: row.resources_channel_id,
    classesChannelId: row.classes_channel_id,
    testsChannelId: row.tests_channel_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class GuildConfigRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Upserts a guild record safely.
   */
  async upsertGuild(input: GuildInput): Promise<Guild> {
    const validated = guildInputSchema.parse(input);

    const query = `
      INSERT INTO guilds (id, name, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        updated_at = NOW()
      RETURNING id, name, joined_at, created_at, updated_at;
    `;

    const result = await this.pool.query<RawGuildRow>(query, [validated.id, validated.name]);
    const row = result.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert guild with ID ${validated.id}`);
    }
    return mapGuildRow(row);
  }

  /**
   * Retrieves a guild by its Discord ID.
   */
  async getGuild(guildId: string): Promise<Guild | null> {
    const validatedId = snowflakeSchema.parse(guildId);
    const query = `
      SELECT id, name, joined_at, created_at, updated_at
      FROM guilds
      WHERE id = $1;
    `;
    const result = await this.pool.query<RawGuildRow>(query, [validatedId]);
    const row = result.rows[0];
    return row ? mapGuildRow(row) : null;
  }

  /**
   * Retrieves configuration for a given guild ID.
   * Returns null explicitly if no configuration is found.
   */
  async getGuildConfig(guildId: string): Promise<GuildConfig | null> {
    const validatedId = snowflakeSchema.parse(guildId);
    const query = `
      SELECT guild_id, announcements_channel_id, resources_channel_id, classes_channel_id, tests_channel_id, created_at, updated_at
      FROM guild_config
      WHERE guild_id = $1;
    `;
    const result = await this.pool.query<RawGuildConfigRow>(query, [validatedId]);
    const row = result.rows[0];
    return row ? mapGuildConfigRow(row) : null;
  }

  /**
   * Safe initialization of guild configuration.
   * Ensures parent guild row exists, then creates an empty config row if none exists.
   */
  async initGuildConfig(
    guildId: string,
    guildName: string = 'Unnamed Guild',
  ): Promise<GuildConfig> {
    const validatedId = snowflakeSchema.parse(guildId);
    await this.upsertGuild({ id: validatedId, name: guildName });

    const query = `
      INSERT INTO guild_config (guild_id, created_at, updated_at)
      VALUES ($1, NOW(), NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        updated_at = NOW()
      RETURNING guild_id, announcements_channel_id, resources_channel_id, classes_channel_id, tests_channel_id, created_at, updated_at;
    `;

    const result = await this.pool.query<RawGuildConfigRow>(query, [validatedId]);
    const row = result.rows[0];
    if (!row) {
      throw new Error(`Failed to initialize configuration for guild ${validatedId}`);
    }
    return mapGuildConfigRow(row);
  }

  /**
   * Updates an existing guild configuration with parameterized values.
   * Throws an explicit error if the guild configuration does not exist.
   */
  async updateGuildConfig(guildId: string, updates: UpdateGuildConfigInput): Promise<GuildConfig> {
    const validatedId = snowflakeSchema.parse(guildId);
    const validatedUpdates = updateGuildConfigSchema.parse(updates);

    const setClauses: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [validatedId];
    let paramIndex = 2;

    if (validatedUpdates.announcementsChannelId !== undefined) {
      setClauses.push(`announcements_channel_id = $${paramIndex++}`);
      values.push(validatedUpdates.announcementsChannelId);
    }
    if (validatedUpdates.resourcesChannelId !== undefined) {
      setClauses.push(`resources_channel_id = $${paramIndex++}`);
      values.push(validatedUpdates.resourcesChannelId);
    }
    if (validatedUpdates.classesChannelId !== undefined) {
      setClauses.push(`classes_channel_id = $${paramIndex++}`);
      values.push(validatedUpdates.classesChannelId);
    }
    if (validatedUpdates.testsChannelId !== undefined) {
      setClauses.push(`tests_channel_id = $${paramIndex++}`);
      values.push(validatedUpdates.testsChannelId);
    }

    const query = `
      UPDATE guild_config
      SET ${setClauses.join(', ')}
      WHERE guild_id = $1
      RETURNING guild_id, announcements_channel_id, resources_channel_id, classes_channel_id, tests_channel_id, created_at, updated_at;
    `;

    const result = await this.pool.query<RawGuildConfigRow>(query, values);
    const row = result.rows[0];
    if (!row) {
      throw new Error(
        `Configuration for guild "${validatedId}" not found. Cannot update non-existent configuration.`,
      );
    }

    return mapGuildConfigRow(row);
  }

  /**
   * Safe upsert operation that creates or updates guild configuration.
   */
  async upsertGuildConfig(
    guildId: string,
    updates: UpdateGuildConfigInput,
    guildName: string = 'Unnamed Guild',
  ): Promise<GuildConfig> {
    const validatedId = snowflakeSchema.parse(guildId);
    await this.upsertGuild({ id: validatedId, name: guildName });

    const existing = await this.getGuildConfig(validatedId);
    if (!existing) {
      await this.initGuildConfig(validatedId, guildName);
    }

    return this.updateGuildConfig(validatedId, updates);
  }
}
