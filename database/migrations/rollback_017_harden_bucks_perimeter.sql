-- ============================================================================
-- Rollback Migration 017: Exact Baseline Restoration for Bucks Objects
-- Scoped STRICTLY to the four Bucks tables, four functions, and postgres defacls.
-- ============================================================================

BEGIN;

-- 1. Disable Row Level Security on the four Bucks tables
ALTER TABLE public.bucks_balances DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_transactions DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_admin_audit_logs DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_leaderboard_panels DISABLE ROW LEVEL SECURITY;

-- 2. Restore exact previous table privileges (anon, authenticated, service_role)
GRANT ALL ON TABLE public.bucks_balances TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.bucks_transactions TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.bucks_admin_audit_logs TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.bucks_leaderboard_panels TO anon, authenticated, service_role;

-- 3. Restore exact previous function execution privileges (PUBLIC, anon, authenticated, service_role)
GRANT ALL ON FUNCTION public.fn_bucks_claim_daily(text, text, bigint, integer) TO anon, authenticated, service_role, PUBLIC;
GRANT ALL ON FUNCTION public.fn_bucks_claim_work(text, text, bigint, integer) TO anon, authenticated, service_role, PUBLIC;
GRANT ALL ON FUNCTION public.fn_bucks_transfer(text, text, text, bigint) TO anon, authenticated, service_role, PUBLIC;
GRANT ALL ON FUNCTION public.fn_bucks_admin_adjust(text, text, text, bigint, text, text) TO anon, authenticated, service_role, PUBLIC;

-- 4. Reset function search_path back to default (unpinned)
ALTER FUNCTION public.fn_bucks_claim_daily(text, text, bigint, integer) RESET search_path;
ALTER FUNCTION public.fn_bucks_claim_work(text, text, bigint, integer) RESET search_path;
ALTER FUNCTION public.fn_bucks_transfer(text, text, text, bigint) RESET search_path;
ALTER FUNCTION public.fn_bucks_admin_adjust(text, text, text, bigint, text, text) RESET search_path;

-- 5. Restore exact previous default privileges for role postgres in schema public
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON ROUTINES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

COMMIT;
