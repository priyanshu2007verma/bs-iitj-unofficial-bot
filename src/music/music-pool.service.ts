import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Message,
  MessageFlags,
  VoiceState,
  type TextBasedChannel,
} from 'discord.js';
import { Kazagumo, Plugins, type KazagumoPlayer, type KazagumoTrack } from 'kazagumo';
import { Connectors } from 'shoukaku';
import type { Config } from '../config/index.js';
import { logger } from '../shared/logger.js';
import { isAuthorizedStaff } from '../shared/permissions.js';
import { MusicRepository } from './music.repository.js';
import {
  formatDurationMs,
  type ActivePlayerSummary,
  type LoopMode,
  type TrackSummary,
  type WorkerSlotStatus,
} from './types.js';

export function rotateNodesForWorker<T>(nodes: T[], workerIndex: number): T[] {
  if (nodes.length <= 1) return [...nodes];
  const offset = ((workerIndex % nodes.length) + nodes.length) % nodes.length;
  return [...nodes.slice(offset), ...nodes.slice(0, offset)];
}

export interface LavalinkNodeConfig {
  name: string;
  url: string;
  auth: string;
  secure: boolean;
}

interface PublicLavalinkNodeEntry {
  host?: string;
  port?: number | string;
  password?: string;
  secure?: boolean;
  version?: string;
}

const PREFERRED_LAVALINK_PORTS = new Set([443, 80, 2333, 2334]);

