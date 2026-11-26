export type AiProvider = 'gemini' | 'openai' | 'groq' | 'openrouter' | 'custom';

export type ConversationRole = 'user' | 'assistant' | 'system';

export interface ConversationMessage {
  role: ConversationRole;
  content: string;
  timestamp: number;
}

export interface ConversationContext {
  guildId: string;
  channelId: string;
  userId: string;
  messages: ConversationMessage[];
  lastActiveTimestamp: number;
  lastBotMessageId?: string;
}

export interface AiConversationConfig {
  enabled: boolean;
  provider: AiProvider;
  apiKey?: string;
  model: string;
  baseUrl?: string;
  timeoutMs: number;
  userCooldownSeconds: number;
  maxContextExchanges: number;
  maxResponseTokens: number;
  dailyUserLimit: number;
}

export interface GenerateReplyOptions {
  guildId: string;
  channelId: string;
  userId: string;
  username: string;
  userMessage: string;
  isDirectMention: boolean;
  isReplyToChiefMeow?: boolean;
  isReplyToBot: boolean;
}

export interface GenerateReplyResult {
  success: boolean;
  replyText?: string;
  reason?:
    | 'disabled'
    | 'missing_api_key'
    | 'cooldown'
    | 'daily_limit'
    | 'in_flight'
    | 'error'
    | 'empty_input';
  error?: string;
  cooldownRemainingMs?: number;
}
