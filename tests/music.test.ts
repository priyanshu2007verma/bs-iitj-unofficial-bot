import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Collection } from 'discord.js';
import {
  allocateWorkerFromPool,
  assignInitialNodesForWorker,
  buildLavalinkNodeOptions,
  buildMusicPlayerCardPayload,
  clearQuarantinedLavalinkNodes,
  discoverHealthyLavalinkNodes,
  getWorkerDeckPersona,
  hasConnectedShoukakuNode,
  isLavalinkNodeQuarantined,
  MusicRepository,
  MusicService,
  nextLoopMode,
  NODE_QUARANTINE_MS,
  quarantineLavalinkNode,
  resolveWorkerBanner,
  rotateNodesForWorker,
  shouldQuarantineLavalinkEvent,
  type MusicWorkerSlot,
} from '../src/music/index.js';

function makeFakeWorker(opts: {
  id: string;
  isPrimary: boolean;
  guildId: string;
  ready?: boolean;
}): MusicWorkerSlot {
  return {
    id: opts.id,
    isPrimary: opts.isPrimary,
    ready: opts.ready ?? true,
    lavalinkConnected: true,
    connectedNode: 'lavalink-primary',
    connectedNodes: new Set(['lavalink-primary']),
    lastError: null,
    kazagumo: null,
    activeGuildId: null,
    activeVoiceChannelId: null,
    client: {
      guilds: {
        cache: new Collection([[opts.guildId, {}]]),
      },
    } as never,
  };
}

