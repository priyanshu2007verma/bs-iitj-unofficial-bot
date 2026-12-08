-- Rollback Migration 023: Guild Role Config
ALTER TABLE guild_config
  DROP COLUMN IF EXISTS founder_role_id,
  DROP COLUMN IF EXISTS management_role_id,
  DROP COLUMN IF EXISTS moderator_role_id,
  DROP COLUMN IF EXISTS night_mod_role_id,
  DROP COLUMN IF EXISTS verified_role_id,
  DROP COLUMN IF EXISTS dual_degree_role_id,
  DROP COLUMN IF EXISTS probation_role_id,
  DROP COLUMN IF EXISTS cipher_role_id;
