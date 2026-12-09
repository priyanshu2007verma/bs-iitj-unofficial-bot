import { z } from 'zod';

export type LoopMode = 'none' | 'track' | 'queue';

export interface GuildMusicConfig {
  guildId: string;
  enabled: boolean;
  requestChannelId: string | null;
  djRoleId: string | null;
  defaultVolume: number;
  maxQueueSize: number;
  idleDisconnectSeconds: number;
  deleteUserMessages: boolean;
  updatedBy: string | null;
  updatedAt: Date;
}

const snowflakeNullable = z.string().regex(/^\d{17,20}$/).nullable().optional();

export const GuildMusicConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  requestChannelId: snowflakeNullable,
  djRoleId: snowflakeNullable,
  defaultVolume: z.coerce.number().int().min(1).max(150).default(80),
  maxQueueSize: z.coerce.number().int().min(5).max(500).default(100),
  idleDisconnectSeconds: z.coerce.number().int().min(15).max(900).default(120),
  deleteUserMessages: z.boolean().default(true),
});

export function createDefaultMusicConfig(guildId: string): GuildMusicConfig {
  return {
    guildId,
    enabled: true,
    requestChannelId: null,
    djRoleId: null,
    defaultVolume: 80,
    maxQueueSize: 100,
    idleDisconnectSeconds: 120,
    deleteUserMessages: true,
    updatedBy: null,
    updatedAt: new Date(),
  };
}

export interface TrackSummary {
  title: string;
  author: string;
  uri: string;
  lengthMs: number;
  requesterId: string | null;
  thumbnail?: string | null;
}

export interface WorkerSlotStatus {
  id: string;
  botUserId: string | null;
  tag: string;
  isPrimary: boolean;
  ready: boolean;
  lavalinkConnected: boolean;
  connectedNode: string | null;
  connectedNodes: string[];
  lastError: string | null;
  activeGuildId: string | null;
  activeVoiceChannelId: string | null;
}

export interface ActivePlayerSummary {
  guildId: string;
  voiceChannelId: string;
  voiceChannelName: string;
  workerBotUserId: string | null;
  workerTag: string;
  paused: boolean;
  loop: LoopMode;
  volume: number;
  currentTrack: TrackSummary | null;
  queueLength: number;
  upNext: TrackSummary[];
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'LIVE';
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
