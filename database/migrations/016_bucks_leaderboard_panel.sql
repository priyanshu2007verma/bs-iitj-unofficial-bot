-- Migration: 016_bucks_leaderboard_panel.sql
-- Description: Stores persistent Bucks leaderboard panel channel and message references per guild.

CREATE TABLE IF NOT EXISTS bucks_leaderboard_panels (
  guild_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT check_panel_channel_id_format CHECK (channel_id ~ '^\d{17,20}$'),
  CONSTRAINT check_panel_message_id_format CHECK (message_id ~ '^\d{17,20}$')
);

CREATE INDEX IF NOT EXISTS idx_bucks_leaderboard_panels_channel ON bucks_leaderboard_panels(channel_id);
