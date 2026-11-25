import { AiConversationService } from './ai-conversation.service.js';

export * from './types.js';
export * from './memory-store.js';
export * from './personality.js';
export * from './ai-client.js';
export * from './ai-conversation.service.js';

let activeAiConversationService: AiConversationService | null = null;

export function getActiveAiConversationService(): AiConversationService | null {
  return activeAiConversationService;
}

export function setActiveAiConversationService(
  service: AiConversationService | null,
): void {
  activeAiConversationService = service;
}
