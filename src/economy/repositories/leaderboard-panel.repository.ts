import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import { LeaderboardPanelConfig } from '../types.js';

interface RawPanelRow {
  guild_id: string;
  channel_id: string;
  message_id: string;
  created_at: string | Date;
  updated_at: string | Date;
}

export class LeaderboardPanelRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Retrieves the configured leaderboard panel for a guild, if any.
   */
  async getPanel(guildId: string): Promise<LeaderboardPanelConfig | null> {
    const res = await this.pool.query<RawPanelRow>(
      `SELECT guild_id, channel_id, message_id, created_at, updated_at
       FROM bucks_leaderboard_panels
       WHERE guild_id = $1;`,
      [guildId],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return this.mapRow(row);
  }

  /**
   * Inserts or updates the leaderboard panel reference for a guild (enforcing 1 per guild).
   */
  async upsertPanel(
    guildId: string,
    channelId: string,
    messageId: string,
  ): Promise<LeaderboardPanelConfig> {
    const res = await this.pool.query<RawPanelRow>(
      `INSERT INTO bucks_leaderboard_panels (guild_id, channel_id, message_id, created_at, updated_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (guild_id)
       DO UPDATE SET
         channel_id = EXCLUDED.channel_id,
         message_id = EXCLUDED.message_id,
         updated_at = NOW()
       RETURNING guild_id, channel_id, message_id, created_at, updated_at;`,
      [guildId, channelId, messageId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert leaderboard panel for guild ${guildId}`);
    }

    return this.mapRow(row);
  }

  /**
   * Deletes a guild's leaderboard panel configuration.
   */
  async deletePanel(guildId: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM bucks_leaderboard_panels WHERE guild_id = $1;`, [
      guildId,
    ]);

    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Retrieves all registered leaderboard panels across all guilds for the auto-refresher.
   */
  async getAllPanels(): Promise<LeaderboardPanelConfig[]> {
    const res = await this.pool.query<RawPanelRow>(
      `SELECT guild_id, channel_id, message_id, created_at, updated_at
       FROM bucks_leaderboard_panels
       ORDER BY created_at ASC;`,
    );

    return res.rows.map((row) => this.mapRow(row));
  }

  private mapRow(row: RawPanelRow): LeaderboardPanelConfig {
    return {
      guildId: row.guild_id,
      channelId: row.channel_id,
      messageId: row.message_id,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
