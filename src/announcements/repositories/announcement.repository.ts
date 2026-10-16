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
  locked_by?: string | null;
  locked_at?: Date | string | null;
  lease_expires_at?: Date | string | null;
  scheduled_for?: Date | string | null;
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
    lockedBy: row.locked_by ?? null,
    lockedAt: row.locked_at ? new Date(row.locked_at) : null,
    leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at) : null,
    scheduledFor: row.scheduled_for ? new Date(row.scheduled_for) : null,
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
    const hasSavepoint = Boolean(client);

    if (hasSavepoint && client) {
      await client.query('SAVEPOINT create_announcement_draft_savepoint');
    }

    try {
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
          channel_status,
          scheduled_for
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', 'pending', $8)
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
        input.scheduledFor ?? null,
      ]);
      if (hasSavepoint && client) {
        await client.query('RELEASE SAVEPOINT create_announcement_draft_savepoint');
      }
      if (!res.rows[0]) {
        throw new Error('Failed to create announcement draft');
      }
      return mapAnnouncementRow(res.rows[0]);
    } catch (err) {
      const isColumnNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42703') ||
          ('message' in err &&
            String((err as { message: string }).message).includes('scheduled_for')));

      if (isColumnNotFound) {
        if (hasSavepoint && client) {
          await client.query('ROLLBACK TO SAVEPOINT create_announcement_draft_savepoint');
        }
        const fallbackQuery = `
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
        const res = await executor.query<RawAnnouncementRow>(fallbackQuery, [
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

      if (hasSavepoint && client) {
        await client.query('ROLLBACK TO SAVEPOINT create_announcement_draft_savepoint');
      }
      throw err;
    }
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
   * Retrieves recent published announcements for a guild.
   * Strictly filters for delivered announcements (channel_status = 'delivered') with an active
   * operational lifecycle status ('processing' or 'completed') so that pending drafts, cancelled
   * items, and announcements awaiting or failed in channel broadcast are never shown.
   */
  async getRecentPublishedAnnouncements(
    guildId: string,
    limit: number = 5,
  ): Promise<Announcement[]> {
    const safeLimit = Math.max(1, Math.min(25, limit));
    const query = `
      SELECT *
      FROM announcements
      WHERE guild_id = $1
        AND channel_status = 'delivered'
        AND status IN ('processing', 'completed')
      ORDER BY created_at DESC
      LIMIT $2;
    `;
    const res = await this.pool.query<RawAnnouncementRow>(query, [guildId, safeLimit]);
    return res.rows.map(mapAnnouncementRow);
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
   * Updates an announcement's operational lifecycle status with optional owner fencing.
   * If transitioning to terminal states ('completed', 'failed', 'cancelled'), clears lease fields.
   */
  async updateStatus(
    id: string,
    status: AnnouncementStatus,
    ownerToken?: string | null,
    client?: pg.PoolClient,
  ): Promise<boolean> {
    const executor = client || this.pool;
    let query: string;
    let params: unknown[];

    const isTerminal = ['completed', 'failed', 'cancelled'].includes(status);

    if (ownerToken) {
      query = `
        UPDATE announcements
        SET status = $1,
            locked_by = CASE WHEN $2 = TRUE THEN NULL ELSE locked_by END,
            locked_at = CASE WHEN $2 = TRUE THEN NULL ELSE locked_at END,
            lease_expires_at = CASE WHEN $2 = TRUE THEN NULL ELSE lease_expires_at END,
            updated_at = NOW()
        WHERE id = $3 
          AND locked_by = $4
          AND (lease_expires_at IS NULL OR lease_expires_at > NOW());
      `;
      params = [status, isTerminal, id, ownerToken];
    } else {
      query = `
        UPDATE announcements
        SET status = $1,
            locked_by = CASE WHEN $2 = TRUE THEN NULL ELSE locked_by END,
            locked_at = CASE WHEN $2 = TRUE THEN NULL ELSE locked_at END,
            lease_expires_at = CASE WHEN $2 = TRUE THEN NULL ELSE lease_expires_at END,
            updated_at = NOW()
        WHERE id = $3;
      `;
      params = [status, isTerminal, id];
    }

    const res = await executor.query(query, params);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Transitions an announcement from 'draft' to either 'queued' or 'cancelled'.
   * Strictly conditioned on status = 'draft' and scoped to the guild.
   * Guarantees that duplicate or stale button clicks cannot queue or cancel twice.
   */
  async transitionDraftStatus(
    guildId: string,
    announcementId: string,
    newStatus: 'queued' | 'cancelled',
    client?: pg.PoolClient,
  ): Promise<boolean> {
    if (newStatus !== 'queued' && newStatus !== 'cancelled') {
      throw new Error(`Invalid draft status transition: cannot transition draft to '${newStatus}'`);
    }

    const isTerminal = newStatus === 'cancelled';
    const query = `
      UPDATE announcements
      SET status = $1,
          locked_by = CASE WHEN $2 = TRUE THEN NULL ELSE locked_by END,
          locked_at = CASE WHEN $2 = TRUE THEN NULL ELSE locked_at END,
          lease_expires_at = CASE WHEN $2 = TRUE THEN NULL ELSE lease_expires_at END,
          updated_at = NOW()
      WHERE id = $3 
        AND guild_id = $4 
        AND status = 'draft';
    `;
    const executor = client || this.pool;
    const res = await executor.query(query, [newStatus, isTerminal, announcementId, guildId]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Updates the public channel announcement publication outcome.
   * Optionally fenced by ownerToken.
   */
  async updateChannelPublication(
    id: string,
    result: {
      channelStatus: AnnouncementChannelStatus;
      channelMessageId?: string | null;
      channelError?: string | null;
      ownerToken?: string | null;
    },
    client?: pg.PoolClient,
  ): Promise<boolean> {
    const executor = client || this.pool;
    let query: string;
    let params: unknown[];

    if (result.ownerToken) {
      query = `
        UPDATE announcements
        SET channel_status = $1,
            channel_message_id = COALESCE($2, channel_message_id),
            channel_error = $3,
            updated_at = NOW()
        WHERE id = $4 
          AND locked_by = $5
          AND (lease_expires_at IS NULL OR lease_expires_at > NOW());
      `;
      params = [
        result.channelStatus,
        result.channelMessageId ?? null,
        result.channelError ?? null,
        id,
        result.ownerToken,
      ];
    } else {
      query = `
        UPDATE announcements
        SET channel_status = $1,
            channel_message_id = COALESCE($2, channel_message_id),
            channel_error = $3,
            updated_at = NOW()
        WHERE id = $4;
      `;
      params = [
        result.channelStatus,
        result.channelMessageId ?? null,
        result.channelError ?? null,
        id,
      ];
    }

    const res = await executor.query(query, params);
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

      // Update total_recipients count on parent announcement (strictly during draft/creation)
      await dbClient.query(
        `
        UPDATE announcements
        SET total_recipients = (
          SELECT COUNT(*) FROM announcement_deliveries WHERE announcement_id = $1
        ),
        updated_at = NOW()
        WHERE id = $1 AND status = 'draft';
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
   * Optionally fenced by parent announcement ownerToken.
   */
  async recordRecipientDelivery(
    announcementId: string,
    userId: string,
    result: {
      status: AnnouncementDeliveryStatus;
      errorCode?: string | null;
      errorMessage?: string | null;
      ownerToken?: string | null;
    },
  ): Promise<boolean> {
    let query: string;
    let params: unknown[];

    if (result.ownerToken) {
      query = `
        UPDATE announcement_deliveries
        SET status = $1,
            error_code = $2,
            error_message = $3,
            attempts = attempts + 1,
            sent_at = CASE WHEN $1 = 'delivered' THEN NOW() ELSE sent_at END,
            updated_at = NOW()
        WHERE announcement_id = $4 
          AND user_id = $5
          AND EXISTS (
            SELECT 1 FROM announcements a
            WHERE a.id = $4 
              AND a.locked_by = $6
              AND (a.lease_expires_at IS NULL OR a.lease_expires_at > NOW())
          );
      `;
      params = [
        result.status,
        result.errorCode ?? null,
        result.errorMessage ?? null,
        announcementId,
        userId,
        result.ownerToken,
      ];
    } else {
      query = `
        UPDATE announcement_deliveries
        SET status = $1,
            error_code = $2,
            error_message = $3,
            attempts = attempts + 1,
            sent_at = CASE WHEN $1 = 'delivered' THEN NOW() ELSE sent_at END,
            updated_at = NOW()
        WHERE announcement_id = $4 AND user_id = $5;
      `;
      params = [
        result.status,
        result.errorCode ?? null,
        result.errorMessage ?? null,
        announcementId,
        userId,
      ];
    }

    const res = await this.pool.query(query, params);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Syncs parent delivered_count and failed_count counters from recipient records
   * and evaluates parent status based on channel and DM delivery completion invariants.
   * If ownerToken is supplied, updates only if the caller still owns the lease.
   * If transitioning to terminal status ('completed' or 'failed'), clears lease fields.
   */
  async syncCounters(
    announcementId: string,
    ownerToken?: string | null,
    client?: pg.PoolClient,
  ): Promise<boolean> {
    const executor = client || this.pool;
    let whereClause = 'WHERE a.id = $1';
    const params: unknown[] = [announcementId];

    if (ownerToken) {
      whereClause +=
        ' AND a.locked_by = $2 AND (a.lease_expires_at IS NULL OR a.lease_expires_at > NOW())';
      params.push(ownerToken);
    }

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
          locked_by = CASE
            WHEN (
              (a.channel_status = 'failed' AND counts.pending_cnt = 0) OR
              (a.channel_status IN ('delivered', 'skipped') AND (
                (a.dm_broadcast = FALSE OR counts.total_cnt = 0) OR
                (counts.pending_cnt = 0)
              ))
            ) THEN NULL
            ELSE a.locked_by
          END,
          locked_at = CASE
            WHEN (
              (a.channel_status = 'failed' AND counts.pending_cnt = 0) OR
              (a.channel_status IN ('delivered', 'skipped') AND (
                (a.dm_broadcast = FALSE OR counts.total_cnt = 0) OR
                (counts.pending_cnt = 0)
              ))
            ) THEN NULL
            ELSE a.locked_at
          END,
          lease_expires_at = CASE
            WHEN (
              (a.channel_status = 'failed' AND counts.pending_cnt = 0) OR
              (a.channel_status IN ('delivered', 'skipped') AND (
                (a.dm_broadcast = FALSE OR counts.total_cnt = 0) OR
                (counts.pending_cnt = 0)
              ))
            ) THEN NULL
            ELSE a.lease_expires_at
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
      ${whereClause};
    `;
    const res = await executor.query(query, params);
    return (res.rowCount ?? 0) > 0;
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
          AND user_id = ANY($2::text[])
          AND EXISTS (
            SELECT 1 FROM announcements a
            WHERE a.id = $1 AND a.status != 'processing'
          );
      `;
      params = [announcementId, userIds];
    } else {
      query = `
        UPDATE announcement_deliveries
        SET status = 'pending', updated_at = NOW()
        WHERE announcement_id = $1
          AND status = 'failed'
          AND EXISTS (
            SELECT 1 FROM announcements a
            WHERE a.id = $1 AND a.status != 'processing'
          );
      `;
      params = [announcementId];
    }

    const res = await this.pool.query(query, params);
    return res.rowCount ?? 0;
  }

  /**
   * Safely and atomically prepares an announcement for retry in a single database transaction:
   * 1. Verifies that the announcement is NOT actively processing and belongs to the guild.
   * 2. Resets eligible 'failed' recipient deliveries to 'pending' (if any exist).
   * 3. Resets 'failed' channel publication to 'pending' if retryChannel is true.
   * 4. Transitions announcement status to 'queued' and clears lease fields.
   * Returns the count of reset recipient deliveries, or throws an error if the announcement is actively processing or invalid.
   */
  async resetAnnouncementForRetry(
    guildId: string,
    announcementId: string,
    retryChannel: boolean = true,
  ): Promise<{ resetRecipientsCount: number; channelReset: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Lock the parent announcement row FOR UPDATE to prevent race with dispatcher
      const selectRes = await client.query<RawAnnouncementRow>(
        `
        SELECT *
        FROM announcements
        WHERE guild_id = $1 AND id = $2
        FOR UPDATE;
        `,
        [guildId, announcementId],
      );

      const announcement = selectRes.rows[0];
      if (!announcement) {
        throw new Error('Announcement not found');
      }

      if (announcement.status === 'processing') {
        throw new Error('Cannot retry announcement while active dispatch is in progress');
      }

      // 2. Reset failed recipient records
      const resetDeliveriesRes = await client.query(
        `
        UPDATE announcement_deliveries
        SET status = 'pending', updated_at = NOW()
        WHERE announcement_id = $1 AND status = 'failed';
        `,
        [announcementId],
      );
      const resetRecipientsCount = resetDeliveriesRes.rowCount ?? 0;

      // 3. Reset failed channel publication if requested
      let channelReset = false;
      if (retryChannel && announcement.channel_status === 'failed') {
        channelReset = true;
      }

      // 4. Verify eligibility within transaction under row lock
      if (resetRecipientsCount === 0 && !channelReset) {
        throw new Error('No eligible failed recipients or failed channel publications to retry');
      }

      const newChannelStatus = channelReset ? 'pending' : announcement.channel_status;
      const newChannelError = channelReset ? null : announcement.channel_error;

      // 5. Update parent announcement row to queued
      await client.query(
        `
        UPDATE announcements
        SET status = 'queued',
            channel_status = $1,
            channel_error = $2,
            failed_count = 0,
            locked_by = NULL,
            locked_at = NULL,
            lease_expires_at = NULL,
            updated_at = NOW()
        WHERE id = $3 AND guild_id = $4;
        `,
        [newChannelStatus, newChannelError, announcementId, guildId],
      );

      await client.query('COMMIT');
      return { resetRecipientsCount, channelReset };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Retrieves pending recipient deliveries for an announcement up to batchLimit.
   * Strictly filters for status = 'pending'.
   */
  async getPendingDeliveries(
    announcementId: string,
    limit: number = 50,
  ): Promise<AnnouncementDelivery[]> {
    const query = `
      SELECT *
      FROM announcement_deliveries
      WHERE announcement_id = $1 AND status = 'pending'
      ORDER BY created_at ASC
      LIMIT $2;
    `;
    const res = await this.pool.query<RawDeliveryRow>(query, [announcementId, limit]);
    return res.rows.map(mapDeliveryRow);
  }

  /**
   * Atomically claims queued announcements using FOR UPDATE SKIP LOCKED.
   * Assigns a unique owner token, sets locked_at, and establishes lease_expires_at within an atomic transaction.
   */
  async claimQueuedAnnouncements(
    ownerToken: string,
    limit: number = 5,
    leaseDurationSeconds: number = 120,
  ): Promise<Announcement[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      let res: pg.QueryResult<RawAnnouncementRow>;
      try {
        const selectSql = `
          SELECT *
          FROM announcements
          WHERE status = 'queued'
            AND (scheduled_for IS NULL OR scheduled_for <= NOW())
          ORDER BY COALESCE(scheduled_for, created_at) ASC, created_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED;
        `;
        res = await client.query<RawAnnouncementRow>(selectSql, [limit]);
      } catch (err) {
        const isColumnNotFound =
          typeof err === 'object' &&
          err !== null &&
          (('code' in err && (err as { code: string }).code === '42703') ||
            ('message' in err &&
              String((err as { message: string }).message).includes('scheduled_for')));

        if (isColumnNotFound) {
          await client.query('ROLLBACK');
          await client.query('BEGIN');
          const fallbackSql = `
            SELECT *
            FROM announcements
            WHERE status = 'queued'
            ORDER BY created_at ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED;
          `;
          res = await client.query<RawAnnouncementRow>(fallbackSql, [limit]);
        } else {
          throw err;
        }
      }

      if (res.rowCount === 0) {
        await client.query('COMMIT');
        return [];
      }

      const ids = res.rows.map((r) => r.id);
      await client.query(
        `
        UPDATE announcements
        SET status = 'processing',
            locked_by = $1,
            locked_at = NOW(),
            lease_expires_at = NOW() + ($2 || ' seconds')::interval,
            updated_at = NOW()
        WHERE id = ANY($3::uuid[]);
        `,
        [ownerToken, leaseDurationSeconds, ids],
      );

      await client.query('COMMIT');

      // Return updated representations with ownership populated
      return res.rows.map((row) => ({
        ...mapAnnouncementRow(row),
        status: 'processing' as const,
        lockedBy: ownerToken,
        lockedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + leaseDurationSeconds * 1000),
      }));
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Atomically claims abandoned or interrupted announcements stuck in 'processing'
   * where the previous lease has genuinely expired (lease_expires_at < NOW()).
   * Uses FOR UPDATE SKIP LOCKED and assigns the new owner token within an atomic transaction.
   */
  async claimInterruptedProcessingAnnouncements(
    ownerToken: string,
    limit: number = 5,
    leaseDurationSeconds: number = 120,
  ): Promise<Announcement[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const selectSql = `
        SELECT *
        FROM announcements
        WHERE status = 'processing'
          AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
        ORDER BY lease_expires_at ASC NULLS FIRST, updated_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED;
      `;

      const res = await client.query<RawAnnouncementRow>(selectSql, [limit]);
      if (res.rowCount === 0) {
        await client.query('COMMIT');
        return [];
      }

      const ids = res.rows.map((r) => r.id);
      await client.query(
        `
        UPDATE announcements
        SET locked_by = $1,
            locked_at = NOW(),
            lease_expires_at = NOW() + ($2 || ' seconds')::interval,
            updated_at = NOW()
        WHERE id = ANY($3::uuid[]);
        `,
        [ownerToken, leaseDurationSeconds, ids],
      );

      await client.query('COMMIT');

      return res.rows.map((row) => ({
        ...mapAnnouncementRow(row),
        lockedBy: ownerToken,
        lockedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + leaseDurationSeconds * 1000),
      }));
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Extends the heartbeat lease for an actively processing announcement.
   * Strictly validates that the caller still matches locked_by and that status is 'processing'.
   * Returns true if heartbeat successfully extended, false if lease was stolen/lost.
   */
  async touchAnnouncementHeartbeat(
    announcementId: string,
    ownerToken: string,
    extensionSeconds: number = 120,
  ): Promise<boolean> {
    const query = `
      UPDATE announcements
      SET lease_expires_at = NOW() + ($1 || ' seconds')::interval,
          updated_at = NOW()
      WHERE id = $2 
        AND status = 'processing' 
        AND locked_by = $3
        AND (lease_expires_at IS NULL OR lease_expires_at > NOW());
    `;
    const res = await this.pool.query(query, [extensionSeconds, announcementId, ownerToken]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Verifies whether a worker still owns an active, unexpired lease on an announcement.
   */
  async verifyOwnership(announcementId: string, ownerToken: string): Promise<boolean> {
    const query = `
      SELECT 1
      FROM announcements
      WHERE id = $1 
        AND status = 'processing' 
        AND locked_by = $2 
        AND (lease_expires_at IS NULL OR lease_expires_at > NOW());
    `;
    const res = await this.pool.query(query, [announcementId, ownerToken]);
    return (res.rowCount ?? 0) > 0;
  }
}
