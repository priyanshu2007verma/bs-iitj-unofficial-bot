-- Migration: 037_socials_sticky_panels.sql
-- Description: Keep Dual GitHub & LinkedIn Directory Panels sticky at the bottom of the directory channel.

ALTER TABLE public.guild_social_directory_panels
  ADD COLUMN IF NOT EXISTS sticky_bottom BOOLEAN NOT NULL DEFAULT TRUE;
