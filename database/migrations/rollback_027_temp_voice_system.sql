-- Rollback Migration 027: Temp Voice System
DROP TABLE IF EXISTS public.active_temp_voice_channels;
DROP TABLE IF EXISTS public.temp_voice_hubs;
