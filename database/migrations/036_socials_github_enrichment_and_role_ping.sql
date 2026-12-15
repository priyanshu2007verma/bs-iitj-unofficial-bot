-- Migration: 036_socials_github_enrichment_and_role_ping.sql
-- Description: Add GitHub profile metadata enrichment and target role spotlight pings for Socials Directory.

ALTER TABLE public.member_social_profiles
  ADD COLUMN IF NOT EXISTS github_avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS github_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS github_bio TEXT,
  ADD COLUMN IF NOT EXISTS github_public_repos INT,
  ADD COLUMN IF NOT EXISTS github_followers INT,
  ADD COLUMN IF NOT EXISTS last_enriched_at TIMESTAMPTZ;

ALTER TABLE public.guild_social_directory_panels
  ADD COLUMN IF NOT EXISTS target_role_id TEXT,
  ADD COLUMN IF NOT EXISTS announce_new_links BOOLEAN NOT NULL DEFAULT TRUE;
