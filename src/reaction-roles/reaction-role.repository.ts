import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type {
  ReactionRolePanel,
  SelfRoleInputType,
  SelfRoleMapping,
  SelfRoleMode,
} from './types.js';

interface RawReactionPanelRow {
  id: string;
  guild_id: string;
  name: string;
  channel_id: string;
  message_id: string;
  input_type: SelfRoleInputType;
  mode: SelfRoleMode;
  mappings: SelfRoleMapping[];
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const CACHE_TTL_MS = 30_000;
const panelsByGuildCache = new Map<
  string,
  { expiresAt: number; byMessageId: Map<string, ReactionRolePanel> }
>();

export function invalidateReactionRoleCache(guildId?: string): void {
  if (guildId) panelsByGuildCache.delete(guildId);
  else panelsByGuildCache.clear();
}

function mapRow(row: RawReactionPanelRow): ReactionRolePanel {
  return {
    id: row.id,
    guildId: row.guild_id,
    name: row.name,
    channelId: row.channel_id,
    messageId: row.message_id,
    inputType: row.input_type,
    mode: row.mode,
    mappings: Array.isArray(row.mappings) ? row.mappings : [],
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class ReactionRoleRepository {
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

  async listPanels(guildId: string, bypassCache = false): Promise<ReactionRolePanel[]> {
    const map = await this.getGuildMap(guildId, bypassCache);
    return Array.from(map.values()).sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  private async getGuildMap(
    guildId: string,
    bypassCache = false,
  ): Promise<Map<string, ReactionRolePanel>> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = panelsByGuildCache.get(guildId);
      if (cached && cached.expiresAt > now) return cached.byMessageId;
    }

    const res = await this.pool.query<RawReactionPanelRow>(
      `SELECT * FROM reaction_role_panels WHERE guild_id = $1;`,
      [guildId],
    );
    const byMessageId = new Map<string, ReactionRolePanel>();
    for (const r of res.rows) {
      const panel = mapRow(r);
      byMessageId.set(panel.messageId, panel);
    }

    panelsByGuildCache.set(guildId, { expiresAt: now + CACHE_TTL_MS, byMessageId });
    return byMessageId;
  }

  async getPanelByMessageId(
    guildId: string,
    messageId: string,
    bypassCache = false,
  ): Promise<ReactionRolePanel | null> {
    const map = await this.getGuildMap(guildId, bypassCache);
    return map.get(messageId) ?? null;
  }

  async upsertPanel(input: {
    guildId: string;
    guildName?: string;
    name: string;
    channelId: string;
    messageId: string;
    inputType: SelfRoleInputType;
    mode: SelfRoleMode;
    mappings: SelfRoleMapping[];
    createdBy: string;
  }): Promise<ReactionRolePanel> {
    await this.ensureGuildRow(input.guildId, input.guildName);
    const res = await this.pool.query<RawReactionPanelRow>(
      `INSERT INTO reaction_role_panels (
        guild_id, name, channel_id, message_id, input_type, mode, mappings, created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
      ON CONFLICT (guild_id, message_id) DO UPDATE SET
        name = EXCLUDED.name,
        channel_id = EXCLUDED.channel_id,
        input_type = EXCLUDED.input_type,
        mode = EXCLUDED.mode,
        mappings = EXCLUDED.mappings,
        updated_at = NOW()
      RETURNING *;`,
      [
        input.guildId,
        input.name,
        input.channelId,
        input.messageId,
        input.inputType,
        input.mode,
        JSON.stringify(input.mappings),
        input.createdBy,
      ],
    );
    invalidateReactionRoleCache(input.guildId);
    return mapRow(res.rows[0]!);
  }

  async updateMappings(
    guildId: string,
    messageId: string,
    mappings: SelfRoleMapping[],
  ): Promise<ReactionRolePanel | null> {
    const res = await this.pool.query<RawReactionPanelRow>(
      `UPDATE reaction_role_panels
       SET mappings = $3::jsonb, updated_at = NOW()
       WHERE guild_id = $1 AND message_id = $2
       RETURNING *;`,
      [guildId, messageId, JSON.stringify(mappings)],
    );
    invalidateReactionRoleCache(guildId);
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async deletePanelByMessageId(guildId: string, messageId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM reaction_role_panels WHERE guild_id = $1 AND message_id = $2;`,
      [guildId, messageId],
    );
    invalidateReactionRoleCache(guildId);
    return (res.rowCount ?? 0) > 0;
  }
}
