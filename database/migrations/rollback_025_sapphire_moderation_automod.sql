-- Rollback Migration 025: Sapphire Moderation & Auto-Mod
DROP TABLE IF EXISTS public.guild_automod_config;
DROP TABLE IF EXISTS public.moderation_cases;
