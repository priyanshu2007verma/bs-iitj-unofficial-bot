-- Migration: 030_music_system.sql
-- Description: Diva-style single-channel Music System configuration (guild_music_config).

CREATE TABLE IF NOT EXISTS public.guild_music_config (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  request_channel_id VARCHAR(32),
  dj_role_id VARCHAR(32),
  default_volume INT NOT NULL DEFAULT 80 CHECK (default_volume BETWEEN 1 AND 150),
  max_queue_size INT NOT NULL DEFAULT 100 CHECK (max_queue_size BETWEEN 5 AND 500),
  idle_disconnect_seconds INT NOT NULL DEFAULT 120 CHECK (idle_disconnect_seconds BETWEEN 15 AND 900),
  delete_user_messages BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.guild_music_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guild_music_config FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.guild_music_config TO postgres;
