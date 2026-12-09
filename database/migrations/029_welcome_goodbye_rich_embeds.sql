-- Migration: 029_welcome_goodbye_rich_embeds.sql
-- Description: Add explicit rich embed, logo thumbnail, GIF banner, and IITJ BS 2026 preset columns to guild_welcome_config.

ALTER TABLE public.guild_welcome_config
  ADD COLUMN IF NOT EXISTS welcome_content TEXT NOT NULL DEFAULT 'Welcome aboard, {user.mention}! 🎓',
  ADD COLUMN IF NOT EXISTS welcome_embed_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS welcome_embed_title VARCHAR(256) NOT NULL DEFAULT 'Welcome to IITJ BS 2026 [UNOFFICIALS]',
  ADD COLUMN IF NOT EXISTS welcome_embed_description TEXT NOT NULL DEFAULT E'Hey **{username}**, glad you found your way to the **IIT Jodhpur BS** student hub — the home for notes, study rooms, exam prep, and late-night campus banter.\n\n**📜 Step 1 — Read the Ground Rules**\nSkim your rules channel so everyone keeps chat sharp, respectful, and spam-free.\n\n**✅ Step 2 — Unlock Full Server Access**\nGrab your batch/program roles to unlock study channels.\n\n**👋 Step 3 — Say Hello & Jump In**\nDrop a quick intro, hop into a **Temp Study VC**, or ask **@Chancellor Shiba** anything about the server.',
  ADD COLUMN IF NOT EXISTS welcome_embed_color VARCHAR(16) NOT NULL DEFAULT '#38BDF8',
  ADD COLUMN IF NOT EXISTS welcome_thumbnail_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS welcome_image_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS welcome_footer_text VARCHAR(256) NOT NULL DEFAULT 'Member #{memberCount} • IITJ BS 2026 [UNOFFICIALS]',
  ADD COLUMN IF NOT EXISTS goodbye_content TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS goodbye_embed_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS goodbye_embed_title VARCHAR(256) NOT NULL DEFAULT 'A Cohort Member Has Departed',
  ADD COLUMN IF NOT EXISTS goodbye_embed_description TEXT NOT NULL DEFAULT E'**{user.tag}** has left **IITJ BS 2026 [UNOFFICIALS]**.\n\nWe wish them the best ahead with their coursework and journey—the doors are always open if they decide to drop back in.',
  ADD COLUMN IF NOT EXISTS goodbye_embed_color VARCHAR(16) NOT NULL DEFAULT '#F43F5E',
  ADD COLUMN IF NOT EXISTS goodbye_thumbnail_url TEXT NOT NULL DEFAULT '{user.avatar}',
  ADD COLUMN IF NOT EXISTS goodbye_image_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS goodbye_footer_text VARCHAR(256) NOT NULL DEFAULT '{memberCount} members remaining • IITJ BS 2026 [UNOFFICIALS]';

ALTER TABLE public.guild_welcome_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guild_welcome_config FROM anon, authenticated, service_role, PUBLIC;
GRANT ALL ON TABLE public.guild_welcome_config TO postgres;
