import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChatInputCommandInteraction } from 'discord.js';
import { handleBalance } from '../src/commands/balance.js';
import { handleDaily } from '../src/commands/daily.js';
import { handleWork } from '../src/commands/work.js';
import { handlePay } from '../src/commands/pay.js';
import { handleLeaderboard } from '../src/commands/leaderboard.js';
import { handleShop } from '../src/commands/shop.js';
import { handleBucksAdmin } from '../src/commands/bucks-admin.js';
import { EconomyService } from '../src/economy/services/economy.service.js';
import { MarketplaceService } from '../src/economy/services/marketplace.service.js';

describe('Bucks Discord Slash Command Handlers', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleUserId = '111111111111111111';
  const sampleOwnerId = '999999999999999999';

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.BOT_OWNER_ID = sampleOwnerId;
    vi.spyOn(MarketplaceService.prototype, 'getUserProfileFlair').mockResolvedValue({
      isVip: false,
      colorHex: null,
      colorInt: 0xf1c40f,
      hasCharm: false,
    });
    vi.spyOn(MarketplaceService.prototype, 'checkItemAvailability').mockResolvedValue({
      available: true,
      isOwned: false,
    });
  });

  function createMockInteraction(params: {
    userId?: string;
    subcommand?: string;
    options?: Record<string, unknown>;
    isBot?: boolean;
    guildId?: string | null;
  }) {
    const userId = params.userId ?? sampleUserId;
    const isBot = params.isBot ?? false;
    const guildId = params.guildId === undefined ? sampleGuildId : params.guildId;

    const reply = vi.fn().mockResolvedValue(undefined);
    const deferReply = vi.fn().mockResolvedValue(undefined);
    const editReply = vi.fn().mockResolvedValue(undefined);

    const optionsMap = new Map<string, unknown>(Object.entries(params.options ?? {}));

    const interaction = {
      id: 'mock-interaction-1',
      guildId,
      guild: guildId ? { id: guildId, name: 'Test Guild' } : null,
      user: {
        id: userId,
        tag: `User_${userId}`,
        username: `User_${userId}`,
        bot: isBot,
        displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
      },
      options: {
        getSubcommand: () => params.subcommand ?? '',
        getUser: (name: string, _required = false) => optionsMap.get(name) ?? null,
        getInteger: (name: string, _required = false) => optionsMap.get(name) ?? null,
        getString: (name: string, _required = false) => optionsMap.get(name) ?? null,
      },
      reply,
      deferReply,
      editReply,
    } as unknown as ChatInputCommandInteraction;

    return { interaction, reply, deferReply, editReply };
  }

  describe('handleBalance', () => {
    it('returns balance embed for caller', async () => {
      vi.spyOn(EconomyService.prototype, 'getBalance').mockResolvedValueOnce({
        guildId: sampleGuildId,
        userId: sampleUserId,
        balance: 350n,
        lastDailyAt: null,
        lastWorkAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const { interaction, deferReply, editReply } = createMockInteraction({});
      await handleBalance(interaction);

      expect(deferReply).toHaveBeenCalled();
      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Bucks Wallet');
    });

    it('rejects bot target with ephemeral reply', async () => {
      const botUser = {
        id: 'bot_999',
        tag: 'Bot#0001',
        bot: true,
      };

      const { interaction, reply, deferReply } = createMockInteraction({
        options: { member: botUser },
      });

      await handleBalance(interaction);
      expect(reply).toHaveBeenCalled();
      expect(deferReply).not.toHaveBeenCalled();
      expect(reply.mock.calls[0][0].content).toContain('Bots do not participate');
    });
  });

  describe('handleDaily', () => {
    it('claims daily reward and returns success embed', async () => {
      vi.spyOn(EconomyService.prototype, 'claimDaily').mockResolvedValueOnce({
        success: true,
        remainingSeconds: 0,
        newBalance: 350n,
        claimedAmount: 100n,
      });

      const { interaction, editReply } = createMockInteraction({});
      await handleDaily(interaction);

      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Daily Reward Claimed');
    });

    it('displays cooldown embed when daily is not ready', async () => {
      vi.spyOn(EconomyService.prototype, 'claimDaily').mockResolvedValueOnce({
        success: false,
        remainingSeconds: 43200,
        newBalance: 250n,
        claimedAmount: 0n,
      });

      const { interaction, editReply } = createMockInteraction({});
      await handleDaily(interaction);

      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Daily Reward On Cooldown');
    });
  });

  describe('handleWork', () => {
    it('claims work reward and returns completion embed', async () => {
      vi.spyOn(EconomyService.prototype, 'claimWork').mockResolvedValueOnce({
        success: true,
        remainingSeconds: 0,
        newBalance: 290n,
        claimedAmount: 40n,
      });

      const { interaction, editReply } = createMockInteraction({});
      await handleWork(interaction);

      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Work Shift Complete');
    });

    it('displays resting embed when work is on cooldown', async () => {
      vi.spyOn(EconomyService.prototype, 'claimWork').mockResolvedValueOnce({
        success: false,
        remainingSeconds: 1800,
        newBalance: 250n,
        claimedAmount: 0n,
      });

      const { interaction, editReply } = createMockInteraction({});
      await handleWork(interaction);

      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Resting Between Shifts');
    });
  });

  describe('handlePay', () => {
    it('executes successful transfer and displays receipt', async () => {
      const recipientUser = {
        id: '222222222222222222',
        tag: 'Recipient#0001',
        bot: false,
      };

      vi.spyOn(EconomyService.prototype, 'transfer').mockResolvedValueOnce({
        senderBalance: 150n,
        recipientBalance: 350n,
        amount: 100n,
      });

      const { interaction, editReply } = createMockInteraction({
        options: {
          member: recipientUser,
          amount: 100,
        },
      });

      await handlePay(interaction);
      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Payment Successful');
    });

    it('rejects self-transfer', async () => {
      const selfUser = {
        id: sampleUserId,
        tag: 'Self#0001',
        bot: false,
      };

      const { interaction, reply } = createMockInteraction({
        options: {
          member: selfUser,
          amount: 50,
        },
      });

      await handlePay(interaction);
      expect(reply).toHaveBeenCalled();
      expect(reply.mock.calls[0][0].content).toContain('cannot transfer Bucks to yourself');
    });
  });

  describe('handleLeaderboard and handleShop', () => {
    it('displays server leaderboard entries', async () => {
      vi.spyOn(EconomyService.prototype, 'getLeaderboard').mockResolvedValueOnce([
        { userId: '111111111111111111', balance: 5000n, rank: 1 },
        { userId: '222222222222222222', balance: 3000n, rank: 2 },
      ]);

      const { interaction, editReply } = createMockInteraction({});
      await handleLeaderboard(interaction);

      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Bucks Leaderboard');
    });

    it('displays shop catalog with virtual items', async () => {
      vi.spyOn(EconomyService.prototype, 'getBalance').mockResolvedValueOnce({
        guildId: sampleGuildId,
        userId: sampleUserId,
        balance: 1000n,
        lastDailyAt: null,
        lastWorkAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const { interaction, editReply } = createMockInteraction({});
      await handleShop(interaction);

      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Bucks Marketplace');
    });
  });

  describe('handleBucksAdmin', () => {
    it('rejects unauthorized non-owner execution ephemerally', async () => {
      const unauthorizedUserId = '444444444444444444';
      const { interaction, editReply } = createMockInteraction({
        userId: unauthorizedUserId,
        subcommand: 'give-me',
        options: { amount: 100 },
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      expect(editReply.mock.calls[0][0].content).toContain('Unauthorized');
    });

    it('executes authorized owner give-me command', async () => {
      vi.spyOn(EconomyService.prototype, 'executeAdminAdjustment').mockResolvedValueOnce({
        guildId: sampleGuildId,
        adminId: sampleOwnerId,
        targetId: sampleOwnerId,
        amount: 500n,
        operation: 'GIVE_ME',
        reason: 'Owner self-grant via /bucks-admin give-me',
        resultingBalance: 750n,
        timestamp: new Date(),
      });

      const { interaction, editReply } = createMockInteraction({
        userId: sampleOwnerId,
        subcommand: 'give-me',
        options: { amount: 500 },
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Bucks Admin Action Executed');
    });

    it('executes authorized owner add command with valid reason', async () => {
      const targetUser = {
        id: '555555555555555555',
        tag: 'ContestWinner#0001',
        bot: false,
      };

      vi.spyOn(EconomyService.prototype, 'executeAdminAdjustment').mockResolvedValueOnce({
        guildId: sampleGuildId,
        adminId: sampleOwnerId,
        targetId: targetUser.id,
        amount: 250n,
        operation: 'ADD',
        reason: 'Contest 1st place',
        resultingBalance: 500n,
        timestamp: new Date(),
      });

      const { interaction, editReply } = createMockInteraction({
        userId: sampleOwnerId,
        subcommand: 'add',
        options: {
          member: targetUser,
          amount: 250,
          reason: 'Contest 1st place',
        },
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      const payload = editReply.mock.calls[0][0];
      expect(payload.embeds[0].data.title).toContain('Bucks Admin Action Executed');
    });

    it('rejects admin adjustment with empty reason', async () => {
      const targetUser = {
        id: '555555555555555555',
        tag: 'ContestWinner#0001',
        bot: false,
      };

      const { interaction, editReply } = createMockInteraction({
        userId: sampleOwnerId,
        subcommand: 'add',
        options: {
          member: targetUser,
          amount: 250,
          reason: '   ',
        },
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      expect(editReply.mock.calls[0][0].content).toContain('non-empty reason is strictly required');
    });
  });
});
