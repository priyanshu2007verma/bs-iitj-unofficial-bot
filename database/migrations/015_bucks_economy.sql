-- Migration: 015_bucks_economy.sql
-- Description: Production-ready virtual currency system (Bucks B$) schema, transactions ledger, admin audit log, and atomic procedures.

-- 1. User Balances
CREATE TABLE IF NOT EXISTS bucks_balances (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  balance BIGINT NOT NULL DEFAULT 250,
  last_daily_at TIMESTAMPTZ,
  last_work_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id),
  CONSTRAINT check_balance_non_negative CHECK (balance >= 0)
);

CREATE INDEX IF NOT EXISTS idx_bucks_balances_guild_balance ON bucks_balances(guild_id, balance DESC);

-- 2. Transaction Ledger
CREATE TABLE IF NOT EXISTS bucks_transactions (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL,
  sender_id TEXT,
  recipient_id TEXT,
  amount BIGINT NOT NULL,
  type TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT check_transaction_amount_positive CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_bucks_transactions_guild_created ON bucks_transactions(guild_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bucks_transactions_guild_sender ON bucks_transactions(guild_id, sender_id);
CREATE INDEX IF NOT EXISTS idx_bucks_transactions_guild_recipient ON bucks_transactions(guild_id, recipient_id);

-- 3. Owner Admin Audit Log
CREATE TABLE IF NOT EXISTS bucks_admin_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL,
  admin_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  amount BIGINT NOT NULL,
  operation TEXT NOT NULL,
  reason TEXT NOT NULL,
  resulting_balance BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT check_audit_amount_non_negative CHECK (amount >= 0)
);

CREATE INDEX IF NOT EXISTS idx_bucks_admin_audit_guild_created ON bucks_admin_audit_logs(guild_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bucks_admin_audit_admin_id ON bucks_admin_audit_logs(admin_id);
CREATE INDEX IF NOT EXISTS idx_bucks_admin_audit_target_id ON bucks_admin_audit_logs(target_id);

-- 4. Atomic Daily Reward Claim
CREATE OR REPLACE FUNCTION fn_bucks_claim_daily(
  p_guild_id TEXT,
  p_user_id TEXT,
  p_reward_amount BIGINT DEFAULT 100,
  p_cooldown_seconds INT DEFAULT 86400
)
RETURNS TABLE (
  success BOOLEAN,
  remaining_seconds INT,
  new_balance BIGINT,
  claimed_amount BIGINT
) AS $$
DECLARE
  v_current_balance BIGINT;
  v_last_daily TIMESTAMPTZ;
  v_elapsed INT;
  v_rem INT;
BEGIN
  -- Ensure row exists with default starting balance 250
  INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_user_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  -- Lock row for update
  SELECT balance, last_daily_at
  INTO v_current_balance, v_last_daily
  FROM bucks_balances
  WHERE guild_id = p_guild_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_last_daily IS NOT NULL THEN
    v_elapsed := EXTRACT(EPOCH FROM (NOW() - v_last_daily))::INT;
    IF v_elapsed < p_cooldown_seconds THEN
      v_rem := p_cooldown_seconds - v_elapsed;
      RETURN QUERY SELECT FALSE, v_rem, v_current_balance, 0::BIGINT;
      RETURN;
    END IF;
  END IF;

  -- Eligible for claim
  v_current_balance := v_current_balance + p_reward_amount;

  UPDATE bucks_balances
  SET balance = v_current_balance,
      last_daily_at = NOW(),
      updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_user_id;

  INSERT INTO bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (p_guild_id, NULL, p_user_id, p_reward_amount, 'DAILY', 'Daily reward claim');

  RETURN QUERY SELECT TRUE, 0, v_current_balance, p_reward_amount;
END;
$$ LANGUAGE plpgsql;

-- 5. Atomic Work Reward Claim
CREATE OR REPLACE FUNCTION fn_bucks_claim_work(
  p_guild_id TEXT,
  p_user_id TEXT,
  p_reward_amount BIGINT,
  p_cooldown_seconds INT DEFAULT 3600
)
RETURNS TABLE (
  success BOOLEAN,
  remaining_seconds INT,
  new_balance BIGINT,
  claimed_amount BIGINT
) AS $$
DECLARE
  v_current_balance BIGINT;
  v_last_work TIMESTAMPTZ;
  v_elapsed INT;
  v_rem INT;
BEGIN
  -- Ensure row exists with default starting balance 250
  INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_user_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  -- Lock row for update
  SELECT balance, last_work_at
  INTO v_current_balance, v_last_work
  FROM bucks_balances
  WHERE guild_id = p_guild_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_last_work IS NOT NULL THEN
    v_elapsed := EXTRACT(EPOCH FROM (NOW() - v_last_work))::INT;
    IF v_elapsed < p_cooldown_seconds THEN
      v_rem := p_cooldown_seconds - v_elapsed;
      RETURN QUERY SELECT FALSE, v_rem, v_current_balance, 0::BIGINT;
      RETURN;
    END IF;
  END IF;

  -- Eligible for claim
  v_current_balance := v_current_balance + p_reward_amount;

  UPDATE bucks_balances
  SET balance = v_current_balance,
      last_work_at = NOW(),
      updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_user_id;

  INSERT INTO bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (p_guild_id, NULL, p_user_id, p_reward_amount, 'WORK', 'Work reward claim');

  RETURN QUERY SELECT TRUE, 0, v_current_balance, p_reward_amount;
END;
$$ LANGUAGE plpgsql;

-- 6. Atomic Transfer
CREATE OR REPLACE FUNCTION fn_bucks_transfer(
  p_guild_id TEXT,
  p_sender_id TEXT,
  p_recipient_id TEXT,
  p_amount BIGINT
)
RETURNS TABLE (
  sender_balance BIGINT,
  recipient_balance BIGINT
) AS $$
DECLARE
  v_sender_bal BIGINT;
  v_recipient_bal BIGINT;
BEGIN
  IF p_sender_id = p_recipient_id THEN
    RAISE EXCEPTION 'SELF_TRANSFER_NOT_ALLOWED';
  END IF;

  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  -- Ensure rows exist for both sender and recipient
  INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_sender_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_recipient_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  -- Lock both rows in deterministic order to prevent deadlocks
  IF p_sender_id < p_recipient_id THEN
    SELECT balance INTO v_sender_bal FROM bucks_balances WHERE guild_id = p_guild_id AND user_id = p_sender_id FOR UPDATE;
    SELECT balance INTO v_recipient_bal FROM bucks_balances WHERE guild_id = p_guild_id AND user_id = p_recipient_id FOR UPDATE;
  ELSE
    SELECT balance INTO v_recipient_bal FROM bucks_balances WHERE guild_id = p_guild_id AND user_id = p_recipient_id FOR UPDATE;
    SELECT balance INTO v_sender_bal FROM bucks_balances WHERE guild_id = p_guild_id AND user_id = p_sender_id FOR UPDATE;
  END IF;

  IF v_sender_bal < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_BALANCE';
  END IF;

  v_sender_bal := v_sender_bal - p_amount;
  v_recipient_bal := v_recipient_bal + p_amount;

  UPDATE bucks_balances
  SET balance = v_sender_bal, updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_sender_id;

  UPDATE bucks_balances
  SET balance = v_recipient_bal, updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_recipient_id;

  INSERT INTO bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (p_guild_id, p_sender_id, p_recipient_id, p_amount, 'TRANSFER', 'Member payment');

  RETURN QUERY SELECT v_sender_bal, v_recipient_bal;
END;
$$ LANGUAGE plpgsql;

-- 7. Atomic Owner Admin Adjustment
CREATE OR REPLACE FUNCTION fn_bucks_admin_adjust(
  p_guild_id TEXT,
  p_admin_id TEXT,
  p_target_id TEXT,
  p_amount BIGINT,
  p_operation TEXT,
  p_reason TEXT
)
RETURNS BIGINT AS $$
DECLARE
  v_bal BIGINT;
BEGIN
  IF p_operation IN ('ADD', 'REMOVE') AND p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  IF p_operation = 'SET' AND p_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  -- Ensure target row exists
  INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_target_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  SELECT balance INTO v_bal
  FROM bucks_balances
  WHERE guild_id = p_guild_id AND user_id = p_target_id
  FOR UPDATE;

  IF p_operation = 'ADD' THEN
    v_bal := v_bal + p_amount;
  ELSIF p_operation = 'REMOVE' THEN
    IF v_bal < p_amount THEN
      RAISE EXCEPTION 'INSUFFICIENT_BALANCE';
    END IF;
    v_bal := v_bal - p_amount;
  ELSIF p_operation = 'SET' THEN
    v_bal := p_amount;
  ELSIF p_operation = 'GIVE_ME' THEN
    v_bal := v_bal + p_amount;
  ELSE
    RAISE EXCEPTION 'UNKNOWN_OPERATION';
  END IF;

  UPDATE bucks_balances
  SET balance = v_bal, updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_target_id;

  INSERT INTO bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (
    p_guild_id,
    CASE WHEN p_operation = 'REMOVE' THEN p_target_id ELSE p_admin_id END,
    CASE WHEN p_operation = 'REMOVE' THEN NULL ELSE p_target_id END,
    p_amount,
    'ADMIN_' || p_operation,
    p_reason
  );

  INSERT INTO bucks_admin_audit_logs (
    guild_id, admin_id, target_id, amount, operation, reason, resulting_balance
  )
  VALUES (
    p_guild_id, p_admin_id, p_target_id, p_amount, p_operation, p_reason, v_bal
  );

  RETURN v_bal;
END;
$$ LANGUAGE plpgsql;
