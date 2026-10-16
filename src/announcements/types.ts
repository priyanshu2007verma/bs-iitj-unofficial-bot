export type AnnouncementStatus =
  'draft' | 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';

export type AnnouncementChannelStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export type AnnouncementDeliveryStatus =
  'pending' | 'delivered' | 'failed' | 'opted_out' | 'skipped';

export interface Announcement {
  id: string;
  guildId: string;
  creatorId: string;
  title: string;
  content: string;
  targetChannelId: string;
  channelMessageId: string | null;
  targetRoleId: string | null;
  dmBroadcast: boolean;
  status: AnnouncementStatus;
  channelStatus: AnnouncementChannelStatus;
  channelError: string | null;
  totalRecipients: number;
  deliveredCount: number;
  failedCount: number;
  lockedBy: string | null;
  lockedAt: Date | null;
  leaseExpiresAt: Date | null;
  scheduledFor?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AnnouncementDelivery {
  id: string;
  announcementId: string;
  guildId: string;
  userId: string;
  status: AnnouncementDeliveryStatus;
  errorCode: string | null;
  errorMessage: string | null;
  attempts: number;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateAnnouncementInput {
  guildId: string;
  creatorId: string;
  title: string;
  content: string;
  targetChannelId: string;
  targetRoleId?: string | null;
  dmBroadcast?: boolean;
  scheduledFor?: Date | null;
}

export interface AnnouncementDeliveryStats {
  total: number;
  pending: number;
  delivered: number;
  failed: number;
  optedOut: number;
  skipped: number;
}
