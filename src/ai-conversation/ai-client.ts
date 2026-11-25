import { logger } from '../shared/logger.js';
import type { AiConversationConfig } from './types.js';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export class AiClient {
  private config: AiConversationConfig;

  constructor(config: AiConversationConfig) {
    this.config = config;
  }

  /**
   * Generates a conversational reply using the configured AI provider.
   */
  async generateCompletion(messages: AiChatMessage[]): Promise<string> {
    if (!this.config.apiKey) {
      throw new Error('AI API key is missing. Set AI_API_KEY environment variable.');
    }

    if (this.config.provider === 'gemini') {
      return this.callGemini(messages);
    }

    // Default to OpenAI-compatible format (OpenAI, Groq, OpenRouter, Custom)
    return this.callOpenAiCompatible(messages);
  }

  /**
   * Calls Google Gemini REST API (v1beta).
   */
  private async callGemini(messages: AiChatMessage[]): Promise<string> {
    const baseUrl =
      this.config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
    const model = this.config.model || 'gemini-1.5-flash';
    const url = `${baseUrl}/models/${model}:generateContent?key=${this.config.apiKey}`;

    // Extract system prompt and user/model turns
    const systemMsg = messages.find((m) => m.role === 'system');
    const turns = messages.filter((m) => m.role !== 'system');

    const contents = turns.map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    }));

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        maxOutputTokens: this.config.maxResponseTokens,
        temperature: 0.85,
      },
    };

    if (systemMsg) {
      body.systemInstruction = {
        parts: [{ text: systemMsg.content }],
      };
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      logger.error('[AI_CLIENT] Gemini API error', {
        status: response.status,
        statusText: response.statusText,
        error: errText.slice(0, 300),
      });
      throw new Error(`Gemini API returned status ${response.status}: ${response.statusText}`);
    }

    const json = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text || text.trim() === '') {
      throw new Error('Gemini API returned an empty response.');
    }

    return text.trim();
  }

  /**
   * Calls OpenAI-compatible chat completions endpoint (OpenAI, Groq, OpenRouter, etc.).
   */
  private async callOpenAiCompatible(messages: AiChatMessage[]): Promise<string> {
    let defaultBaseUrl = 'https://api.openai.com/v1';
    if (this.config.provider === 'groq') {
      defaultBaseUrl = 'https://api.groq.com/openai/v1';
    } else if (this.config.provider === 'openrouter') {
      defaultBaseUrl = 'https://openrouter.ai/api/v1';
    }

    const baseUrl = (this.config.baseUrl || defaultBaseUrl).replace(/\/+$/, '');
    const url = `${baseUrl}/chat/completions`;
    const model =
      this.config.model ||
      (this.config.provider === 'groq' ? 'openai/gpt-oss-20b' : 'gpt-4o-mini');

    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: 0.85,
    };

    // Groq GPT-OSS reasoning configuration:
    // Official Groq documentation specifies include_reasoning: false and reasoning_effort: "low"
    // for openai/gpt-oss-20b (reasoning_format is not supported on this model; never send both together).
    // Prefer max_completion_tokens (1024) for reasoning model completion limits.
    if (this.config.provider === 'groq') {
      body.include_reasoning = false;
      body.reasoning_effort = 'low';
      body.max_completion_tokens = this.config.maxResponseTokens || 1024;
    } else {
      body.max_tokens = this.config.maxResponseTokens;
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    const groqRequestId =
      response.headers?.get?.('x-groq-request-id') ||
      response.headers?.get?.('x-request-id') ||
      undefined;

    if (!response.ok) {
      const errText = await response.text().catch(() => '');

      if (response.status === 429) {
        const retryAfter = response.headers?.get?.('retry-after');
        const retryMsg = retryAfter ? ` (retry after ${retryAfter}s)` : '';
        logger.warn(
          `[AI_CLIENT] ${this.config.provider} rate limit (429) reached${retryMsg}`,
          {
            provider: this.config.provider,
            requestId: groqRequestId,
            retryAfter,
            error: errText.slice(0, 300),
          },
        );
        throw new Error(
          `${this.config.provider} rate limit exceeded (HTTP 429)${retryMsg}. Please slow down.`,
        );
      }

      logger.error('[AI_CLIENT] OpenAI-compatible API error', {
        provider: this.config.provider,
        status: response.status,
        statusText: response.statusText,
        requestId: groqRequestId,
        error: errText.slice(0, 300),
      });
      throw new Error(
        `${this.config.provider} API returned status ${response.status}: ${response.statusText}`,
      );
    }

    const json = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{
        index?: number;
        message?: {
          role?: string;
          content?: string | null;
          reasoning?: string | null;
        };
        finish_reason?: string;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        completion_tokens_details?: {
          reasoning_tokens?: number;
        };
      };
    };

    const choiceCount = Array.isArray(json.choices) ? json.choices.length : 0;
    if (choiceCount === 0 || !json.choices?.[0]) {
      logger.error('[AI_CLIENT] Response missing choices array or choice 0', {
        provider: this.config.provider,
        httpStatus: response.status,
        model: json.model || model,
        requestId: groqRequestId || json.id,
        choiceCount,
      });
      throw new Error(`${this.config.provider} API returned no choices in response.`);
    }

    const firstChoice = json.choices[0];
    const finishReason = firstChoice.finish_reason;
    const content = firstChoice.message?.content;
    const hasReasoning = Boolean(firstChoice.message?.reasoning);

    // Safe metadata-only diagnostic log (zero prompt, transcript, or reasoning text logged)
    logger.debug('[AI_CLIENT] Completion metadata', {
      provider: this.config.provider,
      httpStatus: response.status,
      model: json.model || model,
      requestId: groqRequestId || json.id,
      finishReason,
      hasContent: typeof content === 'string' && content.trim() !== '',
      contentLength: typeof content === 'string' ? content.length : 0,
      hasReasoningField: hasReasoning,
      promptTokens: json.usage?.prompt_tokens,
      completionTokens: json.usage?.completion_tokens,
      reasoningTokens: json.usage?.completion_tokens_details?.reasoning_tokens,
      totalTokens: json.usage?.total_tokens,
    });

    if (typeof content !== 'string' || content.trim() === '') {
      logger.warn('[AI_CLIENT] Empty content detected in API response', {
        provider: this.config.provider,
        httpStatus: response.status,
        model: json.model || model,
        requestId: groqRequestId || json.id,
        finishReason,
        hasReasoningField: hasReasoning,
        completionTokens: json.usage?.completion_tokens,
      });

      if (finishReason === 'length') {
        throw new Error(
          `${this.config.provider} API response truncated due to token limit (finish_reason: length) before completion was generated.`,
        );
      }

      throw new Error(`${this.config.provider} API returned an empty response.`);
    }

    return content.trim();
  }
}
