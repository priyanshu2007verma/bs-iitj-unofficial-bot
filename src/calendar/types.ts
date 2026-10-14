import type { EventType } from '../scheduling/types.js';

export type CalendarEventClassification =
  | 'practical'
  | 'lecture'
  | 'tutorial'
  | 'quiz'
  | 'exam'
  | 'assignment_deadline'
  | 'other';

export interface ParsedCalendarEvent {
  uid: string;
  summary: string;
  description: string;
  categories: string[];
  dtstart: Date;
  dtend: Date;
  lastModified: Date | null;
  status: 'CONFIRMED' | 'CANCELLED' | 'TENTATIVE';
  rrule?: string | null;
  recurrenceId?: string | null;
  exdates?: string[];
  location: string | null;
  meetUrl: string | null;
  isAllDay: boolean;
  rawSummary: string;
}

export interface ClassifiedCalendarEvent {
  parsed: ParsedCalendarEvent;
  subjectCode: string | null; // e.g. 'BDA', 'LANA', 'FSP', 'ATA', or null for general
  eventType: EventType;
  leadTimeMinutes: number[];
  isOpeningMarker: boolean;
  isClosingDeadline: boolean;
  isStudyMarker: boolean;
}

export type SyncActionType = 'created' | 'updated' | 'unchanged' | 'cancelled' | 'rejected' | 'skipped';

export interface EventSyncDetail {
  uid: string;
  summary: string;
  action: SyncActionType;
  reason?: string;
  eventType?: EventType;
  subjectCode?: string | null;
  startTime?: Date;
  endTime?: Date;
  changes?: Record<string, { old: unknown; new: unknown }>;
}

export interface CalendarSyncResult {
  guildId: string;
  sourceType: 'file' | 'url';
  isDryRun: boolean;
  isFullSnapshot: boolean;
  startedAt: Date;
  completedAt: Date;
  durationMs: number;
  totalParsed: number;
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  cancelledCount: number;
  rejectedCount: number;
  skippedCount: number;
  announcementsQueuedCount: number;
  status: 'success' | 'partial_failure' | 'failed';
  error?: string;
  details: EventSyncDetail[];
  validationErrors?: Array<{ uid?: string; summary?: string; error: string }>;
}

export interface CalendarSourceAdapter {
  getCalendarContent(): Promise<string>;
  getSourceIdentifier(): string; // Sanitized (no tokens/passwords)
  getSourceType(): 'file' | 'url';
}

export interface CalendarSyncOptions {
  guildId: string;
  actorId?: string;
  isDryRun?: boolean;
  isFullSnapshot?: boolean;
  /**
   * Whether to reconcile (cancel) database events that are missing from this sync.
   * Strictly disabled unless the import is proven to be an authoritative, complete,
   * unbounded term snapshot.
   */
  reconcileMissing?: boolean;
}

export interface CalendarSyncAuditRecord {
  id?: string;
  guild_id: string;
  source_type: string;
  sync_mode: 'dry_run' | 'live';
  is_full_snapshot: boolean;
  started_at: Date;
  completed_at: Date;
  events_parsed: number;
  events_created: number;
  events_updated: number;
  events_unchanged: number;
  events_cancelled: number;
  events_rejected: number;
  status: 'success' | 'partial_failure' | 'failed';
  error_message?: string | null;
  metadata?: Record<string, unknown> | null;
}
