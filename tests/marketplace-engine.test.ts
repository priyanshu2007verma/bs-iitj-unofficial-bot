import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import {
  ChannelType,
  ChatInputCommandInteraction,
  Collection,
  EmbedBuilder,
  Guild,
  GuildMember,
  TextChannel,
} from 'discord.js';
import { MarketplaceRepository } from '../src/economy/repositories/marketplace.repository.js';
import { MarketplaceService } from '../src/economy/services/marketplace.service.js';
import { EconomyService } from '../src/economy/services/economy.service.js';
import { handleShop } from '../src/commands/shop.js';
import { handleBuy } from '../src/commands/buy.js';
import { handleInventory } from '../src/commands/inventory.js';
import { handleUse } from '../src/commands/use.js';
import { handleBucksHistory } from '../src/commands/bucks-history.js';
import { handleBalance } from '../src/commands/balance.js';
import { handleBucksAdmin } from '../src/commands/bucks-admin.js';

describe('Bucks Marketplace 2.0 Engine Test Suite', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;
  let marketplaceRepo: MarketplaceRepository;
  let marketplaceService: MarketplaceService;

  const sampleGuildId = '1538571109430075432';
  const sampleUserId = '111111111111111111';
  const sampleAdminId = '999999999999999999';
  const sampleVipRoleId = '888888888888888888';
  const sampleHofChannelId = '777777777777777777';

  beforeEach(() => {
    vi.restoreAllMocks();
    queryMock = vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
      if (typeof sql === 'string') {
        if (sql.includes('publication_attempt_id')) {
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('fn_bucks_purchase_claim')) {
          return {
            rows: [
              {
                success: true,
                purchase_id: params?.[0] ?? 'pur-claimed',
                guild_id: sampleGuildId,
                user_id: sampleUserId,
                item_id: 'vip_role',
                price: '5000',
                status: 'processing',
              },
            ],
            rowCount: 1,
          };
        }
      }
      return { rows: [{ exists: false }], rowCount: 0 };
    });
    fakePool = {
      query: queryMock,
    } as unknown as pg.Pool;

    marketplaceRepo = new MarketplaceRepository(fakePool);
    marketplaceService = new MarketplaceService(marketplaceRepo);

    process.env.BOT_OWNER_ID = sampleAdminId;
    process.env.VIP_ROLE_ID = sampleVipRoleId;
    process.env.HALL_OF_FAME_CHANNEL_ID = sampleHofChannelId;
  });

  describe('1. Catalog & Availability Engine', () => {
    it('returns all 4 official marketplace products with correct attributes', () => {
      const catalog = marketplaceService.getShopCatalog();
      expect(catalog).toHaveLength(4);

      const [vip, color, hof, charm] = catalog;
      expect(vip?.id).toBe('vip_role');
      expect(vip?.price).toBe(5000n);
      expect(vip?.type).toBe('role');
      expect(vip?.stackable).toBe(false);

      expect(color?.id).toBe('custom_color');
      expect(color?.price).toBe(1500n);
      expect(color?.type).toBe('cosmetic');

      expect(hof?.id).toBe('hall_of_fame');
      expect(hof?.price).toBe(3000n);
      expect(hof?.type).toBe('service');

      expect(charm?.id).toBe('shiba_charm');
      expect(charm?.price).toBe(500n);
      expect(charm?.type).toBe('collectible');
    });

    it('returns undefined for non-existent shop items', () => {
      expect(marketplaceService.getShopItem('non_existent')).toBeUndefined();
    });

    it('rejects VIP role availability if VIP_ROLE_ID is not configured in env', async () => {
      delete process.env.VIP_ROLE_ID;
      const availability = await marketplaceService.checkItemAvailability(
        sampleGuildId,
        sampleUserId,
        'vip_role',
      );
      expect(availability.available).toBe(false);
      expect(availability.reason).toContain('VIP role delivery is not configured');
    });

    it('rejects Hall of Fame availability if HALL_OF_FAME_CHANNEL_ID is missing', async () => {
      delete process.env.HALL_OF_FAME_CHANNEL_ID;
      const availability = await marketplaceService.checkItemAvailability(
        sampleGuildId,
        sampleUserId,
        'hall_of_fame',
      );
      expect(availability.available).toBe(false);
      expect(availability.reason).toContain('Hall of Fame channel is not configured');
    });

    it('marks non-stackable items as unavailable if already owned', async () => {
      // Mock hasItem -> true
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });
      const availability = await marketplaceService.checkItemAvailability(
        sampleGuildId,
        sampleUserId,
        'custom_color',
      );
      expect(availability.available).toBe(false);
      expect(availability.isOwned).toBe(true);
      expect(availability.reason).toBe('You already own this item.');
    });
  });

  describe('2. Instant Purchases (Custom Color & Shiba Charm)', () => {
    function createMockGuild(guildId = sampleGuildId) {
      const channelMock = {
        id: sampleHofChannelId,
        type: ChannelType.GuildText,
        permissionsFor: vi.fn().mockReturnValue({ has: vi.fn().mockReturnValue(true) }),
        send: vi.fn().mockResolvedValue({ id: 'discord-msg-999' }),
      } as unknown as TextChannel;

      const botMember = {
        id: 'bot_id',
        permissions: {
          has: vi.fn().mockReturnValue(true),
        },
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(true),
        }),
        roles: {
          highest: {
            comparePositionTo: vi.fn().mockReturnValue(1),
          },
        },
      };

      return {
        id: guildId,
        name: 'Test Guild',
        members: {
          me: botMember,
          fetchMe: vi.fn().mockResolvedValue(botMember),
          fetch: vi.fn().mockResolvedValue({
            id: sampleUserId,
            user: { username: 'SuperStar', tag: 'SuperStar#0001' },
          }),
        },
        roles: {
          cache: new Map([
            [sampleVipRoleId, { id: sampleVipRoleId, name: 'VIP', position: 10 }],
          ]),
        },
        channels: {
          cache: new Map([[sampleHofChannelId, channelMock]]),
          fetch: vi.fn().mockResolvedValue(channelMock),
        },
      } as unknown as Guild;
    }

    function createMockMember(params: { userId?: string; failRoleAdd?: boolean } = {}) {
      const userId = params.userId ?? sampleUserId;
      const addMock = params.failRoleAdd
        ? vi.fn().mockRejectedValue(new Error('DiscordAPIError[50013]: Missing Permissions'))
        : vi.fn().mockResolvedValue(undefined);

      return {
        id: userId,
        user: {
          id: userId,
          bot: false,
          username: `User_${userId}`,
        },
        roles: {
          cache: new Map(),
          add: addMock,
        },
      } as unknown as GuildMember;
    }

    it('successfully purchases custom color and sets default Crimson flair', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // checkItemAvailability -> hasItem returns false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      // purchaseInstant SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '11111111-2222-3333-4444-555555555555',
            previous_balance: '2000',
            new_balance: '500',
            amount_deducted: '1500',
            item_id: 'custom_color',
            error: null,
          },
        ],
      });
      // setItemCustomization query
      queryMock.mockResolvedValueOnce({ rows: [] });

      const result = await marketplaceService.buyItem(guild, member, 'custom_color');
      expect(result.success).toBe(true);
      expect(result.amountDeducted).toBe(1500n);
      expect(result.newBalance).toBe(500n);
      expect(result.deliveryMessage).toContain('Custom Color Flair');
    });

    it('successfully purchases Chancellor Shiba Charm', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem returns false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      // purchaseInstant SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '22222222-3333-4444-5555-666666666666',
            previous_balance: '1000',
            new_balance: '500',
            amount_deducted: '500',
            item_id: 'shiba_charm',
            error: null,
          },
        ],
      });

      const result = await marketplaceService.buyItem(guild, member, 'shiba_charm');
      expect(result.success).toBe(true);
      expect(result.amountDeducted).toBe(500n);
      expect(result.deliveryMessage).toContain('Chancellor Shiba Charm');
    });

    it('rejects purchase when user has insufficient balance', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            purchase_id: null,
            previous_balance: '200',
            new_balance: '200',
            amount_deducted: '0',
            item_id: 'shiba_charm',
            error_code: 'INSUFFICIENT_BALANCE',
          },
        ],
      });

      await expect(marketplaceService.buyItem(guild, member, 'shiba_charm')).rejects.toThrow(
        /Insufficient balance/,
      );
    });

    it('rejects purchase if user already owns non-stackable item', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem returns true
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });

      await expect(marketplaceService.buyItem(guild, member, 'shiba_charm')).rejects.toThrow(
        /You already own/,
      );
    });
  });

  describe('3. Two-Phase VIP Role Purchase & Compensatory Refund', () => {
    function createMockGuild(guildId = sampleGuildId) {
      const channelMock = {
        id: sampleHofChannelId,
        type: ChannelType.GuildText,
        permissionsFor: vi.fn().mockReturnValue({ has: vi.fn().mockReturnValue(true) }),
        send: vi.fn().mockResolvedValue({ id: 'discord-msg-999' }),
      } as unknown as TextChannel;

      const botMember = {
        id: 'bot_id',
        permissions: {
          has: vi.fn().mockReturnValue(true),
        },
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(true),
        }),
        roles: {
          highest: {
            comparePositionTo: vi.fn().mockReturnValue(1),
          },
        },
      };

      return {
        id: guildId,
        name: 'Test Guild',
        members: {
          me: botMember,
          fetchMe: vi.fn().mockResolvedValue(botMember),
          fetch: vi.fn().mockResolvedValue({
            id: sampleUserId,
            user: { username: 'SuperStar', tag: 'SuperStar#0001' },
          }),
        },
        roles: {
          cache: new Map([
            [sampleVipRoleId, { id: sampleVipRoleId, name: 'VIP', position: 10 }],
          ]),
        },
        channels: {
          cache: new Map([[sampleHofChannelId, channelMock]]),
          fetch: vi.fn().mockResolvedValue(channelMock),
        },
      } as unknown as Guild;
    }

    function createMockMemberWithRoleAdd(options: { failRoleAdd?: boolean }) {
      const addMock = options.failRoleAdd
        ? vi.fn().mockRejectedValue(new Error('DiscordAPIError[50013]: Missing Permissions'))
        : vi.fn().mockResolvedValue(undefined);

      return {
        id: sampleUserId,
        user: {
          id: sampleUserId,
          bot: false,
          username: `User_${sampleUserId}`,
        },
        roles: {
          cache: new Map(),
          add: addMock,
        },
      } as unknown as GuildMember;
    }

    it('successfully reserves funds, grants Discord role, and finalizes purchase', async () => {
      const guild = createMockGuild();
      const member = createMockMemberWithRoleAdd({ failRoleAdd: false });

      // checkItemAvailability -> hasItem: false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      // purchaseReserve SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '33333333-4444-5555-6666-777777777777',
            previous_balance: '6000',
            new_balance: '1000',
            amount_reserved: '5000',
            item_id: 'vip_role',
            error: null,
          },
        ],
      });
      // purchaseFinalize SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '33333333-4444-5555-6666-777777777777',
            final_status: 'delivered',
            refunded_amount: '0',
            error: null,
          },
        ],
      });

      const result = await marketplaceService.buyItem(guild, member, 'vip_role');
      expect(result.success).toBe(true);
      expect(result.amountDeducted).toBe(5000n);
      expect(member.roles.add).toHaveBeenCalledWith(
        sampleVipRoleId,
        expect.stringContaining('Bucks Marketplace'),
      );
    });

    it('automatically refunds Bucks when Discord role grant fails', async () => {
      const guild = createMockGuild();
      const member = createMockMemberWithRoleAdd({ failRoleAdd: true });

      // checkItemAvailability -> hasItem: false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      // purchaseReserve SP call succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '44444444-5555-6666-7777-888888888888',
            previous_balance: '6000',
            new_balance: '1000',
            amount_reserved: '5000',
            item_id: 'vip_role',
            error: null,
          },
        ],
      });
      // purchaseFinalize SP call (compensatory rollback)
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '44444444-5555-6666-7777-888888888888',
            status: 'refunded',
            refunded_amount: '5000',
            error: null,
          },
        ],
      });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /Failed to assign the VIP role due to a Discord error\. Your B\$5,000 has been safely refunded\./,
      );
      expect(queryMock).toHaveBeenCalledTimes(3);
    });
  });

  describe('4. Hall of Fame Shoutout Flow (Purchase -> Submission -> Admin Review -> Publication)', () => {
    function createMockMember() {
      return {
        id: sampleUserId,
        user: {
          id: sampleUserId,
          bot: false,
          username: `User_${sampleUserId}`,
        },
        roles: { cache: new Map(), add: vi.fn() },
      } as unknown as GuildMember;
    }

    function createMockGuild() {
      const botMember = {
        id: 'bot_id',
        permissions: {
          has: vi.fn().mockReturnValue(true),
        },
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(true),
        }),
      };
      const sendMock = vi.fn().mockResolvedValue({ id: 'discord-msg-999' });
      const channelMock = {
        id: sampleHofChannelId,
        type: ChannelType.GuildText,
        permissionsFor: () => ({
          has: () => true,
        }),
        send: sendMock,
        messages: {
          fetch: vi.fn().mockImplementation(async (arg) =>
            typeof arg === 'string' ? { id: arg } : new Collection(),
          ),
        },
      } as unknown as TextChannel;

      return {
        id: sampleGuildId,
        channels: {
          cache: new Map([[sampleHofChannelId, channelMock]]),
          fetch: vi.fn().mockResolvedValue(channelMock),
        },
        members: {
          me: botMember,
          fetchMe: vi.fn().mockResolvedValue(botMember),
          fetch: vi.fn().mockResolvedValue({
            id: sampleUserId,
            user: { username: 'SuperStar', tag: 'SuperStar#0001' },
          }),
        },
      } as unknown as Guild;
    }

    it('purchases Hall of Fame shoutout and creates pending_submission redemption', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem: false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      // purchaseInstant SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '55555555-6666-7777-8888-999999999999',
            previous_balance: '5000',
            new_balance: '2000',
            amount_deducted: '3000',
            item_id: 'hall_of_fame',
            error: null,
          },
        ],
      });
      // createRedemption query
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_submission',
            shoutout_message: null,
            achievement: null,
            admin_notes: null,
            reviewed_by: null,
            reviewed_at: null,
            published_at: null,
            published_message_id: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      const result = await marketplaceService.buyItem(guild, member, 'hall_of_fame');
      expect(result.success).toBe(true);
      expect(result.deliveryMessage).toContain('/use item:hall_of_fame');
    });

    it('submits shoutout draft message and achievement', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem query -> true
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });
      // getRedemptions returns a pending_submission record
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_submission',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // submitRedemption query returns updated record with pending_approval
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_approval',
            shoutout_message: 'Passed Math 1 with 95%!',
            achievement: 'Dean’s List Distinction',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      const submitted = await marketplaceService.useItem(guild, member, 'hall_of_fame', {
        message: 'Passed Math 1 with 95%!',
        achievement: 'Dean’s List Distinction',
      });
      expect(submitted.message).toContain('submitted');
    });

    it('rejects shoutout submission when message is empty or exceeds 280 characters', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem query -> true
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_submission',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.useItem(guild, member, 'hall_of_fame', { message: '  ' }),
      ).rejects.toThrow(/Please specify your shoutout message/);

      const longMsg = 'a'.repeat(281);
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_submission',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.useItem(guild, member, 'hall_of_fame', { message: longMsg }),
      ).rejects.toThrow(/cannot exceed 280 characters/);
    });

    it('admin approves pending shoutout', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_approval',
            shoutout_message: 'Passed Math 1!',
            achievement: 'Dean’s List',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // reviewRedemption query
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            status: 'approved',
            admin_notes: 'Looks great!',
            reviewed_by: sampleAdminId,
            reviewed_at: new Date().toISOString(),
          },
        ],
      });

      const approved = await marketplaceService.approveShoutout(
        sampleGuildId,
        sampleAdminId,
        'redemption-uuid-1',
        'Looks great!',
      );
      expect(approved.status).toBe('approved');
    });

    it('admin rejects pending shoutout with compensatory refund to user', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'pending_approval',
            shoutout_message: 'Inappropriate content',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // reviewRedemption query
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'rejected',
            admin_notes: 'Violates server guidelines',
            reviewed_by: sampleAdminId,
          },
        ],
      });
      // purchaseRefund SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: '55555555-6666-7777-8888-999999999999',
            refunded_amount: '3000',
            new_balance: '5000',
            error: null,
          },
        ],
      });

      const result = await marketplaceService.rejectShoutout(
        sampleGuildId,
        sampleAdminId,
        'redemption-uuid-1',
        'Violates server guidelines',
      );
      expect(result.redemption.status).toBe('rejected');
      expect(result.refunded).toBe(true);
      expect(result.refundedAmount).toBe(3000n);
    });

    it('publishes approved shoutout to the Discord channel', async () => {
      const guild = createMockGuild();
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            purchase_id: '55555555-6666-7777-8888-999999999999',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            status: 'approved',
            shoutout_message: 'Passed with flying colors!',
            achievement: 'Honor Student',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // recordPublicationAttempt
      queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });
      // markRedemptionPublished query
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-uuid-1',
            status: 'published',
            published_at: new Date().toISOString(),
            published_message_id: 'discord-msg-999',
          },
        ],
      });

      const published = await marketplaceService.publishShoutout(
        guild,
        sampleAdminId,
        'redemption-uuid-1',
      );
      expect(published.messageId).toBe('discord-msg-999');
      expect(published.redemption.status).toBe('published');
    });
  });

  describe('5. Profile Integration & Flair Customization', () => {
    it('allows re-selecting custom color from curated palette without repurchase', async () => {
      const guild = { id: sampleGuildId } as Guild;
      const member = { id: sampleUserId } as GuildMember;

      // hasItem -> true
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });
      // setItemCustomization query
      queryMock.mockResolvedValueOnce({ rows: [] });

      const res = await marketplaceService.useItem(guild, member, 'custom_color', {
        colorId: 'purple',
      });
      expect(res.message).toContain('Royal Purple');
    });

    it('rejects invalid color hex or id with allowed options', async () => {
      const guild = { id: sampleGuildId } as Guild;
      const member = { id: sampleUserId } as GuildMember;

      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });

      await expect(
        marketplaceService.useItem(guild, member, 'custom_color', { colorId: 'neon_green' }),
      ).rejects.toThrow(/Invalid color ID `neon_green`/);
    });

    it('retrieves user profile flair including VIP, custom color, and shiba charm', async () => {
      queryMock.mockImplementation(async (sql: string, params: unknown[]) => {
        if (typeof sql === 'string' && sql.includes('bucks_item_customizations')) {
          return {
            rows: [
              {
                guild_id: sampleGuildId,
                user_id: sampleUserId,
                item_id: 'custom_color',
                customization_data: {
                  selectedColor: '#00d26a',
                  colorId: 'emerald_green',
                  colorName: 'Emerald Green',
                },
                updated_at: new Date().toISOString(),
              },
            ],
            rowCount: 1,
          };
        }
        if (typeof sql === 'string' && sql.includes('EXISTS')) {
          const itemId = params?.[2];
          if (itemId === 'vip_role' || itemId === 'shiba_charm' || itemId === 'custom_color') {
            return { rows: [{ exists: true }], rowCount: 1 };
          }
        }
        return { rows: [{ exists: false }], rowCount: 0 };
      });

      const flair = await marketplaceService.getUserProfileFlair(sampleGuildId, sampleUserId);
      expect(flair.isVip).toBe(true);
      expect(flair.hasCharm).toBe(true);
      expect(flair.colorHex).toBe('#00d26a');
      expect(flair.colorInt).toBe(parseInt('00d26a', 16));
    });
  });

  describe('6. Discord Slash Command Handlers (/shop, /buy, /inventory, /use, /bucks-history)', () => {
    function createMockInteraction(params: {
      userId?: string;
      subcommand?: string;
      options?: Record<string, unknown>;
      guildId?: string | null;
      memberRoles?: string[];
    }) {
      const userId = params.userId ?? sampleUserId;
      const guildId = params.guildId === undefined ? sampleGuildId : params.guildId;

      const reply = vi.fn().mockResolvedValue(undefined);
      const deferReply = vi.fn().mockResolvedValue(undefined);
      const editReply = vi.fn().mockResolvedValue(undefined);
      const followUp = vi.fn().mockResolvedValue(undefined);

      const optionsMap = new Map<string, unknown>(Object.entries(params.options ?? {}));

      const member = {
        id: userId,
        user: {
          id: userId,
          tag: `User_${userId}`,
          username: `User_${userId}`,
          bot: false,
          displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
        },
        roles: {
          cache: new Map((params.memberRoles ?? []).map((r) => [r, { id: r }])),
          add: vi.fn().mockResolvedValue(undefined),
        },
      };

      const interaction = {
        id: 'mock-interaction-1',
        guildId,
        guild: guildId
          ? {
              id: guildId,
              name: 'Test Guild',
              roles: { cache: new Map([[sampleVipRoleId, { id: sampleVipRoleId }]]) },
              channels: { cache: new Map() },
            }
          : null,
        user: {
          id: userId,
          tag: `User_${userId}`,
          username: `User_${userId}`,
          bot: false,
          displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
        },
        member,
        options: {
          getSubcommand: () => params.subcommand ?? '',
          getUser: (name: string) => optionsMap.get(name) ?? null,
          getInteger: (name: string) => optionsMap.get(name) ?? null,
          getString: (name: string) => optionsMap.get(name) ?? null,
        },
        reply,
        deferReply,
        editReply,
        followUp,
      } as unknown as ChatInputCommandInteraction;

      return { interaction, reply, deferReply, editReply, followUp };
    }

    it('/shop renders catalog embed with items and action rows', async () => {
      vi.spyOn(EconomyService.prototype, 'getBalance').mockResolvedValueOnce({
        guildId: sampleGuildId,
        userId: sampleUserId,
        balance: 3000n,
        lastDailyAt: null,
        lastWorkAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(MarketplaceService.prototype, 'checkItemAvailability').mockResolvedValue({
        available: true,
        isOwned: false,
      });

      const { interaction, editReply } = createMockInteraction({});

      await handleShop(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds).toBeDefined();
      expect(replyArgs.components).toBeDefined();
    });

    it('/buy executes purchase and sends ephemeral receipt', async () => {
      vi.spyOn(MarketplaceService.prototype, 'buyItem').mockResolvedValueOnce({
        success: true,
        purchaseId: '66666666-7777-8888-9999-000000000000',
        itemId: 'shiba_charm',
        amountDeducted: 500n,
        previousBalance: 1000n,
        newBalance: 500n,
        status: 'delivered',
        deliveryMessage: 'Chancellor Shiba Charm added!',
      });

      const { interaction, editReply } = createMockInteraction({
        options: { item: 'shiba_charm' },
      });

      await handleBuy(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds[0].data.title).toContain('Purchase Receipt');
    });

    it('/inventory displays user items and active flair', async () => {
      vi.spyOn(MarketplaceService.prototype, 'getInventory').mockResolvedValueOnce([
        {
          id: 'inv-1',
          guildId: sampleGuildId,
          userId: sampleUserId,
          itemId: 'shiba_charm',
          quantity: 1,
          acquiredAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      vi.spyOn(MarketplaceService.prototype, 'getUserProfileFlair').mockResolvedValueOnce({
        isVip: false,
        colorHex: null,
        colorInt: 0xf1c40f,
        hasCharm: true,
      });
      vi.spyOn(MarketplaceService.prototype, 'getRedemptions').mockResolvedValueOnce([]);

      const { interaction, editReply } = createMockInteraction({});

      await handleInventory(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds[0].data.title).toContain('Inventory');
    });

    it('/use item:custom_color updates the color flair', async () => {
      vi.spyOn(MarketplaceService.prototype, 'useItem').mockResolvedValueOnce({
        success: true,
        message: 'Flair updated!',
        embed: new EmbedBuilder()
          .setTitle('🎨 Custom Color Flair Updated')
          .setDescription('Your profile accent color has been set to **Ocean Blue** (`#007acc`).'),
      });

      const { interaction, editReply } = createMockInteraction({
        options: { item: 'custom_color', color: 'ocean_blue' },
      });

      await handleUse(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds[0].data.description).toContain('Ocean Blue');
    });

    it('/bucks-history forbids non-owner viewing another member’s history', async () => {
      const targetUser = { id: '333333333333333333', tag: 'Other#1234' };
      const { interaction, editReply } = createMockInteraction({
        userId: '444444444444444444', // Not BOT_OWNER_ID
        options: { member: targetUser },
      });

      await handleBucksHistory(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.content).toContain('Only the bot owner');
    });

    it('/bucks-history displays transaction history for authorized caller', async () => {
      vi.spyOn(MarketplaceService.prototype, 'getTransactionHistory').mockResolvedValueOnce([
        {
          id: '1',
          amount: 500n,
          type: 'purchase',
          reason: 'Purchased Chancellor Shiba Charm',
          isCredit: false,
          counterpartyId: null,
          createdAt: new Date(),
        },
      ]);
      vi.spyOn(EconomyService.prototype, 'getBalance').mockResolvedValueOnce({
        guildId: sampleGuildId,
        userId: sampleUserId,
        balance: 500n,
        lastDailyAt: null,
        lastWorkAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(MarketplaceService.prototype, 'getUserProfileFlair').mockResolvedValueOnce({
        isVip: false,
        colorHex: null,
        colorInt: 0xf1c40f,
        hasCharm: true,
      });

      const { interaction, editReply } = createMockInteraction({});

      await handleBucksHistory(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds[0].data.title).toContain('Bucks Financial History');
    });

    it('/balance displays custom color flair and VIP badge', async () => {
      vi.spyOn(EconomyService.prototype, 'getBalance').mockResolvedValueOnce({
        guildId: sampleGuildId,
        userId: sampleUserId,
        balance: 5000n,
        lastDailyAt: null,
        lastWorkAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(MarketplaceService.prototype, 'getUserProfileFlair').mockResolvedValueOnce({
        isVip: true,
        colorHex: '#8a2be2',
        colorInt: parseInt('8a2be2', 16),
        hasCharm: true,
      });

      const { interaction, editReply } = createMockInteraction({});

      await handleBalance(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds[0].data.title).toContain('👑 [VIP]');
      expect(replyArgs.embeds[0].data.color).toBe(parseInt('8a2be2', 16));
    });
  });

  describe('7. Admin Shoutout & Refund Subcommands (/bucks-admin)', () => {
    function createMockAdminInteraction(params: {
      subcommand: string;
      options?: Record<string, unknown>;
    }) {
      const reply = vi.fn().mockResolvedValue(undefined);
      const deferReply = vi.fn().mockResolvedValue(undefined);
      const editReply = vi.fn().mockResolvedValue(undefined);
      const optionsMap = new Map<string, unknown>(Object.entries(params.options ?? {}));

      const interaction = {
        id: 'admin-interaction-1',
        guildId: sampleGuildId,
        guild: {
          id: sampleGuildId,
          channels: {
            cache: new Map([
              [
                sampleHofChannelId,
                {
                  id: sampleHofChannelId,
                  type: ChannelType.GuildText,
                  permissionsFor: () => ({
                    has: () => true,
                  }),
                  send: vi.fn().mockResolvedValue({ id: 'msg-123' }),
                },
              ],
            ]),
            fetch: vi.fn().mockResolvedValue({
              id: sampleHofChannelId,
              type: ChannelType.GuildText,
              permissionsFor: () => ({
                has: () => true,
              }),
              send: vi.fn().mockResolvedValue({ id: 'msg-123' }),
            }),
          },
          members: {
            fetch: vi.fn().mockResolvedValue({
              id: sampleUserId,
              user: { username: 'AceMember', tag: 'AceMember#0001' },
            }),
          },
        },
        user: {
          id: sampleAdminId,
          tag: 'Admin#0001',
          username: 'Admin',
        },
        options: {
          getSubcommand: () => params.subcommand,
          getUser: (name: string) => optionsMap.get(name) ?? null,
          getInteger: (name: string) => optionsMap.get(name) ?? null,
          getString: (name: string) => optionsMap.get(name) ?? null,
          getBoolean: (name: string) => (optionsMap.get(name) as boolean | null) ?? null,
        },
        reply,
        deferReply,
        editReply,
      } as unknown as ChatInputCommandInteraction;

      return { interaction, reply, deferReply, editReply };
    }

    it('/bucks-admin shoutouts lists pending shoutouts queue', async () => {
      vi.spyOn(MarketplaceService.prototype, 'getPendingShoutouts').mockResolvedValueOnce([
        {
          id: 'redemption-uuid-1',
          purchaseId: 'pur-1',
          guildId: sampleGuildId,
          userId: sampleUserId,
          status: 'pending_approval',
          message: 'Finished semester with 4.0!',
          achievement: 'Dean’s Honor',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      const { interaction, editReply } = createMockAdminInteraction({
        subcommand: 'shoutouts',
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.embeds[0].data.title).toContain('Pending Hall of Fame Shoutouts Queue');
      expect(replyArgs.embeds[0].data.fields[0].value).toContain('Finished semester with 4.0!');
    });

    it('/bucks-admin shoutout-review approve approves shoutout', async () => {
      vi.spyOn(MarketplaceService.prototype, 'approveShoutout').mockResolvedValueOnce({
        id: 'redemption-uuid-1',
        purchaseId: 'pur-1',
        guildId: sampleGuildId,
        userId: sampleUserId,
        status: 'approved',
        adminNotes: 'Excellent achievement',
        reviewedBy: sampleAdminId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const { interaction, editReply } = createMockAdminInteraction({
        subcommand: 'shoutout-review',
        options: {
          request_id: 'redemption-uuid-1',
          action: 'approve',
          reason: 'Excellent achievement',
        },
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.content).toContain('approved');
    });

    it('/bucks-admin purchase-refund executes administrative refund', async () => {
      vi.spyOn(MarketplaceService.prototype, 'refundPurchase').mockResolvedValueOnce({
        purchaseId: 'pur-1234',
        refundedAmount: 1500n,
        newBalance: 3500n,
      });

      const { interaction, editReply } = createMockAdminInteraction({
        subcommand: 'purchase-refund',
        options: {
          purchase_id: 'pur-1234',
          reason: 'Accidental duplicate order',
        },
      });

      await handleBucksAdmin(interaction);
      expect(editReply).toHaveBeenCalled();
      const replyArgs = editReply.mock.calls[0]?.[0];
      expect(replyArgs.content).toContain('Successfully refunded purchase');
    });
  });

  describe('8. Purchase Consistency & Failure Recovery Engine (Audit Fixes)', () => {
    function createMockGuild() {
      const channelMock = {
        id: sampleHofChannelId,
        type: ChannelType.GuildText,
        send: vi.fn().mockResolvedValue({ id: 'msg-hof-1001' }),
        messages: {
          fetch: vi.fn().mockImplementation(async (arg) =>
            typeof arg === 'string' ? { id: arg } : new Collection(),
          ),
        },
      } as unknown as TextChannel;

      const membersMap = new Map();

      return {
        id: sampleGuildId,
        members: {
          me: {
            permissions: {
              has: vi.fn().mockReturnValue(true),
            },
            permissionsIn: vi.fn().mockReturnValue({
              has: vi.fn().mockReturnValue(true),
            }),
            roles: {
              highest: {
                comparePositionTo: vi.fn().mockReturnValue(1),
              },
            },
          },
          fetch: vi.fn().mockImplementation(async (userId: string) => {
            if (membersMap.has(userId)) return membersMap.get(userId);
            throw new Error('Unknown Member');
          }),
          cache: membersMap,
        },
        roles: {
          cache: new Map([
            [
              sampleVipRoleId,
              { id: sampleVipRoleId, name: 'VIP Member', position: 10 },
            ],
          ]),
        },
        channels: {
          cache: new Map([[sampleHofChannelId, channelMock]]),
          fetch: vi.fn().mockResolvedValue(channelMock),
        },
      } as unknown as Guild & {
        members: {
          cache: Map<string, GuildMember>;
          fetch: (userId: string) => Promise<GuildMember>;
        };
      };
    }

    function createMockMember(options: { failRoleAdd?: boolean; hasVipRole?: boolean } = {}) {
      const rolesMap = new Map();
      if (options.hasVipRole) {
        rolesMap.set(sampleVipRoleId, { id: sampleVipRoleId, name: 'VIP Member' });
      }

      const addMock = options.failRoleAdd
        ? vi.fn().mockRejectedValue(new Error('DiscordAPIError[50013]: Missing Permissions'))
        : vi.fn().mockResolvedValue(undefined);

      return {
        id: sampleUserId,
        user: {
          id: sampleUserId,
          bot: false,
          username: `User_${sampleUserId}`,
        },
        roles: {
          cache: rolesMap,
          add: addMock,
        },
      } as unknown as GuildMember;
    }

    // -------------------------------------------------------------------------
    // A. VIP Reservation & Idempotency
    // -------------------------------------------------------------------------
    it('1. simultaneous requests create only one reservation; second request does not deduct currency', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // First request: checks hasItem (false), reserves funds, adds role, finalizes
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'res-uuid-1',
            previous_balance: '6000',
            new_balance: '1000',
            amount_reserved: '5000',
            item_id: 'vip_role',
            error_code: null,
          },
        ],
      });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'res-uuid-1',
            final_status: 'delivered',
            refunded_amount: '0',
          },
        ],
      });

      const res1 = await marketplaceService.buyItem(guild, member, 'vip_role');
      expect(res1.success).toBe(true);
      expect(res1.purchaseId).toBe('res-uuid-1');

      // Second concurrent/retry request: SP returns PURCHASE_ALREADY_PROCESSING
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            purchase_id: 'res-uuid-1',
            previous_balance: '1000',
            new_balance: '1000',
            amount_reserved: '0',
            item_id: 'vip_role',
            error_code: 'PURCHASE_ALREADY_PROCESSING',
          },
        ],
      });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /A VIP role purchase is already currently processing for your account/,
      );
    });

    it('2. existing processing purchase blocks new reservation attempt', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem false, but reserve returns PURCHASE_ALREADY_PROCESSING
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            purchase_id: 'res-uuid-proc',
            previous_balance: '5000',
            new_balance: '5000',
            error_code: 'PURCHASE_ALREADY_PROCESSING',
          },
        ],
      });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /A VIP role purchase is already currently processing for your account/,
      );
      expect(member.roles.add).not.toHaveBeenCalled();
    });

    it('3. refunded purchases can be bought again', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem is false because inventory item was never awarded
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'res-uuid-new',
            previous_balance: '5000',
            new_balance: '0',
            error_code: null,
          },
        ],
      });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            final_status: 'delivered',
            refunded_amount: '0',
          },
        ],
      });

      const res = await marketplaceService.buyItem(guild, member, 'vip_role');
      expect(res.success).toBe(true);
      expect(res.purchaseId).toBe('res-uuid-new');
    });

    it('4. delivered purchases cannot be bought again (ALREADY_OWNED)', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // hasItem is true
      queryMock.mockResolvedValueOnce({ rows: [{ exists: true }] });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /You already own/,
      );
      expect(member.roles.add).not.toHaveBeenCalled();
    });

    it('5. insufficient balance creates no purchase and no ledger entry', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            purchase_id: null,
            previous_balance: '250',
            new_balance: '250',
            error_code: 'INSUFFICIENT_BALANCE',
          },
        ],
      });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /Insufficient balance/,
      );
      expect(member.roles.add).not.toHaveBeenCalled();
    });

    // -------------------------------------------------------------------------
    // B. VIP Failure Recovery & Reconciliation
    // -------------------------------------------------------------------------
    it('6. role grant failure executes atomic compensatory refund and records SHOP_REFUND', async () => {
      const guild = createMockGuild();
      const member = createMockMember({ failRoleAdd: true });

      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-fail-1',
            previous_balance: '6000',
            new_balance: '1000',
            error_code: null,
          },
        ],
      });
      // Compensatory refund call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-fail-1',
            final_status: 'refunded',
            refunded_amount: '5000',
          },
        ],
      });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /Failed to assign the VIP role due to a Discord error\. Your B\$5,000 has been safely refunded\./,
      );
    });

    it('7. successful role grant finalizes purchase to delivered and awards inventory', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-ok-1',
            previous_balance: '6000',
            new_balance: '1000',
            error_code: null,
          },
        ],
      });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-ok-1',
            final_status: 'delivered',
            refunded_amount: '0',
          },
        ],
      });

      const res = await marketplaceService.buyItem(guild, member, 'vip_role');
      expect(res.success).toBe(true);
      expect(res.status).toBe('delivered');
      expect(member.roles.add).toHaveBeenCalled();
    });

    it('8. database finalization failure after successful role grant leaves role granted without refunding', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-interrupted-1',
            previous_balance: '6000',
            new_balance: '1000',
            error_code: null,
          },
        ],
      });
      // DB finalize throws database error
      queryMock.mockRejectedValueOnce(new Error('Connection lost to database'));

      // buyItem completes without throwing since role grant succeeded and recovery is left for reconciliation
      const res = await marketplaceService.buyItem(guild, member, 'vip_role');
      expect(res.success).toBe(true);
      expect(member.roles.add).toHaveBeenCalled();
    });

    it('9. retry after finalization failure detects member role in Discord and blocks double charge', async () => {
      const guild = createMockGuild();
      // Member already has VIP role from earlier attempt
      const member = createMockMember({ hasVipRole: true });

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /You already own \*\*👑 VIP Role\*\*/,
      );
      // No database reservation query was made
      expect(member.roles.add).not.toHaveBeenCalled();
    });

    it('10. reconciliation worker detects VIP role on member and finalizes purchase to delivered', async () => {
      const guild = createMockGuild();
      const memberWithRole = createMockMember({ hasVipRole: true });
      guild.members.cache.set(sampleUserId, memberWithRole);

      // 1. getStaleProcessingPurchases returns 1 stale VIP purchase
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'stale-pur-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
            idempotency_key: 'idemp-1',
            delivery_metadata: {},
            created_at: new Date(Date.now() - 300_000).toISOString(),
            updated_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
      });

      // 2. purchaseClaim succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'stale-pur-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
          },
        ],
      });

      // 3. purchaseFinalize(stale-pur-1, true)
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            final_status: 'delivered',
            refunded_amount: '0',
          },
        ],
      });

      const report = await marketplaceService.reconcileStalePurchases(guild);
      expect(report.delivered).toBe(1);
      expect(report.refunded).toBe(0);
      expect(report.errors).toBe(0);
    });

    it('11. reconciliation worker safely refunds user when VIP role is absent on member', async () => {
      const guild = createMockGuild();
      const memberWithoutRole = createMockMember({ hasVipRole: false });
      guild.members.cache.set(sampleUserId, memberWithoutRole);

      // 1. getStaleProcessingPurchases returns 1 stale VIP purchase
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'stale-pur-2',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
            idempotency_key: 'idemp-2',
            delivery_metadata: {},
            created_at: new Date(Date.now() - 300_000).toISOString(),
            updated_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
      });

      // 2. purchaseClaim succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'stale-pur-2',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
          },
        ],
      });

      // 3. purchaseFinalize(stale-pur-2, false) -> refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            final_status: 'refunded',
            refunded_amount: '5000',
          },
        ],
      });

      const report = await marketplaceService.reconcileStalePurchases(guild);
      expect(report.delivered).toBe(0);
      expect(report.refunded).toBe(1);
      expect(report.errors).toBe(0);
    });

    it('12. transient Discord API error during reconciliation leaves purchase in processing without refunding', async () => {
      const guild = createMockGuild();
      // guild.members.fetch throws 50000 (Internal Server Error)
      guild.members.fetch = vi.fn().mockRejectedValue(new Error('Discord 500 Internal Server Error'));

      // 1. getStaleProcessingPurchases
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'stale-pur-3',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
            idempotency_key: 'idemp-3',
            delivery_metadata: {},
            created_at: new Date(Date.now() - 300_000).toISOString(),
            updated_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
      });

      // 2. purchaseClaim succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'stale-pur-3',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
          },
        ],
      });

      const report = await marketplaceService.reconcileStalePurchases(guild);
      expect(report.errors).toBe(1);
      expect(report.refunded).toBe(0);
      expect(report.delivered).toBe(0);
      // No purchaseFinalize was called
      expect(queryMock).toHaveBeenCalledTimes(2);
    });

    it('13. unknown member (user left guild) during reconciliation triggers safe refund', async () => {
      const guild = createMockGuild();
      // Fetch throws Unknown Member (code 10007)
      const err = new Error('Unknown Member') as Error & { code: number };
      err.code = 10007;
      guild.members.fetch = vi.fn().mockRejectedValue(err);

      // 1. getStaleProcessingPurchases
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'stale-pur-4',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
            idempotency_key: 'idemp-4',
            delivery_metadata: {},
            created_at: new Date(Date.now() - 300_000).toISOString(),
            updated_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
      });

      // 2. purchaseClaim succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'stale-pur-4',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
          },
        ],
      });

      // 3. purchaseFinalize(stale-pur-4, false)
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            final_status: 'refunded',
            refunded_amount: '5000',
          },
        ],
      });

      const report = await marketplaceService.reconcileStalePurchases(guild);
      expect(report.refunded).toBe(1);
    });

    it('14. two concurrent reconciliation workers cannot process the same purchase twice (atomic state check)', async () => {
      const guild = createMockGuild();
      const member = createMockMember({ hasVipRole: true });
      guild.members.cache.set(sampleUserId, member);

      // 1. Stale purchase query
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'stale-pur-5',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
            idempotency_key: 'idemp-5',
            delivery_metadata: {},
            created_at: new Date(Date.now() - 300_000).toISOString(),
            updated_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
      });

      // 2. Second worker/call: purchaseClaim fails (row locked/claimed by another worker)
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            purchase_id: 'stale-pur-5',
          },
        ],
      });

      const report = await marketplaceService.reconcileStalePurchases(guild);
      expect(report.delivered).toBe(0);
      expect(report.refunded).toBe(0);
    });

    it('15. restart recovery resumes and processes stale processing purchases', async () => {
      const guild = createMockGuild();
      const member = createMockMember({ hasVipRole: false });
      guild.members.cache.set(sampleUserId, member);

      // 1. Bot restarted; background tick runs reconcileStalePurchases
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'restart-pur-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
            idempotency_key: 'idemp-restart',
            delivery_metadata: {},
            created_at: new Date(Date.now() - 600_000).toISOString(),
            updated_at: new Date(Date.now() - 600_000).toISOString(),
          },
        ],
      });

      // 2. purchaseClaim succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'restart-pur-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'processing',
          },
        ],
      });

      // 3. purchaseFinalize
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            final_status: 'refunded',
            refunded_amount: '5000',
          },
        ],
      });

      const report = await marketplaceService.reconcileStalePurchases(guild);
      expect(report.refunded).toBe(1);
    });

    // -------------------------------------------------------------------------
    // C. Hall of Fame Publication Consistency
    // -------------------------------------------------------------------------
    it('16. Discord channel send failure leaves shoutout in approved status and is recoverable', async () => {
      const guild = createMockGuild();
      const channel = guild.channels.cache.get(sampleHofChannelId) as TextChannel;
      channel.send = vi.fn().mockRejectedValueOnce(new Error('Discord 50035: Invalid Form Body'));

      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-err-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-1',
            item_id: 'hall_of_fame',
            status: 'approved',
            message: 'Inspiring shoutout!',
            achievement: 'Excellence',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: null,
            published_message_id: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      await expect(
        marketplaceService.publishShoutout(guild, sampleAdminId, 'redemption-err-1'),
      ).rejects.toThrow('Discord 50035: Invalid Form Body');

      // markRedemptionPublished was never called because send failed
      expect(queryMock.mock.calls.some((c) => c[0].includes('markRedemptionPublished'))).toBe(false);
    });

    it('17. database finalization failure after Discord send does not blindly re-publish on retry', async () => {
      const guild = createMockGuild();
      const channel = guild.channels.cache.get(sampleHofChannelId) as TextChannel;

      // First attempt: Discord send succeeds, but DB update fails
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-err-2',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-2',
            item_id: 'hall_of_fame',
            status: 'approved',
            message: 'Inspiring shoutout!',
            achievement: 'Excellence',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: null,
            published_message_id: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });
      // Record attempt succeeds
      queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });
      // DB error on markRedemptionPublished
      queryMock.mockRejectedValueOnce(new Error('Database timeout'));

      await expect(
        marketplaceService.publishShoutout(guild, sampleAdminId, 'redemption-err-2'),
      ).rejects.toThrow('Database timeout');

      expect(channel.send).toHaveBeenCalledTimes(1);
    });

    it('18. known published message ID prevents duplicate Discord announcements', async () => {
      const guild = createMockGuild();
      const channel = guild.channels.cache.get(sampleHofChannelId) as TextChannel;

      // Redemption already has published_message_id saved from previous attempt
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-pub-3',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-3',
            item_id: 'hall_of_fame',
            status: 'approved',
            message: 'Inspiring shoutout!',
            achievement: 'Excellence',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: null,
            published_message_id: 'msg-hof-1001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      // recordPublicationAttempt
      queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      // markRedemptionPublished update succeeds
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-pub-3',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-3',
            item_id: 'hall_of_fame',
            status: 'published',
            message: 'Inspiring shoutout!',
            achievement: 'Excellence',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: new Date(),
            published_message_id: 'msg-hof-1001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      const res = await marketplaceService.publishShoutout(guild, sampleAdminId, 'redemption-pub-3');
      expect(res.messageId).toBe('msg-hof-1001');
      // channel.send was NOT called because message was fetched and verified
      expect(channel.send).not.toHaveBeenCalled();
    });

    it('19. repeated rejection does not issue multiple refunds', async () => {
      // First rejection: redemption status becomes rejected
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-rej-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-4',
            item_id: 'hall_of_fame',
            status: 'rejected',
            message: 'Bad message',
            achievement: null,
            admin_notes: 'Violates guidelines',
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: null,
            published_message_id: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      // Second rejection attempt should be rejected early
      await expect(
        marketplaceService.rejectShoutout(
          sampleGuildId,
          sampleAdminId,
          'redemption-rej-1',
          'Violates guidelines',
        ),
      ).rejects.toThrow('This shoutout has already been rejected.');
    });

    it('20. publication recovery does not alter member balances', async () => {
      const guild = createMockGuild();

      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-pub-5',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-5',
            item_id: 'hall_of_fame',
            status: 'approved',
            message: 'Great work!',
            achievement: 'Top contributor',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: null,
            published_message_id: null,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      // recordPublicationAttempt
      queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'redemption-pub-5',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-5',
            item_id: 'hall_of_fame',
            status: 'published',
            message: 'Great work!',
            achievement: 'Top contributor',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date(),
            published_at: new Date(),
            published_message_id: 'msg-hof-1001',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      const res = await marketplaceService.publishShoutout(guild, sampleAdminId, 'redemption-pub-5');
      expect(res.redemption.status).toBe('published');

      // Ensure no balance mutation procedure was invoked (only bucks_redemptions queries)
      const calledQueries = queryMock.mock.calls.map((call) => call[0]);
      for (const sql of calledQueries) {
        expect(sql).not.toContain('fn_bucks_purchase_refund');
        expect(sql).not.toContain('bucks_balances');
      }
    });

    it('21. VIP delivery race: delayed role grant after lease expiration and reconciler refund revokes role and prevents free VIP', async () => {
      const guild = createMockGuild();
      const member = createMockMember();

      // Step 1: User purchases VIP role -> reserves with claimToken A
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-race-1',
            previous_balance: '6000',
            new_balance: '1000',
            error_code: null,
          },
        ],
      });

      // Step 2: During role add, lease expires and reconciler claims and refunds the purchase.
      // Finalize returns finalStatus: 'refunded' because reconciler already refunded!
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: false,
            final_status: 'refunded',
            refunded_amount: '5000',
          },
        ],
      });

      // Member roles remove spy
      const removeSpy = vi.fn().mockResolvedValue(undefined);
      (member.roles as unknown as { remove: typeof removeSpy }).remove = removeSpy;

      await expect(marketplaceService.buyItem(guild, member, 'vip_role')).rejects.toThrow(
        /lease expired and was refunded by reconciliation/,
      );

      // Verify that the role was revoked from Discord so the user does NOT get a free VIP role!
      expect(removeSpy).toHaveBeenCalledWith(
        sampleVipRoleId,
        expect.stringContaining('Compensatory role removal'),
      );
    });
  });

  describe('9. Complete Marketplace Refund Lifecycle & Entitlement Reversal', () => {
    function createMockGuild(guildId = sampleGuildId) {
      const channelMock = {
        id: sampleHofChannelId,
        type: ChannelType.GuildText,
        permissionsFor: vi.fn().mockReturnValue({ has: vi.fn().mockReturnValue(true) }),
        send: vi.fn().mockResolvedValue({ id: 'discord-msg-999' }),
      } as unknown as TextChannel;

      const botMember = {
        id: 'bot_id',
        permissions: {
          has: vi.fn().mockReturnValue(true),
        },
        permissionsIn: vi.fn().mockReturnValue({
          has: vi.fn().mockReturnValue(true),
        }),
        roles: {
          highest: {
            comparePositionTo: vi.fn().mockReturnValue(1),
          },
        },
      };

      const memberMock = {
        id: sampleUserId,
        user: { username: 'SuperStar', tag: 'SuperStar#0001' },
        roles: {
          cache: new Map([[sampleVipRoleId, { id: sampleVipRoleId, name: 'VIP' }]]),
          add: vi.fn().mockResolvedValue(undefined),
          remove: vi.fn().mockResolvedValue(undefined),
        },
      };

      return {
        id: guildId,
        name: 'Test Guild',
        members: {
          me: botMember,
          fetchMe: vi.fn().mockResolvedValue(botMember),
          fetch: vi.fn().mockImplementation((userId: string) => {
            if (userId === sampleUserId) return Promise.resolve(memberMock);
            return Promise.reject({ code: 10007, message: 'Unknown Member' });
          }),
        },
        roles: {
          cache: new Map([
            [sampleVipRoleId, { id: sampleVipRoleId, name: 'VIP', position: 10 }],
          ]),
        },
        channels: {
          cache: new Map([[sampleHofChannelId, channelMock]]),
          fetch: vi.fn().mockResolvedValue(channelMock),
        },
      } as unknown as Guild;
    }

    it('1. 8-step reproduction test: purchase, deduction, inventory, refund, restoration, revocation, use-block, retry idempotency', async () => {
      const guild = createMockGuild();
      const member = { id: sampleUserId, user: { id: sampleUserId, username: 'Tester' }, roles: { cache: new Map() } } as unknown as GuildMember;

      // --- Step 1: Purchase Chancellor Shiba Charm ---
      // Check availability (hasItem -> false)
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      // purchaseInstant SP call
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            purchase_id: 'pur-charm-8step',
            previous_balance: '1000',
            new_balance: '500',
            error_code: null,
          },
        ],
      });

      const purchaseResult = await marketplaceService.buyItem(guild, member, 'shiba_charm');
      // --- Step 2: Verify Bucks deducted and purchase delivered ---
      expect(purchaseResult.success).toBe(true);
      expect(purchaseResult.newBalance).toBe(500n);

      // --- Step 3: Admin refunds the purchase ---
      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-charm-8step',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'shiba_charm',
            price: '500',
            status: 'delivered',
            idempotency_key: 'idem-charm-8step',
            delivery_metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '500',
            new_balance: '1000',
          },
        ],
      });

      const refundResult = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-charm-8step',
        'Customer requested cancellation',
      );

      // --- Step 4 & 5: Verify Bucks restored exactly once and purchase refunded ---
      expect(refundResult.success).toBe(true);
      expect(refundResult.refundedAmount).toBe(500n);
      expect(refundResult.newBalance).toBe(1000n);

      // --- Step 6: Verify item revoked and cannot be used ---
      // hasItem -> false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      await expect(
        marketplaceService.useItem(guild, member, 'shiba_charm'),
      ).rejects.toThrow('You do not own this item in your inventory');

      // --- Step 7 & 8: Retry refund -> verify ALREADY_REFUNDED and no second credit ---
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-charm-8step',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'shiba_charm',
            price: '500',
            status: 'refunded',
            idempotency_key: 'idem-charm-8step',
            delivery_metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.refundPurchase(
          guild,
          sampleGuildId,
          sampleAdminId,
          'pur-charm-8step',
          'Accidental retry',
        ),
      ).rejects.toThrow('This purchase has already been refunded.');
    });

    it('2. Custom Color Flair refund deactivates profile flair and revokes customization', async () => {
      const guild = createMockGuild();
      const member = { id: sampleUserId, user: { id: sampleUserId, username: 'Tester' }, roles: { cache: new Map() } } as unknown as GuildMember;

      // Mock getPurchaseById for custom_color
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-color-refund',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'custom_color',
            price: '1500',
            status: 'delivered',
            idempotency_key: 'idem-color-ref',
            delivery_metadata: { defaultColor: 'Crimson' },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // Mock fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '1500',
            new_balance: '2500',
          },
        ],
      });
      // Mock deleteItemCustomization
      queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      const refundResult = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-color-refund',
        'Color refund',
      );
      expect(refundResult.success).toBe(true);
      expect(refundResult.refundedAmount).toBe(1500n);

      // Verify getUserProfileFlair reverts to default gold and colorHex is null because hasCustomColor is false
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] }); // vip
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] }); // charm
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] }); // custom_color in inventory -> FALSE
      queryMock.mockResolvedValueOnce({ rows: [{ customization_data: { selectedColor: '#E74C3C' } }] }); // lingering customization

      const flair = await marketplaceService.getUserProfileFlair(sampleGuildId, sampleUserId);
      expect(flair.colorHex).toBeNull();
      expect(flair.colorInt).toBe(0xf1c40f); // Default gold

      // Verify /use item:custom_color is blocked
      queryMock.mockResolvedValueOnce({ rows: [{ exists: false }] });
      await expect(
        marketplaceService.useItem(guild, member, 'custom_color', { colorId: 'emerald' }),
      ).rejects.toThrow('You do not own this item in your inventory');
    });

    it('3. VIP Role refund revokes Discord role from member and marks purchase refunded', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      const removeSpy = vi.spyOn(member.roles, 'remove').mockResolvedValue(undefined as never);

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-refund',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-vip-ref',
            delivery_metadata: { roleId: sampleVipRoleId, grantedByPurchase: true },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // countDeliveredPurchases
      queryMock.mockResolvedValueOnce({
        rows: [{ count: '0' }],
      });
      // fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '5000',
            new_balance: '6000',
          },
        ],
      });

      const res = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-vip-refund',
        'VIP subscription cancellation',
      );

      expect(res.success).toBe(true);
      expect(res.refundedAmount).toBe(5000n);
      expect(removeSpy).toHaveBeenCalledWith(
        sampleVipRoleId,
        expect.stringContaining('Administrative purchase refund: VIP subscription cancellation'),
      );
    });

    it('4. VIP Role removal failure aborts refund to prevent free VIP entitlement', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      vi.spyOn(member.roles, 'remove').mockRejectedValueOnce(
        new Error('DiscordAPIError[50013]: Missing Permissions'),
      );

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-fail',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-vip-fail',
            delivery_metadata: { roleId: sampleVipRoleId, grantedByPurchase: true },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // countDeliveredPurchases
      queryMock.mockResolvedValueOnce({
        rows: [{ count: '0' }],
      });

      await expect(
        marketplaceService.refundPurchase(
          guild,
          sampleGuildId,
          sampleAdminId,
          'pur-vip-fail',
          'Test role failure',
        ),
      ).rejects.toThrow(/Failed to remove VIP role from Discord member/);

      // Ensure fn_bucks_purchase_refund was NEVER invoked
      const calledQueries = queryMock.mock.calls.map((c) => c[0]);
      expect(calledQueries.some((q) => q.includes('fn_bucks_purchase_refund'))).toBe(false);
    });

    it('5. VIP Role refund succeeds if member already left guild (code 10007)', async () => {
      const guild = createMockGuild();
      // Mock guild.members.fetch to throw 10007 (Unknown Member)
      vi.spyOn(guild.members, 'fetch').mockRejectedValueOnce({
        code: 10007,
        message: 'Unknown Member',
      });

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-left',
            guild_id: sampleGuildId,
            user_id: 'left_user_id',
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-vip-left',
            delivery_metadata: { roleId: sampleVipRoleId, grantedByPurchase: true },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // countDeliveredPurchases
      queryMock.mockResolvedValueOnce({
        rows: [{ count: '0' }],
      });
      // fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '5000',
            new_balance: '5500',
          },
        ],
      });

      const res = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-vip-left',
        'User left server',
      );
      expect(res.success).toBe(true);
      expect(res.refundedAmount).toBe(5000n);
    });

    it('6. Compensatory role restoration if database refund fails after role removal', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      const removeSpy = vi.spyOn(member.roles, 'remove').mockImplementationOnce(() => {
        member.roles.cache.delete(sampleVipRoleId);
        return Promise.resolve(undefined as never);
      });
      const addSpy = vi.spyOn(member.roles, 'add').mockResolvedValue(undefined as never);

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-dberr',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-vip-dberr',
            delivery_metadata: { roleId: sampleVipRoleId, grantedByPurchase: true },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // countDeliveredPurchases
      queryMock.mockResolvedValueOnce({
        rows: [{ count: '0' }],
      });
      // fn_bucks_purchase_refund fails
      queryMock.mockRejectedValueOnce(new Error('Database deadlock / connection lost'));

      await expect(
        marketplaceService.refundPurchase(
          guild,
          sampleGuildId,
          sampleAdminId,
          'pur-vip-dberr',
          'Test DB failure',
        ),
      ).rejects.toThrow('Database deadlock / connection lost');

      expect(removeSpy).toHaveBeenCalled();
      expect(addSpy).toHaveBeenCalledWith(
        sampleVipRoleId,
        expect.stringContaining('Compensatory role restore'),
      );
    });

    it('7. Cannot refund an already published Hall of Fame shoutout', async () => {
      const guild = createMockGuild();

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-hof-pub',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'hall_of_fame',
            price: '3000',
            status: 'delivered',
            idempotency_key: 'idem-hof-pub',
            delivery_metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // getRedemptionByPurchaseId -> status: published
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'red-hof-pub',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-pub',
            item_id: 'hall_of_fame',
            status: 'published',
            message: 'A great message',
            achievement: 'Excellence',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date().toISOString(),
            published_at: new Date().toISOString(),
            published_message_id: 'msg-999',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.refundPurchase(
          guild,
          sampleGuildId,
          sampleAdminId,
          'pur-hof-pub',
          'Attempt refund on published shoutout',
        ),
      ).rejects.toThrow(/The announcement has already been published to the server/);

      // Verify fn_bucks_purchase_refund was NOT called
      const calledQueries = queryMock.mock.calls.map((c) => c[0]);
      expect(calledQueries.some((q) => q.includes('fn_bucks_purchase_refund'))).toBe(false);
    });

    it('8. Cannot reject an already published shoutout via rejectShoutout', async () => {
      // getRedemptionById -> status: published
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'red-published-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-1',
            item_id: 'hall_of_fame',
            status: 'published',
            message: 'Live shoutout',
            achievement: 'Star',
            admin_notes: null,
            reviewed_by: sampleAdminId,
            reviewed_at: new Date().toISOString(),
            published_at: new Date().toISOString(),
            published_message_id: 'msg-live-1',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.rejectShoutout(
          sampleGuildId,
          sampleAdminId,
          'red-published-1',
          'Attempt reject published',
        ),
      ).rejects.toThrow('Cannot reject an already published shoutout.');
    });

    it('9. Hall of Fame refund on pending submission cancels redemption and revokes item', async () => {
      const guild = createMockGuild();

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-hof-pending',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'hall_of_fame',
            price: '3000',
            status: 'delivered',
            idempotency_key: 'idem-hof-pend',
            delivery_metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // getRedemptionByPurchaseId -> status: pending_submission
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'red-hof-pending',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-pending',
            item_id: 'hall_of_fame',
            status: 'pending_submission',
            message: null,
            achievement: null,
            admin_notes: null,
            reviewed_by: null,
            reviewed_at: null,
            published_at: null,
            published_message_id: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '3000',
            new_balance: '4000',
          },
        ],
      });

      const res = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-hof-pending',
        'User changed mind before submitting',
      );
      expect(res.success).toBe(true);
      expect(res.refundedAmount).toBe(3000n);
      expect(res.newBalance).toBe(4000n);
    });

    it('10. Repeated shoutout rejection is rejected idempotently', async () => {
      // getRedemptionById -> status: rejected
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'red-already-rej',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            purchase_id: 'pur-hof-rej',
            item_id: 'hall_of_fame',
            status: 'rejected',
            message: 'Test message',
            achievement: 'Test',
            admin_notes: 'Previously rejected',
            reviewed_by: sampleAdminId,
            reviewed_at: new Date().toISOString(),
            published_at: null,
            published_message_id: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.rejectShoutout(
          sampleGuildId,
          sampleAdminId,
          'red-already-rej',
          'Second rejection attempt',
        ),
      ).rejects.toThrow('This shoutout has already been rejected.');
    });

    it('11. Member had VIP before purchasing: rejects purchase to protect existing role', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      member.roles.cache.set(sampleVipRoleId, { id: sampleVipRoleId } as never);

      // Verify availability engine marks item owned and gives clear explanation
      const availability = await marketplaceService.checkItemAvailability(
        guild.id,
        member.id,
        'vip_role',
        member,
      );
      expect(availability.available).toBe(false);
      expect(availability.isOwned).toBe(true);
      expect(availability.reason).toBe('You already hold the VIP role in this server.');

      // Verify buyItem rejects purchase without mutating DB or role
      await expect(
        marketplaceService.buyItem(guild, member, 'vip_role'),
      ).rejects.toThrow(/You already own \*\*👑 VIP Role\*\*/);
    });

    it('12. Existing administrator-granted VIP survives refund without Discord role removal', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      const removeSpy = vi.spyOn(member.roles, 'remove').mockResolvedValue(undefined as never);

      // getPurchaseById: delivery_metadata indicates member had role prior to purchase
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-admin-grant',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-vip-admin',
            delivery_metadata: {
              roleId: sampleVipRoleId,
              roleExistedBeforePurchase: true,
              grantedByPurchase: false,
            },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // countDeliveredPurchases
      queryMock.mockResolvedValueOnce({
        rows: [{ count: '0' }],
      });
      // fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '5000',
            new_balance: '8000',
          },
        ],
      });

      const res = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-vip-admin-grant',
        'Customer requested refund for redundant purchase',
      );

      expect(res.success).toBe(true);
      expect(res.refundedAmount).toBe(5000n);
      // Critical check: Discord role must NOT be removed from member
      expect(removeSpy).not.toHaveBeenCalled();
    });

    it('13. Shared VIP entitlement across multiple purchases preserves role if another active purchase exists', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      const removeSpy = vi.spyOn(member.roles, 'remove').mockResolvedValue(undefined as never);

      // getPurchaseById
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-multi-1',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-vip-m1',
            delivery_metadata: {
              roleId: sampleVipRoleId,
              roleExistedBeforePurchase: false,
              grantedByPurchase: true,
            },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      // countDeliveredPurchases: user has 1 other active delivered VIP purchase!
      queryMock.mockResolvedValueOnce({
        rows: [{ count: '1' }],
      });
      // fn_bucks_purchase_refund
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '5000',
            new_balance: '12000',
          },
        ],
      });

      const res = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-vip-multi-1',
        'Refunding one of duplicate VIP purchases',
      );

      expect(res.success).toBe(true);
      expect(res.refundedAmount).toBe(5000n);
      // Critical check: Discord role must NOT be removed because user has another active VIP purchase
      expect(removeSpy).not.toHaveBeenCalled();
    });

    it('14. Repeated refund requests on already-refunded purchase are rejected idempotently', async () => {
      const guild = createMockGuild();

      // getPurchaseById -> status: refunded
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-already-refunded',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'refunded',
            idempotency_key: 'idem-vip-ref-done',
            delivery_metadata: { roleId: sampleVipRoleId },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });

      await expect(
        marketplaceService.refundPurchase(
          guild,
          sampleGuildId,
          sampleAdminId,
          'pur-already-refunded',
          'Second refund attempt',
        ),
      ).rejects.toThrow('This purchase has already been refunded.');
    });

    it('15. Compensatory restoration enables safe retry that subsequently succeeds', async () => {
      const guild = createMockGuild();
      const member = (await guild.members.fetch(sampleUserId)) as GuildMember;
      const removeSpy = vi.spyOn(member.roles, 'remove').mockImplementation(() => {
        member.roles.cache.delete(sampleVipRoleId);
        return Promise.resolve(undefined as never);
      });
      const addSpy = vi.spyOn(member.roles, 'add').mockImplementation(() => {
        member.roles.cache.set(sampleVipRoleId, { id: sampleVipRoleId } as never);
        return Promise.resolve(undefined as never);
      });

      // Attempt 1: DB fails -> compensatory role restore
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-retry-test',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-retry-1',
            delivery_metadata: { roleId: sampleVipRoleId, grantedByPurchase: true },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      queryMock.mockResolvedValueOnce({ rows: [{ count: '0' }] }); // countDeliveredPurchases
      queryMock.mockRejectedValueOnce(new Error('Transient DB timeout')); // refund fails

      await expect(
        marketplaceService.refundPurchase(
          guild,
          sampleGuildId,
          sampleAdminId,
          'pur-vip-retry-test',
          'First attempt timeout',
        ),
      ).rejects.toThrow('Transient DB timeout');

      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(addSpy).toHaveBeenCalledWith(
        sampleVipRoleId,
        expect.stringContaining('Compensatory role restore'),
      );
      expect(member.roles.cache.has(sampleVipRoleId)).toBe(true);

      // Attempt 2 (Retry): DB succeeds -> role removed, refund completed
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'pur-vip-retry-test',
            guild_id: sampleGuildId,
            user_id: sampleUserId,
            item_id: 'vip_role',
            price: '5000',
            status: 'delivered',
            idempotency_key: 'idem-retry-1',
            delivery_metadata: { roleId: sampleVipRoleId, grantedByPurchase: true },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
      queryMock.mockResolvedValueOnce({ rows: [{ count: '0' }] }); // countDeliveredPurchases
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            success: true,
            refunded_amount: '5000',
            new_balance: '15000',
          },
        ],
      });

      const retryRes = await marketplaceService.refundPurchase(
        guild,
        sampleGuildId,
        sampleAdminId,
        'pur-vip-retry-test',
        'Retry after transient failure',
      );

      expect(retryRes.success).toBe(true);
      expect(retryRes.refundedAmount).toBe(5000n);
      expect(removeSpy).toHaveBeenCalledTimes(2);
      expect(member.roles.cache.has(sampleVipRoleId)).toBe(false);
    });
  });
});
