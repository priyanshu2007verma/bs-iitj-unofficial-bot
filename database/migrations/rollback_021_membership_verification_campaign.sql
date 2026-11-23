-- ============================================================================
-- Rollback Migration 021: Membership Verification Campaign System
-- Reverts membership campaign tables and indexes.
-- ============================================================================

DROP TABLE IF EXISTS public.membership_campaign_reminders CASCADE;
DROP TABLE IF EXISTS public.membership_campaign_members CASCADE;
DROP TABLE IF EXISTS public.membership_campaigns CASCADE;
