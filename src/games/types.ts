import { z } from 'zod';

export const GameTypeSchema = z.enum(['tictactoe', 'rps', 'trivia']);
export type GameType = z.infer<typeof GameTypeSchema>;

export const GameStatusSchema = z.enum([
  'pending',
  'active',
  'completed',
  'cancelled',
  'expired',
]);
export type GameStatus = z.infer<typeof GameStatusSchema>;

export const RpsChoiceSchema = z.enum(['rock', 'paper', 'scissors']);
export type RpsChoice = z.infer<typeof RpsChoiceSchema>;

export const TicTacToeCellSchema = z.enum(['', 'X', 'O']);
export type TicTacToeCell = z.infer<typeof TicTacToeCellSchema>;

export const TicTacToeMoveIndexSchema = z.coerce.number().int().min(0).max(8);

export const TriviaAnswerIndexSchema = z.coerce.number().int().min(0).max(3);

export const DAILY_SOLO_BUCKS_CAP = 200n;
export const TRIVIA_REWARD_AMOUNT = 25n;
export const DUEL_CHALLENGE_TTL_SECONDS = 90;
export const DUEL_TURN_TTL_SECONDS = 120;
export const TRIVIA_TTL_SECONDS = 45;
export const MAX_GAME_BET = 100_000n;

export interface TicTacToeState {
  board: TicTacToeCell[]; // length 9
  hostSymbol: 'X';
  opponentSymbol: 'O';
}

export interface RpsState {
  hostChoice: RpsChoice | null;
  opponentChoice: RpsChoice | null;
}

export interface TriviaState {
  questionId: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  category: string;
  attemptedUserIds: string[];
}

export type GameState = TicTacToeState | RpsState | TriviaState;

export interface GameSession {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  gameType: GameType;
  status: GameStatus;
  hostUserId: string;
  opponentUserId: string | null;
  currentTurnUserId: string | null;
  winnerUserId: string | null;
  betAmount: bigint;
  escrowLocked: boolean;
  state: GameState;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface GamePlayerStats {
  guildId: string;
  userId: string;
  gamesPlayed: number;
  gamesWon: number;
  currentStreak: number;
  bestStreak: number;
  totalBucksWon: bigint;
  dailyBucksEarned: bigint;
  dailyResetDate: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DecodedGameCustomId {
  gameType: GameType;
  sessionId: string;
  action: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Encodes a Discord button customId in the format: game:<type>:<sessionId>:<action>
 * Strictly validates that the resulting string is < 100 characters and sessionId is a UUID.
 */
export function encodeGameCustomId(
  gameType: GameType,
  sessionId: string,
  action: string,
): string {
  if (!UUID_REGEX.test(sessionId)) {
    throw new Error(`Invalid game session UUID: ${sessionId}`);
  }
  const cleanAction = action.trim();
  if (!cleanAction || cleanAction.includes(':')) {
    throw new Error(`Invalid game action: ${action}`);
  }
  const customId = `game:${gameType}:${sessionId}:${cleanAction}`;
  if (customId.length >= 100) {
    throw new Error(`Encoded customId exceeds Discord 100-char limit (${customId.length})`);
  }
  return customId;
}

/**
 * Decodes and validates a `game:<type>:<sessionId>:<action>` customId.
 * Returns null if the customId is not a valid game button ID.
 */
export function decodeGameCustomId(customId: string): DecodedGameCustomId | null {
  if (!customId.startsWith('game:') || customId.length >= 100) {
    return null;
  }
  const parts = customId.split(':');
  if (parts.length !== 4) {
    return null;
  }
  const [, rawType, sessionId, action] = parts;
  const parsedType = GameTypeSchema.safeParse(rawType);
  if (!parsedType.success) {
    return null;
  }
  if (!sessionId || !UUID_REGEX.test(sessionId)) {
    return null;
  }
  if (!action || action.trim().length === 0) {
    return null;
  }
  return {
    gameType: parsedType.data,
    sessionId,
    action,
  };
}
