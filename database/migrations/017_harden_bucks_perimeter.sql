-- ============================================================================
-- Migration 017: Harden Bucks Economy Database Perimeter & Functions
-- Target: Enable RLS on four Bucks tables, revoke unneeded client/service_role
-- grants, pin secure function search_paths, and correct future default privileges.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- STEP 1: Strengthened Precondition Assertions
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_diff text[];
BEGIN
  -- 1. Assert all 4 Bucks tables exist, are owned by postgres, have RLS disabled, and match baseline ACL
  SELECT array_agg(t.tbl || ': ' || COALESCE(err, 'ok')) INTO v_diff
  FROM unnest(ARRAY['bucks_balances', 'bucks_transactions', 'bucks_admin_audit_logs', 'bucks_leaderboard_panels']) AS t(tbl)
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN c.oid IS NULL THEN 'missing table'
      WHEN r.rolname <> 'postgres' THEN 'wrong owner (' || r.rolname || ')'
      WHEN c.relrowsecurity <> FALSE THEN 'unexpected RLS state (expected false)'
      WHEN c.relacl::TEXT <> '{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}' THEN 'unexpected table ACL: ' || COALESCE(c.relacl::TEXT, 'null')
      ELSE NULL
    END AS err
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.oid = c.relowner
    WHERE n.nspname = 'public' AND c.relname = t.tbl AND c.relkind = 'r'
  ) l ON true
  WHERE err IS NOT NULL;

  IF v_diff IS NOT NULL AND array_length(v_diff, 1) > 0 THEN
    RAISE EXCEPTION 'Precondition Assertion Failed (Tables Baseline Mismatch): %', v_diff;
  END IF;

  -- 2. Assert all 4 exact function signatures exist, are owned by postgres, are SECURITY INVOKER, have NULL search_path, and match baseline ACL
  SELECT array_agg(f.sig || ': ' || COALESCE(err, 'ok')) INTO v_diff
  FROM unnest(ARRAY[
    'fn_bucks_claim_daily(text,text,bigint,integer)',
    'fn_bucks_claim_work(text,text,bigint,integer)',
    'fn_bucks_transfer(text,text,text,bigint)',
    'fn_bucks_admin_adjust(text,text,text,bigint,text,text)'
  ]) AS f(sig)
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN p.oid IS NULL THEN 'missing function'
      WHEN r.rolname <> 'postgres' THEN 'wrong owner (' || r.rolname || ')'
      WHEN p.prosecdef <> FALSE THEN 'unexpected SECURITY DEFINER (expected false)'
      WHEN p.proconfig IS NOT NULL THEN 'unexpected search_path: ' || array_to_string(p.proconfig, ', ')
      WHEN p.proacl::TEXT <> '{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN 'unexpected function ACL: ' || COALESCE(p.proacl::TEXT, 'null')
      ELSE NULL
    END AS err
    FROM (SELECT to_regprocedure('public.' || f.sig) AS proc_oid) reg
    LEFT JOIN pg_proc p ON p.oid = reg.proc_oid
    LEFT JOIN pg_roles r ON r.oid = p.proowner
  ) l ON true
  WHERE err IS NOT NULL;

  IF v_diff IS NOT NULL AND array_length(v_diff, 1) > 0 THEN
    RAISE EXCEPTION 'Precondition Assertion Failed (Functions Baseline Mismatch): %', v_diff;
  END IF;

  -- 3. Assert zero unexpected RLS policies exist on the 4 Bucks tables
  SELECT array_agg(policyname) INTO v_diff
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('bucks_balances', 'bucks_transactions', 'bucks_admin_audit_logs', 'bucks_leaderboard_panels');

  IF v_diff IS NOT NULL AND array_length(v_diff, 1) > 0 THEN
    RAISE EXCEPTION 'Precondition Assertion Failed (Unexpected Policies Exist): %', v_diff;
  END IF;

  -- 4. Assert baseline default ACLs for role postgres in schema public match expected snapshot
  SELECT array_agg(expected.objtype::TEXT || ': ' || COALESCE(err, 'ok')) INTO v_diff
  FROM (
    SELECT 'r'::"char" AS objtype, '{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}' AS expected_acl
    UNION ALL
    SELECT 'f'::"char", '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
    UNION ALL
    SELECT 'S'::"char", '{postgres=rwU/postgres,anon=rwU/postgres,authenticated=rwU/postgres,service_role=rwU/postgres}'
  ) expected
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN d.oid IS NULL THEN 'missing default ACL entry for ' || expected.objtype::text
      WHEN d.defaclacl::TEXT IS DISTINCT FROM expected.expected_acl THEN 'unexpected defacl: ' || COALESCE(d.defaclacl::TEXT, 'null')
      ELSE NULL
    END AS err
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    JOIN pg_roles r ON r.oid = d.defaclrole
    WHERE r.rolname = 'postgres' AND n.nspname = 'public' AND d.defaclobjtype = expected.objtype
  ) l ON true
  WHERE err IS NOT NULL;

  IF v_diff IS NOT NULL AND array_length(v_diff, 1) > 0 THEN
    RAISE EXCEPTION 'Precondition Assertion Failed (Default ACL Baseline Mismatch): %', v_diff;
  END IF;

  RAISE NOTICE 'Comprehensive baseline precondition assertions verified successfully.';
END $$;

-- ----------------------------------------------------------------------------
-- STEP 2: Enable Row Level Security (Engine default-deny for non-bypass roles)
-- ----------------------------------------------------------------------------
ALTER TABLE public.bucks_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bucks_leaderboard_panels ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- STEP 3: Revoke Table Grants (Scoped strictly to the four Bucks tables)
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.bucks_balances FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.bucks_transactions FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.bucks_admin_audit_logs FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON TABLE public.bucks_leaderboard_panels FROM anon, authenticated, service_role, PUBLIC;

-- ----------------------------------------------------------------------------
-- STEP 4: Revoke Function Grants and Re-Grant Solely to Bot Role (postgres)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_bucks_claim_daily(text, text, bigint, integer) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_claim_work(text, text, bigint, integer) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_transfer(text, text, text, bigint) FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON FUNCTION public.fn_bucks_admin_adjust(text, text, text, bigint, text, text) FROM anon, authenticated, service_role, PUBLIC;

GRANT EXECUTE ON FUNCTION public.fn_bucks_claim_daily(text, text, bigint, integer) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_claim_work(text, text, bigint, integer) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_transfer(text, text, text, bigint) TO postgres;
GRANT EXECUTE ON FUNCTION public.fn_bucks_admin_adjust(text, text, text, bigint, text, text) TO postgres;

-- ----------------------------------------------------------------------------
-- STEP 5: Pin Fixed Search Path on Functions
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.fn_bucks_claim_daily(text, text, bigint, integer) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_claim_work(text, text, bigint, integer) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_transfer(text, text, text, bigint) SET search_path = public, pg_temp;
ALTER FUNCTION public.fn_bucks_admin_adjust(text, text, text, bigint, text, text) SET search_path = public, pg_temp;

-- ----------------------------------------------------------------------------
-- STEP 6: Correct Future Default Privileges for Objects Created by postgres in public
-- ----------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON ROUTINES FROM anon, authenticated, service_role, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role, PUBLIC;
