-- Migration: 026_sapphire_logging_welcome_sticky.sql
-- Description: Sapphire-replacement Server Audit Logging, Welcome/Goodbye Messages, and Sticky Messages.

-- 1. Guild Logging Config
CREATE TABLE IF NOT EXISTS public.guild_logging_config (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  message_log_channel_id VARCHAR(32),
  member_log_channel_id VARCHAR(32),
  voice_log_channel_id VARCHAR(32),
  server_log_channel_id VARCHAR(32),
  ignored_channel_ids TEXT[] NOT NULL DEFAULT '{}',
  enabled_events JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Guild Welcome / Goodbye Config
CREATE TABLE IF NOT EXISTS public.guild_welcome_config (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  welcome_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  welcome_channel_id VARCHAR(32),
  welcome_message TEXT NOT NULL DEFAULT 'Welcome {user.mention} to **{server}**! You are member #{memberCount}.',
  welcome_embed JSONB NOT NULL DEFAULT '{}'::jsonb,
  goodbye_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  goodbye_channel_id VARCHAR(32),
  goodbye_message TEXT NOT NULL DEFAULT '**{user.tag}** has left **{server}**. ({memberCount} members remaining)',
  goodbye_embed JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Channel Sticky Messages
CREATE TABLE IF NOT EXISTS public.channel_sticky_messages (
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  channel_id VARCHAR(32) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  title VARCHAR(256),
  content TEXT NOT NULL,
  embed_color VARCHAR(16) DEFAULT '#5865F2',
  message_interval INT NOT NULL DEFAULT 5 CHECK (message_interval BETWEEN 1 AND 50),
  cooldown_seconds INT NOT NULL DEFAULT 15 CHECK (cooldown_seconds BETWEEN 5 AND 300),
  last_sticky_message_id VARCHAR(32),
  created_by VARCHAR(32) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, channel_id)
);

-- 4. Enable Row Level Security (RLS)
ALTER TABLE public.guild_logging_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guild_welcome_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_sticky_messages ENABLE ROW LEVEL SECURITY;

-- 5. Revoke untrusted public access
REVOKE ALL ON TABLE public.guild_logging_config FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.guild_welcome_config FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.channel_sticky_messages FROM anon, authenticated, service_role, PUBLIC;

-- 6. Grant access to postgres application role
GRANT ALL ON TABLE public.guild_logging_config TO postgres;
GRANT ALL ON TABLE public.guild_welcome_config TO postgres;
GRANT ALL ON TABLE public.channel_sticky_messages TO postgres;
