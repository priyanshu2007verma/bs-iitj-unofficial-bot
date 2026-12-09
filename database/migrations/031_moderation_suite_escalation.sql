-- Migration: 031_moderation_suite_escalation.sql
-- Description: Expand moderation_cases for log message tracking & soft-deletes, add user_notes, temp_punishments, and warning escalation rules.

-- 1. Expand moderation_cases
ALTER TABLE public.moderation_cases
  DROP CONSTRAINT IF EXISTS moderation_cases_action_check;

ALTER TABLE public.moderation_cases
  ADD CONSTRAINT moderation_cases_action_check CHECK (
    action IN (
      'WARN',
      'TIMEOUT',
      'UNTIMEOUT',
      'KICK',
      'BAN',
      'UNBAN',
      'SOFTBAN',
      'TEMPBAN',
      'TEMPROLE',
      'PURGE',
      'LOCK',
      'UNLOCK',
      'SLOWMODE',
      'NUKE',
      'VKICK',
      'VMOVE',
      'AUTOMOD_DELETE',
      'AUTOMOD_WARN',
      'AUTOMOD_TIMEOUT'
    )
  );

ALTER TABLE public.moderation_cases
  ADD COLUMN IF NOT EXISTS log_channel_id VARCHAR(32),
  ADD COLUMN IF NOT EXISTS log_message_id VARCHAR(32),
  ADD COLUMN IF NOT EXISTS deleted BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Add configurable warning escalation rules to guild_automod_config
ALTER TABLE public.guild_automod_config
  ADD COLUMN IF NOT EXISTS escalation_rules JSONB NOT NULL DEFAULT '[{"threshold":3,"action":"TIMEOUT","duration":"1h"},{"threshold":5,"action":"TIMEOUT","duration":"24h"},{"threshold":10,"action":"KICK"},{"threshold":15,"action":"BAN"}]'::jsonb;

-- 3. Staff Notes on Users
CREATE TABLE IF NOT EXISTS public.user_notes (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(32) NOT NULL,
  author_id VARCHAR(32) NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_notes_guild_user
  ON public.user_notes (guild_id, user_id, created_at DESC);

-- 4. Temporary Punishments (tempbans & temproles)
CREATE TABLE IF NOT EXISTS public.temp_punishments (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(32) NOT NULL,
  moderator_id VARCHAR(32) NOT NULL,
  type VARCHAR(16) NOT NULL CHECK (type IN ('TEMPBAN', 'TEMPROLE')),
  role_id VARCHAR(32),
  case_number INT,
  reason TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_temp_punishments_due
  ON public.temp_punishments (completed, expires_at)
  WHERE completed = FALSE;

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.user_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.temp_punishments ENABLE ROW LEVEL SECURITY;

-- 6. Revoke untrusted public access
REVOKE ALL ON TABLE public.user_notes FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.temp_punishments FROM anon, authenticated, service_role, PUBLIC;

-- 7. Grant access to postgres application role
GRANT ALL ON TABLE public.user_notes TO postgres;
GRANT ALL ON TABLE public.temp_punishments TO postgres;
GRANT USAGE, SELECT ON SEQUENCE public.user_notes_id_seq TO postgres;
GRANT USAGE, SELECT ON SEQUENCE public.temp_punishments_id_seq TO postgres;
