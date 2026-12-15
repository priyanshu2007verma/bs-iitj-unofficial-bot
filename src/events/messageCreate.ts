import { Client, Message, Events, ChannelType } from 'discord.js';
import { logger } from '../shared/logger.js';
import { isPoolInitialized } from '../database/pool.js';
import { isAuthorizedStaff } from '../shared/permissions.js';
import { AutoModService } from '../moderation/index.js';
import { getActiveMusicService } from '../music/index.js';
import { AuditLogService, StickyService } from '../server-ops/index.js';
import { SocialsService } from '../socials/index.js';
import { ProjectsService } from '../projects/index.js';
import { LevelsService } from '../levels/index.js';
import {
  getActiveAiConversationService,
  AiConversationService,
} from '../ai-conversation/index.js';

/**
 * Strips bot mentions from user message content.
 */
export function cleanUserPrompt(rawContent: string, botId: string): string {
  const mentionRegex = new RegExp(`<@!?${botId}>`, 'g');
  return rawContent.replace(mentionRegex, '').trim();
}

/**
 * Evaluates whether a message is eligible to trigger a Chief Meow response.
 */
export async function shouldRespondToMessage(
  message: Message,
  client: Client,
  aiService: AiConversationService,
): Promise<{
  shouldRespond: boolean;
  cleanPrompt: string;
  isDirectMention: boolean;
  isReplyToChiefMeow: boolean;
  isReplyToBot: boolean;
}> {
  const notEligible = {
    shouldRespond: false,
    cleanPrompt: '',
    isDirectMention: false,
    isReplyToChiefMeow: false,
    isReplyToBot: false,
  };

  // 1. Client and bot user must be initialized
  if (!client?.user) return notEligible;
  const botId = client.user.id;

  // 2. Ignore messages without an author, bots, webhooks, system messages, and self
  if (!message.author) return notEligible;
  if (message.author.bot || message.webhookId || message.system) return notEligible;
  if (message.author.id === botId) return notEligible;

  // 3. Must be in a guild text/announcement/thread channel
  if (!message.guildId) return notEligible;

  // 4. AI Service must be active and enabled
  if (!aiService.isEnabled()) return notEligible;

  // 5. Never respond to mass pings (@everyone or @here)
  if (message.mentions?.everyone) {
    return notEligible;
  }

  // 6. Check Trigger B: Direct reply
  let isReplyToChiefMeow = false;
  if (message.reference?.messageId) {
    let refMsg = message.channel?.messages?.cache?.get(message.reference.messageId);
    if (!refMsg && typeof message.channel?.messages?.fetch === 'function') {
      refMsg = await message.channel.messages
        .fetch(message.reference.messageId)
        .catch(() => undefined);
    }
    if (refMsg && refMsg.author?.id === botId) {
      isReplyToChiefMeow = true;
    } else {
      // If reference message points to another member or cannot be resolved, ignore it completely
      return notEligible;
    }
  }

  // 7. Check Trigger A: Direct mention
  // Support <@BOT_ID>, <@!BOT_ID>, or message.mentions.users containing botId
  const mentionRegex = new RegExp(`<@!?${botId}>`);
  const hasExplicitMentionInContent = mentionRegex.test(message.content || '');
  const hasUserMention = Boolean(message.mentions?.users?.has(botId));
  const isDirectMention = hasExplicitMentionInContent || hasUserMention;

  // Strictly enforce ONLY TWO triggers: direct mention OR direct reply to Chief Meow
  if (!isDirectMention && !isReplyToChiefMeow) {
    return notEligible;
  }

  // Clean prompt
  let cleanPrompt = cleanUserPrompt(message.content || '', botId);
  if (!cleanPrompt) {
    // User just pinged or replied to Chief Meow with no text
    cleanPrompt = 'bhai';
  }

  return {
    shouldRespond: true,
    cleanPrompt,
    isDirectMention,
    isReplyToChiefMeow,
    isReplyToBot: isReplyToChiefMeow,
  };
}

/**
 * Handles incoming Discord messages for Chief Meow AI conversation.
 */
