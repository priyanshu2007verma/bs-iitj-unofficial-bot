-- Rollback Migration 026: Server Logging, Welcome/Goodbye, and Sticky Messages
DROP TABLE IF EXISTS public.channel_sticky_messages;
DROP TABLE IF EXISTS public.guild_welcome_config;
DROP TABLE IF EXISTS public.guild_logging_config;
