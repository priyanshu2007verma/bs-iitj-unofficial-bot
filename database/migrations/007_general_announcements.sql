-- Migration: 007_general_announcements.sql
-- Description: Schema for staff general announcements and individual member DM delivery tracking

-- 1. General Announcements Table
CREATE TABLE IF NOT EXISTS announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  target_channel_id TEXT NOT NULL,
  channel_message_id TEXT,
  target_role_id TEXT,
  dm_broadcast BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued', 'processing', 'completed', 'failed', 'cancelled')),
  channel_status TEXT NOT NULL DEFAULT 'pending' CHECK (channel_status IN ('pending', 'delivered', 'failed', 'skipped')),
  channel_error TEXT,
  total_recipients INTEGER NOT NULL DEFAULT 0,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_announcements_guild_status 
  ON announcements(guild_id, status);
CREATE INDEX IF NOT EXISTS idx_announcements_guild_created 
  ON announcements(guild_id, created_at DESC);

-- 2. Recipient-Level DM Deliveries Table
CREATE TABLE IF NOT EXISTS announcement_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'opted_out', 'skipped')),
  error_code TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Strictly prevent duplicate DM delivery tracking records per recipient per announcement
  CONSTRAINT uq_announcement_recipient UNIQUE (announcement_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_announcement_deliveries_lookup 
  ON announcement_deliveries(announcement_id, status);
CREATE INDEX IF NOT EXISTS idx_announcement_deliveries_guild_user 
  ON announcement_deliveries(guild_id, user_id);
