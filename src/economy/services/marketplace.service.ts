import crypto from 'crypto';
import {
  ChannelType,
  EmbedBuilder,
  Guild,
  GuildMember,
  PermissionsBitField,
  TextChannel,
} from 'discord.js';
import { logger } from '../../shared/logger.js';
import { MarketplaceRepository } from '../repositories/marketplace.repository.js';
import {
  COLOR_FLAIR_PALETTE,
  CURRENCY_SYMBOL,
  InventoryItem,
  PurchaseResult,
  RedemptionRecord,
  RedemptionStatus,
  ShopItem,
} from '../types.js';

export class MarketplaceService {
  private readonly repository: MarketplaceRepository;

  constructor(repository: MarketplaceRepository = new MarketplaceRepository()) {
    this.repository = repository;
  }

  /**
   * Complete static shop catalog with all 4 official products.
   */
  getShopCatalog(): ShopItem[] {
    return [
      {
        id: 'vip_role',
        name: '👑 VIP Role',
        description: 'Special VIP status role and distinctive badge in the server.',
        price: 5000n,
        type: 'role',
        benefits: 'Custom server role, exclusive VIP status, and priority standing.',
        stackable: false,
      },
      {
        id: 'custom_color',
        name: '🎨 Custom Color Flair',
        description: 'Personalized embed color and flair styling on bot profile cards.',
        price: 1500n,
        type: 'cosmetic',
        benefits: 'Choose from 8 curated hex flair colors anytime via /use item:custom_color.',
        stackable: false,
      },
      {
        id: 'hall_of_fame',
        name: '🌟 Hall of Fame Shoutout',
        description: 'Featured spotlight published in the community announcement channel.',
        price: 3000n,
        type: 'service',
        benefits: 'Staff-reviewed custom announcement celebrating your achievement.',
        stackable: false,
      },
      {
        id: 'shiba_charm',
        name: '🐕 Chancellor Shiba Charm',
        description: 'Exclusive economy lucky collectible displayed in your inventory and wallet.',
        price: 500n,
        type: 'collectible',
        benefits: 'Permanent collector badge on your /balance wallet card.',
        stackable: false,
      },
    ];
  }

  /**
   * Retrieves a shop item by ID.
   */
  getShopItem(itemId: string): ShopItem | undefined {
    return this.getShopCatalog().find((item) => item.id === itemId);
  }

  /**
   * Checks if an item is currently purchasable on a given guild,
   * taking into account server environment configuration and user ownership.
   */
  async checkItemAvailability(
    guildId: string,
    userId: string,
    itemId: string,
    member?: GuildMember,
  ): Promise<{ available: boolean; reason?: string; isOwned: boolean; isProcessing?: boolean }> {
    const item = this.getShopItem(itemId);
    if (!item) {
      return { available: false, reason: 'Item not found in catalog.', isOwned: false };
    }

    const isOwned = await this.repository.hasItem(guildId, userId, itemId);

    if (isOwned && !item.stackable) {
      return { available: false, reason: 'You already own this item.', isOwned: true };
    }

    if (itemId === 'vip_role') {
      const vipRoleId = process.env.VIP_ROLE_ID?.trim();
      if (!vipRoleId) {
        return {
          available: false,
          reason: 'VIP role delivery is not configured on this server.',
          isOwned,
        };
      }

      if (member?.roles.cache.has(vipRoleId)) {
        return {
          available: false,
          reason: 'You already hold the VIP role in this server.',
          isOwned: true,
        };
      }
    }

    if (itemId === 'hall_of_fame') {
      const hofChannelId = process.env.HALL_OF_FAME_CHANNEL_ID?.trim();
      if (!hofChannelId) {
        return {
          available: false,
          reason: 'Hall of Fame channel is not configured on this server.',
          isOwned,
        };
      }
    }

    return { available: true, isOwned };
  }

  /**
   * Executes the full purchase-to-delivery lifecycle for a product.
   */
  async buyItem(
    guild: Guild,
    member: GuildMember,
    itemId: string,
    customIdempotencyKey?: string,
  ): Promise<PurchaseResult> {
    if (member.user.bot) {
      throw new Error('Bots cannot purchase items from the marketplace.');
    }

    const item = this.getShopItem(itemId);
    if (!item) {
      throw new Error(`Unknown shop item ID: \`${itemId}\`.`);
    }

    const availability = await this.checkItemAvailability(guild.id, member.id, itemId, member);
    if (!availability.available && availability.isOwned) {
      throw new Error(`You already own **${item.name}**.`);
    }
    if (!availability.available) {
      throw new Error(availability.reason ?? 'This item is currently unavailable.');
    }

    const idempotencyKey =
      customIdempotencyKey ?? `${guild.id}:${member.id}:${itemId}:${crypto.randomUUID()}`;

    // Item-specific delivery dispatch
    switch (itemId) {
      case 'vip_role':
        return this.buyVipRole(guild, member, item, idempotencyKey);
      case 'custom_color':
        return this.buyCustomColor(guild, member, item, idempotencyKey);
      case 'hall_of_fame':
        return this.buyHallOfFame(guild, member, item, idempotencyKey);
      case 'shiba_charm':
        return this.buyShibaCharm(guild, member, item, idempotencyKey);
      default:
        throw new Error(`Unsupported item type for ID: ${itemId}`);
    }
  }

