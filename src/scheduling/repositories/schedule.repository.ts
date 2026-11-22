import { Pool, PoolClient } from 'pg';
import { logger } from '../../shared/logger.js';
import {
  AcademicAuditLogInput,
  AcademicEvent,
  ClearableClassOccurrence,
  CorrectionNoticeOutboxEntry,
  CreateEventInput,
  EnqueueCorrectionNoticeInput,
  EventOccurrence,
  EventType,
  OccurrenceStatus,
  RecurrenceRule,
  UpcomingOccurrenceQuery,
  UpdateEventInput,
  UpdateOccurrenceInput,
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
  async getEventById(
    guildId: string,
    eventId: string,
    client?: PoolClient,
  ): Promise<AcademicEvent | null> {
    const executor = client || this.pool;
    const query = `
      SELECT e.*, s.code as subject_code, s.name as subject_name
      FROM academic_events e
      LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
      WHERE e.guild_id = $1 AND e.id = $2;
    `;
    const res = await executor.query(query, [guildId, eventId]);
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
    client?: PoolClient,
  ): Promise<EventOccurrence | null> {
    const executor = client || this.pool;
    const query = `
      SELECT * FROM event_occurrences
      WHERE guild_id = $1 AND event_id = $2 AND occurrence_date = $3;
    `;
    const res = await executor.query(query, [guildId, eventId, occurrenceDate]);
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
   * Retrieves an occurrence by ID strictly scoped to guild.
   */
  async getOccurrenceById(
    guildId: string,
    occurrenceId: string,
    client?: PoolClient,
  ): Promise<EventOccurrence | null> {
    const executor = client || this.pool;
    const query = `
      SELECT * FROM event_occurrences
      WHERE guild_id = $1 AND id = $2;
    `;
    const res = await executor.query(query, [guildId, occurrenceId]);
    if (res.rowCount === 0 || !res.rows[0]) return null;
    return this.mapOccurrence(res.rows[0]);
  }

  /**
   * Retrieves all occurrences belonging to an event.
   */
  async getOccurrencesByEventId(
    guildId: string,
    eventId: string,
    client?: PoolClient,
  ): Promise<EventOccurrence[]> {
    const executor = client || this.pool;
    const query = `
      SELECT * FROM event_occurrences
      WHERE guild_id = $1 AND event_id = $2
      ORDER BY start_time ASC;
    `;
    const res = await executor.query(query, [guildId, eventId]);
    return res.rows.map((r) => this.mapOccurrence(r));
  }

  /**
   * Updates an academic event series with optional staff override provenance.
   * Sets is_manually_edited only when explicitly requested by an authorized staff action.
   */
  async updateEvent(
    guildId: string,
    eventId: string,
    updates: UpdateEventInput,
    client?: PoolClient,
  ): Promise<AcademicEvent | null> {
    const executor = client || this.pool;
    const setClauses: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [guildId, eventId];

    if (updates.title !== undefined) {
      values.push(updates.title);
      setClauses.push(`title = $${values.length}`);
    }
    if (updates.description !== undefined) {
      values.push(updates.description);
      setClauses.push(`description = $${values.length}`);
    }
    if (updates.event_type !== undefined) {
      values.push(updates.event_type);
      setClauses.push(`event_type = $${values.length}`);
    }
    if (updates.start_time !== undefined) {
      values.push(updates.start_time);
      setClauses.push(`start_time = $${values.length}`);
    }
    if (updates.end_time !== undefined) {
      values.push(updates.end_time);
      setClauses.push(`end_time = $${values.length}`);
    }
    if (updates.location !== undefined || updates.venue !== undefined) {
      const loc = updates.location ?? updates.venue;
      values.push(loc);
      setClauses.push(`location = $${values.length}`);
      values.push(loc);
      setClauses.push(`venue = $${values.length}`);
    }
    if (updates.meet_url !== undefined) {
      values.push(updates.meet_url);
      setClauses.push(`meet_url = $${values.length}`);
    }
    if (updates.lead_time_minutes !== undefined) {
      values.push(updates.lead_time_minutes);
      setClauses.push(`lead_time_minutes = $${values.length}`);
    }
    if (updates.target_role_id !== undefined) {
      values.push(updates.target_role_id);
      setClauses.push(`target_role_id = $${values.length}`);
    }
    if (updates.is_active !== undefined) {
      values.push(updates.is_active);
      setClauses.push(`is_active = $${values.length}`);
      setClauses.push(
        `status = CASE WHEN $${values.length} = TRUE THEN 'active' ELSE 'cancelled' END`,
      );
    }
    // Deliberate staff override provenance
    if (updates.is_manually_edited !== undefined) {
      values.push(updates.is_manually_edited);
      setClauses.push(`is_manually_edited = $${values.length}`);
      if (updates.is_manually_edited) {
        setClauses.push(`manually_edited_at = NOW()`);
        if (updates.manually_edited_by !== undefined) {
          values.push(updates.manually_edited_by);
          setClauses.push(`manually_edited_by = $${values.length}`);
        }
      }
    }

    const query = `
      UPDATE academic_events
      SET ${setClauses.join(', ')}
      WHERE guild_id = $1 AND id = $2
      RETURNING *;
    `;

    const hasSavepoint = Boolean(client) && updates.is_manually_edited !== undefined;
    if (hasSavepoint && client) {
      await client.query('SAVEPOINT update_event_provenance_savepoint');
    }

    try {
      const res = await executor.query(query, values);
      if (hasSavepoint && client) {
        await client.query('RELEASE SAVEPOINT update_event_provenance_savepoint');
      }
      if (res.rowCount === 0 || !res.rows[0]) return null;
      return this.mapEvent(res.rows[0]);
    } catch (err) {
      const isColumnNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42703') ||
          ('message' in err &&
            String((err as { message: string }).message).includes('is_manually_edited')));

      if (isColumnNotFound && updates.is_manually_edited !== undefined) {
        if (hasSavepoint && client) {
          await client.query('ROLLBACK TO SAVEPOINT update_event_provenance_savepoint');
        }
        logger.warn(
          'academic_events.is_manually_edited column does not exist (pre-014 environment). Updating event without manual edit provenance.',
          { guildId, eventId },
        );
        const fallbackUpdates = { ...updates };
        delete fallbackUpdates.is_manually_edited;
        delete fallbackUpdates.manually_edited_at;
        delete fallbackUpdates.manually_edited_by;
        return this.updateEvent(guildId, eventId, fallbackUpdates, client);
      }

      if (hasSavepoint && client) {
        await client.query('ROLLBACK TO SAVEPOINT update_event_provenance_savepoint');
      }
      throw err;
    }
  }

  /**
   * Updates a single event occurrence instance.
   */
  async updateOccurrence(
    guildId: string,
    occurrenceId: string,
    updates: UpdateOccurrenceInput,
    client?: PoolClient,
  ): Promise<EventOccurrence | null> {
    const executor = client || this.pool;
    const setClauses: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [guildId, occurrenceId];

    if (updates.occurrence_date !== undefined) {
      values.push(updates.occurrence_date);
      setClauses.push(`occurrence_date = $${values.length}`);
    }
    if (updates.start_time !== undefined) {
      values.push(updates.start_time);
      setClauses.push(`start_time = $${values.length}`);
    }
    if (updates.end_time !== undefined) {
      values.push(updates.end_time);
      setClauses.push(`end_time = $${values.length}`);
    }
    if (updates.title !== undefined) {
      values.push(updates.title);
      setClauses.push(`title = $${values.length}`);
    }
    if (updates.description !== undefined) {
      values.push(updates.description);
      setClauses.push(`description = $${values.length}`);
    }
    if (updates.location !== undefined || updates.venue !== undefined) {
      const loc = updates.location ?? updates.venue;
      values.push(loc);
      setClauses.push(`location = $${values.length}`);
      values.push(loc);
      setClauses.push(`venue = $${values.length}`);
    }
    if (updates.meet_url !== undefined) {
      values.push(updates.meet_url);
      setClauses.push(`meet_url = $${values.length}`);
    }
    if (updates.status !== undefined) {
      values.push(updates.status);
      setClauses.push(`status = $${values.length}`);
    }
    if (updates.cancellation_reason !== undefined) {
      values.push(updates.cancellation_reason);
      setClauses.push(`cancellation_reason = $${values.length}`);
    }
    if (updates.rescheduled_from_id !== undefined) {
      values.push(updates.rescheduled_from_id);
      setClauses.push(`rescheduled_from_id = $${values.length}`);
    }

    const query = `
      UPDATE event_occurrences
      SET ${setClauses.join(', ')}
      WHERE guild_id = $1 AND id = $2
      RETURNING *;
    `;
    const res = await executor.query(query, values);
    if (res.rowCount === 0 || !res.rows[0]) return null;
    return this.mapOccurrence(res.rows[0]);
  }

  /**
   * Records an audit log entry for staff schedule or announcement mutations.
   * Uses SAVEPOINT when executed within a transaction to isolate missing-table errors (pre-014)
   * without aborting the parent transaction. Unrelated database errors are rethrown.
   */
  async recordAuditLog(log: AcademicAuditLogInput, client?: PoolClient): Promise<void> {
    const executor = client || this.pool;
    const hasSavepoint = Boolean(client);

    if (hasSavepoint && client) {
      await client.query('SAVEPOINT audit_log_savepoint');
    }

    const query = `
      INSERT INTO academic_audit_logs (
        guild_id,
        entity_type,
        entity_id,
        action,
        actor_id,
        changes,
        reason
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7);
    `;

    try {
      await executor.query(query, [
        log.guild_id,
        log.entity_type,
        log.entity_id,
        log.action,
        log.actor_id,
        JSON.stringify(log.changes),
        log.reason ?? null,
      ]);
      if (hasSavepoint && client) {
        await client.query('RELEASE SAVEPOINT audit_log_savepoint');
      }
    } catch (err) {
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "academic_audit_logs" does not exist',
            )));

      if (isRelationNotFound) {
        if (hasSavepoint && client) {
          await client.query('ROLLBACK TO SAVEPOINT audit_log_savepoint');
        }
        logger.warn(
          'academic_audit_logs table does not exist (pre-014 environment). Audit log record skipped.',
          {
            guildId: log.guild_id,
            entityId: log.entity_id,
            action: log.action,
          },
        );
        return;
      }

      // Any other error (connection error, constraint violation, syntax error, etc.) must rethrow!
      if (hasSavepoint && client) {
        await client.query('ROLLBACK TO SAVEPOINT audit_log_savepoint');
      }
      throw err;
    }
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
      is_manually_edited: Boolean(row.is_manually_edited),
      manually_edited_at: row.manually_edited_at
        ? new Date(row.manually_edited_at as string | Date)
        : null,
      manually_edited_by: row.manually_edited_by ? String(row.manually_edited_by) : null,
      created_by: String(row.created_by ?? row.creator_id),
      created_at: new Date(row.created_at as string | Date),
      updated_at: new Date(row.updated_at as string | Date),
    };
  }

  /**
   * Enqueues a schedule correction notice to the durable outbox table within a database transaction.
   * Uses SAVEPOINT when executed within a transaction to isolate missing-table errors (pre-014)
   * without aborting the parent transaction. Unrelated database errors are rethrown.
   */
  async enqueueCorrectionNotice(
    notice: EnqueueCorrectionNoticeInput,
    client?: PoolClient,
  ): Promise<CorrectionNoticeOutboxEntry | null> {
    const executor = client || this.pool;
    const hasSavepoint = Boolean(client);

    if (hasSavepoint && client) {
      await client.query('SAVEPOINT outbox_enqueue_savepoint');
    }

    const query = `
      INSERT INTO schedule_correction_outbox (
        guild_id,
        event_id,
        occurrence_id,
        action,
        target_channel_id,
        target_role_id,
        notice_title,
        notice_content,
        embed_data,
        status,
        attempts,
        max_attempts
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', 0, 5)
      RETURNING *;
    `;

    try {
      const res = await executor.query(query, [
        notice.guild_id,
        notice.event_id,
        notice.occurrence_id,
        notice.action,
        notice.target_channel_id,
        notice.target_role_id ?? null,
        notice.notice_title,
        notice.notice_content,
        JSON.stringify(notice.embed_data),
      ]);
      if (hasSavepoint && client) {
        await client.query('RELEASE SAVEPOINT outbox_enqueue_savepoint');
      }
      return this.mapCorrectionNotice(res.rows[0]);
    } catch (err) {
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "schedule_correction_outbox" does not exist',
            )));

      if (isRelationNotFound) {
        if (hasSavepoint && client) {
          await client.query('ROLLBACK TO SAVEPOINT outbox_enqueue_savepoint');
        }
        logger.warn(
          'schedule_correction_outbox table does not exist (pre-014 environment). Skipping durable outbox queuing.',
          {
            guildId: notice.guild_id,
            eventId: notice.event_id,
            occurrenceId: notice.occurrence_id,
          },
        );
        return null;
      }

      if (hasSavepoint && client) {
        await client.query('ROLLBACK TO SAVEPOINT outbox_enqueue_savepoint');
      }
      throw err;
    }
  }

  /**
   * Claims pending correction notices for processing using FOR UPDATE SKIP LOCKED.
   */
  async claimPendingCorrectionNotices(
    workerId: string,
    limit: number = 10,
    leaseSeconds: number = 300,
  ): Promise<CorrectionNoticeOutboxEntry[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const selectSql = `
        SELECT *
        FROM schedule_correction_outbox
        WHERE (
          status = 'pending'
          OR (status = 'processing' AND lease_expires_at < NOW())
        )
        AND attempts < max_attempts
        ORDER BY created_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED;
      `;

      const res = await client.query(selectSql, [limit]);
      if (res.rowCount === 0) {
        await client.query('COMMIT');
        return [];
      }

      const ids = res.rows.map((r: { id: string | number }) => r.id);
      await client.query(
        `
        UPDATE schedule_correction_outbox
        SET status = 'processing',
            locked_by = $1,
            locked_at = NOW(),
            lease_expires_at = NOW() + ($2 || ' seconds')::INTERVAL,
            attempts = attempts + 1,
            updated_at = NOW()
        WHERE id = ANY($3::bigint[]);
        `,
        [workerId, leaseSeconds, ids],
      );

      await client.query('COMMIT');
      return res.rows.map((row: Record<string, unknown>) => this.mapCorrectionNotice(row));
    } catch (err) {
      await client.query('ROLLBACK');
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "schedule_correction_outbox" does not exist',
            )));
      if (isRelationNotFound) {
        return [];
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Atomically claims a specific correction notice for immediate dispatch using FOR UPDATE SKIP LOCKED.
   * Prevents concurrent dispatch with background outbox workers.
   */
  async claimCorrectionNoticeById(
    id: string,
    workerId: string = 'immediate-dispatch',
    leaseSeconds: number = 300,
  ): Promise<CorrectionNoticeOutboxEntry | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const selectSql = `
        SELECT *
        FROM schedule_correction_outbox
        WHERE id = $1
          AND (
            status = 'pending'
            OR (status = 'processing' AND lease_expires_at < NOW())
          )
          AND attempts < max_attempts
        FOR UPDATE SKIP LOCKED;
      `;

      const res = await client.query(selectSql, [id]);
      if (res.rowCount === 0 || !res.rows[0]) {
        await client.query('COMMIT');
        return null;
      }

      await client.query(
        `
        UPDATE schedule_correction_outbox
        SET status = 'processing',
            locked_by = $1,
            locked_at = NOW(),
            lease_expires_at = NOW() + ($2 || ' seconds')::INTERVAL,
            attempts = attempts + 1,
            updated_at = NOW()
        WHERE id = $3;
        `,
        [workerId, leaseSeconds, id],
      );

      await client.query('COMMIT');
      return this.mapCorrectionNotice(res.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "schedule_correction_outbox" does not exist',
            )));
      if (isRelationNotFound) {
        return null;
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Marks a correction notice as successfully sent in Discord.
   */
  async markCorrectionNoticeSent(id: string, discordMessageId: string): Promise<void> {
    try {
      await this.pool.query(
        `
        UPDATE schedule_correction_outbox
        SET status = 'sent',
            discord_message_id = $2,
            locked_by = NULL,
            locked_at = NULL,
            lease_expires_at = NULL,
            updated_at = NOW()
        WHERE id = $1;
        `,
        [id, discordMessageId],
      );
    } catch (err) {
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "schedule_correction_outbox" does not exist',
            )));
      if (!isRelationNotFound) {
        throw err;
      }
    }
  }

  /**
   * Marks a correction notice attempt as failed. If terminal or max attempts reached, status becomes 'failed'.
   */
  async markCorrectionNoticeFailed(
    id: string,
    errorMessage: string,
    isTerminal = false,
  ): Promise<void> {
    try {
      await this.pool.query(
        `
        UPDATE schedule_correction_outbox
        SET status = CASE WHEN $2 = TRUE OR attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
            error_message = $3,
            locked_by = NULL,
            locked_at = NULL,
            lease_expires_at = NULL,
            updated_at = NOW()
        WHERE id = $1;
        `,
        [id, isTerminal, errorMessage],
      );
    } catch (err) {
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "schedule_correction_outbox" does not exist',
            )));
      if (!isRelationNotFound) {
        throw err;
      }
    }
  }

  /**
   * Retrieves an outbox notice entry by ID.
   */
  async getCorrectionNoticeById(id: string): Promise<CorrectionNoticeOutboxEntry | null> {
    try {
      const res = await this.pool.query(
        `
        SELECT *
        FROM schedule_correction_outbox
        WHERE id = $1;
        `,
        [id],
      );
      if (res.rowCount === 0 || !res.rows[0]) return null;
      return this.mapCorrectionNotice(res.rows[0]);
    } catch (err) {
      const isRelationNotFound =
        typeof err === 'object' &&
        err !== null &&
        (('code' in err && (err as { code: string }).code === '42P01') ||
          ('message' in err &&
            String((err as { message: string }).message).includes(
              'relation "schedule_correction_outbox" does not exist',
            )));
      if (isRelationNotFound) return null;
      throw err;
    }
  }

  private mapCorrectionNotice(row: Record<string, unknown>): CorrectionNoticeOutboxEntry {
    return {
      id: String(row.id),
      guild_id: String(row.guild_id),
      event_id: String(row.event_id),
      occurrence_id: String(row.occurrence_id),
      action: row.action as 'rescheduled' | 'cancelled',
      target_channel_id: String(row.target_channel_id),
      target_role_id: row.target_role_id ? String(row.target_role_id) : null,
      notice_title: String(row.notice_title),
      notice_content: String(row.notice_content),
      embed_data:
        typeof row.embed_data === 'string'
          ? (JSON.parse(row.embed_data) as Record<string, unknown>)
          : (row.embed_data as Record<string, unknown>),
      status: row.status as 'pending' | 'processing' | 'sent' | 'failed',
      attempts: Number(row.attempts ?? 0),
      max_attempts: Number(row.max_attempts ?? 5),
      discord_message_id: row.discord_message_id ? String(row.discord_message_id) : null,
      error_message: row.error_message ? String(row.error_message) : null,
      locked_at: row.locked_at ? new Date(row.locked_at as string | Date) : null,
      locked_by: row.locked_by ? String(row.locked_by) : null,
      lease_expires_at: row.lease_expires_at
        ? new Date(row.lease_expires_at as string | Date)
        : null,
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

  /**
   * Retrieves clearable upcoming class occurrences in a given date range.
   * Only targets classes (lecture, tutorial, practical).
   * Strictly excludes completed historical classes (status = 'completed')
   * and non-class academic events (quizzes, exams, deadlines).
   */
  async getClearableClasses(
    guildId: string,
    fromDate: Date,
    toDate?: Date,
    subjectCode?: string,
    client?: PoolClient,
  ): Promise<ClearableClassOccurrence[]> {
    const executor = client || this.pool;
    let sql = `
      SELECT 
        o.id AS occurrence_id,
        o.event_id,
        o.occurrence_date,
        o.start_time,
        o.end_time,
        COALESCE(o.title, e.title) AS title,
        e.event_type,
        e.is_recurring,
        s.code AS subject_code,
        s.name AS subject_name
      FROM event_occurrences o
      JOIN academic_events e ON e.id = o.event_id AND e.guild_id = o.guild_id
      LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
      WHERE o.guild_id = $1
        AND e.is_active = TRUE
        AND o.status != 'cancelled'
        AND o.status != 'completed'
        AND e.event_type IN ('lecture', 'tutorial', 'practical')
        AND o.start_time >= $2
    `;
    const params: unknown[] = [guildId, fromDate];

    if (toDate) {
      params.push(toDate);
      sql += ` AND o.start_time <= $${params.length}`;
    }

    if (subjectCode) {
      params.push(subjectCode.toUpperCase());
      sql += ` AND UPPER(s.code) = $${params.length}`;
    }

    sql += ` ORDER BY o.start_time ASC;`;

    const res = await executor.query(sql, params);
    return res.rows.map((row) => ({
      occurrenceId: String(row.occurrence_id),
      eventId: String(row.event_id),
      occurrenceDate:
        typeof row.occurrence_date === 'string'
          ? row.occurrence_date
          : row.occurrence_date instanceof Date
            ? row.occurrence_date.toISOString().split('T')[0]!
            : String(row.occurrence_date),
      startTime: new Date(row.start_time as string | Date),
      endTime: new Date(row.end_time as string | Date),
      title: String(row.title),
      eventType: row.event_type as EventType,
      subjectCode: row.subject_code ? String(row.subject_code) : null,
      subjectName: row.subject_name ? String(row.subject_name) : null,
      isRecurring: Boolean(row.is_recurring),
    }));
  }

  /**
   * Deletes class occurrences and cleans up non-recurring parent academic_events
   * that have no remaining occurrences.
   */
  async bulkDeleteOccurrencesAndEvents(
    guildId: string,
    occurrenceIds: string[],
    eventIds: string[],
    client?: PoolClient,
  ): Promise<{ deletedOccurrences: number; deletedEvents: number }> {
    if (occurrenceIds.length === 0) {
      return { deletedOccurrences: 0, deletedEvents: 0 };
    }
    const executor = client || this.pool;

    // 1. Delete occurrences
    const occRes = await executor.query(
      `DELETE FROM event_occurrences
       WHERE guild_id = $1 AND id = ANY($2::uuid[])
       RETURNING id;`,
      [guildId, occurrenceIds],
    );
    const deletedOccurrences = occRes.rowCount ?? 0;

    // 2. Delete one-off academic_events that have no remaining occurrences
    let deletedEvents = 0;
    if (eventIds.length > 0) {
      const evRes = await executor.query(
        `DELETE FROM academic_events
         WHERE guild_id = $1
           AND id = ANY($2::uuid[])
           AND is_recurring = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM event_occurrences WHERE event_id = academic_events.id
           )
         RETURNING id;`,
        [guildId, eventIds],
      );
      deletedEvents = evRes.rowCount ?? 0;
    }

    return { deletedOccurrences, deletedEvents };
  }
}
