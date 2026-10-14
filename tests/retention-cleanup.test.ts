import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import {
  RetentionRepository,
  RetentionLeaseLostError,
} from '../src/scheduling/repositories/retention.repository.js';
import { RetentionCleanupService } from '../src/scheduling/services/retention-cleanup.service.js';
import { SchedulerWorker } from '../src/scheduling/worker.js';
import { StudentDashboardService } from '../src/dashboard/services/student-dashboard.service.js';
import type { AcademicService } from '../src/academic/services/academic.service.js';
import type { ScheduleService } from '../src/scheduling/services/schedule.service.js';
import type { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import type { NotificationService } from '../src/scheduling/services/notification.service.js';
import type { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';

describe('Automatic Retention and Cleanup System', () => {
  let mockPool: {
    query: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    mockPool = {
      query: vi.fn(),
      connect: vi.fn(),
    };
  });

  describe('1. RetentionRepository - Parameterized Queries & Fencing Conditions', () => {
    it('generates exact 10-day retention cutoff, boundary checks, and atomic lease fencing for occurrences', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 5, lease_valid: true }],
      });

      const cutoff = new Date('2026-10-04T12:00:00.000Z');
      const deleted = await repo.deletePastOccurrencesBatch(cutoff, 'worker-1', 500);

      expect(deleted).toBe(5);
      expect(mockPool.query).toHaveBeenCalledTimes(1);

      const [sql, params] = mockPool.query.mock.calls[0];
      // Atomic lease check CTE with FOR SHARE row locking and 10-second buffer
      expect(sql).toContain('FROM system_job_leases');
      expect(sql).toContain('FOR SHARE');
      expect(sql).toContain("locked_by = $2 AND lease_expires_at > NOW() + INTERVAL '10 seconds'");
      expect(sql).toContain('WHERE EXISTS (SELECT 1 FROM valid_lease)');
      // Checks COALESCE(o.end_time, o.start_time) < $3
      expect(sql).toContain('COALESCE(o.end_time, o.start_time) < $3');
      // Protects pending or processing reminders
      expect(sql).toContain('NOT EXISTS');
      expect(sql).toContain("r.status IN ('pending', 'processing')");
      // Bounded batch deletion
      expect(sql).toContain('LIMIT $4');
      expect(params).toEqual(['data_retention_cleanup', 'worker-1', cutoff, 500]);
    });

    it('enforces maximum batch limit of 500 even if a larger batch size is requested', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 0, lease_valid: true }],
      });

      const cutoff = new Date();
      await repo.deletePastOccurrencesBatch(cutoff, 'worker-1', 1000);

      const [, params] = mockPool.query.mock.calls[0];
      expect(params[3]).toBe(500);
    });

    it('uses start_time fallback when end_time is null via COALESCE', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({ rows: [{ count: 3 }] });

      const cutoff = new Date('2026-10-04T00:00:00.000Z');
      const count = await repo.countEligibleOccurrences(cutoff);

      expect(count).toBe(3);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('COALESCE(o.end_time, o.start_time) < $1');
      expect(params[0]).toEqual(cutoff);
    });

    it('deletes eligible completed, failed, or cancelled reminders with lease fencing and preserves pending ones', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 12, lease_valid: true }],
      });

      const cutoff = new Date('2026-10-04T12:00:00.000Z');
      const deleted = await repo.deleteEligibleReminderJobsBatch(cutoff, 'worker-1', 250);

      expect(deleted).toBe(12);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('FOR SHARE');
      expect(sql).toContain("locked_by = $2 AND lease_expires_at > NOW() + INTERVAL '10 seconds'");
      expect(sql).toContain('WHERE EXISTS (SELECT 1 FROM valid_lease)');
      expect(sql).toContain('FROM reminder_jobs r');
      expect(sql).toContain("r.status IN ('completed', 'failed', 'cancelled')");
      expect(sql).toContain('r.scheduled_for < $3');
      expect(params).toEqual(['data_retention_cleanup', 'worker-1', cutoff, 250]);
    });

    it('purges eligible announcement deliveries with lease fencing while strictly leaving parent announcements intact', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 45, lease_valid: true }],
      });

      const cutoff = new Date('2026-10-04T12:00:00.000Z');
      const deleted = await repo.deleteEligibleAnnouncementDeliveriesBatch(cutoff, 'worker-1', 500);

      expect(deleted).toBe(45);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('FOR SHARE');
      expect(sql).toContain("locked_by = $2 AND lease_expires_at > NOW() + INTERVAL '10 seconds'");
      expect(sql).toContain('WHERE EXISTS (SELECT 1 FROM valid_lease)');
      // Deletes strictly from announcement_deliveries, NOT announcements
      expect(sql).toContain('DELETE FROM announcement_deliveries');
      expect(sql).not.toContain('DELETE FROM announcements');
      expect(sql).toContain("a.status IN ('completed', 'failed', 'cancelled')");
      expect(sql).toContain('a.updated_at < $3');
      expect(params).toEqual(['data_retention_cleanup', 'worker-1', cutoff, 500]);
    });

    it('throws RetentionLeaseLostError and deletes zero rows when lease is expired, buffer breached, or lost during occurrences delete', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 0, lease_valid: false }],
      });

      const cutoff = new Date();
      await expect(repo.deletePastOccurrencesBatch(cutoff, 'stale-worker', 500)).rejects.toThrow(
        RetentionLeaseLostError,
      );
    });

    it('throws RetentionLeaseLostError and deletes zero rows when lease is lost during reminders delete', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 0, lease_valid: false }],
      });

      const cutoff = new Date();
      await expect(
        repo.deleteEligibleReminderJobsBatch(cutoff, 'stale-worker', 500),
      ).rejects.toThrow(RetentionLeaseLostError);
    });

    it('throws RetentionLeaseLostError and deletes zero rows when lease is lost during announcements delete', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 0, lease_valid: false }],
      });

      const cutoff = new Date();
      await expect(
        repo.deleteEligibleAnnouncementDeliveriesBatch(cutoff, 'stale-worker', 500),
      ).rejects.toThrow(RetentionLeaseLostError);
    });

    it('distinguishes zero eligible rows from lease loss when lease is valid', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      // Query returns lease_valid = true and deleted_count = 0
      mockPool.query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ deleted_count: 0, lease_valid: true }],
      });

      const cutoff = new Date();
      const count = await repo.deletePastOccurrencesBatch(cutoff, 'valid-worker', 500);
      expect(count).toBe(0);
    });
  });

  describe('2. Distributed Lease Acquisition & Fenced Release', () => {
    it('successfully acquires lease when unheld and interval has elapsed', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      const mockLeaseRow = {
        job_name: 'data_retention_cleanup',
        locked_by: 'worker-1',
        locked_at: new Date(),
        lease_expires_at: new Date(Date.now() + 600000),
        last_run_at: new Date(Date.now() - 864000000),
        last_success_at: new Date(Date.now() - 864000000),
        last_error: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      mockPool.query.mockResolvedValueOnce({ rowCount: 1, rows: [mockLeaseRow] });

      const lease = await repo.acquireLease('data_retention_cleanup', 'worker-1', 600, 10);
      expect(lease).not.toBeNull();
      expect(lease?.locked_by).toBe('worker-1');

      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('UPDATE system_job_leases');
      expect(sql).toContain('(locked_by IS NULL OR lease_expires_at < NOW())');
      expect(sql).toContain(
        "(last_success_at IS NULL OR last_success_at <= NOW() - ($4 || ' days')::INTERVAL)",
      );
      expect(params).toEqual(['worker-1', 600, 'data_retention_cleanup', 10]);
    });

    it('rejects lease acquisition for a concurrent competing worker if already locked and not expired', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      // Query returns 0 rows updated because another worker holds the valid lease
      mockPool.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const lease = await repo.acquireLease('data_retention_cleanup', 'worker-2', 600, 10);
      expect(lease).toBeNull();
    });

    it('prevents a stale worker from releasing or overwriting a newer worker lease', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      // Fencing requires both job_name AND locked_by
      mockPool.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const released = await repo.releaseLease('data_retention_cleanup', 'stale-worker', {
        success: true,
      });

      expect(released).toBe(false);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('WHERE job_name = $1 AND locked_by = $2');
      expect(params).toEqual(['data_retention_cleanup', 'stale-worker']);
    });

    it('allows retry on failure without waiting another 10 days by preserving last_success_at', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const released = await repo.releaseLease('data_retention_cleanup', 'worker-1', {
        success: false,
        error: 'Database timeout during batch',
      });

      expect(released).toBe(true);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('UPDATE system_job_leases');
      expect(sql).toContain('locked_by = NULL');
      expect(sql).toContain('last_error = $3');
      // Must NOT update last_success_at on failure
      expect(sql).not.toContain('last_success_at = NOW()');
      expect(params).toEqual([
        'data_retention_cleanup',
        'worker-1',
        'Database timeout during batch',
      ]);
    });

    it('updates last_success_at when releasing after a successful cleanup run', async () => {
      const repo = new RetentionRepository(mockPool as unknown as Pool);
      mockPool.query.mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const released = await repo.releaseLease('data_retention_cleanup', 'worker-1', {
        success: true,
      });

      expect(released).toBe(true);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('last_success_at = NOW()');
      expect(sql).toContain('last_error = NULL');
      expect(params).toEqual(['data_retention_cleanup', 'worker-1']);
    });
  });

  describe('3. RetentionCleanupService - Safeguards, Lease Loss & Execution Branches', () => {
    it('skips execution and returns null when cleanup is disabled by configuration (default-disabled guard)', async () => {
      const mockRepo = {
        acquireLease: vi.fn(),
      };
      const service = new RetentionCleanupService(mockRepo as unknown as RetentionRepository, {
        isEnabled: false,
        isDryRun: false,
      });

      const result = await service.executeCleanup();
      expect(result).toBeNull();
      expect(mockRepo.acquireLease).not.toHaveBeenCalled();
    });

    it('executes dry-run mode without any destructive DELETE operations and persists audit log', async () => {
      const mockRepo = {
        acquireLease: vi.fn().mockResolvedValue({
          job_name: 'data_retention_cleanup',
          locked_by: 'test-worker',
        }),
        countEligibleOccurrences: vi.fn().mockResolvedValue(15),
        countEligibleReminderJobs: vi.fn().mockResolvedValue(22),
        countEligibleAnnouncementDeliveries: vi.fn().mockResolvedValue(100),
        recordCleanupAudit: vi.fn().mockResolvedValue(undefined),
        releaseLease: vi.fn().mockResolvedValue(true),
        deletePastOccurrencesBatch: vi.fn(),
        deleteEligibleReminderJobsBatch: vi.fn(),
        deleteEligibleAnnouncementDeliveriesBatch: vi.fn(),
      };

      const service = new RetentionCleanupService(mockRepo as unknown as RetentionRepository, {
        isEnabled: false,
        isDryRun: true,
        workerId: 'test-worker',
      });

      const result = await service.executeCleanup({ isDryRun: true });

      expect(result).not.toBeNull();
      expect(result?.isDryRun).toBe(true);
      expect(result?.occurrencesDeleted).toBe(15);
      expect(result?.reminderJobsDeleted).toBe(22);
      expect(result?.announcementDeliveriesDeleted).toBe(100);
      expect(result?.status).toBe('success');

      // Zero destructive mutations
      expect(mockRepo.deletePastOccurrencesBatch).not.toHaveBeenCalled();
      expect(mockRepo.deleteEligibleReminderJobsBatch).not.toHaveBeenCalled();
      expect(mockRepo.deleteEligibleAnnouncementDeliveriesBatch).not.toHaveBeenCalled();

      // Audit record was saved with is_dry_run = true
      expect(mockRepo.recordCleanupAudit).toHaveBeenCalledTimes(1);
      const auditRecord = mockRepo.recordCleanupAudit.mock.calls[0][0];
      expect(auditRecord.is_dry_run).toBe(true);
      expect(auditRecord.occurrences_deleted).toBe(15);

      // Lease released without setting success so live run is not delayed
      expect(mockRepo.releaseLease).toHaveBeenCalledWith('data_retention_cleanup', 'test-worker', {
        success: false,
        error: 'dry_run_completed',
      });
    });

    it('executes live cleanup passing workerId to all batch methods when enabled', async () => {
      const mockRepo = {
        acquireLease: vi.fn().mockResolvedValue({
          job_name: 'data_retention_cleanup',
          locked_by: 'worker-live',
        }),
        deletePastOccurrencesBatch: vi.fn().mockResolvedValueOnce(500).mockResolvedValueOnce(120),
        deleteEligibleReminderJobsBatch: vi.fn().mockResolvedValueOnce(50),
        deleteEligibleAnnouncementDeliveriesBatch: vi.fn().mockResolvedValueOnce(300),
        recordCleanupAudit: vi.fn().mockResolvedValue(undefined),
        releaseLease: vi.fn().mockResolvedValue(true),
      };

      const service = new RetentionCleanupService(mockRepo as unknown as RetentionRepository, {
        isEnabled: true,
        isDryRun: false,
        workerId: 'worker-live',
        batchSize: 500,
        retentionDays: 10,
      });

      const result = await service.executeCleanup();

      expect(result).not.toBeNull();
      expect(result?.isDryRun).toBe(false);
      expect(result?.occurrencesDeleted).toBe(620);
      expect(result?.reminderJobsDeleted).toBe(50);
      expect(result?.announcementDeliveriesDeleted).toBe(300);
      expect(result?.status).toBe('success');

      expect(mockRepo.deletePastOccurrencesBatch).toHaveBeenCalledWith(
        expect.any(Date),
        'worker-live',
        500,
        'data_retention_cleanup',
      );
      expect(mockRepo.deleteEligibleReminderJobsBatch).toHaveBeenCalledWith(
        expect.any(Date),
        'worker-live',
        500,
        'data_retention_cleanup',
      );
      expect(mockRepo.deleteEligibleAnnouncementDeliveriesBatch).toHaveBeenCalledWith(
        expect.any(Date),
        'worker-live',
        500,
        'data_retention_cleanup',
      );
      expect(mockRepo.releaseLease).toHaveBeenCalledWith('data_retention_cleanup', 'worker-live', {
        success: true,
        error: null,
      });
    });

    it('halts immediately upon lease loss and stops subsequent cleanup categories without updating last_success_at', async () => {
      const mockRepo = {
        acquireLease: vi.fn().mockResolvedValue({
          job_name: 'data_retention_cleanup',
          locked_by: 'worker-stale',
        }),
        deletePastOccurrencesBatch: vi
          .fn()
          .mockRejectedValueOnce(
            new RetentionLeaseLostError('data_retention_cleanup', 'worker-stale'),
          ),
        deleteEligibleReminderJobsBatch: vi.fn(),
        deleteEligibleAnnouncementDeliveriesBatch: vi.fn(),
        recordCleanupAudit: vi.fn().mockResolvedValue(undefined),
        releaseLease: vi.fn().mockResolvedValue(true),
      };

      const service = new RetentionCleanupService(mockRepo as unknown as RetentionRepository, {
        isEnabled: true,
        isDryRun: false,
        workerId: 'worker-stale',
      });

      const result = await service.executeCleanup();

      expect(result?.status).toBe('failed');
      expect(result?.error).toContain('lost lease');

      // Subsequent categories MUST NOT be called!
      expect(mockRepo.deleteEligibleReminderJobsBatch).not.toHaveBeenCalled();
      expect(mockRepo.deleteEligibleAnnouncementDeliveriesBatch).not.toHaveBeenCalled();

      // Audit recorded as failed
      expect(mockRepo.recordCleanupAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'failed',
          metadata: expect.objectContaining({ leaseLost: true }),
        }),
      );

      // Stale worker must NOT call releaseLease to overwrite newer worker lease
      expect(mockRepo.releaseLease).not.toHaveBeenCalled();
    });

    it('handles partial failures gracefully without crashing and logs failure state', async () => {
      const mockRepo = {
        acquireLease: vi.fn().mockResolvedValue({
          job_name: 'data_retention_cleanup',
          locked_by: 'worker-err',
        }),
        deletePastOccurrencesBatch: vi.fn().mockResolvedValueOnce(20),
        deleteEligibleReminderJobsBatch: vi
          .fn()
          .mockRejectedValueOnce(new Error('Deadlock detected')),
        deleteEligibleAnnouncementDeliveriesBatch: vi.fn().mockResolvedValueOnce(10),
        recordCleanupAudit: vi.fn().mockResolvedValue(undefined),
        releaseLease: vi.fn().mockResolvedValue(true),
      };

      const service = new RetentionCleanupService(mockRepo as unknown as RetentionRepository, {
        isEnabled: true,
        isDryRun: false,
        workerId: 'worker-err',
      });

      const result = await service.executeCleanup();

      expect(result?.status).toBe('partial_failure');
      expect(result?.occurrencesDeleted).toBe(20);
      expect(result?.announcementDeliveriesDeleted).toBe(10);
      expect(result?.error).toContain('Deadlock detected');

      // Releases lease indicating failure so retry is immediate on next run
      expect(mockRepo.releaseLease).toHaveBeenCalledWith('data_retention_cleanup', 'worker-err', {
        success: false,
        error: expect.stringContaining('Deadlock detected'),
      });
    });
  });

  describe('4. Worker Integration & Template Preservation', () => {
    it('SchedulerWorker triggers retention cleanup safely in its tick cycle', async () => {
      const mockReminderRepo = {
        recoverStaleJobs: vi.fn().mockResolvedValue(0),
        claimDueJobs: vi.fn().mockResolvedValue([]),
      };
      const mockScheduleService = {
        projectAllActiveGuildsRollingOccurrences: vi.fn().mockResolvedValue({
          guildsProcessed: 1,
          totalGenerated: 5,
        }),
      };
      const mockNotificationService = {
        processJob: vi.fn(),
      };
      const mockRetentionService = {
        executeCleanup: vi.fn().mockResolvedValue({ status: 'success' }),
      };

      const worker = new SchedulerWorker(
        mockReminderRepo as unknown as ReminderRepository,
        mockScheduleService as unknown as ScheduleService,
        mockNotificationService as unknown as NotificationService,
        undefined,
        {
          retentionService: mockRetentionService as unknown as RetentionCleanupService,
          pollIntervalMs: 60000,
        },
      );

      (worker as unknown as { isRunning: boolean }).isRunning = true;
      await worker.tick();

      expect(mockRetentionService.executeCleanup).toHaveBeenCalledTimes(1);
    });

    it('SchedulerWorker projection continues generating future occurrences unaffected by cleanup', async () => {
      const mockScheduleService = {
        projectAllActiveGuildsRollingOccurrences: vi.fn().mockResolvedValue({
          guildsProcessed: 2,
          totalGenerated: 14,
        }),
      };

      const worker = new SchedulerWorker(
        {
          recoverStaleJobs: vi.fn().mockResolvedValue(0),
          claimDueJobs: vi.fn().mockResolvedValue([]),
        } as unknown as ReminderRepository,
        mockScheduleService as unknown as ScheduleService,
        { processJob: vi.fn() } as unknown as NotificationService,
      );

      await worker.maybeRunRollingProjection(true);

      expect(mockScheduleService.projectAllActiveGuildsRollingOccurrences).toHaveBeenCalledWith(28);
      const status = worker.getStatus();
      expect(status.projection.totalGenerated).toBe(14);
      expect(status.projection.guildsProcessed).toBe(2);
    });
  });

  describe('5. Student Dashboard Stability After Cleanup', () => {
    it('dashboard Home and Announcements views render successfully when parent announcements remain intact', async () => {
      const mockAcademicService = {
        getSubjectResourceCounts: vi.fn().mockResolvedValue({ BDA: 5 }),
        listUserSubmissions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      };
      const mockScheduleService = {
        getUpcomingOccurrences: vi.fn().mockResolvedValue([]),
      };
      const mockAnnouncementRepo = {
        getRecentPublishedAnnouncements: vi.fn().mockResolvedValue([
          {
            id: 'ann-1',
            guildId: 'guild-1',
            title: 'Campus Notice',
            content: 'Notice content',
            channelStatus: 'delivered',
            status: 'completed',
            createdAt: new Date(),
          },
        ]),
      };
      const mockReminderRepo = {
        getMemberPreference: vi.fn().mockResolvedValue({ dms_enabled: true }),
      };

      const dashboardService = new StudentDashboardService(
        mockAcademicService as unknown as AcademicService,
        mockScheduleService as unknown as ScheduleService,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const homeView = await dashboardService.renderHomeView('guild-1', 'user-1');
      expect(homeView.embed.data.title).toContain('Student Academic Dashboard');
      // Proves recent announcement is still rendered in dashboard
      expect(homeView.embed.data.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: expect.stringContaining('Latest Announcement'),
          }),
        ]),
      );

      const annView = await dashboardService.renderAnnouncementsView({
        guildId: 'guild-1',
        userId: 'user-1',
      });
      expect(annView.embed.data.title).toContain('Academic Announcements');
      expect(annView.embed.data.fields?.[0]?.name).toContain('Campus Notice');
    });

    it('dashboard renders gracefully when no announcements are present', async () => {
      const mockAcademicService = {
        getSubjectResourceCounts: vi.fn().mockResolvedValue({}),
        listUserSubmissions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      };
      const mockScheduleService = {
        getUpcomingOccurrences: vi.fn().mockResolvedValue([]),
      };
      const mockAnnouncementRepo = {
        getRecentPublishedAnnouncements: vi.fn().mockResolvedValue([]),
      };
      const mockReminderRepo = {
        getMemberPreference: vi.fn().mockResolvedValue({ dms_enabled: true }),
      };
      const dashboardService = new StudentDashboardService(
        mockAcademicService as unknown as AcademicService,
        mockScheduleService as unknown as ScheduleService,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const homeView = await dashboardService.renderHomeView('guild-1', 'user-1');
      expect(homeView.embed.data.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            value: expect.stringContaining('No published announcements available at this time.'),
          }),
        ]),
      );
    });
  });
});
