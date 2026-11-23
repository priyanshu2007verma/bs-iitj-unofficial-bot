export type CampaignStatus = 'draft' | 'active' | 'deadline_reached' | 'completed' | 'cancelled';

export type MemberCampaignStatus =
  'pending' | 'confirmed' | 'declined' | 'removed_non_response' | 'exempt';

export type DmDeliveryStatus = 'pending' | 'delivered' | 'failed';

export type ReminderStatus = 'pending' | 'published' | 'failed' | 'cancelled';

export interface MembershipCampaign {
  id: string;
  guildId: string;
  status: CampaignStatus;
  announcementChannelId: string | null;
  announcementMessageId: string | null;
  generalChannelId: string | null;
  startedAt: Date | null;
  deadlineAt: Date | null;
  completedAt: Date | null;
  createdBy: string;
  totalEligible: number;
  totalExempt: number;
  totalConfirmed: number;
  totalDeclined: number;
  totalRemovedNonResponse: number;
  totalFailedDms: number;
  totalFailedRemovals: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MembershipCampaignMember {
  id: string;
  campaignId: string;
  guildId: string;
  userId: string;
  userTag: string;
  isExempt: boolean;
  exemptionReason: string | null;
  dmDeliveryStatus: DmDeliveryStatus;
  dmDeliveryError: string | null;
  dmMessageId: string | null;
  dmChannelId: string | null;
  status: MemberCampaignStatus;
  respondedAt: Date | null;
  confirmedAt: Date | null;
  declinedAt: Date | null;
  announcedInGeneral: boolean;
  announcedInGeneralAt: Date | null;
  removedAt: Date | null;
  removalStatus: 'success' | 'failed' | 'skipped' | null;
  removalError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MembershipCampaignReminder {
  id: string;
  campaignId: string;
  guildId: string;
  dayIndex: number; // 0 to 7
  scheduledAt: Date;
  publishedAt: Date | null;
  messageId: string | null;
  status: ReminderStatus;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CampaignPreviewStats {
  guildId: string;
  totalMembers: number;
  exemptCount: number;
  exemptBreakdown: {
    serverOwner: number;
    botOwner: number;
    bots: number;
    staffRoles: number;
    administrators: number;
  };
  eligibleCount: number;
  eligibleUserIds: string[];
}

export interface CampaignDetailedReport {
  campaign: MembershipCampaign;
  totalEligible: number;
  totalConfirmed: number;
  totalDeclined: number;
  totalRemovedNonResponse: number;
  totalFailedDms: number;
  totalFailedRemovals: number;
  totalExempt: number;
  failedDmMappings: Array<{ userId: string; userTag: string; error: string | null }>;
  failedRemovalMappings: Array<{ userId: string; userTag: string; error: string | null }>;
}

export type MembershipVerificationAction = 'stay' | 'leave' | 'leave_confirm' | 'cancel';

export interface ParsedMembershipVerificationCustomId {
  action: MembershipVerificationAction;
  campaignId: string;
  targetUserId: string;
}

export function parseMembershipVerificationCustomId(
  customId: string,
): ParsedMembershipVerificationCustomId | null {
  if (!customId.startsWith('mv:')) return null;
  const parts = customId.split(':');
  if (parts.length !== 4) return null;
  const [, actionStr, campaignId, targetUserId] = parts;
  if (!actionStr || !campaignId || !targetUserId) return null;
  if (
    actionStr !== 'stay' &&
    actionStr !== 'leave' &&
    actionStr !== 'leave_confirm' &&
    actionStr !== 'cancel'
  ) {
    return null;
  }
  return {
    action: actionStr as MembershipVerificationAction,
    campaignId,
    targetUserId,
  };
}

export function buildMembershipVerificationCustomId(
  action: MembershipVerificationAction,
  campaignId: string,
  targetUserId: string,
): string {
  return `mv:${action}:${campaignId}:${targetUserId}`;
}

export interface ParsedCampaignLaunchCustomId {
  action: 'confirm' | 'cancel';
  actorId: string;
  timestamp: number;
}

export const CAMPAIGN_LAUNCH_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes

export function parseCampaignLaunchCustomId(
  customId: string,
): ParsedCampaignLaunchCustomId | null {
  if (!customId.startsWith('mc:launch:')) return null;
  const parts = customId.split(':');
  if (parts.length !== 5) return null;
  const [, , action, actorId, tsStr] = parts;
  if (action !== 'confirm' && action !== 'cancel') return null;
  if (!actorId || !tsStr) return null;
  const timestamp = parseInt(tsStr, 10);
  if (Number.isNaN(timestamp)) return null;
  return {
    action,
    actorId,
    timestamp,
  };
}

export function buildCampaignLaunchCustomId(
  action: 'confirm' | 'cancel',
  actorId: string,
  timestamp: number,
): string {
  return `mc:launch:${action}:${actorId}:${timestamp}`;
}

export interface ParsedFounderOverrideCustomId {
  action: 'confirm' | 'cancel';
  actorId: string;
  targetUserId: string;
  timestamp: number;
}

export function parseFounderOverrideCustomId(
  customId: string,
): ParsedFounderOverrideCustomId | null {
  if (!customId.startsWith('mc:founder:')) return null;
  const parts = customId.split(':');
  if (parts.length !== 6) return null;
  const [, , action, actorId, targetUserId, tsStr] = parts;
  if (action !== 'confirm' && action !== 'cancel') return null;
  if (!actorId || !targetUserId || !tsStr) return null;
  const timestamp = parseInt(tsStr, 10);
  if (Number.isNaN(timestamp)) return null;
  return {
    action,
    actorId,
    targetUserId,
    timestamp,
  };
}

export function buildFounderOverrideCustomId(
  action: 'confirm' | 'cancel',
  actorId: string,
  targetUserId: string,
  timestamp: number,
): string {
  return `mc:founder:${action}:${actorId}:${targetUserId}:${timestamp}`;
}


