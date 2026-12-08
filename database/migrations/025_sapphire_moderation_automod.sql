-- Migration: 025_sapphire_moderation_automod.sql
-- Description: Sapphire-style moderation cases, reason aliases, Auto-Mod rules, and Join Gate configuration.

-- 1. Moderation Cases
CREATE TABLE IF NOT EXISTS public.moderation_cases (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  case_number INT NOT NULL,
  user_id VARCHAR(32) NOT NULL,
  moderator_id VARCHAR(32) NOT NULL,
  action VARCHAR(32) NOT NULL CHECK (
    action IN (
      'WARN',
      'TIMEOUT',
      'KICK',
      'BAN',
      'UNBAN',
      'AUTOMOD_DELETE',
      'AUTOMOD_WARN',
      'AUTOMOD_TIMEOUT'
    )
  ),
  reason TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (guild_id, case_number)
);

CREATE INDEX IF NOT EXISTS idx_mod_cases_guild_user
  ON public.moderation_cases (guild_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mod_cases_guild_created
  ON public.moderation_cases (guild_id, created_at DESC);

-- 2. Guild Auto-Mod & Join Gate Config
CREATE TABLE IF NOT EXISTS public.guild_automod_config (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  mod_log_channel_id VARCHAR(32),
  dm_on_punish BOOLEAN NOT NULL DEFAULT TRUE,
  reason_aliases JSONB NOT NULL DEFAULT '{}'::jsonb,
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  join_gate JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.moderation_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guild_automod_config ENABLE ROW LEVEL SECURITY;

-- 4. Revoke untrusted public access
REVOKE ALL ON TABLE public.moderation_cases FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.guild_automod_config FROM anon, authenticated, service_role, PUBLIC;

-- 5. Grant access to postgres application role
GRANT ALL ON TABLE public.moderation_cases TO postgres;
GRANT ALL ON TABLE public.guild_automod_config TO postgres;
GRANT USAGE, SELECT ON SEQUENCE public.moderation_cases_id_seq TO postgres;