export async function discoverHealthyLavalinkNodes(primaryConfig?: {
  LAVALINK_HOST?: string;
  LAVALINK_PORT?: number;
  LAVALINK_PASSWORD?: string;
  LAVALINK_SECURE?: boolean;
  LAVALINK_FALLBACK_NODES?: string;
}): Promise<LavalinkNodeConfig[]> {
  const configured = primaryConfig ? buildLavalinkNodeOptions(primaryConfig) : [];
  const seenUrls = new Set(configured.map((n) => n.url));
  const verified: LavalinkNodeConfig[] = [...configured];

  try {
    const dirRes = await fetch('https://lavalink-list-api.pages.dev/nodes.json', {
      signal: AbortSignal.timeout(3000),
    });
    if (!dirRes.ok) {
      return verified;
    }

    const rawJson = (await dirRes.json()) as
      | PublicLavalinkNodeEntry[]
      | { nodes?: PublicLavalinkNodeEntry[] };
    const entries = Array.isArray(rawJson)
      ? rawJson
      : Array.isArray(rawJson?.nodes)
        ? rawJson.nodes
        : [];

    const candidates = entries
      .filter((n) => {
        const ver = String(n.version ?? '').toLowerCase();
        const port = Number(n.port);
        return (
          (ver === 'v4' || ver.startsWith('4')) &&
          Boolean(n.host) &&
          Boolean(n.password) &&
          Number.isFinite(port) &&
          port > 0
        );
      })
      .sort((a, b) => {
        const aPref = PREFERRED_LAVALINK_PORTS.has(Number(a.port)) ? 0 : 1;
        const bPref = PREFERRED_LAVALINK_PORTS.has(Number(b.port)) ? 0 : 1;
        return aPref - bPref;
      })
      .slice(0, 12);

    const probeResults = await Promise.all(
      candidates.map(async (c): Promise<LavalinkNodeConfig | null> => {
        const host = String(c.host).trim();
        const port = Number(c.port);
        const auth = String(c.password);
        const secure = Boolean(c.secure);
        const url = `${host}:${port}`;
        if (seenUrls.has(url)) return null;

        const protocol = secure ? 'https' : 'http';
        try {
          const probe = await fetch(`${protocol}://${url}/version`, {
            headers: { Authorization: auth },
            signal: AbortSignal.timeout(2500),
          });
          if (!probe.ok) return null;
          const versionText = (await probe.text()).trim();
          if (!versionText.startsWith('4')) return null;
          return { name: `lavalink-auto-${host}`, url, auth, secure };
        } catch {
          return null;
        }
      }),
    );

    let added = 0;
    for (const node of probeResults) {
      if (!node || seenUrls.has(node.url)) continue;
      seenUrls.add(node.url);
      verified.push(node);
      added++;
      if (added >= 4) break;
    }
  } catch (err) {
    logger.warn('[MUSIC] Public Lavalink node discovery failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return verified;
}

export function buildLavalinkNodeOptions(config: {
  LAVALINK_HOST?: string;
  LAVALINK_PORT?: number;
  LAVALINK_PASSWORD?: string;
  LAVALINK_SECURE?: boolean;
  LAVALINK_FALLBACK_NODES?: string;
}): LavalinkNodeConfig[] {
  const nodes: LavalinkNodeConfig[] = [];

  if (config.LAVALINK_HOST && config.LAVALINK_PASSWORD) {
    nodes.push({
      name: 'lavalink-primary',
      url: `${config.LAVALINK_HOST}:${config.LAVALINK_PORT ?? 2333}`,
      auth: config.LAVALINK_PASSWORD,
      secure: Boolean(config.LAVALINK_SECURE),
    });
  }

  if (config.LAVALINK_FALLBACK_NODES) {
    const entries = config.LAVALINK_FALLBACK_NODES.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    entries.forEach((entry, idx) => {
      const parts = entry.split(':');
      if (parts.length < 3) return;
      const host = parts[0]?.trim();
      const port = Number.parseInt(parts[1]?.trim() ?? '', 10);
      const auth = parts[2]?.trim();
      const secure = (parts[3]?.trim() ?? '').toLowerCase() === 'true';
      if (!host || Number.isNaN(port) || port <= 0 || !auth) return;
      nodes.push({
        name: `lavalink-fallback-${idx + 1}`,
        url: `${host}:${port}`,
        auth,
        secure,
      });
    });
  }

  return nodes;
}

export interface MusicWorkerSlot {
  id: string;
  client: Client;
  isPrimary: boolean;
  ready: boolean;
  lavalinkConnected: boolean;
  connectedNode: string | null;
  connectedNodes: Set<string>;
  lastError: string | null;
  kazagumo: Kazagumo | null;
  activeGuildId: string | null;
  activeVoiceChannelId: string | null;
}

export type WorkerAllocationResult =
  | { status: 'ok'; worker: MusicWorkerSlot }
  | { status: 'ALL_WORKERS_BUSY'; busyVoiceChannels: string[] };

export function allocateWorkerFromPool(
  workers: MusicWorkerSlot[],
  guildId: string,
  vcId: string,
): WorkerAllocationResult {
  // 1. Reuse worker already assigned to this exact VC
  const existing = workers.find(
    (w) => w.activeGuildId === guildId && w.activeVoiceChannelId === vcId,
  );
  if (existing) {
    return { status: 'ok', worker: existing };
  }

  // 2. Pick first idle worker in this guild, preferring dedicated companion bots before Primary Bot
  const idleCandidates = workers
    .filter(
      (w) =>
        w.ready &&
        !w.activeVoiceChannelId &&
        Boolean(w.client.guilds?.cache?.has(guildId)),
    )
    .sort((a, b) => Number(a.isPrimary) - Number(b.isPrimary));

  const chosen = idleCandidates[0];
  if (chosen) {
    chosen.activeGuildId = guildId;
    chosen.activeVoiceChannelId = vcId;
    return { status: 'ok', worker: chosen };
  }

  const busyVoiceChannels = workers
    .filter((w) => w.activeGuildId === guildId && Boolean(w.activeVoiceChannelId))
    .map((w) => w.activeVoiceChannelId!)
    .filter(Boolean);

  return { status: 'ALL_WORKERS_BUSY', busyVoiceChannels };
}

export function nextLoopMode(current: LoopMode): LoopMode {
  if (current === 'none') return 'track';
  if (current === 'track') return 'queue';
  return 'none';
}

export function buildMusicPlayerCardPayload(params: {
  voiceChannelId: string;
  voiceChannelName?: string;
  workerBotUserId: string | null;
  currentTrack: TrackSummary | null;
  upNext: TrackSummary[];
  queueLength: number;
  paused: boolean;
  loop: LoopMode;
  volume: number;
}): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const {
    voiceChannelId,
    voiceChannelName = 'Voice Channel',
    workerBotUserId,
    currentTrack,
    upNext,
    queueLength,
    paused,
    loop,
    volume,
  } = params;

  const loopLabel = loop === 'track' ? 'Track' : loop === 'queue' ? 'Queue' : 'Off';
  const streamer = workerBotUserId ? `<@${workerBotUserId}>` : 'Worker';
  const statusLine = `◉ <#${voiceChannelId}>  •  ◈ Streamer: ${streamer}  •  ↻ Loop: ${loopLabel}  •  ◉ Vol: ${volume}%`;

  const description = currentTrack
    ? `${currentTrack.author}  •  \`${formatDurationMs(
        currentTrack.lengthMs,
      )}\`  •  Requested by ${
        currentTrack.requesterId ? `<@${currentTrack.requesterId}>` : 'Unknown'
      }\n─────────────────────────────\n${statusLine}`
    : `*No track currently playing.*\n─────────────────────────────\n${statusLine}`;

  const upNextLines =
    upNext.length > 0
      ? upNext
          .slice(0, 3)
          .map(
            (t, idx) =>
              `\`${idx + 1}.\` **${t.title.slice(0, 55)}**  \`${formatDurationMs(t.lengthMs)}\``,
          )
          .join('\n') + (queueLength > 3 ? `\n*+${queueLength - 3} more in queue*` : '')
      : '*No tracks queued — type a song title or paste a playlist link below.*';

  const embed = new EmbedBuilder()
    .setAuthor({ name: `${paused ? 'PAUSED' : 'NOW PLAYING'}  •  ${voiceChannelName}` })
    .setColor(paused ? 0xf59e0b : 0x10b981)
    .setDescription(description)
    .addFields({ name: `☰ Up Next (${queueLength})`, value: upNextLines })
    .setFooter({ text: 'Type a song name or paste a YouTube / Spotify / SoundCloud link to queue' })
    .setTimestamp();

  if (currentTrack) {
    embed.setTitle(`▸ ${currentTrack.title.slice(0, 250)}`);
    if (/^https?:\/\//i.test(currentTrack.uri)) {
      embed.setURL(currentTrack.uri);
    }
    if (currentTrack.thumbnail && /^https?:\/\//i.test(currentTrack.thumbnail)) {
      embed.setThumbnail(currentTrack.thumbnail);
    }
  } else {
    embed.setTitle('▸ Standby');
  }

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`music:pause_resume:${voiceChannelId}`)
      .setLabel(paused ? '▸ Resume' : '❚❚ Pause')
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:skip:${voiceChannelId}`)
      .setLabel('▸▸ Skip')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:stop:${voiceChannelId}`)
      .setLabel('■ Stop')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`music:loop:${voiceChannelId}`)
      .setLabel(`↻ Loop: ${loopLabel}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:shuffle:${voiceChannelId}`)
      .setLabel('⇄ Shuffle')
      .setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`music:queue:${voiceChannelId}`)
      .setLabel(`☰ Queue (${queueLength})`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:vol_down:${voiceChannelId}`)
      .setLabel('− Vol')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:vol_up:${voiceChannelId}`)
      .setLabel('+ Vol')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row1, row2] };
}

