-- Rollback: 036_socials_github_enrichment_and_role_ping.sql
ALTER TABLE public.guild_social_directory_panels
  DROP COLUMN IF EXISTS announce_new_links,
  DROP COLUMN IF EXISTS target_role_id;

ALTER TABLE public.member_social_profiles
  DROP COLUMN IF EXISTS last_enriched_at,
  DROP COLUMN IF EXISTS github_followers,
  DROP COLUMN IF EXISTS github_public_repos,
  DROP COLUMN IF EXISTS github_bio,
  DROP COLUMN IF EXISTS github_name,
  DROP COLUMN IF EXISTS github_avatar_url;
