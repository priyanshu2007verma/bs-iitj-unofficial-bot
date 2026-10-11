-- Migration: 003_academic_schedules_and_reminders.sql
-- Description: Schema for academic events, recurring occurrences, reminder queue, and notification preferences

-- 1. Academic Events Table (series template and one-time events)
CREATE TABLE IF NOT EXISTS academic_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  subject_id UUID,
  event_type TEXT NOT NULL CHECK (event_type IN ('class', 'practical', 'test', 'deadline', 'assessment', 'other')),
  title TEXT NOT NULL,
  description TEXT,
  venue TEXT,
  creator_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  recurrence_pattern JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Multi-tenant integrity: if subject_id is provided, it must belong to the same guild
  CONSTRAINT fk_academic_events_subject_guild FOREIGN KEY (guild_id, subject_id)
    REFERENCES subjects(guild_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_academic_events_guild_status ON academic_events(guild_id, status);
CREATE INDEX IF NOT EXISTS idx_academic_events_guild_subject ON academic_events(guild_id, subject_id);

-- 2. Materialized Event Occurrences Table (bounded rolling window of specific event instances)
CREATE TABLE IF NOT EXISTS event_occurrences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES academic_events(id) ON DELETE CASCADE,
  occurrence_date DATE NOT NULL,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ,
  title TEXT NOT NULL,
  description TEXT,
  venue TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Idempotency constraint: an event cannot have two occurrences on the exact same date
  CONSTRAINT uq_event_occurrence_date UNIQUE (event_id, occurrence_date)
);

CREATE INDEX IF NOT EXISTS idx_event_occurrences_guild_start ON event_occurrences(guild_id, start_time)
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS idx_event_occurrences_event_id ON event_occurrences(event_id);

-- 3. Reminder Delivery Jobs Table
CREATE TABLE IF NOT EXISTS reminder_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES academic_events(id) ON DELETE CASCADE,
  occurrence_id UUID NOT NULL REFERENCES event_occurrences(id) ON DELETE CASCADE,
  lead_time_minutes INTEGER NOT NULL,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  channel_delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (channel_delivery_status IN ('pending', 'sent', 'failed', 'skipped')),
  channel_id TEXT,
  channel_delivery_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Prevent duplicate reminder jobs for the same occurrence and lead time
  CONSTRAINT uq_reminder_job UNIQUE (occurrence_id, lead_time_minutes)
);

CREATE INDEX IF NOT EXISTS idx_reminder_jobs_pending ON reminder_jobs(status, scheduled_for)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_reminder_jobs_processing ON reminder_jobs(status, last_attempt_at)
  WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS idx_reminder_jobs_occurrence ON reminder_jobs(occurrence_id);

-- 4. Per-Member DM Deliveries Tracking Table
CREATE TABLE IF NOT EXISTS reminder_dm_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES reminder_jobs(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'opted_out', 'skipped')),
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Prevent duplicate DM delivery records per job per member
  CONSTRAINT uq_reminder_dm_job_user UNIQUE (job_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reminder_dm_job ON reminder_dm_deliveries(job_id);
CREATE INDEX IF NOT EXISTS idx_reminder_dm_guild_user ON reminder_dm_deliveries(guild_id, user_id);

-- 5. Member Notification Preferences Table
CREATE TABLE IF NOT EXISTS member_notification_preferences (
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  dms_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (guild_id, user_id)
);