export async function handleMessageCreate(
  message: Message,
  client: Client,
  aiServiceOverride?: AiConversationService,
): Promise<void> {
  const aiService = aiServiceOverride || getActiveAiConversationService();
  if (!aiService || !aiService.isEnabled()) {
    return;
  }

  const check = await shouldRespondToMessage(message, client, aiService);
  if (!check.shouldRespond || !message.guildId) {
    return;
  }

  // Send typing indicator to reflect active engagement
  if (
    message.channel.type === ChannelType.GuildText ||
    message.channel.type === ChannelType.PublicThread ||
    message.channel.type === ChannelType.PrivateThread ||
    message.channel.type === ChannelType.GuildAnnouncement
  ) {
    await message.channel.sendTyping().catch(() => {});
  }

  const result = await aiService.handleMessage({
    guildId: message.guildId,
    channelId: message.channelId,
    userId: message.author.id,
    username: message.member?.displayName || message.author.username,
    userMessage: check.cleanPrompt,
    isDirectMention: check.isDirectMention,
    isReplyToChiefMeow: check.isReplyToChiefMeow,
    isReplyToBot: check.isReplyToBot,
  });

  if (result.success && result.replyText) {
    const userMention = `<@${message.author.id}>`;
    const formattedContent = result.replyText.startsWith(userMention)
      ? result.replyText
      : `${userMention} ${result.replyText}`;

    const allowedMentions = {
      users: [message.author.id],
      roles: [],
      parse: [] as [],
      repliedUser: true,
    };

    try {
      await message.reply({
        content: formattedContent,
        allowedMentions,
      });
    } catch (replyErr) {
      logger.warn('[MESSAGE_CREATE] Failed to send reply reference, falling back to channel send', {
        error: replyErr instanceof Error ? replyErr.message : String(replyErr),
      });
      if ('send' in message.channel && typeof message.channel.send === 'function') {
        await message.channel
          .send({
            content: formattedContent,
            allowedMentions,
          })
          .catch((sendErr: unknown) => {
            logger.error('[MESSAGE_CREATE] Failed to send fallback message in channel', sendErr);
          });
      }
    }
  }
}

/**
 * Registers the messageCreate event with the Discord Client.
 */
export function registerMessageCreateEvent(
  client: Client,
  aiServiceOverride?: AiConversationService,
): void {
  const autoMod = new AutoModService();
  const auditLog = new AuditLogService();
  const sticky = new StickyService();
  const socials = new SocialsService();
  const projects = new ProjectsService();
  const levels = new LevelsService();

  client.on(Events.MessageCreate, async (message: Message) => {
    try {
      if (isPoolInitialized() && message.guild) {
        const musicService = getActiveMusicService();
        if (musicService && (await musicService.handleRequestChannelMessage(message))) {
          return;
        }
        const isStaff = isAuthorizedStaff({
          guild: message.guild,
          guildId: message.guildId,
          user: message.author,
          member: message.member,
        } as unknown as import('discord.js').Interaction);
        const deletedOrActioned = await autoMod.handleMessage(message, isStaff);
        if (deletedOrActioned) {
          return;
        }
        await sticky.handleMessage(message);
        await socials.handleChannelMessageForSticky(message, client);
        await projects.handleChannelMessageForSticky(message, client);
        await levels.handleChatMessage(message, client);
        await levels.handleChannelMessageForSticky(message, client);
      }
      await handleMessageCreate(message, client, aiServiceOverride);
    } catch (err) {
      logger.error('[MESSAGE_CREATE] Unhandled error processing message event', err);
    }
  });

  client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
    try {
      if (isPoolInitialized() && newMessage.guild && newMessage.author) {
        const isStaff = isAuthorizedStaff({
          guild: newMessage.guild,
          guildId: newMessage.guildId,
          user: newMessage.author,
          member: newMessage.member,
        } as unknown as import('discord.js').Interaction);
        await autoMod.handleMessage(newMessage, isStaff);
        await auditLog.onMessageUpdate(oldMessage, newMessage);
      }
    } catch (err) {
      logger.error('[MESSAGE_UPDATE] Unhandled error in AutoMod/AuditLog', err);
    }
  });

  client.on(Events.MessageDelete, async (message) => {
    try {
      if (isPoolInitialized()) {
        await auditLog.onMessageDelete(message);
      }
    } catch (err) {
      logger.error('[MESSAGE_DELETE] Unhandled error in AuditLog', err);
    }
  });

  client.on(Events.MessageBulkDelete, async (messages, channel) => {
    try {
      if (isPoolInitialized() && 'guild' in channel && channel.guild) {
        await auditLog.onMessageBulkDelete(messages, channel.id, channel.guild);
      }
    } catch (err) {
      logger.error('[MESSAGE_BULK_DELETE] Unhandled error in AuditLog', err);
    }
  });
}
