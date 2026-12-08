import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction, type Client } from 'discord.js';
import {
  encodeGameCustomId,
  decodeGameCustomId,
  checkTicTacToeWinner,
  resolveRpsWinner,
  GamesRepository,
  GamesService,
  DAILY_SOLO_BUCKS_CAP,
  TRIVIA_REWARD_AMOUNT,
  type GameSession,
  type TicTacToeState,
  type RpsState,
  type TriviaState,
} from '../src/games/index.js';
import { handleGame, gameDefinition } from '../src/commands/game.js';

const GUILD_ID = '1538571109430075432';
const CHANNEL_ID = '100000000000000001';
const HOST_ID = '200000000000000001';
const OPP_ID = '200000000000000002';
const SESSION_ID = '11111111-1111-4111-8111-111111111111';

describe('Games System (src/games)', () => {
  describe('1. customId Codec & Validation', () => {
    it('encodes and decodes valid game customIds under 100 chars', () => {
      const id = encodeGameCustomId('tictactoe', SESSION_ID, '4');
      expect(id).toBe(`game:tictactoe:${SESSION_ID}:4`);
      expect(id.length).toBeLessThan(100);

      const decoded = decodeGameCustomId(id);
      expect(decoded).toEqual({
        gameType: 'tictactoe',
        sessionId: SESSION_ID,
        action: '4',
      });
    });

    it('rejects non-UUID sessionIds and malformed customIds', () => {
      expect(() => encodeGameCustomId('rps', 'not-a-uuid', 'rock')).toThrow();
      expect(decodeGameCustomId('game:rps:not-a-uuid:rock')).toBeNull();
      expect(decodeGameCustomId('game:unknown:' + SESSION_ID + ':accept')).toBeNull();
      expect(decodeGameCustomId('other:rps:' + SESSION_ID + ':rock')).toBeNull();
    });
  });

  describe('2. Pure Game Rules', () => {
    it('detects Tic-Tac-Toe wins and draws', () => {
      expect(checkTicTacToeWinner(['X', 'X', 'X', '', 'O', 'O', '', '', ''])).toBe('X');
      expect(checkTicTacToeWinner(['O', 'X', '', 'O', 'X', '', 'O', '', ''])).toBe('O');
      expect(checkTicTacToeWinner(['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X'])).toBe('draw');
      expect(checkTicTacToeWinner(['X', '', '', '', 'O', '', '', '', ''])).toBeNull();
    });

    it('resolves Rock-Paper-Scissors outcomes', () => {
      expect(resolveRpsWinner('rock', 'scissors')).toBe('host');
      expect(resolveRpsWinner('paper', 'rock')).toBe('host');
      expect(resolveRpsWinner('scissors', 'paper')).toBe('host');
      expect(resolveRpsWinner('rock', 'paper')).toBe('opponent');
      expect(resolveRpsWinner('paper', 'paper')).toBe('draw');
    });
  });

  describe('3. Repository Escrow, Payouts, Daily Cap & Sweeper', () => {
    it('locks duel escrow in sorted user_id order and rejects insufficient balance', async () => {
      const queries: Array<{ sql: string; params?: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT balance') && params?.[1] === HOST_ID) {
            return { rows: [{ balance: '50' }] };
          }
          if (sql.includes('SELECT balance') && params?.[1] === OPP_ID) {
            return { rows: [{ balance: '500' }] };
          }
          return { rows: [] };
        }),
      } as unknown as pg.PoolClient;

      const repo = new GamesRepository({} as pg.Pool);
      const session: GameSession = {
        id: SESSION_ID,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: null,
        gameType: 'tictactoe',
        status: 'pending',
        hostUserId: OPP_ID, // Deliberately unsorted to verify sorting
        opponentUserId: HOST_ID,
        currentTurnUserId: null,
        winnerUserId: null,
        betAmount: 100n,
        escrowLocked: false,
        state: { board: ['', '', '', '', '', '', '', '', ''], hostSymbol: 'X', opponentSymbol: 'O' },
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await repo.lockEscrowForDuel(mockClient, session);
      expect(result).toEqual({ ok: false, insufficientUserId: HOST_ID });

      const selectCalls = queries.filter((q) => q.sql.includes('SELECT balance'));
      expect(selectCalls.map((c) => c.params?.[1])).toEqual([HOST_ID, OPP_ID]);
    });

    it('settles duel win with 2x bet payout and logs GAME_WIN transaction', async () => {
      const queries: Array<{ sql: string; params?: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          if (sql.includes('AS ist_date')) {
            return { rows: [{ ist_date: '2026-12-08' }] };
          }
          if (sql.includes('UPDATE game_sessions')) {
            return {
              rows: [
                {
                  id: SESSION_ID,
                  guild_id: GUILD_ID,
                  channel_id: CHANNEL_ID,
                  message_id: 'msg-1',
                  game_type: 'rps',
                  status: 'completed',
                  host_user_id: HOST_ID,
                  opponent_user_id: OPP_ID,
                  current_turn_user_id: null,
                  winner_user_id: HOST_ID,
                  bet_amount: '50',
                  escrow_locked: false,
                  state: { hostChoice: 'rock', opponentChoice: 'scissors' },
                  expires_at: new Date().toISOString(),
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
              ],
            };
          }
          return { rows: [] };
        }),
      } as unknown as pg.PoolClient;

      const repo = new GamesRepository({} as pg.Pool);
      const session: GameSession = {
        id: SESSION_ID,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: 'msg-1',
        gameType: 'rps',
        status: 'active',
        hostUserId: HOST_ID,
        opponentUserId: OPP_ID,
        currentTurnUserId: null,
        winnerUserId: null,
        betAmount: 50n,
        escrowLocked: true,
        state: { hostChoice: 'rock', opponentChoice: 'scissors' },
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const settled = await repo.settleMatchAndRecordStats(mockClient, {
        session,
        outcome: 'win',
        winnerUserId: HOST_ID,
        state: { hostChoice: 'rock', opponentChoice: 'scissors' },
      });

      expect(settled.awardedBucks).toBe(100n);
      const txInsert = queries.find((q) => q.sql.includes('INSERT INTO bucks_transactions'));
      expect(txInsert?.params).toContain('GAME_WIN');
      expect(txInsert?.params).toContain('100');
    });

    it('enforces the 200 B$/day IST cap on trivia wins', async () => {
      const queries: Array<{ sql: string; params?: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          if (sql.includes('AS ist_date')) {
            return { rows: [{ ist_date: '2026-12-08' }] };
          }
          if (sql.includes('SELECT daily_bucks_earned')) {
            return {
              rows: [
                {
                  daily_bucks_earned: DAILY_SOLO_BUCKS_CAP.toString(),
                  daily_reset_date: '2026-12-08',
                },
              ],
            };
          }
          if (sql.includes('UPDATE game_sessions')) {
            return {
              rows: [
                {
                  id: SESSION_ID,
                  guild_id: GUILD_ID,
                  channel_id: CHANNEL_ID,
                  message_id: 'msg-1',
                  game_type: 'trivia',
                  status: 'completed',
                  host_user_id: HOST_ID,
                  opponent_user_id: null,
                  current_turn_user_id: null,
                  winner_user_id: HOST_ID,
                  bet_amount: '0',
                  escrow_locked: false,
                  state: {
                    questionId: 'cs-01',
                    question: 'Q?',
                    options: ['A', 'B', 'C', 'D'],
                    correctIndex: 0,
                    category: 'Algorithms',
                    attemptedUserIds: [HOST_ID],
                  },
                  expires_at: new Date().toISOString(),
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
              ],
            };
          }
          return { rows: [] };
        }),
      } as unknown as pg.PoolClient;

      const repo = new GamesRepository({} as pg.Pool);
      const session: GameSession = {
        id: SESSION_ID,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: 'msg-1',
        gameType: 'trivia',
        status: 'active',
        hostUserId: HOST_ID,
        opponentUserId: null,
        currentTurnUserId: null,
        winnerUserId: null,
        betAmount: 0n,
        escrowLocked: false,
        state: {
          questionId: 'cs-01',
          question: 'Q?',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 0,
          category: 'Algorithms',
          attemptedUserIds: [HOST_ID],
        },
        expiresAt: new Date(Date.now() + 30_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const settled = await repo.settleMatchAndRecordStats(mockClient, {
        session,
        outcome: 'trivia_win',
        winnerUserId: HOST_ID,
        state: session.state,
        soloRewardAmount: TRIVIA_REWARD_AMOUNT,
      });

      expect(settled.awardedBucks).toBe(0n);
      expect(settled.dailyCapReached).toBe(true);
      const txInsert = queries.find((q) => q.sql.includes('INSERT INTO bucks_transactions'));
      expect(txInsert).toBeUndefined();
    });
  });

  describe('4. Service Interactions & Sweeper', () => {
    let mockClientObj: pg.PoolClient;
    let mockPool: pg.Pool;

    beforeEach(() => {
      mockClientObj = {
        query: vi.fn().mockResolvedValue({ rows: [] }),
        release: vi.fn(),
      } as unknown as pg.PoolClient;

      mockPool = {
        connect: vi.fn().mockResolvedValue(mockClientObj),
        query: vi.fn().mockResolvedValue({ rows: [] }),
      } as unknown as pg.Pool;
    });

    it('renders 3x3 board rows 0-2 and enforces Tic-Tac-Toe turns', async () => {
      const repo = new GamesRepository(mockPool);
      const tttState: TicTacToeState = {
        board: ['', '', '', '', '', '', '', '', ''],
        hostSymbol: 'X',
        opponentSymbol: 'O',
      };
      const activeSession: GameSession = {
        id: SESSION_ID,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: 'msg-1',
        gameType: 'tictactoe',
        status: 'active',
        hostUserId: HOST_ID,
        opponentUserId: OPP_ID,
        currentTurnUserId: HOST_ID,
        winnerUserId: null,
        betAmount: 0n,
        escrowLocked: false,
        state: tttState,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'lockSessionForUpdate').mockResolvedValue(activeSession);
      const service = new GamesService(repo);

      const rendered = service.renderTicTacToeMessage(activeSession);
      expect(rendered.components).toHaveLength(3);

      // Wrong player tries to move
      const wrongUserInteraction = {
        customId: encodeGameCustomId('tictactoe', SESSION_ID, '0'),
        guildId: GUILD_ID,
        user: { id: OPP_ID },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      await service.handleButtonInteraction(wrongUserInteraction);
      expect(wrongUserInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.Ephemeral }),
      );
    });

    it('enforces one guess per user in Rapid Trivia and awards first correct click', async () => {
      const repo = new GamesRepository(mockPool);
      const triviaState: TriviaState = {
        questionId: 'cs-01',
        question: 'Binary search complexity?',
        options: ['O(log n)', 'O(n)', 'O(n log n)', 'O(1)'],
        correctIndex: 0,
        category: 'Algorithms',
        attemptedUserIds: [OPP_ID],
      };
      const triviaSession: GameSession = {
        id: SESSION_ID,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: 'msg-1',
        gameType: 'trivia',
        status: 'active',
        hostUserId: HOST_ID,
        opponentUserId: null,
        currentTurnUserId: null,
        winnerUserId: null,
        betAmount: 0n,
        escrowLocked: false,
        state: triviaState,
        expiresAt: new Date(Date.now() + 30_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'lockSessionForUpdate').mockResolvedValue(triviaSession);
      const settleSpy = vi.spyOn(repo, 'settleMatchAndRecordStats').mockResolvedValue({
        session: { ...triviaSession, status: 'completed', winnerUserId: HOST_ID },
        awardedBucks: 25n,
        dailyCapReached: false,
      });

      const service = new GamesService(repo);

      // Already attempted user is rejected
      const repeatInteraction = {
        customId: encodeGameCustomId('trivia', SESSION_ID, '0'),
        guildId: GUILD_ID,
        user: { id: OPP_ID },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      await service.handleButtonInteraction(repeatInteraction);
      expect(repeatInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('one guess'),
          flags: MessageFlags.Ephemeral,
        }),
      );
      expect(settleSpy).not.toHaveBeenCalled();

      // Correct first-time user wins
      const winInteraction = {
        customId: encodeGameCustomId('trivia', SESSION_ID, '0'),
        guildId: GUILD_ID,
        user: { id: HOST_ID },
        update: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      await service.handleButtonInteraction(winInteraction);
      expect(settleSpy).toHaveBeenCalledWith(
        mockClientObj,
        expect.objectContaining({
          outcome: 'trivia_win',
          winnerUserId: HOST_ID,
          soloRewardAmount: 25n,
        }),
      );
      expect(winInteraction.update).toHaveBeenCalled();
    });

    it('sweeps expired sessions and removes buttons on original Discord messages', async () => {
      const repo = new GamesRepository(mockPool);
      const expiredSession: GameSession = {
        id: SESSION_ID,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: 'msg-expired-1',
        gameType: 'rps',
        status: 'expired',
        hostUserId: HOST_ID,
        opponentUserId: OPP_ID,
        currentTurnUserId: null,
        winnerUserId: null,
        betAmount: 50n,
        escrowLocked: false,
        state: { hostChoice: null, opponentChoice: null } as RpsState,
        expiresAt: new Date(Date.now() - 10_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'expireStaleSessions').mockResolvedValue([expiredSession]);
      const editMock = vi.fn().mockResolvedValue(undefined);
      const mockDiscordClient = {
        channels: {
          fetch: vi.fn().mockResolvedValue({
            messages: {
              fetch: vi.fn().mockResolvedValue({ edit: editMock }),
            },
          }),
        },
      } as unknown as Client;

      const service = new GamesService(repo);
      const count = await service.sweepExpiredSessions(mockDiscordClient);
      expect(count).toBe(1);
      expect(editMock).toHaveBeenCalledWith(
        expect.objectContaining({
          components: [],
        }),
      );
    });
  });

  describe('5. /game Slash Command Validation', () => {
    it('defines /game with tictactoe, rps, trivia, and stats subcommands', () => {
      const json = gameDefinition.toJSON();
      expect(json.name).toBe('game');
      expect(json.options?.map((o) => o.name)).toEqual(['tictactoe', 'rps', 'trivia', 'stats']);
    });

    it('rejects self-challenges and bot opponents ephemerally', async () => {
      const selfInteraction = {
        guildId: GUILD_ID,
        guild: { id: GUILD_ID },
        user: { id: HOST_ID },
        options: {
          getSubcommand: () => 'tictactoe',
          getUser: () => ({ id: HOST_ID, bot: false }),
          getInteger: () => 0,
        },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleGame(selfInteraction);
      expect(selfInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('cannot challenge yourself'),
          flags: MessageFlags.Ephemeral,
        }),
      );

      const botInteraction = {
        guildId: GUILD_ID,
        guild: { id: GUILD_ID },
        user: { id: HOST_ID },
        options: {
          getSubcommand: () => 'rps',
          getUser: () => ({ id: 'bot-999', bot: true }),
          getInteger: () => 0,
        },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleGame(botInteraction);
      expect(botInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('cannot challenge a bot'),
          flags: MessageFlags.Ephemeral,
        }),
      );
    });
  });
});
