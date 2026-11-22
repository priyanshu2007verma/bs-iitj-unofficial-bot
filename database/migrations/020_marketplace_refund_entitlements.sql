-- Migration: 020_marketplace_refund_entitlements.sql
-- Description: Complete entitlement reversal on purchase refund (inventory, customizations, redemptions, publication checks).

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

  -- 1. Hall of Fame publication check: published shoutouts cannot be refunded
  IF v_purchase.item_id = 'hall_of_fame' THEN
    IF EXISTS (
      SELECT 1 FROM public.bucks_redemptions
      WHERE purchase_id = p_purchase_id AND status = 'published'
    ) THEN
      RAISE EXCEPTION 'CANNOT_REFUND_PUBLISHED_SHOUTOUT';
    END IF;

    -- Cancel any active/pending redemptions for this purchase
    UPDATE public.bucks_redemptions
    SET status = 'cancelled',
        admin_notes = COALESCE(admin_notes || ' | ', '') || 'Refunded by admin: ' || p_reason,
        reviewed_by = p_admin_id,
        reviewed_at = NOW(),
        updated_at = NOW()
    WHERE purchase_id = p_purchase_id AND status != 'published';
  END IF;

  -- 2. Custom color flair check: remove active customization
  IF v_purchase.item_id = 'custom_color' THEN
    DELETE FROM public.bucks_item_customizations
    WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id AND item_id = 'custom_color';
  END IF;

  -- 3. Decrement or delete from inventory (prevent negative quantities)
  UPDATE public.bucks_inventory
  SET quantity = quantity - 1, updated_at = NOW()
  WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id AND item_id = v_purchase.item_id AND quantity > 1;

  DELETE FROM public.bucks_inventory
  WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id AND item_id = v_purchase.item_id AND quantity <= 1;

  -- 4. Add balance back atomically
  UPDATE public.bucks_balances
  SET balance = balance + v_purchase.price, updated_at = NOW()
  WHERE guild_id = v_purchase.guild_id AND user_id = v_purchase.user_id
  RETURNING balance INTO v_current_bal;

  -- 5. Update purchase status to refunded
  UPDATE public.bucks_purchases
  SET status = 'refunded', updated_at = NOW()
  WHERE id = p_purchase_id;

  -- 6. Record ledger refund transaction
  INSERT INTO public.bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
  VALUES (v_purchase.guild_id, NULL, v_purchase.user_id, v_purchase.price, 'SHOP_REFUND', 'Admin refund: ' || p_reason);

  -- 7. Record admin audit log
  INSERT INTO public.bucks_admin_audit_logs (guild_id, admin_id, target_id, amount, operation, reason, resulting_balance)
  VALUES (v_purchase.guild_id, p_admin_id, v_purchase.user_id, v_purchase.price, 'REFUND', p_reason, v_current_bal);

  RETURN QUERY SELECT TRUE, v_purchase.price, v_current_bal;
END;
$$ LANGUAGE plpgsql;

ALTER FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) FROM anon, authenticated, service_role, PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_bucks_purchase_refund(uuid, text, text) TO postgres;
