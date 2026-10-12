import { Pool, PoolClient } from 'pg';
import {
  AcademicEvent,
  CreateEventInput,
  EventOccurrence,
  EventType,
  OccurrenceStatus,
  RecurrenceRule,
  UpcomingOccurrenceQuery,
} from '../types.js';

export class ScheduleRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Creates a new academic event (series or one-off) within a transaction or standalone.
   */
  async createEvent(input: CreateEventInput, client?: PoolClient): Promise<AcademicEvent> {
    const executor = client || this.pool;
    const leadTimeArray = input.lead_time_minutes || [1440, 60];

    const query = `
      INSERT INTO academic_events (
        guild_id,
        subject_id,
        title,
        description,
        event_type,
        is_recurring,
        recurrence_rule,
        start_time,
        end_time,
        location,
        meet_url,
        lead_time_minutes,
        target_role_id,
        creator_id,
        created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
      RETURNING *;
    `;

    const values = [
      input.guild_id,
      input.subject_id ?? null,
      input.title,
      input.description ?? null,
      input.event_type,
      input.is_recurring,
      input.recurrence_rule ? JSON.stringify(input.recurrence_rule) : null,
      input.start_time,
      input.end_time,
      input.location ?? null,
      input.meet_url ?? null,
      leadTimeArray,
      input.target_role_id ?? null,
      input.created_by,
    ];

    const res = await executor.query(query, values);
    return this.mapEvent(res.rows[0]);
  }

  /**
   * Retrieves an event by ID strictly scoped to guild.
   */
  async getEventById(guildId: string, eventId: string): Promise<AcademicEvent | null> {
    const query = `
      SELECT e.*, s.code as subject_code, s.name as subject_name
      FROM academic_events e
      LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
      WHERE e.guild_id = $1 AND e.id = $2;
    `;
    const res = await this.pool.query(query, [guildId, eventId]);
    if (res.rowCount === 0) return null;
    return this.mapEvent(res.rows[0]);
  }

  /**
   * Gets all active events for a guild (optionally filtered by subject or type).
   */
  async getActiveEvents(guildId: string, eventType?: string): Promise<AcademicEvent[]> {
    let query = `
      SELECT e.*, s.code as subject_code, s.name as subject_name
      FROM academic_events e
      LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
      WHERE e.guild_id = $1 AND e.is_active = TRUE
    `;
    const params: unknown[] = [guildId];

    if (eventType) {
      params.push(eventType);
      query += ` AND e.event_type = $${params.length}`;
    }

    query += ` ORDER BY e.start_time ASC;`;
    const res = await this.pool.query(query, params);
    return res.rows.map((r) => this.mapEvent(r));
  }

  /**
   * Retrieves distinct guild IDs that have at least one active academic event.
   * Used for periodic rolling-window projection across active guilds.
   */
  async getDistinctGuildIdsWithActiveEvents(): Promise<string[]> {
    const query = `
      SELECT DISTINCT guild_id
      FROM academic_events
      WHERE is_active = TRUE;
    `;
    const res = await this.pool.query<{ guild_id: string }>(query);
    return res.rows.map((r) => r.guild_id);
  }

  /**
   * Cancels/deactivates an entire series or event.
   */
  async cancelEventSeries(guildId: string, eventId: string, client?: PoolClient): Promise<boolean> {
    const executor = client || this.pool;
    const res = await executor.query(
      `
      UPDATE academic_events
      SET is_active = FALSE, updated_at = NOW()
      WHERE guild_id = $1 AND id = $2;
      `,
      [guildId, eventId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Materializes an occurrence in event_occurrences table if it does not already exist.
   * If it already exists, returns existing row.
   * Ensures title and venue are populated from occurrence or derived from parent event.
   */
  async createOccurrenceIfNotExists(
    occurrence: {
      event_id: string;
      guild_id: string;
      occurrence_date: string;
      start_time: Date;
      end_time: Date;
      title?: string | null;
      description?: string | null;
      location?: string | null;
      venue?: string | null;
      meet_url?: string | null;
    },
    client?: PoolClient,
  ): Promise<EventOccurrence> {
    const executor = client || this.pool;
    const query = `
      INSERT INTO event_occurrences (
        event_id,
        guild_id,
        occurrence_date,
        start_time,
        end_time,
        title,
        description,
        venue,
        location,
        meet_url,
        status
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        COALESCE($6, (SELECT title FROM academic_events WHERE id = $1)),
        $7,
        COALESCE($8, $9),
        COALESCE($9, $8),
        $10,
        'scheduled'
      )
      ON CONFLICT (event_id, occurrence_date)
      DO UPDATE SET
        -- keep status unchanged if already rescheduled or cancelled
        updated_at = NOW()
      RETURNING *;
    `;
    const values = [
      occurrence.event_id,
      occurrence.guild_id,
      occurrence.occurrence_date,
      occurrence.start_time,
      occurrence.end_time,
      occurrence.title ?? null,
      occurrence.description ?? null,
      occurrence.venue ?? occurrence.location ?? null,
      occurrence.location ?? occurrence.venue ?? null,
      occurrence.meet_url ?? null,
    ];
    const res = await executor.query(query, values);
    return this.mapOccurrence(res.rows[0]);
  }

  /**
   * Finds occurrences by event ID and date.
   */
  async getOccurrenceByEventAndDate(
    guildId: string,
    eventId: string,
    occurrenceDate: string,
  ): Promise<EventOccurrence | null> {
    const query = `
      SELECT * FROM event_occurrences
      WHERE guild_id = $1 AND event_id = $2 AND occurrence_date = $3;
    `;
    const res = await this.pool.query(query, [guildId, eventId, occurrenceDate]);
    if (res.rowCount === 0) return null;
    return this.mapOccurrence(res.rows[0]);
  }

  /**
   * Updates an occurrence status (e.g. cancel single occurrence).
   */
  async updateOccurrenceStatus(
    guildId: string,
    occurrenceId: string,
    status: OccurrenceStatus,
    reason?: string | null,
    client?: PoolClient,
  ): Promise<EventOccurrence | null> {
    const executor = client || this.pool;
    const query = `
      UPDATE event_occurrences
      SET status = $1, cancellation_reason = $2, updated_at = NOW()
      WHERE guild_id = $3 AND id = $4
      RETURNING *;
    `;
    const res = await executor.query(query, [status, reason ?? null, guildId, occurrenceId]);
    if (res.rowCount === 0) return null;
    return this.mapOccurrence(res.rows[0]);
  }

  /**
   * Queries upcoming occurrences joined with event and subject details.
   */
  async queryUpcomingOccurrences(query: UpcomingOccurrenceQuery): Promise<
    Array<{
      occurrence: EventOccurrence;
      event: AcademicEvent;
      subjectCode: string | null;
      subjectName: string | null;
    }>
  > {
    let sql = `
      SELECT 
        o.*,
        e.title as e_title,
        e.description as e_description,
        e.event_type as e_event_type,
        e.is_recurring as e_is_recurring,
        e.recurrence_rule as e_recurrence_rule,
        e.start_time as e_start_time,
        e.end_time as e_end_time,
        e.location as e_location,
        e.meet_url as e_meet_url,
        e.lead_time_minutes as e_lead_time_minutes,
        e.target_role_id as e_target_role_id,
        e.is_active as e_is_active,
        e.created_by as e_created_by,
        s.code as subject_code,
        s.name as subject_name
      FROM event_occurrences o
      JOIN academic_events e ON e.id = o.event_id AND e.guild_id = o.guild_id
      LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
      WHERE o.guild_id = $1
        AND e.is_active = TRUE
        AND o.status != 'cancelled'
    `;
    const params: unknown[] = [query.guild_id];

    if (query.from) {
      params.push(query.from);
      sql += ` AND o.end_time >= $${params.length}`;
    } else {
      params.push(new Date());
      sql += ` AND o.end_time >= $${params.length}`;
    }

    if (query.to) {
      params.push(query.to);
      sql += ` AND o.start_time <= $${params.length}`;
    }

    if (query.eventType) {
      params.push(query.eventType);
      sql += ` AND e.event_type = $${params.length}`;
    }

    if (query.subjectCode) {
      params.push(query.subjectCode.toUpperCase());
      sql += ` AND UPPER(s.code) = $${params.length}`;
    }

    sql += ` ORDER BY o.start_time ASC`;

    if (query.limit) {
      params.push(query.limit);
      sql += ` LIMIT $${params.length}`;
    } else {
      sql += ` LIMIT 25`;
    }

    const res = await this.pool.query(sql, params);
    return res.rows.map((row) => ({
      occurrence: this.mapOccurrence(row),
      event: {
        id: row.event_id,
        guild_id: row.guild_id,
        subject_id: row.subject_id ?? null,
        title: row.e_title,
        description: row.e_description,
        event_type: row.e_event_type,
        is_recurring: row.e_is_recurring,
        recurrence_rule: row.e_recurrence_rule,
        start_time: new Date(row.e_start_time),
        end_time: new Date(row.e_end_time),
        location: row.e_location,
        meet_url: row.e_meet_url,
        lead_time_minutes: row.e_lead_time_minutes,
        target_role_id: row.e_target_role_id ? String(row.e_target_role_id) : null,
        is_active: row.e_is_active,
        created_by: row.e_created_by,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
      },
      subjectCode: row.subject_code ?? null,
      subjectName: row.subject_name ?? null,
    }));
  }

  private mapEvent(row: Record<string, unknown>): AcademicEvent {
    return {
      id: String(row.id),
      guild_id: String(row.guild_id),
      subject_id: row.subject_id ? String(row.subject_id) : null,
      subject_code: row.subject_code ? String(row.subject_code) : null,
      subject_name: row.subject_name ? String(row.subject_name) : null,
      title: String(row.title),
      description: row.description ? String(row.description) : null,
      event_type: row.event_type as EventType,
      is_recurring: Boolean(row.is_recurring),
      recurrence_rule: row.recurrence_rule
        ? typeof row.recurrence_rule === 'string'
          ? (JSON.parse(row.recurrence_rule) as RecurrenceRule)
          : (row.recurrence_rule as unknown as RecurrenceRule)
        : null,
      start_time: new Date(row.start_time as string | Date),
      end_time: new Date(row.end_time as string | Date),
      location: row.location ? String(row.location) : null,
      meet_url: row.meet_url ? String(row.meet_url) : null,
      lead_time_minutes: (row.lead_time_minutes as number[]) || [1440, 60],
      target_role_id: row.target_role_id ? String(row.target_role_id) : null,
      is_active: Boolean(row.is_active),
      created_by: String(row.created_by ?? row.creator_id),
      created_at: new Date(row.created_at as string | Date),
      updated_at: new Date(row.updated_at as string | Date),
    };
  }

  private mapOccurrence(row: Record<string, unknown>): EventOccurrence {
    return {
      id: String(row.id),
      event_id: String(row.event_id),
      guild_id: String(row.guild_id),
      occurrence_date: String(row.occurrence_date),
      start_time: new Date(row.start_time as string | Date),
      end_time: new Date(row.end_time as string | Date),
      title: row.title ? String(row.title) : null,
      description: row.description ? String(row.description) : null,
      location: row.location ? String(row.location) : null,
      meet_url: row.meet_url ? String(row.meet_url) : null,
      status: row.status as OccurrenceStatus,
      rescheduled_from_id: row.rescheduled_from_id ? String(row.rescheduled_from_id) : null,
      cancellation_reason: row.cancellation_reason ? String(row.cancellation_reason) : null,
      created_at: new Date(row.created_at as string | Date),
      updated_at: new Date(row.updated_at as string | Date),
    };
  }
}
