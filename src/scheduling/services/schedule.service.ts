import { Pool } from 'pg';
import { ScheduleRepository } from '../repositories/schedule.repository.js';
import { ReminderRepository } from '../repositories/reminder.repository.js';
import { projectOccurrences } from '../recurrence.js';
import { AcademicEvent, CreateEventInput, UpcomingOccurrenceQuery } from '../types.js';

export class ScheduleService {
  constructor(
    private readonly pool: Pool,
    private readonly scheduleRepo: ScheduleRepository,
    private readonly reminderRepo: ReminderRepository,
  ) {}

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
   * Cancels a single occurrence or an entire series.
   */
  async cancelSchedule(
    guildId: string,
    eventId: string,
    dateStr?: string,
    reason?: string,
  ): Promise<{ cancelledSeries: boolean; cancelledOccurrence: boolean }> {
    if (dateStr) {
      const occ = await this.scheduleRepo.getOccurrenceByEventAndDate(guildId, eventId, dateStr);
      if (!occ) {
        return { cancelledSeries: false, cancelledOccurrence: false };
      }
      await this.scheduleRepo.updateOccurrenceStatus(guildId, occ.id, 'cancelled', reason);
      // Reconcile and cancel pending reminder jobs for this specific occurrence
      await this.reminderRepo.cancelPendingJobsForOccurrence(occ.id);
      return { cancelledSeries: false, cancelledOccurrence: true };
    } else {
      const success = await this.scheduleRepo.cancelEventSeries(guildId, eventId);
      if (success) {
        // Reconcile and cancel pending reminder jobs for the entire series
        await this.reminderRepo.cancelPendingJobsForEvent(eventId);
      }
      return { cancelledSeries: success, cancelledOccurrence: false };
    }
  }

  /**
   * Retrieves upcoming schedule occurrences with subject and event context.
   */
  async getUpcomingOccurrences(query: UpcomingOccurrenceQuery) {
    return this.scheduleRepo.queryUpcomingOccurrences(query);
  }
}
