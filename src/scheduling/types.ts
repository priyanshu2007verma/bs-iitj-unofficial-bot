import { z } from 'zod';

export const EventTypeSchema = z.enum([
  'lecture',
  'tutorial',
  'practical',
  'quiz',
  'exam',
  'assignment_deadline',
  'project_presentation',
  'other',
]);
export type EventType = z.infer<typeof EventTypeSchema>;

export const RecurrenceFrequencySchema = z.enum(['weekly', 'biweekly']);
export type RecurrenceFrequency = z.infer<typeof RecurrenceFrequencySchema>;

export const DayOfWeekSchema = z.number().int().min(0).max(6); // 0 = Sunday, 1 = Monday, ..., 6 = Saturday

export const RecurrenceRuleSchema = z.object({
  frequency: RecurrenceFrequencySchema,
  daysOfWeek: z.array(DayOfWeekSchema).min(1),
  interval: z.number().int().positive().default(1),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in HH:MM format (24-hour)'),
  durationMinutes: z.number().int().positive().max(720).default(60),
  untilDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .optional(),
});
export type RecurrenceRule = z.infer<typeof RecurrenceRuleSchema>;

export const OccurrenceStatusSchema = z.enum([
  'scheduled',
  'rescheduled',
  'cancelled',
  'completed',
]);
export type OccurrenceStatus = z.infer<typeof OccurrenceStatusSchema>;

export const JobStatusSchema = z.enum([
  'pending',
  'processing',
  'completed',
  'failed',
  'cancelled',
]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const DeliveryStatusSchema = z.enum([
  'pending',
  'delivered',
  'sent',
  'skipped',
  'failed',
  'cancelled',
]);
export type DeliveryStatus = z.infer<typeof DeliveryStatusSchema>;

export interface AcademicEvent {
  id: string;
  guild_id: string;
  subject_id: string | null;
  subject_code?: string | null;
  subject_name?: string | null;
  title: string;
  description: string | null;
  event_type: EventType;
  is_recurring: boolean;
  recurrence_rule: RecurrenceRule | null;
  start_time: Date;
  end_time: Date;
  location: string | null;
  meet_url: string | null;
  lead_time_minutes: number[];
  target_role_id?: string | null;
  is_active: boolean;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export interface EventOccurrence {
  id: string;
  event_id: string;
  guild_id: string;
  occurrence_date: string; // YYYY-MM-DD
  start_time: Date;
  end_time: Date;
  title: string | null;
  description: string | null;
  location: string | null;
  meet_url: string | null;
  status: OccurrenceStatus;
  rescheduled_from_id: string | null;
  cancellation_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ReminderJob {
  id: string;
  guild_id: string;
  event_id: string;
  occurrence_id: string;
  lead_time_minutes: number;
  scheduled_for: Date;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  channel_delivery_status: DeliveryStatus;
  channel_message_id: string | null;
  error_message: string | null;
  locked_at: Date | null;
  processed_at: Date | null;
  retry_after?: Date | null;
  channel_attempts?: number;
  channel_last_attempt_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ReminderJobWithDetails extends ReminderJob {
  event_title: string;
  event_type: EventType;
  subject_code: string | null;
  subject_name: string | null;
  target_role_id?: string | null;
  occurrence_start_time: Date;
  occurrence_end_time: Date;
  occurrence_location: string | null;
  occurrence_meet_url: string | null;
  occurrence_status: OccurrenceStatus;
}

export interface MemberNotificationPreference {
  guild_id: string;
  user_id: string;
  dms_enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface CreateEventInput {
  guild_id: string;
  subject_id?: string | null;
  title: string;
  description?: string | null;
  event_type: EventType;
  is_recurring: boolean;
  recurrence_rule?: RecurrenceRule | null;
  start_time: Date;
  end_time: Date;
  location?: string | null;
  meet_url?: string | null;
  lead_time_minutes?: number[];
  target_role_id?: string | null;
  created_by: string;
}

export interface UpcomingOccurrenceQuery {
  guild_id: string;
  from?: Date;
  to?: Date;
  eventType?: EventType;
  subjectCode?: string;
  limit?: number;
}

export interface SystemJobLease {
  job_name: string;
  locked_by: string | null;
  locked_at: Date | null;
  lease_expires_at: Date | null;
  last_run_at: Date | null;
  last_success_at: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface CleanupAuditRecord {
  id?: string;
  job_name: string;
  run_by: string;
  started_at: Date;
  completed_at: Date;
  is_dry_run: boolean;
  occurrences_deleted: number;
  reminder_jobs_deleted: number;
  announcement_deliveries_deleted: number;
  status: 'success' | 'partial_failure' | 'failed';
  error_message?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface RetentionCleanupOptions {
  retentionDays?: number; // default: 10
  batchSize?: number; // default: 500 (max 500)
  isDryRun?: boolean; // default: false
  workerId?: string;
}

export interface RetentionCleanupResult {
  isDryRun: boolean;
  occurrencesDeleted: number;
  reminderJobsDeleted: number;
  announcementDeliveriesDeleted: number;
  status: 'success' | 'partial_failure' | 'failed';
  durationMs: number;
  error?: string;
}
