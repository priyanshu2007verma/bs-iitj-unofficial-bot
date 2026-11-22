-- Rollback Migration: rollback_020_marketplace_refund_entitlements.sql
-- Description: Revert fn_bucks_purchase_refund to migration 019 implementation.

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

ALTER FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) FROM anon, authenticated, service_role, PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) TO postgres;
