-- Migration: 039_xp_level_system.sql
-- Description: Unified XP & Level Progression System, Role Rewards, and Official Live XP Leaderboard Panel.

CREATE TABLE IF NOT EXISTS public.member_xp_levels (
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  total_xp BIGINT NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  level INT NOT NULL DEFAULT 0 CHECK (level >= 0),
  chat_xp BIGINT NOT NULL DEFAULT 0 CHECK (chat_xp >= 0),
  voice_xp BIGINT NOT NULL DEFAULT 0 CHECK (voice_xp >= 0),
  bounty_xp BIGINT NOT NULL DEFAULT 0 CHECK (bounty_xp >= 0),
  messages_count INT NOT NULL DEFAULT 0 CHECK (messages_count >= 0),
  voice_minutes INT NOT NULL DEFAULT 0 CHECK (voice_minutes >= 0),
  last_message_xp_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_member_xp_levels_rank
  ON public.member_xp_levels (guild_id, total_xp DESC, updated_at ASC);

-- Backfill existing learning_member_xp rows so previously earned XP carries over seamlessly
INSERT INTO public.member_xp_levels (
  guild_id, user_id, total_xp, level, bounty_xp, updated_at
)
SELECT
  guild_id,
  user_id,
  total_xp::bigint,
  FLOOR(SQRT(GREATEST(0, total_xp)::numeric / 100.0))::int,
  total_xp::bigint,
  updated_at
FROM public.learning_member_xp
ON CONFLICT (guild_id, user_id) DO UPDATE SET
  total_xp = GREATEST(public.member_xp_levels.total_xp, EXCLUDED.total_xp),
  bounty_xp = GREATEST(public.member_xp_levels.bounty_xp, EXCLUDED.bounty_xp),
  level = FLOOR(SQRT(GREATEST(public.member_xp_levels.total_xp, EXCLUDED.total_xp)::numeric / 100.0))::int,
  updated_at = NOW();

CREATE TABLE IF NOT EXISTS public.guild_level_role_rewards (
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  level INT NOT NULL CHECK (level >= 1),
  role_id TEXT NOT NULL,
  label TEXT,
  PRIMARY KEY (guild_id, level)
);

CREATE TABLE IF NOT EXISTS public.guild_xp_config (
  guild_id TEXT PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  message_xp_min INT NOT NULL DEFAULT 12 CHECK (message_xp_min >= 0),
  message_xp_max INT NOT NULL DEFAULT 20 CHECK (message_xp_max >= message_xp_min),
  message_cooldown_seconds INT NOT NULL DEFAULT 60 CHECK (message_cooldown_seconds >= 0),
  voice_xp_per_minute INT NOT NULL DEFAULT 5 CHECK (voice_xp_per_minute >= 0),
  level_up_channel_id TEXT,
  leaderboard_channel_id TEXT,
  leaderboard_message_id TEXT,
  sticky_leaderboard BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.member_xp_levels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.member_xp_levels FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.member_xp_levels TO postgres;

ALTER TABLE public.guild_level_role_rewards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guild_level_role_rewards FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.guild_level_role_rewards TO postgres;

ALTER TABLE public.guild_xp_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guild_xp_config FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.guild_xp_config TO postgres;
