-- Rollback: 031_moderation_suite_escalation.sql
DROP TABLE IF EXISTS public.temp_punishments;
DROP TABLE IF EXISTS public.user_notes;

ALTER TABLE public.guild_automod_config
  DROP COLUMN IF EXISTS escalation_rules;

ALTER TABLE public.moderation_cases
  DROP COLUMN IF EXISTS log_channel_id,
  DROP COLUMN IF EXISTS log_message_id,
  DROP COLUMN IF EXISTS deleted;