  /**
   * VIP Role Purchase with Two-Phase Durable Reservation and Role Grant.
   */
  private async buyVipRole(
    guild: Guild,
    member: GuildMember,
    item: ShopItem,
    idempotencyKey: string,
  ): Promise<PurchaseResult> {
    const vipRoleId = process.env.VIP_ROLE_ID?.trim();
    if (!vipRoleId) {
      throw new Error(
        'VIP role delivery is not configured on this server (missing VIP_ROLE_ID). Purchase aborted.',
      );
    }

    // Check bot permissions
    const me = guild.members.me;
    if (!me?.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
      throw new Error('The bot lacks the `Manage Roles` permission to grant the VIP role.');
    }

    const targetRole = guild.roles.cache.get(vipRoleId);
    if (!targetRole) {
      throw new Error('The configured VIP role was not found in this server.');
    }

    if (me.roles.highest.comparePositionTo(targetRole) <= 0) {
      throw new Error(
        'The bot role hierarchy is lower than or equal to the VIP role, so it cannot assign it.',
      );
    }

    const roleExistedBeforePurchase = member.roles.cache.has(vipRoleId);
    if (roleExistedBeforePurchase) {
      throw new Error('You already hold the VIP role in this server.');
    }

    const claimToken = crypto.randomUUID();

    // Phase 1: Atomically reserve currency with delivery claim lease
    const reserveResult = await this.repository.purchaseReserve(
      guild.id,
      member.id,
      item.id,
      item.price,
      idempotencyKey,
      {
        roleId: vipRoleId,
        roleExistedBeforePurchase,
        grantedByPurchase: false,
      },
      claimToken,
      60,
    );

    if (!reserveResult.success) {
      if (reserveResult.error === 'INSUFFICIENT_BALANCE') {
        throw new Error(
          `Insufficient balance. You need ${CURRENCY_SYMBOL}${item.price.toLocaleString()} but only have ${CURRENCY_SYMBOL}${reserveResult.previousBalance.toLocaleString()}.`,
        );
      }
      if (reserveResult.error === 'ALREADY_OWNED') {
        throw new Error('You already own the VIP Role.');
      }
      if (reserveResult.error === 'PURCHASE_ALREADY_PROCESSING') {
        throw new Error(
          'A VIP role purchase is already currently processing for your account. Please wait a moment.',
        );
      }
      throw new Error(`Purchase failed: ${reserveResult.error ?? 'Unknown error'}`);
    }

    // Phase 2: External Discord role grant
    try {
      await member.roles.add(vipRoleId, 'Bucks Marketplace: VIP Role purchase');
    } catch (roleErr) {
      logger.error('[MARKETPLACE] Failed to grant VIP role; executing automatic refund', {
        guildId: guild.id,
        userId: member.id,
        purchaseId: reserveResult.purchaseId,
        error: roleErr instanceof Error ? roleErr.message : String(roleErr),
      });

      // Rollback reservation atomically via compensatory refund using claimToken
      if (reserveResult.purchaseId) {
        await this.repository.purchaseFinalize(
          reserveResult.purchaseId,
          false,
          {
            failureReason: roleErr instanceof Error ? roleErr.message : 'Discord API error',
            failedAt: new Date().toISOString(),
          },
          claimToken,
        );
      }

      throw new Error(
        `Failed to assign the VIP role due to a Discord error. Your ${CURRENCY_SYMBOL}${item.price.toLocaleString()} has been safely refunded.`,
      );
    }

    // Phase 3: Finalize purchase with claimToken
    if (reserveResult.purchaseId) {
      try {
        const finalizeResult = await this.repository.purchaseFinalize(
          reserveResult.purchaseId,
          true,
          {
            grantedRoleId: vipRoleId,
            roleExistedBeforePurchase,
            grantedByPurchase: true,
            responsiblePurchaseId: reserveResult.purchaseId,
            deliveredAt: new Date().toISOString(),
          },
          claimToken,
        );

        // If the lease expired and reconciler refunded before our role grant finalized:
        if (!finalizeResult.success || finalizeResult.finalStatus === 'refunded') {
          logger.warn('[MARKETPLACE] Purchase was refunded by reconciler while role grant was in flight; rolling back role', {
            purchaseId: reserveResult.purchaseId,
            userId: member.id,
          });
          try {
            await member.roles.remove(vipRoleId, 'Compensatory role removal: purchase was refunded by reconciler');
          } catch (remErr) {
            logger.error('[MARKETPLACE] Failed to roll back role after reconciler refund', {
              userId: member.id,
              error: remErr instanceof Error ? remErr.message : String(remErr),
            });
          }
          throw new Error('Your VIP purchase lease expired and was refunded by reconciliation. Please try purchasing again.');
        }
      } catch (finalizeErr) {
        if (finalizeErr instanceof Error && finalizeErr.message.includes('lease expired and was refunded')) {
          throw finalizeErr;
        }
        logger.error('[MARKETPLACE] Role granted but finalize failed in DB', {
          purchaseId: reserveResult.purchaseId,
          error: finalizeErr instanceof Error ? finalizeErr.message : String(finalizeErr),
        });
      }
    }

    return {
      ...reserveResult,
      status: 'delivered',
      deliveryMessage: `👑 You have been successfully granted the **${targetRole.name}** role!`,
    };
  }

