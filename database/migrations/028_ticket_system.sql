-- Migration: 028_ticket_system.sql
-- Description: Panel-driven Support Ticket System (panels, categories, tickets, and transcripts).

-- 1. Ticket Panels
CREATE TABLE IF NOT EXISTS public.ticket_panels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  channel_id VARCHAR(32),
  discord_message_id VARCHAR(32),
  display_mode VARCHAR(16) NOT NULL DEFAULT 'buttons' CHECK (display_mode IN ('buttons', 'select')),
  title VARCHAR(256) NOT NULL DEFAULT 'Support & Help Desk',
  description TEXT NOT NULL DEFAULT 'Select the category below that best matches your issue. Please open one ticket per issue.',
  embed_color VARCHAR(16) NOT NULL DEFAULT '#5865F2',
  transcript_channel_id VARCHAR(32),
  max_open_per_user INT NOT NULL DEFAULT 1 CHECK (max_open_per_user BETWEEN 1 AND 5),
  categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ticket_panels_guild
  ON public.ticket_panels (guild_id, created_at DESC);

-- 2. Support Tickets
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  ticket_number INT NOT NULL,
  panel_id UUID REFERENCES public.ticket_panels(id) ON DELETE SET NULL,
  category_key VARCHAR(64) NOT NULL,
  category_label VARCHAR(100) NOT NULL,
  channel_id VARCHAR(32) NOT NULL UNIQUE,
  opener_id VARCHAR(32) NOT NULL,
  claimed_by VARCHAR(32),
  status VARCHAR(16) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLAIMED', 'CLOSED')),
  subject TEXT,
  transcript_markdown TEXT,
  closed_by VARCHAR(32),
  close_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  UNIQUE (guild_id, ticket_number)
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_guild_status
  ON public.support_tickets (guild_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_opener
  ON public.support_tickets (guild_id, opener_id, status);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.ticket_panels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;

-- 4. Revoke untrusted public access
REVOKE ALL ON TABLE public.ticket_panels FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.support_tickets FROM anon, authenticated, service_role, PUBLIC;

-- 5. Grant access to postgres application role
GRANT ALL ON TABLE public.ticket_panels TO postgres;
GRANT ALL ON TABLE public.support_tickets TO postgres;
GRANT USAGE, SELECT ON SEQUENCE public.support_tickets_id_seq TO postgres;
