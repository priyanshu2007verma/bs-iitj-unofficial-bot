import type { Pool, PoolClient } from 'pg';
import type { CalendarSyncAuditRecord } from '../types.js';
import type { EventOccurrence, EventType } from '../../scheduling/types.js';

export interface ExistingMoodleEventRow {
  id: string;
  guild_id: string;
  subject_id: string | null;
  title: string;
  description: string | null;
  event_type: EventType;
  start_time: Date;
  end_time: Date;
  location: string | null;
  meet_url: string | null;
  lead_time_minutes: number[];
  target_role_id: string | null;
  is_active: boolean;
  is_manually_edited?: boolean;
  manually_edited_at?: Date | null;
  manually_edited_by?: string | null;
  source_type: string;
  source_uid: string;
  source_metadata: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

export interface CreateMoodleEventParams {
  guild_id: string;
  subject_id?: string | null;
  title: string;
  description?: string | null;
  event_type: EventType;
  start_time: Date;
  end_time: Date;
  location?: string | null;
  meet_url?: string | null;
  lead_time_minutes?: number[];
  target_role_id?: string | null;
  source_uid: string;
  source_metadata?: Record<string, unknown> | null;
  creator_id?: string;
  created_by?: string;
}

export interface UpdateMoodleEventParams {
  title?: string;
  description?: string | null;
  event_type?: EventType;
  start_time?: Date;
  end_time?: Date;
  location?: string | null;
  meet_url?: string | null;
  lead_time_minutes?: number[];
  is_active?: boolean;
  source_metadata?: Record<string, unknown> | null;
}

export class CalendarSyncRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Persists a synchronization run audit log into calendar_sync_logs.
   */
  async recordSyncAudit(record: CalendarSyncAuditRecord, client?: PoolClient): Promise<void> {
    const executor = client || this.pool;
    const query = `
      INSERT INTO calendar_sync_logs (
        guild_id, source_type, sync_mode, is_full_snapshot,
        started_at, completed_at, events_parsed, events_created,
        events_updated, events_unchanged, events_cancelled, events_rejected,
        status, error_message, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15);
    `;
    const params = [
      record.guild_id,
      record.source_type,
      record.sync_mode,
      record.is_full_snapshot,
      record.started_at,
      record.completed_at,
      record.events_parsed,
      record.events_created,
      record.events_updated,
      record.events_unchanged,
      record.events_cancelled,
      record.events_rejected,
      record.status,
      record.error_message ?? null,
      record.metadata ? JSON.stringify(record.metadata) : null,
    ];
    await executor.query(query, params);
  }

  /**
   * Finds an existing Moodle-sourced academic event by guild and source_uid.
   */
  async findMoodleEventBySourceUid(
    guildId: string,
    sourceUid: string,
    client?: PoolClient,
  ): Promise<ExistingMoodleEventRow | null> {
    const executor = client || this.pool;
    const query = `
      SELECT *
      FROM academic_events
      WHERE guild_id = $1 AND source_uid = $2;
    `;
    const res = await executor.query(query, [guildId, sourceUid]);
    if (!res.rows || res.rows.length === 0 || !res.rows[0]) return null;
    return res.rows[0] as ExistingMoodleEventRow;
  }

  /**
   * Creates a new Moodle-sourced parent event template.
   */
  async createMoodleEvent(
    params: CreateMoodleEventParams,
    client?: PoolClient,
  ): Promise<ExistingMoodleEventRow> {
    const executor = client || this.pool;
    const creatorId = params.creator_id || params.created_by || 'moodle-calendar-sync';
    const query = `
      INSERT INTO academic_events (
        guild_id, subject_id, title, description, event_type,
        start_time, end_time, location, meet_url, lead_time_minutes,
        target_role_id, is_active, is_recurring, creator_id, created_by,
        source_type, source_uid, source_metadata
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10,
        $11, TRUE, FALSE, $12, $12,
        'moodle', $13, $14
      )
      RETURNING *;
    `;
    const values = [
      params.guild_id,
      params.subject_id ?? null,
      params.title,
      params.description ?? null,
      params.event_type,
      params.start_time,
      params.end_time,
      params.location ?? null,
      params.meet_url ?? null,
      params.lead_time_minutes ?? [1440, 60],
      params.target_role_id ?? null,
      creatorId,
      params.source_uid,
      params.source_metadata ? JSON.stringify(params.source_metadata) : null,
    ];

    const res = await executor.query(query, values);
    return res.rows[0] as ExistingMoodleEventRow;
  }

