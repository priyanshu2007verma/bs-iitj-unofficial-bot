import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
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

export const NODE_QUARANTINE_MS = 600_000;
export const WORKER_INIT_STAGGER_MS = 2_500;

const quarantinedNodes = new Map<string, number>();

export function quarantineLavalinkNode(
  identifier: string,
  durationMs = NODE_QUARANTINE_MS,
  now = Date.now(),
): void {
  const key = identifier.trim().toLowerCase();
  if (!key) return;
  quarantinedNodes.set(key, now + durationMs);
}

export function isLavalinkNodeQuarantined(
  identifier: string,
  now = Date.now(),
): boolean {
  const key = identifier.trim().toLowerCase();
  if (!key) return false;
  const expiresAt = quarantinedNodes.get(key);
  if (expiresAt === undefined) return false;
  if (now >= expiresAt) {
    quarantinedNodes.delete(key);
    return false;
  }
  return true;
}

export function clearQuarantinedLavalinkNodes(): void {
  quarantinedNodes.clear();
}

const QUARANTINE_REASON_REGEX =
  /proxy-close|connection-timeout|timeout|timed out|gateway|bad gateway|too many websocket connections|429/i;

export function shouldQuarantineLavalinkEvent(params: {
  code?: number;
  reason?: string;
  errorMessage?: string;
}): boolean {
  if (params.code === 4000) return true;
  const reason = params.reason ?? '';
  const errMsg = params.errorMessage ?? '';
  return QUARANTINE_REASON_REGEX.test(reason) || QUARANTINE_REASON_REGEX.test(errMsg);
}

export function rotateNodesForWorker<T>(nodes: T[], workerIndex: number): T[] {
  if (nodes.length <= 1) return [...nodes];
  const offset = ((workerIndex % nodes.length) + nodes.length) % nodes.length;
  return [...nodes.slice(offset), ...nodes.slice(0, offset)];
}

export function assignInitialNodesForWorker(
  nodes: LavalinkNodeConfig[],
  workerIndex: number,
  totalWorkers: number,
): LavalinkNodeConfig[] {
  const healthy = nodes.filter(
    (n) => !isLavalinkNodeQuarantined(n.name) && !isLavalinkNodeQuarantined(n.url),
  );
  if (healthy.length === 0) return [];
  if (totalWorkers > 1 && healthy.length >= totalWorkers) {
    const distinct = healthy[workerIndex % healthy.length]!;
    return [distinct];
  }
  return rotateNodesForWorker(healthy, workerIndex);
}

export interface WorkerDeckPersona {
  name: string;
  color: number;
}

export function getWorkerDeckPersona(workerId: string): WorkerDeckPersona {
  if (workerId === 'worker-1') {
    return { name: 'KAIRO', color: 0x00e5ff };
  }
  if (workerId === 'worker-2') {
    return { name: 'VESPER', color: 0xff2e93 };
  }
  return { name: workerId.toUpperCase(), color: 0x10b981 };
}

export interface ResolvedWorkerBanner {
  imageUrl: string | null;
  attachment: AttachmentBuilder | null;
}

