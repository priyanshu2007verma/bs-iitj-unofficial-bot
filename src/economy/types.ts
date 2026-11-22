export const CURRENCY_NAME = 'Bucks';
export const CURRENCY_SYMBOL = 'B$';
export const STARTING_BALANCE = 250n;
export const DAILY_REWARD_AMOUNT = 100n;
export const DAILY_COOLDOWN_SECONDS = 86400; // 24 hours
export const WORK_MIN_REWARD = 20n;
export const WORK_MAX_REWARD = 60n;
export const WORK_COOLDOWN_SECONDS = 3600; // 1 hour
export const MAX_TRANSACTION_AMOUNT = 1_000_000_000n; // Safety limit against integer overflows

export interface UserBalance {
  guildId: string;
  userId: string;
  balance: bigint;
  lastDailyAt: Date | null;
  lastWorkAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type TransactionType =
  | 'INITIAL_GRANT'
  | 'DAILY'
  | 'WORK'
  | 'TRANSFER'
  | 'ADMIN_ADD'
  | 'ADMIN_REMOVE'
  | 'ADMIN_SET'
  | 'ADMIN_GIVE_ME';

export interface BucksTransaction {
  id: string;
  guildId: string;
  senderId: string | null;
  recipientId: string | null;
  amount: bigint;
  type: TransactionType | string;
  reason: string | null;
  createdAt: Date;
}

export interface ClaimDailyResult {
  success: boolean;
  remainingSeconds: number;
  newBalance: bigint;
  claimedAmount: bigint;
}

export interface ClaimWorkResult {
  success: boolean;
  remainingSeconds: number;
  newBalance: bigint;
  claimedAmount: bigint;
}

export interface TransferResult {
  senderBalance: bigint;
  recipientBalance: bigint;
  amount: bigint;
}

export interface LeaderboardEntry {
  userId: string;
  balance: bigint;
  rank: number;
}

export type AdminOperation = 'ADD' | 'REMOVE' | 'SET' | 'GIVE_ME';

export interface AdminAdjustmentResult {
  guildId: string;
  adminId: string;
  targetId: string;
  amount: bigint;
  operation: AdminOperation;
  reason: string;
  resultingBalance: bigint;
  timestamp: Date;
}

export type ItemType = 'role' | 'cosmetic' | 'service' | 'collectible';

export interface ShopItem {
  id: string;
  name: string;
  description: string;
  price: bigint;
  type: ItemType;
  benefits: string;
  stackable: boolean;
}

export type PurchaseStatus =
  | 'pending'
  | 'processing'
  | 'delivered'
  | 'delivery_failed'
  | 'refund_pending'
  | 'refunded';

export interface PurchaseRecord {
  id: string;
  guildId: string;
  userId: string;
  itemId: string;
  price: bigint;
  status: PurchaseStatus;
  idempotencyKey: string;
  claimToken?: string | null;
  leaseExpiresAt?: Date | null;
  deliveryMetadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface InventoryItem {
  id: string;
  guildId: string;
  userId: string;
  itemId: string;
  quantity: number;
  acquiredAt: Date;
  updatedAt: Date;
}

export interface ColorFlairOption {
  id: string;
  name: string;
  hex: string;
}

export const COLOR_FLAIR_PALETTE: readonly ColorFlairOption[] = [
  { id: 'crimson', name: 'Crimson Red', hex: '#E74C3C' },
  { id: 'orange', name: 'Sunset Orange', hex: '#E67E22' },
  { id: 'amber', name: 'Golden Amber', hex: '#F1C40F' },
  { id: 'emerald', name: 'Emerald Green', hex: '#2ECC71' },
  { id: 'sapphire', name: 'Sapphire Blue', hex: '#3498DB' },
  { id: 'purple', name: 'Royal Purple', hex: '#9B59B6' },
  { id: 'pink', name: 'Hot Pink', hex: '#E91E63' },
  { id: 'midnight', name: 'Midnight Dark', hex: '#34495E' },
] as const;

export type RedemptionStatus =
  | 'pending_submission'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'published'
  | 'cancelled';

export interface RedemptionRecord {
  id: string;
  guildId: string;
  userId: string;
  purchaseId: string;
  itemId: string;
  status: RedemptionStatus;
  message: string | null;
  achievement: string | null;
  adminNotes: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  publishedAt: Date | null;
  publishedMessageId: string | null;
  publicationAttemptId?: string | null;
  publicationStartedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseResult {
  success: boolean;
  purchaseId?: string;
  itemId: string;
  amountDeducted: bigint;
  previousBalance: bigint;
  newBalance: bigint;
  status: PurchaseStatus;
  deliveryMessage?: string;
  error?: string;
}

export interface ItemCustomization {
  guildId: string;
  userId: string;
  itemId: string;
  customizationData: Record<string, unknown>;
  updatedAt: Date;
}

export const LEADERBOARD_REFRESH_BUTTON_ID = 'bucks_leaderboard:refresh';
export const LEADERBOARD_AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const LEADERBOARD_BUTTON_COOLDOWN_SECONDS = 15;

export interface LeaderboardPanelConfig {
  guildId: string;
  channelId: string;
  messageId: string;
  createdAt: Date;
  updatedAt: Date;
}
