-- Migration: 038_project_showcase.sql
-- Description: Project Showcase & Builder Bounty System with auto-threads, upvotes, and sticky launcher.

CREATE TABLE IF NOT EXISTS public.guild_project_showcase_config (
  guild_id TEXT PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  launcher_message_id TEXT,
  xp_reward INT NOT NULL DEFAULT 150 CHECK (xp_reward >= 0),
  bucks_reward INT NOT NULL DEFAULT 60 CHECK (bucks_reward >= 0),
  cooldown_hours INT NOT NULL DEFAULT 168 CHECK (cooldown_hours >= 0),
  require_approval BOOLEAN NOT NULL DEFAULT FALSE,
  sticky_launcher BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.project_showcases (
  id SERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  thread_id TEXT,
  title TEXT NOT NULL,
  stack TEXT NOT NULL,
  project_url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  summary TEXT NOT NULL,
  cover_image_url TEXT,
  github_stars INT,
  github_language TEXT,
  github_owner_avatar TEXT,
  status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('pending', 'published', 'rejected')),
  upvotes_count INT NOT NULL DEFAULT 0 CHECK (upvotes_count >= 0),
  rewards_granted BOOLEAN NOT NULL DEFAULT FALSE,
  xp_awarded INT NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  bucks_awarded INT NOT NULL DEFAULT 0 CHECK (bucks_awarded >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (guild_id, normalized_url)
);

CREATE INDEX IF NOT EXISTS idx_project_showcases_guild_created
  ON public.project_showcases (guild_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_showcases_guild_user_rewards
  ON public.project_showcases (guild_id, user_id, rewards_granted, created_at DESC);

CREATE TABLE IF NOT EXISTS public.project_showcase_upvotes (
  project_id INT NOT NULL REFERENCES project_showcases(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, user_id)
);

ALTER TABLE public.guild_project_showcase_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guild_project_showcase_config FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.guild_project_showcase_config TO postgres;

ALTER TABLE public.project_showcases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_showcases FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.project_showcases TO postgres;

ALTER TABLE public.project_showcase_upvotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_showcase_upvotes FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.project_showcase_upvotes TO postgres;
