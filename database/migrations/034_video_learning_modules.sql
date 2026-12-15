-- Migration: 034_video_learning_modules.sql
-- Description: Aesthetic Video Learning Modules, One-Time Timed Verification Attempts, and XP Ledger.

CREATE TABLE IF NOT EXISTS public.learning_modules (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  channel_id VARCHAR(32) NOT NULL,
  message_id VARCHAR(32),
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  video_url TEXT NOT NULL,
  thumbnail_url TEXT,
  track_tag VARCHAR(64) NOT NULL DEFAULT 'general',
  requirement_type VARCHAR(16) NOT NULL DEFAULT 'optional'
    CHECK (requirement_type IN ('mandatory', 'optional')),
  target_role_id VARCHAR(32),
  xp_reward INT NOT NULL DEFAULT 50 CHECK (xp_reward >= 0),
  bucks_reward INT NOT NULL DEFAULT 25 CHECK (bucks_reward >= 0),
  time_limit_seconds INT NOT NULL DEFAULT 60 CHECK (time_limit_seconds BETWEEN 15 AND 600),
  questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_learning_modules_guild_created
  ON public.learning_modules (guild_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.learning_module_attempts (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  module_id BIGINT NOT NULL REFERENCES learning_modules(id) ON DELETE CASCADE,
  user_id VARCHAR(32) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'passed', 'failed', 'expired')),
  score INT NOT NULL DEFAULT 0 CHECK (score >= 0),
  total_questions INT NOT NULL DEFAULT 0 CHECK (total_questions >= 0),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  rewards_granted BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (module_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_learning_attempts_guild_user
  ON public.learning_module_attempts (guild_id, user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.learning_member_xp (
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(32) NOT NULL,
  total_xp INT NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id)
);

ALTER TABLE public.learning_modules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.learning_modules FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.learning_modules TO postgres;

ALTER TABLE public.learning_module_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.learning_module_attempts FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.learning_module_attempts TO postgres;

ALTER TABLE public.learning_member_xp ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.learning_member_xp FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.learning_member_xp TO postgres;