  /**
   * Updates an existing Moodle-sourced event template.
   */
  async updateMoodleEvent(
    eventId: string,
    params: UpdateMoodleEventParams,
    client?: PoolClient,
  ): Promise<void> {
    const executor = client || this.pool;
    const setClauses: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [eventId];

    if (params.title !== undefined) {
      values.push(params.title);
      setClauses.push(`title = $${values.length}`);
    }
    if (params.description !== undefined) {
      values.push(params.description);
      setClauses.push(`description = $${values.length}`);
    }
    if (params.event_type !== undefined) {
      values.push(params.event_type);
      setClauses.push(`event_type = $${values.length}`);
    }
    if (params.start_time !== undefined) {
      values.push(params.start_time);
      setClauses.push(`start_time = $${values.length}`);
    }
    if (params.end_time !== undefined) {
      values.push(params.end_time);
      setClauses.push(`end_time = $${values.length}`);
    }
    if (params.location !== undefined) {
      values.push(params.location);
      setClauses.push(`location = $${values.length}`);
      setClauses.push(`venue = $${values.length}`);
    }
    if (params.meet_url !== undefined) {
      values.push(params.meet_url);
      setClauses.push(`meet_url = $${values.length}`);
    }
    if (params.lead_time_minutes !== undefined) {
      values.push(params.lead_time_minutes);
      setClauses.push(`lead_time_minutes = $${values.length}`);
    }
    if (params.is_active !== undefined) {
      values.push(params.is_active);
      setClauses.push(`is_active = $${values.length}`);
    }
    if (params.source_metadata !== undefined) {
      values.push(JSON.stringify(params.source_metadata));
      setClauses.push(`source_metadata = $${values.length}`);
    }

    const query = `
      UPDATE academic_events
      SET ${setClauses.join(', ')}
      WHERE id = $1;
    `;
    await executor.query(query, values);
  }

  /**
   * Retrieves all active Moodle source UIDs for a guild.
   * Used for safe full-snapshot reconciliation.
   */
  async getAllActiveMoodleSourceUids(guildId: string, client?: PoolClient): Promise<string[]> {
    const executor = client || this.pool;
    const query = `
      SELECT source_uid
      FROM academic_events
      WHERE guild_id = $1
        AND source_type = 'moodle'
        AND source_uid IS NOT NULL
        AND is_active = TRUE;
    `;
    const res = await executor.query<{ source_uid: string }>(query, [guildId]);
    return res.rows.map((r) => r.source_uid);
  }

  /**
   * Retrieves occurrences for a specific parent event.
   */
  async getOccurrencesForEvent(eventId: string, client?: PoolClient): Promise<EventOccurrence[]> {
    const executor = client || this.pool;
    const query = `
      SELECT *
      FROM event_occurrences
      WHERE event_id = $1
      ORDER BY start_time ASC;
    `;
    const res = await executor.query(query, [eventId]);
    return res.rows as EventOccurrence[];
  }

  /**
   * Updates an occurrence's timing and metadata when rescheduled.
   */
  async updateOccurrenceDetails(
    occurrenceId: string,
    params: {
      start_time: Date;
      end_time: Date;
      occurrence_date: string;
      title?: string | null;
      description?: string | null;
      location?: string | null;
      meet_url?: string | null;
    },
    client?: PoolClient,
  ): Promise<void> {
    const executor = client || this.pool;
    const query = `
      UPDATE event_occurrences
      SET start_time = $1,
          end_time = $2,
          occurrence_date = $3,
          title = COALESCE($4, title),
          description = COALESCE($5, description),
          location = COALESCE($6, location),
          venue = COALESCE($6, venue),
          meet_url = COALESCE($7, meet_url),
          updated_at = NOW()
      WHERE id = $8;
    `;
    await executor.query(query, [
      params.start_time,
      params.end_time,
      params.occurrence_date,
      params.title ?? null,
      params.description ?? null,
      params.location ?? null,
      params.meet_url ?? null,
      occurrenceId,
    ]);
  }

  /**
   * Resolves a subject UUID by subject code (e.g. 'BDA', 'LANA') within a guild.
   */
  async getSubjectIdByCode(guildId: string, code: string, client?: PoolClient): Promise<string | null> {
    const executor = client || this.pool;
    const query = `
      SELECT id
      FROM subjects
      WHERE guild_id = $1 AND UPPER(code) = UPPER($2)
      LIMIT 1;
    `;
    const res = await executor.query<{ id: string }>(query, [guildId, code]);
    return res.rows[0]?.id ?? null;
  }

