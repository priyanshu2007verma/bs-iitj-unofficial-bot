-- Rollback: 032_unified_reaction_roles.sql
DROP TABLE IF EXISTS public.reaction_role_panels;

ALTER TABLE public.dashboard_custom_messages
  DROP COLUMN IF EXISTS input_type,
  DROP COLUMN IF EXISTS mode;
