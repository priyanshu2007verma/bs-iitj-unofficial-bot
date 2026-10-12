import { describe, it, expect, vi } from 'vitest';
import type { Client } from 'discord.js';
import type { Pool } from 'pg';
import { AnnouncementService } from '../src/announcements/services/announcement.service.js';
import { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';
import { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import type { Announcement, AnnouncementDelivery } from '../src/announcements/types.js';

describe('AnnouncementService (Recipient Resolution, Channel Posting, Dispatcher & Recovery)', () => {
  const sampleAnnouncement: Announcement = {
    id: 'ann-1',
    guildId: 'guild-1',
    creatorId: 'user-admin',
    title: 'Important Campus Update',
    content: 'Classes tomorrow will run in online mode.',
    targetChannelId: 'channel-general',
    channelMessageId: null,
    targetRoleId: null,
    dmBroadcast: true,
    status: 'processing',
    channelStatus: 'pending',
    channelError: null,
    totalRecipients: 0,
    deliveredCount: 0,
    failedCount: 0,
    createdAt: new Date('2026-10-12T10:00:00Z'),
    updatedAt: new Date('2026-10-12T10:00:00Z'),
  };

  it('paginates guild members, filters bots, checks notification preferences, and persists snapshot', async () => {
    // Generate a full page of 1000 members (or test with custom page limit)
    const mockMembersPage1 = new Map();
    for (let i = 0; i < 999; i++) {
      mockMembersPage1.set(`user-dummy-${i}`, {
        id: `user-dummy-${i}`,
        user: { bot: true },
        roles: { cache: new Map() },
      });
    }
    mockMembersPage1.set('user-student-1', {
      id: 'user-student-1',
      user: { bot: false },
      roles: { cache: new Map() },
    });

    const mockMembersPage2 = new Map([
      [
        'user-student-2',
        { id: 'user-student-2', user: { bot: false }, roles: { cache: new Map() } },
      ],
    ]);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockMembersPage1)
      .mockResolvedValueOnce(mockMembersPage2);

    const mockClient = {
      guilds: {
        fetch: vi.fn().mockResolvedValue({
          members: {
            fetch: fetchMock,
          },
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      persistRecipientSnapshot: vi.fn().mockResolvedValue(2),
    } as unknown as AnnouncementRepository;

    const mockReminderRepo = {
      getMemberPreferencesBatch: vi
        .fn()
        .mockImplementation((guildId: string, userIds: string[]) => {
          const map = new Map<string, boolean>();
          for (const uid of userIds) {
            if (uid === 'user-student-2') {
              map.set(uid, false);
            } else {
              map.set(uid, true);
            }
          }
          return Promise.resolve(map);
        }),
    } as unknown as ReminderRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      mockReminderRepo,
    );

    const inserted = await service.resolveAndPersistRecipientSnapshot('ann-1', 'guild-1', null);

    expect(inserted).toBe(2);
    expect(mockAnnouncementRepo.persistRecipientSnapshot).toHaveBeenCalledWith('ann-1', 'guild-1', [
      { userId: 'user-student-1', status: 'pending' },
      { userId: 'user-student-2', status: 'opted_out' },
    ]);
  });

  it('filters members by targetRoleId when specified', async () => {
    const roleId = 'role-cohort-a';
    const mockMembers = new Map([
      [
        'user-cohort-a',
        {
          id: 'user-cohort-a',
          user: { bot: false },
          roles: { cache: new Map([[roleId, { id: roleId }]]) },
        },
      ],
      [
        'user-other',
        {
          id: 'user-other',
          user: { bot: false },
          roles: { cache: new Map() },
        },
      ],
    ]);

    const mockClient = {
      guilds: {
        fetch: vi.fn().mockResolvedValue({
          members: {
            fetch: vi.fn().mockResolvedValue(mockMembers),
          },
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      persistRecipientSnapshot: vi.fn().mockResolvedValue(1),
    } as unknown as AnnouncementRepository;

    const mockReminderRepo = {
      getMemberPreferencesBatch: vi.fn().mockResolvedValue(new Map([['user-cohort-a', true]])),
    } as unknown as ReminderRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      mockReminderRepo,
    );

    const inserted = await service.resolveAndPersistRecipientSnapshot('ann-1', 'guild-1', roleId);

    expect(inserted).toBe(1);
    expect(mockAnnouncementRepo.persistRecipientSnapshot).toHaveBeenCalledWith('ann-1', 'guild-1', [
      { userId: 'user-cohort-a', status: 'pending' },
    ]);
  });

  it('delivers channel announcement and updates channel status with message ID', async () => {
    const sendMock = vi.fn().mockResolvedValue({ id: 'msg-discord-123' });
    const mockChannel = {
      isTextBased: () => true,
      isSendable: () => true,
      send: sendMock,
    };

    const mockClient = {
      channels: {
        fetch: vi.fn().mockResolvedValue(mockChannel),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      updateChannelPublication: vi.fn().mockResolvedValue(true),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    const result = await service.deliverToChannel(sampleAnnouncement);

    expect(result.status).toBe('delivered');
    expect(result.messageId).toBe('msg-discord-123');
    expect(mockAnnouncementRepo.updateChannelPublication).toHaveBeenCalledWith('ann-1', {
      channelStatus: 'delivered',
      channelMessageId: 'msg-discord-123',
    });
  });

  it('does not re-post channel announcement if channelStatus is already delivered or skipped', async () => {
    const mockClient = {
      channels: {
        fetch: vi.fn(),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      updateChannelPublication: vi.fn(),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    const alreadyDelivered = {
      ...sampleAnnouncement,
      channelStatus: 'delivered' as const,
      channelMessageId: 'msg-existing-789',
    };

    const result = await service.deliverToChannel(alreadyDelivered);

    expect(result.status).toBe('delivered');
    expect(result.messageId).toBe('msg-existing-789');
    expect(mockClient.channels.fetch).not.toHaveBeenCalled();
    expect(mockAnnouncementRepo.updateChannelPublication).not.toHaveBeenCalled();
  });

  it('dispatches DMs with bounded concurrency and handles partial delivery failures without aborting', async () => {
    const pendingDeliveries: AnnouncementDelivery[] = [
      {
        id: 'del-1',
        announcementId: 'ann-1',
        guildId: 'guild-1',
        userId: 'user-success',
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        attempts: 0,
        sentAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'del-2',
        announcementId: 'ann-1',
        guildId: 'guild-1',
        userId: 'user-blocked',
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        attempts: 0,
        sentAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const mockClient = {
      users: {
        fetch: vi.fn().mockImplementation((userId: string) => {
          if (userId === 'user-success') {
            return Promise.resolve({
              id: 'user-success',
              bot: false,
              send: vi.fn().mockResolvedValue({ id: 'dm-msg-1' }),
            });
          }
          if (userId === 'user-blocked') {
            return Promise.resolve({
              id: 'user-blocked',
              bot: false,
              send: vi
                .fn()
                .mockRejectedValue({ code: 50007, message: 'Cannot send messages to this user' }),
            });
          }
          return Promise.resolve(null);
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      verifyOwnership: vi.fn().mockResolvedValue(true),
      getPendingDeliveries: vi
        .fn()
        .mockResolvedValueOnce(pendingDeliveries)
        .mockResolvedValueOnce([]),
      recordRecipientDelivery: vi.fn().mockResolvedValue(undefined),
      syncCounters: vi.fn().mockResolvedValue(undefined),
      touchAnnouncementHeartbeat: vi.fn().mockResolvedValue(true),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    await service.dispatchRecipientDms(sampleAnnouncement, 'worker-token', {
      concurrency: 2,
      batchSize: 10,
    });

    expect(mockAnnouncementRepo.recordRecipientDelivery).toHaveBeenCalledWith(
      'ann-1',
      'user-success',
      {
        status: 'delivered',
        ownerToken: 'worker-token',
      },
    );
    expect(mockAnnouncementRepo.recordRecipientDelivery).toHaveBeenCalledWith(
      'ann-1',
      'user-blocked',
      {
        status: 'failed',
        errorCode: '50007',
        errorMessage: 'Cannot send messages to this user',
        ownerToken: 'worker-token',
      },
    );
    expect(mockAnnouncementRepo.syncCounters).toHaveBeenCalledWith('ann-1', 'worker-token');
  });

  it('respects Discord rate limit delay when rate limited', async () => {
    const rateLimitError = {
      timeToReset: 50,
      code: 429,
      message: 'You are being rate limited.',
    };

    const delivery: AnnouncementDelivery = {
      id: 'del-rl',
      announcementId: 'ann-1',
      guildId: 'guild-1',
      userId: 'user-rl',
      status: 'pending',
      errorCode: null,
      errorMessage: null,
      attempts: 0,
      sentAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const mockClient = {
      users: {
        fetch: vi.fn().mockResolvedValue({
          id: 'user-rl',
          bot: false,
          send: vi.fn().mockRejectedValue(rateLimitError),
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      verifyOwnership: vi.fn().mockResolvedValue(true),
      getPendingDeliveries: vi.fn().mockResolvedValueOnce([delivery]).mockResolvedValueOnce([]),
      recordRecipientDelivery: vi.fn().mockResolvedValue(undefined),
      syncCounters: vi.fn().mockResolvedValue(undefined),
      touchAnnouncementHeartbeat: vi.fn().mockResolvedValue(true),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    const start = Date.now();
    await service.dispatchRecipientDms(sampleAnnouncement, 'worker-token', {
      concurrency: 1,
      batchSize: 10,
    });
    const duration = Date.now() - start;

    expect(duration).toBeGreaterThanOrEqual(40);
    expect(mockAnnouncementRepo.recordRecipientDelivery).toHaveBeenCalledWith('ann-1', 'user-rl', {
      status: 'failed',
      errorCode: '429',
      errorMessage: 'You are being rate limited.',
      ownerToken: 'worker-token',
    });
  });

  it('claims queued announcements, recovers abandoned ones with expired lease, and prevents overlapping execution', async () => {
    const abandonedAnnouncement = {
      ...sampleAnnouncement,
      id: 'ann-abandoned',
      status: 'processing' as const,
      channelStatus: 'delivered' as const,
      dmBroadcast: false,
    };

    const queuedAnnouncement = {
      ...sampleAnnouncement,
      id: 'ann-queued',
      status: 'queued' as const,
      channelStatus: 'pending' as const,
      dmBroadcast: false,
    };

    const mockAnnouncementRepo = {
      verifyOwnership: vi.fn().mockResolvedValue(true),
      claimInterruptedProcessingAnnouncements: vi.fn().mockResolvedValue([abandonedAnnouncement]),
      claimQueuedAnnouncements: vi.fn().mockResolvedValue([queuedAnnouncement]),
      syncCounters: vi.fn().mockResolvedValue(undefined),
      touchAnnouncementHeartbeat: vi.fn().mockResolvedValue(undefined),
      updateChannelPublication: vi.fn().mockResolvedValue(true),
    } as unknown as AnnouncementRepository;

    const mockSend = vi.fn().mockResolvedValue({ id: 'msg-channel-queued' });
    const mockClient = {
      channels: {
        fetch: vi.fn().mockResolvedValue({
          isTextBased: () => true,
          isSendable: () => true,
          send: mockSend,
        }),
      },
    } as unknown as Client;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    await service.tick();

    // Abandoned announcement recovered safely
    expect(mockAnnouncementRepo.claimInterruptedProcessingAnnouncements).toHaveBeenCalledWith(
      expect.stringMatching(/^worker-/),
      5,
      120,
    );
    expect(mockAnnouncementRepo.syncCounters).toHaveBeenCalledWith(
      'ann-abandoned',
      expect.stringMatching(/^worker-/),
    );

    // Queued announcement claimed and processed
    expect(mockSend).toHaveBeenCalled();
    expect(mockAnnouncementRepo.updateChannelPublication).toHaveBeenCalledWith('ann-queued', {
      channelStatus: 'delivered',
      channelMessageId: 'msg-channel-queued',
      ownerToken: expect.stringMatching(/^worker-/),
    });
    expect(mockAnnouncementRepo.syncCounters).toHaveBeenCalledWith(
      'ann-queued',
      expect.stringMatching(/^worker-/),
    );
  });

  it('prevents overlapping tick executions when a previous tick is still running', async () => {
    let resolveFirstTick: (() => void) | null = null;
    const slowClaimPromise = new Promise<Announcement[]>((resolve) => {
      resolveFirstTick = () => resolve([]);
    });

    const mockAnnouncementRepo = {
      claimInterruptedProcessingAnnouncements: vi.fn().mockReturnValue(slowClaimPromise),
      claimQueuedAnnouncements: vi.fn().mockResolvedValue([]),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      {} as Client,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    // Launch first tick (runs asynchronously in background)
    const tick1 = service.tick();

    // Launch second tick immediately while first is in-flight
    const tick2 = service.tick();
    await tick2;

    // Second tick should return immediately without making duplicate claim calls
    expect(mockAnnouncementRepo.claimInterruptedProcessingAnnouncements).toHaveBeenCalledTimes(1);

    // Complete first tick
    if (resolveFirstTick) (resolveFirstTick as () => void)();
    await tick1;
  });

  it('aborts channel delivery immediately if ownership verification fails', async () => {
    const mockSend = vi.fn();
    const mockClient = {
      channels: {
        fetch: vi.fn().mockResolvedValue({
          isTextBased: () => true,
          isSendable: () => true,
          send: mockSend,
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      verifyOwnership: vi.fn().mockResolvedValue(false), // Lease lost/stolen
      updateChannelPublication: vi.fn(),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    const result = await service.deliverToChannel(sampleAnnouncement, 'stale-token');

    expect(result.status).toBe('failed');
    expect(result.error).toContain('Lease ownership lost');
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockAnnouncementRepo.updateChannelPublication).not.toHaveBeenCalled();
  });

  it('halts DM dispatch loop if lease heartbeat renewal returns false', async () => {
    const deliveries: AnnouncementDelivery[] = [
      {
        id: 'del-1',
        announcementId: 'ann-1',
        guildId: 'guild-1',
        userId: 'user-1',
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        attempts: 0,
        sentAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'del-2',
        announcementId: 'ann-1',
        guildId: 'guild-1',
        userId: 'user-2',
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        attempts: 0,
        sentAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const mockSend = vi.fn().mockResolvedValue({ id: 'dm-1' });
    const mockClient = {
      users: {
        fetch: vi.fn().mockResolvedValue({
          id: 'user-1',
          bot: false,
          send: mockSend,
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      verifyOwnership: vi.fn().mockResolvedValue(true),
      getPendingDeliveries: vi.fn().mockResolvedValueOnce(deliveries).mockResolvedValueOnce([]),
      recordRecipientDelivery: vi.fn().mockResolvedValue(undefined),
      syncCounters: vi.fn().mockResolvedValue(true),
      touchAnnouncementHeartbeat: vi.fn().mockResolvedValue(false), // Lease stolen during batch
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    await service.dispatchRecipientDms(sampleAnnouncement, 'worker-token', {
      concurrency: 1,
      batchSize: 1,
    });

    // Should halt after batch 1 failed heartbeat renewal and NOT fetch or send batch 2
    expect(mockAnnouncementRepo.touchAnnouncementHeartbeat).toHaveBeenCalledWith(
      'ann-1',
      'worker-token',
    );
    expect(mockAnnouncementRepo.getPendingDeliveries).toHaveBeenCalledTimes(1);
  });

  it('extends heartbeat lease duration when encountering rate limits', async () => {
    const delivery: AnnouncementDelivery = {
      id: 'del-rl',
      announcementId: 'ann-1',
      guildId: 'guild-1',
      userId: 'user-rl',
      status: 'pending',
      errorCode: null,
      errorMessage: null,
      attempts: 0,
      sentAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const mockClient = {
      users: {
        fetch: vi.fn().mockResolvedValue({
          id: 'user-rl',
          bot: false,
          send: vi.fn().mockRejectedValue({
            timeToReset: 20,
            code: 429,
            message: 'Rate limit',
          }),
        }),
      },
    } as unknown as Client;

    const mockAnnouncementRepo = {
      verifyOwnership: vi.fn().mockResolvedValue(true),
      getPendingDeliveries: vi.fn().mockResolvedValueOnce([delivery]).mockResolvedValueOnce([]),
      recordRecipientDelivery: vi.fn().mockResolvedValue(undefined),
      syncCounters: vi.fn().mockResolvedValue(true),
      touchAnnouncementHeartbeat: vi.fn().mockResolvedValue(true),
    } as unknown as AnnouncementRepository;

    const service = new AnnouncementService(
      mockClient,
      {} as Pool,
      mockAnnouncementRepo,
      {} as ReminderRepository,
    );

    await service.dispatchRecipientDms(sampleAnnouncement, 'worker-token', {
      concurrency: 1,
      batchSize: 10,
    });

    // touchAnnouncementHeartbeat should have been called with extension seconds for rate limit
    expect(mockAnnouncementRepo.touchAnnouncementHeartbeat).toHaveBeenCalledWith(
      'ann-1',
      'worker-token',
      expect.any(Number),
    );
  });
});
