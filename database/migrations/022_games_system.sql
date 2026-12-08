-- ============================================================================
-- Migration 022: Games System (Tic-Tac-Toe, RPS, Rapid Trivia)
-- Adds durable storage for interactive Discord button-based mini-games,
-- wager escrow tracking, player stats with daily IST cap tracking,
-- and Row Level Security.
-- ============================================================================

-- 1. Create game_sessions table
CREATE TABLE IF NOT EXISTS public.game_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  game_type TEXT NOT NULL CHECK (game_type IN ('tictactoe', 'rps', 'trivia')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'completed', 'cancelled', 'expired')),
  host_user_id TEXT NOT NULL,
  opponent_user_id TEXT,
  current_turn_user_id TEXT,
  winner_user_id TEXT,
  bet_amount BIGINT NOT NULL DEFAULT 0 CHECK (bet_amount >= 0),
  escrow_locked BOOLEAN NOT NULL DEFAULT FALSE,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_game_sessions_status_expires
  ON public.game_sessions (status, expires_at)
  WHERE status IN ('pending', 'active');

CREATE INDEX IF NOT EXISTS idx_game_sessions_guild_host
  ON public.game_sessions (guild_id, host_user_id, created_at DESC);

-- 2. Create game_player_stats table
CREATE TABLE IF NOT EXISTS public.game_player_stats (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  games_played INTEGER NOT NULL DEFAULT 0 CHECK (games_played >= 0),
  games_won INTEGER NOT NULL DEFAULT 0 CHECK (games_won >= 0),
  current_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
  best_streak INTEGER NOT NULL DEFAULT 0 CHECK (best_streak >= 0),
  total_bucks_won BIGINT NOT NULL DEFAULT 0 CHECK (total_bucks_won >= 0),
  daily_bucks_earned BIGINT NOT NULL DEFAULT 0 CHECK (daily_bucks_earned >= 0),
  daily_reset_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Kolkata')::date,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id)
);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_player_stats ENABLE ROW LEVEL SECURITY;

-- 4. Revoke untrusted public access (defense in depth)
REVOKE ALL ON TABLE public.game_sessions FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.game_player_stats FROM anon, authenticated, service_role, PUBLIC;

-- 5. Grant table access to postgres application role
GRANT ALL ON TABLE public.game_sessions TO postgres;
GRANT ALL ON TABLE public.game_player_stats TO postgres;
