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

export interface ShopItem {
  id: string;
  name: string;
  description: string;
  price: bigint;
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