  /**
   * Custom Color Flair Instant Purchase.
   */
  private async buyCustomColor(
    guild: Guild,
    member: GuildMember,
    item: ShopItem,
    idempotencyKey: string,
  ): Promise<PurchaseResult> {
    const result = await this.repository.purchaseInstant(
      guild.id,
      member.id,
      item.id,
      item.price,
      idempotencyKey,
      { type: 'cosmetic' },
    );

    if (!result.success) {
      if (result.error === 'INSUFFICIENT_BALANCE') {
        throw new Error(
          `Insufficient balance. You need ${CURRENCY_SYMBOL}${item.price.toLocaleString()} but only have ${CURRENCY_SYMBOL}${result.previousBalance.toLocaleString()}.`,
        );
      }
      if (result.error === 'ALREADY_OWNED') {
        throw new Error('You already own the Custom Color Flair feature.');
      }
      throw new Error(`Purchase failed: ${result.error ?? 'Unknown error'}`);
    }

    // Set default initial color (Crimson)
    const defaultColor = COLOR_FLAIR_PALETTE[0];
    if (defaultColor) {
      await this.repository.setItemCustomization(guild.id, member.id, item.id, {
        selectedColor: defaultColor.hex,
        colorId: defaultColor.id,
        colorName: defaultColor.name,
      });
    }

    return {
      ...result,
      deliveryMessage:
        '🎨 **Custom Color Flair** unlocked! Type `/use item:custom_color` anytime to select from the 8 colors.',
    };
  }

  /**
   * Hall of Fame Shoutout Instant Purchase and Redemption Creation.
   */
  private async buyHallOfFame(
    guild: Guild,
    member: GuildMember,
    item: ShopItem,
    idempotencyKey: string,
  ): Promise<PurchaseResult> {
    const result = await this.repository.purchaseInstant(
      guild.id,
      member.id,
      item.id,
      item.price,
      idempotencyKey,
      { type: 'service' },
    );

    if (!result.success) {
      if (result.error === 'INSUFFICIENT_BALANCE') {
        throw new Error(
          `Insufficient balance. You need ${CURRENCY_SYMBOL}${item.price.toLocaleString()} but only have ${CURRENCY_SYMBOL}${result.previousBalance.toLocaleString()}.`,
        );
      }
      if (result.error === 'ALREADY_OWNED') {
        throw new Error('You already have an active Hall of Fame shoutout redemption.');
      }
      throw new Error(`Purchase failed: ${result.error ?? 'Unknown error'}`);
    }

    return {
      ...result,
      deliveryMessage:
        '🌟 **Hall of Fame Shoutout** entitlement acquired! Use `/use item:hall_of_fame message:<text>` to submit your shoutout for moderation approval.',
    };
  }

  /**
   * Chancellor Shiba Charm Collectible Instant Purchase.
   */
  private async buyShibaCharm(
    guild: Guild,
    member: GuildMember,
    item: ShopItem,
    idempotencyKey: string,
  ): Promise<PurchaseResult> {
    const result = await this.repository.purchaseInstant(
      guild.id,
      member.id,
      item.id,
      item.price,
      idempotencyKey,
      { type: 'collectible' },
    );

    if (!result.success) {
      if (result.error === 'INSUFFICIENT_BALANCE') {
        throw new Error(
          `Insufficient balance. You need ${CURRENCY_SYMBOL}${item.price.toLocaleString()} but only have ${CURRENCY_SYMBOL}${result.previousBalance.toLocaleString()}.`,
        );
      }
      if (result.error === 'ALREADY_OWNED') {
        throw new Error('You already own the Chancellor Shiba Charm.');
      }
      throw new Error(`Purchase failed: ${result.error ?? 'Unknown error'}`);
    }

    return {
      ...result,
      deliveryMessage:
        '🐕 **Chancellor Shiba Charm** has been added to your inventory and will now appear on your `/balance` wallet card!',
    };
  }

