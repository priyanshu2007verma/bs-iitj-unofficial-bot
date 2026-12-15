import { z } from 'zod';

export type XpSource = 'chat' | 'voice' | 'bounty';

export interface MemberXpRecord {
  guildId: string;
  userId: string;
  totalXp: number;
  level: number;
  chatXp: number;
  voiceXp: number;
  bountyXp: number;
  messagesCount: number;
  voiceMinutes: number;
  lastMessageXpAt: Date | null;
  updatedAt: Date;
}

export interface GuildLevelRoleReward {
  guildId: string;
  level: number;
  roleId: string;
  label: string | null;
}

export interface GuildXpConfig {
  guildId: string;
  enabled: boolean;
  messageXpMin: number;
  messageXpMax: number;
  messageCooldownSeconds: number;
  voiceXpPerMinute: number;
  levelUpChannelId: string | null;
  leaderboardChannelId: string | null;
  leaderboardMessageId: string | null;
  stickyLeaderboard: boolean;
  updatedAt: Date;
}

export const GuildXpConfigUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  messageXpMin: z.number().int().min(0).max(500).optional(),
  messageXpMax: z.number().int().min(0).max(500).optional(),
  messageCooldownSeconds: z.number().int().min(0).max(3600).optional(),
  voiceXpPerMinute: z.number().int().min(0).max(200).optional(),
  levelUpChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  leaderboardChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  stickyLeaderboard: z.boolean().optional(),
});

export function computeLevelFromXp(xp: number): number {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 100));
}

export function xpForLevel(level: number): number {
  const safe = Math.max(0, Math.floor(level));
  return 100 * safe * safe;
}

export function renderAsciiProgressBar(
  totalXp: number,
  level: number,
  width = 10,
): { bar: string; percent: number; currentIntoLevel: number; levelSpan: number } {
  const floorXp = xpForLevel(level);
  const nextXp = xpForLevel(level + 1);
  const levelSpan = Math.max(1, nextXp - floorXp);
  const currentIntoLevel = Math.max(0, totalXp - floorXp);
  const ratio = Math.min(1, Math.max(0, currentIntoLevel / levelSpan));
  const filled = Math.round(ratio * width);
  const bar = '▰'.repeat(filled) + '▱'.repeat(Math.max(0, width - filled));
  return {
    bar,
    percent: Math.round(ratio * 100),
    currentIntoLevel,
    levelSpan,
  };
}
