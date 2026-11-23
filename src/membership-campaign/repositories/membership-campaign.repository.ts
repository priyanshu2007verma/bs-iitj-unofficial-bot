import type { Pool, PoolClient } from 'pg';
import type {
  MembershipCampaign,
  MembershipCampaignMember,
  MembershipCampaignReminder,
  CampaignStatus,
  DmDeliveryStatus,
  MemberCampaignStatus,
} from '../types.js';

interface CampaignRow {
  id: string;
  guild_id: string;
  status: CampaignStatus;
  announcement_channel_id: string | null;
  announcement_message_id: string | null;
  general_channel_id: string | null;
  started_at: Date | null;
  deadline_at: Date | null;
  completed_at: Date | null;
  created_by: string;
  total_eligible: number;
  total_exempt: number;
  total_confirmed: number;
  total_declined: number;
  total_removed_non_response: number;
  total_failed_dms: number;
  total_failed_removals: number;
  created_at: Date;
  updated_at: Date;
}

interface MemberRow {
  id: string;
  campaign_id: string;
  guild_id: string;
  user_id: string;
  user_tag: string;
  is_exempt: boolean;
  exemption_reason: string | null;
  dm_delivery_status: DmDeliveryStatus;
  dm_delivery_error: string | null;
  dm_message_id: string | null;
  dm_channel_id: string | null;
  status: MemberCampaignStatus;
  responded_at: Date | null;
  confirmed_at: Date | null;
  declined_at: Date | null;
  announced_in_general: boolean;
  announced_in_general_at: Date | null;
  removed_at: Date | null;
  removal_status: 'success' | 'failed' | 'skipped' | null;
  removal_error: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ReminderRow {
  id: string;
  campaign_id: string;
  guild_id: string;
  day_index: number;
  scheduled_at: Date;
  published_at: Date | null;
  message_id: string | null;
  status: import('../types.js').ReminderStatus;
  error_message: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapCampaignRow(row: CampaignRow): MembershipCampaign {
  return {
    id: row.id,
    guildId: row.guild_id,
    status: row.status,
    announcementChannelId: row.announcement_channel_id,
    announcementMessageId: row.announcement_message_id,
    generalChannelId: row.general_channel_id,
    startedAt: row.started_at ? new Date(row.started_at) : null,
    deadlineAt: row.deadline_at ? new Date(row.deadline_at) : null,
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
    createdBy: row.created_by,
    totalEligible: Number(row.total_eligible),
    totalExempt: Number(row.total_exempt),
    totalConfirmed: Number(row.total_confirmed),
    totalDeclined: Number(row.total_declined),
    totalRemovedNonResponse: Number(row.total_removed_non_response),
    totalFailedDms: Number(row.total_failed_dms),
    totalFailedRemovals: Number(row.total_failed_removals),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapMemberRow(row: MemberRow): MembershipCampaignMember {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    guildId: row.guild_id,
    userId: row.user_id,
    userTag: row.user_tag,
    isExempt: row.is_exempt,
    exemptionReason: row.exemption_reason,
    dmDeliveryStatus: row.dm_delivery_status,
    dmDeliveryError: row.dm_delivery_error,
    dmMessageId: row.dm_message_id,
    dmChannelId: row.dm_channel_id,
    status: row.status,
    respondedAt: row.responded_at ? new Date(row.responded_at) : null,
    confirmedAt: row.confirmed_at ? new Date(row.confirmed_at) : null,
    declinedAt: row.declined_at ? new Date(row.declined_at) : null,
    announcedInGeneral: row.announced_in_general,
    announcedInGeneralAt: row.announced_in_general_at
      ? new Date(row.announced_in_general_at)
      : null,
    removedAt: row.removed_at ? new Date(row.removed_at) : null,
    removalStatus: row.removal_status,
    removalError: row.removal_error,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapReminderRow(row: ReminderRow): MembershipCampaignReminder {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    guildId: row.guild_id,
    dayIndex: Number(row.day_index),
    scheduledAt: new Date(row.scheduled_at),
    publishedAt: row.published_at ? new Date(row.published_at) : null,
    messageId: row.message_id,
    status: row.status,
    errorMessage: row.error_message,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class MembershipCampaignRepository {
  constructor(private readonly pool: Pool) {}

  async getActiveCampaign(guildId: string): Promise<MembershipCampaign | null> {
    const res = await this.pool.query<CampaignRow>(
      `
      SELECT *
      FROM public.membership_campaigns
      WHERE guild_id = $1 AND status IN ('draft', 'active', 'deadline_reached')
      ORDER BY created_at DESC
      LIMIT 1;
      `,
      [guildId],
    );
    return res.rows[0] ? mapCampaignRow(res.rows[0]) : null;
  }

  async getCampaignById(campaignId: string): Promise<MembershipCampaign | null> {
    const res = await this.pool.query<CampaignRow>(
      `
      SELECT *
      FROM public.membership_campaigns
      WHERE id = $1;
      `,
      [campaignId],
    );
    return res.rows[0] ? mapCampaignRow(res.rows[0]) : null;
  }

  async createCampaign(data: {
    guildId: string;
    createdBy: string;
    status?: CampaignStatus;
    announcementChannelId?: string | null;
    generalChannelId?: string | null;
    startedAt?: Date | null;
    deadlineAt?: Date | null;
    totalEligible: number;
    totalExempt: number;
  }): Promise<MembershipCampaign> {
    const res = await this.pool.query<CampaignRow>(
      `
      INSERT INTO public.membership_campaigns (
        guild_id, created_by, status, announcement_channel_id, general_channel_id,
        started_at, deadline_at, total_eligible, total_exempt
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *;
      `,
      [
        data.guildId,
        data.createdBy,
        data.status ?? 'draft',
        data.announcementChannelId ?? null,
        data.generalChannelId ?? null,
        data.startedAt ?? null,
        data.deadlineAt ?? null,
        data.totalEligible,
        data.totalExempt,
      ],
    );
    if (!res.rows[0]) {
      throw new Error('Failed to create membership campaign row.');
    }
    return mapCampaignRow(res.rows[0]);
  }

  async updateCampaign(
    campaignId: string,
    updates: {
      status?: CampaignStatus;
      announcementChannelId?: string;
      announcementMessageId?: string;
      generalChannelId?: string;
      startedAt?: Date;
      deadlineAt?: Date;
      completedAt?: Date;
      totalEligible?: number;
      totalExempt?: number;
      totalConfirmed?: number;
      totalDeclined?: number;
      totalRemovedNonResponse?: number;
      totalFailedDms?: number;
      totalFailedRemovals?: number;
    },
    client?: PoolClient,
  ): Promise<MembershipCampaign> {
    const executor = client || this.pool;
    const sets: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [campaignId];
    let idx = 2;

    if (updates.status !== undefined) {
      sets.push(`status = $${idx++}`);
      values.push(updates.status);
    }
    if (updates.announcementChannelId !== undefined) {
      sets.push(`announcement_channel_id = $${idx++}`);
      values.push(updates.announcementChannelId);
    }
    if (updates.announcementMessageId !== undefined) {
      sets.push(`announcement_message_id = $${idx++}`);
      values.push(updates.announcementMessageId);
    }
    if (updates.generalChannelId !== undefined) {
      sets.push(`general_channel_id = $${idx++}`);
      values.push(updates.generalChannelId);
    }
    if (updates.startedAt !== undefined) {
      sets.push(`started_at = $${idx++}`);
      values.push(updates.startedAt);
    }
    if (updates.deadlineAt !== undefined) {
      sets.push(`deadline_at = $${idx++}`);
      values.push(updates.deadlineAt);
    }
    if (updates.completedAt !== undefined) {
      sets.push(`completed_at = $${idx++}`);
      values.push(updates.completedAt);
    }
    if (updates.totalEligible !== undefined) {
      sets.push(`total_eligible = $${idx++}`);
      values.push(updates.totalEligible);
    }
    if (updates.totalExempt !== undefined) {
      sets.push(`total_exempt = $${idx++}`);
      values.push(updates.totalExempt);
    }
    if (updates.totalConfirmed !== undefined) {
      sets.push(`total_confirmed = $${idx++}`);
      values.push(updates.totalConfirmed);
    }
    if (updates.totalDeclined !== undefined) {
      sets.push(`total_declined = $${idx++}`);
      values.push(updates.totalDeclined);
    }
    if (updates.totalRemovedNonResponse !== undefined) {
      sets.push(`total_removed_non_response = $${idx++}`);
      values.push(updates.totalRemovedNonResponse);
    }
    if (updates.totalFailedDms !== undefined) {
      sets.push(`total_failed_dms = $${idx++}`);
      values.push(updates.totalFailedDms);
    }
    if (updates.totalFailedRemovals !== undefined) {
      sets.push(`total_failed_removals = $${idx++}`);
      values.push(updates.totalFailedRemovals);
    }

    const res = await executor.query<CampaignRow>(
      `
      UPDATE public.membership_campaigns
      SET ${sets.join(', ')}
      WHERE id = $1
      RETURNING *;
      `,
      values,
    );
    if (!res.rows[0]) {
      throw new Error(`Failed to update membership campaign ${campaignId}.`);
    }
    return mapCampaignRow(res.rows[0]);
  }

  async addMembers(
    members: Array<{
      campaignId: string;
      guildId: string;
      userId: string;
      userTag: string;
      isExempt: boolean;
      exemptionReason?: string | null;
      status: MemberCampaignStatus;
    }>,
    client?: PoolClient,
  ): Promise<number> {
    if (members.length === 0) return 0;
    const executor = client || this.pool;

    // Build batch insert query with unnest
    const campaignIds = members.map((m) => m.campaignId);
    const guildIds = members.map((m) => m.guildId);
    const userIds = members.map((m) => m.userId);
    const userTags = members.map((m) => m.userTag);
    const isExempts = members.map((m) => m.isExempt);
    const exemptionReasons = members.map((m) => m.exemptionReason ?? null);
    const statuses = members.map((m) => m.status);

    const res = await executor.query(
      `
      INSERT INTO public.membership_campaign_members (
        campaign_id, guild_id, user_id, user_tag, is_exempt, exemption_reason, status
      )
      SELECT * FROM UNNEST(
        $1::uuid[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::text[], $7::text[]
      )
      ON CONFLICT (campaign_id, user_id) DO NOTHING;
      `,
      [campaignIds, guildIds, userIds, userTags, isExempts, exemptionReasons, statuses],
    );

    return res.rowCount ?? 0;
  }

  async upsertMember(
    data: {
      campaignId: string;
      guildId: string;
      userId: string;
      userTag: string;
      isExempt: boolean;
      exemptionReason?: string | null;
      status: MemberCampaignStatus;
    },
    client?: PoolClient,
  ): Promise<MembershipCampaignMember> {
    const executor = client || this.pool;
    const res = await executor.query<MemberRow>(
      `
      INSERT INTO public.membership_campaign_members (
        campaign_id, guild_id, user_id, user_tag, is_exempt, exemption_reason, status, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      ON CONFLICT (campaign_id, user_id) DO UPDATE
      SET is_exempt = EXCLUDED.is_exempt,
          exemption_reason = EXCLUDED.exemption_reason,
          status = CASE 
            WHEN public.membership_campaign_members.status IN ('confirmed', 'declined') THEN public.membership_campaign_members.status
            ELSE EXCLUDED.status 
          END,
          user_tag = EXCLUDED.user_tag,
          updated_at = NOW()
      RETURNING *;
      `,
      [
        data.campaignId,
        data.guildId,
        data.userId,
        data.userTag,
        data.isExempt,
        data.exemptionReason ?? null,
        data.status,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert campaign member ${data.userId}`);
    }
    return mapMemberRow(row);
  }

  async getMember(campaignId: string, userId: string): Promise<MembershipCampaignMember | null> {
    const res = await this.pool.query<MemberRow>(
      `
      SELECT *
      FROM public.membership_campaign_members
      WHERE campaign_id = $1 AND user_id = $2;
      `,
      [campaignId, userId],
    );
    return res.rows[0] ? mapMemberRow(res.rows[0]) : null;
  }

  async getPendingDmMembers(campaignId: string): Promise<MembershipCampaignMember[]> {
    const res = await this.pool.query<MemberRow>(
      `
      SELECT *
      FROM public.membership_campaign_members
      WHERE campaign_id = $1 AND is_exempt = false AND dm_delivery_status = 'pending'
      ORDER BY created_at ASC;
      `,
      [campaignId],
    );
    return res.rows.map(mapMemberRow);
  }

  async updateMemberDmDelivery(
    campaignId: string,
    userId: string,
    deliveryStatus: DmDeliveryStatus,
    messageId?: string,
    channelId?: string,
    error?: string,
  ): Promise<void> {
    await this.pool.query(
      `
      UPDATE public.membership_campaign_members
      SET dm_delivery_status = $3,
          dm_message_id = COALESCE($4, dm_message_id),
          dm_channel_id = COALESCE($5, dm_channel_id),
          dm_delivery_error = $6,
          updated_at = NOW()
      WHERE campaign_id = $1 AND user_id = $2;
      `,
      [campaignId, userId, deliveryStatus, messageId ?? null, channelId ?? null, error ?? null],
    );
  }

  async confirmMember(
    campaignId: string,
    userId: string,
  ): Promise<MembershipCampaignMember | null> {
    const res = await this.pool.query<MemberRow>(
      `
      UPDATE public.membership_campaign_members
      SET status = 'confirmed',
          confirmed_at = NOW(),
          responded_at = NOW(),
          updated_at = NOW()
      WHERE campaign_id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING *;
      `,
      [campaignId, userId],
    );
    return res.rows[0] ? mapMemberRow(res.rows[0]) : null;
  }

  /**
   * Atomically sets announced_in_general = TRUE for a member.
   * Returns TRUE if this caller secured the announcement, preventing duplicate public messages.
   */
  async tryLockMemberGeneralAnnouncement(campaignId: string, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `
      UPDATE public.membership_campaign_members
      SET announced_in_general = TRUE,
          announced_in_general_at = NOW(),
          updated_at = NOW()
      WHERE campaign_id = $1 AND user_id = $2 AND announced_in_general = FALSE
      RETURNING id;
      `,
      [campaignId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Unlocks general announcement flag if message delivery failed, allowing safe retry.
   */
  async unlockMemberGeneralAnnouncement(campaignId: string, userId: string): Promise<void> {
    await this.pool.query(
      `
      UPDATE public.membership_campaign_members
      SET announced_in_general = FALSE,
          announced_in_general_at = NULL,
          updated_at = NOW()
      WHERE campaign_id = $1 AND user_id = $2;
      `,
      [campaignId, userId],
    );
  }

  async declineMember(
    campaignId: string,
    userId: string,
  ): Promise<MembershipCampaignMember | null> {
    const res = await this.pool.query<MemberRow>(
      `
      UPDATE public.membership_campaign_members
      SET status = 'declined',
          declined_at = NOW(),
          responded_at = NOW(),
          updated_at = NOW()
      WHERE campaign_id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING *;
      `,
      [campaignId, userId],
    );
    return res.rows[0] ? mapMemberRow(res.rows[0]) : null;
  }

  async recordRemovalResult(
    campaignId: string,
    userId: string,
    status: 'success' | 'failed' | 'skipped',
    error?: string,
    memberStatus: MemberCampaignStatus = 'declined',
  ): Promise<void> {
    await this.pool.query(
      `
      UPDATE public.membership_campaign_members
      SET removal_status = $3,
          removal_error = $4,
          removed_at = NOW(),
          status = CASE WHEN status = 'pending' THEN $5 ELSE status END,
          updated_at = NOW()
      WHERE campaign_id = $1 AND user_id = $2;
      `,
      [campaignId, userId, status, error ?? null, memberStatus],
    );
  }

  async getMembersForDeadlineRemoval(campaignId: string): Promise<MembershipCampaignMember[]> {
    const res = await this.pool.query<MemberRow>(
      `
      SELECT *
      FROM public.membership_campaign_members
      WHERE campaign_id = $1 
        AND is_exempt = false 
        AND dm_delivery_status = 'delivered' 
        AND status = 'pending'
      ORDER BY user_id ASC;
      `,
      [campaignId],
    );
    return res.rows.map(mapMemberRow);
  }

  async getMembersWithFailedDms(campaignId: string): Promise<MembershipCampaignMember[]> {
    const res = await this.pool.query<MemberRow>(
      `
      SELECT *
      FROM public.membership_campaign_members
      WHERE campaign_id = $1 
        AND is_exempt = false 
        AND dm_delivery_status = 'failed'
      ORDER BY user_id ASC;
      `,
      [campaignId],
    );
    return res.rows.map(mapMemberRow);
  }

  async getMembersWithFailedRemovals(campaignId: string): Promise<MembershipCampaignMember[]> {
    const res = await this.pool.query<MemberRow>(
      `
      SELECT *
      FROM public.membership_campaign_members
      WHERE campaign_id = $1 
        AND removal_status = 'failed'
      ORDER BY user_id ASC;
      `,
      [campaignId],
    );
    return res.rows.map(mapMemberRow);
  }

  async createReminders(
    reminders: Array<{
      campaignId: string;
      guildId: string;
      dayIndex: number;
      scheduledAt: Date;
    }>,
    client?: PoolClient,
  ): Promise<number> {
    if (reminders.length === 0) return 0;
    const executor = client || this.pool;

    const campaignIds = reminders.map((r) => r.campaignId);
    const guildIds = reminders.map((r) => r.guildId);
    const dayIndexes = reminders.map((r) => r.dayIndex);
    const scheduledAts = reminders.map((r) => r.scheduledAt);

    const res = await executor.query(
      `
      INSERT INTO public.membership_campaign_reminders (
        campaign_id, guild_id, day_index, scheduled_at
      )
      SELECT * FROM UNNEST(
        $1::uuid[], $2::text[], $3::integer[], $4::timestamptz[]
      )
      ON CONFLICT (campaign_id, day_index) DO NOTHING;
      `,
      [campaignIds, guildIds, dayIndexes, scheduledAts],
    );

    return res.rowCount ?? 0;
  }

  async getDuePendingReminders(now: Date = new Date()): Promise<MembershipCampaignReminder[]> {
    const res = await this.pool.query<ReminderRow>(
      `
      SELECT *
      FROM public.membership_campaign_reminders
      WHERE scheduled_at <= $1 AND status = 'pending'
      ORDER BY scheduled_at ASC;
      `,
      [now],
    );
    return res.rows.map(mapReminderRow);
  }

  async markReminderPublished(reminderId: string, messageId?: string): Promise<void> {
    await this.pool.query(
      `
      UPDATE public.membership_campaign_reminders
      SET status = 'published',
          published_at = NOW(),
          message_id = COALESCE($2, message_id),
          updated_at = NOW()
      WHERE id = $1;
      `,
      [reminderId, messageId ?? null],
    );
  }

  async markReminderFailed(reminderId: string, error: string): Promise<void> {
    await this.pool.query(
      `
      UPDATE public.membership_campaign_reminders
      SET status = 'failed',
          error_message = $2,
          updated_at = NOW()
      WHERE id = $1;
      `,
      [reminderId, error],
    );
  }

  async getCampaignStats(campaignId: string): Promise<{
    totalEligible: number;
    totalExempt: number;
    totalConfirmed: number;
    totalDeclined: number;
    totalRemovedNonResponse: number;
    totalFailedDms: number;
    totalFailedRemovals: number;
  }> {
    const res = await this.pool.query<{
      total_eligible: string;
      total_exempt: string;
      total_confirmed: string;
      total_declined: string;
      total_removed_non_response: string;
      total_failed_dms: string;
      total_failed_removals: string;
    }>(
      `
      SELECT
        COUNT(*) FILTER (WHERE is_exempt = false)::text AS total_eligible,
        COUNT(*) FILTER (WHERE is_exempt = true)::text AS total_exempt,
        COUNT(*) FILTER (WHERE status = 'confirmed')::text AS total_confirmed,
        COUNT(*) FILTER (WHERE status = 'declined')::text AS total_declined,
        COUNT(*) FILTER (WHERE status = 'removed_non_response')::text AS total_removed_non_response,
        COUNT(*) FILTER (WHERE is_exempt = false AND dm_delivery_status = 'failed')::text AS total_failed_dms,
        COUNT(*) FILTER (WHERE removal_status = 'failed')::text AS total_failed_removals
      FROM public.membership_campaign_members
      WHERE campaign_id = $1;
      `,
      [campaignId],
    );

    const row = res.rows[0];
    return {
      totalEligible: parseInt(row?.total_eligible ?? '0', 10),
      totalExempt: parseInt(row?.total_exempt ?? '0', 10),
      totalConfirmed: parseInt(row?.total_confirmed ?? '0', 10),
      totalDeclined: parseInt(row?.total_declined ?? '0', 10),
      totalRemovedNonResponse: parseInt(row?.total_removed_non_response ?? '0', 10),
      totalFailedDms: parseInt(row?.total_failed_dms ?? '0', 10),
      totalFailedRemovals: parseInt(row?.total_failed_removals ?? '0', 10),
    };
  }
}
