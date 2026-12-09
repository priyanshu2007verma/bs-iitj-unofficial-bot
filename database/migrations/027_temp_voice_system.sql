-- Migration: 027_temp_voice_system.sql
-- Description: Panel-driven Join-to-Create Temp Voice System (hubs and active rooms).

-- 1. Temp Voice Hubs
CREATE TABLE IF NOT EXISTS public.temp_voice_hubs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  trigger_channel_id VARCHAR(32) NOT NULL,
  category_id VARCHAR(32) NOT NULL,
  name_template VARCHAR(100) NOT NULL DEFAULT '🎧 {displayName}''s Room',
  default_user_limit INT NOT NULL DEFAULT 0 CHECK (default_user_limit BETWEEN 0 AND 99),
  default_bitrate INT NOT NULL DEFAULT 64000 CHECK (default_bitrate BETWEEN 8000 AND 384000),
  default_locked BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (guild_id, trigger_channel_id)
);

-- 2. Active Temp Voice Channels
CREATE TABLE IF NOT EXISTS public.active_temp_voice_channels (
  channel_id VARCHAR(32) PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  hub_id UUID REFERENCES public.temp_voice_hubs(id) ON DELETE SET NULL,
  owner_id VARCHAR(32) NOT NULL,
  control_message_id VARCHAR(32),
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_active_temp_vc_guild
  ON public.active_temp_voice_channels (guild_id, created_at DESC);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.temp_voice_hubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.active_temp_voice_channels ENABLE ROW LEVEL SECURITY;

-- 4. Revoke untrusted public access
REVOKE ALL ON TABLE public.temp_voice_hubs FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.active_temp_voice_channels FROM anon, authenticated, service_role, PUBLIC;

-- 5. Grant access to postgres application role
GRANT ALL ON TABLE public.temp_voice_hubs TO postgres;
GRANT ALL ON TABLE public.active_temp_voice_channels TO postgres;