export function resolveWorkerBanner(
  workerId: string,
  customBannersRaw?: string | string[],
): ResolvedWorkerBanner {
  const customList = Array.isArray(customBannersRaw)
    ? customBannersRaw
    : (customBannersRaw ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  const match = /^worker-(\d+)$/.exec(workerId);
  const workerIdx = match ? Number.parseInt(match[1]!, 10) - 1 : -1;
  const overrideUrl = workerIdx >= 0 ? customList[workerIdx] : undefined;

  if (overrideUrl && /^https?:\/\//i.test(overrideUrl)) {
    return { imageUrl: overrideUrl, attachment: null };
  }

  const fileName =
    workerId === 'worker-1'
      ? 'kairo-banner.png'
      : workerId === 'worker-2'
        ? 'vesper-banner.png'
        : null;

  if (fileName) {
    const filePath = path.join(process.cwd(), 'assets', 'banners', fileName);
    if (fsSync.existsSync(filePath)) {
      return {
        imageUrl: `attachment://${fileName}`,
        attachment: new AttachmentBuilder(filePath, { name: fileName }),
      };
    }
  }

  return { imageUrl: null, attachment: null };
}

export interface MusicPanelStoreEntry {
  channelId: string;
  panels: Record<string, string>;
}

export type MusicPanelStore = Record<string, MusicPanelStoreEntry>;

const DEFAULT_PANELS_FILE = path.join(process.cwd(), 'music_panels.json');

export async function loadMusicPanelStore(
  filePath = DEFAULT_PANELS_FILE,
): Promise<MusicPanelStore> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as MusicPanelStore;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveMusicPanelStore(
  store: MusicPanelStore,
  filePath = DEFAULT_PANELS_FILE,
): Promise<void> {
  try {
    await fs.writeFile(filePath, JSON.stringify(store, null, 2), 'utf8');
  } catch (err) {
    logger.warn('[MUSIC] Failed to persist music_panels.json', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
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
  LAVALINK_AUTO_DISCOVER?: boolean;
}): Promise<LavalinkNodeConfig[]> {
  const autoDiscover = primaryConfig?.LAVALINK_AUTO_DISCOVER !== false;
  const configured = (primaryConfig ? buildLavalinkNodeOptions(primaryConfig) : []).filter(
    (n) => !isLavalinkNodeQuarantined(n.name) && !isLavalinkNodeQuarantined(n.url),
  );
  const primaryNodes = configured.filter((n) => n.name === 'lavalink-primary');
  const fallbackNodes = configured.filter((n) => n.name !== 'lavalink-primary');

  if (!autoDiscover) {
    return configured;
  }

  const seenUrls = new Set<string>();
  const autoNodes: LavalinkNodeConfig[] = [];

  try {
    const dirRes = await fetch('https://lavalink-list-api.pages.dev/nodes.json', {
      signal: AbortSignal.timeout(3000),
    });
    if (dirRes.ok) {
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
          const autoName = `lavalink-auto-${host}`;
          if (
            seenUrls.has(url) ||
            isLavalinkNodeQuarantined(url) ||
            isLavalinkNodeQuarantined(autoName)
          ) {
            return null;
          }

          const protocol = secure ? 'https' : 'http';
          try {
            const probe = await fetch(`${protocol}://${url}/version`, {
              headers: { Authorization: auth },
              signal: AbortSignal.timeout(2500),
            });
            if (!probe.ok) return null;
            const versionText = (await probe.text()).trim();
            if (!versionText.startsWith('4')) return null;
            return { name: autoName, url, auth, secure };
          } catch {
            return null;
          }
        }),
      );

      for (const node of probeResults) {
        if (!node || seenUrls.has(node.url)) continue;
        seenUrls.add(node.url);
        autoNodes.push(node);
        if (autoNodes.length >= 4) break;
      }
    }
  } catch (err) {
    logger.warn('[MUSIC] Public Lavalink node discovery failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  if (autoNodes.length > 0) {
    const merged = [...autoNodes];
    for (const fb of fallbackNodes) {
      if (!seenUrls.has(fb.url)) {
        seenUrls.add(fb.url);
        merged.push(fb);
      }
    }
    return merged;
  }

  // Only use static lavalink-primary as last-resort fallback if auto-discovery returned zero healthy nodes
  return [...fallbackNodes, ...primaryNodes];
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

export function hasConnectedShoukakuNode(worker: MusicWorkerSlot): boolean {
  const nodesMap = worker.kazagumo?.shoukaku?.nodes;
  if (nodesMap && typeof nodesMap.values === 'function') {
    for (const node of nodesMap.values()) {
      const n = node as { state?: number; sessionId?: string | null };
      if (n.state === 1) {
        // Real Shoukaku nodes expose sessionId; reject stale/expired sessions lacking a sessionId
        if ('sessionId' in n && (!n.sessionId || typeof n.sessionId !== 'string')) {
          continue;
        }
        return true;
      }
    }
    return false;
  }
  return worker.lavalinkConnected;
}

export function isSessionNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();
  return lower.includes('session not found') || lower.includes('404');
}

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

  // 2. Pick first idle worker in this guild, preferring workers with a CONNECTED Shoukaku node,
  //    then dedicated companion bots before Primary Bot.
  const idleCandidates = workers
    .filter(
      (w) =>
        w.ready &&
        !w.activeVoiceChannelId &&
        Boolean(w.client.guilds?.cache?.has(guildId)),
    )
    .sort((a, b) => {
      const aConn = hasConnectedShoukakuNode(a) ? 0 : 1;
      const bConn = hasConnectedShoukakuNode(b) ? 0 : 1;
      if (aConn !== bConn) return aConn - bConn;
      return Number(a.isPrimary) - Number(b.isPrimary);
    });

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
  workerId?: string;
  voiceChannelId: string | null;
  voiceChannelName?: string;
  workerBotUserId: string | null;
  currentTrack: TrackSummary | null;
  upNext: TrackSummary[];
  queueLength: number;
  paused: boolean;
  loop: LoopMode;
  volume: number;
  banner?: ResolvedWorkerBanner | null;
}): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  files: AttachmentBuilder[];
} {
  const {
    workerId = 'worker-1',
    voiceChannelId,
    voiceChannelName = 'Voice Channel',
    workerBotUserId,
    currentTrack,
    upNext,
    queueLength,
    paused,
    loop,
    volume,
    banner,
  } = params;

  const persona = getWorkerDeckPersona(workerId);
  const loopLabel = loop === 'track' ? 'Track' : loop === 'queue' ? 'Queue' : 'Off';
  const streamer = workerBotUserId ? `<@${workerBotUserId}>` : persona.name;
  const channelLabel = voiceChannelId ? `<#${voiceChannelId}>` : 'Standby';
  const statusLine = `◉ ${channelLabel}  •  ◈ Streamer: ${streamer}  •  ↻ Loop: ${loopLabel}  •  ◉ Vol: ${volume}%`;

  const description = currentTrack
    ? `${currentTrack.author}  •  \`${formatDurationMs(
        currentTrack.lengthMs,
      )}\`  •  Requested by ${
        currentTrack.requesterId ? `<@${currentTrack.requesterId}>` : 'Unknown'
      }\n─────────────────────────────\n${statusLine}`
    : `Join any voice channel and type a song name or paste a YouTube / Spotify / SoundCloud link below.\n─────────────────────────────\n${statusLine}`;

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

  const headerText = currentTrack
    ? `${persona.name}  •  ${paused ? 'PAUSED' : 'NOW PLAYING'}  •  ${voiceChannelName}`
    : `${persona.name}  •  STANDBY`;

  const embed = new EmbedBuilder()
    .setAuthor({ name: headerText })
    .setColor(paused && currentTrack ? 0xf59e0b : persona.color)
    .setDescription(description)
    .addFields({ name: `☰ Up Next (${queueLength})`, value: upNextLines })
    .setFooter({ text: 'Type a song name or paste a YouTube / Spotify / SoundCloud link to queue' })
    .setTimestamp();

  let files: AttachmentBuilder[] = [];

  if (currentTrack) {
    embed.setTitle(`▸ ${currentTrack.title.slice(0, 250)}`);
    if (/^https?:\/\//i.test(currentTrack.uri)) {
      embed.setURL(currentTrack.uri);
    }
    if (currentTrack.thumbnail && /^https?:\/\//i.test(currentTrack.thumbnail)) {
      embed.setThumbnail(currentTrack.thumbnail);
    }
  } else {
    embed.setTitle('▸ Ready for Playback');
    if (banner?.imageUrl) {
      embed.setImage(banner.imageUrl);
      if (banner.attachment) {
        files = [banner.attachment];
      }
    }
  }

  const controlTarget = workerId || voiceChannelId || 'primary';

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`music:pause_resume:${controlTarget}`)
      .setLabel(paused ? '▸ Resume' : '❚❚ Pause')
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:skip:${controlTarget}`)
      .setLabel('▸▸ Skip')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:stop:${controlTarget}`)
      .setLabel('■ Stop')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`music:loop:${controlTarget}`)
      .setLabel(`↻ Loop: ${loopLabel}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:shuffle:${controlTarget}`)
      .setLabel('⇄ Shuffle')
      .setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`music:queue:${controlTarget}`)
      .setLabel(`☰ Queue (${queueLength})`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:vol_down:${controlTarget}`)
      .setLabel('− Vol')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:vol_up:${controlTarget}`)
      .setLabel('+ Vol')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row1, row2], files };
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
  private readonly panelMessageIds = new Map<string, { channelId: string; messageId: string }>();
  private readonly cardUpdateLocks = new Map<string, Promise<void>>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private readonly failoverInFlight = new Set<string>();
  private readonly nodeUrlByName = new Map<string, string>();
  private primaryClient: Client | null = null;
  private lastConfig: Config | null = null;
  private lavalinkConfigured = false;
  private usePrimaryBot = true;
  private workerBanners: string[] = [];
  private panelsFilePath = DEFAULT_PANELS_FILE;

  constructor(repo: MusicRepository = new MusicRepository()) {
    this.repo = repo;
  }

  isLavalinkConfigured(): boolean {
    return this.lavalinkConfigured;
  }

  setPanelsFilePath(filePath: string): void {
    this.panelsFilePath = filePath;
  }

  async initialize(primaryClient: Client, config: Config): Promise<void> {
    this.primaryClient = primaryClient;
    this.lastConfig = config;
    this.usePrimaryBot = config.MUSIC_USE_PRIMARY_BOT !== false;
    this.workerBanners = (config.MUSIC_WORKER_BANNERS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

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

    let nodeRotationIndex = 0;
    const totalWorkers = (this.usePrimaryBot ? 1 : 0) + extraTokens.length;

    if (this.usePrimaryBot) {
      const primarySlot = this.createWorkerSlot(
        'primary',
        primaryClient,
        true,
        assignInitialNodesForWorker(nodeOpts, nodeRotationIndex++, totalWorkers),
      );
      primarySlot.ready = primaryClient.isReady();
      this.workers.push(primarySlot);
    } else {
      logger.info(
        '[MUSIC] MUSIC_USE_PRIMARY_BOT=false; Primary Bot will not open a Lavalink socket or post UI.',
        { dedicatedWorkers: extraTokens.length },
      );
    }

    for (let i = 0; i < extraTokens.length; i++) {
      if (i > 0 || this.usePrimaryBot) {
        await new Promise((r) => setTimeout(r, WORKER_INIT_STAGGER_MS));
      }

      const token = extraTokens[i]!;
      const workerClient = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });
      const slot = this.createWorkerSlot(
        `worker-${i + 1}`,
        workerClient,
        false,
        assignInitialNodesForWorker(nodeOpts, nodeRotationIndex++, totalWorkers),
      );
      this.workers.push(slot);

      workerClient.on(Events.InteractionCreate, async (interaction) => {
        if (interaction.isButton() && interaction.customId.startsWith('music:')) {
          await this.handleButtonInteraction(interaction).catch((err) => {
            logger.warn('[MUSIC] Companion worker button error', {
              workerId: slot.id,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      });

      const readyPromise = new Promise<void>((resolve) => {
        workerClient.once('ready', () => {
          slot.ready = true;
          logger.info(`[MUSIC] Companion voice worker logged in as ${workerClient.user?.tag}`, {
            workerId: slot.id,
          });
          resolve();
        });
      });

      await workerClient
        .login(token)
        .then(() => Promise.race([readyPromise, new Promise((r) => setTimeout(r, 8000))]))
        .catch((err) => {
          logger.error(`[MUSIC] Failed to login companion voice worker ${slot.id}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }

    if (config.DISCORD_DEVELOPMENT_GUILD_ID) {
      await this.ensurePermanentPanels(config.DISCORD_DEVELOPMENT_GUILD_ID).catch((err) => {
        logger.warn('[MUSIC] Failed to initialize permanent dual panels on startup', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  private createWorkerSlot(
    id: string,
    client: Client,
    isPrimary: boolean,
    nodes: LavalinkNodeConfig[],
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
        reconnectTries: 2,
        reconnectInterval: 15_000,
        restTimeout: 15_000,
      },
    );

    for (const n of nodes) {
      this.nodeUrlByName.set(n.name, n.url);
    }

    const handleQuarantineAndFailover = (
      name: string,
      details: { code?: number; reason?: string; errorMessage?: string },
    ) => {
      if (!shouldQuarantineLavalinkEvent(details)) return;
      if (this.failoverInFlight.has(slot.id) || isLavalinkNodeQuarantined(name)) {
        return;
      }

      quarantineLavalinkNode(name);
      const nodeUrl = this.nodeUrlByName.get(name);
      if (nodeUrl) quarantineLavalinkNode(nodeUrl);

      logger.warn(`[MUSIC] Quarantined Lavalink node ${name} for 10m`, {
        workerId: id,
        code: details.code,
        reason: details.reason,
        error: details.errorMessage,
      });

      void this.failoverWorkerNode(slot, name);
    };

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

    const clearNodeSession = (name: string) => {
      const nodeObj = kazagumo.shoukaku.nodes?.get(name) as
        | { sessionId?: string | null }
        | undefined;
      if (nodeObj && 'sessionId' in nodeObj) {
        nodeObj.sessionId = null;
      }
    };

    kazagumo.shoukaku.on('close', (name, code, reason) => {
      clearNodeSession(name);
      slot.connectedNodes.delete(name);
      slot.connectedNode = Array.from(slot.connectedNodes)[0] ?? null;
      slot.lavalinkConnected = slot.connectedNodes.size > 0;
      if (!slot.lavalinkConnected) {
        slot.lastError = `Closed (${code}): ${reason || 'disconnected'}`;
      }
      logger.warn(`[MUSIC] Lavalink node closed for ${id}`, { node: name, code, reason });
      handleQuarantineAndFailover(name, { code, reason });
    });

    kazagumo.shoukaku.on('disconnect', (name, count) => {
      clearNodeSession(name);
      slot.connectedNodes.delete(name);
      slot.connectedNode = Array.from(slot.connectedNodes)[0] ?? null;
      slot.lavalinkConnected = slot.connectedNodes.size > 0;
      if (!slot.lavalinkConnected) {
        slot.lastError ??= `Disconnected from ${name} (${count} player(s))`;
        handleQuarantineAndFailover(name, { reason: slot.lastError });
      }
    });

    kazagumo.shoukaku.on('error', (name, error) => {
      if (isSessionNotFoundError(error)) {
        clearNodeSession(name);
        slot.connectedNodes.delete(name);
        slot.connectedNode = Array.from(slot.connectedNodes)[0] ?? null;
        slot.lavalinkConnected = slot.connectedNodes.size > 0;
      }
      slot.lastError = `${name}: ${error.message}`;
      logger.error(`[MUSIC] Lavalink error on ${id}`, {
        node: name,
        error: error.message,
      });
      handleQuarantineAndFailover(name, { errorMessage: error.message });
    });

    kazagumo.on('playerStart', async (player) => {
      if (player.voiceId) {
        this.clearIdleTimer(player.voiceId);
      }
      await this.upsertPlayerCard(player.guildId, player.voiceId, slot, player);
    });

    kazagumo.on('playerEnd', async (player) => {
      if (!player.queue.current && player.queue.length === 0) {
        await this.upsertPlayerCard(player.guildId, player.voiceId, slot, null);
      }
    });

    kazagumo.on('playerEmpty', async (player) => {
      await this.upsertPlayerCard(player.guildId, player.voiceId, slot, null);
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
      }
      if (slot.activeGuildId === player.guildId) {
        slot.activeGuildId = null;
        slot.activeVoiceChannelId = null;
      }
      await this.upsertPlayerCard(player.guildId, null, slot, null);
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

    if (slot) {
      if (slot.kazagumo) {
        const player = slot.kazagumo.getPlayer(guildId);
        if (player) {
          await player.destroy().catch(() => {});
        }
      }
      slot.activeGuildId = null;
      slot.activeVoiceChannelId = null;
      await this.upsertPlayerCard(guildId, null, slot, null);
    }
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
  // Permanent Dual Panels Initialization (KAIRO & VESPER)
  // ---------------------------------------------------------------------------

  async ensurePermanentPanels(guildId: string): Promise<void> {
    const cfg = await this.repo.getMusicConfig(guildId, true).catch(() => null);
    if (!cfg?.requestChannelId) return;

    const store = await loadMusicPanelStore(this.panelsFilePath);
    const entry: MusicPanelStoreEntry = store[guildId] ?? {
      channelId: cfg.requestChannelId,
      panels: {},
    };

    if (entry.channelId !== cfg.requestChannelId) {
      entry.channelId = cfg.requestChannelId;
      entry.panels = {};
    }

    for (const slot of this.workers) {
      if (!this.usePrimaryBot && slot.isPrimary) continue;
      if (!slot.ready) continue;

      const persona = getWorkerDeckPersona(slot.id);
      const ch = (slot.client.channels.cache.get(cfg.requestChannelId) ??
        (await slot.client.channels.fetch(cfg.requestChannelId).catch(() => null))) as
        | (TextBasedChannel & {
            send: (data: unknown) => Promise<Message>;
            messages?: {
              fetch: (idOrOpts: unknown) => Promise<Message | Map<string, Message>>;
            };
          })
        | null;

      if (!ch || !('send' in ch)) continue;

      const idlePayload = buildMusicPlayerCardPayload({
        workerId: slot.id,
        voiceChannelId: null,
        workerBotUserId: slot.client.user?.id ?? null,
        currentTrack: null,
        upNext: [],
        queueLength: 0,
        paused: false,
        loop: 'none',
        volume: cfg.defaultVolume,
        banner: resolveWorkerBanner(slot.id, this.workerBanners),
      });

      const savedId = entry.panels[slot.id];
      let resolvedMsg: Message | null = null;

      if (savedId && ch.messages) {
        resolvedMsg = (await ch.messages.fetch(savedId).catch(() => null)) as Message | null;
      }

      if (!resolvedMsg && ch.messages) {
        const recent = (await ch.messages.fetch({ limit: 25 }).catch(() => null)) as
          | Map<string, Message>
          | null;
        if (recent) {
          for (const msg of recent.values()) {
            const authorName = msg.embeds?.[0]?.author?.name ?? '';
            if (
              msg.author?.id === slot.client.user?.id &&
              authorName.startsWith(persona.name)
            ) {
              resolvedMsg = msg;
              break;
            }
          }
        }
      }

      if (resolvedMsg) {
        await resolvedMsg.edit(idlePayload).catch(() => {});
        entry.panels[slot.id] = resolvedMsg.id;
        this.panelMessageIds.set(`${guildId}:${slot.id}`, {
          channelId: cfg.requestChannelId,
          messageId: resolvedMsg.id,
        });
      } else {
        const sent = await ch.send(idlePayload).catch(() => null);
        if (sent) {
          entry.panels[slot.id] = sent.id;
          this.panelMessageIds.set(`${guildId}:${slot.id}`, {
            channelId: cfg.requestChannelId,
            messageId: sent.id,
          });
        }
      }
    }

    store[guildId] = entry;
    await saveMusicPanelStore(store, this.panelsFilePath);
  }

  // ---------------------------------------------------------------------------
  // Diva-Style Single-Channel Request Handler
  // ---------------------------------------------------------------------------

  private async sendTempNotice(channel: TextBasedChannel, content: string, ttlMs = 6000): Promise<void> {
    if (!this.usePrimaryBot) return;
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
        '▸ Music playback is currently inactive (Lavalink node not configured).',
      );
      return true;
    }

    const vc = message.member?.voice?.channel;
    if (!vc) {
      await this.sendTempNotice(
        message.channel,
        '◉ Join a voice channel first, then type a song name or playlist link here.',
      );
      return true;
    }

    const alloc = allocateWorkerFromPool(this.workers, message.guildId, vc.id);
    if (alloc.status === 'ALL_WORKERS_BUSY') {
      const busyList = alloc.busyVoiceChannels.map((id) => `<#${id}>`).join(', ');
      await this.sendTempNotice(
        message.channel,
        `■ All music workers are currently busy in: ${busyList || 'other voice channels'}.`,
        8000,
      );
      return true;
    }

    const { worker } = alloc;
    if (!worker.kazagumo) {
      worker.activeGuildId = null;
      worker.activeVoiceChannelId = null;
      await this.sendTempNotice(
        message.channel,
        '↻ Music node is initializing. Please try again in a few seconds.',
      );
      return true;
    }

    if (!hasConnectedShoukakuNode(worker)) {
      await this.failoverWorkerNode(worker, worker.connectedNode ?? 'lavalink-primary');
      if (!hasConnectedShoukakuNode(worker)) {
        worker.activeGuildId = null;
        worker.activeVoiceChannelId = null;
        await this.sendTempNotice(
          message.channel,
          '↻ Music node is reconnecting to Lavalink. Please try again in a few seconds.',
        );
        return true;
      }
    }

    let player = worker.kazagumo.getPlayer(message.guildId);
    if (!player) {
      const createOpts = {
        guildId: message.guildId,
        voiceId: vc.id,
        textId: message.channelId,
        deaf: true,
        volume: cfg.defaultVolume,
      };
      try {
        player = await worker.kazagumo.createPlayer(createOpts);
      } catch (err) {
        const failedNodeName = worker.connectedNode ?? 'lavalink-primary';
        const failedNodeHost = this.nodeUrlByName.get(failedNodeName) ?? null;
        logger.warn('[MUSIC] Failed to create player', {
          workerId: worker.id,
          guildId: message.guildId,
          nodeName: failedNodeName,
          nodeHost: failedNodeHost,
          error: err instanceof Error ? err.message : String(err),
        });

        // Clean up any dangling Discord voice connection for this guildId
        try {
          if (typeof worker.kazagumo.destroyPlayer === 'function') {
            await Promise.resolve(worker.kazagumo.destroyPlayer(message.guildId)).catch(() => {});
          }
          if (typeof worker.kazagumo.shoukaku.leaveVoiceChannel === 'function') {
            worker.kazagumo.shoukaku.leaveVoiceChannel(message.guildId);
          }
        } catch {
          // ignore cleanup errors
        }

        if (isSessionNotFoundError(err)) {
          quarantineLavalinkNode(failedNodeName);
          if (failedNodeHost) quarantineLavalinkNode(failedNodeHost);
          worker.connectedNodes.delete(failedNodeName);
          worker.connectedNode = Array.from(worker.connectedNodes)[0] ?? null;
          worker.lavalinkConnected = worker.connectedNodes.size > 0;

          const nextNode = await this.failoverWorkerNode(worker, failedNodeName);
          if (nextNode) {
            try {
              player = await worker.kazagumo.createPlayer(createOpts);
            } catch (retryErr) {
              logger.warn('[MUSIC] Retry createPlayer after failover failed', {
                workerId: worker.id,
                guildId: message.guildId,
                nodeName: nextNode.name,
                nodeHost: nextNode.url,
                error: retryErr instanceof Error ? retryErr.message : String(retryErr),
              });
            }
          }
        }

        if (!player) {
          worker.activeGuildId = null;
          worker.activeVoiceChannelId = null;
          await this.sendTempNotice(
            message.channel,
            '↻ Lavalink session expired or unavailable. Switching nodes — please try again in a few seconds.',
          );
          return true;
        }
      }
    }

    const isUrl = /^https?:\/\//i.test(rawQuery);
    const searchQuery = isUrl ? rawQuery : `ytsearch:${rawQuery}`;
    const result = await worker.kazagumo.search(searchQuery, { requester: message.author });

    if (!result.tracks.length) {
      await this.sendTempNotice(message.channel, `✕ No tracks found for **${rawQuery.slice(0, 80)}**.`);
      return true;
    }

    const remainingCapacity = Math.max(0, cfg.maxQueueSize - player.queue.length);
    if (remainingCapacity === 0) {
      await this.sendTempNotice(
        message.channel,
        `■ Queue for <#${vc.id}> is full (max ${cfg.maxQueueSize} tracks).`,
      );
      return true;
    }

    if (result.type === 'PLAYLIST') {
      const toAdd = result.tracks.slice(0, remainingCapacity);
      player.queue.add(toAdd);
    } else {
      const track = result.tracks[0]!;
      player.queue.add(track);
    }

    if (!player.playing && !player.paused) {
      await player.play();
    }

    await this.upsertPlayerCard(message.guildId, vc.id, worker, player);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Live Dual-Panel In-Place Updates
  // ---------------------------------------------------------------------------

  async upsertPlayerCard(
    guildId: string,
    vcId: string | null,
    slot: MusicWorkerSlot,
    player: KazagumoPlayer | null,
  ): Promise<void> {
    const lockKey = `${guildId}:${slot.id}`;
    const prev = this.cardUpdateLocks.get(lockKey) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.performUpsertPlayerCard(guildId, vcId, slot, player));
    this.cardUpdateLocks.set(lockKey, next);
    await next;
  }

  private async performUpsertPlayerCard(
    guildId: string,
    vcId: string | null,
    slot: MusicWorkerSlot,
    player: KazagumoPlayer | null,
  ): Promise<void> {
    if (!this.usePrimaryBot && slot.isPrimary) return;

    const cfg = await this.repo.getMusicConfig(guildId).catch(() => null);
    if (!cfg?.requestChannelId) return;

    const ownerClient = slot.client;
    const ch = (ownerClient.channels.cache.get(cfg.requestChannelId) ??
      (await ownerClient.channels.fetch(cfg.requestChannelId).catch(() => null))) as
      | (TextBasedChannel & { send: (data: unknown) => Promise<Message> })
      | null;
    if (!ch || !('send' in ch)) return;

    let voiceChannelName = 'Voice Channel';
    if (vcId) {
      const guild = ownerClient.guilds.cache.get(guildId);
      const vcChannel =
        guild?.channels.cache.get(vcId) ??
        (guild ? await guild.channels.fetch(vcId).catch(() => null) : null);
      voiceChannelName = vcChannel?.name ?? 'Voice Channel';
    }

    const currentTrack = player?.queue.current ? trackToSummary(player.queue.current) : null;
    const upNext = player ? player.queue.map(trackToSummary) : [];

    const payload = buildMusicPlayerCardPayload({
      workerId: slot.id,
      voiceChannelId: vcId,
      voiceChannelName,
      workerBotUserId: slot.client.user?.id ?? null,
      currentTrack,
      upNext: upNext.slice(0, 3),
      queueLength: player?.queue.length ?? 0,
      paused: player?.paused ?? false,
      loop: (player?.loop as LoopMode) ?? 'none',
      volume: player?.volume ?? cfg.defaultVolume,
      banner: resolveWorkerBanner(slot.id, this.workerBanners),
    });

    const panelKey = `${guildId}:${slot.id}`;
    let existing = this.panelMessageIds.get(panelKey);

    if (!existing) {
      const store = await loadMusicPanelStore(this.panelsFilePath);
      const savedId = store[guildId]?.panels?.[slot.id];
      if (savedId && store[guildId]?.channelId === cfg.requestChannelId) {
        existing = { channelId: cfg.requestChannelId, messageId: savedId };
        this.panelMessageIds.set(panelKey, existing);
      }
    }

    if (existing && existing.channelId === cfg.requestChannelId && 'messages' in ch) {
      try {
        const msg = await ch.messages.fetch(existing.messageId);
        await msg.edit(payload);
        return;
      } catch {
        // Message deleted; fall through to re-post once and save ID
      }
    }

    const sent = await ch.send(payload).catch(() => null);
    if (sent) {
      this.panelMessageIds.set(panelKey, { channelId: cfg.requestChannelId, messageId: sent.id });
      const store = await loadMusicPanelStore(this.panelsFilePath);
      const entry: MusicPanelStoreEntry = store[guildId] ?? {
        channelId: cfg.requestChannelId,
        panels: {},
      };
      entry.channelId = cfg.requestChannelId;
      entry.panels[slot.id] = sent.id;
      store[guildId] = entry;
      await saveMusicPanelStore(store, this.panelsFilePath);
    }
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    const [, action, targetId] = interaction.customId.split(':');
    if (!action || !targetId) return;

    const slot = this.workers.find(
      (w) =>
        w.id === targetId ||
        (w.activeGuildId === interaction.guildId && w.activeVoiceChannelId === targetId),
    );

    if (!slot) {
      await interaction.reply({
        content: '■ Music worker not found.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const vcId = slot.activeVoiceChannelId;
    const player = vcId ? slot.kazagumo?.getPlayer(interaction.guildId) : undefined;

    if (!vcId || !player) {
      const persona = getWorkerDeckPersona(slot.id);
      await interaction.reply({
        content: `◈ ${persona.name} is currently on standby. Join a voice channel and type a song name to start.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const cfg = await this.repo.getMusicConfig(interaction.guildId);
    const member =
      interaction.guild.members.cache.get(interaction.user.id) ??
      (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));

    const inSameVc = member?.voice?.channelId === vcId;
    const hasDjRole = Boolean(cfg.djRoleId && member?.roles?.cache?.has(cfg.djRoleId));
    const isStaff = isAuthorizedStaff(interaction);

    if (!inSameVc && !hasDjRole && !isStaff) {
      await interaction.reply({
        content: `◉ You must be inside <#${vcId}> (or hold the DJ/Staff role) to control this player.`,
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
            .setColor(getWorkerDeckPersona(slot.id).color)
            .setDescription(list),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Dashboard Telemetry & Reconnect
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

  async failoverWorkerNode(slot: MusicWorkerSlot, failedNodeName: string): Promise<LavalinkNodeConfig | null> {
    if (!slot.kazagumo || this.failoverInFlight.has(slot.id)) {
      return null;
    }

    this.failoverInFlight.add(slot.id);
    try {
      const discovered = await discoverHealthyLavalinkNodes(this.lastConfig ?? undefined);
      const usedNodeNames = new Set<string>();
      for (const w of this.workers) {
        for (const n of w.connectedNodes) usedNodeNames.add(n);
      }

      const candidates = discovered.filter(
        (n) =>
          n.name !== failedNodeName &&
          !isLavalinkNodeQuarantined(n.name) &&
          !isLavalinkNodeQuarantined(n.url),
      );
      let nextNode =
        candidates.find((n) => !usedNodeNames.has(n.name)) ?? candidates[0] ?? null;

      // Ensure shoukaku.nodes is never left empty: fall back to configured static nodes if discovery yielded nothing
      if (!nextNode && this.lastConfig) {
        const staticFallbacks = buildLavalinkNodeOptions(this.lastConfig);
        nextNode =
          staticFallbacks.find((n) => n.name !== failedNodeName) ?? staticFallbacks[0] ?? null;
      }

      if (nextNode && !slot.kazagumo.shoukaku.nodes.has(nextNode.name)) {
        this.nodeUrlByName.set(nextNode.name, nextNode.url);
        slot.kazagumo.shoukaku.addNode(nextNode);
        logger.info(`[MUSIC] Failed over ${slot.id} to alternate Lavalink node`, {
          previousNode: failedNodeName,
          nextNode: nextNode.name,
        });
      }

      // Only remove the failing node after another node exists in Shoukaku so nodes.size is never 0
      if (
        failedNodeName &&
        slot.kazagumo.shoukaku.nodes.has(failedNodeName) &&
        slot.kazagumo.shoukaku.nodes.size > 1
      ) {
        try {
          if (typeof slot.kazagumo.shoukaku.removeNode === 'function') {
            slot.kazagumo.shoukaku.removeNode(
              failedNodeName,
              'Quarantined due to 4000/429 rate-limit',
            );
          }
        } catch {
          // ignore if already removed
        }
      }

      if (!nextNode) {
        slot.lastError = `No healthy unquarantined Lavalink nodes available after ${failedNodeName} failed`;
      }
      return nextNode;
    } finally {
      this.failoverInFlight.delete(slot.id);
    }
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
      for (const node of assignInitialNodesForWorker(discovered, idx, this.workers.length)) {
        if (!w.kazagumo.shoukaku.nodes.has(node.name)) {
          this.nodeUrlByName.set(node.name, node.url);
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
