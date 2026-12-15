-- Rollback: 037_socials_sticky_panels.sql
ALTER TABLE public.guild_social_directory_panels
  DROP COLUMN IF EXISTS sticky_bottom;
