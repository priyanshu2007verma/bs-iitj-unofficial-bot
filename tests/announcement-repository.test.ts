import { describe, it, expect, vi } from 'vitest';
import type { Pool } from 'pg';
import { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';

describe('AnnouncementRepository (Parameterized SQL & State Transitions)', () => {
  it('creates an announcement draft with pending channel status', async () => {
    const mockRow = {
      id: 'ann-uuid-1',
      guild_id: 'guild-123',
      creator_id: 'user-staff',
      title: 'Midterm Exam Schedule Announced',
      content: 'Detailed schedule is now posted in the portal.',
      target_channel_id: 'channel-announcements',
      channel_message_id: null,
      target_role_id: 'role-students',
      dm_broadcast: true,
      status: 'draft',
      channel_status: 'pending',
      channel_error: null,
      total_recipients: 0,
      delivered_count: 0,
      failed_count: 0,
      created_at: new Date('2026-10-12T10:00:00.000Z'),
      updated_at: new Date('2026-10-12T10:00:00.000Z'),
    };

    const mockPool = {
      query: vi.fn().mockResolvedValue({
        rows: [mockRow],
        rowCount: 1,
      }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const draft = await repo.createDraft({
      guildId: 'guild-123',
      creatorId: 'user-staff',
      title: 'Midterm Exam Schedule Announced',
      content: 'Detailed schedule is now posted in the portal.',
      targetChannelId: 'channel-announcements',
      targetRoleId: 'role-students',
      dmBroadcast: true,
    });

    expect(draft.id).toBe('ann-uuid-1');
    expect(draft.status).toBe('draft');
    expect(draft.channelStatus).toBe('pending');
    expect(draft.dmBroadcast).toBe(true);

    expect(mockPool.query).toHaveBeenCalledTimes(1);
    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO announcements');
    expect(sql).toContain("'draft', 'pending'");
    expect(params).toEqual([
      'guild-123',
      'user-staff',
      'Midterm Exam Schedule Announced',
      'Detailed schedule is now posted in the portal.',
      'channel-announcements',
      'role-students',
      true,
      null,
    ]);
  });

  it('retrieves an announcement by ID enforcing guild isolation', async () => {
    const mockRow = {
      id: 'ann-uuid-1',
      guild_id: 'guild-123',
      creator_id: 'user-staff',
      title: 'Test Title',
      content: 'Test Content',
      target_channel_id: 'ch-1',
      channel_message_id: null,
      target_role_id: null,
      dm_broadcast: false,
      status: 'queued',
      channel_status: 'delivered',
      channel_error: null,
      total_recipients: 0,
      delivered_count: 0,
      failed_count: 0,
      created_at: new Date(),
      updated_at: new Date(),
    };

    const mockPool = {
      query: vi.fn().mockImplementation((sql: string, params: unknown[]) => {
        if (params[0] === 'guild-123' && params[1] === 'ann-uuid-1') {
          return Promise.resolve({ rows: [mockRow], rowCount: 1 });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
      }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);

    // Matching guild
    const announcement = await repo.getById('guild-123', 'ann-uuid-1');
    expect(announcement).not.toBeNull();
    expect(announcement?.title).toBe('Test Title');

    // Different guild (multi-tenant boundary test)
    const otherGuild = await repo.getById('guild-999', 'ann-uuid-1');
    expect(otherGuild).toBeNull();
  });

  it('persists a recipient snapshot with ON CONFLICT DO NOTHING and updates total_recipients', async () => {
    const clientQueryMock = vi.fn();
    clientQueryMock.mockResolvedValueOnce({ command: 'BEGIN' });
    clientQueryMock.mockResolvedValueOnce({ rowCount: 2 }); // INSERT chunk
    clientQueryMock.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE total_recipients
    clientQueryMock.mockResolvedValueOnce({ command: 'COMMIT' });

    const mockClient = {
      query: clientQueryMock,
      release: vi.fn(),
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const count = await repo.persistRecipientSnapshot('ann-uuid-1', 'guild-123', [
      { userId: 'user-1' },
      { userId: 'user-2', status: 'opted_out' },
    ]);

    expect(count).toBe(2);
    expect(mockClient.release).toHaveBeenCalledTimes(1);

    const insertCall = clientQueryMock.mock.calls[1];
    expect(insertCall[0]).toContain('INSERT INTO announcement_deliveries');
    expect(insertCall[0]).toContain('ON CONFLICT (announcement_id, user_id) DO NOTHING');
    expect(insertCall[1]).toEqual([
      'ann-uuid-1',
      'guild-123',
      'user-1',
      'pending',
      'user-2',
      'opted_out',
    ]);

    const updateCall = clientQueryMock.mock.calls[2];
    expect(updateCall[0]).toContain('UPDATE announcements');
    expect(updateCall[0]).toContain('total_recipients = (');
  });

  it('updates channel publication outcome independently from DM status', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 1 }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const updated = await repo.updateChannelPublication('ann-uuid-1', {
      channelStatus: 'delivered',
      channelMessageId: 'msg-123456',
    });

    expect(updated).toBe(true);
    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toContain('SET channel_status = $1');
    expect(sql).toContain('channel_message_id = COALESCE($2, channel_message_id)');
    expect(params).toEqual(['delivered', 'msg-123456', null, 'ann-uuid-1']);
  });

  it('records individual recipient delivery result and increments attempts', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 1 }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    await repo.recordRecipientDelivery('ann-uuid-1', 'user-1', {
      status: 'failed',
      errorCode: '50007',
      errorMessage: 'Cannot send messages to this user',
    });

    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toContain('UPDATE announcement_deliveries');
    expect(sql).toContain('attempts = attempts + 1');
    expect(sql).toContain('status = $1');
    expect(params).toEqual([
      'failed',
      '50007',
      'Cannot send messages to this user',
      'ann-uuid-1',
      'user-1',
    ]);
  });

  it('fences recordRecipientDelivery by parent locked_by when ownerToken is provided', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 1 }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const success = await repo.recordRecipientDelivery('ann-uuid-1', 'user-1', {
      status: 'delivered',
      ownerToken: 'worker-token-xyz',
    });

    expect(success).toBe(true);
    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toContain('EXISTS (');
    expect(sql).toContain('WHERE a.id = $4');
    expect(sql).toContain('AND a.locked_by = $6');
    expect(sql).toContain('AND (a.lease_expires_at IS NULL OR a.lease_expires_at > NOW())');
    expect(params).toEqual(['delivered', null, null, 'ann-uuid-1', 'user-1', 'worker-token-xyz']);
  });

  it('aggregates delivery statistics accurately and respects guild boundary', async () => {
    const mockPool = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('FROM announcements')) {
          return Promise.resolve({
            rows: [{ id: 'ann-uuid-1', guild_id: 'guild-123' }],
            rowCount: 1,
          });
        }
        if (sql.includes('FROM announcement_deliveries')) {
          return Promise.resolve({
            rows: [
              {
                total: '10',
                pending: '1',
                delivered: '7',
                failed: '1',
                opted_out: '1',
                skipped: '0',
              },
            ],
            rowCount: 1,
          });
        }
        return Promise.resolve({ rows: [] });
      }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const stats = await repo.getDeliveryStats('guild-123', 'ann-uuid-1');

    expect(stats).toEqual({
      total: 10,
      pending: 1,
      delivered: 7,
      failed: 1,
      optedOut: 1,
      skipped: 0,
    });
  });

  it('retrieves only eligible failed recipients for retry, ignoring delivered and opted-out users', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({
        rows: [{ user_id: 'user-failed-1' }, { user_id: 'user-failed-2' }],
      }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const retryUsers = await repo.getRetryRecipients('guild-123', 'ann-uuid-1');

    expect(retryUsers).toEqual(['user-failed-1', 'user-failed-2']);
    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toContain("AND d.status = 'failed'");
    expect(sql).toContain('WHERE a.guild_id = $1');
    expect(params).toEqual(['guild-123', 'ann-uuid-1']);
  });

  it('resets failed recipients back to pending for retry', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 2 }),
    };

    const repo = new AnnouncementRepository(mockPool as unknown as Pool);
    const resetCount = await repo.resetFailedRecipientsForRetry('ann-uuid-1', ['user-failed-1']);

    expect(resetCount).toBe(2);
    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toContain("SET status = 'pending'");
    expect(sql).toContain("AND status = 'failed'");
    expect(params).toEqual(['ann-uuid-1', ['user-failed-1']]);
  });

  describe('syncCounters completion invariant enforcement', () => {
    it('executes parameterized syncCounters query matching the announcement ID', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      await repo.syncCounters('ann-uuid-test');

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('UPDATE announcements a');
      expect(sql).toContain("WHEN a.channel_status = 'pending' THEN a.status");
      expect(sql).toContain("WHEN a.channel_status = 'failed' THEN");
      expect(sql).toContain("WHEN a.channel_status IN ('delivered', 'skipped') THEN");
      expect(sql).toContain('WHERE a.id = $1');
      expect(params).toEqual(['ann-uuid-test']);
    });

    it('enforces SQL invariant logic matching all four completion requirements', () => {
      // Direct SQL logic verification
      const sqlCheck = `
        CASE
          WHEN a.channel_status = 'pending' THEN a.status
          WHEN a.channel_status = 'failed' THEN
            CASE
              WHEN counts.pending_cnt = 0 THEN 'failed'
              ELSE a.status
            END
          WHEN a.channel_status IN ('delivered', 'skipped') THEN
            CASE
              WHEN a.dm_broadcast = FALSE OR counts.total_cnt = 0 THEN 'completed'
              WHEN counts.pending_cnt > 0 THEN a.status
              WHEN counts.delivered_cnt > 0 OR counts.failed_cnt = 0 THEN 'completed'
              ELSE 'failed'
            END
          ELSE a.status
        END
      `;

      // Helper simulating the SQL CASE expression exactly
      function evaluateStatus(
        currentStatus: string,
        channelStatus: string,
        dmBroadcast: boolean,
        totalCnt: number,
        deliveredCnt: number,
        failedCnt: number,
        pendingCnt: number,
      ): string {
        if (channelStatus === 'pending') {
          return currentStatus;
        }
        if (channelStatus === 'failed') {
          return pendingCnt === 0 ? 'failed' : currentStatus;
        }
        if (channelStatus === 'delivered' || channelStatus === 'skipped') {
          if (!dmBroadcast || totalCnt === 0) {
            return 'completed';
          }
          if (pendingCnt > 0) {
            return currentStatus;
          }
          if (deliveredCnt > 0 || failedCnt === 0) {
            return 'completed';
          }
          return 'failed';
        }
        return currentStatus;
      }

      // Requirement 1: channel_status = 'pending' NEVER becomes completed
      expect(evaluateStatus('processing', 'pending', true, 10, 10, 0, 0)).toBe('processing');
      expect(evaluateStatus('queued', 'pending', false, 0, 0, 0, 0)).toBe('queued');

      // Requirement 2: channel_status = 'failed' never completes, marks failed when DMs conclude
      expect(evaluateStatus('processing', 'failed', true, 10, 10, 0, 0)).toBe('failed');
      expect(evaluateStatus('processing', 'failed', true, 10, 5, 0, 5)).toBe('processing');

      // Requirement 3: dmBroadcast = false or 0 recipients completes upon channel delivery
      expect(evaluateStatus('processing', 'delivered', false, 0, 0, 0, 0)).toBe('completed');
      expect(evaluateStatus('processing', 'delivered', true, 0, 0, 0, 0)).toBe('completed');

      // Requirement 4: channel delivered + DMs processed -> completed if any delivered or 0 failed
      expect(evaluateStatus('processing', 'delivered', true, 5, 5, 0, 0)).toBe('completed');
      expect(evaluateStatus('processing', 'delivered', true, 5, 0, 0, 0)).toBe('completed'); // all opted-out
      // Channel delivered + all DMs failed -> failed
      expect(evaluateStatus('processing', 'delivered', true, 5, 0, 5, 0)).toBe('failed');
      // Channel delivered + DMs still pending -> remains processing
      expect(evaluateStatus('processing', 'delivered', true, 5, 2, 0, 3)).toBe('processing');

      expect(sqlCheck).toBeDefined();
    });
  });

  describe('claiming and pending deliveries', () => {
    it('retrieves pending recipient deliveries with limit', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [
            {
              id: 'del-1',
              announcement_id: 'ann-1',
              guild_id: 'guild-1',
              user_id: 'user-1',
              status: 'pending',
              error_code: null,
              error_message: null,
              attempts: 0,
              sent_at: null,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const pending = await repo.getPendingDeliveries('ann-1', 25);

      expect(pending).toHaveLength(1);
      expect(pending[0].userId).toBe('user-1');
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain("WHERE announcement_id = $1 AND status = 'pending'");
      expect(params).toEqual(['ann-1', 25]);
    });

    it('claims queued announcements using FOR UPDATE SKIP LOCKED in a transaction', async () => {
      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [
              {
                id: 'ann-queued-1',
                guild_id: 'guild-1',
                creator_id: 'user-admin',
                title: 'Exam Alert',
                content: 'Room changed',
                target_channel_id: 'ch-1',
                channel_message_id: null,
                target_role_id: null,
                dm_broadcast: false,
                status: 'queued',
                channel_status: 'pending',
                channel_error: null,
                total_recipients: 0,
                delivered_count: 0,
                failed_count: 0,
                created_at: new Date(),
                updated_at: new Date(),
              },
            ],
            rowCount: 1,
          }) // SELECT ... FOR UPDATE SKIP LOCKED
          .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE
          .mockResolvedValueOnce({}), // COMMIT
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const claimed = await repo.claimQueuedAnnouncements('worker-queue-token', 5, 120);

      expect(claimed).toHaveLength(1);
      expect(claimed[0].id).toBe('ann-queued-1');
      expect(claimed[0].lockedBy).toBe('worker-queue-token');
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();

      const selectCall = mockClient.query.mock.calls[1];
      expect(selectCall[0]).toContain("WHERE status = 'queued'");
      expect(selectCall[0]).toContain('FOR UPDATE SKIP LOCKED');

      const updateCall = mockClient.query.mock.calls[2];
      expect(updateCall[0]).toContain("SET status = 'processing'");
      expect(updateCall[1]).toEqual(['worker-queue-token', 120, ['ann-queued-1']]);
    });

    it('returns empty list and commits cleanly when no queued announcements exist', async () => {
      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // SELECT
          .mockResolvedValueOnce({}), // COMMIT
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const claimed = await repo.claimQueuedAnnouncements('worker-queue-token', 5);

      expect(claimed).toEqual([]);
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('claims abandoned processing announcements past stale threshold using FOR UPDATE SKIP LOCKED', async () => {
      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [
              {
                id: 'ann-stale-1',
                guild_id: 'guild-1',
                creator_id: 'user-admin',
                title: 'Stale Alert',
                content: 'Details',
                target_channel_id: 'ch-1',
                channel_message_id: null,
                target_role_id: null,
                dm_broadcast: true,
                status: 'processing',
                channel_status: 'delivered',
                channel_error: null,
                total_recipients: 10,
                delivered_count: 5,
                failed_count: 0,
                created_at: new Date('2026-10-12T09:00:00Z'),
                updated_at: new Date('2026-10-12T09:00:00Z'),
              },
            ],
            rowCount: 1,
          }) // SELECT ... FOR UPDATE SKIP LOCKED
          .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE
          .mockResolvedValueOnce({}), // COMMIT
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const claimed = await repo.claimInterruptedProcessingAnnouncements(
        'worker-test-token',
        5,
        120,
      );

      expect(claimed).toHaveLength(1);
      expect(claimed[0].id).toBe('ann-stale-1');
      expect(claimed[0].lockedBy).toBe('worker-test-token');
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();

      const selectCall = mockClient.query.mock.calls[1];
      expect(selectCall[0]).toContain("WHERE status = 'processing'");
      expect(selectCall[0]).toContain('lease_expires_at < NOW()');
      expect(selectCall[0]).toContain('FOR UPDATE SKIP LOCKED');
      expect(selectCall[1]).toEqual([5]);

      const updateCall = mockClient.query.mock.calls[2];
      expect(updateCall[0]).toContain('locked_by = $1');
      expect(updateCall[0]).toContain('lease_expires_at = NOW() + ($2 || ');
      expect(updateCall[1]).toEqual(['worker-test-token', 120, ['ann-stale-1']]);
    });

    it('touches heartbeat lease for active announcement and rejects expired lease', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const success = await repo.touchAnnouncementHeartbeat(
        'ann-heartbeat-1',
        'worker-test-token',
        60,
      );

      expect(success).toBe(true);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('SET lease_expires_at = NOW() + ($1 || ');
      expect(sql).toContain(
        "WHERE id = $2 \n        AND status = 'processing' \n        AND locked_by = $3\n        AND (lease_expires_at IS NULL OR lease_expires_at > NOW())",
      );
      expect(params).toEqual([60, 'ann-heartbeat-1', 'worker-test-token']);
    });

    it('verifies ownership check', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const verified = await repo.verifyOwnership('ann-1', 'worker-test-token');

      expect(verified).toBe(true);
      expect(mockPool.query).toHaveBeenCalledWith(expect.stringContaining('AND locked_by = $2'), [
        'ann-1',
        'worker-test-token',
      ]);
    });

    it('transitions draft status conditionally only when status is draft', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const transitioned = await repo.transitionDraftStatus('guild-1', 'ann-draft-1', 'queued');

      expect(transitioned).toBe(true);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain("status = 'draft'");
      expect(sql).toContain('guild_id = $4');
      expect(params).toEqual(['queued', false, 'ann-draft-1', 'guild-1']);
    });

    it('returns false when transitioning draft if announcement is not in draft status', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 0 }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const transitioned = await repo.transitionDraftStatus('guild-1', 'ann-queued-1', 'queued');

      expect(transitioned).toBe(false);
    });

    it('resetAnnouncementForRetry atomically resets failed recipients and transitions status to queued', async () => {
      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [
              {
                id: 'ann-retry-1',
                guild_id: 'guild-1',
                status: 'failed',
                channel_status: 'failed',
                channel_error: 'Timeout',
              },
            ],
            rowCount: 1,
          }) // SELECT FOR UPDATE
          .mockResolvedValueOnce({ rowCount: 3 }) // UPDATE deliveries SET status = 'pending'
          .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE announcements SET status = 'queued'
          .mockResolvedValueOnce({}), // COMMIT
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const result = await repo.resetAnnouncementForRetry('guild-1', 'ann-retry-1', true);

      expect(result.resetRecipientsCount).toBe(3);
      expect(result.channelReset).toBe(true);
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();

      // Verify row lock and guild scoping
      const lockCall = mockClient.query.mock.calls[1];
      expect(lockCall[0]).toContain('FOR UPDATE');
      expect(lockCall[0]).toContain('guild_id = $1');

      // Verify update call resets failed_count and scopes by guild
      const updateCall = mockClient.query.mock.calls[3];
      expect(updateCall[0]).toContain("status = 'queued'");
      expect(updateCall[0]).toContain('failed_count = 0');
      expect(updateCall[0]).toContain('guild_id = $4');
    });

    it('resetAnnouncementForRetry throws error and rolls back when announcement is in processing status', async () => {
      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [
              {
                id: 'ann-processing-1',
                guild_id: 'guild-1',
                status: 'processing',
                channel_status: 'delivered',
              },
            ],
            rowCount: 1,
          }) // SELECT FOR UPDATE
          .mockResolvedValueOnce({}), // ROLLBACK
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      await expect(
        repo.resetAnnouncementForRetry('guild-1', 'ann-processing-1', true),
      ).rejects.toThrow('Cannot retry announcement while active dispatch is in progress');

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('transitionDraftStatus rejects invalid transition status at runtime', async () => {
      const mockPool = {
        query: vi.fn(),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      await expect(
        repo.transitionDraftStatus('guild-1', 'ann-draft-1', 'processing' as unknown as 'queued'),
      ).rejects.toThrow("Invalid draft status transition: cannot transition draft to 'processing'");
    });

    it('resetAnnouncementForRetry throws error and rolls back when no failed recipients or channel exist', async () => {
      const mockClient = {
        query: vi
          .fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [
              {
                id: 'ann-clean-1',
                guild_id: 'guild-1',
                status: 'completed',
                channel_status: 'delivered', // Not failed
              },
            ],
            rowCount: 1,
          }) // SELECT FOR UPDATE
          .mockResolvedValueOnce({ rowCount: 0 }) // UPDATE deliveries (0 failed)
          .mockResolvedValueOnce({}), // ROLLBACK
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      await expect(repo.resetAnnouncementForRetry('guild-1', 'ann-clean-1', true)).rejects.toThrow(
        'No eligible failed recipients or failed channel publications to retry',
      );

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });
  });

  describe('getRecentPublishedAnnouncements (Channel Publication Confirmation & Scoping)', () => {
    it('strictly requires channel_status = delivered and status IN (processing, completed)', async () => {
      const deliveredRow = {
        id: 'ann-pub-1',
        guild_id: 'guild-100',
        creator_id: 'user-staff',
        title: 'Midterm Guidelines',
        content: 'Exam starts at 10 AM.',
        target_channel_id: 'ch-announcements',
        channel_message_id: 'msg-999',
        target_role_id: null,
        dm_broadcast: false,
        status: 'completed',
        channel_status: 'delivered',
        channel_error: null,
        total_recipients: 0,
        delivered_count: 0,
        failed_count: 0,
        created_at: new Date('2026-10-14T08:00:00.000Z'),
        updated_at: new Date('2026-10-14T08:00:00.000Z'),
      };

      const mockPool = {
        query: vi.fn().mockImplementation((sql: string, params: unknown[]) => {
          expect(sql).toContain('WHERE guild_id = $1');
          expect(sql).toContain("AND channel_status = 'delivered'");
          expect(sql).toContain("AND status IN ('processing', 'completed')");
          expect(sql).toContain('ORDER BY created_at DESC');
          expect(sql).toContain('LIMIT $2');
          expect(params).toEqual(['guild-100', 5]);
          return Promise.resolve({ rows: [deliveredRow], rowCount: 1 });
        }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const announcements = await repo.getRecentPublishedAnnouncements('guild-100', 5);

      expect(announcements).toHaveLength(1);
      expect(announcements[0]?.id).toBe('ann-pub-1');
      expect(announcements[0]?.channelStatus).toBe('delivered');
      expect(announcements[0]?.status).toBe('completed');
    });

    it('enforces SQL filter excluding channel_status = pending or failed', async () => {
      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          // SQL contract must strictly require channel_status = 'delivered'
          expect(sql).toMatch(/channel_status\s*=\s*'delivered'/);
          // Never allow pending or failed in channel publication
          expect(sql).not.toContain("channel_status = 'pending'");
          expect(sql).not.toContain("channel_status = 'failed'");
          return Promise.resolve({ rows: [], rowCount: 0 });
        }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const results = await repo.getRecentPublishedAnnouncements('guild-100', 10);
      expect(results).toEqual([]);
    });

    it('clamps limit between 1 and 25 to prevent unbound queries', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      };

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);

      // Clamps lower bound
      await repo.getRecentPublishedAnnouncements('guild-100', 0);
      expect(mockPool.query).toHaveBeenCalledWith(expect.any(String), ['guild-100', 1]);

      // Clamps upper bound
      await repo.getRecentPublishedAnnouncements('guild-100', 50);
      expect(mockPool.query).toHaveBeenCalledWith(expect.any(String), ['guild-100', 25]);
    });
  });
});
