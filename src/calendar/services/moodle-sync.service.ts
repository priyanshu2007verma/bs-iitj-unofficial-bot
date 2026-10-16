import type { Pool } from 'pg';
import { IcsParserService } from './ics-parser.service.js';
import { CalendarPolicyService } from './calendar-policy.service.js';
import { CalendarSyncRepository } from '../repositories/calendar-sync.repository.js';
import { ScheduleRepository } from '../../scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../../scheduling/repositories/reminder.repository.js';
import { GuildConfigRepository } from '../../database/repositories/guild-config.repository.js';
import { AnnouncementRepository } from '../../announcements/repositories/announcement.repository.js';
import type {
  CalendarSourceAdapter,
  CalendarSyncOptions,
  CalendarSyncResult,
  EventSyncDetail,
  ParsedCalendarEvent,
} from '../types.js';
import { UrlCalendarSourceAdapter, redactSensitiveUrl } from '../adapters/url-calendar-source.js';
import type { EventType } from '../../scheduling/types.js';
import { logger } from '../../shared/logger.js';
import { formatIstDateTime } from '../../scheduling/timezone.js';

export function normalizeEventTitle(summary: string): string {
  return summary
    .replace(/\b(opens|closes|is due|deadline)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class MoodleCalendarSyncService {
  private readonly parser: IcsParserService;
  private readonly policy: CalendarPolicyService;
  private readonly syncRepo: CalendarSyncRepository;
  private readonly scheduleRepo: ScheduleRepository;
  private readonly reminderRepo: ReminderRepository;
  private readonly guildConfigRepo: GuildConfigRepository;
  private readonly announcementRepo: AnnouncementRepository;

  constructor(
    private readonly pool: Pool,
    dependencies?: {
      parser?: IcsParserService;
      policy?: CalendarPolicyService;
      syncRepo?: CalendarSyncRepository;
      scheduleRepo?: ScheduleRepository;
      reminderRepo?: ReminderRepository;
      guildConfigRepo?: GuildConfigRepository;
      announcementRepo?: AnnouncementRepository;
    },
  ) {
    this.parser = dependencies?.parser ?? new IcsParserService();
    this.policy = dependencies?.policy ?? new CalendarPolicyService();
    this.syncRepo = dependencies?.syncRepo ?? new CalendarSyncRepository(pool);
    this.scheduleRepo = dependencies?.scheduleRepo ?? new ScheduleRepository(pool);
    this.reminderRepo = dependencies?.reminderRepo ?? new ReminderRepository(pool);
    this.guildConfigRepo = dependencies?.guildConfigRepo ?? new GuildConfigRepository(pool);
    this.announcementRepo = dependencies?.announcementRepo ?? new AnnouncementRepository(pool);
  }

  /**
   * Synchronizes calendar data from a source adapter into the academic scheduling database.
   * Supports dry-run preview (zero writes) and full snapshot reconciliation.
   */
  async syncCalendar(
    sourceAdapter: CalendarSourceAdapter,
    options: CalendarSyncOptions,
  ): Promise<CalendarSyncResult> {
    const startedAt = new Date();
    const isDryRun = options.isDryRun ?? false;
    const isFullSnapshot = options.isFullSnapshot ?? false;
    const guildId = options.guildId;
    const sourceType = sourceAdapter.getSourceType();
    const sourceIdentifier = sourceAdapter.getSourceIdentifier();

    logger.info(`Starting Moodle calendar sync (${isDryRun ? 'DRY-RUN' : 'LIVE'})...`, {
      guildId,
      sourceType,
      sourceIdentifier,
      isFullSnapshot,
    });

    // 0. Mutual Exclusion: Prevent concurrent live syncs for the same guild
    let lockClient = null;
    let lockAcquired = false;
    if (!isDryRun) {
      try {
        lockClient = await this.pool.connect();
        const lockRes = await lockClient.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_lock(hashtext('moodle_sync:' || $1)) AS locked;",
          [guildId],
        );
        lockAcquired = lockRes.rows[0]?.locked !== false;
        if (!lockAcquired) {
          const completedAt = new Date();
          return {
            guildId,
            sourceType,
            isDryRun,
            isFullSnapshot,
            startedAt,
            completedAt,
            durationMs: completedAt.getTime() - startedAt.getTime(),
            totalParsed: 0,
            createdCount: 0,
            updatedCount: 0,
            unchangedCount: 0,
            cancelledCount: 0,
            rejectedCount: 0,
            skippedCount: 0,
            announcementsQueuedCount: 0,
            status: 'failed',
            error: 'A calendar synchronization is already in progress for this server. Please wait for it to complete.',
            details: [],
          };
        }
      } catch (lockErr) {
        logger.error('Failed to evaluate calendar sync advisory lock', { guildId, error: lockErr });
      }
    }

    try {
      return await this.executeSyncCycle(sourceAdapter, options, {
        startedAt,
        isDryRun,
        isFullSnapshot,
        guildId,
        sourceType,
        sourceIdentifier,
      });
    } finally {
      if (lockClient) {
        if (lockAcquired) {
          try {
            await lockClient.query("SELECT pg_advisory_unlock(hashtext('moodle_sync:' || $1));", [guildId]);
          } catch (unlockErr) {
            logger.error('Failed to release calendar sync advisory lock', { guildId, error: unlockErr });
          }
        }
        lockClient.release();
      }
    }
  }

  private async executeSyncCycle(
    sourceAdapter: CalendarSourceAdapter,
    options: CalendarSyncOptions,
    ctx: {
      startedAt: Date;
      isDryRun: boolean;
      isFullSnapshot: boolean;
      guildId: string;
      sourceType: 'file' | 'url';
      sourceIdentifier: string;
    },
  ): Promise<CalendarSyncResult> {
    const { startedAt, isDryRun, isFullSnapshot, guildId, sourceType, sourceIdentifier } = ctx;

    let rawContent: string;
    try {
      rawContent = await sourceAdapter.getCalendarContent();
    } catch (fetchErr) {
      const rawErrorMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      const errorMsg = redactSensitiveUrl(rawErrorMsg);
      logger.error('Failed to retrieve calendar content from adapter', { error: errorMsg, sourceIdentifier });
      const completedAt = new Date();
      return {
        guildId,
        sourceType,
        isDryRun,
        isFullSnapshot,
        startedAt,
        completedAt,
        durationMs: completedAt.getTime() - startedAt.getTime(),
        totalParsed: 0,
        createdCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        cancelledCount: 0,
        rejectedCount: 0,
        skippedCount: 0,
        announcementsQueuedCount: 0,
        status: 'failed',
        error: errorMsg,
        details: [],
      };
    }

    // 1. Parse iCalendar content
    let parseResult;
    try {
      parseResult = this.parser.parseIcs(rawContent);
    } catch (parseErr) {
      const rawErrorMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
      const errorMsg = redactSensitiveUrl(rawErrorMsg);
      logger.error('Failed to parse iCalendar payload', { error: errorMsg });
      const completedAt = new Date();
      return {
        guildId,
        sourceType,
        isDryRun,
        isFullSnapshot,
        startedAt,
        completedAt,
        durationMs: completedAt.getTime() - startedAt.getTime(),
        totalParsed: 0,
        createdCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        cancelledCount: 0,
        rejectedCount: 0,
        skippedCount: 0,
        announcementsQueuedCount: 0,
        status: 'failed',
        error: errorMsg,
        details: [],
      };
    }

    const { events: parsedEvents, errors: validationErrors } = parseResult;
    const details: EventSyncDetail[] = [];
    const seenUidsInSnapshot = new Set<string>();

    let createdCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;
    let cancelledCount = 0;
    let rejectedCount = validationErrors.length;
    let skippedCount = 0;
    let announcementsQueuedCount = 0;

    // Record rejected items from parser errors
    for (const valErr of validationErrors) {
      details.push({
        uid: valErr.uid || 'unknown',
        summary: valErr.summary || 'Malformed Event',
        action: 'rejected',
        reason: valErr.error,
      });
    }

    const guildConfig = await this.guildConfigRepo.getGuildConfig(guildId);

    // Build correlation lookup for closing events in current snapshot
    const closingEventsByNormalizedKey = new Map<string, ParsedCalendarEvent>();
    for (const ev of parsedEvents) {
      const cls = this.policy.classifyEvent(ev);
      if (cls.isClosingDeadline && cls.subjectCode) {
        const norm = normalizeEventTitle(ev.summary).toUpperCase();
        closingEventsByNormalizedKey.set(`${cls.subjectCode}::${norm}`, ev);
      }
    }

    // 2. Process each valid parsed event
    for (const parsed of parsedEvents) {
      seenUidsInSnapshot.add(parsed.uid);
      const classified = this.policy.classifyEvent(parsed);

      try {
        const existing = await this.syncRepo.findMoodleEventBySourceUid(guildId, parsed.uid);

        // A. Cancellation check
        if (parsed.status === 'CANCELLED') {
          if (!existing) {
            skippedCount++;
            details.push({
              uid: parsed.uid,
              summary: parsed.summary,
              action: 'skipped',
              reason: 'Event is cancelled in source and does not exist in database',
            });
            continue;
          }

          if (existing.is_active) {
            cancelledCount++;
            details.push({
              uid: parsed.uid,
              summary: parsed.summary,
              action: 'cancelled',
              reason: 'Marked cancelled in Moodle source',
            });

            if (!isDryRun) {
              await this.handleCancellation(existing, 'Cancelled in Moodle source');
            }
          } else {
            unchangedCount++;
            details.push({
              uid: parsed.uid,
              summary: parsed.summary,
              action: 'unchanged',
              reason: 'Already marked cancelled',
            });
          }
          continue;
        }

        // B. New Event Creation
        if (!existing) {
          if (isDryRun) {
            createdCount++;
            details.push({
              uid: parsed.uid,
              summary: parsed.summary,
              action: 'created',
              eventType: classified.eventType,
              subjectCode: classified.subjectCode,
              startTime: parsed.dtstart,
              endTime: parsed.dtend,
            });
          } else {
            const client = await this.pool.connect();
            try {
              await client.query('BEGIN');

              const subjectDetails = classified.subjectCode
                ? await this.syncRepo.getSubjectDetailsByCode(guildId, classified.subjectCode, client)
                : null;
              const subjectId = subjectDetails?.id ?? null;
              const targetRoleId = subjectDetails?.defaultRoleId ?? null;

              const sourceMetadata: Record<string, unknown> = {
                moodleUid: parsed.uid,
                categories: parsed.categories,
                lastModified: parsed.lastModified?.toISOString() ?? null,
                isAllDay: parsed.isAllDay,
                isOpeningMarker: classified.isOpeningMarker,
                isClosingDeadline: classified.isClosingDeadline,
              };

              const creatorId = options.actorId || 'moodle-calendar-sync';
              const newEvent = await this.syncRepo.createMoodleEvent(
                {
                  guild_id: guildId,
                  subject_id: subjectId,
                  title: parsed.summary,
                  description: parsed.description || null,
                  event_type: classified.eventType,
                  start_time: parsed.dtstart,
                  end_time: parsed.dtend,
                  location: parsed.location,
                  meet_url: parsed.meetUrl,
                  lead_time_minutes: classified.leadTimeMinutes,
                  target_role_id: targetRoleId,
                  source_uid: parsed.uid,
                  source_metadata: sourceMetadata,
                  creator_id: creatorId,
                  created_by: creatorId,
                },
                client,
              );

              // Format date string in Asia/Kolkata
              const occurrenceDate = this.formatDateString(parsed.dtstart);

              const occ = await this.scheduleRepo.createOccurrenceIfNotExists(
                {
                  event_id: newEvent.id,
                  guild_id: guildId,
                  occurrence_date: occurrenceDate,
                  start_time: parsed.dtstart,
                  end_time: parsed.dtend,
                  title: parsed.summary,
                  description: parsed.description || null,
                  location: parsed.location,
                  venue: parsed.location,
                  meet_url: parsed.meetUrl,
                },
                client,
              );

              // Schedule reminders (strictly future-only handled by repository)
              if (classified.leadTimeMinutes.length > 0) {
                await this.reminderRepo.createReminderJobsForOccurrence(
                  {
                    guild_id: guildId,
                    event_id: newEvent.id,
                    occurrence_id: occ.id,
                    start_time: parsed.dtstart,
                    lead_time_minutes: classified.leadTimeMinutes,
                  },
                  client,
                );
              }

              // Correlate with closing marker if applicable
              let closingDate: Date | null = null;
              if (classified.isOpeningMarker && classified.subjectCode) {
                const normKey = `${classified.subjectCode}::${normalizeEventTitle(parsed.summary).toUpperCase()}`;
                const matchedClosing = closingEventsByNormalizedKey.get(normKey);
                if (matchedClosing) {
                  closingDate = matchedClosing.dtstart;
                } else {
                  const dbClosing = await this.syncRepo.findClosingEventByNormalizedTitle(
                    guildId,
                    classified.subjectCode,
                    normalizeEventTitle(parsed.summary),
                    client,
                  );
                  if (dbClosing) {
                    closingDate = new Date(dbClosing.start_time);
                  }
                }
              }

              // Check if an opening announcement should be queued
              if (classified.isOpeningMarker && this.isOpeningAnnouncementEligible(parsed.dtstart)) {
                const targetChannelId = guildConfig?.testsChannelId || guildConfig?.announcementsChannelId;
                if (targetChannelId) {
                  const now = Date.now();
                  const isFuture = parsed.dtstart.getTime() > now;
                  const scheduledFor = isFuture ? parsed.dtstart : null;

                  const draft = await this.announcementRepo.createDraft(
                    {
                      guildId,
                      creatorId,
                      title: `📢 Now Open: ${parsed.summary}`,
                      content: this.formatOpeningAnnouncementContent(
                        parsed,
                        classified.subjectCode,
                        closingDate,
                      ),
                      targetChannelId,
                      targetRoleId,
                      scheduledFor,
                    },
                    client,
                  );
                  await this.announcementRepo.transitionDraftStatus(guildId, draft.id, 'queued', client);
                  sourceMetadata['openingAnnouncementId'] = draft.id;
                  sourceMetadata['openingAnnouncementDispatched'] = true;
                  sourceMetadata['openingAnnouncementScheduledFor'] = scheduledFor?.toISOString() ?? null;
                  await this.syncRepo.updateMoodleEvent(newEvent.id, { source_metadata: sourceMetadata }, client);
                  announcementsQueuedCount++;
                }
              } else if (classified.isOpeningMarker) {
                sourceMetadata['openingAnnouncementSuppressed'] = 'stale_past_window';
                await this.syncRepo.updateMoodleEvent(newEvent.id, { source_metadata: sourceMetadata }, client);
              }

              await client.query('COMMIT');

              createdCount++;
              details.push({
                uid: parsed.uid,
                summary: parsed.summary,
                action: 'created',
                eventType: classified.eventType,
                subjectCode: classified.subjectCode,
                startTime: parsed.dtstart,
                endTime: parsed.dtend,
              });
            } catch (createErr) {
              await client.query('ROLLBACK');
              throw createErr;
            } finally {
              client.release();
            }
          }
          continue;
        }

        // C. Protect staff manual overrides from unintended Moodle sync overwrites
        if (existing.is_manually_edited) {
          unchangedCount++;
          details.push({
            uid: parsed.uid,
            summary: parsed.summary,
            action: 'unchanged',
            eventType: existing.event_type,
            reason: 'Preserved staff manual edit (is_manually_edited = true)',
          });
          continue;
        }

        // D. Existing Event Update Check
        const changes = this.detectEventChanges(existing, parsed, classified.eventType, classified.leadTimeMinutes);

        if (!changes || Object.keys(changes).length === 0) {
          unchangedCount++;
          details.push({
            uid: parsed.uid,
            summary: parsed.summary,
            action: 'unchanged',
            eventType: existing.event_type,
          });
          continue;
        }

        // Event changed!
        if (isDryRun) {
          updatedCount++;
          details.push({
            uid: parsed.uid,
            summary: parsed.summary,
            action: 'updated',
            eventType: classified.eventType,
            changes,
          });
        } else {
          await this.handleEventUpdate(existing, parsed, classified.eventType, classified.leadTimeMinutes, changes);
          updatedCount++;
          details.push({
            uid: parsed.uid,
            summary: parsed.summary,
            action: 'updated',
            eventType: classified.eventType,
            changes,
          });
        }
      } catch (eventErr) {
        rejectedCount++;
        const msg = eventErr instanceof Error ? eventErr.message : String(eventErr);
        logger.error(`Error reconciling Moodle event "${parsed.uid}"`, { error: msg });
        details.push({
          uid: parsed.uid,
          summary: parsed.summary,
          action: 'rejected',
          reason: msg,
        });
      }
    }

    // 3. Full Snapshot Removal Reconciliation
    // Only executed when isFullSnapshot is TRUE, reconcileMissing is TRUE, and NO parser errors occurred
    const reconcileMissing = options.reconcileMissing ?? false;
    if (isFullSnapshot && reconcileMissing && validationErrors.length === 0) {
      try {
        const activeMoodleUids = await this.syncRepo.getAllActiveMoodleSourceUids(guildId);
        const wouldCancelCount = activeMoodleUids.filter((uid) => !seenUidsInSnapshot.has(uid)).length;

        // Safety guard: block if proposed deactivations exceed 50% of active events
        if (activeMoodleUids.length > 5 && wouldCancelCount > activeMoodleUids.length * 0.5) {
          logger.warn(
            `Snapshot safety guard triggered: Proposed cancellations (${wouldCancelCount}/${activeMoodleUids.length}) exceed 50% threshold. Mass deactivation blocked.`,
            { guildId, wouldCancelCount, totalActive: activeMoodleUids.length },
          );
        } else {
          for (const dbUid of activeMoodleUids) {
            if (!seenUidsInSnapshot.has(dbUid)) {
              // Event present in active DB but omitted from validated full snapshot
              const eventToCancel = await this.syncRepo.findMoodleEventBySourceUid(guildId, dbUid);
              if (eventToCancel && eventToCancel.is_active) {
                if (isDryRun) {
                  cancelledCount++;
                  details.push({
                    uid: dbUid,
                    summary: eventToCancel.title,
                    action: 'cancelled',
                    reason: 'Removed from complete Moodle snapshot',
                  });
                } else {
                  await this.handleCancellation(eventToCancel, 'Removed from Moodle calendar schedule');
                  cancelledCount++;
                  details.push({
                    uid: dbUid,
                    summary: eventToCancel.title,
                    action: 'cancelled',
                    reason: 'Removed from complete Moodle snapshot',
                  });
                }
              }
            }
          }
        }
      } catch (snapshotErr) {
        logger.error('Error during full snapshot reconciliation', snapshotErr);
      }
    } else if (isFullSnapshot && !reconcileMissing) {
      logger.info('Missing-event reconciliation skipped: snapshot completeness not proven', { guildId });
    }

    const completedAt = new Date();
    const durationMs = completedAt.getTime() - startedAt.getTime();
    const totalProcessed = createdCount + updatedCount + unchangedCount + cancelledCount;
    const finalStatus: 'success' | 'partial_failure' | 'failed' =
      rejectedCount > 0 && totalProcessed > 0
        ? 'partial_failure'
        : rejectedCount > 0 && totalProcessed === 0
          ? 'failed'
          : 'success';

    const result: CalendarSyncResult = {
      guildId,
      sourceType,
      isDryRun,
      isFullSnapshot,
      startedAt,
      completedAt,
      durationMs,
      totalParsed: parsedEvents.length,
      createdCount,
      updatedCount,
      unchangedCount,
      cancelledCount,
      rejectedCount,
      skippedCount,
      announcementsQueuedCount,
      status: finalStatus,
      details,
      validationErrors: validationErrors.length > 0 ? validationErrors : undefined,
    };

    // 4. Record audit log (for both dry-run and live executions)
    try {
      await this.syncRepo.recordSyncAudit({
        guild_id: guildId,
        source_type: sourceType,
        sync_mode: isDryRun ? 'dry_run' : 'live',
        is_full_snapshot: isFullSnapshot,
        started_at: startedAt,
        completed_at: completedAt,
        events_parsed: parsedEvents.length,
        events_created: createdCount,
        events_updated: updatedCount,
        events_unchanged: unchangedCount,
        events_cancelled: cancelledCount,
        events_rejected: rejectedCount,
        status: finalStatus,
        error_message: validationErrors.length > 0 ? `${validationErrors.length} validation errors` : null,
        metadata: {
          durationMs,
          sourceIdentifier,
          announcementsQueuedCount,
        },
      });
    } catch (auditErr) {
      logger.error('Failed to persist calendar sync audit log', auditErr);
    }

    logger.info(`Completed Moodle calendar sync (${isDryRun ? 'DRY-RUN' : 'LIVE'})`, {
      guildId,
      status: finalStatus,
      createdCount,
      updatedCount,
      unchangedCount,
      cancelledCount,
      rejectedCount,
      durationMs,
    });

    return result;
  }

  private detectEventChanges(
    existing: {
      title: string;
      description: string | null;
      start_time: Date;
      end_time: Date;
      location: string | null;
      meet_url: string | null;
      event_type: string;
      lead_time_minutes: number[];
      is_active: boolean;
    },
    parsed: {
      summary: string;
      description: string;
      dtstart: Date;
      dtend: Date;
      location: string | null;
      meetUrl: string | null;
    },
    newEventType: string,
    newLeadTimes: number[],
  ): Record<string, { old: unknown; new: unknown }> | null {
    const changes: Record<string, { old: unknown; new: unknown }> = {};

    if (existing.title !== parsed.summary) {
      changes['title'] = { old: existing.title, new: parsed.summary };
    }

    if ((existing.description ?? '') !== (parsed.description ?? '')) {
      changes['description'] = { old: existing.description, new: parsed.description };
    }

    if (new Date(existing.start_time).getTime() !== parsed.dtstart.getTime()) {
      changes['startTime'] = {
        old: new Date(existing.start_time).toISOString(),
        new: parsed.dtstart.toISOString(),
      };
    }

    if (new Date(existing.end_time).getTime() !== parsed.dtend.getTime()) {
      changes['endTime'] = {
        old: new Date(existing.end_time).toISOString(),
        new: parsed.dtend.toISOString(),
      };
    }

    if ((existing.location ?? '') !== (parsed.location ?? '')) {
      changes['location'] = { old: existing.location, new: parsed.location };
    }

    if ((existing.meet_url ?? '') !== (parsed.meetUrl ?? '')) {
      changes['meetUrl'] = { old: existing.meet_url, new: parsed.meetUrl };
    }

    if (existing.event_type !== newEventType) {
      changes['eventType'] = { old: existing.event_type, new: newEventType };
    }

    if (!existing.is_active) {
      changes['isActive'] = { old: false, new: true };
    }

    const existingLead = (existing.lead_time_minutes ?? []).slice().sort().join(',');
    const proposedLead = newLeadTimes.slice().sort().join(',');
    if (existingLead !== proposedLead) {
      changes['leadTimeMinutes'] = { old: existing.lead_time_minutes, new: newLeadTimes };
    }

    return Object.keys(changes).length > 0 ? changes : null;
  }

  private async handleEventUpdate(
    existing: {
      id: string;
      guild_id: string;
      title: string;
      source_metadata: Record<string, unknown> | null;
    },
    parsed: {
      summary: string;
      description: string;
      dtstart: Date;
      dtend: Date;
      location: string | null;
      meetUrl: string | null;
      categories: string[];
      isAllDay: boolean;
      lastModified: Date | null;
    },
    newEventType: string,
    newLeadTimes: number[],
    changes: Record<string, { old: unknown; new: unknown }>,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const meta = existing.source_metadata ?? {};
      meta['lastModified'] = parsed.lastModified?.toISOString() ?? null;
      meta['categories'] = parsed.categories;

      await this.syncRepo.updateMoodleEvent(
        existing.id,
        {
          title: parsed.summary,
          description: parsed.description || null,
          event_type: newEventType as EventType,
          start_time: parsed.dtstart,
          end_time: parsed.dtend,
          location: parsed.location,
          meet_url: parsed.meetUrl,
          lead_time_minutes: newLeadTimes,
          is_active: true,
          source_metadata: meta,
        },
        client,
      );

      // Reconcile occurrences
      const occurrences = await this.syncRepo.getOccurrencesForEvent(existing.id, client);
      const occurrenceDate = this.formatDateString(parsed.dtstart);

      for (const occ of occurrences) {
        await this.syncRepo.updateOccurrenceDetails(
          occ.id,
          {
            start_time: parsed.dtstart,
            end_time: parsed.dtend,
            occurrence_date: occurrenceDate,
            title: parsed.summary,
            description: parsed.description || null,
            location: parsed.location,
            meet_url: parsed.meetUrl,
          },
          client,
        );

        // If start time changed: cancel old pending reminders and reschedule new valid ones
        if (changes['startTime']) {
          await this.reminderRepo.cancelPendingJobsForOccurrence(occ.id, client);
          if (newLeadTimes.length > 0) {
            await this.reminderRepo.createReminderJobsForOccurrence(
              {
                guild_id: existing.guild_id,
                event_id: existing.id,
                occurrence_id: occ.id,
                start_time: parsed.dtstart,
                lead_time_minutes: newLeadTimes,
              },
              client,
            );
          }
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async handleCancellation(
    existing: { id: string; guild_id: string; title: string },
    reason: string,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Deactivate parent template
      await this.syncRepo.updateMoodleEvent(existing.id, { is_active: false }, client);

      // 2. Mark occurrences cancelled
      const occurrences = await this.syncRepo.getOccurrencesForEvent(existing.id, client);
      for (const occ of occurrences) {
        await this.scheduleRepo.updateOccurrenceStatus(
          existing.guild_id,
          occ.id,
          'cancelled',
          reason,
          client,
        );

        // 3. Cancel pending reminder jobs
        await this.reminderRepo.cancelPendingJobsForOccurrence(occ.id, client);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private formatDateString(date: Date): string {
    // Format YYYY-MM-DD in Asia/Kolkata
    const istTime = date.getTime() + 5.5 * 60 * 60 * 1000;
    const istDate = new Date(istTime);
    const y = istDate.getUTCFullYear();
    const m = String(istDate.getUTCMonth() + 1).padStart(2, '0');
    const d = String(istDate.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private isOpeningAnnouncementEligible(startTime: Date): boolean {
    const now = Date.now();
    const startMs = startTime.getTime();
    // Eligible if opening is in future OR within last 2 hours (not stale)
    return startMs > now - 2 * 60 * 60 * 1000;
  }

  private formatOpeningAnnouncementContent(
    event: { summary: string; description: string; dtstart: Date },
    subjectCode: string | null,
    closingDate?: Date | null,
  ): string {
    const timeStr = formatIstDateTime(event.dtstart);
    const badge = subjectCode ? `**Course:** \`${subjectCode}\`\n` : '';
    let content = `${badge}**Opened At:** ${timeStr} (IST)\n\n`;

    if (closingDate) {
      content += `**⏰ Closes At / Deadline:** ${formatIstDateTime(closingDate)} (IST)\n\n`;
    }

    if (event.description) {
      // Redact credentials safely
      const safeDesc = this.parser.redactCredentials(event.description);
      content += `${safeDesc.slice(0, 1000)}\n\n`;
    }

    if (closingDate) {
      content +=
        '*Please review course instructions on Moodle and submit before the closing deadline.*';
    } else {
      content += '*Please review closing times and course instructions on Moodle.*';
    }
    return content;
  }

  /**
   * Convenience method to sync a guild's configured Moodle calendar feed.
   */
  async syncGuildFeed(
    guildId: string,
    feedUrlOverride?: string,
    options?: { isDryRun?: boolean; operatorId?: string },
  ): Promise<CalendarSyncResult> {
    let feedUrl = feedUrlOverride;
    if (!feedUrl) {
      const config = await this.syncRepo.getGuildSyncConfig(guildId);
      feedUrl = config?.moodleCalendarFeedUrl ?? process.env.MOODLE_CALENDAR_FEED_URL;
    }

    if (!feedUrl) {
      throw new Error(
        'No Moodle calendar feed URL configured for this server or in environment.',
      );
    }

    const adapter = new UrlCalendarSourceAdapter(feedUrl);
    const result = await this.syncCalendar(adapter, {
      guildId,
      isDryRun: options?.isDryRun ?? false,
      isFullSnapshot: true,
      actorId: options?.operatorId ?? 'system_auto_sync',
    });

    if (!options?.isDryRun && result.status !== 'failed') {
      await this.syncRepo.updateLastSyncAt(guildId);
    }

    return result;
  }

  /**
   * Synchronizes all guilds that have moodle_sync_enabled = true.
   */
  async syncAllEnabledGuilds(): Promise<CalendarSyncResult[]> {
    const guilds = await this.syncRepo.getGuildsWithFeedSyncEnabled();
    const results: CalendarSyncResult[] = [];
    for (const g of guilds) {
      try {
        const res = await this.syncGuildFeed(g.guild_id, g.moodle_calendar_feed_url, {
          isDryRun: false,
          operatorId: 'system_cron_worker',
        });
        results.push(res);
      } catch (err) {
        logger.error('Failed to sync Moodle feed for guild', {
          guildId: g.guild_id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }
}

