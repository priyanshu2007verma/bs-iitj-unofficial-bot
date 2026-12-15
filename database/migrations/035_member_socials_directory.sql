-- Migration: 035_member_socials_directory.sql
-- Description: Aesthetic Dual GitHub & LinkedIn Directory Panel System.

CREATE TABLE IF NOT EXISTS public.member_social_profiles (
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(32) NOT NULL,
  github_username VARCHAR(64),
  github_url TEXT,
  linkedin_slug VARCHAR(120),
  linkedin_url TEXT,
  headline VARCHAR(120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_member_social_profiles_guild_updated
  ON public.member_social_profiles (guild_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.guild_social_directory_panels (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  channel_id VARCHAR(32) NOT NULL,
  github_message_id VARCHAR(32),
  linkedin_message_id VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.member_social_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.member_social_profiles FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.member_social_profiles TO postgres;

ALTER TABLE public.guild_social_directory_panels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guild_social_directory_panels FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.guild_social_directory_panels TO postgres;
