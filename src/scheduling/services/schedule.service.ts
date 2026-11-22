import { Pool } from 'pg';
import { Client, EmbedBuilder, TextBasedChannel } from 'discord.js';
import { ScheduleRepository } from '../repositories/schedule.repository.js';
import { ReminderRepository } from '../repositories/reminder.repository.js';
import { AnnouncementRepository } from '../../announcements/repositories/announcement.repository.js';
import { GuildConfigRepository } from '../../database/repositories/guild-config.repository.js';
import { projectOccurrences } from '../recurrence.js';
import {
  formatIstDateTime,
  getIstParts,
  isValidDateString,
  parseIstDateTime,
} from '../timezone.js';
import { getPolicyLeadTimes } from '../../calendar/services/calendar-policy.service.js';
import {
  AcademicEvent,
  ClearableClassOccurrence,
  CorrectionNoticeOutboxEntry,
  CreateEventInput,
  EditScheduleInput,
  EditScheduleResult,
  EnqueueCorrectionNoticeInput,
  EventOccurrence,
  RescheduleOccurrenceInput,
  RescheduleOccurrenceResult,
  UpcomingOccurrenceQuery,
} from '../types.js';
import { logger } from '../../shared/logger.js';

export interface BulkClearClassesOptions {
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  subjectCode?: string;
}

export interface BulkClearPreview {
  occurrences: ClearableClassOccurrence[];
  count: number;
  pendingRemindersCount: number;
  fromDate: Date;
  toDate?: Date;
  startDateStr: string;
  endDateStr?: string;
  isDefaultRange: boolean;
}

export interface BulkClearResult {
  deletedOccurrencesCount: number;
  cancelledRemindersCount: number;
  deletedEventsCount: number;
  startDateStr: string;
  endDateStr?: string;
}

export class ScheduleService {
  constructor(
    private readonly pool: Pool,
    private readonly scheduleRepo: ScheduleRepository,
    private readonly reminderRepo: ReminderRepository,
    private readonly announcementRepo?: AnnouncementRepository,
    private readonly guildConfigRepo?: GuildConfigRepository,
    private readonly discordClient?: Client,
  ) {}

  private isProcessingOutbox = false;

