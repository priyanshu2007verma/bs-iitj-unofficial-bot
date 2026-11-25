import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  AiMemoryStore,
  getMsUntilNextMidnightIST,
} from '../src/ai-conversation/memory-store.js';
import {
  CHIEF_MEOW_SYSTEM_PROMPT,
  buildPromptMessages,
} from '../src/ai-conversation/personality.js';
import { AiClient } from '../src/ai-conversation/ai-client.js';
import {
  AiConversationService,
  DISCORD_MESSAGE_MAX_LENGTH,
} from '../src/ai-conversation/ai-conversation.service.js';
import type { AiConversationConfig } from '../src/ai-conversation/types.js';
import {
  shouldRespondToMessage,
  cleanUserPrompt,
  handleMessageCreate,
} from '../src/events/messageCreate.js';
import { Message, Client, ChannelType } from 'discord.js';
import { configSchema } from '../src/config/index.js';

describe('Chief Meow — Savage Batchmate AI Conversation System', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleChannelId = '100000000000000001';
  const sampleBotId = '1558854087108464670';
  const userA = '200000000000000001';
  const userB = '200000000000000002';

  const baseConfig: AiConversationConfig = {
    enabled: true,
    provider: 'gemini',
    apiKey: 'mock-gemini-api-key',
    model: 'gemini-1.5-flash',
    baseUrl: undefined,
    timeoutMs: 5000,
    userCooldownSeconds: 3,
    maxContextExchanges: 5,
    maxResponseTokens: 200,
    dailyUserLimit: 10,
    continuationWindowMs: 120000, // 2 minutes / 120 seconds
  };

  describe('1. Temporary In-Memory Store & Reset Behavior', () => {
    let memory: AiMemoryStore;

    beforeEach(() => {
      memory = new AiMemoryStore(false); // disable auto-schedulers in test
    });

    afterEach(() => {
      memory.destroy();
    });

    it('scopes conversation context strictly per guild, channel, and user', () => {
      memory.addExchange(sampleGuildId, sampleChannelId, userA, 'hello', 'sup', 5);
      memory.addExchange(sampleGuildId, sampleChannelId, userB, 'who are you', 'chief', 5);
      memory.addExchange(sampleGuildId, 'other-channel', userA, 'channel 2', 'reply 2', 5);

      const ctxUserA = memory.getContext(sampleGuildId, sampleChannelId, userA);
      const ctxUserB = memory.getContext(sampleGuildId, sampleChannelId, userB);
      const ctxUserAChan2 = memory.getContext(sampleGuildId, 'other-channel', userA);

      expect(ctxUserA.messages).toHaveLength(2);
      expect(ctxUserA.messages[0].content).toBe('hello');
      expect(ctxUserA.messages[1].content).toBe('sup');

      expect(ctxUserB.messages).toHaveLength(2);
      expect(ctxUserB.messages[0].content).toBe('who are you');

      expect(ctxUserAChan2.messages).toHaveLength(2);
      expect(ctxUserAChan2.messages[0].content).toBe('channel 2');
    });

    it('enforces maximum context exchanges using a sliding window', () => {
      const maxExchanges = 3; // total 6 messages max
      for (let i = 1; i <= 5; i++) {
        memory.addExchange(
          sampleGuildId,
          sampleChannelId,
          userA,
          `question ${i}`,
          `answer ${i}`,
          maxExchanges,
        );
      }

      const ctx = memory.getContext(sampleGuildId, sampleChannelId, userA);
      expect(ctx.messages).toHaveLength(6);
      expect(ctx.messages[0].content).toBe('question 3');
      expect(ctx.messages[1].content).toBe('answer 3');
      expect(ctx.messages[4].content).toBe('question 5');
      expect(ctx.messages[5].content).toBe('answer 5');
    });

    it('detects active continuation sessions and honors the continuation window', () => {
      expect(
        memory.hasActiveContinuationSession(sampleGuildId, sampleChannelId, userA, 60000),
      ).toBe(false);

      memory.addExchange(sampleGuildId, sampleChannelId, userA, 'kal class hai kya', 'nahi bhai', 5);

      expect(
        memory.hasActiveContinuationSession(sampleGuildId, sampleChannelId, userA, 60000),
      ).toBe(true);

      // Other user in same channel has no continuation session
      expect(
        memory.hasActiveContinuationSession(sampleGuildId, sampleChannelId, userB, 60000),
      ).toBe(false);
    });

    it('enforces per-user cooldown correctly', () => {
      expect(memory.checkCooldown(userA, 3).inCooldown).toBe(false);

      memory.recordRequestTimestamp(userA);

      const check1 = memory.checkCooldown(userA, 3);
      expect(check1.inCooldown).toBe(true);
      expect(check1.remainingMs).toBeGreaterThan(0);

      // User B should not be affected by User A's cooldown
      expect(memory.checkCooldown(userB, 3).inCooldown).toBe(false);
    });

    it('tracks and limits daily requests per user', () => {
      const limit = 3;
      expect(memory.isDailyLimitReached(userA, limit)).toBe(false);

      memory.incrementDailyCount(userA);
      memory.incrementDailyCount(userA);
      expect(memory.isDailyLimitReached(userA, limit)).toBe(false);

      memory.incrementDailyCount(userA);
      expect(memory.isDailyLimitReached(userA, limit)).toBe(true);
      expect(memory.getDailyCount(userA)).toBe(3);

      // User B count is separate
      expect(memory.getDailyCount(userB)).toBe(0);
    });

    it('allows the 20th request and rejects the 21st request when daily limit is 20', () => {
      const limit = 20;

      // Simulate first 19 requests
      for (let i = 0; i < 19; i++) {
        expect(memory.isDailyLimitReached(userA, limit)).toBe(false);
        memory.incrementDailyCount(userA);
      }

      // 20th request: limit not yet reached (count is 19)
      expect(memory.isDailyLimitReached(userA, limit)).toBe(false);
      memory.incrementDailyCount(userA); // 20th request processed, count becomes 20

      // 21st request: limit reached (count is 20)
      expect(memory.isDailyLimitReached(userA, limit)).toBe(true);
      expect(memory.getDailyCount(userA)).toBe(20);
    });

    it('prevents concurrent in-flight requests for the same user', () => {
      expect(memory.acquireInFlight(userA)).toBe(true);
      expect(memory.acquireInFlight(userA)).toBe(false); // Second acquire fails

      // Different user succeeds
      expect(memory.acquireInFlight(userB)).toBe(true);

      memory.releaseInFlight(userA);
      expect(memory.acquireInFlight(userA)).toBe(true);
      memory.releaseInFlight(userA);
      memory.releaseInFlight(userB);
    });

    it('clears all memory on daily reset or process restart with zero persistent residue', () => {
      memory.addExchange(sampleGuildId, sampleChannelId, userA, 'msg', 'reply', 5);
      memory.recordRequestTimestamp(userA);
      memory.incrementDailyCount(userA);
      memory.acquireInFlight(userB);

      expect(memory.conversationCount).toBe(1);
      expect(memory.userCount).toBe(1);

      // Daily reset triggered
      memory.clearAllMemory();

      expect(memory.conversationCount).toBe(0);
      expect(memory.userCount).toBe(0);
      expect(memory.checkCooldown(userA, 5).inCooldown).toBe(false);
      expect(memory.isDailyLimitReached(userA, 1)).toBe(false);
      expect(memory.acquireInFlight(userB)).toBe(true);
      memory.releaseInFlight(userB);
    });

    it('calculates milliseconds until midnight IST (UTC+5:30) accurately', () => {
      const now = new Date('2026-11-25T10:00:00.000Z'); // 15:30 IST
      const ms = getMsUntilNextMidnightIST(now);

      // Should be 8.5 hours remaining = 8.5 * 3600 * 1000 = 30,600,000 ms
      expect(ms).toBe(30600000);
    });

    it('prunes stale conversations older than TTL', () => {
      memory.addExchange(sampleGuildId, sampleChannelId, userA, 'old', 'reply', 5);
      const ctx = memory.getContext(sampleGuildId, sampleChannelId, userA);
      ctx.lastActiveTimestamp = Date.now() - (25 * 60 * 60 * 1000); // 25 hours ago

      memory.addExchange(sampleGuildId, sampleChannelId, userB, 'fresh', 'reply', 5);

      const pruned = memory.pruneStaleConversations(24 * 60 * 60 * 1000);
      expect(pruned).toBe(1);
      expect(memory.conversationCount).toBe(1);
      expect(memory.hasActiveContinuationSession(sampleGuildId, sampleChannelId, userA, 60000)).toBe(false);
    });
  });

  describe('2. Personality Engine & Prompt Construction', () => {
    it('contains savage persona traits and safety boundaries in system prompt', () => {
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('Chief Meow');
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('savage');
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('friendly toxicity');
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('Hinglish');
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('No Hate Speech');
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('No Self-Harm');
      expect(CHIEF_MEOW_SYSTEM_PROMPT).toContain('Consent & Boundaries');
    });

    it('formats conversation turns and attaches username correctly', () => {
      const history = [
        { role: 'user' as const, content: 'Bhai kal quiz hai' },
        { role: 'assistant' as const, content: 'Tension mat le, fail sab honge 💀' },
      ];

      const promptMsgs = buildPromptMessages(
        CHIEF_MEOW_SYSTEM_PROMPT,
        history,
        'Aryan',
        'kuch padh le',
      );

      expect(promptMsgs[0].role).toBe('system');
      expect(promptMsgs[1].role).toBe('user');
      expect(promptMsgs[1].content).toBe('Bhai kal quiz hai');
      expect(promptMsgs[2].role).toBe('assistant');
      expect(promptMsgs[2].content).toBe('Tension mat le, fail sab honge 💀');
      expect(promptMsgs[3].role).toBe('user');
      expect(promptMsgs[3].content).toBe('Aryan: kuch padh le');
    });
  });

  describe('3. External AI Client (Gemini & OpenAI Providers)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('generates completion using Google Gemini REST format', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'gemini',
      });

      const mockResponse = {
        candidates: [
          {
            content: {
              parts: [{ text: 'Padhai kar le bhai, back lag jayegi 💀' }],
            },
          },
        ],
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as unknown as Response);

      const reply = await client.generateCompletion([
        { role: 'system', content: 'test prompt' },
        { role: 'user', content: 'hello' },
      ]);

      expect(reply).toBe('Padhai kar le bhai, back lag jayegi 💀');
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('generativelanguage.googleapis.com'),
        expect.objectContaining({
          method: 'POST',
        }),
      );
    });

    it('generates completion using OpenAI/Groq compatible chat completions format', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
      });

      const mockResponse = {
        choices: [
          {
            message: { content: 'Bas tere future ki tarah unstable hoon 🗿' },
          },
        ],
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as unknown as Response);

      const reply = await client.generateCompletion([
        { role: 'system', content: 'test prompt' },
        { role: 'user', content: 'kya haal hai' },
      ]);

      expect(reply).toBe('Bas tere future ki tarah unstable hoon 🗿');
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('api.groq.com/openai/v1/chat/completions'),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer mock-gemini-api-key',
          }),
        }),
      );
    });

    it('generates completion using GroqCloud with model openai/gpt-oss-20b, reasoning_effort: low, and max_completion_tokens: 1024', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'gsk_mock_groq_api_key',
        maxResponseTokens: 1024,
      });

      const mockResponse = {
        choices: [
          {
            message: { content: 'Savage reply from Groq 💀' },
          },
        ],
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as unknown as Response);

      const reply = await client.generateCompletion([
        { role: 'system', content: 'test prompt' },
        { role: 'user', content: 'hello groq' },
      ]);

      expect(reply).toBe('Savage reply from Groq 💀');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.groq.com/openai/v1/chat/completions',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            Authorization: 'Bearer gsk_mock_groq_api_key',
          }),
          body: JSON.stringify({
            model: 'openai/gpt-oss-20b',
            messages: [
              { role: 'system', content: 'test prompt' },
              { role: 'user', content: 'hello groq' },
            ],
            temperature: 0.85,
            include_reasoning: false,
            reasoning_effort: 'low',
            max_completion_tokens: 1024,
          }),
        }),
      );

      const sentBody = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(sentBody.include_reasoning).toBe(false);
      expect(sentBody.reasoning_effort).toBe('low');
      expect(sentBody.reasoning_format).toBeUndefined();
      expect(sentBody.max_completion_tokens).toBe(1024);
    });

    it('never leaks internal reasoning to Discord when reasoning field is present in Groq response', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'gsk_mock_groq_api_key',
      });

      const mockResponse = {
        id: 'chatcmpl-123',
        model: 'openai/gpt-oss-20b',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: 'Tension mat le bhai, back sabki aayegi 💀',
              reasoning: 'The user is worried about exams. I need to be sarcastic and witty in Hinglish.',
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 50,
          completion_tokens: 25,
          total_tokens: 75,
          completion_tokens_details: {
            reasoning_tokens: 15,
          },
        },
      };

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        headers: new Headers({ 'x-groq-request-id': 'req_groq_123' }),
        json: async () => mockResponse,
      } as unknown as Response);

      const reply = await client.generateCompletion([
        { role: 'system', content: 'test prompt' },
        { role: 'user', content: 'exam aa gaya' },
      ]);

      expect(reply).toBe('Tension mat le bhai, back sabki aayegi 💀');
      expect(reply).not.toContain('The user is worried about exams');
      expect(reply).not.toContain('reasoning');
    });

    it('handles null content in Groq choices safely with classified error', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      const mockResponse = {
        choices: [
          {
            message: { role: 'assistant', content: null },
            finish_reason: 'stop',
          },
        ],
      };

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: async () => mockResponse,
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('groq API returned an empty response.');
    });

    it('handles whitespace-only content in Groq choices safely', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      const mockResponse = {
        choices: [
          {
            message: { role: 'assistant', content: '   \n\t  ' },
            finish_reason: 'stop',
          },
        ],
      };

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: async () => mockResponse,
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('groq API returned an empty response.');
    });

    it('identifies and classifies token exhaustion when finish_reason is length and content is empty', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      const mockResponse = {
        choices: [
          {
            message: { role: 'assistant', content: '' },
            finish_reason: 'length',
          },
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 300,
          total_tokens: 400,
        },
      };

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: async () => mockResponse,
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'write essay' }]),
      ).rejects.toThrow(
        'groq API response truncated due to token limit (finish_reason: length) before completion was generated.',
      );
    });

    it('handles missing or empty choices array from Groq API', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      const mockResponse = {
        choices: [],
      };

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: async () => mockResponse,
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('groq API returned no choices in response.');
    });

    it('handles Groq HTTP 500 / 503 server errors cleanly', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        headers: new Headers(),
        text: async () => 'GroqCloud backend temporarily unavailable',
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('groq API returned status 503: Service Unavailable');
    });

    it('respects Groq 429 response and retry-after header without retrying aggressively', async () => {
      const client = new AiClient({
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      const mockHeaders = new Headers();
      mockHeaders.set('retry-after', '15');

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        headers: mockHeaders,
        text: async () => 'Rate limit exceeded: requests per minute',
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('groq rate limit exceeded (HTTP 429) (retry after 15s). Please slow down.');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('throws when API key is missing', async () => {
      const client = new AiClient({
        ...baseConfig,
        apiKey: undefined,
      });

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('AI API key is missing');
    });

    it('handles HTTP error responses from AI provider', async () => {
      const client = new AiClient(baseConfig);

      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        text: async () => 'Rate limit exceeded',
      } as unknown as Response);

      await expect(
        client.generateCompletion([{ role: 'user', content: 'hi' }]),
      ).rejects.toThrow('Gemini API returned status 429: Too Many Requests');
    });
  });

  describe('4. AI Conversation Service Core Orchestration', () => {
    let service: AiConversationService;
    let memory: AiMemoryStore;
    let client: AiClient;

    beforeEach(() => {
      memory = new AiMemoryStore(false);
      client = new AiClient(baseConfig);
      service = new AiConversationService(baseConfig, memory, client);
    });

    afterEach(() => {
      service.stop();
      vi.restoreAllMocks();
    });

    it('returns disabled if feature is toggled off or apiKey is missing', async () => {
      const disabledService = new AiConversationService(
        { ...baseConfig, enabled: false },
        memory,
        client,
      );
      expect(disabledService.isEnabled()).toBe(false);

      const res = await disabledService.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'TestUser',
        userMessage: 'hi',
        isDirectMention: true,
        isReplyToBot: false,
      });
      expect(res.success).toBe(false);
      expect(res.reason).toBe('disabled');
    });

    it('successfully processes message and stores exchange in context', async () => {
      vi.spyOn(client, 'generateCompletion').mockResolvedValue('Legendary planning bhai 🗿');

      const res = await service.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Rohan',
        userMessage: 'kal exam hai',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res.success).toBe(true);
      expect(res.replyText).toBe('Legendary planning bhai 🗿');

      const ctx = memory.getContext(sampleGuildId, sampleChannelId, userA);
      expect(ctx.messages).toHaveLength(2);
      expect(ctx.messages[0].content).toBe('kal exam hai');
      expect(ctx.messages[1].content).toBe('Legendary planning bhai 🗿');
    });

    it('rejects message when user is on cooldown', async () => {
      memory.recordRequestTimestamp(userA);

      const res = await service.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Rohan',
        userMessage: 'spammed message',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res.success).toBe(false);
      expect(res.reason).toBe('cooldown');
      expect(res.cooldownRemainingMs).toBeGreaterThan(0);
    });

    it('returns savage quota notification when user reaches daily limit', async () => {
      for (let i = 0; i < baseConfig.dailyUserLimit; i++) {
        memory.incrementDailyCount(userA);
      }

      const res = await service.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Rohan',
        userMessage: 'one more message',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res.success).toBe(true);
      expect(res.reason).toBe('daily_limit');
      expect(res.replyText).toContain('quota khatam');
    });

    it('allows 20th message and returns quota rejection on the 21st message with limit 20', async () => {
      const serviceWithLimit20 = new AiConversationService(
        { ...baseConfig, dailyUserLimit: 20 },
        memory,
        client,
      );

      vi.spyOn(client, 'generateCompletion').mockResolvedValue('Bhai padhai kar le 💀');

      // Pre-populate 19 requests
      for (let i = 0; i < 19; i++) {
        memory.incrementDailyCount(userA);
      }

      // 20th message: MUST BE ALLOWED
      const res20 = await serviceWithLimit20.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Student',
        userMessage: '20th message',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res20.success).toBe(true);
      expect(res20.reason).toBeUndefined();
      expect(res20.replyText).toBe('Bhai padhai kar le 💀');
      expect(memory.getDailyCount(userA)).toBe(20);

      // Reset cooldown so cooldown check does not interfere with daily limit test
      memory.clearAllMemory();
      // Re-populate with 20 completed requests
      for (let i = 0; i < 20; i++) {
        memory.incrementDailyCount(userA);
      }

      // 21st message: MUST BE REJECTED with quota notification
      const res21 = await serviceWithLimit20.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Student',
        userMessage: '21st message',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res21.success).toBe(true);
      expect(res21.reason).toBe('daily_limit');
      expect(res21.replyText).toContain('Bhai aaj ka quota khatam ho gaya tera');
      serviceWithLimit20.stop();
    });

    it('handles AI provider errors gracefully with witty fallback message', async () => {
      vi.spyOn(client, 'generateCompletion').mockRejectedValue(new Error('AI Server Down'));

      const res = await service.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Rohan',
        userMessage: 'hello',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res.success).toBe(false);
      expect(res.reason).toBe('error');
      expect(res.replyText).toContain('Dimag hang ho gaya mera');
    });

    it('returns witty rate-limit response on Groq 429 and does not fall back to Gemini', async () => {
      const groqConfig: AiConversationConfig = {
        ...baseConfig,
        provider: 'groq',
        model: 'openai/gpt-oss-20b',
        baseUrl: 'https://api.groq.com/openai/v1',
      };
      const groqClient = new AiClient(groqConfig);
      const groqService = new AiConversationService(groqConfig, memory, groqClient);

      vi.spyOn(groqClient, 'generateCompletion').mockRejectedValue(
        new Error('groq rate limit exceeded (HTTP 429) (retry after 10s). Please slow down.'),
      );

      const res = await groqService.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Student',
        userMessage: 'bhai kya scene hai',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res.success).toBe(false);
      expect(res.reason).toBe('error');
      expect(res.replyText).toContain('Groq ki sans phool gayi hai');
      expect(res.replyText).not.toContain('Gemini');
      groqService.stop();
    });

    it('enforces Discord message 2000 character limit', async () => {
      const veryLongReply = 'x'.repeat(2500);
      vi.spyOn(client, 'generateCompletion').mockResolvedValue(veryLongReply);

      const res = await service.handleMessage({
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        userId: userA,
        username: 'Rohan',
        userMessage: 'give long story',
        isDirectMention: true,
        isReplyToBot: false,
      });

      expect(res.success).toBe(true);
      expect(res.replyText?.length).toBeLessThanOrEqual(DISCORD_MESSAGE_MAX_LENGTH);
      expect(res.replyText?.endsWith('...')).toBe(true);
    });
  });

  describe('5. Discord Message Triggers & Safety Filter (messageCreate)', () => {
    let service: AiConversationService;
    let memory: AiMemoryStore;
    let mockClient: Client;

    beforeEach(() => {
      memory = new AiMemoryStore(false);
      const clientObj = new AiClient(baseConfig);
      service = new AiConversationService(baseConfig, memory, clientObj);

      mockClient = {
        user: { id: sampleBotId },
      } as unknown as Client;
    });

    afterEach(() => {
      service.stop();
      vi.restoreAllMocks();
    });

    // -------------------------------------------------------------
    // Required 10 Trigger Regression Scenarios
    // -------------------------------------------------------------

    // 1. Direct mention triggers response
    it('1. Direct mention triggers response', async () => {
      const message = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${sampleBotId}> bhai kya haal hai?`,
        mentions: { users: new Map([[sampleBotId, {}]]) },
      } as unknown as Message;

      const check = await shouldRespondToMessage(message, mockClient, service);
      expect(check.shouldRespond).toBe(true);
      expect(check.isDirectMention).toBe(true);
      expect(check.isReplyToBot).toBe(false);
      expect(check.cleanPrompt).toBe('bhai kya haal hai?');
    });

    // 2. Direct reply to Chief Meow triggers response
    it('2. Direct reply to Chief Meow triggers response', async () => {
      const message = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'chal jhoota',
        mentions: { users: new Map() },
        reference: { messageId: 'ref-bot-msg-1' },
        channel: {
          messages: {
            cache: new Map([
              [
                'ref-bot-msg-1',
                { author: { id: sampleBotId }, content: 'Chief Meow message' },
              ],
            ]),
          },
        },
      } as unknown as Message;

      const check = await shouldRespondToMessage(message, mockClient, service);
      expect(check.shouldRespond).toBe(true);
      expect(check.isReplyToBot).toBe(true);
      expect(check.cleanPrompt).toBe('chal jhoota');
    });

    // 3. Same user, same channel, within 120 seconds triggers continuation
    it('3. Same user, same channel, within 120 seconds triggers continuation', async () => {
      // Establish active session
      memory.addExchange(
        sampleGuildId,
        sampleChannelId,
        userA,
        'bhai kal exam hai',
        'aur prep aaj yaad aayi?',
        5,
      );

      const followUpMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'toh kya karun ab?',
        mentions: { users: new Map() },
      } as unknown as Message;

      const check = await shouldRespondToMessage(followUpMsg, mockClient, service);
      expect(check.shouldRespond).toBe(true);
      expect(check.isDirectMention).toBe(false);
      expect(check.isReplyToBot).toBe(false);
      expect(check.cleanPrompt).toBe('toh kya karun ab?');
    });

    // 4. Different user in the same channel does NOT trigger
    it('4. Different user in the same channel does NOT trigger', async () => {
      // User A has an active session in the channel
      memory.addExchange(
        sampleGuildId,
        sampleChannelId,
        userA,
        'bhai kal exam hai',
        'aur prep aaj yaad aayi?',
        5,
      );

      // User B chats in the same channel without mentioning Chief Meow
      const userBMsg = {
        author: { bot: false, id: userB },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'kisi ke paas notes hai kya?',
        mentions: { users: new Map() },
      } as unknown as Message;

      const handleSpy = vi.spyOn(service, 'handleMessage');
      const check = await shouldRespondToMessage(userBMsg, mockClient, service);
      expect(check.shouldRespond).toBe(false);

      await handleMessageCreate(userBMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    // 5. Same user in a different channel does NOT trigger
    it('5. Same user in a different channel does NOT trigger', async () => {
      // User A has an active session in sampleChannelId
      memory.addExchange(
        sampleGuildId,
        sampleChannelId,
        userA,
        'bhai kal exam hai',
        'aur prep aaj yaad aayi?',
        5,
      );

      // User A chats in a different channel without mentioning Chief Meow
      const otherChannelMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: 'different-channel-999',
        content: 'anyone ready for lunch?',
        mentions: { users: new Map() },
      } as unknown as Message;

      const handleSpy = vi.spyOn(service, 'handleMessage');
      const check = await shouldRespondToMessage(otherChannelMsg, mockClient, service);
      expect(check.shouldRespond).toBe(false);

      await handleMessageCreate(otherChannelMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    // 6. Same user after 120 seconds does NOT trigger
    it('6. Same user after 120 seconds does NOT trigger', async () => {
      // User A had an exchange > 120 seconds ago
      memory.addExchange(
        sampleGuildId,
        sampleChannelId,
        userA,
        'purani baat',
        'purana reply',
        5,
      );
      const ctx = memory.getContext(sampleGuildId, sampleChannelId, userA);
      ctx.lastActiveTimestamp = Date.now() - 125000; // 125 seconds ago (exceeds 120s window)

      const expiredMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'so gaya kya bhai',
        mentions: { users: new Map() },
      } as unknown as Message;

      const handleSpy = vi.spyOn(service, 'handleMessage');
      const check = await shouldRespondToMessage(expiredMsg, mockClient, service);
      expect(check.shouldRespond).toBe(false);

      await handleMessageCreate(expiredMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    // 7. Unrelated message without mention or reply does NOT trigger
    it('7. Unrelated message without mention or reply does NOT trigger', async () => {
      // No active session in memory
      const ordinaryMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'kal DSA ka test hai kya?',
        mentions: { users: new Map() },
      } as unknown as Message;

      const handleSpy = vi.spyOn(service, 'handleMessage');
      const check = await shouldRespondToMessage(ordinaryMsg, mockClient, service);
      expect(check.shouldRespond).toBe(false);

      await handleMessageCreate(ordinaryMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    // 8. Bot messages do NOT trigger
    it('8. Bot messages do NOT trigger', async () => {
      // Other bot sends a message mentioning Chief Meow
      const otherBotMsg = {
        author: { bot: true, id: 'bot-123' },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${sampleBotId}> hello Chief Meow`,
        mentions: { users: new Map([[sampleBotId, {}]]) },
      } as unknown as Message;

      const handleSpy = vi.spyOn(service, 'handleMessage');
      const checkBot = await shouldRespondToMessage(otherBotMsg, mockClient, service);
      expect(checkBot.shouldRespond).toBe(false);
      await handleMessageCreate(otherBotMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();

      // Chief Meow self-message
      const selfMsg = {
        author: { bot: false, id: sampleBotId },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'I am talking to myself',
      } as unknown as Message;

      const checkSelf = await shouldRespondToMessage(selfMsg, mockClient, service);
      expect(checkSelf.shouldRespond).toBe(false);
      await handleMessageCreate(selfMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    // 9. Webhook messages do NOT trigger
    it('9. Webhook messages do NOT trigger', async () => {
      const webhookMsg = {
        author: { bot: false, id: userA },
        webhookId: 'webhook-999',
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${sampleBotId}> automated webhook ping`,
        mentions: { users: new Map([[sampleBotId, {}]]) },
      } as unknown as Message;

      const handleSpy = vi.spyOn(service, 'handleMessage');
      const check = await shouldRespondToMessage(webhookMsg, mockClient, service);
      expect(check.shouldRespond).toBe(false);

      await handleMessageCreate(webhookMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    // 10. A session existing in memory alone does NOT trigger unrelated messages
    it('10. A session existing in memory alone does NOT trigger unrelated messages', async () => {
      // Establish active session for User A
      memory.addExchange(
        sampleGuildId,
        sampleChannelId,
        userA,
        'bhai kal exam hai',
        'aur prep aaj yaad aayi?',
        5,
      );

      const handleSpy = vi.spyOn(service, 'handleMessage');

      // 10a. User A sends message replying to User B (not Chief Meow)
      const replyToOtherMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: 'are you coming to the library?',
        mentions: { users: new Map([[userB, {}]]) },
        reference: { messageId: 'user-b-msg' },
        channel: {
          messages: {
            cache: new Map([['user-b-msg', { author: { id: userB } }]]),
          },
        },
      } as unknown as Message;

      const checkReply = await shouldRespondToMessage(replyToOtherMsg, mockClient, service);
      expect(checkReply.shouldRespond).toBe(false);
      await handleMessageCreate(replyToOtherMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();

      // 10b. User A sends message mentioning User B (without mentioning Chief Meow)
      const mentionOtherMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${userB}> did you finish the assignment?`,
        mentions: { users: new Map([[userB, {}]]) },
      } as unknown as Message;

      const checkMention = await shouldRespondToMessage(mentionOtherMsg, mockClient, service);
      expect(checkMention.shouldRespond).toBe(false);
      await handleMessageCreate(mentionOtherMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();

      // 10c. User A sends message mentioning @everyone
      const everyoneMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: '@everyone class is cancelled!',
        mentions: { users: new Map(), everyone: true },
      } as unknown as Message;

      const checkEveryone = await shouldRespondToMessage(everyoneMsg, mockClient, service);
      expect(checkEveryone.shouldRespond).toBe(false);
      await handleMessageCreate(everyoneMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();

      // 10d. User A sends message mentioning a role
      const roleMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: '<@&123456789> any updates?',
        mentions: { users: new Map(), roles: new Map([['123456789', {}]]) },
      } as unknown as Message;

      const checkRole = await shouldRespondToMessage(roleMsg, mockClient, service);
      expect(checkRole.shouldRespond).toBe(false);
      await handleMessageCreate(roleMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();

      // 10e. User A sends empty/whitespace message
      const emptyMsg = {
        author: { bot: false, id: userA },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: '   ',
        mentions: { users: new Map() },
      } as unknown as Message;

      const checkEmpty = await shouldRespondToMessage(emptyMsg, mockClient, service);
      expect(checkEmpty.shouldRespond).toBe(false);
      await handleMessageCreate(emptyMsg, mockClient, service);
      expect(handleSpy).not.toHaveBeenCalled();
    });

    it('cleans various Discord mention formats cleanly', () => {
      expect(cleanUserPrompt(`<@${sampleBotId}> hello`, sampleBotId)).toBe('hello');
      expect(cleanUserPrompt(`<@!${sampleBotId}> what is up?`, sampleBotId)).toBe('what is up?');
      expect(cleanUserPrompt(`hey <@${sampleBotId}> check this`, sampleBotId)).toBe('hey  check this');
    });

    it('executes handleMessageCreate, sends typing indicator and replies to user with explicit mention and safe allowedMentions', async () => {
      const sendTypingMock = vi.fn().mockResolvedValue(undefined);
      const replyMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(service, 'handleMessage').mockResolvedValue({
        success: true,
        replyText: 'Bas tere academic future ki tarah unstable hoon 💀',
      });

      const message = {
        author: { bot: false, id: userA, username: 'Student1' },
        member: { displayName: 'Student1' },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${sampleBotId}> kya haal hai`,
        mentions: { users: new Map([[sampleBotId, {}]]) },
        channel: {
          type: ChannelType.GuildText,
          sendTyping: sendTypingMock,
        },
        reply: replyMock,
      } as unknown as Message;

      await handleMessageCreate(message, mockClient, service);

      expect(sendTypingMock).toHaveBeenCalled();
      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: `<@${userA}> Bas tere academic future ki tarah unstable hoon 💀`,
          allowedMentions: {
            users: [userA],
            roles: [],
            parse: [],
            repliedUser: true,
          },
        }),
      );
    });

    it('falls back to channel.send with explicit mention and safe allowedMentions if reply fails', async () => {
      const sendTypingMock = vi.fn().mockResolvedValue(undefined);
      const replyMock = vi.fn().mockRejectedValue(new Error('Unknown Message (reply target deleted)'));
      const channelSendMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(service, 'handleMessage').mockResolvedValue({
        success: true,
        replyText: 'Bhai tu phir aa gaya 😭',
      });

      const message = {
        author: { bot: false, id: userB, username: 'Student2' },
        member: { displayName: 'Student2' },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${sampleBotId}> hello`,
        mentions: { users: new Map([[sampleBotId, {}]]) },
        channel: {
          type: ChannelType.GuildText,
          sendTyping: sendTypingMock,
          send: channelSendMock,
        },
        reply: replyMock,
      } as unknown as Message;

      await handleMessageCreate(message, mockClient, service);

      expect(replyMock).toHaveBeenCalled();
      expect(channelSendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: `<@${userB}> Bhai tu phir aa gaya 😭`,
          allowedMentions: {
            users: [userB],
            roles: [],
            parse: [],
            repliedUser: true,
          },
        }),
      );
    });

    it('does not duplicate mention if reply text already starts with the member mention', async () => {
      const replyMock = vi.fn().mockResolvedValue(undefined);

      vi.spyOn(service, 'handleMessage').mockResolvedValue({
        success: true,
        replyText: `<@${userA}> already mentioned 💀`,
      });

      const message = {
        author: { bot: false, id: userA, username: 'Student1' },
        member: { displayName: 'Student1' },
        guildId: sampleGuildId,
        channelId: sampleChannelId,
        content: `<@${sampleBotId}> hi`,
        mentions: { users: new Map([[sampleBotId, {}]]) },
        channel: {
          type: ChannelType.GuildText,
          sendTyping: vi.fn().mockResolvedValue(undefined),
        },
        reply: replyMock,
      } as unknown as Message;

      await handleMessageCreate(message, mockClient, service);

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: `<@${userA}> already mentioned 💀`,
        }),
      );
    });
  });

  describe('6. Configuration & Schema Validation', () => {
    const validMinimalEnv = {
      DISCORD_BOT_TOKEN: 'fake-bot-token',
      DISCORD_APPLICATION_ID: '1558854087108464670',
      DISCORD_DEVELOPMENT_GUILD_ID: '1538571109430075432',
    };

    it('defaults AI_DAILY_USER_LIMIT to 20 when omitted', () => {
      const parsed = configSchema.parse(validMinimalEnv);
      expect(parsed.AI_DAILY_USER_LIMIT).toBe(20);
    });

    it('accepts explicitly configured AI_DAILY_USER_LIMIT = 20', () => {
      const parsed = configSchema.parse({
        ...validMinimalEnv,
        AI_DAILY_USER_LIMIT: '20',
      });
      expect(parsed.AI_DAILY_USER_LIMIT).toBe(20);
    });

    it('defaults to Groq provider with openai/gpt-oss-20b model, Groq endpoint, and 1024 max tokens', () => {
      const parsed = configSchema.parse(validMinimalEnv);
      expect(parsed.AI_PROVIDER).toBe('groq');
      expect(parsed.AI_MODEL).toBe('openai/gpt-oss-20b');
      expect(parsed.AI_BASE_URL).toBe('https://api.groq.com/openai/v1');
      expect(parsed.AI_MAX_RESPONSE_TOKENS).toBe(1024);
    });
  });
});