function trackToSummary(track: KazagumoTrack): TrackSummary {
  const req = track.requester as { id?: string } | undefined;
  return {
    title: track.title || 'Unknown Title',
    author: track.author || 'Unknown Artist',
    uri: track.uri || 'https://youtube.com',
    lengthMs: Number(track.length ?? 0),
    requesterId: req?.id ?? null,
    thumbnail: track.thumbnail ?? null,
  };
}

let activeMusicService: MusicService | null = null;

export function getActiveMusicService(): MusicService | null {
  return activeMusicService;
}

export function setActiveMusicService(service: MusicService | null): void {
  activeMusicService = service;
}

export class MusicService {
  private readonly repo: MusicRepository;
  private readonly workers: MusicWorkerSlot[] = [];
  private readonly playerCardMessageIds = new Map<string, { channelId: string; messageId: string }>();
  private readonly cardUpdateLocks = new Map<string, Promise<void>>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private primaryClient: Client | null = null;
  private lastConfig: Config | null = null;
  private lavalinkConfigured = false;

  constructor(repo: MusicRepository = new MusicRepository()) {
    this.repo = repo;
  }

  isLavalinkConfigured(): boolean {
    return this.lavalinkConfigured;
  }

  async initialize(primaryClient: Client, config: Config): Promise<void> {
    this.primaryClient = primaryClient;
    this.lastConfig = config;

    const nodeOpts = await discoverHealthyLavalinkNodes(config);
    if (nodeOpts.length === 0) {
      this.lavalinkConfigured = false;
      logger.info('[MUSIC] No reachable Lavalink v4 nodes found; music playback inactive.');
      return;
    }

    this.lavalinkConfigured = true;

    const rawTokens = config.MUSIC_WORKER_TOKENS ?? config.MUSIC_WORKER_TOKEN ?? '';
    const extraTokens = rawTokens
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const usePrimary = config.MUSIC_USE_PRIMARY_BOT !== false;
    let nodeRotationIndex = 0;

    if (usePrimary) {
      const primarySlot = this.createWorkerSlot(
        'primary',
        primaryClient,
        true,
        rotateNodesForWorker(nodeOpts, nodeRotationIndex++),
      );
      primarySlot.ready = primaryClient.isReady();
      this.workers.push(primarySlot);
    } else {
      logger.info('[MUSIC] MUSIC_USE_PRIMARY_BOT=false; Primary Bot will not open a Lavalink socket.', {
        dedicatedWorkers: extraTokens.length,
      });
    }

    for (let i = 0; i < extraTokens.length; i++) {
      const token = extraTokens[i]!;
      const workerClient = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });
      const slot = this.createWorkerSlot(
        `worker-${i + 1}`,
        workerClient,
        false,
        rotateNodesForWorker(nodeOpts, nodeRotationIndex++),
      );
      this.workers.push(slot);

