-- Rollback Migration 024: Dashboard Control Panel
DROP TABLE IF EXISTS public.dashboard_audit_logs;
DROP TABLE IF EXISTS public.dashboard_custom_messages;
DROP TABLE IF EXISTS public.guild_module_settings;
DROP TABLE IF EXISTS public.guild_command_rules;