  /**
   * Activates or customizes an owned item.
   */
  async useItem(
    guild: Guild,
    member: GuildMember,
    itemId: string,
    options: {
      colorId?: string;
      message?: string;
      achievement?: string;
    } = {},
  ): Promise<{ message: string; embed?: EmbedBuilder }> {
    const ownsItem = await this.repository.hasItem(guild.id, member.id, itemId);
    if (!ownsItem) {
      throw new Error(
        `You do not own this item in your inventory. Purchase it with \`/buy item:${itemId}\` first.`,
      );
    }

    switch (itemId) {
      case 'custom_color': {
        if (!options.colorId) {
          const current = await this.repository.getItemCustomization(
            guild.id,
            member.id,
            'custom_color',
          );
          const currentColorName = current?.customizationData?.colorName ?? 'Default';

          const paletteList = COLOR_FLAIR_PALETTE.map(
            (c, i) => `${i + 1}. **${c.name}** (\`${c.id}\` — \`${c.hex}\`)`,
          ).join('\n');

          const embed = new EmbedBuilder()
            .setTitle('🎨 Custom Color Flair Palette')
            .setColor(0x9b59b6)
            .setDescription(
              `Choose your embed flair color by running \`/use item:custom_color color:<color_id>\`:\n\n${paletteList}\n\n*Current selected color:* **${currentColorName}**`,
            );

          return { message: 'Select a color flair from the palette below:', embed };
        }

        const selected = COLOR_FLAIR_PALETTE.find(
          (c) => c.id.toLowerCase() === options.colorId!.toLowerCase(),
        );
        if (!selected) {
          throw new Error(
            `Invalid color ID \`${options.colorId}\`. Available options: ${COLOR_FLAIR_PALETTE.map((c) => `\`${c.id}\``).join(', ')}.`,
          );
        }

        await this.repository.setItemCustomization(guild.id, member.id, 'custom_color', {
          selectedColor: selected.hex,
          colorId: selected.id,
          colorName: selected.name,
        });

        const previewEmbed = new EmbedBuilder()
          .setTitle('🎨 Color Flair Updated!')
          .setColor(parseInt(selected.hex.replace('#', ''), 16))
          .setDescription(
            `Your custom color flair has been set to **${selected.name}** (\`${selected.hex}\`).\nThis color will now be used on your supported profile cards!`,
          );

        return {
          message: `✅ Your profile flair color has been updated to **${selected.name}**!`,
          embed: previewEmbed,
        };
      }

      case 'hall_of_fame': {
        const redemptions = await this.repository.getRedemptions(guild.id, undefined, member.id);
        const pendingSubmission = redemptions.find(
          (r) => r.status === 'pending_submission' || r.status === 'rejected',
        );

        if (!pendingSubmission) {
          const pendingApproval = redemptions.find((r) => r.status === 'pending_approval');
          if (pendingApproval) {
            return {
              message:
                '⏳ Your Hall of Fame shoutout has already been submitted and is currently **under moderation review**.',
            };
          }
          const published = redemptions.find((r) => r.status === 'published');
          if (published) {
            return {
              message:
                '🌟 Your Hall of Fame shoutout has already been **published**! Thank you for supporting the server.',
            };
          }
          throw new Error('No pending Hall of Fame redemption found.');
        }

        if (!options.message || options.message.trim().length === 0) {
          throw new Error(
            'Please specify your shoutout message: `/use item:hall_of_fame message:<your message> [achievement:<optional text>]`',
          );
        }

        if (options.message.trim().length > 280) {
          throw new Error('Shoutout message cannot exceed 280 characters.');
        }
        if (options.achievement && options.achievement.trim().length > 100) {
          throw new Error('Achievement summary cannot exceed 100 characters.');
        }

        await this.repository.submitRedemption(
          pendingSubmission.id,
          options.message.trim(),
          options.achievement?.trim(),
        );

        return {
          message:
            '✅ Your **Hall of Fame Shoutout** has been submitted! It will be reviewed by server moderators and posted once approved.',
        };
      }

      case 'shiba_charm': {
        const embed = new EmbedBuilder()
          .setTitle('🐕 Chancellor Shiba Charm Equipped')
          .setColor(0xf1c40f)
          .setDescription(
            'The Chancellor Shiba Charm is permanently active in your inventory and featured on your `/balance` wallet card!\nMay fortune smile upon your daily rewards.',
          );
        return {
          message: '🐕 Chancellor Shiba Charm is active!',
          embed,
        };
      }

      case 'vip_role': {
        const vipRoleId = process.env.VIP_ROLE_ID?.trim();
        const hasRole = vipRoleId ? member.roles.cache.has(vipRoleId) : false;

        if (vipRoleId && !hasRole && guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
          try {
            await member.roles.add(vipRoleId, 'Re-syncing owned VIP role');
          } catch (e) {
            logger.warn('Failed to re-sync VIP role', { error: e });
          }
        }

        return {
          message: `👑 **VIP Role Status:** Active ownership confirmed. ${hasRole ? 'Discord role is currently assigned.' : 'Role grant synchronized.'}`,
        };
      }

      default:
        throw new Error(`Unsupported use operation for item: ${itemId}`);
    }
  }

