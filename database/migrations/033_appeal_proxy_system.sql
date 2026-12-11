-- Migration: 033_appeal_proxy_system.sql
-- Description: Appeal-Based Proxy Request, Reliability Scoring, and Appeal Review System.

CREATE TABLE IF NOT EXISTS public.proxy_guild_config (
  guild_id VARCHAR(32) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  board_channel_id VARCHAR(32),
  appeal_channel_id VARCHAR(32),
  daily_request_limit INT NOT NULL DEFAULT 3 CHECK (daily_request_limit BETWEEN 1 AND 50),
  daily_claim_limit INT NOT NULL DEFAULT 5 CHECK (daily_claim_limit BETWEEN 1 AND 50),
  no_show_penalty INT NOT NULL DEFAULT 25 CHECK (no_show_penalty BETWEEN 1 AND 100),
  completed_reward INT NOT NULL DEFAULT 5 CHECK (completed_reward BETWEEN 0 AND 50),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.proxy_requests (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  channel_id VARCHAR(32) NOT NULL,
  message_id VARCHAR(32),
  requester_id VARCHAR(32) NOT NULL,
  proxy_user_id VARCHAR(32),
  course VARCHAR(120) NOT NULL,
  slot_label VARCHAR(120) NOT NULL,
  scheduled_for VARCHAR(120),
  note TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'claimed', 'completed', 'no_show', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_proxy_requests_guild_status
  ON public.proxy_requests (guild_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_proxy_requests_guild_requester
  ON public.proxy_requests (guild_id, requester_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.proxy_member_stats (
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(32) NOT NULL,
  reliability_score INT NOT NULL DEFAULT 100 CHECK (reliability_score BETWEEN 0 AND 100),
  completed_count INT NOT NULL DEFAULT 0 CHECK (completed_count >= 0),
  no_show_count INT NOT NULL DEFAULT 0 CHECK (no_show_count >= 0),
  requests_count INT NOT NULL DEFAULT 0 CHECK (requests_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.proxy_appeals (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  request_id BIGINT NOT NULL REFERENCES proxy_requests(id) ON DELETE CASCADE,
  appellant_id VARCHAR(32) NOT NULL,
  reason TEXT NOT NULL,
  proof_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by VARCHAR(32),
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  UNIQUE (request_id)
);

CREATE INDEX IF NOT EXISTS idx_proxy_appeals_guild_status
  ON public.proxy_appeals (guild_id, status, created_at DESC);

ALTER TABLE public.proxy_guild_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_guild_config FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.proxy_guild_config TO postgres;

ALTER TABLE public.proxy_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_requests FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.proxy_requests TO postgres;

ALTER TABLE public.proxy_member_stats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_member_stats FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.proxy_member_stats TO postgres;

ALTER TABLE public.proxy_appeals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_appeals FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.proxy_appeals TO postgres;
