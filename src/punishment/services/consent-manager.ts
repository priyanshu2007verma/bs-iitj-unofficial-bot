import crypto from 'crypto';
import { logger } from '../../shared/logger.js';

export interface PendingConsentRequest {
  requestId: string;
  guildId: string;
  targetUserId: string;
  ownerId: string;
  durationMinutes: number;
  intervalSeconds: number;
  orderedChannelIds: string[];
  createdAt: number;
  expiresAt: number;
}

export type ConsentConsumeResult =
  | { status: 'accepted'; request: PendingConsentRequest }
  | { status: 'declined'; request: PendingConsentRequest }
  | { status: 'unauthorized'; error: string }
  | { status: 'expired'; error: string }
  | { status: 'not_found'; error: string };

export class ConsentManager {
  private readonly pendingRequests = new Map<string, PendingConsentRequest>();
  private readonly targetIndex = new Map<string, string>(); // `${guildId}:${targetUserId}` -> requestId

  private makeTargetKey(guildId: string, targetUserId: string): string {
    return `${guildId}:${targetUserId}`;
  }

  /**
   * Checks if an active, unexpired consent request is already pending for this target.
   */
  hasPendingRequest(guildId: string, targetUserId: string): boolean {
    const key = this.makeTargetKey(guildId, targetUserId);
    const existingId = this.targetIndex.get(key);
    if (!existingId) return false;

    const request = this.pendingRequests.get(existingId);
    if (!request) {
      this.targetIndex.delete(key);
      return false;
    }

    if (Date.now() > request.expiresAt) {
      this.pendingRequests.delete(existingId);
      this.targetIndex.delete(key);
      return false;
    }

    return true;
  }

  /**
   * Creates and registers a new pending consent request with 60-second TTL.
   * Throws if an active request already exists for this target.
   */
  createPendingRequest(input: {
    guildId: string;
    targetUserId: string;
    ownerId: string;
    durationMinutes: number;
    intervalSeconds: number;
    orderedChannelIds: string[];
    ttlSeconds?: number;
  }): PendingConsentRequest {
    if (this.hasPendingRequest(input.guildId, input.targetUserId)) {
      throw new Error(
        `A consent request is already pending for user ${input.targetUserId} in guild ${input.guildId}.`,
      );
    }

    const requestId = crypto.randomUUID();
    const ttlMs = (input.ttlSeconds ?? 60) * 1000;
    const now = Date.now();

    const request: PendingConsentRequest = {
      requestId,
      guildId: input.guildId,
      targetUserId: input.targetUserId,
      ownerId: input.ownerId,
      durationMinutes: input.durationMinutes,
      intervalSeconds: input.intervalSeconds,
      orderedChannelIds: [...input.orderedChannelIds],
      createdAt: now,
      expiresAt: now + ttlMs,
    };

    this.pendingRequests.set(requestId, request);
    this.targetIndex.set(this.makeTargetKey(input.guildId, input.targetUserId), requestId);

    logger.info('[CONSENT] Created pending consent request', {
      requestId,
      guildId: input.guildId,
      targetUserId: input.targetUserId,
      ownerId: input.ownerId,
      expiresAt: new Date(request.expiresAt).toISOString(),
    });

    return request;
  }

  /**
   * Consumes a consent response. Atomically removes the request on valid response to prevent replay.
   */
  consumeResponse(
    requestId: string,
    clickingUserId: string,
    action: 'accept' | 'decline',
  ): ConsentConsumeResult {
    const request = this.pendingRequests.get(requestId);
    if (!request) {
      return {
        status: 'not_found',
        error: 'This consent request was not found or has already been processed.',
      };
    }

    if (Date.now() > request.expiresAt) {
      this.removeRequest(requestId);
      return {
        status: 'expired',
        error: 'This consent prompt has expired (60-second limit).',
      };
    }

    if (clickingUserId !== request.targetUserId) {
      return {
        status: 'unauthorized',
        error: `Only the targeted member (<@${request.targetUserId}>) can respond to this consent prompt.`,
      };
    }

    // Atomically consume to prevent replay attacks
    this.removeRequest(requestId);

    if (action === 'accept') {
      logger.info('[CONSENT] Consent accepted by participant', {
        requestId,
        targetUserId: request.targetUserId,
      });
      return { status: 'accepted', request };
    } else {
      logger.info('[CONSENT] Consent declined by participant', {
        requestId,
        targetUserId: request.targetUserId,
      });
      return { status: 'declined', request };
    }
  }

  /**
   * Manually cancels or purges an expired request.
   */
  removeRequest(requestId: string): void {
    const request = this.pendingRequests.get(requestId);
    if (request) {
      this.targetIndex.delete(this.makeTargetKey(request.guildId, request.targetUserId));
      this.pendingRequests.delete(requestId);
    }
  }

  /**
   * Cleans up all expired requests.
   */
  sweepExpired(): number {
    const now = Date.now();
    let cleaned = 0;
    for (const [id, req] of this.pendingRequests.entries()) {
      if (now > req.expiresAt) {
        this.removeRequest(id);
        cleaned++;
      }
    }
    return cleaned;
  }

  /**
   * Clears all pending requests and indexes (for testing isolation).
   */
  clearForTesting(): void {
    this.pendingRequests.clear();
    this.targetIndex.clear();
  }
}

// Global singleton instance
let consentManagerInstance: ConsentManager | null = null;

export function getConsentManager(): ConsentManager {
  if (!consentManagerInstance) {
    consentManagerInstance = new ConsentManager();
  }
  return consentManagerInstance;
}
