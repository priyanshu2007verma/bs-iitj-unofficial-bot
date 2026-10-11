-- Migration: 001_initial_schema.sql
-- Description: Create initial schema for guilds and guild configuration

CREATE TABLE IF NOT EXISTS guilds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS guild_config (
  guild_id TEXT PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  announcements_channel_id TEXT,
  resources_channel_id TEXT,
  classes_channel_id TEXT,
  tests_channel_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT check_announcements_channel_id_format CHECK (
    announcements_channel_id IS NULL OR announcements_channel_id ~ '^\d{17,20}$'
  ),
  CONSTRAINT check_resources_channel_id_format CHECK (
    resources_channel_id IS NULL OR resources_channel_id ~ '^\d{17,20}$'
  ),
  CONSTRAINT check_classes_channel_id_format CHECK (
    classes_channel_id IS NULL OR classes_channel_id ~ '^\d{17,20}$'
  ),
  CONSTRAINT check_tests_channel_id_format CHECK (
    tests_channel_id IS NULL OR tests_channel_id ~ '^\d{17,20}$'
  )
);

CREATE INDEX IF NOT EXISTS idx_guild_config_guild_id ON guild_config(guild_id);
