export type PunishmentStatus = 'active' | 'paused' | 'completed' | 'cancelled';

export type PunishmentAuditAction =
  | 'start'
  | 'pause'
  | 'resume'
  | 'channel_move'
  | 'complete'
  | 'stop'
  | 'error';

export interface VoicePunishmentRecord {
  id: string;
  guildId: string;
  targetUserId: string;
  initiatingOwnerId: string;
  orderedChannelIds: string[];
  currentChannelIndex: number;
  channelIntervalSeconds: number;
  remainingChannelSeconds: number;
  currentChannelStartTimestamp: Date;
  overallDurationSeconds: number;
  overallDeadlineAt: Date;
  status: PunishmentStatus;
  cancellationReason: string | null;
  executionOwner: string | null;
  leaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface VoicePunishmentAuditEntry {
  id: string;
  punishmentId: string;
  guildId: string;
  targetUserId: string;
  actorId: string;
  action: PunishmentAuditAction;
  details: Record<string, unknown> | null;
  createdAt: Date;
}

export interface CreatePunishmentInput {
  guildId: string;
  targetUserId: string;
  initiatingOwnerId: string;
  orderedChannelIds: string[];
  channelIntervalSeconds: number;
  overallDurationSeconds: number;
  overallDeadlineAt: Date;
  executionOwner?: string | null;
  leaseTtlSeconds?: number | null;
}

export interface StartPunishmentOptions {
  guildId: string;
  targetUserId: string;
  ownerId: string;
  durationMinutes?: number;
  intervalSeconds?: number;
}

export interface PunishmentStatusView {
  found: boolean;
  punishment?: VoicePunishmentRecord;
  currentChannelId?: string;
  nextChannelId?: string;
  channelsVisited: number;
  totalChannels: number;
  timeRemainingInChannelSeconds: number;
  overallTimeRemainingSeconds: number;
}

export const DEFAULT_CHANNEL_INTERVAL_SECONDS = 120; // 2 minutes
export const MIN_CHANNEL_INTERVAL_SECONDS = 10;
export const MAX_CHANNEL_INTERVAL_SECONDS = 600; // 10 minutes
export const MAX_OVERALL_DURATION_SECONDS = 180 * 60; // 180 minutes (3 hours)
export const MIN_OVERALL_DURATION_SECONDS = 60; // 1 minute

