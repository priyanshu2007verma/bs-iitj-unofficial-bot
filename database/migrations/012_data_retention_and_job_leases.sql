-- Migration: 012_data_retention_and_job_leases.sql
-- Description: Creates system_job_leases for distributed worker coordination (preventing concurrent runs
--              across multiple bot instances/replicas) and system_cleanup_logs for persistent audit tracking
--              of automated retention operations.
--
-- Dependencies:
--   - 001_initial_schema.sql
--   - 003_academic_schedules_and_reminders.sql
--   - 007_general_announcements.sql
--
-- Forward Migration Guarantees:
--   - Non-destructive: Introduces new infrastructure tables for distributed leases and audit logging.
--   - Idempotent: Uses CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS.
--   - Seed data: Initializes default lease row for 'data_retention_cleanup' with ON CONFLICT DO NOTHING.
--
-- Rollback Limitations & Data-Loss Risks:
--   - Reverting this migration requires:
--       DROP TABLE IF EXISTS system_cleanup_logs CASCADE;
--       DROP TABLE IF EXISTS system_job_leases CASCADE;
--   - Data Loss Warning: Reverting permanently deletes operational cleanup audit history.

-- ============================================================================
-- 1. Distributed System Job Leases Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS system_job_leases (
  job_name VARCHAR(64) PRIMARY KEY,
  locked_by VARCHAR(128),
  locked_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed baseline job lease record
INSERT INTO system_job_leases (job_name)
VALUES ('data_retention_cleanup')
ON CONFLICT (job_name) DO NOTHING;

-- ============================================================================
-- 2. System Cleanup Audit Logs Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS system_cleanup_logs (
  id BIGSERIAL PRIMARY KEY,
  job_name VARCHAR(64) NOT NULL DEFAULT 'data_retention_cleanup',
  run_by VARCHAR(128) NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  is_dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  occurrences_deleted INT NOT NULL DEFAULT 0,
  reminder_jobs_deleted INT NOT NULL DEFAULT 0,
  announcement_deliveries_deleted INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL,
  error_message TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_system_cleanup_logs_job_created
  ON system_cleanup_logs (job_name, created_at DESC);
