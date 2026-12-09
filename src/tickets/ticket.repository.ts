import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type {
  SupportTicket,
  TicketCategoryConfig,
  TicketDisplayMode,
  TicketPanel,
  TicketStatus,
} from './types.js';

interface RawPanelRow {
  id: string;
  guild_id: string;
  name: string;
  channel_id: string | null;
  discord_message_id: string | null;
  display_mode: TicketDisplayMode;
  title: string;
  description: string;
  embed_color: string;
  transcript_channel_id: string | null;
  max_open_per_user: number;
  categories: TicketCategoryConfig[];
  enabled: boolean;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

interface RawTicketRow {
  id: string;
  guild_id: string;
  ticket_number: number;
  panel_id: string | null;
  category_key: string;
  category_label: string;
  channel_id: string;
  opener_id: string;
  claimed_by: string | null;
  status: TicketStatus;
  subject: string | null;
  transcript_markdown: string | null;
  closed_by: string | null;
  close_reason: string | null;
  created_at: Date;
  closed_at: Date | null;
}

function mapPanel(row: RawPanelRow): TicketPanel {
  return {
    id: row.id,
    guildId: row.guild_id,
    name: row.name,
    channelId: row.channel_id,
    discordMessageId: row.discord_message_id,
    displayMode: row.display_mode,
    title: row.title,
    description: row.description,
    embedColor: row.embed_color,
    transcriptChannelId: row.transcript_channel_id,
    maxOpenPerUser: Number(row.max_open_per_user),
    categories: Array.isArray(row.categories) ? row.categories : [],
    enabled: Boolean(row.enabled),
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapTicket(row: RawTicketRow): SupportTicket {
  return {
    id: row.id,
    guildId: row.guild_id,
    ticketNumber: Number(row.ticket_number),
    panelId: row.panel_id,
    categoryKey: row.category_key,
    categoryLabel: row.category_label,
    channelId: row.channel_id,
    openerId: row.opener_id,
    claimedBy: row.claimed_by,
    status: row.status,
    subject: row.subject,
    transcriptMarkdown: row.transcript_markdown,
    closedBy: row.closed_by,
    closeReason: row.close_reason,
    createdAt: new Date(row.created_at),
    closedAt: row.closed_at ? new Date(row.closed_at) : null,
  };
}

export class TicketRepository {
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

  async listPanels(guildId: string): Promise<TicketPanel[]> {
    const res = await this.pool.query<RawPanelRow>(
      `SELECT * FROM ticket_panels WHERE guild_id = $1 ORDER BY created_at DESC;`,
      [guildId],
    );
    return res.rows.map(mapPanel);
  }

  async getPanelById(guildId: string, panelId: string): Promise<TicketPanel | null> {
    const res = await this.pool.query<RawPanelRow>(
      `SELECT * FROM ticket_panels WHERE guild_id = $1 AND id = $2;`,
      [guildId, panelId],
    );
    return res.rows[0] ? mapPanel(res.rows[0]) : null;
  }

  async createPanel(input: {
    guildId: string;
    name: string;
    displayMode: TicketDisplayMode;
    title: string;
    description: string;
    embedColor: string;
    transcriptChannelId: string | null;
    maxOpenPerUser: number;
    categories: TicketCategoryConfig[];
    enabled: boolean;
    createdBy: string;
  }): Promise<TicketPanel> {
    await this.ensureGuildRow(input.guildId);
    const res = await this.pool.query<RawPanelRow>(
      `INSERT INTO ticket_panels (
        guild_id, name, display_mode, title, description, embed_color,
        transcript_channel_id, max_open_per_user, categories, enabled, created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
      RETURNING *;`,
      [
        input.guildId,
        input.name,
        input.displayMode,
        input.title,
        input.description,
        input.embedColor,
        input.transcriptChannelId,
        input.maxOpenPerUser,
        JSON.stringify(input.categories),
        input.enabled,
        input.createdBy,
      ],
    );
    return mapPanel(res.rows[0]!);
  }

  async updatePanel(
    guildId: string,
    panelId: string,
    input: {
      name: string;
      displayMode: TicketDisplayMode;
      title: string;
      description: string;
      embedColor: string;
      transcriptChannelId: string | null;
      maxOpenPerUser: number;
      categories: TicketCategoryConfig[];
      enabled: boolean;
    },
  ): Promise<TicketPanel | null> {
    const res = await this.pool.query<RawPanelRow>(
      `UPDATE ticket_panels
       SET name = $3,
           display_mode = $4,
           title = $5,
           description = $6,
           embed_color = $7,
           transcript_channel_id = $8,
           max_open_per_user = $9,
           categories = $10::jsonb,
           enabled = $11,
           updated_at = NOW()
       WHERE guild_id = $1 AND id = $2
       RETURNING *;`,
      [
        guildId,
        panelId,
        input.name,
        input.displayMode,
        input.title,
        input.description,
        input.embedColor,
        input.transcriptChannelId,
        input.maxOpenPerUser,
        JSON.stringify(input.categories),
        input.enabled,
      ],
    );
    return res.rows[0] ? mapPanel(res.rows[0]) : null;
  }

  async setPanelPublishedMessage(
    panelId: string,
    channelId: string,
    discordMessageId: string,
  ): Promise<TicketPanel | null> {
    const res = await this.pool.query<RawPanelRow>(
      `UPDATE ticket_panels
       SET channel_id = $2,
           discord_message_id = $3,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *;`,
      [panelId, channelId, discordMessageId],
    );
    return res.rows[0] ? mapPanel(res.rows[0]) : null;
  }

  async deletePanel(guildId: string, panelId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM ticket_panels WHERE guild_id = $1 AND id = $2;`,
      [guildId, panelId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async countOpenTicketsByUser(guildId: string, openerId: string): Promise<number> {
    const res = await this.pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM support_tickets
       WHERE guild_id = $1 AND opener_id = $2 AND status IN ('OPEN', 'CLAIMED');`,
      [guildId, openerId],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async peekNextTicketNumber(guildId: string): Promise<number> {
    const res = await this.pool.query<{ next_num: number }>(
      `SELECT COALESCE(MAX(ticket_number), 0) + 1 AS next_num
       FROM support_tickets
       WHERE guild_id = $1;`,
      [guildId],
    );
    return Number(res.rows[0]?.next_num ?? 1);
  }

  async createTicketAtomic(input: {
    guildId: string;
    panelId: string | null;
    categoryKey: string;
    categoryLabel: string;
    channelId: string;
    openerId: string;
    subject: string | null;
  }): Promise<SupportTicket> {
    await this.ensureGuildRow(input.guildId);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1));`, [`ticket:${input.guildId}`]);

      const nextRes = await client.query<{ next_num: number }>(
        `SELECT COALESCE(MAX(ticket_number), 0) + 1 AS next_num
         FROM support_tickets
         WHERE guild_id = $1;`,
        [input.guildId],
      );
      const ticketNumber = Number(nextRes.rows[0]?.next_num ?? 1);

      const insRes = await client.query<RawTicketRow>(
        `INSERT INTO support_tickets (
          guild_id, ticket_number, panel_id, category_key, category_label,
          channel_id, opener_id, status, subject
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN', $8)
        RETURNING id::text, guild_id, ticket_number, panel_id, category_key, category_label,
                  channel_id, opener_id, claimed_by, status, subject, transcript_markdown,
                  closed_by, close_reason, created_at, closed_at;`,
        [
          input.guildId,
          ticketNumber,
          input.panelId,
          input.categoryKey,
          input.categoryLabel,
          input.channelId,
          input.openerId,
          input.subject,
        ],
      );

      await client.query('COMMIT');
      return mapTicket(insRes.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async getTicketByChannelId(channelId: string): Promise<SupportTicket | null> {
    const res = await this.pool.query<RawTicketRow>(
      `SELECT id::text, guild_id, ticket_number, panel_id, category_key, category_label,
              channel_id, opener_id, claimed_by, status, subject, transcript_markdown,
              closed_by, close_reason, created_at, closed_at
       FROM support_tickets
       WHERE channel_id = $1;`,
      [channelId],
    );
    return res.rows[0] ? mapTicket(res.rows[0]) : null;
  }

  async getTicketById(guildId: string, ticketId: string): Promise<SupportTicket | null> {
    const res = await this.pool.query<RawTicketRow>(
      `SELECT id::text, guild_id, ticket_number, panel_id, category_key, category_label,
              channel_id, opener_id, claimed_by, status, subject, transcript_markdown,
              closed_by, close_reason, created_at, closed_at
       FROM support_tickets
       WHERE guild_id = $1 AND id = $2::bigint;`,
      [guildId, ticketId],
    );
    return res.rows[0] ? mapTicket(res.rows[0]) : null;
  }

  async listTickets(guildId: string, status?: TicketStatus): Promise<SupportTicket[]> {
    const params: unknown[] = [guildId];
    let where = 'guild_id = $1';
    if (status) {
      params.push(status);
      where += ' AND status = $2';
    }
    const res = await this.pool.query<RawTicketRow>(
      `SELECT id::text, guild_id, ticket_number, panel_id, category_key, category_label,
              channel_id, opener_id, claimed_by, status, subject, transcript_markdown,
              closed_by, close_reason, created_at, closed_at
       FROM support_tickets
       WHERE ${where}
       ORDER BY created_at DESC
       LIMIT 100;`,
      params,
    );
    return res.rows.map(mapTicket);
  }

  async updateTicketClaim(ticketId: string, claimedBy: string | null): Promise<SupportTicket | null> {
    const newStatus: TicketStatus = claimedBy ? 'CLAIMED' : 'OPEN';
    const res = await this.pool.query<RawTicketRow>(
      `UPDATE support_tickets
       SET claimed_by = $2,
           status = $3
       WHERE id = $1::bigint AND status <> 'CLOSED'
       RETURNING id::text, guild_id, ticket_number, panel_id, category_key, category_label,
                 channel_id, opener_id, claimed_by, status, subject, transcript_markdown,
                 closed_by, close_reason, created_at, closed_at;`,
      [ticketId, claimedBy, newStatus],
    );
    return res.rows[0] ? mapTicket(res.rows[0]) : null;
  }

  async closeTicket(
    ticketId: string,
    closedBy: string,
    closeReason: string | null,
    transcriptMarkdown: string,
  ): Promise<SupportTicket | null> {
    const res = await this.pool.query<RawTicketRow>(
      `UPDATE support_tickets
       SET status = 'CLOSED',
           closed_by = $2,
           close_reason = $3,
           transcript_markdown = $4,
           closed_at = NOW()
       WHERE id = $1::bigint AND status <> 'CLOSED'
       RETURNING id::text, guild_id, ticket_number, panel_id, category_key, category_label,
                 channel_id, opener_id, claimed_by, status, subject, transcript_markdown,
                 closed_by, close_reason, created_at, closed_at;`,
      [ticketId, closedBy, closeReason, transcriptMarkdown],
    );
    return res.rows[0] ? mapTicket(res.rows[0]) : null;
  }
}