  /**
   * Retrieves user profile flair customization (VIP, custom color, charm).
   */
  async getUserProfileFlair(
    guildId: string,
    userId: string,
  ): Promise<{
    isVip: boolean;
    colorHex: string | null;
    colorInt: number;
    hasCharm: boolean;
  }> {
    const [isVip, hasCharm, hasCustomColor, colorCustomization] = await Promise.all([
      this.repository.hasItem(guildId, userId, 'vip_role'),
      this.repository.hasItem(guildId, userId, 'shiba_charm'),
      this.repository.hasItem(guildId, userId, 'custom_color'),
      this.repository.getItemCustomization(guildId, userId, 'custom_color'),
    ]);

    const colorHex = hasCustomColor
      ? ((colorCustomization?.customizationData?.selectedColor as string) ?? null)
      : null;
    const colorInt = colorHex ? parseInt(colorHex.replace('#', ''), 16) : 0xf1c40f; // Default gold

    return {
      isVip,
      colorHex,
      colorInt,
      hasCharm,
    };
  }

  /**
   * Retrieves full inventory for a member.
   */
  async getInventory(guildId: string, userId: string): Promise<InventoryItem[]> {
    return this.repository.getInventory(guildId, userId);
  }

  /**
   * Retrieves redemptions filtered by status or user.
   */
  async getRedemptions(
    guildId: string,
    status?: RedemptionStatus,
    userId?: string,
  ): Promise<RedemptionRecord[]> {
    return this.repository.getRedemptions(guildId, status, userId);
  }

  /**
   * Retrieves transaction and purchase history.
   */
  async getTransactionHistory(guildId: string, userId: string, limit = 10, offset = 0) {
    return this.repository.getUserTransactions(guildId, userId, limit, offset);
  }

  // ==========================================
  // Admin Management Operations
  // ==========================================

  /**
   * Retrieves pending shoutout redemption requests for admin review.
   */
  async getPendingShoutouts(guildId: string): Promise<RedemptionRecord[]> {
    return this.repository.getRedemptions(guildId, 'pending_approval');
  }

  /**
   * Approves a shoutout request.
   */
  async approveShoutout(
    guildId: string,
    adminId: string,
    redemptionId: string,
    adminNotes?: string,
  ): Promise<RedemptionRecord> {
    const redemption = await this.repository.getRedemptionById(redemptionId);
    if (!redemption || redemption.guildId !== guildId) {
      throw new Error(`Redemption \`${redemptionId}\` not found in this server.`);
    }

    return this.repository.reviewRedemption(redemptionId, adminId, 'approved', adminNotes);
  }

