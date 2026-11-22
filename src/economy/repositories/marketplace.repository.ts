import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import {
  InventoryItem,
  ItemCustomization,
  PurchaseRecord,
  PurchaseResult,
  PurchaseStatus,
  RedemptionRecord,
  RedemptionStatus,
} from '../types.js';

interface RawPurchaseRow {
  id: string;
  guild_id: string;
  user_id: string;
  item_id: string;
  price: string | number | bigint;
  status: string;
  idempotency_key: string;
  claim_token?: string | null;
  lease_expires_at?: string | Date | null;
  delivery_metadata: Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface RawInventoryRow {
  id: string;
  guild_id: string;
  user_id: string;
  item_id: string;
  quantity: number;
  acquired_at: string | Date;
  updated_at: string | Date;
}

interface RawRedemptionRow {
  id: string;
  guild_id: string;
  user_id: string;
  purchase_id: string;
  item_id: string;
  status: string;
  message: string | null;
  achievement: string | null;
  admin_notes: string | null;
  reviewed_by: string | null;
  reviewed_at: string | Date | null;
  published_at: string | Date | null;
  published_message_id: string | null;
  publication_attempt_id?: string | null;
  publication_started_at?: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export class MarketplaceRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Executes an atomic instant purchase (e.g. Shiba Charm, Custom Color, Hall of Fame Entitlement).
   * Validates balance, deducts currency, writes transaction ledger, creates purchase record,
   * and awards item to inventory within a single atomic database function.
   */
  async purchaseInstant(
    guildId: string,
    userId: string,
    itemId: string,
    price: bigint,
    idempotencyKey: string,
    metadata: Record<string, unknown> = {},
  ): Promise<PurchaseResult> {
    const res = await this.pool.query<{
      success: boolean;
      purchase_id: string | null;
      previous_balance: string | number | bigint;
      new_balance: string | number | bigint;
      error_code: string | null;
    }>(
      `SELECT success, purchase_id, previous_balance, new_balance, error_code
       FROM fn_bucks_purchase_instant($1, $2, $3, $4, $5, $6::jsonb);`,
      [guildId, userId, itemId, price.toString(), idempotencyKey, JSON.stringify(metadata)],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No response from fn_bucks_purchase_instant');
    }

    const success = Boolean(row.success);
    const previousBalance = BigInt(row.previous_balance);
    const newBalance = BigInt(row.new_balance);

    return {
      success,
      purchaseId: row.purchase_id ?? undefined,
      itemId,
      amountDeducted: success ? previousBalance - newBalance : 0n,
      previousBalance,
      newBalance,
      status: success ? 'delivered' : 'delivery_failed',
      error: row.error_code ?? undefined,
    };
  }

