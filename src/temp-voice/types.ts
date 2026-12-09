import { z } from 'zod';

export interface TempVoiceHub {
  id: string;
  guildId: string;
  triggerChannelId: string;
  categoryId: string;
  nameTemplate: string;
  defaultUserLimit: number;
  defaultBitrate: number;
  defaultLocked: boolean;
  enabled: boolean;
  createdBy: string;
  createdAt: Date;
}

export interface ActiveTempVoiceChannel {
  channelId: string;
  guildId: string;
  hubId: string | null;
  ownerId: string;
  controlMessageId: string | null;
  isLocked: boolean;
  isHidden: boolean;
  createdAt: Date;
}

export const TempVoiceHubCreateSchema = z.object({
  triggerChannelId: z.string().regex(/^\d{17,20}$/),
  categoryId: z.string().regex(/^\d{17,20}$/),
  nameTemplate: z.string().min(1).max(100).default("🎧 {displayName}'s Room"),
  defaultUserLimit: z.coerce.number().int().min(0).max(99).default(0),
  defaultBitrate: z.coerce.number().int().min(8000).max(384000).default(64000),
  defaultLocked: z.boolean().default(false),
  enabled: z.boolean().default(true),
});

export const TempVoiceHubUpdateSchema = TempVoiceHubCreateSchema.partial();

export const TEMP_VC_CREATION_COOLDOWN_MS = 5_000;
