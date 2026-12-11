-- Rollback: 033_appeal_proxy_system.sql
DROP TABLE IF EXISTS public.proxy_appeals CASCADE;
DROP TABLE IF EXISTS public.proxy_member_stats CASCADE;
DROP TABLE IF EXISTS public.proxy_requests CASCADE;
DROP TABLE IF EXISTS public.proxy_guild_config CASCADE;
