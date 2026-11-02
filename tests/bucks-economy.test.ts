import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import { EconomyRepository } from '../src/economy/repositories/economy.repository.js';
import { EconomyService } from '../src/economy/services/economy.service.js';
import {
  STARTING_BALANCE,
  DAILY_REWARD_AMOUNT,
  WORK_MIN_REWARD,
  WORK_MAX_REWARD,
  MAX_TRANSACTION_AMOUNT,
} from '../src/economy/types.js';

describe('Bucks Economy Core Unit Tests', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;
  let repository: EconomyRepository;
  let service: EconomyService;

  const sampleGuildId = '1538571109430075432';
  const sampleUserId = '111111111111111111';
  const sampleRecipientId = '222222222222222222';
  const sampleOwnerId = '999999999999999999';

  beforeEach(() => {
    vi.restoreAllMocks();
    queryMock = vi.fn();
    fakePool = {
      query: queryMock,
    } as unknown as pg.Pool;
    repository = new EconomyRepository(fakePool);
    service = new EconomyService(repository);
    process.env.BOT_OWNER_ID = sampleOwnerId;
  });

  describe('1. New Account Creation and Balance Retrieval', () => {
    it('retrieves an existing account balance correctly', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            balance: '500',
            last_daily_at: '2026-11-01T10:00:00Z',
            last_work_at: '2026-11-01T12:00:00Z',
            created_at: '2026-11-01T00:00:00Z',
            updated_at: '2026-11-01T12:00:00Z',
          },
        ],
      });

      const balance = await service.getBalance(sampleGuildId, sampleUserId);
      expect(balance.balance).toBe(500n);
      expect(balance.guildId).toBe(sampleGuildId);
      expect(balance.userId).toBe(sampleUserId);
      expect(balance.lastDailyAt).toBeInstanceOf(Date);
      expect(balance.lastWorkAt).toBeInstanceOf(Date);
    });

    it('auto-provisions a new account with default starting balance of B$250 when not found', async () => {
      // First query finds nothing
      queryMock.mockResolvedValueOnce({ rows: [] });
      // Insert returns new row with 250
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            balance: STARTING_BALANCE.toString(),
            last_daily_at: null,
            last_work_at: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      const balance = await service.getBalance(sampleGuildId, sampleUserId);
      expect(balance.balance).toBe(250n);
      expect(balance.lastDailyAt).toBeNull();
      expect(balance.lastWorkAt).toBeNull();
      expect(queryMock).toHaveBeenCalledTimes(2);
      expect(queryMock.mock.calls[1][0]).toContain('INSERT INTO bucks_balances');
    });

    it('prevents bots from creating accounts or retrieving balances', async () => {
      await expect(service.getBalance(sampleGuildId, 'bot_user_id', true)).rejects.toThrow(
        /Bots cannot participate in the Bucks economy/,
      );
      expect(queryMock).not.toHaveBeenCalled();
    });
  });

  describe('2. Daily Reward and Cooldown', () => {
    it('successfully claims daily reward of B$100 when available', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            remaining_seconds: 0,
            new_balance: '350',
            claimed_amount: DAILY_REWARD_AMOUNT.toString(),
          },
        ],
      });

      const result = await service.claimDaily(sampleGuildId, sampleUserId);
      expect(result.success).toBe(true);
      expect(result.remainingSeconds).toBe(0);
      expect(result.claimedAmount).toBe(100n);
      expect(result.newBalance).toBe(350n);
    });

    it('enforces 24-hour daily cooldown when already claimed', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            remaining_seconds: 43200, // 12 hours remaining
            new_balance: '250',
            claimed_amount: '0',
          },
        ],
      });

      const result = await service.claimDaily(sampleGuildId, sampleUserId);
      expect(result.success).toBe(false);
      expect(result.remainingSeconds).toBe(43200);
      expect(result.claimedAmount).toBe(0n);
      expect(result.newBalance).toBe(250n);
    });

    it('rejects bots from claiming daily rewards', async () => {
      await expect(service.claimDaily(sampleGuildId, 'bot_user_id', true)).rejects.toThrow(
        /Bots cannot participate in the Bucks economy/,
      );
    });
  });

  describe('3. Work Reward, Cooldown, and Random Boundaries', () => {
    it('generates random work rewards strictly within B$20 to B$60 inclusive', () => {
      for (let i = 0; i < 200; i++) {
        const reward = service.getRandomWorkReward();
        expect(reward >= WORK_MIN_REWARD).toBe(true);
        expect(reward <= WORK_MAX_REWARD).toBe(true);
      }
    });

    it('successfully claims work reward when not on cooldown', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            remaining_seconds: 0,
            new_balance: '295',
            claimed_amount: '45',
          },
        ],
      });

      const result = await service.claimWork(sampleGuildId, sampleUserId, false, 45n);
      expect(result.success).toBe(true);
      expect(result.claimedAmount).toBe(45n);
      expect(result.newBalance).toBe(295n);
    });

    it('enforces 1-hour work cooldown when exhausted', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            remaining_seconds: 1800, // 30 minutes remaining
            new_balance: '250',
            claimed_amount: '0',
          },
        ],
      });

      const result = await service.claimWork(sampleGuildId, sampleUserId);
      expect(result.success).toBe(false);
      expect(result.remainingSeconds).toBe(1800);
      expect(result.claimedAmount).toBe(0n);
    });

    it('rejects bots from working shifts', async () => {
      await expect(service.claimWork(sampleGuildId, 'bot_user_id', true)).rejects.toThrow(
        /Bots cannot participate in the Bucks economy/,
      );
    });
  });

  describe('4. Member Transfers and Validation', () => {
    it('successfully transfers Bucks between two members', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            sender_balance: '150',
            recipient_balance: '350',
          },
        ],
      });

      const result = await service.transfer(sampleGuildId, sampleUserId, sampleRecipientId, 100n);
      expect(result.senderBalance).toBe(150n);
      expect(result.recipientBalance).toBe(350n);
      expect(result.amount).toBe(100n);
    });

    it('rejects self-transfer before executing database query', async () => {
      await expect(
        service.transfer(sampleGuildId, sampleUserId, sampleUserId, 50n),
      ).rejects.toThrow(/cannot transfer Bucks to yourself/);
      expect(queryMock).not.toHaveBeenCalled();
    });

    it('rejects transfers to bots before executing database query', async () => {
      await expect(
        service.transfer(sampleGuildId, sampleUserId, 'bot_user_id', 50n, true),
      ).rejects.toThrow(/Cannot transfer Bucks to a bot/);
      expect(queryMock).not.toHaveBeenCalled();
    });

    it('rejects negative, zero, and oversized transfer amounts', async () => {
      await expect(
        service.transfer(sampleGuildId, sampleUserId, sampleRecipientId, 0n),
      ).rejects.toThrow(/Transfer amount must be a positive integer/);

      await expect(
        service.transfer(sampleGuildId, sampleUserId, sampleRecipientId, -10n),
      ).rejects.toThrow(/Transfer amount must be a positive integer/);

      await expect(
        service.transfer(
          sampleGuildId,
          sampleUserId,
          sampleRecipientId,
          MAX_TRANSACTION_AMOUNT + 1n,
        ),
      ).rejects.toThrow(/Transfer amount exceeds maximum limit/);

      expect(queryMock).not.toHaveBeenCalled();
    });

    it('handles database INSUFFICIENT_BALANCE error gracefully', async () => {
      queryMock.mockRejectedValueOnce(new Error('INSUFFICIENT_BALANCE'));

      await expect(
        service.transfer(sampleGuildId, sampleUserId, sampleRecipientId, 500n),
      ).rejects.toThrow(/Insufficient balance to complete this transfer/);
    });
  });

  describe('5. Owner-Only Administration and Security', () => {
    it('rejects non-owner users server-side from executing admin adjustments', async () => {
      const nonOwnerId = '123456789012345678';
      await expect(
        service.executeAdminAdjustment({
          guildId: sampleGuildId,
          adminId: nonOwnerId,
          targetId: sampleUserId,
          amount: 500n,
          operation: 'ADD',
          reason: 'Manual grant',
        }),
      ).rejects.toThrow(/Unauthorized/);
      expect(queryMock).not.toHaveBeenCalled();
    });

    it('disables admin mutations and logs warning when BOT_OWNER_ID is missing', async () => {
      delete process.env.BOT_OWNER_ID;

      await expect(
        service.executeAdminAdjustment({
          guildId: sampleGuildId,
          adminId: sampleOwnerId,
          targetId: sampleUserId,
          amount: 500n,
          operation: 'ADD',
          reason: 'Manual grant',
        }),
      ).rejects.toThrow(/BOT_OWNER_ID environment variable is not configured/);
      expect(queryMock).not.toHaveBeenCalled();
    });

    it('executes authorized owner ADD adjustment', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{ resulting_balance: '750' }],
      });

      const result = await service.executeAdminAdjustment({
        guildId: sampleGuildId,
        adminId: sampleOwnerId,
        targetId: sampleUserId,
        amount: 500n,
        operation: 'ADD',
        reason: 'Event prize winner',
      });

      expect(result.resultingBalance).toBe(750n);
      expect(result.operation).toBe('ADD');
      expect(result.reason).toBe('Event prize winner');
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(queryMock.mock.calls[0][0]).toContain('fn_bucks_admin_adjust');
    });

    it('executes authorized owner REMOVE adjustment and handles overdraft', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{ resulting_balance: '150' }],
      });

      const result = await service.executeAdminAdjustment({
        guildId: sampleGuildId,
        adminId: sampleOwnerId,
        targetId: sampleUserId,
        amount: 100n,
        operation: 'REMOVE',
        reason: 'Correction of duplicate prize',
      });

      expect(result.resultingBalance).toBe(150n);
      expect(result.operation).toBe('REMOVE');

      // Test overdraft rejection
      queryMock.mockRejectedValueOnce(new Error('INSUFFICIENT_BALANCE'));
      await expect(
        service.executeAdminAdjustment({
          guildId: sampleGuildId,
          adminId: sampleOwnerId,
          targetId: sampleUserId,
          amount: 1000n,
          operation: 'REMOVE',
          reason: 'Excessive deduction',
        }),
      ).rejects.toThrow(/Target user has insufficient balance/);
    });

    it('executes authorized owner SET adjustment', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{ resulting_balance: '1000' }],
      });

      const result = await service.executeAdminAdjustment({
        guildId: sampleGuildId,
        adminId: sampleOwnerId,
        targetId: sampleUserId,
        amount: 1000n,
        operation: 'SET',
        reason: 'Economy rebalancing',
      });

      expect(result.resultingBalance).toBe(1000n);
      expect(result.operation).toBe('SET');
    });

    it('executes authorized owner GIVE_ME adjustment', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{ resulting_balance: '1250' }],
      });

      const result = await service.executeAdminAdjustment({
        guildId: sampleGuildId,
        adminId: sampleOwnerId,
        targetId: sampleOwnerId,
        amount: 1000n,
        operation: 'GIVE_ME',
        reason: 'Owner test funding',
      });

      expect(result.resultingBalance).toBe(1250n);
      expect(result.operation).toBe('GIVE_ME');
    });

    it('requires a non-empty reason for add, remove, and set operations', async () => {
      await expect(
        service.executeAdminAdjustment({
          guildId: sampleGuildId,
          adminId: sampleOwnerId,
          targetId: sampleUserId,
          amount: 100n,
          operation: 'ADD',
          reason: '   ',
        }),
      ).rejects.toThrow(/non-empty reason is required/);
    });

    it('rejects admin adjustments targeting bots', async () => {
      await expect(
        service.executeAdminAdjustment({
          guildId: sampleGuildId,
          adminId: sampleOwnerId,
          targetId: 'bot_id',
          amount: 100n,
          operation: 'ADD',
          reason: 'Granting bot',
          isTargetBot: true,
        }),
      ).rejects.toThrow(/Bots cannot have economy balances/);
    });
  });

  describe('6. Formatting and Shop Helpers', () => {
    it('formats Bucks currency properly', () => {
      expect(service.formatBucks(250n)).toBe('B$250');
      expect(service.formatBucks(1500000n)).toBe('B$1,500,000');
      expect(service.formatBucks(0n)).toBe('B$0');
    });

    it('formats remaining duration accurately', () => {
      expect(service.formatRemainingDuration(86400)).toContain('24 hours');
      expect(service.formatRemainingDuration(3600)).toContain('1 hour');
      expect(service.formatRemainingDuration(3665)).toContain('1 hour, 1 minute');
      expect(service.formatRemainingDuration(45)).toContain('45 seconds');
    });

    it('provides a catalog of shop items with virtual currency disclaimers', () => {
      const items = service.getShopCatalog();
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(item.price > 0n).toBe(true);
        expect(item.id.length).toBeGreaterThan(0);
        expect(item.name.length).toBeGreaterThan(0);
      }
    });
  });

  describe('7. Concurrent Transactions & Duplicate Claims Simulation', () => {
    it('simulates rapid concurrent daily claims where only one claim succeeds', async () => {
      // First claim succeeds, subsequent claims in the same second fail due to cooldown
      queryMock
        .mockResolvedValueOnce({
          rows: [
            { success: true, remaining_seconds: 0, new_balance: '350', claimed_amount: '100' },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            { success: false, remaining_seconds: 86400, new_balance: '350', claimed_amount: '0' },
          ],
        });

      const [res1, res2] = await Promise.all([
        service.claimDaily(sampleGuildId, sampleUserId),
        service.claimDaily(sampleGuildId, sampleUserId),
      ]);

      expect(res1.success).toBe(true);
      expect(res1.newBalance).toBe(350n);
      expect(res2.success).toBe(false);
      expect(res2.remainingSeconds).toBe(86400);
    });

    it('simulates concurrent transfers maintaining ledger integrity', async () => {
      queryMock
        .mockResolvedValueOnce({
          rows: [{ sender_balance: '150', recipient_balance: '350' }],
        })
        .mockResolvedValueOnce({
          rows: [{ sender_balance: '50', recipient_balance: '450' }],
        });

      const [tx1, tx2] = await Promise.all([
        service.transfer(sampleGuildId, sampleUserId, sampleRecipientId, 100n),
        service.transfer(sampleGuildId, sampleUserId, sampleRecipientId, 100n),
      ]);

      expect(tx1.senderBalance).toBe(150n);
      expect(tx2.senderBalance).toBe(50n);
      expect(tx2.recipientBalance).toBe(450n);
    });
  });
});