  /**
   * Reserves currency and creates a purchase record in 'processing' status
   * for items requiring external async delivery (e.g. VIP Discord Role).
   */
  async purchaseReserve(
    guildId: string,
    userId: string,
    itemId: string,
    price: bigint,
    idempotencyKey: string,
    metadata: Record<string, unknown> = {},
    claimToken?: string,
    leaseSeconds = 60,
  ): Promise<PurchaseResult> {
    const res = await this.pool.query<{
      success: boolean;
      purchase_id: string | null;
      previous_balance: string | number | bigint;
      new_balance: string | number | bigint;
      error_code: string | null;
    }>(
      `SELECT success, purchase_id, previous_balance, new_balance, error_code
       FROM fn_bucks_purchase_reserve($1, $2, $3, $4, $5, $6::jsonb, $7, $8);`,
      [
        guildId,
        userId,
        itemId,
        price.toString(),
        idempotencyKey,
        JSON.stringify(metadata),
        claimToken ?? null,
        leaseSeconds,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No response from fn_bucks_purchase_reserve');
    }

    const success = Boolean(row.success);
    const previousBalance = BigInt(row.previous_balance);
    const newBalance = BigInt(row.new_balance);

    return {
      success,
      purchaseId: row.purchase_id ?? undefined,
      itemId,
      amountDeducted: success ? previousBalance - newBalance : 0n,
      previousBalance,
      newBalance,
      status: success ? 'processing' : 'delivery_failed',
      error: row.error_code ?? undefined,
    };
  }

  /**
   * Atomically claims an expired processing purchase for worker execution or reconciliation.
   */
  async purchaseClaim(
    purchaseId: string,
    workerToken: string,
    leaseSeconds = 60,
  ): Promise<{ success: boolean; purchase: PurchaseRecord | null }> {
    const res = await this.pool.query<{
      success: boolean;
      purchase_id: string;
      guild_id: string;
      user_id: string;
      item_id: string;
      price: string | number | bigint;
      status: string;
    }>(
      `SELECT success, purchase_id, guild_id, user_id, item_id, price, status
       FROM fn_bucks_purchase_claim($1, $2, $3);`,
      [purchaseId, workerToken, leaseSeconds],
    );

    const row = res.rows[0];
    if (!row || !row.success) {
      return { success: false, purchase: null };
    }

    return {
      success: true,
      purchase: {
        id: row.purchase_id,
        guildId: row.guild_id,
        userId: row.user_id,
        itemId: row.item_id,
        price: BigInt(row.price),
        status: row.status as PurchaseStatus,
        idempotencyKey: '',
        claimToken: workerToken,
        deliveryMetadata: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    };
  }

  /**
   * Finalizes a reserved purchase: marks delivered and awards inventory if successful;
   * otherwise executes atomic compensatory refund, restores balance, and records SHOP_REFUND.
   */
  async purchaseFinalize(
    purchaseId: string,
    success: boolean,
    deliveryMetadata: Record<string, unknown> = {},
    claimToken?: string,
  ): Promise<{ success: boolean; finalStatus: PurchaseStatus; refundedAmount: bigint }> {
    const res = await this.pool.query<{
      success: boolean;
      final_status: string;
      refunded_amount: string | number | bigint;
    }>(
      `SELECT success, final_status, refunded_amount
       FROM fn_bucks_purchase_finalize($1, $2, $3::jsonb, $4);`,
      [purchaseId, success, JSON.stringify(deliveryMetadata), claimToken ?? null],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No response from fn_bucks_purchase_finalize');
    }

    return {
      success: Boolean(row.success),
      finalStatus: row.final_status as PurchaseStatus,
      refundedAmount: BigInt(row.refunded_amount),
    };
  }

  /**
   * Executes an administrative refund for a purchase.
   */
  async purchaseRefund(
    purchaseId: string,
    adminId: string,
    reason: string,
  ): Promise<{ success: boolean; refundedAmount: bigint; newBalance: bigint }> {
    const res = await this.pool.query<{
      success: boolean;
      refunded_amount: string | number | bigint;
      new_balance: string | number | bigint;
    }>(
      `SELECT success, refunded_amount, new_balance
       FROM fn_bucks_purchase_refund($1, $2, $3);`,
      [purchaseId, adminId, reason],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No response from fn_bucks_purchase_refund');
    }

    return {
      success: Boolean(row.success),
      refundedAmount: BigInt(row.refunded_amount),
      newBalance: BigInt(row.new_balance),
    };
  }

  /**
   * Retrieves all inventory items for a user in a guild.
   */
  async getInventory(guildId: string, userId: string): Promise<InventoryItem[]> {
    const res = await this.pool.query<RawInventoryRow>(
      `SELECT id, guild_id, user_id, item_id, quantity, acquired_at, updated_at
       FROM bucks_inventory
       WHERE guild_id = $1 AND user_id = $2
       ORDER BY acquired_at ASC;`,
      [guildId, userId],
    );

    return res.rows.map((row) => ({
      id: row.id,
      guildId: row.guild_id,
      userId: row.user_id,
      itemId: row.item_id,
      quantity: row.quantity,
      acquiredAt: new Date(row.acquired_at),
      updatedAt: new Date(row.updated_at),
    }));
  }

  /**
   * Checks if a user owns a specific item.
   */
  async hasItem(guildId: string, userId: string, itemId: string): Promise<boolean> {
    const res = await this.pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM bucks_inventory
         WHERE guild_id = $1 AND user_id = $2 AND item_id = $3
       ) AS "exists";`,
      [guildId, userId, itemId],
    );
    return Boolean(res.rows[0]?.exists);
  }

  /**
   * Retrieves customization data for an item (e.g. custom color flair hex).
   */
  async getItemCustomization(
    guildId: string,
    userId: string,
    itemId: string,
  ): Promise<ItemCustomization | null> {
    const res = await this.pool.query<{
      customization_data: Record<string, unknown>;
      updated_at: string | Date;
    }>(
      `SELECT customization_data, updated_at
       FROM bucks_item_customizations
       WHERE guild_id = $1 AND user_id = $2 AND item_id = $3;`,
      [guildId, userId, itemId],
    );

    const row = res.rows[0];
    if (!row) return null;

    return {
      guildId,
      userId,
      itemId,
      customizationData: row.customization_data,
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * Saves customization data for an item.
   */
  async setItemCustomization(
    guildId: string,
    userId: string,
    itemId: string,
    customizationData: Record<string, unknown>,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO bucks_item_customizations (guild_id, user_id, item_id, customization_data, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, NOW())
       ON CONFLICT (guild_id, user_id, item_id)
       DO UPDATE SET customization_data = $4::jsonb, updated_at = NOW();`,
      [guildId, userId, itemId, JSON.stringify(customizationData)],
    );
  }

