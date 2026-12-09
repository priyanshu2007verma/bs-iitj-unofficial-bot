-- Migration: 032_unified_reaction_roles.sql
-- Description: Unified Self-Role Panels supporting Buttons, Emoji Reactions, and Dropdowns with Toggle/Unique/Verify modes.

ALTER TABLE public.dashboard_custom_messages
  ADD COLUMN IF NOT EXISTS input_type VARCHAR(16) NOT NULL DEFAULT 'buttons'
    CHECK (input_type IN ('buttons', 'reactions', 'dropdown')),
  ADD COLUMN IF NOT EXISTS mode VARCHAR(16) NOT NULL DEFAULT 'toggle'
    CHECK (mode IN ('toggle', 'unique', 'verify'));

CREATE TABLE IF NOT EXISTS public.reaction_role_panels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL DEFAULT 'Reaction Roles',
  channel_id VARCHAR(32) NOT NULL,
  message_id VARCHAR(32) NOT NULL,
  input_type VARCHAR(16) NOT NULL DEFAULT 'reactions' CHECK (input_type IN ('buttons', 'reactions', 'dropdown')),
  mode VARCHAR(16) NOT NULL DEFAULT 'toggle' CHECK (mode IN ('toggle', 'unique', 'verify')),
  mappings JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (guild_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_reaction_role_panels_guild
  ON public.reaction_role_panels (guild_id, created_at DESC);

ALTER TABLE public.reaction_role_panels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reaction_role_panels FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.reaction_role_panels TO postgres;