      workerClient.once('ready', () => {
        slot.ready = true;
        logger.info(`[MUSIC] Companion voice worker logged in as ${workerClient.user?.tag}`, {
          workerId: slot.id,
        });
      });

      await workerClient.login(token).catch((err) => {
        logger.error(`[MUSIC] Failed to login companion voice worker ${slot.id}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  private createWorkerSlot(
    id: string,
    client: Client,
    isPrimary: boolean,
    nodes: { name: string; url: string; auth: string; secure: boolean }[],
  ): MusicWorkerSlot {
    const slot: MusicWorkerSlot = {
      id,
      client,
      isPrimary,
      ready: client.isReady(),
      lavalinkConnected: false,
      connectedNode: null,
      connectedNodes: new Set<string>(),
      lastError: null,
      kazagumo: null,
      activeGuildId: null,
      activeVoiceChannelId: null,
    };

    const kazagumo = new Kazagumo(
      {
        defaultSearchEngine: 'youtube',
        plugins: [new Plugins.PlayerMoved(client)],
        send: (guildId, payload) => {
          const guild = client.guilds.cache.get(guildId);
          if (guild) guild.shard.send(payload);
        },
      },
      new Connectors.DiscordJS(client),
      nodes,
      {
        moveOnDisconnect: true,
        reconnectTries: 3,
        reconnectInterval: 4000,
      },
    );

    const connectTimeout = setTimeout(() => {
      if (!slot.lavalinkConnected) {
        slot.lastError ??= 'Timed out waiting for Lavalink node connection (10s)';
        logger.warn(`[MUSIC] Worker ${id} failed to reach CONNECTED within 10s`, {
          lastError: slot.lastError,
        });
      }
    }, 10_000);
    connectTimeout.unref();

    kazagumo.shoukaku.on('ready', (name) => {
      clearTimeout(connectTimeout);
      slot.connectedNodes.add(name);
      slot.connectedNode = name;
      slot.lastError = null;
      slot.lavalinkConnected = slot.connectedNodes.size > 0;
      logger.info(`[MUSIC] Lavalink node connected for ${id}`, { node: name });
    });

    kazagumo.shoukaku.on('close', (name, code, reason) => {
      slot.connectedNodes.delete(name);
      slot.connectedNode = Array.from(slot.connectedNodes)[0] ?? null;
      slot.lavalinkConnected = slot.connectedNodes.size > 0;
      if (!slot.lavalinkConnected) {
        slot.lastError = `Closed (${code}): ${reason || 'disconnected'}`;
      }
      logger.warn(`[MUSIC] Lavalink node closed for ${id}`, { node: name, code, reason });
    });

    kazagumo.shoukaku.on('disconnect', (name, count) => {
      slot.connectedNodes.delete(name);
      slot.connectedNode = Array.from(slot.connectedNodes)[0] ?? null;
      slot.lavalinkConnected = slot.connectedNodes.size > 0;
      if (!slot.lavalinkConnected) {
        slot.lastError = `Disconnected from ${name} (${count} player(s))`;
      }
    });

    kazagumo.shoukaku.on('error', (name, error) => {
      slot.lastError = `${name}: ${error.message}`;
      logger.error(`[MUSIC] Lavalink error on ${id}`, {
        node: name,
        error: error.message,
      });
    });

    kazagumo.on('playerStart', async (player) => {
      if (player.voiceId) {
        this.clearIdleTimer(player.voiceId);
        await this.upsertPlayerCard(player.guildId, player.voiceId, slot, player);
      }
    });

    kazagumo.on('playerEmpty', async (player) => {
      const vcId = player.voiceId;
      if (!vcId) return;
      const cfg = await this.repo.getMusicConfig(player.guildId).catch(() => null);
      const delayMs = (cfg?.idleDisconnectSeconds ?? 120) * 1000;
      this.scheduleIdleDisconnect(player.guildId, vcId, slot, delayMs);
    });

    kazagumo.on('playerDestroy', async (player) => {
      const vcId = player.voiceId ?? slot.activeVoiceChannelId;
      if (vcId) {
        this.clearIdleTimer(vcId);
        await this.deletePlayerCard(vcId);
      }
      if (slot.activeGuildId === player.guildId) {
        slot.activeGuildId = null;
        slot.activeVoiceChannelId = null;
      }
    });

    slot.kazagumo = kazagumo;
    return slot;
  }

  private clearIdleTimer(vcId: string): void {
    const existing = this.idleTimers.get(vcId);
    if (existing) {
      clearTimeout(existing);
      this.idleTimers.delete(vcId);
    }
  }

  private scheduleIdleDisconnect(
    guildId: string,
    vcId: string,
    slot: MusicWorkerSlot,
    delayMs: number,
  ): void {
    this.clearIdleTimer(vcId);
    const timer = setTimeout(() => {
      void this.stopAndReleaseVoiceChannel(guildId, vcId, slot);
    }, delayMs);
    this.idleTimers.set(vcId, timer);
  }

  async stopAndReleaseVoiceChannel(
    guildId: string,
    vcId: string,
    slotOverride?: MusicWorkerSlot,
  ): Promise<void> {
    this.clearIdleTimer(vcId);
    const slot =
      slotOverride ??
      this.workers.find((w) => w.activeGuildId === guildId && w.activeVoiceChannelId === vcId);

    if (slot?.kazagumo) {
      const player = slot.kazagumo.getPlayer(guildId);
      if (player) {
        await player.destroy().catch(() => {});
      }
      slot.activeGuildId = null;
      slot.activeVoiceChannelId = null;
    }
    await this.deletePlayerCard(vcId);
  }

  async handleVoiceStateUpdate(oldState: VoiceState, _newState: VoiceState): Promise<void> {
    if (!this.lavalinkConfigured || !oldState.channelId) return;
    const slot = this.workers.find(
      (w) => w.activeGuildId === oldState.guild.id && w.activeVoiceChannelId === oldState.channelId,
    );
    if (!slot) return;

    const ch = oldState.channel;
    if (!ch) return;
    const nonBotCount = ch.members.filter((m) => !m.user.bot).size;
    if (nonBotCount === 0) {
      const cfg = await this.repo.getMusicConfig(oldState.guild.id).catch(() => null);
      this.scheduleIdleDisconnect(
        oldState.guild.id,
        oldState.channelId,
        slot,
        (cfg?.idleDisconnectSeconds ?? 120) * 1000,
      );
    } else {
      this.clearIdleTimer(oldState.channelId);
    }
  }

  // ---------------------------------------------------------------------------
  // Diva-Style Single-Channel Request Handler
  // ---------------------------------------------------------------------------

  private async sendTempNotice(channel: TextBasedChannel, content: string, ttlMs = 6000): Promise<void> {
    if (!('send' in channel) || typeof channel.send !== 'function') return;
    try {
      const msg = await channel.send({ content });
      setTimeout(() => {
        void msg.delete().catch(() => {});
      }, ttlMs);
    } catch {
      // Ignore missing SendMessages
    }
  }

  async handleRequestChannelMessage(message: Message): Promise<boolean> {
    if (!message.guild || !message.guildId) return false;
    if (message.author.bot || message.webhookId || message.system) return false;

    const cfg = await this.repo.getMusicConfig(message.guildId);
    if (!cfg.enabled || cfg.requestChannelId !== message.channelId) {
      return false;
    }

    const rawQuery = message.content.trim();
    if (cfg.deleteUserMessages) {
      await message.delete().catch(() => {});
    }

    if (!rawQuery) return true;

    if (!this.lavalinkConfigured) {
      await this.sendTempNotice(
        message.channel,
        '🎵 Music playback is currently inactive (Lavalink node not configured).',
      );
      return true;
    }

    const vc = message.member?.voice?.channel;
    if (!vc) {
      await this.sendTempNotice(
        message.channel,
        '🎧 Join a voice channel first, then type a song name or playlist link here!',
      );
      return true;
    }

    const alloc = allocateWorkerFromPool(this.workers, message.guildId, vc.id);
    if (alloc.status === 'ALL_WORKERS_BUSY') {
      const busyList = alloc.busyVoiceChannels.map((id) => `<#${id}>`).join(', ');
      await this.sendTempNotice(
        message.channel,
        `🚫 All music bots are currently busy in: ${busyList || 'other voice channels'}.`,
        8000,
      );
      return true;
    }

    const { worker } = alloc;
    if (!worker.kazagumo || !worker.lavalinkConnected) {
      worker.activeGuildId = null;
      worker.activeVoiceChannelId = null;
      await this.sendTempNotice(
        message.channel,
        '⚠️ Music node is reconnecting to Lavalink. Please try again in a few seconds.',
      );
      return true;
    }

    let player = worker.kazagumo.getPlayer(message.guildId);
    if (!player) {
      player = await worker.kazagumo.createPlayer({
        guildId: message.guildId,
        voiceId: vc.id,
        textId: message.channelId,
        deaf: true,
        volume: cfg.defaultVolume,
      });
    }

    const isUrl = /^https?:\/\//i.test(rawQuery);
    const searchQuery = isUrl ? rawQuery : `ytsearch:${rawQuery}`;
    const result = await worker.kazagumo.search(searchQuery, { requester: message.author });

    if (!result.tracks.length) {
      await this.sendTempNotice(message.channel, `❌ No tracks found for **${rawQuery.slice(0, 80)}**.`);
      return true;
    }

    const remainingCapacity = Math.max(0, cfg.maxQueueSize - player.queue.length);
    if (remainingCapacity === 0) {
      await this.sendTempNotice(
        message.channel,
        `⚠️ Queue for <#${vc.id}> is full (max ${cfg.maxQueueSize} tracks).`,
      );
      return true;
    }

    if (result.type === 'PLAYLIST') {
      const toAdd = result.tracks.slice(0, remainingCapacity);
      player.queue.add(toAdd);
      await this.sendTempNotice(
        message.channel,
        `📑 Queued **${toAdd.length}** track(s) from **${result.playlistName ?? 'Playlist'}** for <#${vc.id}>.`,
      );
    } else {
      const track = result.tracks[0]!;
      player.queue.add(track);
      if (player.playing || player.paused) {
        await this.sendTempNotice(
          message.channel,
          `➕ Queued **${track.title}** for <#${vc.id}>.`,
        );
      }
    }

    if (!player.playing && !player.paused) {
      await player.play();
    }

    await this.upsertPlayerCard(message.guildId, vc.id, worker, player);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Live Player Card & Interactive Controls
  // ---------------------------------------------------------------------------

  async upsertPlayerCard(
    guildId: string,
    vcId: string,
    slot: MusicWorkerSlot,
    player: KazagumoPlayer,
  ): Promise<void> {
    const prev = this.cardUpdateLocks.get(vcId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.performUpsertPlayerCard(guildId, vcId, slot, player));
    this.cardUpdateLocks.set(vcId, next);
    await next;
  }

  private async performUpsertPlayerCard(
    guildId: string,
    vcId: string,
    slot: MusicWorkerSlot,
    player: KazagumoPlayer,
  ): Promise<void> {
    const cfg = await this.repo.getMusicConfig(guildId).catch(() => null);
    if (!cfg?.requestChannelId || !this.primaryClient) return;

    const ch = (this.primaryClient.channels.cache.get(cfg.requestChannelId) ??
      (await this.primaryClient.channels.fetch(cfg.requestChannelId).catch(() => null))) as
      | (TextBasedChannel & { send: (data: unknown) => Promise<Message> })
      | null;
    if (!ch || !('send' in ch)) return;

    const guild = this.primaryClient.guilds.cache.get(guildId);
    const vcChannel =
      guild?.channels.cache.get(vcId) ??
      (guild ? await guild.channels.fetch(vcId).catch(() => null) : null);
    const voiceChannelName = vcChannel?.name ?? 'Voice Channel';

    const currentTrack = player.queue.current ? trackToSummary(player.queue.current) : null;
    const upNext = player.queue.map(trackToSummary);

    const payload = buildMusicPlayerCardPayload({
      voiceChannelId: vcId,
      voiceChannelName,
      workerBotUserId: slot.client.user?.id ?? null,
      currentTrack,
      upNext: upNext.slice(0, 3),
      queueLength: player.queue.length,
      paused: player.paused,
      loop: player.loop as LoopMode,
      volume: player.volume,
    });

    const existing = this.playerCardMessageIds.get(vcId);
    if (existing && existing.channelId === cfg.requestChannelId && 'messages' in ch) {
      try {
        const msg = await ch.messages.fetch(existing.messageId);
        await msg.edit(payload);
        return;
      } catch {
        // Message deleted; fall through to send new card
      }
    }

    const sent = await ch.send(payload).catch(() => null);
    if (sent) {
      this.playerCardMessageIds.set(vcId, { channelId: cfg.requestChannelId, messageId: sent.id });
    }
  }

  private async deletePlayerCard(vcId: string): Promise<void> {
    const existing = this.playerCardMessageIds.get(vcId);
    this.playerCardMessageIds.delete(vcId);
    if (!existing || !this.primaryClient) return;
    try {
      const ch = await this.primaryClient.channels.fetch(existing.channelId);
      if (ch && ch.type === ChannelType.GuildText) {
        const msg = await ch.messages.fetch(existing.messageId);
        await msg.delete().catch(() => {});
      }
    } catch {
      // Ignore if already deleted
    }
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    const [, action, vcId] = interaction.customId.split(':');
    if (!action || !vcId) return;

    const cfg = await this.repo.getMusicConfig(interaction.guildId);
    const member =
      interaction.guild.members.cache.get(interaction.user.id) ??
      (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));

    const inSameVc = member?.voice?.channelId === vcId;
    const hasDjRole = Boolean(cfg.djRoleId && member?.roles?.cache?.has(cfg.djRoleId));
    const isStaff = isAuthorizedStaff(interaction);

    if (!inSameVc && !hasDjRole && !isStaff) {
      await interaction.reply({
        content: `🎧 You must be inside <#${vcId}> (or hold the DJ/Staff role) to control this player.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const slot = this.workers.find(
      (w) => w.activeGuildId === interaction.guildId && w.activeVoiceChannelId === vcId,
    );
    const player = slot?.kazagumo?.getPlayer(interaction.guildId);

    if (!slot || !player) {
      await interaction.reply({
        content: 'No active music player was found for that voice channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'pause_resume') {
      player.pause(!player.paused);
      await interaction.deferUpdate();
      await this.upsertPlayerCard(interaction.guildId, vcId, slot, player);
      return;
    }

    if (action === 'skip') {
      player.skip();
      await interaction.deferUpdate();
      await this.upsertPlayerCard(interaction.guildId, vcId, slot, player);
      return;
    }

    if (action === 'stop') {
      await interaction.deferUpdate();
      await this.stopAndReleaseVoiceChannel(interaction.guildId, vcId, slot);
      return;
    }

    if (action === 'loop') {
      const next = nextLoopMode(player.loop as LoopMode);
      player.setLoop(next);
      await interaction.deferUpdate();
      await this.upsertPlayerCard(interaction.guildId, vcId, slot, player);
      return;
    }

    if (action === 'shuffle') {
      player.queue.shuffle();
      await interaction.deferUpdate();
      await this.upsertPlayerCard(interaction.guildId, vcId, slot, player);
      return;
    }

    if (action === 'vol_down' || action === 'vol_up') {
      const nextVol =
        action === 'vol_down'
          ? Math.max(10, player.volume - 10)
          : Math.min(150, player.volume + 10);
      await player.setVolume(nextVol);
      await interaction.deferUpdate();
      await this.upsertPlayerCard(interaction.guildId, vcId, slot, player);
      return;
    }

    if (action === 'queue') {
      const tracks = player.queue.slice(0, 15).map(trackToSummary);
      const list =
        tracks.length > 0
          ? tracks
              .map(
                (t, idx) =>
                  `\`${idx + 1}.\` **${t.title.slice(0, 60)}**  \`${formatDurationMs(t.lengthMs)}\``,
              )
              .join('\n')
          : '*The queue is currently empty.*';
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(`☰ Queue (${player.queue.length} tracks)`)
            .setColor(0x10b981)
            .setDescription(list),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Dashboard Telemetry
  // ---------------------------------------------------------------------------

  getPoolStatus(guildId: string): {
    lavalinkConfigured: boolean;
    connectedNodes: string[];
    workers: WorkerSlotStatus[];
    activePlayers: ActivePlayerSummary[];
  } {
    const guild = this.primaryClient?.guilds.cache.get(guildId);
    const connectedNodeSet = new Set<string>();

    const workers: WorkerSlotStatus[] = this.workers.map((w) => {
      for (const n of w.connectedNodes) connectedNodeSet.add(n);
      return {
        id: w.id,
        botUserId: w.client.user?.id ?? null,
        tag: w.client.user?.tag ?? (w.isPrimary ? 'Primary Bot' : w.id),
        isPrimary: w.isPrimary,
        ready: w.ready,
        lavalinkConnected: w.lavalinkConnected,
        connectedNode: w.connectedNode,
        connectedNodes: Array.from(w.connectedNodes),
        lastError: w.lastError,
        activeGuildId: w.activeGuildId,
        activeVoiceChannelId: w.activeVoiceChannelId,
      };
    });

    const activePlayers: ActivePlayerSummary[] = [];
    for (const w of this.workers) {
      if (w.activeGuildId !== guildId || !w.activeVoiceChannelId || !w.kazagumo) continue;
      const player = w.kazagumo.getPlayer(guildId);
      if (!player) continue;
      const vc = guild?.channels.cache.get(w.activeVoiceChannelId);
      activePlayers.push({
        guildId,
        voiceChannelId: w.activeVoiceChannelId,
        voiceChannelName: vc?.name ?? `VC ${w.activeVoiceChannelId.slice(-4)}`,
        workerBotUserId: w.client.user?.id ?? null,
        workerTag: w.client.user?.tag ?? w.id,
        paused: player.paused,
        loop: player.loop as LoopMode,
        volume: player.volume,
        currentTrack: player.queue.current ? trackToSummary(player.queue.current) : null,
        queueLength: player.queue.length,
        upNext: player.queue.slice(0, 5).map(trackToSummary),
      });
    }

    return {
      lavalinkConfigured: this.lavalinkConfigured,
      connectedNodes: Array.from(connectedNodeSet),
      workers,
      activePlayers,
    };
  }

  async reconnectLavalinkNodes(): Promise<{ nodesFound: number; nodeNames: string[] }> {
    const discovered = await discoverHealthyLavalinkNodes(this.lastConfig ?? undefined);
    if (discovered.length === 0) {
      return { nodesFound: 0, nodeNames: [] };
    }

    if (this.workers.length === 0 && this.primaryClient && this.lastConfig) {
      await this.initialize(this.primaryClient, this.lastConfig);
      return { nodesFound: discovered.length, nodeNames: discovered.map((n) => n.name) };
    }

    this.lavalinkConfigured = true;
    this.workers.forEach((w, idx) => {
      if (!w.kazagumo) return;
      for (const node of rotateNodesForWorker(discovered, idx)) {
        if (!w.kazagumo.shoukaku.nodes.has(node.name)) {
          w.kazagumo.shoukaku.addNode(node);
        }
      }
    });

    return {
      nodesFound: discovered.length,
      nodeNames: discovered.map((n) => n.name),
    };
  }

  async shutdown(): Promise<void> {
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer);
    }
    this.idleTimers.clear();

    for (const w of this.workers) {
      if (w.kazagumo) {
        for (const player of w.kazagumo.players.values()) {
          await player.destroy().catch(() => {});
        }
      }
      if (!w.isPrimary) {
        await w.client.destroy().catch(() => {});
      }
    }
  }
}