  /**
   * Deletes customization data for an item (e.g. upon refund).
   */
  async deleteItemCustomization(guildId: string, userId: string, itemId: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM bucks_item_customizations
       WHERE guild_id = $1 AND user_id = $2 AND item_id = $3;`,
      [guildId, userId, itemId],
    );
  }

  /**
   * Retrieves a purchase by ID.
   */
  async getPurchaseById(purchaseId: string): Promise<PurchaseRecord | null> {
    const res = await this.pool.query<RawPurchaseRow>(
      `SELECT id, guild_id, user_id, item_id, price, status, idempotency_key, delivery_metadata, created_at, updated_at
       FROM bucks_purchases
       WHERE id = $1;`,
      [purchaseId],
    );

    const row = res.rows[0];
    if (!row || !row.id) return null;
    return this.mapPurchaseRow(row);
  }

  /**
   * Counts active delivered purchases for a user and item, optionally excluding a specific purchase.
   */
  async countDeliveredPurchases(
    guildId: string,
    userId: string,
    itemId: string,
    excludePurchaseId?: string,
  ): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM bucks_purchases
       WHERE guild_id = $1 AND user_id = $2 AND item_id = $3 AND status = 'delivered'
         AND ($4::uuid IS NULL OR id != $4::uuid);`,
      [guildId, userId, itemId, excludePurchaseId ?? null],
    );
    return parseInt(res.rows[0]?.count ?? '0', 10);
  }

  /**
   * Retrieves an active purchase in 'pending' or 'processing' status for a user and item.
   */
  async getActivePurchase(
    guildId: string,
    userId: string,
    itemId: string,
  ): Promise<PurchaseRecord | null> {
    const res = await this.pool.query<RawPurchaseRow>(
      `SELECT id, guild_id, user_id, item_id, price, status, idempotency_key, delivery_metadata, created_at, updated_at
       FROM bucks_purchases
       WHERE guild_id = $1 AND user_id = $2 AND item_id = $3 AND status IN ('pending', 'processing')
       ORDER BY created_at DESC
       LIMIT 1;`,
      [guildId, userId, itemId],
    );

    const row = res.rows[0];
    if (!row || !row.id) return null;
    return this.mapPurchaseRow(row);
  }

  /**
   * Retrieves stale purchases stuck in 'processing' status older than a given millisecond threshold,
   * whose active delivery lease has expired.
   */
  async getStaleProcessingPurchases(
    olderThanMs: number,
    limit = 50,
  ): Promise<PurchaseRecord[]> {
    const cutoffDate = new Date(Date.now() - olderThanMs);
    const res = await this.pool.query<RawPurchaseRow>(
      `SELECT id, guild_id, user_id, item_id, price, status, idempotency_key, claim_token, lease_expires_at, delivery_metadata, created_at, updated_at
       FROM bucks_purchases
       WHERE status = 'processing'
         AND updated_at < $1
         AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
       ORDER BY updated_at ASC
       LIMIT $2;`,
      [cutoffDate, limit],
    );

    return res.rows.map((row) => this.mapPurchaseRow(row));
  }

