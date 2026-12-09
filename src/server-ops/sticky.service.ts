import { EmbedBuilder, Message, type TextBasedChannel } from 'discord.js';
import { logger } from '../shared/logger.js';
import { ServerOpsRepository } from './server-ops.repository.js';
import type { ChannelStickyMessage } from './types.js';

interface ChannelCounterState {
  count: number;
  lastRepostAtMs: number;
}

const channelCounters = new Map<string, ChannelCounterState>();
const inFlightStickyChannels = new Set<string>();

export function clearStickyRuntimeState(): void {
  channelCounters.clear();
  inFlightStickyChannels.clear();
}

export function shouldTriggerSticky(params: {
  sticky: ChannelStickyMessage;
  nowMs?: number;
}): boolean {
  const { sticky, nowMs = Date.now() } = params;
  if (!sticky.enabled) return false;

  const key = `${sticky.guildId}:${sticky.channelId}`;
  const state = channelCounters.get(key) ?? { count: 0, lastRepostAtMs: 0 };
  state.count += 1;
  channelCounters.set(key, state);

  const cooldownMs = sticky.cooldownSeconds * 1000;
  if (state.count < sticky.messageInterval) {
    return false;
  }
  if (nowMs - state.lastRepostAtMs < cooldownMs) {
    return false;
  }

  state.count = 0;
  state.lastRepostAtMs = nowMs;
  channelCounters.set(key, state);
  return true;
}

export function buildStickyEmbed(sticky: ChannelStickyMessage): EmbedBuilder {
  const hex = sticky.embedColor ? Number.parseInt(sticky.embedColor.slice(1), 16) : 0x5865f2;
  const embed = new EmbedBuilder()
    .setDescription(sticky.content)
    .setColor(Number.isNaN(hex) ? 0x5865f2 : hex);
  if (sticky.title) {
    embed.setTitle(sticky.title);
  }
  return embed;
}

export class StickyService {
  private readonly repo: ServerOpsRepository;

  constructor(repo: ServerOpsRepository = new ServerOpsRepository()) {
    this.repo = repo;
  }

  async handleMessage(message: Message): Promise<boolean> {
    if (!message.guild || message.author.bot || message.webhookId) {
      return false;
    }

    const stickyMap = await this.repo.getStickyMap(message.guild.id);
    const sticky = stickyMap.get(message.channelId);
    if (!sticky || !sticky.enabled) {
      return false;
    }

    if (!shouldTriggerSticky({ sticky })) {
      return false;
    }

    return this.repostSticky(message.channel as unknown as TextBasedChannel, sticky);
  }

  async repostSticky(channel: TextBasedChannel, sticky: ChannelStickyMessage): Promise<boolean> {
    const lockKey = `${sticky.guildId}:${sticky.channelId}`;
    if (inFlightStickyChannels.has(lockKey)) {
      return false;
    }
    inFlightStickyChannels.add(lockKey);

    try {
      const sendable = channel as TextBasedChannel & {
        send: (data: unknown) => Promise<{ id: string }>;
        messages?: { fetch: (id: string) => Promise<{ delete: () => Promise<unknown> }> };
      };

      if (sticky.lastStickyMessageId && sendable.messages?.fetch) {
        try {
          const oldMsg = await sendable.messages.fetch(sticky.lastStickyMessageId);
          await oldMsg.delete();
        } catch (delErr) {
          const code = (delErr as { code?: number })?.code;
          if (code !== 10008) {
            logger.debug('[STICKY] Could not delete previous sticky message', {
              channelId: sticky.channelId,
              error: delErr instanceof Error ? delErr.message : String(delErr),
            });
          }
        }
      }

      if (typeof sendable.send !== 'function') return false;
      const sent = await sendable.send({ embeds: [buildStickyEmbed(sticky)] });
      await this.repo.updateLastStickyMessageId(sticky.guildId, sticky.channelId, sent.id);
      return true;
    } finally {
      inFlightStickyChannels.delete(lockKey);
    }
  }
}
