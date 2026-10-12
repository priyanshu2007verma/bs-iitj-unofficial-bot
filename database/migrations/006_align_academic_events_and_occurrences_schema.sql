-- Migration: 006_align_academic_events_and_occurrences_schema.sql
-- Description: Align academic_events and event_occurrences schema with application queries (location, meet_url, is_active, timestamps, and constraints)

-- 1. Add missing application columns to academic_events
ALTER TABLE academic_events
  ADD COLUMN IF NOT EXISTS location TEXT,
  ADD COLUMN IF NOT EXISTS meet_url TEXT,
  ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS end_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lead_time_minutes INTEGER[] DEFAULT ARRAY[1440, 60],
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS recurrence_rule JSONB,
  ADD COLUMN IF NOT EXISTS created_by TEXT;

-- 2. Populate academic_events new columns from legacy columns if present
UPDATE academic_events
SET location = venue
WHERE location IS NULL AND venue IS NOT NULL;

UPDATE academic_events
SET created_by = creator_id
WHERE created_by IS NULL AND creator_id IS NOT NULL;

UPDATE academic_events
SET recurrence_rule = recurrence_pattern
WHERE recurrence_rule IS NULL AND recurrence_pattern IS NOT NULL;

UPDATE academic_events
SET is_active = (status = 'active')
WHERE status IS NOT NULL;

-- 3. Add missing application columns to event_occurrences
ALTER TABLE event_occurrences
  ADD COLUMN IF NOT EXISTS location TEXT,
  ADD COLUMN IF NOT EXISTS meet_url TEXT,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS rescheduled_from_id UUID;

-- 4. Populate event_occurrences location from venue if present
UPDATE event_occurrences
SET location = venue
WHERE location IS NULL AND venue IS NOT NULL;

-- 5. Expand event_type check constraint to accommodate all application event types
DO $$
BEGIN
  ALTER TABLE academic_events DROP CONSTRAINT IF EXISTS academic_events_event_type_check;
  ALTER TABLE academic_events ADD CONSTRAINT academic_events_event_type_check
    CHECK (event_type IN (
      'lecture', 'tutorial', 'practical', 'quiz', 'exam',
      'assignment_deadline', 'project_presentation', 'class',
      'test', 'deadline', 'assessment', 'other'
    ));
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- 6. Expand event_occurrences status check constraint
DO $$
BEGIN
  ALTER TABLE event_occurrences DROP CONSTRAINT IF EXISTS event_occurrences_status_check;
  ALTER TABLE event_occurrences ADD CONSTRAINT event_occurrences_status_check
    CHECK (status IN ('scheduled', 'rescheduled', 'cancelled', 'completed'));
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- 7. Add supporting indexes for active queries
CREATE INDEX IF NOT EXISTS idx_academic_events_is_active
  ON academic_events (guild_id, is_active);

CREATE INDEX IF NOT EXISTS idx_event_occurrences_location
  ON event_occurrences (location);
