import { Client, Message, Events, ChannelType } from 'discord.js';
import { logger } from '../shared/logger.js';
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
  isReplyToBot: boolean;
}> {
  const notEligible = {
    shouldRespond: false,
    cleanPrompt: '',
    isDirectMention: false,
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

  // 5. Check if directly replying to a message authored by Chief Meow
  let isReplyToBot = false;
  let isReplyToOther = false;

  if (message.reference?.messageId) {
    let refMsg = message.channel?.messages?.cache?.get(message.reference.messageId);
    if (!refMsg && typeof message.channel?.messages?.fetch === 'function') {
      refMsg = await message.channel.messages
        .fetch(message.reference.messageId)
        .catch(() => undefined);
    }
    if (refMsg) {
      if (refMsg.author?.id === botId) {
        isReplyToBot = true;
      } else {
        isReplyToOther = true;
      }
    } else {
      // If reference messageId exists but cannot be verified as bot, treat as non-bot reply
      isReplyToOther = true;
    }
  }

  // 6. Check Direct Mention
  // Explicit mention in content (<@botId> or <@!botId>) or mentions.users has botId without being an unrelated reply ping
  const mentionRegex = new RegExp(`<@!?${botId}>`);
  const hasExplicitMentionInContent = mentionRegex.test(message.content || '');
  const hasUserMention = Boolean(message.mentions?.users?.has(botId));
  const isDirectMention = hasExplicitMentionInContent || (hasUserMention && !isReplyToOther);

  // 7. Check Conversation Continuation
  // Only eligible if NOT a direct mention and NOT a direct reply to the bot
  let isContinuation = false;
  if (!isDirectMention && !isReplyToBot) {
    // If user is replying to someone else or an unverified message, do not intercept
    if (isReplyToOther || Boolean(message.reference?.messageId)) {
      return notEligible;
    }

    // If message pings @everyone or @here, do not intercept
    if (message.mentions?.everyone) {
      return notEligible;
    }

    // If message mentions any roles, do not intercept
    if (message.mentions?.roles && message.mentions.roles.size > 0) {
      return notEligible;
    }

    // If message mentions any other user, do not intercept
    if (message.mentions?.users && message.mentions.users.size > 0) {
      return notEligible;
    }

    // If message content is empty or whitespace, do not intercept
    if (!message.content || !message.content.trim()) {
      return notEligible;
    }

    // Check strict session in memory for this exact (guildId, channelId, author.id)
    isContinuation = aiService.hasActiveContinuation(
      message.guildId,
      message.channelId,
      message.author.id,
    );
  }

  if (!isDirectMention && !isReplyToBot && !isContinuation) {
    return notEligible;
  }

  // Clean prompt
  let cleanPrompt = cleanUserPrompt(message.content || '', botId);
  if (!cleanPrompt) {
    if (isDirectMention || isReplyToBot) {
      // User just pinged or replied to the bot with no text
      cleanPrompt = 'bhai';
    } else {
      return notEligible;
    }
  }

  return {
    shouldRespond: true,
    cleanPrompt,
    isDirectMention,
    isReplyToBot,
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
  client.on(Events.MessageCreate, async (message: Message) => {
    try {
      await handleMessageCreate(message, client, aiServiceOverride);
    } catch (err) {
      logger.error('[MESSAGE_CREATE] Unhandled error processing message event', err);
    }
  });
}
