-- ============================================================================
-- Migration 018: Voice Channel Rotation Punishment System
-- Adds durable storage for owner-restricted voice rotation moderation,
-- audit logs, partial unique active index, and Row Level Security.
-- ============================================================================

-- 1. Create voice channel rotation punishments table
CREATE TABLE IF NOT EXISTS public.voice_channel_punishments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  initiating_owner_id TEXT NOT NULL,
  ordered_channel_ids JSONB NOT NULL,
  current_channel_index INTEGER NOT NULL DEFAULT 0,
  channel_interval_seconds INTEGER NOT NULL DEFAULT 120,
  remaining_channel_seconds INTEGER NOT NULL DEFAULT 120,
  current_channel_start_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  overall_duration_seconds INTEGER NOT NULL,
  overall_deadline_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
  cancellation_reason TEXT,
  execution_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Partial unique index: Allow at most one 'active' or 'paused' punishment per target in a guild.
-- Historical 'completed' and 'cancelled' punishments are preserved without collision.
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_or_paused_voice_punishment 
  ON public.voice_channel_punishments (guild_id, target_user_id) 
  WHERE status IN ('active', 'paused');

-- Supporting query indexes
CREATE INDEX IF NOT EXISTS idx_vcp_guild_status 
  ON public.voice_channel_punishments (guild_id, status);

CREATE INDEX IF NOT EXISTS idx_vcp_status 
  ON public.voice_channel_punishments (status);

CREATE INDEX IF NOT EXISTS idx_vcp_paused_deadline 
  ON public.voice_channel_punishments (overall_deadline_at) 
  WHERE status = 'paused';

CREATE INDEX IF NOT EXISTS idx_vcp_lease 
  ON public.voice_channel_punishments (execution_owner, lease_expires_at);

-- 3. Create voice channel punishment audit logs table
CREATE TABLE IF NOT EXISTS public.voice_channel_punishment_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  punishment_id UUID REFERENCES public.voice_channel_punishments(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('start', 'pause', 'resume', 'channel_move', 'complete', 'stop', 'error')),
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vcp_audit_punishment_id 
  ON public.voice_channel_punishment_audit_logs (punishment_id);

CREATE INDEX IF NOT EXISTS idx_vcp_audit_guild_target 
  ON public.voice_channel_punishment_audit_logs (guild_id, target_user_id);

-- 4. Enable Row Level Security (RLS) on both tables
ALTER TABLE public.voice_channel_punishments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_channel_punishment_audit_logs ENABLE ROW LEVEL SECURITY;

-- Revoke permissions from untrusted roles (defense in depth)
REVOKE ALL ON TABLE public.voice_channel_punishments FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.voice_channel_punishment_audit_logs FROM anon, authenticated, service_role, PUBLIC;
