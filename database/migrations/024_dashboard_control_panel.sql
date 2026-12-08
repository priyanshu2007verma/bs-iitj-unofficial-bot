-- Migration: 024_dashboard_control_panel.sql
-- Description: Sapphire-style Control Panel tables (command rules, module settings, custom messages, audit logs).

-- 1. Per-guild command rules (toggles, role/channel allowlists, cooldowns)
CREATE TABLE IF NOT EXISTS public.guild_command_rules (
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  command_name VARCHAR(64) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allowed_role_ids TEXT[] NOT NULL DEFAULT '{}',
  allowed_channel_ids TEXT[] NOT NULL DEFAULT '{}',
  cooldown_seconds INT NOT NULL DEFAULT 0 CHECK (cooldown_seconds >= 0),
  updated_by VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, command_name)
);

-- 2. Per-guild module settings (channel bindings, welcome template, economy/automod toggles)
CREATE TABLE IF NOT EXISTS public.guild_module_settings (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Custom embed + interactive button messages
CREATE TABLE IF NOT EXISTS public.dashboard_custom_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  channel_id VARCHAR(32),
  discord_message_id VARCHAR(32),
  payload JSONB NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dashboard_custom_messages_guild
  ON public.dashboard_custom_messages (guild_id, updated_at DESC);

-- 4. Dashboard audit logs
CREATE TABLE IF NOT EXISTS public.dashboard_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL,
  actor_id VARCHAR(32) NOT NULL,
  actor_tag VARCHAR(100) NOT NULL,
  action VARCHAR(80) NOT NULL,
  target VARCHAR(120),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dashboard_audit_logs_guild_created
  ON public.dashboard_audit_logs (guild_id, created_at DESC);

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.guild_command_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guild_module_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_custom_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_audit_logs ENABLE ROW LEVEL SECURITY;

-- 6. Revoke untrusted public access
REVOKE ALL ON TABLE public.guild_command_rules FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.guild_module_settings FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.dashboard_custom_messages FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.dashboard_audit_logs FROM anon, authenticated, service_role, PUBLIC;

-- 7. Grant table access to postgres application role
GRANT ALL ON TABLE public.guild_command_rules TO postgres;
GRANT ALL ON TABLE public.guild_module_settings TO postgres;
GRANT ALL ON TABLE public.dashboard_custom_messages TO postgres;
GRANT ALL ON TABLE public.dashboard_audit_logs TO postgres;
GRANT USAGE, SELECT ON SEQUENCE public.dashboard_audit_logs_id_seq TO postgres;
