-- Migration: 019_bucks_marketplace.sql
-- Description: Bucks Marketplace 2.0 schema, inventory, purchases state machine, redemptions, customizations, and atomic purchase procedures.

-- 1. Purchases Table
CREATE TABLE IF NOT EXISTS public.bucks_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  price BIGINT NOT NULL,
  status TEXT NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  claim_token TEXT,
  lease_expires_at TIMESTAMPTZ,
  delivery_metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT check_purchase_price_positive CHECK (price > 0),
  CONSTRAINT check_purchase_status_valid CHECK (status IN ('pending', 'processing', 'delivered', 'delivery_failed', 'refund_pending', 'refunded'))
);

CREATE INDEX IF NOT EXISTS idx_bucks_purchases_user ON public.bucks_purchases(guild_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bucks_purchases_status ON public.bucks_purchases(status);
CREATE INDEX IF NOT EXISTS idx_bucks_purchases_reconciliation ON public.bucks_purchases(status, lease_expires_at) WHERE status IN ('pending', 'processing');
CREATE UNIQUE INDEX IF NOT EXISTS uq_bucks_purchases_active_item ON public.bucks_purchases(guild_id, user_id, item_id) WHERE status IN ('pending', 'processing');

-- 2. Inventory Table
CREATE TABLE IF NOT EXISTS public.bucks_inventory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_bucks_inventory_user_item UNIQUE (guild_id, user_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_bucks_inventory_user ON public.bucks_inventory(guild_id, user_id);

-- 3. Item Customizations Table
CREATE TABLE IF NOT EXISTS public.bucks_item_customizations (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  customization_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, user_id, item_id)
);

-- 4. Redemptions Table (e.g. Hall of Fame)
CREATE TABLE IF NOT EXISTS public.bucks_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  purchase_id UUID NOT NULL REFERENCES public.bucks_purchases(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_submission',
  message TEXT,
  achievement TEXT,
  admin_notes TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  published_message_id TEXT,
  publication_attempt_id TEXT,
  publication_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT check_redemption_status_valid CHECK (status IN ('pending_submission', 'pending_approval', 'approved', 'rejected', 'published'))
);

CREATE INDEX IF NOT EXISTS idx_bucks_redemptions_guild_status ON public.bucks_redemptions(guild_id, status);
CREATE INDEX IF NOT EXISTS idx_bucks_redemptions_user ON public.bucks_redemptions(guild_id, user_id);

-- 5. Atomic Instant Purchase Function (e.g. Shiba Charm, Custom Color Flair, Hall of Fame Entitlement)
CREATE OR REPLACE FUNCTION public.fn_bucks_purchase_instant(
  p_guild_id TEXT,
  p_user_id TEXT,
  p_item_id TEXT,
  p_price BIGINT,
  p_idempotency_key TEXT,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  success BOOLEAN,
  purchase_id UUID,
  previous_balance BIGINT,
  new_balance BIGINT,
  error_code TEXT
) AS $$
DECLARE
  v_current_bal BIGINT;
  v_existing_purchase_id UUID;
  v_existing_status TEXT;
  v_active_purchase_id UUID;
  v_new_purchase_id UUID;
BEGIN
  -- 1. Idempotency check: if key exists, return idempotent response
  SELECT id, status INTO v_existing_purchase_id, v_existing_status
  FROM public.bucks_purchases
  WHERE idempotency_key = p_idempotency_key;

  IF v_existing_purchase_id IS NOT NULL THEN
    SELECT balance INTO v_current_bal
    FROM public.bucks_balances
    WHERE guild_id = p_guild_id AND user_id = p_user_id;
    RETURN QUERY SELECT (v_existing_status = 'delivered'), v_existing_purchase_id, v_current_bal, v_current_bal, 'IDEMPOTENT_DUPLICATE';
    RETURN;
  END IF;

  -- 2. Non-stackable check: reject if item is already in inventory
  IF EXISTS (
    SELECT 1 FROM public.bucks_inventory
    WHERE guild_id = p_guild_id AND user_id = p_user_id AND item_id = p_item_id
  ) THEN
    SELECT balance INTO v_current_bal
    FROM public.bucks_balances
    WHERE guild_id = p_guild_id AND user_id = p_user_id;
    RETURN QUERY SELECT FALSE, NULL::UUID, v_current_bal, v_current_bal, 'ALREADY_OWNED';
    RETURN;
  END IF;

  -- 3. Check for existing active/processing purchase for non-stackable items
  SELECT id INTO v_active_purchase_id
  FROM public.bucks_purchases
  WHERE guild_id = p_guild_id AND user_id = p_user_id AND item_id = p_item_id AND status IN ('pending', 'processing');

  IF v_active_purchase_id IS NOT NULL THEN
    SELECT balance INTO v_current_bal
    FROM public.bucks_balances
    WHERE guild_id = p_guild_id AND user_id = p_user_id;
    RETURN QUERY SELECT FALSE, v_active_purchase_id, v_current_bal, v_current_bal, 'PURCHASE_ALREADY_PROCESSING';
    RETURN;
  END IF;

  -- 4. Lock user balance row
  INSERT INTO public.bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_user_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  SELECT balance INTO v_current_bal
  FROM public.bucks_balances
  WHERE guild_id = p_guild_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_current_bal < p_price THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, v_current_bal, v_current_bal, 'INSUFFICIENT_BALANCE';
    RETURN;
  END IF;

  -- 4. Deduct balance atomically
  UPDATE public.bucks_balances
  SET balance = v_current_bal - p_price, updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_user_id;

  -- 5. Record transaction ledger entry
  INSERT INTO public.bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (p_guild_id, p_user_id, NULL, p_price, 'SHOP_PURCHASE', 'Purchase ' || p_item_id);

  -- 6. Insert purchase record (delivered)
  INSERT INTO public.bucks_purchases (guild_id, user_id, item_id, price, status, idempotency_key, delivery_metadata)
  VALUES (p_guild_id, p_user_id, p_item_id, p_price, 'delivered', p_idempotency_key, p_metadata)
  RETURNING id INTO v_new_purchase_id;

  -- 7. Grant to inventory
  INSERT INTO public.bucks_inventory (guild_id, user_id, item_id, quantity)
  VALUES (p_guild_id, p_user_id, p_item_id, 1)
  ON CONFLICT (guild_id, user_id, item_id) DO UPDATE SET quantity = bucks_inventory.quantity + 1, updated_at = NOW();

  -- 8. If hall_of_fame, create redemption record
  IF p_item_id = 'hall_of_fame' THEN
    INSERT INTO public.bucks_redemptions (guild_id, user_id, purchase_id, item_id, status)
    VALUES (p_guild_id, p_user_id, v_new_purchase_id, p_item_id, 'pending_submission');
  END IF;

  RETURN QUERY SELECT TRUE, v_new_purchase_id, v_current_bal, (v_current_bal - p_price), NULL::TEXT;
END;
$$ LANGUAGE plpgsql;

-- 6. Atomic Reservation Function for External Delivery (e.g. VIP Role)
CREATE OR REPLACE FUNCTION public.fn_bucks_purchase_reserve(
  p_guild_id TEXT,
  p_user_id TEXT,
  p_item_id TEXT,
  p_price BIGINT,
  p_idempotency_key TEXT,
  p_metadata JSONB DEFAULT '{}'::jsonb,
  p_claim_token TEXT DEFAULT NULL,
  p_lease_seconds INT DEFAULT 60
)
RETURNS TABLE (
  success BOOLEAN,
  purchase_id UUID,
  previous_balance BIGINT,
  new_balance BIGINT,
  error_code TEXT
) AS $$
DECLARE
  v_current_bal BIGINT;
  v_existing_purchase_id UUID;
  v_existing_status TEXT;
  v_active_purchase_id UUID;
  v_new_purchase_id UUID;
BEGIN
  -- 1. Idempotency check
  SELECT id, status INTO v_existing_purchase_id, v_existing_status
  FROM public.bucks_purchases
  WHERE idempotency_key = p_idempotency_key;

  IF v_existing_purchase_id IS NOT NULL THEN
    SELECT balance INTO v_current_bal
    FROM public.bucks_balances
    WHERE guild_id = p_guild_id AND user_id = p_user_id;
    RETURN QUERY SELECT (v_existing_status IN ('delivered', 'processing')), v_existing_purchase_id, v_current_bal, v_current_bal, 'IDEMPOTENT_DUPLICATE';
    RETURN;
  END IF;

  -- 2. Non-stackable check
  IF EXISTS (
    SELECT 1 FROM public.bucks_inventory
    WHERE guild_id = p_guild_id AND user_id = p_user_id AND item_id = p_item_id
  ) THEN
    SELECT balance INTO v_current_bal
    FROM public.bucks_balances
    WHERE guild_id = p_guild_id AND user_id = p_user_id;
    RETURN QUERY SELECT FALSE, NULL::UUID, v_current_bal, v_current_bal, 'ALREADY_OWNED';
    RETURN;
  END IF;

  -- 3. Check for existing active/processing purchase for this item in this guild
  SELECT id INTO v_active_purchase_id
  FROM public.bucks_purchases
  WHERE guild_id = p_guild_id AND user_id = p_user_id AND item_id = p_item_id AND status IN ('pending', 'processing');

  IF v_active_purchase_id IS NOT NULL THEN
    SELECT balance INTO v_current_bal
    FROM public.bucks_balances
    WHERE guild_id = p_guild_id AND user_id = p_user_id;
    RETURN QUERY SELECT FALSE, v_active_purchase_id, v_current_bal, v_current_bal, 'PURCHASE_ALREADY_PROCESSING';
    RETURN;
  END IF;

  -- 4. Lock user balance row
  INSERT INTO public.bucks_balances (guild_id, user_id, balance, created_at, updated_at)
  VALUES (p_guild_id, p_user_id, 250, NOW(), NOW())
  ON CONFLICT (guild_id, user_id) DO NOTHING;

  SELECT balance INTO v_current_bal
  FROM public.bucks_balances
  WHERE guild_id = p_guild_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_current_bal < p_price THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, v_current_bal, v_current_bal, 'INSUFFICIENT_BALANCE';
    RETURN;
  END IF;

  -- 4. Deduct balance for reservation
  UPDATE public.bucks_balances
  SET balance = v_current_bal - p_price, updated_at = NOW()
  WHERE guild_id = p_guild_id AND user_id = p_user_id;

  -- 5. Record transaction ledger entry
  INSERT INTO public.bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (p_guild_id, p_user_id, NULL, p_price, 'SHOP_PURCHASE', 'Purchase ' || p_item_id);

  -- 6. Insert purchase record in 'processing' status with delivery claim token and lease
  INSERT INTO public.bucks_purchases (
    guild_id, user_id, item_id, price, status, idempotency_key, claim_token, lease_expires_at, delivery_metadata
  )
  VALUES (
    p_guild_id, p_user_id, p_item_id, p_price, 'processing', p_idempotency_key,
    p_claim_token,
    CASE WHEN p_claim_token IS NOT NULL THEN NOW() + (p_lease_seconds || ' seconds')::INTERVAL ELSE NULL END,
    p_metadata
  )
  RETURNING id INTO v_new_purchase_id;

  RETURN QUERY SELECT TRUE, v_new_purchase_id, v_current_bal, (v_current_bal - p_price), NULL::TEXT;
END;
$$ LANGUAGE plpgsql;

-- 7. Atomic Claim Function for Processing Purchases (Lease renewal / Worker Handover)
CREATE OR REPLACE FUNCTION public.fn_bucks_purchase_claim(
  p_purchase_id UUID,
  p_worker_token TEXT,
  p_lease_seconds INT DEFAULT 60
)
RETURNS TABLE (
  success BOOLEAN,
  purchase_id UUID,
  guild_id TEXT,
  user_id TEXT,
  item_id TEXT,
  price BIGINT,
  status TEXT
) AS $$
DECLARE
  v_rec RECORD;
BEGIN
  SELECT * INTO v_rec
  FROM public.bucks_purchases
  WHERE id = p_purchase_id
    AND status IN ('pending', 'processing')
    AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
  FOR UPDATE SKIP LOCKED;

  IF v_rec IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.bucks_purchases
  SET claim_token = p_worker_token,
      lease_expires_at = NOW() + (p_lease_seconds || ' seconds')::INTERVAL,
      updated_at = NOW()
  WHERE id = p_purchase_id;

  RETURN QUERY SELECT TRUE, v_rec.id, v_rec.guild_id, v_rec.user_id, v_rec.item_id, v_rec.price, v_rec.status;
END;
$$ LANGUAGE plpgsql;

-- 8. Atomic Finalization Function (Finalizes or auto-refunds delivery)
CREATE OR REPLACE FUNCTION public.fn_bucks_purchase_finalize(
  p_purchase_id UUID,
  p_success BOOLEAN,
  p_delivery_metadata JSONB DEFAULT '{}'::jsonb,
  p_claim_token TEXT DEFAULT NULL
)
RETURNS TABLE (
  success BOOLEAN,
  final_status TEXT,
  refunded_amount BIGINT
) AS $$
DECLARE
  v_purchase RECORD;
  v_refunded_amount BIGINT := 0;
BEGIN
  SELECT * INTO v_purchase
  FROM public.bucks_purchases
  WHERE id = p_purchase_id
  FOR UPDATE;

  IF v_purchase IS NULL THEN
    RETURN QUERY SELECT FALSE, 'NOT_FOUND', 0::BIGINT;
    RETURN;
  END IF;

  IF v_purchase.status = 'delivered' THEN
    RETURN QUERY SELECT TRUE, 'delivered', 0::BIGINT;
    RETURN;
  END IF;

  IF v_purchase.status = 'refunded' THEN
    RETURN QUERY SELECT TRUE, 'refunded', v_purchase.price;
    RETURN;
  END IF;

  -- Lease guard: if claim token is passed and does not match active claim token, reject
  IF p_claim_token IS NOT NULL AND v_purchase.claim_token IS NOT NULL AND v_purchase.claim_token != p_claim_token THEN
    RETURN QUERY SELECT FALSE, v_purchase.status, 0::BIGINT;
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.bucks_purchases
    SET status = 'delivered',
        claim_token = NULL,
        lease_expires_at = NULL,
        delivery_metadata = COALESCE(delivery_metadata, '{}'::jsonb) || p_delivery_metadata,
        updated_at = NOW()
    WHERE id = p_purchase_id;

    INSERT INTO public.bucks_inventory (guild_id, user_id, item_id, quantity)
    VALUES (v_purchase.guild_id, v_purchase.user_id, v_purchase.item_id, 1)
    ON CONFLICT (guild_id, user_id, item_id) DO UPDATE SET quantity = bucks_inventory.quantity + 1, updated_at = NOW();

    RETURN QUERY SELECT TRUE, 'delivered', 0::BIGINT;
  ELSE
    -- Delivery failed: perform atomic compensatory refund
    UPDATE public.bucks_balances
    SET balance = balance + v_purchase.price, updated_at = NOW()
    WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id;

    INSERT INTO public.bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
    VALUES (v_purchase.guild_id, NULL, v_purchase.user_id, v_purchase.price, 'SHOP_REFUND', 'Refund failed delivery: ' || v_purchase.item_id);

    UPDATE public.bucks_purchases
    SET status = 'refunded',
        claim_token = NULL,
        lease_expires_at = NULL,
        delivery_metadata = COALESCE(delivery_metadata, '{}'::jsonb) || p_delivery_metadata,
        updated_at = NOW()
    WHERE id = p_purchase_id;

    v_refunded_amount := v_purchase.price;

    RETURN QUERY SELECT TRUE, 'refunded', v_refunded_amount;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- 8. Admin Compensatory Refund Function
CREATE OR REPLACE FUNCTION public.fn_bucks_purchase_refund(
  p_purchase_id UUID,
  p_admin_id TEXT,
  p_reason TEXT
)
RETURNS TABLE (
  success BOOLEAN,
  refunded_amount BIGINT,
  new_balance BIGINT
) AS $$
DECLARE
  v_purchase RECORD;
  v_current_bal BIGINT;
BEGIN
  SELECT * INTO v_purchase
  FROM public.bucks_purchases
  WHERE id = p_purchase_id
  FOR UPDATE;

  IF v_purchase IS NULL THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;

  IF v_purchase.status = 'refunded' THEN
    RAISE EXCEPTION 'ALREADY_REFUNDED';
  END IF;

  -- Add balance back
  UPDATE public.bucks_balances
  SET balance = balance + v_purchase.price, updated_at = NOW()
  WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id
  RETURNING balance INTO v_current_bal;

  -- Remove from inventory if present
  DELETE FROM public.bucks_inventory
  WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id AND item_id = v_purchase.item_id;

  -- Update purchase status
  UPDATE public.bucks_purchases
  SET status = 'refunded', updated_at = NOW()
  WHERE id = p_purchase_id;

  -- Record ledger refund transaction
  INSERT INTO public.bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (v_purchase.guild_id, NULL, v_purchase.user_id, v_purchase.price, 'SHOP_REFUND', 'Admin refund: ' || p_reason);

  -- Record admin audit log
  INSERT INTO public.bucks_admin_audit_logs (guild_id, admin_id, target_id, amount, operation, reason, resulting_balance)
  VALUES (v_purchase.guild_id, p_admin_id, v_purchase.user_id, v_purchase.price, 'REFUND', p_reason, v_current_bal);

  RETURN QUERY SELECT TRUE, v_purchase.price, v_current_bal;
END;
$$ LANGUAGE plpgsql;

-- 9. Security Perimeter & Permissions Hardening
ALTER TABLE public.bucks_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_item_customizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_redemptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.bucks_purchases FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.bucks_inventory FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.bucks_item_customizations FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.bucks_redemptions FROM anon, authenticated, service_role, PUBLIC;

ALTER FUNCTION public.fn_bucks_purchase_instant(text, text, text, bigint, text, jsonb) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_purchase_reserve(text, text, text, bigint, text, jsonb, text, integer) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_purchase_claim(uuid, text, integer) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_purchase_finalize(uuid, boolean, jsonb, text) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.fn_bucks_purchase_instant(text, text, text, bigint, text, jsonb) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_purchase_reserve(text, text, text, bigint, text, jsonb, text, integer) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_purchase_claim(uuid, text, integer) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_purchase_finalize(uuid, boolean, jsonb, text) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) FROM anon, authenticated, service_role, PUBLIC;

GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_instant(text, text, text, bigint, text, jsonb) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_reserve(text, text, text, bigint, text, jsonb, text, integer) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_claim(uuid, text, integer) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_finalize(uuid, boolean, jsonb, text) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) TO postgres;

GRANT ALL ON TABLE public.bucks_purchases TO postgres;
GRANT ALL ON TABLE public.bucks_inventory TO postgres;
GRANT ALL ON TABLE public.bucks_item_customizations TO postgres;
GRANT ALL ON TABLE public.bucks_redemptions TO postgres;