  /**
   * Retrieves purchases for a user or entire guild.
   */
  async getPurchases(
    guildId: string,
    userId?: string,
    limit = 20,
    offset = 0,
  ): Promise<PurchaseRecord[]> {
    const query = userId
      ? `SELECT id, guild_id, user_id, item_id, price, status, idempotency_key, delivery_metadata, created_at, updated_at
         FROM bucks_purchases
         WHERE guild_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT $3 OFFSET $4;`
      : `SELECT id, guild_id, user_id, item_id, price, status, idempotency_key, delivery_metadata, created_at, updated_at
         FROM bucks_purchases
         WHERE guild_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3;`;

    const params = userId ? [guildId, userId, limit, offset] : [guildId, limit, offset];
    const res = await this.pool.query<RawPurchaseRow>(query, params);

    return res.rows.map((row) => this.mapPurchaseRow(row));
  }

  /**
   * Retrieves redemptions (e.g. Hall of Fame) filtered by status or user.
   */
  async getRedemptions(
    guildId: string,
    status?: RedemptionStatus,
    userId?: string,
  ): Promise<RedemptionRecord[]> {
    let query = `SELECT id, guild_id, user_id, purchase_id, item_id, status, message, achievement, admin_notes, reviewed_by, reviewed_at, published_at, published_message_id, created_at, updated_at
                 FROM bucks_redemptions
                 WHERE guild_id = $1`;
    const params: unknown[] = [guildId];

    if (status) {
      params.push(status);
      query += ` AND status = $${params.length}`;
    }
    if (userId) {
      params.push(userId);
      query += ` AND user_id = $${params.length}`;
    }

    query += ` ORDER BY created_at DESC;`;

    const res = await this.pool.query<RawRedemptionRow>(query, params);
    return res.rows.map((row) => this.mapRedemptionRow(row));
  }

  /**
   * Retrieves a redemption by ID.
   */
  async getRedemptionById(redemptionId: string): Promise<RedemptionRecord | null> {
    const res = await this.pool.query<RawRedemptionRow>(
      `SELECT id, guild_id, user_id, purchase_id, item_id, status, message, achievement, admin_notes, reviewed_by, reviewed_at, published_at, published_message_id, created_at, updated_at
       FROM bucks_redemptions
       WHERE id = $1;`,
      [redemptionId],
    );

    const row = res.rows[0];
    if (!row) return null;
    return this.mapRedemptionRow(row);
  }

  /**
   * Retrieves a redemption by its associated purchase ID.
   */
  async getRedemptionByPurchaseId(purchaseId: string): Promise<RedemptionRecord | null> {
    const res = await this.pool.query<RawRedemptionRow>(
      `SELECT id, guild_id, user_id, purchase_id, item_id, status, message, achievement, admin_notes, reviewed_by, reviewed_at, published_at, published_message_id, created_at, updated_at
       FROM bucks_redemptions
       WHERE purchase_id = $1;`,
      [purchaseId],
    );

    const row = res.rows[0];
    if (!row) return null;
    return this.mapRedemptionRow(row);
  }

