-- ============================================================================
-- Migration 021: Membership Verification Campaign System
-- Adds durable storage for 7-day membership confirmation campaign,
-- member responses, DM delivery tracking, daily public reminders,
-- and Row Level Security.
-- ============================================================================

-- 1. Create membership_campaigns table
CREATE TABLE IF NOT EXISTS public.membership_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'deadline_reached', 'completed', 'cancelled')),
  announcement_channel_id TEXT,
  announcement_message_id TEXT,
  general_channel_id TEXT,
  started_at TIMESTAMPTZ,
  deadline_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  total_eligible INTEGER NOT NULL DEFAULT 0,
  total_exempt INTEGER NOT NULL DEFAULT 0,
  total_confirmed INTEGER NOT NULL DEFAULT 0,
  total_declined INTEGER NOT NULL DEFAULT 0,
  total_removed_non_response INTEGER NOT NULL DEFAULT 0,
  total_failed_dms INTEGER NOT NULL DEFAULT 0,
  total_failed_removals INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- At most one active, draft, or deadline_reached campaign per guild
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_membership_campaign 
  ON public.membership_campaigns (guild_id) 
  WHERE status IN ('draft', 'active', 'deadline_reached');

CREATE INDEX IF NOT EXISTS idx_mc_guild_status 
  ON public.membership_campaigns (guild_id, status);

-- 2. Create membership_campaign_members table
CREATE TABLE IF NOT EXISTS public.membership_campaign_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.membership_campaigns(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_tag TEXT NOT NULL,
  is_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  exemption_reason TEXT,
  dm_delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (dm_delivery_status IN ('pending', 'delivered', 'failed')),
  dm_delivery_error TEXT,
  dm_message_id TEXT,
  dm_channel_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'declined', 'removed_non_response', 'exempt')),
  responded_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  declined_at TIMESTAMPTZ,
  announced_in_general BOOLEAN NOT NULL DEFAULT FALSE,
  announced_in_general_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  removal_status TEXT CHECK (removal_status IN ('success', 'failed', 'skipped')),
  removal_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_campaign_member UNIQUE (campaign_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_mcm_campaign_status 
  ON public.membership_campaign_members (campaign_id, status);

CREATE INDEX IF NOT EXISTS idx_mcm_campaign_dm 
  ON public.membership_campaign_members (campaign_id, dm_delivery_status);

CREATE INDEX IF NOT EXISTS idx_mcm_campaign_user 
  ON public.membership_campaign_members (campaign_id, user_id);

CREATE INDEX IF NOT EXISTS idx_mcm_guild_user 
  ON public.membership_campaign_members (guild_id, user_id);

-- 3. Create membership_campaign_reminders table
CREATE TABLE IF NOT EXISTS public.membership_campaign_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.membership_campaigns(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  day_index INTEGER NOT NULL CHECK (day_index BETWEEN 0 AND 7),
  scheduled_at TIMESTAMPTZ NOT NULL,
  published_at TIMESTAMPTZ,
  message_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'failed', 'cancelled')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_campaign_reminder UNIQUE (campaign_id, day_index)
);

CREATE INDEX IF NOT EXISTS idx_mcr_campaign_status 
  ON public.membership_campaign_reminders (campaign_id, status);

CREATE INDEX IF NOT EXISTS idx_mcr_scheduled_status 
  ON public.membership_campaign_reminders (scheduled_at, status);

-- 4. Enable Row Level Security (RLS) on all campaign tables
ALTER TABLE public.membership_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membership_campaign_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membership_campaign_reminders ENABLE ROW LEVEL SECURITY;

-- 5. Revoke untrusted public access (defense in depth)
REVOKE ALL ON TABLE public.membership_campaigns FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.membership_campaign_members FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.membership_campaign_reminders FROM anon, authenticated, service_role, PUBLIC;

-- 6. Grant table access to postgres application role
GRANT ALL ON TABLE public.membership_campaigns TO postgres;
GRANT ALL ON TABLE public.membership_campaign_members TO postgres;
GRANT ALL ON TABLE public.membership_campaign_reminders TO postgres;