  /**
   * Resolves subject UUID and optional default_role_id by subject code within a guild.
   * Tolerates pre-014 database schema gracefully.
   */
  async getSubjectDetailsByCode(
    guildId: string,
    code: string,
    client?: PoolClient,
  ): Promise<{ id: string; defaultRoleId: string | null } | null> {
    const executor = client || this.pool;
    const query = `
      SELECT *
      FROM subjects
      WHERE guild_id = $1 AND UPPER(code) = UPPER($2)
      LIMIT 1;
    `;
    const res = await executor.query<{ id: string; default_role_id?: string | null }>(query, [
      guildId,
      code,
    ]);
    if (!res.rows[0]) return null;
    return {
      id: res.rows[0].id,
      defaultRoleId: res.rows[0].default_role_id ? String(res.rows[0].default_role_id) : null,
    };
  }

  /**
   * Finds an active closing event occurrence for a subject matching a normalized title.
   */
  async findClosingEventByNormalizedTitle(
    guildId: string,
    subjectCode: string,
    normalizedTitle: string,
    client?: PoolClient,
  ): Promise<ExistingMoodleEventRow | null> {
    const executor = client || this.pool;
    const query = `
      SELECT e.*
      FROM academic_events e
      JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
      WHERE e.guild_id = $1
        AND UPPER(s.code) = UPPER($2)
        AND e.is_active = TRUE
        AND (
          UPPER(e.title) LIKE '%' || UPPER($3) || '%'
          AND (UPPER(e.title) LIKE '%CLOS%' OR UPPER(e.title) LIKE '%DUE%' OR UPPER(e.title) LIKE '%DEADLINE%')
        )
      ORDER BY e.start_time ASC
      LIMIT 1;
    `;
    const res = await executor.query<ExistingMoodleEventRow>(query, [
      guildId,
      subjectCode,
      normalizedTitle,
    ]);
    return res.rows[0] ?? null;
  }

  /**
   * Fetches recent calendar synchronization audit logs for a guild.
   */
  async getRecentSyncLogs(guildId: string, limit: number = 5): Promise<CalendarSyncAuditRecord[]> {
    const query = `
      SELECT *
      FROM calendar_sync_logs
      WHERE guild_id = $1
      ORDER BY created_at DESC
      LIMIT $2;
    `;
    const res = await this.pool.query(query, [guildId, limit]);
    return res.rows.map((row) => ({
      id: String(row.id),
      guild_id: row.guild_id,
      source_type: row.source_type,
      sync_mode: row.sync_mode,
      is_full_snapshot: row.is_full_snapshot,
      started_at: new Date(row.started_at),
      completed_at: new Date(row.completed_at),
      events_parsed: Number(row.events_parsed),
      events_created: Number(row.events_created),
      events_updated: Number(row.events_updated),
      events_unchanged: Number(row.events_unchanged),
      events_cancelled: Number(row.events_cancelled),
      events_rejected: Number(row.events_rejected),
      status: row.status,
      error_message: row.error_message,
      metadata: row.metadata,
    }));
  }

  /**
   * Retrieves Moodle calendar sync configuration for a guild.
   */
  async getGuildSyncConfig(guildId: string): Promise<{
    moodleCalendarFeedUrl: string | null;
    moodleSyncEnabled: boolean;
    moodleLastSyncAt: Date | null;
  } | null> {
    const query = `
      SELECT moodle_calendar_feed_url, moodle_sync_enabled, moodle_last_sync_at
      FROM guild_config
      WHERE guild_id = $1
      LIMIT 1;
    `;
    const res = await this.pool.query(query, [guildId]);
    if (!res.rows[0]) return null;
    return {
      moodleCalendarFeedUrl: res.rows[0].moodle_calendar_feed_url ?? null,
      moodleSyncEnabled: Boolean(res.rows[0].moodle_sync_enabled),
      moodleLastSyncAt: res.rows[0].moodle_last_sync_at ? new Date(res.rows[0].moodle_last_sync_at) : null,
    };
  }

  /**
   * Updates last sync timestamp for a guild.
   */
  async updateLastSyncAt(guildId: string, client?: PoolClient): Promise<void> {
    const executor = client || this.pool;
    const query = `
      UPDATE guild_config
      SET moodle_last_sync_at = NOW()
      WHERE guild_id = $1;
    `;
    await executor.query(query, [guildId]);
  }

  /**
   * Returns guilds where moodle_sync_enabled is true and moodle_calendar_feed_url is configured.
   */
  async getGuildsWithFeedSyncEnabled(): Promise<
    Array<{ guild_id: string; moodle_calendar_feed_url: string }>
  > {
    const query = `
      SELECT guild_id, moodle_calendar_feed_url
      FROM guild_config
      WHERE moodle_sync_enabled = true
        AND moodle_calendar_feed_url IS NOT NULL
        AND length(trim(moodle_calendar_feed_url)) > 0;
    `;
    const res = await this.pool.query(query);
    return res.rows.map((r) => ({
      guild_id: r.guild_id,
      moodle_calendar_feed_url: r.moodle_calendar_feed_url,
    }));
  }
}
