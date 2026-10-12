import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import type {
  Announcement,
  AnnouncementChannelStatus,
  AnnouncementDelivery,
  AnnouncementDeliveryStats,
  AnnouncementDeliveryStatus,
  AnnouncementStatus,
  CreateAnnouncementInput,
} from '../types.js';

interface RawAnnouncementRow {
  id: string;
  guild_id: string;
  creator_id: string;
  title: string;
  content: string;
  target_channel_id: string;
  channel_message_id: string | null;
  target_role_id: string | null;
  dm_broadcast: boolean;
  status: AnnouncementStatus;
  channel_status: AnnouncementChannelStatus;
  channel_error: string | null;
  total_recipients: number;
  delivered_count: number;
  failed_count: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawDeliveryRow {
  id: string;
  announcement_id: string;
  guild_id: string;
  user_id: string;
  status: AnnouncementDeliveryStatus;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
  sent_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapAnnouncementRow(row: RawAnnouncementRow): Announcement {
  return {
    id: row.id,
    guildId: row.guild_id,
    creatorId: row.creator_id,
    title: row.title,
    content: row.content,
    targetChannelId: row.target_channel_id,
    channelMessageId: row.channel_message_id,
    targetRoleId: row.target_role_id,
    dmBroadcast: row.dm_broadcast,
    status: row.status,
    channelStatus: row.channel_status,
    channelError: row.channel_error,
    totalRecipients: Number(row.total_recipients ?? 0),
    deliveredCount: Number(row.delivered_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export function mapDeliveryRow(row: RawDeliveryRow): AnnouncementDelivery {
  return {
    id: row.id,
    announcementId: row.announcement_id,
    guildId: row.guild_id,
    userId: row.user_id,
    status: row.status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    attempts: Number(row.attempts ?? 0),
    sentAt: row.sent_at ? new Date(row.sent_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class AnnouncementRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Creates a draft announcement.
   */
  async createDraft(input: CreateAnnouncementInput, client?: pg.PoolClient): Promise<Announcement> {
    const executor = client || this.pool;
    const query = `
      INSERT INTO announcements (
        guild_id,
        creator_id,
        title,
        content,
        target_channel_id,
        target_role_id,
        dm_broadcast,
        status,
        channel_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', 'pending')
      RETURNING *;
    `;
    const res = await executor.query<RawAnnouncementRow>(query, [
      input.guildId,
      input.creatorId,
      input.title,
      input.content,
      input.targetChannelId,
      input.targetRoleId ?? null,
      input.dmBroadcast ?? false,
    ]);
    if (!res.rows[0]) {
      throw new Error('Failed to create announcement draft');
    }
    return mapAnnouncementRow(res.rows[0]);
  }

  /**
   * Retrieves an announcement by ID, scoped to a guild for multi-tenant isolation.
   */
  async getById(guildId: string, id: string): Promise<Announcement | null> {
    const query = `
      SELECT *
      FROM announcements
      WHERE guild_id = $1 AND id = $2;
    `;
    const res = await this.pool.query<RawAnnouncementRow>(query, [guildId, id]);
    if (!res.rows[0]) return null;
    return mapAnnouncementRow(res.rows[0]);
  }

  /**
   * Retrieves recipient delivery record for an announcement.
   */
  async getDeliveryForRecipient(
    announcementId: string,
    userId: string,
  ): Promise<AnnouncementDelivery | null> {
    const query = `
      SELECT *
      FROM announcement_deliveries
      WHERE announcement_id = $1 AND user_id = $2;
    `;
    const res = await this.pool.query<RawDeliveryRow>(query, [announcementId, userId]);
    if (!res.rows[0]) return null;
    return mapDeliveryRow(res.rows[0]);
  }

  /**
   * Updates an announcement's operational lifecycle status.
   */
  async updateStatus(
    id: string,
    status: AnnouncementStatus,
    client?: pg.PoolClient,
  ): Promise<boolean> {
    const executor = client || this.pool;
    const query = `
      UPDATE announcements
      SET status = $1, updated_at = NOW()
      WHERE id = $2;
    `;
    const res = await executor.query(query, [status, id]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Updates the public channel announcement publication outcome.
   */
  async updateChannelPublication(
    id: string,
    result: {
      channelStatus: AnnouncementChannelStatus;
      channelMessageId?: string | null;
      channelError?: string | null;
    },
    client?: pg.PoolClient,
  ): Promise<boolean> {
    const executor = client || this.pool;
    const query = `
      UPDATE announcements
      SET channel_status = $1,
          channel_message_id = COALESCE($2, channel_message_id),
          channel_error = $3,
          updated_at = NOW()
      WHERE id = $4;
    `;
    const res = await executor.query(query, [
      result.channelStatus,
      result.channelMessageId ?? null,
      result.channelError ?? null,
      id,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Persists an immutable/stable recipient snapshot for an announcement.
   * Uses ON CONFLICT DO NOTHING to ensure idempotency.
   * Updates total_recipients on the parent announcement row.
   */
  async persistRecipientSnapshot(
    announcementId: string,
    guildId: string,
    recipients: Array<{ userId: string; status?: AnnouncementDeliveryStatus }>,
    client?: pg.PoolClient,
  ): Promise<number> {
    if (recipients.length === 0) return 0;

    const useTransaction = !client;
    const dbClient = client || (await this.pool.connect());

    try {
      if (useTransaction) {
        await dbClient.query('BEGIN');
      }

      let insertedCount = 0;
      // Parameterized batch insertion in chunks of 500
      const chunkSize = 500;
      for (let i = 0; i < recipients.length; i += chunkSize) {
        const chunk = recipients.slice(i, i + chunkSize);
        const valueClauses: string[] = [];
        const params: unknown[] = [announcementId, guildId];
        let paramIndex = 3;

        for (const recipient of chunk) {
          valueClauses.push(`($1, $2, $${paramIndex}, $${paramIndex + 1})`);
          params.push(recipient.userId, recipient.status ?? 'pending');
          paramIndex += 2;
        }

        const insertQuery = `
          INSERT INTO announcement_deliveries (
            announcement_id,
            guild_id,
            user_id,
            status
          ) VALUES ${valueClauses.join(', ')}
          ON CONFLICT (announcement_id, user_id) DO NOTHING;
        `;

        const res = await dbClient.query(insertQuery, params);
        insertedCount += res.rowCount ?? 0;
      }

      // Update total_recipients count on parent announcement
      await dbClient.query(
        `
        UPDATE announcements
        SET total_recipients = (
          SELECT COUNT(*) FROM announcement_deliveries WHERE announcement_id = $1
        ),
        updated_at = NOW()
        WHERE id = $1;
        `,
        [announcementId],
      );

      if (useTransaction) {
        await dbClient.query('COMMIT');
      }

      return insertedCount;
    } catch (err) {
      if (useTransaction) {
        await dbClient.query('ROLLBACK');
      }
      throw err;
    } finally {
      if (useTransaction) {
        dbClient.release();
      }
    }
  }

  /**
   * Records a recipient's delivery outcome.
   * Atomically updates recipient state and increments attempts.
   */
  async recordRecipientDelivery(
    announcementId: string,
    userId: string,
    result: {
      status: AnnouncementDeliveryStatus;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<void> {
    const query = `
      UPDATE announcement_deliveries
      SET status = $1,
          error_code = $2,
          error_message = $3,
          attempts = attempts + 1,
          sent_at = CASE WHEN $1 = 'delivered' THEN NOW() ELSE sent_at END,
          updated_at = NOW()
      WHERE announcement_id = $4 AND user_id = $5;
    `;
    await this.pool.query(query, [
      result.status,
      result.errorCode ?? null,
      result.errorMessage ?? null,
      announcementId,
      userId,
    ]);
  }

  /**
   * Syncs parent delivered_count and failed_count counters from recipient records
   * and evaluates parent status based on channel and DM delivery completion invariants.
   */
  async syncCounters(announcementId: string, client?: pg.PoolClient): Promise<void> {
    const executor = client || this.pool;
    const query = `
      UPDATE announcements a
      SET delivered_count = counts.delivered_cnt,
          failed_count = counts.failed_cnt,
          status = CASE
            -- 1. Invariant: An announcement cannot be completed or failed while channel publication is pending
            WHEN a.channel_status = 'pending' THEN a.status

            -- 2. Invariant: If channel publication failed, the announcement cannot be completed
            WHEN a.channel_status = 'failed' THEN
              CASE
                WHEN counts.pending_cnt = 0 THEN 'failed'
                ELSE a.status
              END

            -- 3. Invariant: Channel is delivered (or skipped if not required)
            WHEN a.channel_status IN ('delivered', 'skipped') THEN
              CASE
                -- Announcements with DM broadcast disabled or zero recipients complete upon channel delivery
                WHEN a.dm_broadcast = FALSE OR counts.total_cnt = 0 THEN 'completed'

                -- DM broadcast enabled with recipients:
                -- Still have pending DMs -> maintain current status
                WHEN counts.pending_cnt > 0 THEN a.status

                -- All DMs processed: if any delivered OR zero failed (e.g. all opted out/skipped), completed
                WHEN counts.delivered_cnt > 0 OR counts.failed_cnt = 0 THEN 'completed'

                -- All attempted DMs failed and none delivered
                ELSE 'failed'
              END

            ELSE a.status
          END,
          updated_at = NOW()
      FROM (
        SELECT 
          COUNT(*) as total_cnt,
          COUNT(*) FILTER (WHERE status = 'delivered') as delivered_cnt,
          COUNT(*) FILTER (WHERE status = 'failed') as failed_cnt,
          COUNT(*) FILTER (WHERE status = 'pending') as pending_cnt
        FROM announcement_deliveries
        WHERE announcement_id = $1
      ) counts
      WHERE a.id = $1;
    `;
    await executor.query(query, [announcementId]);
  }

  /**
   * Retrieves aggregated recipient delivery metrics for an announcement.
   */
  async getDeliveryStats(
    guildId: string,
    announcementId: string,
  ): Promise<AnnouncementDeliveryStats | null> {
    // Verify announcement exists and belongs to the guild
    const announcement = await this.getById(guildId, announcementId);
    if (!announcement) return null;

    const query = `
      SELECT 
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'pending') as pending,
        COUNT(*) FILTER (WHERE status = 'delivered') as delivered,
        COUNT(*) FILTER (WHERE status = 'failed') as failed,
        COUNT(*) FILTER (WHERE status = 'opted_out') as opted_out,
        COUNT(*) FILTER (WHERE status = 'skipped') as skipped
      FROM announcement_deliveries
      WHERE announcement_id = $1;
    `;
    const res = await this.pool.query(query, [announcementId]);
    const row = res.rows[0];

    return {
      total: Number(row?.total ?? 0),
      pending: Number(row?.pending ?? 0),
      delivered: Number(row?.delivered ?? 0),
      failed: Number(row?.failed ?? 0),
      optedOut: Number(row?.opted_out ?? 0),
      skipped: Number(row?.skipped ?? 0),
    };
  }

  /**
   * Retrieves eligible retry recipient user IDs.
   * Strictly filters for status = 'failed', never re-selecting 'delivered', 'opted_out', or 'skipped'.
   */
  async getRetryRecipients(guildId: string, announcementId: string): Promise<string[]> {
    const query = `
      SELECT d.user_id
      FROM announcement_deliveries d
      JOIN announcements a ON a.id = d.announcement_id
      WHERE a.guild_id = $1
        AND d.announcement_id = $2
        AND d.status = 'failed';
    `;
    const res = await this.pool.query<{ user_id: string }>(query, [guildId, announcementId]);
    return res.rows.map((r) => r.user_id);
  }

  /**
   * Resets eligible failed recipients back to 'pending' for a retry operation.
   */
  async resetFailedRecipientsForRetry(announcementId: string, userIds?: string[]): Promise<number> {
    if (userIds && userIds.length === 0) return 0;

    let query: string;
    let params: unknown[];

    if (userIds && userIds.length > 0) {
      query = `
        UPDATE announcement_deliveries
        SET status = 'pending', updated_at = NOW()
        WHERE announcement_id = $1
          AND status = 'failed'
          AND user_id = ANY($2::text[]);
      `;
      params = [announcementId, userIds];
    } else {
      query = `
        UPDATE announcement_deliveries
        SET status = 'pending', updated_at = NOW()
        WHERE announcement_id = $1
          AND status = 'failed';
      `;
      params = [announcementId];
    }

    const res = await this.pool.query(query, params);
    return res.rowCount ?? 0;
  }
}
