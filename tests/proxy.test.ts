import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildProxyAppealEmbed,
  buildProxyRequestComponents,
  buildProxyRequestEmbed,
  encodeProxyCustomId,
  parseProxyCustomId,
  ProxyRepository,
  ProxyService,
  type ProxyGuildConfig,
  type ProxyRequest,
} from '../src/proxy/index.js';

function makeDefaultConfig(overrides?: Partial<ProxyGuildConfig>): ProxyGuildConfig {
  return {
    guildId: '100',
    boardChannelId: '200',
    appealChannelId: '300',
    dailyRequestLimit: 3,
    dailyClaimLimit: 5,
    noShowPenalty: 25,
    completedReward: 5,
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeFakePool() {
  const clientQuery = vi.fn();
  const release = vi.fn();
  const pool = {
    query: vi.fn(),
    connect: vi.fn().mockResolvedValue({
      query: clientQuery,
      release,
    }),
  };
  return { pool, clientQuery, release };
}

describe('Appeal-Based Proxy System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('encodes and parses proxy customIds and builds minimalist studio embeds', () => {
    const cid = encodeProxyCustomId('claim', 42);
    expect(cid).toBe('proxy:claim:42');
    expect(parseProxyCustomId(cid)).toEqual({ action: 'claim', targetId: 42 });
    expect(parseProxyCustomId('proxy:invalid:1')).toBeNull();

    const req: ProxyRequest = {
      id: 42,
      guildId: '100',
      channelId: '200',
      messageId: null,
      requesterId: '111',
      proxyUserId: null,
      course: 'CSL101',
      slotLabel: 'Lab 2',
      scheduledFor: '10:00 AM',
      note: 'Roll 44',
      status: 'open',
      createdAt: new Date(),
      resolvedAt: null,
    };

    const embed = buildProxyRequestEmbed(req);
    expect(embed.data.title).toContain('◈ Proxy Request #42');
    const row = buildProxyRequestComponents(req)[0]!.toJSON();
    expect(row.components.map((c) => c.label)).toEqual([
      '▸ Claim',
      '◈ Completed',
      '■ No-Show',
      '✕ Cancel',
    ]);
    expect(row.components[0]?.disabled).toBe(false); // Claim enabled when open
    expect(row.components[1]?.disabled).toBe(true); // Completed disabled when open
  });

  it('enforces daily request limit on createProxyRequest and creates request when under limit', async () => {
    const fakeRepo = {
      getConfig: vi.fn().mockResolvedValue(makeDefaultConfig({ dailyRequestLimit: 2 })),
      countTodayRequestsByUser: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1),
      createRequest: vi.fn().mockResolvedValue({
        id: 7,
        guildId: '100',
        channelId: '200',
        messageId: null,
        requesterId: '111',
        proxyUserId: null,
        course: 'MA101',
        slotLabel: 'Tut 1',
        scheduledFor: null,
        note: null,
        status: 'open',
        createdAt: new Date(),
        resolvedAt: null,
      }),
    } as unknown as ProxyRepository;

    const service = new ProxyService(fakeRepo);

    await expect(
      service.createProxyRequest({
        guildId: '100',
        channelId: '999',
        requesterId: '111',
        course: 'MA101',
        slotLabel: 'Tut 1',
      }),
    ).rejects.toThrow(/Daily proxy request limit reached/i);

    const created = await service.createProxyRequest({
      guildId: '100',
      channelId: '999',
      requesterId: '111',
      course: 'MA101',
      slotLabel: 'Tut 1',
    });
    expect(created.request.id).toBe(7);
    expect(created.request.channelId).toBe('200');
  });

  it('prevents self-claiming and duplicate claims via claimRequestAtomic', async () => {
    const { pool, clientQuery } = makeFakePool();
    const repo = new ProxyRepository(pool as never);

    // Self-claim attempt
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [{ id: 10, guild_id: '100', requester_id: '111', status: 'open' }],
      }) // SELECT FOR UPDATE
      .mockResolvedValueOnce({}); // ROLLBACK

    await expect(repo.claimRequestAtomic('100', 10, '111')).rejects.toThrow(
      /cannot claim your own/i,
    );

    // Duplicate claim attempt (already claimed)
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [{ id: 10, guild_id: '100', requester_id: '111', status: 'claimed' }],
      }) // SELECT FOR UPDATE
      .mockResolvedValueOnce({}); // ROLLBACK

    await expect(repo.claimRequestAtomic('100', 10, '222')).rejects.toThrow(/already claimed/i);
  });

  it('applies no-show penalty and restores score on appeal approval (and not on rejection)', async () => {
    const { pool, clientQuery } = makeFakePool();
    const repo = new ProxyRepository(pool as never);

    // 1. Mark no_show: deducts penalty (25) in SQL
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [
          {
            id: 15,
            guild_id: '100',
            channel_id: '200',
            message_id: '555',
            requester_id: '111',
            proxy_user_id: '222',
            course: 'CS201',
            slot_label: 'Lecture',
            scheduled_for: null,
            note: null,
            status: 'claimed',
            created_at: new Date(),
            resolved_at: null,
          },
        ],
      }) // SELECT FOR UPDATE
      .mockResolvedValueOnce({
        rows: [
          {
            id: 15,
            guild_id: '100',
            channel_id: '200',
            message_id: '555',
            requester_id: '111',
            proxy_user_id: '222',
            course: 'CS201',
            slot_label: 'Lecture',
            scheduled_for: null,
            note: null,
            status: 'no_show',
            created_at: new Date(),
            resolved_at: new Date(),
          },
        ],
      }) // UPDATE proxy_requests
      .mockResolvedValueOnce({}) // INSERT/UPDATE proxy_member_stats
      .mockResolvedValueOnce({}); // COMMIT

    const resolved = await repo.resolveRequestWithStats({
      guildId: '100',
      requestId: 15,
      newStatus: 'no_show',
      completedReward: 5,
      noShowPenalty: 25,
    });
    expect(resolved.status).toBe('no_show');
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining('no_show_count = proxy_member_stats.no_show_count + 1'),
      ['100', '222', 25],
    );

    // 2. Approve appeal: restores +25 and decrements no_show_count
    clientQuery.mockClear();
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [
          {
            id: 3,
            guild_id: '100',
            request_id: 15,
            appellant_id: '222',
            reason: 'Medical emergency',
            proof_url: 'https://example.com/doc.png',
            status: 'pending',
            reviewed_by: null,
            review_note: null,
            created_at: new Date(),
            reviewed_at: null,
          },
        ],
      }) // SELECT FOR UPDATE
      .mockResolvedValueOnce({
        rows: [
          {
            id: 3,
            guild_id: '100',
            request_id: 15,
            appellant_id: '222',
            reason: 'Medical emergency',
            proof_url: 'https://example.com/doc.png',
            status: 'approved',
            reviewed_by: '999',
            review_note: 'Verified',
            created_at: new Date(),
            reviewed_at: new Date(),
          },
        ],
      }) // UPDATE proxy_appeals
      .mockResolvedValueOnce({}) // RESTORE proxy_member_stats
      .mockResolvedValueOnce({}); // COMMIT

    const approved = await repo.resolveAppealWithRestoration({
      guildId: '100',
      appealId: 3,
      decision: 'approved',
      reviewerId: '999',
      reviewNote: 'Verified',
      noShowPenalty: 25,
    });
    expect(approved.status).toBe('approved');
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining('no_show_count = GREATEST(0, proxy_member_stats.no_show_count - 1)'),
      ['100', '222', 25],
    );

    const appealEmbed = buildProxyAppealEmbed(approved, resolved);
    expect(appealEmbed.data.title).toContain('◈ Proxy Appeal #3');

    // 3. Reject appeal: does NOT call restoration SQL
    clientQuery.mockClear();
    clientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [
          {
            id: 4,
            guild_id: '100',
            request_id: 16,
            appellant_id: '222',
            reason: 'Slept in',
            proof_url: null,
            status: 'pending',
            reviewed_by: null,
            review_note: null,
            created_at: new Date(),
            reviewed_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 4,
            guild_id: '100',
            request_id: 16,
            appellant_id: '222',
            reason: 'Slept in',
            proof_url: null,
            status: 'rejected',
            reviewed_by: '999',
            review_note: null,
            created_at: new Date(),
            reviewed_at: new Date(),
          },
        ],
      })
      .mockResolvedValueOnce({}); // COMMIT

    const rejected = await repo.resolveAppealWithRestoration({
      guildId: '100',
      appealId: 4,
      decision: 'rejected',
      reviewerId: '999',
      noShowPenalty: 25,
    });
    expect(rejected.status).toBe('rejected');
    expect(clientQuery).toHaveBeenCalledTimes(4); // No stats restoration query
  });
});
