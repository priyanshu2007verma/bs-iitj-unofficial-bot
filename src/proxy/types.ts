import { z } from 'zod';

export type ProxyRequestStatus = 'open' | 'claimed' | 'completed' | 'no_show' | 'cancelled';
export type ProxyAppealStatus = 'pending' | 'approved' | 'rejected';

export interface ProxyGuildConfig {
  guildId: string;
  boardChannelId: string | null;
  appealChannelId: string | null;
  dailyRequestLimit: number;
  dailyClaimLimit: number;
  noShowPenalty: number;
  completedReward: number;
  updatedAt: Date;
}

export interface ProxyRequest {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  requesterId: string;
  proxyUserId: string | null;
  course: string;
  slotLabel: string;
  scheduledFor: string | null;
  note: string | null;
  status: ProxyRequestStatus;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface ProxyMemberStats {
  guildId: string;
  userId: string;
  reliabilityScore: number;
  completedCount: number;
  noShowCount: number;
  requestsCount: number;
  updatedAt: Date;
}

export interface ProxyAppeal {
  id: number;
  guildId: string;
  requestId: number;
  appellantId: string;
  reason: string;
  proofUrl: string | null;
  status: ProxyAppealStatus;
  reviewedBy: string | null;
  reviewNote: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
}

export const ProxyConfigUpdateSchema = z.object({
  boardChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  appealChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  dailyRequestLimit: z.number().int().min(1).max(50).optional(),
  dailyClaimLimit: z.number().int().min(1).max(50).optional(),
  noShowPenalty: z.number().int().min(1).max(100).optional(),
  completedReward: z.number().int().min(0).max(50).optional(),
});

export const ProxyAppealReviewSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reviewNote: z.string().trim().max(500).optional(),
});

export type ProxyButtonAction =
  | 'claim'
  | 'complete'
  | 'noshow'
  | 'cancel'
  | 'appeal_approve'
  | 'appeal_reject';

export function encodeProxyCustomId(action: ProxyButtonAction, id: number | string): string {
  return `proxy:${action}:${id}`;
}

export function parseProxyCustomId(
  customId: string,
): { action: ProxyButtonAction; targetId: number } | null {
  const parts = customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'proxy') return null;
  const action = parts[1] as ProxyButtonAction;
  const validActions: ProxyButtonAction[] = [
    'claim',
    'complete',
    'noshow',
    'cancel',
    'appeal_approve',
    'appeal_reject',
  ];
  if (!validActions.includes(action)) return null;
  const targetId = Number.parseInt(parts[2] ?? '', 10);
  if (!Number.isFinite(targetId) || targetId <= 0) return null;
  return { action, targetId };
}
