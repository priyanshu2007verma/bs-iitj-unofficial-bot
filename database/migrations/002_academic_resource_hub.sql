-- Migration: 002_academic_resource_hub.sql
-- Description: Create subjects and resources tables for Semester 1 Academic Resource Hub

-- Ensure UUID extension is available
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Subjects table
CREATE TABLE IF NOT EXISTS subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  semester INTEGER NOT NULL CHECK (semester >= 1 AND semester <= 12),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Prevent duplicate subject codes within the same guild and semester
  CONSTRAINT uq_subjects_guild_semester_code UNIQUE (guild_id, semester, code),

  -- Composite unique constraint required for multi-tenant foreign key integrity
  CONSTRAINT uq_subjects_guild_id_id UNIQUE (guild_id, id)
);

CREATE INDEX IF NOT EXISTS idx_subjects_guild_active ON subjects(guild_id, is_active);
CREATE INDEX IF NOT EXISTS idx_subjects_guild_semester ON subjects(guild_id, semester);

-- 2. Resources table
CREATE TABLE IF NOT EXISTS resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  url TEXT NOT NULL,
  category TEXT NOT NULL,
  contributor_id TEXT NOT NULL,
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Multi-tenant integrity: resource cannot reference a subject in a different guild
  CONSTRAINT fk_resources_subject_guild FOREIGN KEY (guild_id, subject_id)
    REFERENCES subjects(guild_id, id) ON DELETE CASCADE,

  -- Ensure HTTP or HTTPS protocol
  CONSTRAINT check_resources_url_format CHECK (url ~* '^https?://')
);

CREATE INDEX IF NOT EXISTS idx_resources_guild_subject ON resources(guild_id, subject_id)
  WHERE is_active = TRUE AND is_published = TRUE;

CREATE INDEX IF NOT EXISTS idx_resources_guild_category ON resources(guild_id, category)
  WHERE is_active = TRUE AND is_published = TRUE;

-- Full text search index on title and description
CREATE INDEX IF NOT EXISTS idx_resources_fts ON resources
  USING gin (to_tsvector('english', title || ' ' || COALESCE(description, '')));