  /**
   * Rejects a shoutout request with reason, and optionally refunds the purchase.
   */
  async rejectShoutout(
    guildId: string,
    adminId: string,
    redemptionId: string,
    reason: string,
    refund = true,
  ): Promise<{ redemption: RedemptionRecord; refunded: boolean; refundedAmount?: bigint }> {
    const redemption = await this.repository.getRedemptionById(redemptionId);
    if (!redemption || redemption.guildId !== guildId) {
      throw new Error(`Redemption \`${redemptionId}\` not found in this server.`);
    }

    if (redemption.status === 'published') {
      throw new Error('Cannot reject an already published shoutout.');
    }

    if (redemption.status === 'rejected' || redemption.status === 'cancelled') {
      throw new Error('This shoutout has already been rejected.');
    }

    const updated = await this.repository.reviewRedemption(
      redemptionId,
      adminId,
      'rejected',
      reason,
    );

    let refunded = false;
    let refundedAmount: bigint | undefined;

    if (refund && redemption.purchaseId) {
      try {
        const refundRes = await this.repository.purchaseRefund(
          redemption.purchaseId,
          adminId,
          `Shoutout rejected: ${reason}`,
        );
        refunded = refundRes.success;
        refundedAmount = refundRes.refundedAmount;
      } catch (err) {
        logger.warn('[MARKETPLACE] Failed to refund rejected shoutout purchase', {
          redemptionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { redemption: updated, refunded, refundedAmount };
  }

  /**
   * Publishes an approved shoutout to the configured Hall of Fame channel.
   */
  async publishShoutout(
    guild: Guild,
    adminId: string,
    redemptionId: string,
  ): Promise<{ redemption: RedemptionRecord; messageId: string }> {
    logger.info(`Admin ${adminId} publishing shoutout ${redemptionId} for guild ${guild.id}`);
    const channelId = process.env.HALL_OF_FAME_CHANNEL_ID?.trim();
    if (!channelId) {
      throw new Error(
        'Hall of Fame channel is not configured on this server (missing HALL_OF_FAME_CHANNEL_ID).',
      );
    }

    const redemption = await this.repository.getRedemptionById(redemptionId);
    if (!redemption || redemption.guildId !== guild.id) {
      throw new Error(`Redemption \`${redemptionId}\` not found in this server.`);
    }

    if (redemption.status === 'published') {
      throw new Error('This shoutout has already been published.');
    }
    if (redemption.status !== 'approved') {
      throw new Error(
        `Cannot publish shoutout with status \`${redemption.status}\`. It must be approved first.`,
      );
    }

    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
      throw new Error(`Configured Hall of Fame channel \`${channelId}\` was not found as a text channel.`);
    }

    const textChannel = channel as TextChannel;
    const botMember = guild.members.me;
    if (
      !botMember?.permissionsIn(textChannel).has([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.EmbedLinks,
      ])
    ) {
      throw new Error(
        'The bot lacks View Channel, Send Messages, or Embed Links permissions in the Hall of Fame channel.',
      );
    }

    // Record publication attempt identifier before attempting delivery
    const attemptId = crypto.randomUUID();
    await this.repository.recordPublicationAttempt(redemptionId, attemptId);

    // Check if message was already published previously (e.g. earlier attempt where DB update failed)
    if (redemption.publishedMessageId) {
      try {
        const existingMsg = await textChannel.messages.fetch(redemption.publishedMessageId);
        if (existingMsg) {
          const published = await this.repository.markRedemptionPublished(
            redemptionId,
            redemption.publishedMessageId,
          );
          return { redemption: published, messageId: redemption.publishedMessageId };
        }
      } catch {
        // Message was deleted or unreachable; proceed to publish
      }
    }

    // Bounded message history check to prevent duplicate announcements if Discord accepted prior attempt
    try {
      const recentMessages = await textChannel.messages.fetch({ limit: 10 });
      const duplicateMsg = recentMessages.find(
        (m) =>
          m.embeds.length > 0 &&
          m.embeds[0]?.description?.includes(`<@${redemption.userId}>`) &&
          (redemption.message ? m.embeds[0]?.description?.includes(redemption.message) : true),
      );
      if (duplicateMsg) {
        logger.info('[MARKETPLACE] Existing Hall of Fame message recovered via bounded reconciliation', {
          redemptionId,
          messageId: duplicateMsg.id,
        });
        const published = await this.repository.markRedemptionPublished(redemptionId, duplicateMsg.id);
        return { redemption: published, messageId: duplicateMsg.id };
      }
    } catch (checkErr) {
      logger.warn('[MARKETPLACE] Bounded message history fetch failed; continuing with nonce-guarded send', {
        error: checkErr instanceof Error ? checkErr.message : String(checkErr),
      });
    }

    const embed = new EmbedBuilder()
      .setTitle('🌟 Hall of Fame Community Spotlight!')
      .setColor(0xf1c40f)
      .setDescription(
        `Let us celebrate <@${redemption.userId}> for their outstanding contribution and milestone!\n\n` +
          `📢 **Message:**\n> "${redemption.message ?? 'Proud community member!'}"` +
          (redemption.achievement ? `\n\n🏆 **Achievement:**\n*${redemption.achievement}*` : ''),
      )
      .setFooter({ text: 'Chancellor Shiba Hall of Fame • Community Recognition' })
      .setTimestamp();

    const sent = await textChannel.send({
      content: `🎉 Congratulations <@${redemption.userId}>!`,
      embeds: [embed],
      enforceNonce: true,
      nonce: redemption.id,
    });

    try {
      const published = await this.repository.markRedemptionPublished(redemptionId, sent.id);
      return { redemption: published, messageId: sent.id };
    } catch (dbErr) {
      logger.error('[MARKETPLACE] Discord message sent but DB markRedemptionPublished failed', {
        redemptionId,
        messageId: sent.id,
        error: dbErr instanceof Error ? dbErr.message : String(dbErr),
      });
      throw dbErr;
    }
  }

  /**
   * Reconciles stale processing purchases (e.g. abandoned VIP role grants).
   * Verifies member role in Discord:
   * - If member has the VIP role: finalize as delivered and add to inventory.
   * - If member does NOT have VIP role: finalize as failed (compensatory refund).
   * - If member cannot be fetched (e.g. transient Discord error or left guild): leave in processing or refund if left.
   */
  async reconcileStalePurchases(
    guild: Guild,
    olderThanMs = 120_000,
  ): Promise<{
    processed: number;
    delivered: number;
    refunded: number;
    errors: number;
  }> {
    const stalePurchases = await this.repository.getStaleProcessingPurchases(olderThanMs);
    let delivered = 0;
    let refunded = 0;
    let errors = 0;

    for (const purchase of stalePurchases) {
      if (purchase.guildId !== guild.id) continue;

      // Atomically claim the expired lease
      const workerToken = `reconciler-${crypto.randomUUID()}`;
      const claimRes = await this.repository.purchaseClaim(purchase.id, workerToken, 60);
      if (!claimRes.success) {
        continue;
      }

      try {
        if (purchase.itemId === 'vip_role') {
          const vipRoleId = process.env.VIP_ROLE_ID?.trim();
          if (!vipRoleId) {
            errors++;
            continue;
          }

          let member: GuildMember | null = null;
          try {
            member = await guild.members.fetch(purchase.userId);
          } catch (fetchErr) {
            const isUnknownMember =
              (fetchErr as { code?: number })?.code === 10007 ||
              (fetchErr instanceof Error && fetchErr.message.includes('Unknown Member'));

            if (isUnknownMember) {
              const res = await this.repository.purchaseFinalize(
                purchase.id,
                false,
                {
                  reconciledBy: workerToken,
                  reason: 'Member left guild before VIP delivery completed',
                },
                workerToken,
              );
              if (res.finalStatus === 'refunded') refunded++;
              continue;
            }

            // Transient Discord API error: do NOT refund, leave as processing to retry later
            logger.warn('[MARKETPLACE] Could not fetch member during reconciliation, skipping', {
              purchaseId: purchase.id,
              userId: purchase.userId,
              error: fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
            });
            errors++;
            continue;
          }

          if (member.roles.cache.has(vipRoleId)) {
            const res = await this.repository.purchaseFinalize(
              purchase.id,
              true,
              {
                reconciledBy: workerToken,
                reason: 'Role verified on Discord member',
              },
              workerToken,
            );
            if (res.finalStatus === 'delivered') delivered++;
          } else {
            const res = await this.repository.purchaseFinalize(
              purchase.id,
              false,
              {
                reconciledBy: workerToken,
                reason: 'VIP role not assigned within timeout; automatic refund',
              },
              workerToken,
            );
            if (res.finalStatus === 'refunded') refunded++;
          }
        }
      } catch (err) {
        logger.error('[MARKETPLACE] Error reconciling stale purchase', {
          purchaseId: purchase.id,
          error: err instanceof Error ? err.message : String(err),
        });
        errors++;
      }
    }

    return {
      processed: delivered + refunded + errors,
      delivered,
      refunded,
      errors,
    };
  }

  /**
   * Administrative compensatory refund for a purchase with complete entitlement reversal.
   */
  async refundPurchase(
    guild: Guild | null | undefined,
    guildId: string,
    adminId: string,
    purchaseId: string,
    reason: string,
  ): Promise<{ success: boolean; refundedAmount: bigint; newBalance: bigint }>;
  async refundPurchase(
    guildId: string,
    adminId: string,
    purchaseId: string,
    reason: string,
  ): Promise<{ success: boolean; refundedAmount: bigint; newBalance: bigint }>;
  async refundPurchase(
    guildOrGuildId: Guild | string | null | undefined,
    adminIdOrGuildId: string,
    purchaseIdOrAdminId: string,
    reasonOrPurchaseId: string,
    possibleReason?: string,
  ): Promise<{ success: boolean; refundedAmount: bigint; newBalance: bigint }> {
    let guild: Guild | undefined;
    let guildId: string;
    let adminId: string;
    let purchaseId: string;
    let reason: string;

    if (typeof guildOrGuildId === 'object' && guildOrGuildId !== null) {
      guild = guildOrGuildId as Guild;
      guildId = adminIdOrGuildId;
      adminId = purchaseIdOrAdminId;
      purchaseId = reasonOrPurchaseId;
      reason = possibleReason ?? 'Administrative refund';
    } else {
      guild = undefined;
      guildId = (guildOrGuildId as string) || '';
      adminId = adminIdOrGuildId;
      purchaseId = purchaseIdOrAdminId;
      reason = reasonOrPurchaseId;
    }

    const purchase = await this.repository.getPurchaseById(purchaseId);
    if (!purchase || purchase.guildId !== guildId) {
      throw new Error(`Purchase \`${purchaseId}\` not found in this server.`);
    }

    if (purchase.status === 'refunded') {
      throw new Error('This purchase has already been refunded.');
    }

    // 1. Hall of Fame entitlement check: published shoutouts cannot be refunded
    if (purchase.itemId === 'hall_of_fame') {
      const redemption = await this.repository.getRedemptionByPurchaseId(purchaseId);
      if (redemption && redemption.status === 'published') {
        throw new Error(
          'Cannot refund this Hall of Fame purchase: The announcement has already been published to the server. Published community announcements cannot be revoked.',
        );
      }
    }

    // 2. VIP Role entitlement check & Discord role removal
    let vipRoleRemovedFromMember: GuildMember | null = null;
    let vipRoleIdToRemove: string | null = null;

    if (purchase.itemId === 'vip_role' && guild) {
      const deliveryMeta = (purchase.deliveryMetadata as Record<string, unknown> | undefined) ?? {};
      const vipRoleId =
        (deliveryMeta.roleId as string) ||
        (deliveryMeta.grantedRoleId as string) ||
        process.env.VIP_ROLE_ID?.trim();

      const roleExistedBeforePurchase = deliveryMeta.roleExistedBeforePurchase === true;
      const grantedByPurchase = deliveryMeta.grantedByPurchase !== false;

      if (vipRoleId) {
        let member: GuildMember | null = null;
        try {
          member = await guild.members.fetch(purchase.userId);
        } catch (fetchErr: unknown) {
          const code = (fetchErr as { code?: number })?.code;
          if (code !== 10007) {
            // Not 'Unknown Member' (user left guild) - unexpected Discord error
            throw new Error(
              `Failed to verify Discord member for VIP role removal: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`,
            );
          }
          logger.info('[MARKETPLACE] Target member is no longer in guild during VIP refund; proceeding with DB refund', {
            purchaseId,
            userId: purchase.userId,
          });
        }

        // Ownership verification:
        // Do NOT remove the Discord role if:
        // 1. The member already held the role independently before the purchase
        // 2. The purchase was not responsible for granting the role (grantedByPurchase === false)
        // 3. The member has another active/delivered VIP purchase in this guild
        const otherActiveVipCount = await this.repository.countDeliveredPurchases(
          guildId,
          purchase.userId,
          'vip_role',
          purchaseId,
        );

        if (roleExistedBeforePurchase) {
          logger.info('[MARKETPLACE] Preserving Discord VIP role on refund: member held role independently prior to purchase', {
            purchaseId,
            userId: purchase.userId,
            roleId: vipRoleId,
          });
        } else if (!grantedByPurchase) {
          logger.info('[MARKETPLACE] Preserving Discord VIP role on refund: purchase did not grant the Discord role', {
            purchaseId,
            userId: purchase.userId,
            roleId: vipRoleId,
          });
        } else if (otherActiveVipCount > 0) {
          logger.info('[MARKETPLACE] Preserving Discord VIP role on refund: member has another active VIP purchase entitlement', {
            purchaseId,
            userId: purchase.userId,
            otherActiveVipCount,
          });
        } else if (member && member.roles.cache.has(vipRoleId)) {
          try {
            await member.roles.remove(vipRoleId, `Administrative purchase refund: ${reason}`);
            vipRoleRemovedFromMember = member;
            vipRoleIdToRemove = vipRoleId;
            logger.info('[MARKETPLACE] Successfully revoked VIP role from member on refund', {
              purchaseId,
              userId: purchase.userId,
              roleId: vipRoleId,
            });
          } catch (roleErr: unknown) {
            logger.error('[MARKETPLACE] Failed to remove VIP role from Discord member during refund', {
              purchaseId,
              userId: purchase.userId,
              error: roleErr instanceof Error ? roleErr.message : String(roleErr),
            });
            throw new Error(
              `Failed to remove VIP role from Discord member: ${roleErr instanceof Error ? roleErr.message : String(roleErr)}. Refund aborted to prevent unearned entitlement.`,
            );
          }
        }
      }
    }

    // 3. Execute atomic database refund procedure
    let refundResult: { success: boolean; refundedAmount: bigint; newBalance: bigint };
    try {
      refundResult = await this.repository.purchaseRefund(purchaseId, adminId, reason);
    } catch (dbErr) {
      // Compensatory action: If we removed the role in Discord but the database refund failed, restore the role
      if (vipRoleRemovedFromMember && vipRoleIdToRemove) {
        try {
          await vipRoleRemovedFromMember.roles.add(vipRoleIdToRemove, 'Compensatory role restore: database refund failed');
          logger.warn('[MARKETPLACE] Compensatory role restoration succeeded after DB refund failure', {
            purchaseId,
            userId: purchase.userId,
          });
        } catch (restoreErr) {
          logger.error('[MARKETPLACE] CRITICAL: Failed to restore VIP role after DB refund failure', {
            purchaseId,
            userId: purchase.userId,
            error: restoreErr instanceof Error ? restoreErr.message : String(restoreErr),
          });
        }
      }
      throw dbErr;
    }

    // 4. Custom color flair defense in depth: delete item customization explicitly
    if (purchase.itemId === 'custom_color') {
      try {
        await this.repository.deleteItemCustomization(guildId, purchase.userId, 'custom_color');
      } catch (custErr) {
        logger.warn('[MARKETPLACE] Non-blocking error deleting item customization on refund', { custErr });
      }
    }

    return refundResult;
  }
}
