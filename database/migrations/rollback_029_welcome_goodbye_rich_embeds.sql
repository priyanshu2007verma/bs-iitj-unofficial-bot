-- Rollback: 029_welcome_goodbye_rich_embeds.sql
ALTER TABLE public.guild_welcome_config
  DROP COLUMN IF EXISTS welcome_content,
  DROP COLUMN IF EXISTS welcome_embed_enabled,
  DROP COLUMN IF EXISTS welcome_embed_title,
  DROP COLUMN IF EXISTS welcome_embed_description,
  DROP COLUMN IF EXISTS welcome_embed_color,
  DROP COLUMN IF EXISTS welcome_thumbnail_url,
  DROP COLUMN IF EXISTS welcome_image_url,
  DROP COLUMN IF EXISTS welcome_footer_text,
  DROP COLUMN IF EXISTS goodbye_content,
  DROP COLUMN IF EXISTS goodbye_embed_enabled,
  DROP COLUMN IF EXISTS goodbye_embed_title,
  DROP COLUMN IF EXISTS goodbye_embed_description,
  DROP COLUMN IF EXISTS goodbye_embed_color,
  DROP COLUMN IF EXISTS goodbye_thumbnail_url,
  DROP COLUMN IF EXISTS goodbye_image_url,
  DROP COLUMN IF EXISTS goodbye_footer_text;