  /**
   * Submits a user's message & achievement for an existing redemption request.
   */
  async submitRedemption(
    redemptionId: string,
    message: string,
    achievement?: string,
  ): Promise<RedemptionRecord> {
    const res = await this.pool.query<RawRedemptionRow>(
      `UPDATE bucks_redemptions
       SET message = $1, achievement = $2, status = 'pending_approval', updated_at = NOW()
       WHERE id = $3
       RETURNING *;`,
      [message, achievement ?? null, redemptionId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Redemption ${redemptionId} not found`);
    }
    return this.mapRedemptionRow(row);
  }

  /**
   * Updates an admin review decision on a redemption.
   */
  async reviewRedemption(
    redemptionId: string,
    adminId: string,
    status: 'approved' | 'rejected',
    adminNotes?: string,
  ): Promise<RedemptionRecord> {
    const res = await this.pool.query<RawRedemptionRow>(
      `UPDATE bucks_redemptions
       SET status = $1, reviewed_by = $2, reviewed_at = NOW(), admin_notes = $3, updated_at = NOW()
       WHERE id = $4
       RETURNING *;`,
      [status, adminId, adminNotes ?? null, redemptionId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Redemption ${redemptionId} not found`);
    }
    return this.mapRedemptionRow(row);
  }

  /**
   * Marks an approved redemption as published.
   */
  async markRedemptionPublished(
    redemptionId: string,
    publishedMessageId: string,
  ): Promise<RedemptionRecord> {
    const res = await this.pool.query<RawRedemptionRow>(
      `UPDATE bucks_redemptions
       SET status = 'published', published_at = NOW(), published_message_id = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *;`,
      [publishedMessageId, redemptionId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Redemption ${redemptionId} not found`);
    }
    return this.mapRedemptionRow(row);
  }

  /**
   * Fetches recent transactions for a user.
   */
  async getUserTransactions(
    guildId: string,
    userId: string,
    limit = 10,
    offset = 0,
  ): Promise<Array<{
    id: string;
    amount: bigint;
    type: string;
    reason: string | null;
    isCredit: boolean;
    counterpartyId: string | null;
    createdAt: Date;
  }>> {
    const res = await this.pool.query<{
      id: string | number;
      sender_id: string | null;
      recipient_id: string | null;
      amount: string | number | bigint;
      type: string;
      reason: string | null;
      created_at: string | Date;
    }>(
      `SELECT id, sender_id, recipient_id, amount, type, reason, created_at
       FROM bucks_transactions
       WHERE guild_id = $1 AND (sender_id = $2 OR recipient_id = $2)
       ORDER BY created_at DESC
       LIMIT $3 OFFSET $4;`,
      [guildId, userId, limit, offset],
    );

    return res.rows.map((row) => {
      const isCredit = row.recipient_id === userId;
      return {
        id: row.id.toString(),
        amount: BigInt(row.amount),
        type: row.type,
        reason: row.reason,
        isCredit,
        counterpartyId: isCredit ? row.sender_id : row.recipient_id,
        createdAt: new Date(row.created_at),
      };
    });
  }

  /**
   * Records a publication attempt token and timestamp before sending announcement to Discord.
   */
  async recordPublicationAttempt(
    redemptionId: string,
    attemptId: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE bucks_redemptions
       SET publication_attempt_id = $1, publication_started_at = NOW(), updated_at = NOW()
       WHERE id = $2;`,
      [attemptId, redemptionId],
    );
  }

  private mapPurchaseRow(row: RawPurchaseRow): PurchaseRecord {
    return {
      id: row.id,
      guildId: row.guild_id,
      userId: row.user_id,
      itemId: row.item_id,
      price: BigInt(row.price),
      status: row.status as PurchaseStatus,
      idempotencyKey: row.idempotency_key,
      claimToken: row.claim_token ?? null,
      leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at) : null,
      deliveryMetadata: row.delivery_metadata ?? {},
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private mapRedemptionRow(row: RawRedemptionRow): RedemptionRecord {
    return {
      id: row.id,
      guildId: row.guild_id,
      userId: row.user_id,
      purchaseId: row.purchase_id,
      itemId: row.item_id,
      status: row.status as RedemptionStatus,
      message: row.message,
      achievement: row.achievement,
      adminNotes: row.admin_notes,
      reviewedBy: row.reviewed_by,
      reviewedAt: row.reviewed_at ? new Date(row.reviewed_at) : null,
      publishedAt: row.published_at ? new Date(row.published_at) : null,
      publishedMessageId: row.published_message_id,
      publicationAttemptId: row.publication_attempt_id ?? null,
      publicationStartedAt: row.publication_started_at ? new Date(row.publication_started_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
