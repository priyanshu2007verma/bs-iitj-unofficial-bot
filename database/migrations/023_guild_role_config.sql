-- Migration: 023_guild_role_config.sql
-- Description: Add role mapping columns to guild_config for the Web Dashboard Role Configurator.

ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS founder_role_id TEXT,
  ADD COLUMN IF NOT EXISTS management_role_id TEXT,
  ADD COLUMN IF NOT EXISTS moderator_role_id TEXT,
  ADD COLUMN IF NOT EXISTS night_mod_role_id TEXT,
  ADD COLUMN IF NOT EXISTS verified_role_id TEXT,
  ADD COLUMN IF NOT EXISTS dual_degree_role_id TEXT,
  ADD COLUMN IF NOT EXISTS probation_role_id TEXT,
  ADD COLUMN IF NOT EXISTS cipher_role_id TEXT;

ALTER TABLE guild_config
  DROP CONSTRAINT IF EXISTS check_founder_role_id_format,
  ADD CONSTRAINT check_founder_role_id_format CHECK (founder_role_id IS NULL OR founder_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_management_role_id_format,
  ADD CONSTRAINT check_management_role_id_format CHECK (management_role_id IS NULL OR management_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_moderator_role_id_format,
  ADD CONSTRAINT check_moderator_role_id_format CHECK (moderator_role_id IS NULL OR moderator_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_night_mod_role_id_format,
  ADD CONSTRAINT check_night_mod_role_id_format CHECK (night_mod_role_id IS NULL OR night_mod_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_verified_role_id_format,
  ADD CONSTRAINT check_verified_role_id_format CHECK (verified_role_id IS NULL OR verified_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_dual_degree_role_id_format,
  ADD CONSTRAINT check_dual_degree_role_id_format CHECK (dual_degree_role_id IS NULL OR dual_degree_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_probation_role_id_format,
  ADD CONSTRAINT check_probation_role_id_format CHECK (probation_role_id IS NULL OR probation_role_id ~ '^\d{17,20}$'),
  DROP CONSTRAINT IF EXISTS check_cipher_role_id_format,
  ADD CONSTRAINT check_cipher_role_id_format CHECK (cipher_role_id IS NULL OR cipher_role_id ~ '^\d{17,20}$');