describe('Diva-Style Single-Channel Music System', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('allocates dedicated companion workers across 2+ simultaneous VCs before primary bot', () => {
    const guildId = '100000000000000001';
    const workers: MusicWorkerSlot[] = [
      makeFakeWorker({ id: 'primary', isPrimary: true, guildId }),
      makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId }),
    ];

    // VC 1 gets dedicated worker-1 first
    const alloc1 = allocateWorkerFromPool(workers, guildId, 'vc-1');
    expect(alloc1.status).toBe('ok');
    if (alloc1.status === 'ok') expect(alloc1.worker.id).toBe('worker-1');

    // VC 2 simultaneously gets primary
    const alloc2 = allocateWorkerFromPool(workers, guildId, 'vc-2');
    expect(alloc2.status).toBe('ok');
    if (alloc2.status === 'ok') expect(alloc2.worker.id).toBe('primary');

    // Follow-up request in VC 1 reuses worker-1
    const followUp = allocateWorkerFromPool(workers, guildId, 'vc-1');
    expect(followUp.status).toBe('ok');
    if (followUp.status === 'ok') expect(followUp.worker.id).toBe('worker-1');

    // VC 3 gets ALL_WORKERS_BUSY listing vc-2 and vc-1
    const alloc3 = allocateWorkerFromPool(workers, guildId, 'vc-3');
    expect(alloc3.status).toBe('ALL_WORKERS_BUSY');
    if (alloc3.status === 'ALL_WORKERS_BUSY') {
      expect(alloc3.busyVoiceChannels).toContain('vc-1');
      expect(alloc3.busyVoiceChannels).toContain('vc-2');
    }
  });

  it('rejects #music-requests messages when user is not in a voice channel and deletes raw message', async () => {
    const deleteUserMsg = vi.fn().mockResolvedValue(undefined);
    const deleteNotice = vi.fn().mockResolvedValue(undefined);
    const sendNotice = vi.fn().mockResolvedValue({ delete: deleteNotice });

    const fakeRepo = {
      getMusicConfig: vi.fn().mockResolvedValue({
        guildId: '100000000000000001',
        enabled: true,
        requestChannelId: '500000000000000001',
        djRoleId: null,
        defaultVolume: 80,
        maxQueueSize: 100,
        idleDisconnectSeconds: 120,
        deleteUserMessages: true,
        updatedBy: null,
        updatedAt: new Date(),
      }),
    } as unknown as MusicRepository;

    const service = new MusicService(fakeRepo);
    (service as unknown as { lavalinkConfigured: boolean }).lavalinkConfigured = true;

    const handled = await service.handleRequestChannelMessage({
      guild: { id: '100000000000000001' },
      guildId: '100000000000000001',
      channelId: '500000000000000001',
      content: 'lofi beats',
      author: { id: '200000000000000001', bot: false },
      webhookId: null,
      system: false,
      member: { voice: { channel: null } },
      channel: { send: sendNotice },
      delete: deleteUserMsg,
    } as never);

    expect(handled).toBe(true);
    expect(deleteUserMsg).toHaveBeenCalledTimes(1);
    expect(sendNotice).toHaveBeenCalledWith({
      content: expect.stringContaining('Join a voice channel first'),
    });
  });

  it('ignores messages outside the configured #music-requests channel', async () => {
    const fakeRepo = {
      getMusicConfig: vi.fn().mockResolvedValue({
        guildId: '100000000000000001',
        enabled: true,
        requestChannelId: '500000000000000001',
        djRoleId: null,
        defaultVolume: 80,
        maxQueueSize: 100,
        idleDisconnectSeconds: 120,
        deleteUserMessages: true,
        updatedBy: null,
        updatedAt: new Date(),
      }),
    } as unknown as MusicRepository;

    const service = new MusicService(fakeRepo);
    const handled = await service.handleRequestChannelMessage({
      guild: { id: '100000000000000001' },
      guildId: '100000000000000001',
      channelId: '999999999999999999',
      content: 'hello',
      author: { id: '200000000000000001', bot: false },
      webhookId: null,
      system: false,
    } as never);

    expect(handled).toBe(false);
  });

  it('cycles loop modes and builds player card embeds with VC controls', () => {
    expect(nextLoopMode('none')).toBe('track');
    expect(nextLoopMode('track')).toBe('queue');
    expect(nextLoopMode('queue')).toBe('none');

    const card = buildMusicPlayerCardPayload({
      workerId: 'worker-1',
      voiceChannelId: '700000000000000001',
      voiceChannelName: 'Study Lounge',
      workerBotUserId: '800000000000000001',
      currentTrack: {
        title: 'Namo Namo',
        author: 'Amit Trivedi',
        uri: 'https://youtube.com/watch?v=123',
        lengthMs: 320_000,
        requesterId: '200000000000000001',
        thumbnail: 'https://i.ytimg.com/vi/123/hqdefault.jpg',
      },
      upNext: [],
      queueLength: 0,
      paused: false,
      loop: 'queue',
      volume: 85,
    });

    expect(card.embeds).toHaveLength(1);
    expect(card.components).toHaveLength(2);
    expect(card.embeds[0]?.data.author?.name).toBe('KAIRO  •  NOW PLAYING  •  Study Lounge');
    expect(card.embeds[0]?.data.color).toBe(0x00e5ff);
    expect(card.embeds[0]?.data.title).toBe('▸ Namo Namo');
    expect(card.embeds[0]?.data.thumbnail?.url).toBe('https://i.ytimg.com/vi/123/hqdefault.jpg');
    expect(card.embeds[0]?.data.description).toContain('<#700000000000000001>');
    const row1 = card.components[0]!.toJSON();
    const row2 = card.components[1]!.toJSON();
    expect(row1.components.map((c) => c.label)).toEqual([
      '❚❚ Pause',
      '▸▸ Skip',
      '■ Stop',
      '↻ Loop: Queue',
      '⇄ Shuffle',
    ]);
    expect(row2.components.map((c) => c.label)).toEqual(['☰ Queue (0)', '− Vol', '+ Vol']);
  });

  it('creates two permanent panels (Kairo & Vesper) and updates them in-place', async () => {
    const tmpFile = path.join(os.tmpdir(), `music_panels_test_${Date.now()}.json`);
    const kairoEdit = vi.fn().mockResolvedValue(undefined);
    const vesperEdit = vi.fn().mockResolvedValue(undefined);
    const kairoSend = vi.fn().mockResolvedValue({ id: 'msg-kairo-1' });
    const vesperSend = vi.fn().mockResolvedValue({ id: 'msg-vesper-1' });

    const kairoChannel = {
      id: '500000000000000001',
      send: kairoSend,
      messages: {
        fetch: vi.fn().mockImplementation(async (arg: unknown) => {
          if (arg === 'msg-kairo-1') return { id: 'msg-kairo-1', edit: kairoEdit };
          return new Collection();
        }),
      },
    };
    const vesperChannel = {
      id: '500000000000000001',
      send: vesperSend,
      messages: {
        fetch: vi.fn().mockImplementation(async (arg: unknown) => {
          if (arg === 'msg-vesper-1') return { id: 'msg-vesper-1', edit: vesperEdit };
          return new Collection();
        }),
      },
    };

    const fakeRepo = {
      getMusicConfig: vi.fn().mockResolvedValue({
        requestChannelId: '500000000000000001',
        defaultVolume: 80,
      }),
    } as unknown as MusicRepository;

    const service = new MusicService(fakeRepo);
    service.setPanelsFilePath(tmpFile);
    (service as unknown as { usePrimaryBot: boolean }).usePrimaryBot = false;

    const kairoWorker = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId: '100000000000000001' });
    (kairoWorker.client as unknown as { user: unknown; channels: unknown }).user = { id: 'kairo-bot-id' };
    (kairoWorker.client as unknown as { channels: unknown }).channels = {
      cache: new Collection([['500000000000000001', kairoChannel]]),
    };
    (kairoWorker.client.guilds.cache.get('100000000000000001') as unknown as { channels: unknown }).channels = {
      cache: new Collection([['700000000000000001', { name: 'Chill VC' }]]),
    };

    const vesperWorker = makeFakeWorker({ id: 'worker-2', isPrimary: false, guildId: '100000000000000001' });
    (vesperWorker.client as unknown as { user: unknown; channels: unknown }).user = { id: 'vesper-bot-id' };
    (vesperWorker.client as unknown as { channels: unknown }).channels = {
      cache: new Collection([['500000000000000001', vesperChannel]]),
    };

    (service as unknown as { workers: MusicWorkerSlot[] }).workers = [kairoWorker, vesperWorker];

    await service.ensurePermanentPanels('100000000000000001');
    expect(kairoSend).toHaveBeenCalledTimes(1);
    expect(vesperSend).toHaveBeenCalledTimes(1);
    expect(getWorkerDeckPersona('worker-1')).toEqual({ name: 'KAIRO', color: 0x00e5ff });
    expect(getWorkerDeckPersona('worker-2')).toEqual({ name: 'VESPER', color: 0xff2e93 });

    const fakePlayer = {
      paused: false,
      loop: 'none',
      volume: 80,
      queue: {
        current: { title: 'Song A', author: 'Artist', uri: 'https://yt.be/a', length: 120_000 },
        length: 0,
        map: () => [],
      },
    } as never;

    // Concurrent updates on worker-1 edit msg-kairo-1 in-place without sending a new message
    await Promise.all([
      service.upsertPlayerCard('100000000000000001', '700000000000000001', kairoWorker, fakePlayer),
      service.upsertPlayerCard('100000000000000001', '700000000000000001', kairoWorker, fakePlayer),
    ]);

    expect(kairoSend).toHaveBeenCalledTimes(1);
    expect(kairoEdit).toHaveBeenCalledTimes(2);

    await fs.unlink(tmpFile).catch(() => {});
  });

  it('attaches Kairo and Vesper standby banners when idle and clears files when Now Playing', () => {
    const kairoBanner = resolveWorkerBanner('worker-1');
    const vesperBanner = resolveWorkerBanner('worker-2');
    expect(kairoBanner.imageUrl).toBe('attachment://kairo-banner.png');
    expect(vesperBanner.imageUrl).toBe('attachment://vesper-banner.png');
    expect(kairoBanner.attachment).not.toBeNull();
    expect(vesperBanner.attachment).not.toBeNull();

    const idleKairo = buildMusicPlayerCardPayload({
      workerId: 'worker-1',
      voiceChannelId: null,
      workerBotUserId: 'kairo-id',
      currentTrack: null,
      upNext: [],
      queueLength: 0,
      paused: false,
      loop: 'none',
      volume: 80,
      banner: kairoBanner,
    });

    expect(idleKairo.embeds[0]?.data.image?.url).toBe('attachment://kairo-banner.png');
    expect(idleKairo.embeds[0]?.data.thumbnail).toBeUndefined();
    expect(idleKairo.files).toHaveLength(1);

    const activeKairo = buildMusicPlayerCardPayload({
      workerId: 'worker-1',
      voiceChannelId: '700000000000000001',
      voiceChannelName: 'Study VC',
      workerBotUserId: 'kairo-id',
      currentTrack: {
        title: 'Track 1',
        author: 'Artist',
        uri: 'https://youtube.com/watch?v=1',
        lengthMs: 180_000,
        requesterId: '200000000000000001',
        thumbnail: 'https://i.ytimg.com/vi/1/hqdefault.jpg',
      },
      upNext: [],
      queueLength: 0,
      paused: false,
      loop: 'none',
      volume: 80,
      banner: kairoBanner,
    });

    expect(activeKairo.embeds[0]?.data.image).toBeUndefined();
    expect(activeKairo.embeds[0]?.data.thumbnail?.url).toBe('https://i.ytimg.com/vi/1/hqdefault.jpg');
    expect(activeKairo.files).toEqual([]);

    const customOverride = resolveWorkerBanner(
      'worker-2',
      'https://cdn.example.com/k.png,https://cdn.example.com/v.png',
    );
    expect(customOverride.imageUrl).toBe('https://cdn.example.com/v.png');
    expect(customOverride.attachment).toBeNull();
  });

  it('parses primary and fallback Lavalink nodes from environment config', () => {
    const nodes = buildLavalinkNodeOptions({
      LAVALINK_HOST: 'lavalink.example.com',
      LAVALINK_PORT: 443,
      LAVALINK_PASSWORD: 'secret',
      LAVALINK_SECURE: true,
      LAVALINK_FALLBACK_NODES: 'backup1.net:2333:pass1:false, backup2.net:443:pass2:true, badentry',
    });

    expect(nodes).toEqual([
      { name: 'lavalink-primary', url: 'lavalink.example.com:443', auth: 'secret', secure: true },
      { name: 'lavalink-fallback-1', url: 'backup1.net:2333', auth: 'pass1', secure: false },
      { name: 'lavalink-fallback-2', url: 'backup2.net:443', auth: 'pass2', secure: true },
    ]);
  });

  it('discovers reachable v4 public Lavalink nodes and skips timed-out or v3 nodes', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('nodes.json')) {
        return {
          ok: true,
          json: async () => [
            { host: 'live-v4.example.com', port: 443, password: 'pw1', secure: true, version: 'v4' },
            { host: 'dead-v4.example.com', port: 2333, password: 'pw2', secure: false, version: 'v4' },
            { host: 'old-v3.example.com', port: 443, password: 'pw3', secure: true, version: 'v3' },
          ],
        } as Response;
      }
      if (s.includes('live-v4.example.com')) {
        return {
          ok: true,
          text: async () => '4.0.8',
        } as Response;
      }
      throw new Error('Connection timed out');
    });

    vi.stubGlobal('fetch', fetchMock);

    const nodes = await discoverHealthyLavalinkNodes({
      LAVALINK_HOST: 'primary.example.com',
      LAVALINK_PORT: 443,
      LAVALINK_PASSWORD: 'secret',
      LAVALINK_SECURE: true,
    });

    // Auto-discovered healthy nodes are prioritized over static lavalink-primary
    expect(nodes).toEqual([
      { name: 'lavalink-auto-live-v4.example.com', url: 'live-v4.example.com:443', auth: 'pw1', secure: true },
    ]);

    // When auto-discovery returns zero healthy nodes, lavalink-primary is used as last-resort fallback
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response),
    );
    const fallbackOnly = await discoverHealthyLavalinkNodes({
      LAVALINK_HOST: 'primary.example.com',
      LAVALINK_PORT: 443,
      LAVALINK_PASSWORD: 'secret',
      LAVALINK_SECURE: true,
    });
    expect(fallbackOnly).toEqual([
      { name: 'lavalink-primary', url: 'primary.example.com:443', auth: 'secret', secure: true },
    ]);

    vi.unstubAllGlobals();
  });

  it('rotates Lavalink node order across workers to avoid per-IP session limits', () => {
    const nodes = [
      { name: 'node-1', url: 'n1:443', auth: 'a', secure: true },
      { name: 'node-2', url: 'n2:443', auth: 'b', secure: true },
      { name: 'node-3', url: 'n3:443', auth: 'c', secure: true },
    ];

    expect(rotateNodesForWorker(nodes, 0).map((n) => n.name)).toEqual(['node-1', 'node-2', 'node-3']);
    expect(rotateNodesForWorker(nodes, 1).map((n) => n.name)).toEqual(['node-2', 'node-3', 'node-1']);
    expect(rotateNodesForWorker(nodes, 2).map((n) => n.name)).toEqual(['node-3', 'node-1', 'node-2']);
  });

  it('supports dedicated multi-worker mode without primary bot in pool', () => {
    const guildId = '100000000000000001';
    const dedicatedPool: MusicWorkerSlot[] = [
      makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId }),
      makeFakeWorker({ id: 'worker-2', isPrimary: false, guildId }),
    ];

    const a1 = allocateWorkerFromPool(dedicatedPool, guildId, 'vc-a');
    const a2 = allocateWorkerFromPool(dedicatedPool, guildId, 'vc-b');
    const a3 = allocateWorkerFromPool(dedicatedPool, guildId, 'vc-c');

    expect(a1.status === 'ok' && a1.worker.id).toBe('worker-1');
    expect(a2.status === 'ok' && a2.worker.id).toBe('worker-2');
    expect(a3.status).toBe('ALL_WORKERS_BUSY');
  });

  it('quarantines nodes on 4000/429/proxy-close, skips probing them, and fails over to alternate node', async () => {
    clearQuarantinedLavalinkNodes();

    expect(shouldQuarantineLavalinkEvent({ code: 4000, reason: 'proxy-close' })).toBe(true);
    expect(
      shouldQuarantineLavalinkEvent({ reason: 'Too many websocket connections from this IP' }),
    ).toBe(true);
    expect(shouldQuarantineLavalinkEvent({ errorMessage: 'Unexpected server response: 429' })).toBe(
      true,
    );
    expect(shouldQuarantineLavalinkEvent({ code: 1000, reason: 'Normal closure' })).toBe(false);

    const now = 1_700_000_000_000;
    quarantineLavalinkNode('bad-v4.example.com:443', NODE_QUARANTINE_MS, now);
    quarantineLavalinkNode('lavalink-auto-bad-v4.example.com', NODE_QUARANTINE_MS, now);
    expect(isLavalinkNodeQuarantined('bad-v4.example.com:443', now + 1000)).toBe(true);
    expect(isLavalinkNodeQuarantined('bad-v4.example.com:443', now + NODE_QUARANTINE_MS + 1)).toBe(
      false,
    );

    // Re-quarantine at current wall clock so discoverHealthyLavalinkNodes skips probing it
    quarantineLavalinkNode('bad-v4.example.com:443');
    quarantineLavalinkNode('lavalink-auto-bad-v4.example.com');

    const probedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('nodes.json')) {
        return {
          ok: true,
          json: async () => [
            { host: 'bad-v4.example.com', port: 443, password: 'pw1', secure: true, version: 'v4' },
            { host: 'good-v4.example.com', port: 443, password: 'pw2', secure: true, version: 'v4' },
          ],
        } as Response;
      }
      probedUrls.push(s);
      return {
        ok: true,
        text: async () => '4.0.8',
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const discovered = await discoverHealthyLavalinkNodes();
    expect(probedUrls).toEqual(['https://good-v4.example.com:443/version']);
    expect(discovered.map((n) => n.name)).toEqual(['lavalink-auto-good-v4.example.com']);

    // Distinct initial node assignment prevents worker-1 & worker-2 from colliding
    const twoNodes = [
      { name: 'lavalink-primary', url: 'p:443', auth: 'a', secure: true },
      { name: 'lavalink-auto-good-v4.example.com', url: 'good-v4.example.com:443', auth: 'pw2', secure: true },
    ];
    expect(assignInitialNodesForWorker(twoNodes, 0, 2).map((n) => n.name)).toEqual([
      'lavalink-primary',
    ]);
    expect(assignInitialNodesForWorker(twoNodes, 1, 2).map((n) => n.name)).toEqual([
      'lavalink-auto-good-v4.example.com',
    ]);

    // Failover adds the alternate healthy unquarantined node without re-adding the failed one
    const addNode = vi.fn();
    const service = new MusicService({} as MusicRepository);
    const workerSlot = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId: '100' });
    workerSlot.kazagumo = {
      shoukaku: {
        nodes: new Map(),
        addNode,
      },
    } as never;

    const chosen = await service.failoverWorkerNode(workerSlot, 'lavalink-primary');
    expect(chosen?.name).toBe('lavalink-auto-good-v4.example.com');
    expect(addNode).toHaveBeenCalledTimes(1);
    expect(addNode).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'lavalink-auto-good-v4.example.com' }),
    );

    clearQuarantinedLavalinkNodes();
    vi.unstubAllGlobals();
  });

  it('prevents No node found: attaches alternate before removing failing node, prefers connected workers, and handles on-demand failover', async () => {
    clearQuarantinedLavalinkNodes();

    // 1. allocateWorkerFromPool prefers worker with CONNECTED Shoukaku node (state === 1)
    const guildId = '100000000000000001';
    const disconnectedWorker = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId });
    disconnectedWorker.lavalinkConnected = false;
    disconnectedWorker.kazagumo = {
      shoukaku: { nodes: new Map([['n1', { state: 0 }]]) },
    } as never;

    const connectedWorker = makeFakeWorker({ id: 'worker-2', isPrimary: false, guildId });
    connectedWorker.lavalinkConnected = true;
    connectedWorker.kazagumo = {
      shoukaku: { nodes: new Map([['n2', { state: 1 }]]) },
    } as never;

    expect(hasConnectedShoukakuNode(disconnectedWorker)).toBe(false);
    expect(hasConnectedShoukakuNode(connectedWorker)).toBe(true);

    const alloc = allocateWorkerFromPool([disconnectedWorker, connectedWorker], guildId, 'vc-1');
    expect(alloc.status === 'ok' && alloc.worker.id).toBe('worker-2');

    // 2. failoverWorkerNode attaches alternate BEFORE removing failing node, and never leaves 0 nodes
    const nodesMap = new Map<string, { state: number }>([['lavalink-primary', { state: 2 }]]);
    const callOrder: string[] = [];
    const service = new MusicService({} as MusicRepository);
    const slot = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId });
    slot.kazagumo = {
      shoukaku: {
        nodes: nodesMap,
        addNode: vi.fn((n: { name: string }) => {
          callOrder.push(`add:${n.name}`);
          nodesMap.set(n.name, { state: 1 });
        }),
        removeNode: vi.fn((name: string) => {
          callOrder.push(`remove:${name}`);
          nodesMap.delete(name);
        }),
      },
    } as never;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).includes('nodes.json')) {
          return {
            ok: true,
            json: async () => [
              { host: 'alt-v4.example.com', port: 443, password: 'pw', secure: true, version: 'v4' },
            ],
          } as Response;
        }
        return { ok: true, text: async () => '4.0.8' } as Response;
      }),
    );

    await service.failoverWorkerNode(slot, 'lavalink-primary');
    expect(callOrder).toEqual(['add:lavalink-auto-alt-v4.example.com', 'remove:lavalink-primary']);
    expect(nodesMap.size).toBe(1);

    // When discovery fails completely, do not remove the last remaining node (size stays 1, not 0)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response),
    );
    await service.failoverWorkerNode(slot, 'lavalink-auto-alt-v4.example.com');
    expect(nodesMap.size).toBe(1);

    // 3. handleRequestChannelMessage catches createPlayer "No node found" cleanly without crashing
    const fakeRepo = {
      getMusicConfig: vi.fn().mockResolvedValue({
        guildId,
        enabled: true,
        requestChannelId: '500000000000000001',
        djRoleId: null,
        defaultVolume: 80,
        maxQueueSize: 100,
        idleDisconnectSeconds: 120,
        deleteUserMessages: false,
        updatedBy: null,
        updatedAt: new Date(),
      }),
    } as unknown as MusicRepository;

    const crashGuardService = new MusicService(fakeRepo);
    (crashGuardService as unknown as { lavalinkConfigured: boolean }).lavalinkConfigured = true;
    const buggyWorker = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId });
    buggyWorker.kazagumo = {
      shoukaku: {
        nodes: new Map([['n1', { state: 1 }]]),
        addNode: vi.fn(),
        removeNode: vi.fn(),
      },
      getPlayer: vi.fn().mockReturnValue(null),
      createPlayer: vi.fn().mockRejectedValue(new Error('No node found')),
    } as never;
    (crashGuardService as unknown as { workers: MusicWorkerSlot[] }).workers = [buggyWorker];

    const sendMock = vi.fn().mockResolvedValue({ delete: vi.fn().mockResolvedValue(undefined) });
    const handled = await crashGuardService.handleRequestChannelMessage({
      guild: { id: guildId },
      guildId,
      channelId: '500000000000000001',
      channel: { send: sendMock },
      content: 'test song',
      author: { id: '200000000000000001', bot: false },
      member: { voice: { channel: { id: '700000000000000001' } } },
      webhookId: null,
      system: false,
    } as never);

    expect(handled).toBe(true);
    expect(buggyWorker.activeGuildId).toBeNull();
    expect(buggyWorker.activeVoiceChannelId).toBeNull();

    vi.unstubAllGlobals();
  });

  it('rejects stale sessions without sessionId, quarantines on Session not found (404), cleans voice, fails over, and retries once', async () => {
    clearQuarantinedLavalinkNodes();
    const guildId = '100000000000000001';

    // 1. Real Shoukaku node with state=1 but null sessionId is NOT treated as connected
    const staleWorker = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId });
    staleWorker.kazagumo = {
      shoukaku: { nodes: new Map([['lavalink-primary', { state: 1, sessionId: null }]]) },
    } as never;
    expect(hasConnectedShoukakuNode(staleWorker)).toBe(false);

    // Real Shoukaku node with valid sessionId IS treated as connected
    staleWorker.kazagumo = {
      shoukaku: { nodes: new Map([['lavalink-primary', { state: 1, sessionId: 'sess-abc' }]]) },
    } as never;
    expect(hasConnectedShoukakuNode(staleWorker)).toBe(true);

    // 2. createPlayer throwing "Session not found" -> quarantines node, leaves voice, fails over, retries once
    const fakeRepo = {
      getMusicConfig: vi.fn().mockResolvedValue({
        guildId,
        enabled: true,
        requestChannelId: '500000000000000001',
        djRoleId: null,
        defaultVolume: 80,
        maxQueueSize: 100,
        idleDisconnectSeconds: 120,
        deleteUserMessages: false,
        updatedBy: null,
        updatedAt: new Date(),
      }),
    } as unknown as MusicRepository;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).includes('nodes.json')) {
          return {
            ok: true,
            json: async () => [
              { host: 'fresh-v4.example.com', port: 443, password: 'pw', secure: true, version: 'v4' },
            ],
          } as Response;
        }
        return { ok: true, text: async () => '4.0.8' } as Response;
      }),
    );

    const service = new MusicService(fakeRepo);
    (service as unknown as { lavalinkConfigured: boolean }).lavalinkConfigured = true;
    (service as unknown as { usePrimaryBot: boolean }).usePrimaryBot = false;

    const fakePlayer = {
      playing: false,
      paused: false,
      loop: 'none',
      volume: 80,
      queue: {
        length: 0,
        current: null,
        add: vi.fn(),
        map: () => [],
      },
      play: vi.fn().mockResolvedValue(undefined),
    };

    const destroyPlayer = vi.fn().mockResolvedValue(undefined);
    const leaveVoiceChannel = vi.fn().mockResolvedValue(undefined);
    const addNode = vi.fn();
    const removeNode = vi.fn();
    const createPlayer = vi
      .fn()
      .mockRejectedValueOnce(new Error('Session not found'))
      .mockResolvedValueOnce(fakePlayer);

    const worker = makeFakeWorker({ id: 'worker-1', isPrimary: false, guildId });
    (worker.client as unknown as { channels: unknown }).channels = {
      cache: new Collection(),
      fetch: vi.fn().mockResolvedValue(null),
    };
    worker.kazagumo = {
      shoukaku: {
        nodes: new Map([['lavalink-primary', { state: 1, sessionId: 'stale-sess' }]]),
        addNode,
        removeNode,
        leaveVoiceChannel,
      },
      getPlayer: vi.fn().mockReturnValue(null),
      createPlayer,
      destroyPlayer,
      search: vi.fn().mockResolvedValue({
        type: 'TRACK',
        tracks: [{ title: 'Fresh Track', author: 'Artist', uri: 'https://yt.be/1', length: 120_000 }],
      }),
    } as never;
    (service as unknown as { workers: MusicWorkerSlot[] }).workers = [worker];

    const handled = await service.handleRequestChannelMessage({
      guild: { id: guildId },
      guildId,
      channelId: '500000000000000001',
      channel: { send: vi.fn().mockResolvedValue({ delete: vi.fn().mockResolvedValue(undefined) }) },
      content: 'Fresh Track',
      author: { id: '200000000000000001', bot: false },
      member: { voice: { channel: { id: '700000000000000001' } } },
      webhookId: null,
      system: false,
    } as never);

    expect(handled).toBe(true);
    expect(isLavalinkNodeQuarantined('lavalink-primary')).toBe(true);
    expect(destroyPlayer).toHaveBeenCalledWith(guildId);
    expect(leaveVoiceChannel).toHaveBeenCalledWith(guildId);
    expect(addNode).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'lavalink-auto-fresh-v4.example.com' }),
    );
    expect(createPlayer).toHaveBeenCalledTimes(2);
    expect(fakePlayer.play).toHaveBeenCalledTimes(1);

    clearQuarantinedLavalinkNodes();
    vi.unstubAllGlobals();
  });

  it('quarantines node, clears sessionId, and fails over on close code 1000 with proxy-close:connection-timeout', async () => {
    clearQuarantinedLavalinkNodes();

    expect(
      shouldQuarantineLavalinkEvent({
        code: 1000,
        reason: 'proxy-close:connection-timeout',
      }),
    ).toBe(true);
    expect(
      shouldQuarantineLavalinkEvent({ code: 1000, reason: '502 Bad Gateway' }),
    ).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).includes('nodes.json')) {
          return {
            ok: true,
            json: async () => [
              { host: 'backup-v4.example.com', port: 443, password: 'pw', secure: true, version: 'v4' },
            ],
          } as Response;
        }
        return { ok: true, text: async () => '4.0.8' } as Response;
      }),
    );

    const service = new MusicService({} as MusicRepository);
    const fakeClient = {
      isReady: () => true,
      guilds: { cache: new Map() },
      user: { id: 'vesper-id', tag: 'Vesper#0002' },
      once: vi.fn(),
      on: vi.fn(),
    } as never;

    const slot = (
      service as unknown as {
        createWorkerSlot: (
          id: string,
          client: never,
          isPrimary: boolean,
          nodes: Array<{ name: string; url: string; auth: string; secure: boolean }>,
        ) => MusicWorkerSlot;
      }
    ).createWorkerSlot('worker-2', fakeClient, false, [
      { name: 'lavalink-auto-bad', url: 'bad.example.com:443', auth: 'pw', secure: true },
    ]);

    const shoukaku = slot.kazagumo!.shoukaku;
    const mockNode = { state: 1, sessionId: 'sess-vesper-1' };
    shoukaku.nodes.set('lavalink-auto-bad', mockNode as never);
    const addNodeSpy = vi.spyOn(shoukaku, 'addNode').mockImplementation(() => {});

    shoukaku.emit('close', 'lavalink-auto-bad', 1000, 'proxy-close:connection-timeout');

    // Wait a tick for async failoverWorkerNode
    await new Promise((r) => setTimeout(r, 20));

    expect(mockNode.sessionId).toBeNull();
    expect(isLavalinkNodeQuarantined('lavalink-auto-bad')).toBe(true);
    expect(isLavalinkNodeQuarantined('bad.example.com:443')).toBe(true);
    expect(addNodeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'lavalink-auto-backup-v4.example.com' }),
    );

    clearQuarantinedLavalinkNodes();
    vi.unstubAllGlobals();
  });
});
