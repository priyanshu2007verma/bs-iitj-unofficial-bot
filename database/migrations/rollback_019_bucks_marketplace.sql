-- Rollback Migration: rollback_019_bucks_marketplace.sql
-- Description: Revert Bucks Marketplace 2.0 tables, functions, and security policies.

DROP FUNCTION IF EXISTS public.fn_bucks_purchase_refund(uuid, text, text);
DROP FUNCTION IF EXISTS public.fn_bucks_purchase_finalize(uuid, boolean, jsonb, text);
DROP FUNCTION IF EXISTS public.fn_bucks_purchase_finalize(uuid, boolean, jsonb);
DROP FUNCTION IF EXISTS public.fn_bucks_purchase_claim(uuid, text, integer);
DROP FUNCTION IF EXISTS public.fn_bucks_purchase_reserve(text, text, text, bigint, text, jsonb, text, integer);
DROP FUNCTION IF EXISTS public.fn_bucks_purchase_reserve(text, text, text, bigint, text, jsonb);
DROP FUNCTION IF EXISTS public.fn_bucks_purchase_instant(text, text, text, bigint, text, jsonb);

DROP INDEX IF EXISTS public.idx_bucks_purchases_reconciliation;
DROP INDEX IF EXISTS public.uq_bucks_purchases_active_item;

DROP TABLE IF EXISTS public.bucks_redemptions;
DROP TABLE IF EXISTS public.bucks_item_customizations;
DROP TABLE IF EXISTS public.bucks_inventory;
DROP TABLE IF EXISTS public.bucks_purchases;