  /**
   * Creates an academic event and immediately materializes occurrences and reminder jobs
   * for the next 28 days forward.
   */
  async createEvent(
    input: CreateEventInput,
  ): Promise<{ event: AcademicEvent; occurrencesCount: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const event = await this.scheduleRepo.createEvent(input, client);

      // Materialize occurrences for the next 28 days
      const now = new Date();
      const windowEnd = new Date(now.getTime() + 28 * 24 * 60 * 60 * 1000);
      const candidates = projectOccurrences(event, now, windowEnd);

      let occurrencesCount = 0;
      for (const cand of candidates) {
        const occ = await this.scheduleRepo.createOccurrenceIfNotExists(
          {
            event_id: event.id,
            guild_id: event.guild_id,
            occurrence_date: cand.occurrence_date,
            start_time: cand.start_time,
            end_time: cand.end_time,
            title: event.title,
            description: event.description,
            location: event.location,
            venue: event.location,
            meet_url: event.meet_url,
          },
          client,
        );

        await this.reminderRepo.createReminderJobsForOccurrence(
          {
            guild_id: event.guild_id,
            event_id: event.id,
            occurrence_id: occ.id,
            start_time: cand.start_time,
            lead_time_minutes: event.lead_time_minutes,
          },
          client,
        );
        occurrencesCount++;
      }

      await client.query('COMMIT');
      return { event, occurrencesCount };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Projects and materializes rolling occurrences for all active events in a guild
   * across the forward window (e.g. next 28 days).
   */
  async projectRollingOccurrences(guildId: string, daysAhead: number = 28): Promise<number> {
    const activeEvents = await this.scheduleRepo.getActiveEvents(guildId);
    const now = new Date();
    const windowEnd = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
    let totalGenerated = 0;

    for (const event of activeEvents) {
      const candidates = projectOccurrences(event, now, windowEnd);
      for (const cand of candidates) {
        const occ = await this.scheduleRepo.createOccurrenceIfNotExists({
          event_id: event.id,
          guild_id: event.guild_id,
          occurrence_date: cand.occurrence_date,
          start_time: cand.start_time,
          end_time: cand.end_time,
          title: event.title,
          description: event.description,
          location: event.location,
          venue: event.location,
          meet_url: event.meet_url,
        });

        const createdJobs = await this.reminderRepo.createReminderJobsForOccurrence({
          guild_id: event.guild_id,
          event_id: event.id,
          occurrence_id: occ.id,
          start_time: cand.start_time,
          lead_time_minutes: event.lead_time_minutes,
        });

        if (createdJobs > 0) {
          totalGenerated++;
        }
      }
    }

    return totalGenerated;
  }

  /**
   * Discovers all guilds with active events from the database and projects rolling occurrences
   * forward for each guild.
   */
  async projectAllActiveGuildsRollingOccurrences(daysAhead: number = 28): Promise<{
    guildsProcessed: number;
    totalGenerated: number;
    failedGuilds?: number;
  }> {
    const guildIds = await this.scheduleRepo.getDistinctGuildIdsWithActiveEvents();
    let totalGenerated = 0;
    let successfulGuilds = 0;
    let failedGuilds = 0;

    for (const guildId of guildIds) {
      try {
        const count = await this.projectRollingOccurrences(guildId, daysAhead);
        totalGenerated += count;
        successfulGuilds++;
      } catch (err) {
        failedGuilds++;
        logger.error('Failed to project rolling occurrences for guild', {
          guildId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      guildsProcessed: successfulGuilds,
      totalGenerated,
      failedGuilds,
    };
  }

  /**
   * Atomically reschedules a single occurrence to a new start time (and optional end time).
   * 1. Validates timestamps, guild ownership, and occurrence existence.
   * 2. Atomically updates event_occurrences inside a database transaction.
   * 3. Reconciles and supersedes pending reminder jobs according to approved timing policy.
   * 4. Preserves already completed/delivered reminder jobs.
   * 5. Protects parent event from Moodle sync overwrites (is_manually_edited = true).
   * 6. Records an audit log entry in academic_audit_logs.
   * 7. Attempts to edit the original announcement message (if message reference exists).
   * 8. Publishes an event-specific correction notice to the appropriate channel.
   */
  async rescheduleOccurrence(
    input: RescheduleOccurrenceInput,
  ): Promise<RescheduleOccurrenceResult> {
    if (!input.guildId || !/^\d{17,20}$/.test(input.guildId)) {
      throw new Error(`Invalid guild ID: "${input.guildId}". Must be a valid Discord snowflake.`);
    }

    if (
      !input.occurrenceId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.occurrenceId)
    ) {
      throw new Error(`Invalid occurrence ID: "${input.occurrenceId}". Must be a valid UUID.`);
    }

    if (!(input.newStartTime instanceof Date) || isNaN(input.newStartTime.getTime())) {
      throw new Error('Invalid new start time: must be a valid Date object.');
    }

    const client = await this.pool.connect();
    let updatedOccurrence: EventOccurrence;
    let parentEvent: AcademicEvent;
    let previousOccurrenceStartTime: Date;
    let cancelledPendingRemindersCount = 0;
    let newRemindersCreatedCount = 0;
    let enqueuedNotice: CorrectionNoticeOutboxEntry | null = null;

    try {
      await client.query('BEGIN');

      const existingOccurrence = await this.scheduleRepo.getOccurrenceById(
        input.guildId,
        input.occurrenceId,
        client,
      );
      if (!existingOccurrence) {
        throw new Error(
          `Occurrence with ID "${input.occurrenceId}" was not found in guild "${input.guildId}".`,
        );
      }
      previousOccurrenceStartTime = existingOccurrence.start_time;

      const existingEvent = await this.scheduleRepo.getEventById(
        input.guildId,
        existingOccurrence.event_id,
        client,
      );
      if (!existingEvent) {
        throw new Error(`Parent event with ID "${existingOccurrence.event_id}" was not found.`);
      }

      // Calculate duration and new end time
      const oldDurationMs =
        existingOccurrence.end_time.getTime() - existingOccurrence.start_time.getTime();
      const finalEndTime =
        input.newEndTime && !isNaN(input.newEndTime.getTime())
          ? input.newEndTime
          : new Date(
              input.newStartTime.getTime() + (oldDurationMs > 0 ? oldDurationMs : 60 * 60 * 1000),
            );

      if (finalEndTime.getTime() < input.newStartTime.getTime()) {
        throw new Error('End time cannot precede start time.');
      }

      // Format occurrence_date in Asia/Kolkata
      const newOccurrenceDate = getIstParts(input.newStartTime).dateString;

      // 1. Update occurrence record
      const occUpdate = await this.scheduleRepo.updateOccurrence(
        input.guildId,
        input.occurrenceId,
        {
          start_time: input.newStartTime,
          end_time: finalEndTime,
          occurrence_date: newOccurrenceDate,
          status: 'scheduled',
          rescheduled_from_id: existingOccurrence.id,
        },
        client,
      );

      if (!occUpdate) {
        throw new Error('Failed to update event occurrence record.');
      }
      updatedOccurrence = occUpdate;

      // 2. Mark parent event as manually edited so Moodle sync never overwrites it
      // For recurring series, single occurrence rescheduling does NOT freeze the parent series
      // so that future rolling occurrences continue to materialize and update safely.
      if (!existingEvent.is_recurring) {
        const eventUpdate = await this.scheduleRepo.updateEvent(
          input.guildId,
          existingEvent.id,
          {
            is_manually_edited: true,
            manually_edited_by: input.actorId,
          },
          client,
        );
        parentEvent = eventUpdate || existingEvent;
      } else {
        parentEvent = existingEvent;
      }

      // 3. Reconcile reminder jobs using approved timing policy
      const leadTimes =
        parentEvent.lead_time_minutes && parentEvent.lead_time_minutes.length > 0
          ? parentEvent.lead_time_minutes
          : getPolicyLeadTimes(parentEvent.event_type);

      const reminderRecon = await this.reminderRepo.reconcileRemindersForRescheduledOccurrence(
        {
          guild_id: input.guildId,
          event_id: parentEvent.id,
          occurrence_id: input.occurrenceId,
          start_time: input.newStartTime,
          lead_time_minutes: leadTimes,
        },
        client,
        input.reason ? `Rescheduled: ${input.reason}` : 'Rescheduled by staff',
      );
      cancelledPendingRemindersCount = reminderRecon.cancelledCount;
      newRemindersCreatedCount = reminderRecon.createdOrUpdatedCount;

      // 4. Record audit log
      await this.scheduleRepo.recordAuditLog(
        {
          guild_id: input.guildId,
          entity_type: 'event_occurrence',
          entity_id: input.occurrenceId,
          action: 'reschedule',
          actor_id: input.actorId,
          changes: {
            start_time: {
              old: existingOccurrence.start_time.toISOString(),
              new: input.newStartTime.toISOString(),
            },
            end_time: {
              old: existingOccurrence.end_time.toISOString(),
              new: finalEndTime.toISOString(),
            },
            occurrence_date: {
              old: existingOccurrence.occurrence_date,
              new: newOccurrenceDate,
            },
          },
          reason: input.reason ?? null,
        },
        client,
      );

      // 5. Enqueue durable correction notice within the transaction
      if (input.publishCorrectionNotice !== false && this.guildConfigRepo) {
        const guildConfig = await this.guildConfigRepo.getGuildConfig(input.guildId);
        const isAssessment = ['quiz', 'exam', 'assignment_deadline'].includes(
          parentEvent.event_type,
        );
        const targetChannelId = isAssessment
          ? guildConfig?.testsChannelId || guildConfig?.announcementsChannelId
          : guildConfig?.classesChannelId || guildConfig?.announcementsChannelId;

        if (targetChannelId) {
          const payload = this.buildCorrectionNoticePayload(
            input.guildId,
            parentEvent,
            input.occurrenceId,
            'rescheduled',
            targetChannelId,
            {
              oldStartTime: previousOccurrenceStartTime,
              newStartTime: input.newStartTime,
              newEndTime: updatedOccurrence.end_time,
              reason: input.reason,
            },
          );
          enqueuedNotice = await this.scheduleRepo.enqueueCorrectionNotice(payload, client);
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Post-transaction external side-effects (Discord announcement edit & correction notice)
    let originalAnnouncementEdited = false;
    let originalAnnouncementEditError: string | null = null;
    let correctionNoticeSent = false;
    let correctionNoticeMessageId: string | null = null;

    if (this.discordClient) {
      // 1. Attempt original announcement message edit
      const editResult = await this.tryEditOriginalAnnouncement(
        input.guildId,
        parentEvent,
        'rescheduled',
        {
          newStartTime: input.newStartTime,
          newEndTime: updatedOccurrence.end_time,
          reason: input.reason,
        },
      );
      originalAnnouncementEdited = editResult.success;
      originalAnnouncementEditError = editResult.error ?? null;

      // 2. Publish separate correction notice if requested (defaults to true)
      if (input.publishCorrectionNotice !== false) {
        if (enqueuedNotice) {
          let noticeToDispatch: CorrectionNoticeOutboxEntry | null = enqueuedNotice;
          if (typeof this.scheduleRepo.claimCorrectionNoticeById === 'function') {
            const claimed = await this.scheduleRepo.claimCorrectionNoticeById(
              enqueuedNotice.id,
              'immediate-dispatch',
              300,
            );
            if (claimed) {
              noticeToDispatch = claimed;
            } else {
              // Another worker (e.g. background tick) claimed it concurrently; skip immediate send
              noticeToDispatch = null;
            }
          }

          if (noticeToDispatch) {
            const dispatchRes = await this.dispatchCorrectionNotice(noticeToDispatch);
            correctionNoticeSent = dispatchRes.sent;
            correctionNoticeMessageId = dispatchRes.messageId ?? null;
          }
        } else {
          const noticeResult = await this.sendCorrectionNoticeDirect(
            input.guildId,
            parentEvent,
            updatedOccurrence,
            'rescheduled',
            {
              oldStartTime: previousOccurrenceStartTime,
              newStartTime: input.newStartTime,
              newEndTime: updatedOccurrence.end_time,
              reason: input.reason,
              originalAnnouncementEdited,
              originalAnnouncementEditError,
            },
          );
          correctionNoticeSent = noticeResult.sent;
          correctionNoticeMessageId = noticeResult.messageId ?? null;
        }
      }
    }

    return {
      occurrence: updatedOccurrence,
      event: parentEvent,
      cancelledPendingRemindersCount,
      newRemindersCreatedCount,
      originalAnnouncementEdited,
      originalAnnouncementEditError,
      correctionNoticeSent,
      correctionNoticeMessageId,
    };
  }

  /**
   * Atomically edits academic event or occurrence metadata (title, description, location, meet URL).
   */
  async editSchedule(input: EditScheduleInput): Promise<EditScheduleResult> {
    if (!input.guildId || !/^\d{17,20}$/.test(input.guildId)) {
      throw new Error(`Invalid guild ID: "${input.guildId}". Must be a valid Discord snowflake.`);
    }

    if (
      !input.eventId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.eventId)
    ) {
      throw new Error(`Invalid event ID: "${input.eventId}". Must be a valid UUID.`);
    }

    if (
      input.title !== undefined &&
      (input.title.trim().length === 0 || input.title.length > 200)
    ) {
      throw new Error('Title must be between 1 and 200 characters.');
    }
    if (
      input.description !== undefined &&
      input.description !== null &&
      input.description.length > 2000
    ) {
      throw new Error('Description cannot exceed 2000 characters.');
    }
    if (input.location !== undefined && input.location !== null && input.location.length > 255) {
      throw new Error('Location/Room cannot exceed 255 characters.');
    }

    const client = await this.pool.connect();
    let updatedEvent: AcademicEvent;
    let updatedOccurrence: EventOccurrence | undefined = undefined;

    try {
      await client.query('BEGIN');

      const existingEvent = await this.scheduleRepo.getEventById(
        input.guildId,
        input.eventId,
        client,
      );
      if (!existingEvent) {
        throw new Error(
          `Event with ID "${input.eventId}" was not found in guild "${input.guildId}".`,
        );
      }

      const changes: Record<string, { old: unknown; new: unknown }> = {};

      if (input.occurrenceId) {
        const existingOcc = await this.scheduleRepo.getOccurrenceById(
          input.guildId,
          input.occurrenceId,
          client,
        );
        if (!existingOcc) {
          throw new Error(`Occurrence with ID "${input.occurrenceId}" was not found.`);
        }
        if (existingOcc.event_id !== input.eventId) {
          throw new Error('Occurrence does not belong to the specified event.');
        }

        const occUpdate = await this.scheduleRepo.updateOccurrence(
          input.guildId,
          input.occurrenceId,
          {
            title: input.title ?? undefined,
            description: input.description ?? undefined,
            location: input.location ?? undefined,
            venue: input.location ?? undefined,
            meet_url: input.meetUrl ?? undefined,
          },
          client,
        );
        updatedOccurrence = occUpdate || existingOcc;
        changes['occurrenceId'] = { old: existingOcc.id, new: existingOcc.id };
      }

      // Update parent event and set is_manually_edited = true
      if (input.title !== undefined)
        changes['title'] = { old: existingEvent.title, new: input.title };
      if (input.description !== undefined)
        changes['description'] = { old: existingEvent.description, new: input.description };
      if (input.location !== undefined)
        changes['location'] = { old: existingEvent.location, new: input.location };
      if (input.meetUrl !== undefined)
        changes['meet_url'] = { old: existingEvent.meet_url, new: input.meetUrl };

      const eventUpdate = await this.scheduleRepo.updateEvent(
        input.guildId,
        input.eventId,
        {
          title: input.title,
          description: input.description,
          location: input.location,
          venue: input.location,
          meet_url: input.meetUrl,
          is_manually_edited: true,
          manually_edited_by: input.actorId,
        },
        client,
      );

      if (!eventUpdate) {
        throw new Error('Failed to update academic event record.');
      }
      updatedEvent = eventUpdate;

      // Record audit log
      await this.scheduleRepo.recordAuditLog(
        {
          guild_id: input.guildId,
          entity_type: input.occurrenceId ? 'event_occurrence' : 'academic_event',
          entity_id: input.occurrenceId || input.eventId,
          action: 'edit',
          actor_id: input.actorId,
          changes,
          reason: input.reason ?? null,
        },
        client,
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return {
      event: updatedEvent,
      occurrence: updatedOccurrence,
      auditLogged: true,
      correctionNoticeSent: false,
    };
  }

  /**
   * Cancels a single occurrence or an entire series within a database transaction.
   * If dateStrOrOccurrenceId is provided (either YYYY-MM-DD or UUID), cancels only that occurrence.
   * If omitted, deactivates the entire event series and cancels all future pending reminder jobs.
   */
  async cancelSchedule(
    guildId: string,
    eventId: string,
    dateStrOrOccurrenceId?: string,
    reason?: string,
    actorId?: string,
    publishCorrectionNotice: boolean = true,
  ): Promise<{ cancelledSeries: boolean; cancelledOccurrence: boolean }> {
    let parentEvent: AcademicEvent | null = null;
    let cancelledOccurrenceData: EventOccurrence | null = null;
    let isSingleOccurrence = false;
    let enqueuedCancelNotice: CorrectionNoticeOutboxEntry | null = null;

    const hasConnect = typeof this.pool?.connect === 'function';
    const client = hasConnect ? await this.pool.connect() : undefined;
    try {
      if (client) await client.query('BEGIN');

      parentEvent = await this.scheduleRepo.getEventById(guildId, eventId, client);
      if (!parentEvent) {
        if (client) await client.query('ROLLBACK');
        return { cancelledSeries: false, cancelledOccurrence: false };
      }

      if (dateStrOrOccurrenceId) {
        let occ: EventOccurrence | null = null;
        if (
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            dateStrOrOccurrenceId,
          )
        ) {
          occ = await this.scheduleRepo.getOccurrenceById(guildId, dateStrOrOccurrenceId, client);
        } else {
          occ = await this.scheduleRepo.getOccurrenceByEventAndDate(
            guildId,
            eventId,
            dateStrOrOccurrenceId,
            client,
          );
        }

        if (!occ) {
          if (client) await client.query('ROLLBACK');
          return { cancelledSeries: false, cancelledOccurrence: false };
        }

        isSingleOccurrence = true;
        cancelledOccurrenceData = occ;
        if (client) {
          await this.scheduleRepo.updateOccurrenceStatus(
            guildId,
            occ.id,
            'cancelled',
            reason,
            client,
          );
          await this.reminderRepo.cancelPendingJobsForOccurrence(
            occ.id,
            client,
            reason || 'Event occurrence cancelled',
          );
        } else {
          await this.scheduleRepo.updateOccurrenceStatus(guildId, occ.id, 'cancelled', reason);
          await this.reminderRepo.cancelPendingJobsForOccurrence(occ.id);
        }

        if (actorId) {
          await this.scheduleRepo.recordAuditLog(
            {
              guild_id: guildId,
              entity_type: 'event_occurrence',
              entity_id: occ.id,
              action: 'cancel',
              actor_id: actorId,
              changes: { status: { old: occ.status, new: 'cancelled' } },
              reason: reason ?? null,
            },
            client,
          );
        }

        // Enqueue durable correction notice within the transaction
        if (publishCorrectionNotice && this.guildConfigRepo && parentEvent) {
          const guildConfig = await this.guildConfigRepo.getGuildConfig(guildId);
          const isAssessment = ['quiz', 'exam', 'assignment_deadline'].includes(
            parentEvent.event_type,
          );
          const targetChannelId = isAssessment
            ? guildConfig?.testsChannelId || guildConfig?.announcementsChannelId
            : guildConfig?.classesChannelId || guildConfig?.announcementsChannelId;

          if (targetChannelId) {
            const payload = this.buildCorrectionNoticePayload(
              guildId,
              parentEvent,
              occ.id,
              'cancelled',
              targetChannelId,
              {
                oldStartTime: occ.start_time,
                reason,
              },
            );
            enqueuedCancelNotice = await this.scheduleRepo.enqueueCorrectionNotice(payload, client);
          }
        }
      } else {
        const success = client
          ? await this.scheduleRepo.cancelEventSeries(guildId, eventId, client)
          : await this.scheduleRepo.cancelEventSeries(guildId, eventId);
        if (!success) {
          if (client) await client.query('ROLLBACK');
          return { cancelledSeries: false, cancelledOccurrence: false };
        }

        // Reconcile and cancel pending reminder jobs for the entire series
        if (client) {
          await this.reminderRepo.cancelPendingJobsForEvent(eventId, client);
        } else {
          await this.reminderRepo.cancelPendingJobsForEvent(eventId);
        }

        if (actorId) {
          await this.scheduleRepo.recordAuditLog(
            {
              guild_id: guildId,
              entity_type: 'academic_event',
              entity_id: eventId,
              action: 'cancel',
              actor_id: actorId,
              changes: { is_active: { old: true, new: false } },
              reason: reason ?? null,
            },
            client,
          );
        }
      }

      if (client) await client.query('COMMIT');
    } catch (err) {
      if (client) await client.query('ROLLBACK');
      throw err;
    } finally {
      if (client) client.release();
    }

    // Publish cancellation notices if discord client available (outside transaction)
    if (this.discordClient && publishCorrectionNotice && parentEvent) {
      if (isSingleOccurrence && cancelledOccurrenceData) {
        await this.tryEditOriginalAnnouncement(guildId, parentEvent, 'cancelled', {
          reason,
        });
        if (enqueuedCancelNotice) {
          let noticeToDispatch: CorrectionNoticeOutboxEntry | null = enqueuedCancelNotice;
          if (typeof this.scheduleRepo.claimCorrectionNoticeById === 'function') {
            const claimed = await this.scheduleRepo.claimCorrectionNoticeById(
              enqueuedCancelNotice.id,
              'immediate-dispatch',
              300,
            );
            if (claimed) {
              noticeToDispatch = claimed;
            } else {
              noticeToDispatch = null;
            }
          }

          if (noticeToDispatch) {
            await this.dispatchCorrectionNotice(noticeToDispatch);
          }
        } else {
          await this.sendCorrectionNoticeDirect(
            guildId,
            parentEvent,
            cancelledOccurrenceData,
            'cancelled',
            {
              oldStartTime: cancelledOccurrenceData.start_time,
              reason,
            },
          );
        }
      } else if (!isSingleOccurrence) {
        await this.tryEditOriginalAnnouncement(guildId, parentEvent, 'cancelled', {
          reason,
        });
      }
    }

    return {
      cancelledSeries: !isSingleOccurrence,
      cancelledOccurrence: isSingleOccurrence,
    };
  }

  /**
   * Retrieves upcoming schedule occurrences with subject and event context.
   */
  async getUpcomingOccurrences(query: UpcomingOccurrenceQuery) {
    return this.scheduleRepo.queryUpcomingOccurrences(query);
  }

  /**
   * Attempts to edit the original announcement message in Discord if stored reference exists.
   */
  private async tryEditOriginalAnnouncement(
    guildId: string,
    event: AcademicEvent,
    action: 'rescheduled' | 'cancelled',
    details: {
      newStartTime?: Date;
      newEndTime?: Date;
      reason?: string | null;
    },
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.discordClient || !this.announcementRepo) {
      return { success: false, error: 'Discord client or Announcement repository unconfigured' };
    }

    try {
      const meta = event.source_metadata as Record<string, unknown> | null;
      const annId = (meta?.['openingAnnouncementId'] || meta?.['announcementId']) as
        string | undefined;
      if (!annId) {
        return { success: false, error: 'No original announcement ID stored for event' };
      }

      if (event.is_recurring && action === 'rescheduled') {
        return {
          success: false,
          error:
            'Skipped editing series-wide announcement for single recurring occurrence reschedule',
        };
      }

      const ann = await this.announcementRepo.getById(guildId, annId);
      if (!ann || !ann.channelMessageId || !ann.targetChannelId) {
        return {
          success: false,
          error: 'Original announcement channel or message reference unavailable',
        };
      }

      const channel = await this.discordClient.channels
        .fetch(ann.targetChannelId)
        .catch(() => null);
      if (!channel || !channel.isTextBased()) {
        return {
          success: false,
          error: `Channel ${ann.targetChannelId} not found or not text-based`,
        };
      }

      const textChannel = channel as TextBasedChannel & {
        messages: {
          fetch: (
            id: string,
          ) => Promise<{ embeds?: unknown[]; edit: (opts: unknown) => Promise<unknown> }>;
        };
      };

      const msg = await textChannel.messages.fetch(ann.channelMessageId).catch(() => null);
      if (!msg) {
        return {
          success: false,
          error: `Original message ${ann.channelMessageId} not found in Discord`,
        };
      }

      const existingEmbedData = msg.embeds?.[0] as import('discord.js').APIEmbed | undefined;
      const updatedEmbed = existingEmbedData
        ? EmbedBuilder.from(existingEmbedData)
        : new EmbedBuilder();

      if (action === 'rescheduled') {
        updatedEmbed.setTitle(`[RESCHEDULED] ${ann.title}`);
        updatedEmbed.setColor(0xe67e22); // Orange
        updatedEmbed.setFooter({
          text: `Original announcement updated • Rescheduled to ${details.newStartTime ? formatIstDateTime(details.newStartTime) : 'revised time'}`,
        });
      } else if (action === 'cancelled') {
        updatedEmbed.setTitle(`[CANCELLED] ${ann.title}`);
        updatedEmbed.setColor(0xed4245); // Red
        updatedEmbed.setFooter({
          text: `Original announcement updated • This session/deadline has been cancelled`,
        });
      }

      await msg.edit({
        embeds: [updatedEmbed],
        allowedMentions: { parse: [] },
      });

      return { success: true };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.warn('Failed to edit original Discord announcement message', {
        eventId: event.id,
        error: errorMsg,
      });
      return { success: false, error: errorMsg };
    }
  }

  /**
   * Builds the structured payload for a schedule correction notice to be enqueued in the outbox.
   */
  private buildCorrectionNoticePayload(
    guildId: string,
    event: AcademicEvent,
    occurrenceId: string,
    action: 'rescheduled' | 'cancelled',
    targetChannelId: string,
    details: {
      oldStartTime?: Date;
      newStartTime?: Date;
      newEndTime?: Date;
      reason?: string | null;
      originalAnnouncementEdited?: boolean;
      originalAnnouncementEditError?: string | null;
    },
  ): EnqueueCorrectionNoticeInput {
    const isAssessment = ['quiz', 'exam', 'assignment_deadline'].includes(event.event_type);
    const targetRoleId = event.target_role_id?.trim();
    const isValidTargetRole = Boolean(
      targetRoleId && /^\d{17,20}$/.test(targetRoleId) && targetRoleId !== guildId,
    );

    const embed = new EmbedBuilder();

    if (action === 'rescheduled') {
      const isDeadline = isAssessment;
      embed.setTitle(
        isDeadline ? `⏰ DEADLINE REVISED: ${event.title}` : `⚠️ RESCHEDULED: ${event.title}`,
      );
      embed.setColor(0xe67e22); // Orange

      if (isDeadline) {
        embed.setDescription(
          `The submission closing deadline for **${event.title}** has been revised.\n\n` +
            `**⏰ New Submission Deadline:**\n` +
            `• **Closing At:** ${details.newStartTime ? formatIstDateTime(details.newStartTime) : 'Updated'}\n\n` +
            (details.oldStartTime
              ? `*(Previously: ${formatIstDateTime(details.oldStartTime)})*\n`
              : '') +
            (details.reason ? `**Reason:** ${details.reason}\n` : ''),
        );
      } else {
        embed.setDescription(
          `The session time for **${event.title}** has been rescheduled.\n\n` +
            `**📅 Revised Scheduled Time:**\n` +
            `• **Start:** ${details.newStartTime ? formatIstDateTime(details.newStartTime) : 'Updated'}\n` +
            `• **End:** ${details.newEndTime ? formatIstDateTime(details.newEndTime) : 'Updated'}\n\n` +
            (details.oldStartTime
              ? `*(Previously: ${formatIstDateTime(details.oldStartTime)})*\n`
              : '') +
            (details.reason ? `**Reason:** ${details.reason}\n` : ''),
        );
      }
    } else {
      // Cancelled
      embed.setTitle(`🚫 CANCELLED: ${event.title}`);
      embed.setColor(0xed4245); // Red
      embed.setDescription(
        `The scheduled event for **${event.title}**${details.oldStartTime ? ` on **${formatIstDateTime(details.oldStartTime)}**` : ''} has been **CANCELLED**.\n\n` +
          (details.reason ? `**Reason:** ${details.reason}\n` : ''),
      );
    }

    if (details.originalAnnouncementEdited) {
      embed.addFields({
        name: '📢 Original Announcement',
        value: '✅ Original channel announcement has been updated.',
      });
    } else if (details.originalAnnouncementEditError) {
      embed.addFields({
        name: '📢 Original Announcement',
        value: '⚠️ Please refer to this correction notice for the revised details.',
      });
    }

    embed.setFooter({ text: 'BS IITJ Schedule Correction Notice' });
    embed.setTimestamp();

    const noticeContent =
      isValidTargetRole && targetRoleId
        ? `📢 Attention <@&${targetRoleId}> — Schedule Correction:`
        : '';

    return {
      guild_id: guildId,
      event_id: event.id,
      occurrence_id: occurrenceId,
      action,
      target_channel_id: targetChannelId,
      target_role_id: isValidTargetRole && targetRoleId ? targetRoleId : null,
      notice_title: embed.data.title || `Schedule Correction: ${event.title}`,
      notice_content: noticeContent,
      embed_data: embed.toJSON() as Record<string, unknown>,
    };
  }

  /**
   * Dispatches a single correction notice from the durable outbox to Discord.
   * Ensures idempotency: if discord_message_id is already set, skips Discord send.
   */
  async dispatchCorrectionNotice(
    notice: CorrectionNoticeOutboxEntry,
  ): Promise<{ sent: boolean; messageId?: string | null; error?: string }> {
    if (notice.discord_message_id) {
      // Already sent in Discord, mark as sent in DB idempotently
      await this.scheduleRepo.markCorrectionNoticeSent(notice.id, notice.discord_message_id);
      return { sent: true, messageId: notice.discord_message_id };
    }

    // Double-check latest DB state if repository supports it to avoid resending an already-sent notice
    if (typeof this.scheduleRepo.getCorrectionNoticeById === 'function') {
      try {
        const latest = await this.scheduleRepo.getCorrectionNoticeById(notice.id);
        if (latest?.discord_message_id) {
          return { sent: true, messageId: latest.discord_message_id };
        }
      } catch {
        // Fall through cautiously if query fails non-fatally
      }
    }

    if (!this.discordClient) {
      await this.scheduleRepo.markCorrectionNoticeFailed(
        notice.id,
        'Discord client not available',
        false,
      );
      return { sent: false, error: 'Discord client not available' };
    }

    try {
      const channel = await this.discordClient.channels
        .fetch(notice.target_channel_id)
        .catch(() => null);

      if (!channel || !channel.isTextBased()) {
        const errorMsg = `Channel ${notice.target_channel_id} not accessible or not text-based`;
        logger.warn(errorMsg, { noticeId: notice.id, guildId: notice.guild_id });
        await this.scheduleRepo.markCorrectionNoticeFailed(notice.id, errorMsg, true);
        return { sent: false, error: errorMsg };
      }

      const targetRoleId = notice.target_role_id?.trim();
      const isValidTargetRole = Boolean(
        targetRoleId && /^\d{17,20}$/.test(targetRoleId) && targetRoleId !== notice.guild_id,
      );

      const embed = EmbedBuilder.from(notice.embed_data as import('discord.js').APIEmbed);

      const textChannel = channel as TextBasedChannel & {
        send: (opts: unknown) => Promise<{ id: string }>;
      };

      const payload: {
        content?: string;
        embeds: EmbedBuilder[];
        allowedMentions: { roles: string[]; parse: [] };
      } = {
        embeds: [embed],
        allowedMentions:
          isValidTargetRole && targetRoleId
            ? { roles: [targetRoleId], parse: [] }
            : { roles: [], parse: [] },
      };

      if (notice.notice_content && notice.notice_content.trim().length > 0) {
        payload.content = notice.notice_content;
      }

      const sent = await textChannel.send(payload);

      await this.scheduleRepo.markCorrectionNoticeSent(notice.id, sent.id);
      return { sent: true, messageId: sent.id };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error('Failed to dispatch correction notice from outbox', {
        noticeId: notice.id,
        guildId: notice.guild_id,
        error: errorMsg,
      });
      await this.scheduleRepo.markCorrectionNoticeFailed(notice.id, errorMsg, false);
      return { sent: false, error: errorMsg };
    }
  }

  /**
   * Crash recovery & background outbox processor:
   * Claims and dispatches pending or timed-out correction notices.
   */
  async processPendingCorrectionNotices(workerId: string = 'worker-default'): Promise<{
    processed: number;
    sent: number;
    failed: number;
  }> {
    if (!this.discordClient) {
      return { processed: 0, sent: 0, failed: 0 };
    }

    if (this.isProcessingOutbox) {
      logger.debug('Skipping overlapping outbox sweep; sweep already in progress', { workerId });
      return { processed: 0, sent: 0, failed: 0 };
    }

    this.isProcessingOutbox = true;
    try {
      const pendingNotices = await this.scheduleRepo.claimPendingCorrectionNotices(
        workerId,
        10,
        300,
      );
      let sentCount = 0;
      let failedCount = 0;

      for (const notice of pendingNotices) {
        try {
          const result = await this.dispatchCorrectionNotice(notice);
          if (result.sent) {
            sentCount++;
          } else {
            failedCount++;
          }
        } catch (err) {
          failedCount++;
          logger.error('Unexpected error dispatching pending correction notice', {
            noticeId: notice.id,
            err,
          });
        }
      }

      return {
        processed: pendingNotices.length,
        sent: sentCount,
        failed: failedCount,
      };
    } finally {
      this.isProcessingOutbox = false;
    }
  }

  /**
   * Direct fallback for publishing an event-specific correction notice to the appropriate channel
   * when outbox table is unavailable (pre-014 database schema).
   */
  private async sendCorrectionNoticeDirect(
    guildId: string,
    event: AcademicEvent,
    _occurrence: EventOccurrence,
    action: 'rescheduled' | 'cancelled',
    details: {
      oldStartTime?: Date;
      newStartTime?: Date;
      newEndTime?: Date;
      reason?: string | null;
      originalAnnouncementEdited?: boolean;
      originalAnnouncementEditError?: string | null;
    },
  ): Promise<{ sent: boolean; messageId?: string }> {
    if (!this.discordClient || !this.guildConfigRepo) {
      return { sent: false };
    }

    try {
      const guildConfig = await this.guildConfigRepo.getGuildConfig(guildId);
      const isAssessment = ['quiz', 'exam', 'assignment_deadline'].includes(event.event_type);

      const targetChannelId = isAssessment
        ? guildConfig?.testsChannelId || guildConfig?.announcementsChannelId
        : guildConfig?.classesChannelId || guildConfig?.announcementsChannelId;

      if (!targetChannelId) {
        logger.warn('No target channel configured for schedule correction notice', {
          guildId,
          eventId: event.id,
        });
        return { sent: false };
      }

      const channel = await this.discordClient.channels.fetch(targetChannelId).catch(() => null);
      if (!channel || !channel.isTextBased()) {
        logger.warn('Channel for correction notice not accessible or not text-based', {
          targetChannelId,
        });
        return { sent: false };
      }

      const embed = new EmbedBuilder();
      const targetRoleId = event.target_role_id?.trim();
      const isValidTargetRole = Boolean(
        targetRoleId && /^\d{17,20}$/.test(targetRoleId) && targetRoleId !== guildId,
      );

      if (action === 'rescheduled') {
        const isDeadline = isAssessment;
        embed.setTitle(
          isDeadline ? `⏰ DEADLINE REVISED: ${event.title}` : `⚠️ RESCHEDULED: ${event.title}`,
        );
        embed.setColor(0xe67e22); // Orange

        if (isDeadline) {
          embed.setDescription(
            `The submission closing deadline for **${event.title}** has been revised.\n\n` +
              `**⏰ New Submission Deadline:**\n` +
              `• **Closing At:** ${details.newStartTime ? formatIstDateTime(details.newStartTime) : 'Updated'}\n\n` +
              (details.oldStartTime
                ? `*(Previously: ${formatIstDateTime(details.oldStartTime)})*\n`
                : '') +
              (details.reason ? `**Reason:** ${details.reason}\n` : ''),
          );
        } else {
          embed.setDescription(
            `The session time for **${event.title}** has been rescheduled.\n\n` +
              `**📅 Revised Scheduled Time:**\n` +
              `• **Start:** ${details.newStartTime ? formatIstDateTime(details.newStartTime) : 'Updated'}\n` +
              `• **End:** ${details.newEndTime ? formatIstDateTime(details.newEndTime) : 'Updated'}\n\n` +
              (details.oldStartTime
                ? `*(Previously: ${formatIstDateTime(details.oldStartTime)})*\n`
                : '') +
              (details.reason ? `**Reason:** ${details.reason}\n` : ''),
          );
        }
      } else {
        // Cancelled
        embed.setTitle(`🚫 CANCELLED: ${event.title}`);
        embed.setColor(0xed4245); // Red
        embed.setDescription(
          `The scheduled event for **${event.title}**${details.oldStartTime ? ` on **${formatIstDateTime(details.oldStartTime)}**` : ''} has been **CANCELLED**.\n\n` +
            (details.reason ? `**Reason:** ${details.reason}\n` : ''),
        );
      }

      // Clarify whether original announcement was edited
      if (details.originalAnnouncementEdited) {
        embed.addFields({
          name: '📢 Original Announcement',
          value: '✅ Original channel announcement has been updated.',
        });
      } else if (details.originalAnnouncementEditError) {
        embed.addFields({
          name: '📢 Original Announcement',
          value: '⚠️ Please refer to this correction notice for the revised details.',
        });
      }

      embed.setFooter({ text: 'BS IITJ Schedule Correction Notice' });
      embed.setTimestamp();

      const payload: {
        content?: string;
        embeds: EmbedBuilder[];
        allowedMentions: { roles: string[]; parse: [] };
      } = {
        embeds: [embed],
        allowedMentions:
          isValidTargetRole && targetRoleId
            ? { roles: [targetRoleId], parse: [] }
            : { roles: [], parse: [] },
      };

      if (isValidTargetRole && targetRoleId) {
        payload.content = `📢 Attention <@&${targetRoleId}> — Schedule Correction:`;
      }

      const textChannel = channel as TextBasedChannel & {
        send: (opts: unknown) => Promise<{ id: string }>;
      };
      const sent = await textChannel.send(payload);

      return { sent: true, messageId: sent.id };
    } catch (err) {
      logger.error('Failed to send correction notice direct fallback', {
        err,
        eventId: event.id,
        guildId,
      });
      return { sent: false };
    }
  }

  /**
   * Generates a preview of class entries and pending reminders that will be affected by a bulk clear operation.
   * Defaults start date to the beginning of the next calendar day in IST (Asia/Kolkata).
   */
  async previewBulkClearClasses(
    guildId: string,
    options: BulkClearClassesOptions,
  ): Promise<BulkClearPreview> {
    const now = new Date();
    let isDefaultRange = false;
    let startDateStr: string;

    if (options.startDate) {
      if (!isValidDateString(options.startDate)) {
        throw new Error(`Invalid start date format: "${options.startDate}". Expected YYYY-MM-DD.`);
      }
      startDateStr = options.startDate;
    } else {
      isDefaultRange = true;
      // Default date range starts from the next local calendar day (IST)
      const nowParts = getIstParts(now);
      const todayMidnightUtc = parseIstDateTime(nowParts.dateString, '00:00');
      const tomorrowMidnightUtc = new Date(todayMidnightUtc.getTime() + 24 * 60 * 60 * 1000);
      startDateStr = getIstParts(tomorrowMidnightUtc).dateString;
    }

    const requestedFromDate = parseIstDateTime(startDateStr, '00:00');
    // Ensure we only query future classes (start_time >= requestedFromDate and start_time >= now)
    const fromDate = requestedFromDate.getTime() < now.getTime() ? now : requestedFromDate;

    let toDate: Date | undefined;
    let endDateStr: string | undefined;
    if (options.endDate) {
      if (!isValidDateString(options.endDate)) {
        throw new Error(`Invalid end date format: "${options.endDate}". Expected YYYY-MM-DD.`);
      }
      endDateStr = options.endDate;
      toDate = new Date(parseIstDateTime(options.endDate, '23:59').getTime() + 59999);
      if (toDate < requestedFromDate) {
        throw new Error(
          `End date (${options.endDate}) cannot be earlier than start date (${startDateStr}).`,
        );
      }
    }

    const occurrences = await this.scheduleRepo.getClearableClasses(
      guildId,
      fromDate,
      toDate,
      options.subjectCode,
    );

    const occurrenceIds = occurrences.map((o) => o.occurrenceId);
    const pendingRemindersCount =
      await this.reminderRepo.countPendingJobsForOccurrences(occurrenceIds);

    return {
      occurrences,
      count: occurrences.length,
      pendingRemindersCount,
      fromDate,
      toDate,
      startDateStr,
      endDateStr,
      isDefaultRange,
    };
  }

  /**
   * Atomically executes bulk deletion of class schedule entries and cancels their pending reminders.
   * Wrapped in a database transaction with audit logging.
   */
  async executeBulkClearClasses(
    guildId: string,
    options: BulkClearClassesOptions,
    actorId: string,
  ): Promise<BulkClearResult> {
    const preview = await this.previewBulkClearClasses(guildId, options);
    if (preview.count === 0) {
      return {
        deletedOccurrencesCount: 0,
        cancelledRemindersCount: 0,
        deletedEventsCount: 0,
        startDateStr: preview.startDateStr,
        endDateStr: preview.endDateStr,
      };
    }

    const occurrenceIds = preview.occurrences.map((o) => o.occurrenceId);
    const eventIds = Array.from(new Set(preview.occurrences.map((o) => o.eventId)));

    const hasConnect = typeof this.pool?.connect === 'function';
    const client = hasConnect ? await this.pool.connect() : undefined;
    try {
      if (client) await client.query('BEGIN');

      // 1. Cancel pending reminder jobs
      const cancelledRemindersCount = await this.reminderRepo.cancelPendingJobsForOccurrences(
        occurrenceIds,
        client,
        `Bulk clear classes (${preview.startDateStr} to ${preview.endDateStr ?? 'upcoming'}) by ${actorId}`,
      );

      // 2. Delete occurrences and non-recurring events
      const { deletedOccurrences, deletedEvents } =
        await this.scheduleRepo.bulkDeleteOccurrencesAndEvents(
          guildId,
          occurrenceIds,
          eventIds,
          client,
        );

      // 3. Record audit logs for cleared occurrences
      for (const occ of preview.occurrences) {
        await this.scheduleRepo.recordAuditLog(
          {
            guild_id: guildId,
            entity_type: 'event_occurrence',
            entity_id: occ.occurrenceId,
            action: 'cancel',
            actor_id: actorId,
            changes: { status: { old: 'scheduled', new: 'deleted' } },
            reason: `Bulk clear classes (${preview.startDateStr} to ${preview.endDateStr ?? 'upcoming'})`,
          },
          client,
        );
      }

      if (client) await client.query('COMMIT');

      logger.info('[SCHEDULE] Bulk clear classes completed successfully', {
        guildId,
        actorId,
        deletedOccurrences,
        deletedEvents,
        cancelledRemindersCount,
        startDateStr: preview.startDateStr,
        endDateStr: preview.endDateStr,
      });

      return {
        deletedOccurrencesCount: deletedOccurrences,
        cancelledRemindersCount,
        deletedEventsCount: deletedEvents,
        startDateStr: preview.startDateStr,
        endDateStr: preview.endDateStr,
      };
    } catch (err) {
      if (client) await client.query('ROLLBACK');
      logger.error('[SCHEDULE] Failed to execute bulk clear classes', {
        guildId,
        actorId,
        error: (err as Error).message,
      });
      throw err;
    } finally {
      if (client) client.release();
    }
  }
}
