import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type pg from 'pg';
import {
  ChannelType,
  ChatInputCommandInteraction,
  Collection,
  Guild,
  GuildMember,
  PermissionsBitField,
  VoiceState,
} from 'discord.js';
import * as fs from 'fs';
import * as path from 'path';

import { PunishmentRepository } from '../src/punishment/repositories/punishment.repository.js';
import {
  PunishmentService,
  setActivePunishmentService,
} from '../src/punishment/services/punishment.service.js';
import {
  ConsentManager,
  getConsentManager,
} from '../src/punishment/services/consent-manager.js';
import {
  VoicePunishmentRecord,
  CreatePunishmentInput,
  MAX_OVERALL_DURATION_SECONDS,
} from '../src/punishment/types.js';
import { handlePunish } from '../src/commands/punish.js';
import { handlePunishStatus } from '../src/commands/punish-status.js';
import { handlePunishStop } from '../src/commands/punish-stop.js';
import { handlePunishResume } from '../src/commands/punish-resume.js';
import { handlePunishList } from '../src/commands/punish-list.js';

describe('Voice Channel Rotation Punishment System', () => {
  const originalEnv = process.env;
  const sampleOwnerId = '999999999999999999';
  const sampleTargetId = '888888888888888888';
  const sampleGuildId = '777777777777777777';
  const channelAId = '111111111111111111';
  const channelBId = '222222222222222222';
  const channelCId = '333333333333333333';

  let queryMock: ReturnType<typeof vi.fn>;
  let fakeClient: pg.PoolClient;
  let fakePool: pg.Pool;
  let repo: PunishmentRepository;
  let service: PunishmentService;

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv, BOT_OWNER_ID: sampleOwnerId, PUNISHMENT_PILOT_MODE: 'false' };

    queryMock = vi.fn().mockImplementation((queryText: string) => {
      if (typeof queryText === 'string' && queryText.includes('pg_try_advisory_lock')) {
        return Promise.resolve({ rowCount: 1, rows: [{ acquired: true }] });
      }
      if (typeof queryText === 'string' && queryText.includes('pg_advisory_unlock')) {
        return Promise.resolve({ rowCount: 1, rows: [{ unlocked: true }] });
      }
      return Promise.resolve({ rowCount: 1, rows: [] });
    });

    fakeClient = {
      query: queryMock,
      release: vi.fn(),
    } as unknown as pg.PoolClient;

    fakePool = {
      query: queryMock,
      connect: vi.fn().mockResolvedValue(fakeClient),
    } as unknown as pg.Pool;

    repo = new PunishmentRepository(fakePool);
    vi.spyOn(repo, 'checkoutClient').mockResolvedValue(fakeClient);
    vi.spyOn(repo, 'tryAdvisoryLock').mockResolvedValue(true);
    vi.spyOn(repo, 'unlockAdvisoryLock').mockResolvedValue(true);
    vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
    vi.spyOn(repo, 'releaseExecutionLease').mockResolvedValue(true);

    service = new PunishmentService(repo);
    setActivePunishmentService(service);
  });

  afterEach(() => {
    process.env = originalEnv;
    service.stopAllTimers();
    setActivePunishmentService(null);
  });

  // ==========================================
  // 1. Database Migration File Verification
  // ==========================================
  describe('1. Migration File Verification (018)', () => {
    it('verifies 018 migration file exists with correct partial unique index and RLS', () => {
      const migrationPath = path.resolve(
        __dirname,
        '../database/migrations/018_voice_channel_rotation_punishment.sql',
      );
      expect(fs.existsSync(migrationPath)).toBe(true);

      const content = fs.readFileSync(migrationPath, 'utf8');

      // Table names
      expect(content).toContain('CREATE TABLE IF NOT EXISTS public.voice_channel_punishments');
      expect(content).toContain('CREATE TABLE IF NOT EXISTS public.voice_channel_punishment_audit_logs');

      // Partial unique index for active or paused punishments only
      expect(content).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_active_or_paused_voice_punishment');
      expect(content).toContain("WHERE status IN ('active', 'paused');");

      // Check RLS enabled
      expect(content).toContain('ALTER TABLE public.voice_channel_punishments ENABLE ROW LEVEL SECURITY;');
      expect(content).toContain('ALTER TABLE public.voice_channel_punishment_audit_logs ENABLE ROW LEVEL SECURITY;');

      // Privileges revoked
      expect(content).toContain('REVOKE ALL ON TABLE public.voice_channel_punishments FROM anon, authenticated, service_role, PUBLIC;');
      expect(content).toContain('REVOKE ALL ON TABLE public.voice_channel_punishment_audit_logs FROM anon, authenticated, service_role, PUBLIC;');

      // Indexes
      expect(content).toContain('CREATE INDEX IF NOT EXISTS idx_vcp_paused_deadline');
      expect(content).toContain("WHERE status = 'paused';");
    });
  });

  // ==========================================
  // 2. Punishment Repository Operations
  // ==========================================
  describe('2. PunishmentRepository', () => {
    const mockRow = {
      id: 'punish-123',
      guild_id: sampleGuildId,
      target_user_id: sampleTargetId,
      initiating_owner_id: sampleOwnerId,
      ordered_channel_ids: [channelAId, channelBId, channelCId],
      current_channel_index: 0,
      channel_interval_seconds: 120,
      remaining_channel_seconds: 120,
      current_channel_start_timestamp: '2026-11-02T12:00:00.000Z',
      overall_duration_seconds: 360,
      overall_deadline_at: '2026-11-02T12:06:00.000Z',
      status: 'active',
      completion_reason: null,
      created_at: '2026-11-02T12:00:00.000Z',
      updated_at: '2026-11-02T12:00:00.000Z',
    };

    it('creates a new punishment record', async () => {
      queryMock.mockResolvedValueOnce({ rows: [mockRow] });

      const input: CreatePunishmentInput = {
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId, channelCId],
        channelIntervalSeconds: 120,
        overallDurationSeconds: 360,
        overallDeadlineAt: new Date('2026-11-02T12:06:00.000Z'),
      };

      const record = await repo.createPunishment(input);

      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(record.id).toBe('punish-123');
      expect(record.guildId).toBe(sampleGuildId);
      expect(record.targetUserId).toBe(sampleTargetId);
      expect(record.status).toBe('active');
      expect(record.orderedChannelIds).toEqual([channelAId, channelBId, channelCId]);
    });

    it('returns active or paused punishment if present', async () => {
      queryMock.mockResolvedValueOnce({ rows: [mockRow] });

      const res = await repo.getActiveOrPausedPunishment(sampleGuildId, sampleTargetId);
      expect(res).not.toBeNull();
      expect(res?.id).toBe('punish-123');
      expect(res?.status).toBe('active');
    });

    it('returns null if no active or paused punishment exists', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] });

      const res = await repo.getActiveOrPausedPunishment(sampleGuildId, sampleTargetId);
      expect(res).toBeNull();
    });

    it('updates progress to next channel', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      const now = new Date();
      await repo.updateProgress('punish-123', 1, 120, now);

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE voice_channel_punishments'),
        [1, 120, now.toISOString(), 'punish-123'],
      );
    });

    it('pauses punishment and updates remaining dwell time', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      await repo.pausePunishment('punish-123', 75);

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'paused'"),
        [75, 'punish-123'],
      );
    });

    it('resumes punishment and resets current channel start time', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      const resumeTime = new Date();
      await repo.resumePunishment('punish-123', resumeTime);

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'active'"),
        [resumeTime.toISOString(), 'punish-123'],
      );
    });

    it('completes punishment', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      await repo.completePunishment('punish-123');

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'completed'"),
        ['punish-123'],
      );
    });

    it('cancels punishment with reason', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      await repo.cancelPunishment('punish-123', 'owner_cancelled');

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'cancelled'"),
        ['owner_cancelled', 'punish-123'],
      );
    });

    it('records audit log entries', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      await repo.recordAuditLog(
        'punish-123',
        sampleGuildId,
        sampleTargetId,
        sampleOwnerId,
        'start',
        { channelCount: 3 },
      );

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO voice_channel_punishment_audit_logs'),
        ['punish-123', sampleGuildId, sampleTargetId, sampleOwnerId, 'start', JSON.stringify({ channelCount: 3 })],
      );
    });
  });

  // ==========================================
  // 3. Owner Authorization & Security
  // ==========================================
  describe('3. Owner Authorization & Security (verifyOwner)', () => {
    it('allows execution when caller is the verified bot owner', () => {
      process.env.BOT_OWNER_ID = sampleOwnerId;
      expect(service.verifyOwner(sampleOwnerId).authorized).toBe(true);
    });

    it('rejects execution when caller is not the bot owner', () => {
      process.env.BOT_OWNER_ID = sampleOwnerId;
      expect(service.verifyOwner('123456789012345678').authorized).toBe(false);
    });

    it('fails closed when BOT_OWNER_ID is unset or empty', () => {
      delete process.env.BOT_OWNER_ID;
      expect(service.verifyOwner(sampleOwnerId).authorized).toBe(false);
    });
  });

  // ==========================================
  // 4. Channel Discovery & Filtering
  // ==========================================
  describe('4. Channel Discovery & Filtering (discoverEligibleVoiceChannels)', () => {
    it('discovers only eligible voice channels, excluding AFK, stage, and permission-denied channels', () => {
      const channelMap = new Collection<string, unknown>();

      const createMockVoiceChannel = (id: string, name: string, rawPosition: number) => ({
        id,
        name,
        type: ChannelType.GuildVoice,
        rawPosition,
        permissionsFor: () => ({
          has: (perm: bigint) => {
            if (id === 'no-connect-channel' && perm === PermissionsBitField.Flags.Connect) return false;
            if (id === 'no-move-channel' && perm === PermissionsBitField.Flags.MoveMembers) return false;
            return true;
          },
        }),
      });

      channelMap.set(channelAId, createMockVoiceChannel(channelAId, 'Voice Alpha', 2));
      channelMap.set(channelBId, createMockVoiceChannel(channelBId, 'Voice Beta', 1));
      channelMap.set('afk-channel-id', createMockVoiceChannel('afk-channel-id', 'AFK Channel', 0));
      channelMap.set('stage-channel-id', {
        id: 'stage-channel-id',
        name: 'Stage Voice',
        type: ChannelType.GuildStageVoice,
        rawPosition: 3,
        permissionsFor: () => ({ has: () => true }),
      });
      channelMap.set('no-connect-channel', createMockVoiceChannel('no-connect-channel', 'Locked Voice', 4));
      channelMap.set('no-move-channel', createMockVoiceChannel('no-move-channel', 'No Move Voice', 5));

      const mockGuild = {
        id: sampleGuildId,
        afkChannelId: 'afk-channel-id',
        members: {
          me: {
            id: 'bot-id',
          },
        },
        channels: {
          cache: channelMap,
        },
      } as unknown as Guild;

      const eligible = service.discoverEligibleVoiceChannels(mockGuild);

      // Should contain only channelB and channelA (since AFK, stage, locked, and no-move channels are excluded)
      expect(eligible.length).toBe(2);
      // Deterministic sort: rawPosition 1 (Beta) then rawPosition 2 (Alpha)
      expect(eligible[0]?.id).toBe(channelBId);
      expect(eligible[1]?.id).toBe(channelAId);
    });

    it('returns single channel when only 1 is eligible', () => {
      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'Single Voice',
        type: ChannelType.GuildVoice,
        rawPosition: 1,
        permissionsFor: () => ({ has: () => true }),
      });

      const mockGuild = {
        id: sampleGuildId,
        afkChannelId: null,
        members: {
          me: { id: 'bot-id' },
        },
        channels: {
          cache: channelMap,
        },
      } as unknown as Guild;

      const channels = service.discoverEligibleVoiceChannels(mockGuild);
      expect(channels.length).toBe(1);
    });
  });

  // ==========================================
  // 5. Rotation Lifecycle & Duration Cap
  // ==========================================
  describe('5. Rotation Engine Lifecycle & Duration Caps', () => {
    it('enforces maximum overall duration cap of 180 minutes (10800s)', async () => {
      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'Voice A',
        type: ChannelType.GuildVoice,
        rawPosition: 1,
        permissionsFor: () => ({ has: () => true }),
      });
      channelMap.set(channelBId, {
        id: channelBId,
        name: 'Voice B',
        type: ChannelType.GuildVoice,
        rawPosition: 2,
        permissionsFor: () => ({ has: () => true }),
      });

      const mockTarget = {
        id: sampleTargetId,
        displayName: 'TargetUser',
        voice: {
          channelId: channelAId,
          channel: { id: channelAId },
          setChannel: vi.fn().mockResolvedValue(true),
        },
        send: vi.fn().mockResolvedValue(true),
      };

      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        afkChannelId: null,
        members: {
          me: { id: 'bot-id', permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue(mockTarget),
        },
        channels: {
          cache: channelMap,
        },
      } as unknown as Guild;

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO voice_channel_punishments')) {
          return Promise.resolve({
            rows: [
              {
                id: 'punish-max-cap',
                guild_id: sampleGuildId,
                target_user_id: sampleTargetId,
                initiating_owner_id: sampleOwnerId,
                ordered_channel_ids: [channelAId, channelBId],
                current_channel_index: 0,
                channel_interval_seconds: 120,
                remaining_channel_seconds: 120,
                current_channel_start_timestamp: new Date().toISOString(),
                overall_duration_seconds: MAX_OVERALL_DURATION_SECONDS,
                overall_deadline_at: new Date(Date.now() + MAX_OVERALL_DURATION_SECONDS * 1000).toISOString(),
                status: 'active',
                completion_reason: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      // Request 300 minutes (18000s), which exceeds 180 min cap
      const res = await service.startPunishment(
        mockGuild,
        mockTarget as unknown as GuildMember,
        {
          ownerId: sampleOwnerId,
          overallDurationMinutes: 300,
          intervalSeconds: 120,
        },
      );

      expect(res.success).toBe(true);
      expect(res.punishment?.overallDurationSeconds).toBe(MAX_OVERALL_DURATION_SECONDS);
      // Member was moved to first channel
      expect(mockTarget.voice.setChannel).toHaveBeenCalledWith(channelAId);
    });

    it('rejects starting punishment if member is not in voice', async () => {
      const mockTarget = {
        id: sampleTargetId,
        displayName: 'TargetUser',
        voice: { channelId: null, channel: null },
      };

      const mockGuild = {
        id: sampleGuildId,
        members: {
          me: { id: 'bot-id', permissions: { has: () => true } },
        },
        channels: { cache: new Collection() },
      } as unknown as Guild;

      const res = await service.startPunishment(
        mockGuild,
        mockTarget as unknown as GuildMember,
        {
          ownerId: sampleOwnerId,
        },
      );

      expect(res.success).toBe(false);
      expect(res.message).toMatch(/not currently connected to any voice channel/i);
    });

    it('rejects starting punishment if member already has active or paused punishment', async () => {
      const mockTarget = {
        id: sampleTargetId,
        displayName: 'TargetUser',
        voice: { channelId: channelAId, channel: { id: channelAId } },
      };

      const mockGuild = {
        id: sampleGuildId,
        members: {
          me: { id: 'bot-id', permissions: { has: () => true } },
        },
        channels: { cache: new Collection() },
      } as unknown as Guild;

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes("status IN ('active', 'paused')")) {
          return Promise.resolve({
            rows: [
              {
                id: 'existing-punish',
                guild_id: sampleGuildId,
                target_user_id: sampleTargetId,
                initiating_owner_id: sampleOwnerId,
                ordered_channel_ids: [channelAId, channelBId],
                current_channel_index: 0,
                channel_interval_seconds: 120,
                remaining_channel_seconds: 120,
                current_channel_start_timestamp: new Date().toISOString(),
                overall_duration_seconds: 240,
                overall_deadline_at: new Date().toISOString(),
                status: 'active',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const res = await service.startPunishment(
        mockGuild,
        mockTarget as unknown as GuildMember,
        {
          ownerId: sampleOwnerId,
        },
      );

      expect(res.success).toBe(false);
      expect(res.message).toMatch(/already has an active or paused/i);
    });
  });

  // ==========================================
  // 6. Voice State Update & Race Conditions
  // ==========================================
  describe('6. Voice State Update Handling & Disconnect/Reconnect Resilience', () => {
    it('pauses active punishment when target disconnects from voice', async () => {
      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-live',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(Date.now() - 30000), // 30s elapsed
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 210000),
        status: 'active',
        completionReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes("status IN ('active', 'paused')")) {
          return Promise.resolve({
            rows: [
              {
                id: activeRecord.id,
                guild_id: activeRecord.guildId,
                target_user_id: activeRecord.targetUserId,
                initiating_owner_id: activeRecord.initiatingOwnerId,
                ordered_channel_ids: activeRecord.orderedChannelIds,
                current_channel_index: activeRecord.currentChannelIndex,
                channel_interval_seconds: activeRecord.channelIntervalSeconds,
                remaining_channel_seconds: activeRecord.remainingChannelSeconds,
                current_channel_start_timestamp: activeRecord.currentChannelStartTimestamp.toISOString(),
                overall_duration_seconds: activeRecord.overallDurationSeconds,
                overall_deadline_at: activeRecord.overallDeadlineAt.toISOString(),
                status: activeRecord.status,
                completion_reason: null,
                created_at: activeRecord.createdAt.toISOString(),
                updated_at: activeRecord.updatedAt.toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const oldState = {
        channelId: channelAId,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: vi.fn() } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      const newState = {
        channelId: null, // target disconnected!
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: vi.fn() } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      await service.handleVoiceStateUpdate(oldState, newState);

      // Verify pausePunishment was called with remaining seconds
      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'paused'"),
        [expect.any(Number), activeRecord.id],
      );
    });

    it('resumes paused punishment and snaps target back to current channel when they reconnect', async () => {
      const pausedRecord: VoicePunishmentRecord = {
        id: 'punish-paused',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 1, // expected channel is channelB
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 90,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 1000000), // deadline well in future
        status: 'paused',
        completionReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes("status IN ('active', 'paused')")) {
          return Promise.resolve({
            rows: [
              {
                id: pausedRecord.id,
                guild_id: pausedRecord.guildId,
                target_user_id: pausedRecord.targetUserId,
                initiating_owner_id: pausedRecord.initiatingOwnerId,
                ordered_channel_ids: pausedRecord.orderedChannelIds,
                current_channel_index: pausedRecord.currentChannelIndex,
                channel_interval_seconds: pausedRecord.channelIntervalSeconds,
                remaining_channel_seconds: pausedRecord.remainingChannelSeconds,
                current_channel_start_timestamp: pausedRecord.currentChannelStartTimestamp.toISOString(),
                overall_duration_seconds: pausedRecord.overallDurationSeconds,
                overall_deadline_at: pausedRecord.overallDeadlineAt.toISOString(),
                status: pausedRecord.status,
                completion_reason: null,
                created_at: pausedRecord.createdAt.toISOString(),
                updated_at: pausedRecord.updatedAt.toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const oldState = {
        channelId: null,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: setChannelMock } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      // User reconnects to channelA (rogue join)
      const newState = {
        channelId: channelAId,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: setChannelMock } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      await service.handleVoiceStateUpdate(oldState, newState);

      // Verify resumePunishment in DB
      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'active'"),
        [expect.any(String), pausedRecord.id],
      );

      // Verify immediate snapback to channelBId (index 1)
      expect(setChannelMock).toHaveBeenCalledWith(channelBId);
    });

    it('snaps target back when they attempt manual channel switch while active', async () => {
      const activeRecord = {
        id: 'punish-active',
        guild_id: sampleGuildId,
        target_user_id: sampleTargetId,
        initiating_owner_id: sampleOwnerId,
        ordered_channel_ids: [channelAId, channelBId],
        current_channel_index: 0, // expected channel is channelA
        channel_interval_seconds: 120,
        remaining_channel_seconds: 120,
        current_channel_start_timestamp: new Date().toISOString(),
        overall_duration_seconds: 240,
        overall_deadline_at: new Date(Date.now() + 200000).toISOString(),
        status: 'active',
        completion_reason: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes("status IN ('active', 'paused')")) {
          return Promise.resolve({ rows: [activeRecord] });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const oldState = {
        channelId: channelAId,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: setChannelMock } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      // User attempts to switch to channelB
      const newState = {
        channelId: channelBId,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: setChannelMock } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      await service.handleVoiceStateUpdate(oldState, newState);

      // Verify snap back to channelAId
      expect(setChannelMock).toHaveBeenCalledWith(channelAId);
    });

    it('completes punishment if overall deadline has expired when target reconnects', async () => {
      const expiredRecord = {
        id: 'punish-expired',
        guild_id: sampleGuildId,
        target_user_id: sampleTargetId,
        initiating_owner_id: sampleOwnerId,
        ordered_channel_ids: [channelAId, channelBId],
        current_channel_index: 0,
        channel_interval_seconds: 120,
        remaining_channel_seconds: 60,
        current_channel_start_timestamp: new Date(Date.now() - 500000).toISOString(),
        overall_duration_seconds: 240,
        overall_deadline_at: new Date(Date.now() - 10000).toISOString(), // expired in past!
        status: 'paused',
        completion_reason: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && (sql.includes("status IN ('active', 'paused')") || sql.includes('WHERE id = $1'))) {
          return Promise.resolve({ rows: [expiredRecord] });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const oldState = {
        channelId: null,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: setChannelMock } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      const newState = {
        channelId: channelAId,
        member: { id: sampleTargetId, user: { bot: false }, voice: { setChannel: setChannelMock } },
        guild: { id: sampleGuildId },
      } as unknown as VoiceState;

      await service.handleVoiceStateUpdate(oldState, newState);

      // Should complete
      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'completed'"),
        [expiredRecord.id],
      );
      // No snapback needed since punishment is complete
      expect(setChannelMock).not.toHaveBeenCalled();
    });
  });

  // ==========================================
  // 7. Slash Command Handlers & Access Checks
  // ==========================================
  describe('7. Slash Command Handlers (/punish, /punish-status, /punish-stop, /punish-list)', () => {
    function createMockInteraction(options: {
      userId: string;
      optionsData?: Record<string, unknown>;
      inGuild?: boolean;
    }): ChatInputCommandInteraction {
      const deferReplyMock = vi.fn().mockResolvedValue(true);
      const editReplyMock = vi.fn().mockResolvedValue(true);
      const replyMock = vi.fn().mockResolvedValue(true);
      const member = {
        id: options.userId,
      };

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'V1',
        type: ChannelType.GuildVoice,
        rawPosition: 1,
        permissionsFor: () => ({ has: () => true }),
      });
      channelMap.set(channelBId, {
        id: channelBId,
        name: 'V2',
        type: ChannelType.GuildVoice,
        rawPosition: 2,
        permissionsFor: () => ({ has: () => true }),
      });

      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: {
          fetch: vi.fn().mockImplementation((id: string) => {
            return Promise.resolve({
              id,
              displayName: 'Target User',
              voice: {
                channelId: channelAId,
                channel: { id: channelAId },
                setChannel: vi.fn().mockResolvedValue(true),
              },
              send: vi.fn().mockResolvedValue(true),
            });
          }),
          me: { id: 'bot-id', permissions: { has: () => true } },
        },
        channels: {
          cache: channelMap,
        },
      };

      return {
        user: { id: options.userId },
        member,
        guild: options.inGuild !== false ? mockGuild : null,
        inGuild: () => options.inGuild !== false,
        options: {
          getUser: (name: string) => (options.optionsData?.[name] ? { id: options.optionsData[name] } : null),
          getInteger: (name: string) => options.optionsData?.[name] ?? null,
          getString: (name: string) => options.optionsData?.[name] ?? null,
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;
    }

    it('/punish rejects non-owner callers', async () => {
      const interaction = createMockInteraction({
        userId: 'intruder-id',
        optionsData: { member: sampleTargetId, duration: 30 },
      });

      await handlePunish(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Unauthorized/i),
        }),
      );
    });

    it('/punish starts punishment for valid owner self-testing request', async () => {
      const interaction = createMockInteraction({
        userId: sampleOwnerId,
        optionsData: { member: sampleOwnerId, duration: 10, interval: 120 },
      });

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO voice_channel_punishments')) {
          return Promise.resolve({
            rows: [
              {
                id: 'punish-success',
                guild_id: sampleGuildId,
                target_user_id: sampleTargetId,
                initiating_owner_id: sampleOwnerId,
                ordered_channel_ids: [channelAId, channelBId],
                current_channel_index: 0,
                channel_interval_seconds: 120,
                remaining_channel_seconds: 120,
                current_channel_start_timestamp: new Date().toISOString(),
                overall_duration_seconds: 600,
                overall_deadline_at: new Date(Date.now() + 600000).toISOString(),
                status: 'active',
                completion_reason: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      await handlePunish(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('Voice Rotation Punishment Initiated'),
              }),
            }),
          ]),
        }),
      );
    });

    it('/punish-status shows status embed for target under punishment', async () => {
      const interaction = createMockInteraction({
        userId: sampleOwnerId,
        optionsData: { member: sampleTargetId },
      });

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes("status IN ('active', 'paused')")) {
          return Promise.resolve({
            rows: [
              {
                id: 'punish-status-1',
                guild_id: sampleGuildId,
                target_user_id: sampleTargetId,
                initiating_owner_id: sampleOwnerId,
                ordered_channel_ids: [channelAId, channelBId],
                current_channel_index: 0,
                channel_interval_seconds: 120,
                remaining_channel_seconds: 85,
                current_channel_start_timestamp: new Date().toISOString(),
                overall_duration_seconds: 240,
                overall_deadline_at: new Date(Date.now() + 150000).toISOString(),
                status: 'active',
                completion_reason: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      await handlePunishStatus(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('Voice Punishment Status'),
              }),
            }),
          ]),
        }),
      );
    });

    it('/punish-stop stops active punishment with owner reason', async () => {
      const interaction = createMockInteraction({
        userId: sampleOwnerId,
        optionsData: { member: sampleTargetId, reason: 'Pardoned by owner' },
      });

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes("status IN ('active', 'paused')")) {
          return Promise.resolve({
            rows: [
              {
                id: 'punish-to-stop',
                guild_id: sampleGuildId,
                target_user_id: sampleTargetId,
                initiating_owner_id: sampleOwnerId,
                ordered_channel_ids: [channelAId, channelBId],
                current_channel_index: 0,
                channel_interval_seconds: 120,
                remaining_channel_seconds: 120,
                current_channel_start_timestamp: new Date().toISOString(),
                overall_duration_seconds: 240,
                overall_deadline_at: new Date(Date.now() + 200000).toISOString(),
                status: 'active',
                completion_reason: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      await handlePunishStop(interaction);

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'cancelled'"),
        ['Pardoned by owner', 'punish-to-stop'],
      );
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('Voice Punishment Terminated'),
              }),
            }),
          ]),
        }),
      );
    });

    it('/punish-list displays list of punishments for the guild', async () => {
      const interaction = createMockInteraction({
        userId: sampleOwnerId,
        optionsData: { status: 'all' },
      });

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && sql.includes('ORDER BY created_at DESC')) {
          return Promise.resolve({
            rows: [
              {
                id: 'punish-1',
                guild_id: sampleGuildId,
                target_user_id: sampleTargetId,
                initiating_owner_id: sampleOwnerId,
                ordered_channel_ids: [channelAId, channelBId],
                current_channel_index: 1,
                channel_interval_seconds: 120,
                remaining_channel_seconds: 60,
                current_channel_start_timestamp: new Date().toISOString(),
                overall_duration_seconds: 240,
                overall_deadline_at: new Date(Date.now() + 100000).toISOString(),
                status: 'active',
                completion_reason: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      await handlePunishList(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('Voice Rotation Punishments'),
              }),
            }),
          ]),
        }),
      );
    });
  });

  // ==========================================
  // 8. Startup Recovery
  // ==========================================
  describe('8. Startup Recovery (recoverActivePunishments)', () => {
    it('recovers active punishments when target member is currently connected to voice', async () => {
      const activeRecord = {
        id: 'punish-recover-1',
        guild_id: sampleGuildId,
        target_user_id: sampleTargetId,
        initiating_owner_id: sampleOwnerId,
        ordered_channel_ids: [channelAId, channelBId],
        current_channel_index: 0,
        channel_interval_seconds: 120,
        remaining_channel_seconds: 120,
        current_channel_start_timestamp: new Date().toISOString(),
        overall_duration_seconds: 240,
        overall_deadline_at: new Date(Date.now() + 200000).toISOString(),
        status: 'active',
        completion_reason: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && (sql.includes('ORDER BY created_at ASC') || sql.includes('WHERE id = $1'))) {
          return Promise.resolve({ rowCount: 1, rows: [activeRecord] });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const mockMember = {
        id: sampleTargetId,
        voice: {
          channelId: channelBId, // user in channelB, but expected is channelA
          channel: { id: channelBId },
          setChannel: setChannelMock,
        },
      };

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'V1',
        type: ChannelType.GuildVoice,
        rawPosition: 1,
        permissionsFor: () => ({ has: () => true }),
      });
      channelMap.set(channelBId, {
        id: channelBId,
        name: 'V2',
        type: ChannelType.GuildVoice,
        rawPosition: 2,
        permissionsFor: () => ({ has: () => true }),
      });

      const mockGuild = {
        id: sampleGuildId,
        members: {
          fetch: vi.fn().mockResolvedValue(mockMember),
        },
        channels: {
          cache: channelMap,
        },
      };

      const guildCache = new Collection<string, unknown>();
      guildCache.set(sampleGuildId, mockGuild);

      const mockClient = {
        guilds: {
          cache: guildCache,
        },
      } as unknown as Client;

      await service.recoverActivePunishments(mockClient);

      // Verify user was moved to expected channelA
      expect(setChannelMock).toHaveBeenCalledWith(channelAId);
      // Verify resume in DB
      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'active'"),
        [expect.any(String), activeRecord.id],
      );
    });

    it('pauses active punishment on startup if target member is not in voice', async () => {
      const activeRecord = {
        id: 'punish-recover-2',
        guild_id: sampleGuildId,
        target_user_id: sampleTargetId,
        initiating_owner_id: sampleOwnerId,
        ordered_channel_ids: [channelAId, channelBId],
        current_channel_index: 0,
        channel_interval_seconds: 120,
        remaining_channel_seconds: 120,
        current_channel_start_timestamp: new Date().toISOString(),
        overall_duration_seconds: 240,
        overall_deadline_at: new Date(Date.now() + 200000).toISOString(),
        status: 'active',
        completion_reason: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments') && (sql.includes('ORDER BY created_at ASC') || sql.includes('WHERE id = $1'))) {
          return Promise.resolve({ rowCount: 1, rows: [activeRecord] });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      const mockMember = {
        id: sampleTargetId,
        voice: {
          channelId: null, // target is not in voice
          channel: null,
        },
      };

      const mockGuild = {
        id: sampleGuildId,
        members: {
          fetch: vi.fn().mockResolvedValue(mockMember),
        },
        channels: {
          cache: new Collection(),
        },
      };

      const guildCache = new Collection<string, unknown>();
      guildCache.set(sampleGuildId, mockGuild);

      const mockClient = {
        guilds: {
          cache: guildCache,
        },
      } as unknown as Client;

      await service.recoverActivePunishments(mockClient);

      // Verify pausePunishment in DB
      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("status = 'paused'"),
        [120, activeRecord.id],
      );
    });
  });

  // ==========================================
  // 9. Concurrency, Distributed Locking & Hardening Verification
  // ==========================================
  describe('9. Concurrency, Distributed Locking & Hardening Verification', () => {
    it('dedicated client checkout and session-level advisory lock acquisition / release', async () => {
      const checkoutSpy = vi.spyOn(repo, 'checkoutClient');
      const tryLockSpy = vi.spyOn(repo, 'tryAdvisoryLock');
      const unlockSpy = vi.spyOn(repo, 'unlockAdvisoryLock');

      const mockClient = { query: vi.fn(), release: vi.fn() } as unknown as pg.PoolClient;
      checkoutSpy.mockResolvedValueOnce(mockClient);
      tryLockSpy.mockResolvedValueOnce(true);
      unlockSpy.mockResolvedValueOnce(true);

      const result = await service.withDistributedLock('test-lock', async (client) => {
        expect(client).toBe(mockClient);
        return 42;
      });

      expect(result).toBe(42);
      expect(checkoutSpy).toHaveBeenCalled();
      expect(tryLockSpy).toHaveBeenCalledWith(mockClient, 'test-lock');
      expect(unlockSpy).toHaveBeenCalledWith(mockClient, 'test-lock');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('releases advisory lock and client even if locked operation throws', async () => {
      const checkoutSpy = vi.spyOn(repo, 'checkoutClient');
      const tryLockSpy = vi.spyOn(repo, 'tryAdvisoryLock');
      const unlockSpy = vi.spyOn(repo, 'unlockAdvisoryLock');

      const mockClient = { query: vi.fn(), release: vi.fn() } as unknown as pg.PoolClient;
      checkoutSpy.mockResolvedValueOnce(mockClient);
      tryLockSpy.mockResolvedValueOnce(true);
      unlockSpy.mockResolvedValueOnce(true);

      await expect(
        service.withDistributedLock('failing-lock', async () => {
          throw new Error('Explosion during locked work');
        }),
      ).rejects.toThrow('Explosion during locked work');

      expect(unlockSpy).toHaveBeenCalledWith(mockClient, 'failing-lock');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('two simulated workers: second worker aborts when advisory lock cannot be acquired', async () => {
      const worker2Service = new PunishmentService(repo);

      // Simulate worker 2 failing advisory lock
      vi.spyOn(repo, 'tryAdvisoryLock').mockResolvedValueOnce(false);

      const result = await worker2Service.withDistributedLock('guild:target', async () => {
        return 'executed';
      });

      // Second worker must receive null and abort without executing
      expect(result).toBeNull();
    });

    it('two simulated workers: second worker aborts when execution lease is held by another worker', async () => {
      const mockRecord: VoicePunishmentRecord = {
        id: 'punish-concurrent',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: 'worker_alpha',
        leaseExpiresAt: new Date(Date.now() + 30000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(mockRecord);
      // Worker 2 fails to acquire execution lease
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValueOnce(false);

      const mockGuild = {
        id: sampleGuildId,
        members: { fetch: vi.fn() },
        channels: { cache: new Map() },
      } as unknown as Guild;

      await service.advanceRotation('punish-concurrent', mockGuild);

      // Member fetch / move should NOT have been attempted by Worker 2
      expect(mockGuild.members.fetch).not.toHaveBeenCalled();
    });

    it('stale worker CAS rejection on outdated channel index aborts cleanly without advancing', async () => {
      const mockRecord: VoicePunishmentRecord = {
        id: 'punish-stale-worker',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(mockRecord);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      vi.spyOn(repo, 'releaseExecutionLease').mockResolvedValue(true);

      // Simulate CAS rejection (0 rows updated due to index mismatch or expired lease)
      const casSpy = vi.spyOn(repo, 'updateProgressCAS').mockResolvedValueOnce(false);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog');

      const mockMember = {
        id: sampleTargetId,
        voice: {
          channelId: channelAId,
          channel: { id: channelAId },
          setChannel: vi.fn().mockResolvedValue(true),
        },
      } as unknown as GuildMember;

      const channelB = {
        id: channelBId,
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => true }),
      };

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelBId, channelB);

      const mockGuild = {
        id: sampleGuildId,
        members: {
          fetch: vi.fn().mockResolvedValue(mockMember),
          me: { permissions: { has: () => true } },
        },
        channels: { cache: channelMap },
      } as unknown as Guild;

      await service.advanceRotation('punish-stale-worker', mockGuild);

      expect(casSpy).toHaveBeenCalledWith(
        'punish-stale-worker',
        0, // expectedCurrentIndex
        1, // nextIndex
        120,
        expect.any(Date),
        service.workerId,
        expect.anything(),
      );

      // Because CAS failed, channel_move audit log should NOT be recorded
      expect(auditSpy).not.toHaveBeenCalledWith(
        'punish-stale-worker',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'channel_move',
        expect.anything(),
        expect.anything(),
      );
    });

    it('startup recovery skips punishment when lease is held by another worker', async () => {
      const activeRecord = {
        id: 'punish-recover-leased',
        guild_id: sampleGuildId,
        target_user_id: sampleTargetId,
        initiating_owner_id: sampleOwnerId,
        ordered_channel_ids: [channelAId, channelBId],
        current_channel_index: 0,
        channel_interval_seconds: 120,
        remaining_channel_seconds: 120,
        current_channel_start_timestamp: new Date().toISOString(),
        overall_duration_seconds: 240,
        overall_deadline_at: new Date(Date.now() + 200000).toISOString(),
        status: 'active',
        completion_reason: null,
        execution_owner: 'competing_worker',
        lease_expires_at: new Date(Date.now() + 25000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      queryMock.mockImplementation((sql: string) => {
        if (sql.includes('voice_channel_punishments')) {
          return Promise.resolve({ rowCount: 1, rows: [activeRecord] });
        }
        return Promise.resolve({ rowCount: 1, rows: [] });
      });

      // Lease acquisition fails because competing worker holds it
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValueOnce(false);
      const resumeSpy = vi.spyOn(repo, 'resumePunishment');

      const mockClient = {
        guilds: { cache: new Collection() },
      } as unknown as Client;

      await service.recoverActivePunishments(mockClient);

      // Must have skipped recovery without calling resumePunishment
      expect(resumeSpy).not.toHaveBeenCalled();
    });

    it('immediately removes entry from botInitiatedMoves on move rejection', async () => {
      const mockMember = {
        id: sampleTargetId,
        voice: {
          setChannel: vi.fn().mockRejectedValue(new Error('DiscordAPIError: Missing Permissions')),
        },
      } as unknown as GuildMember;

      const moved = await service.moveMemberSafely(mockMember, channelBId);

      expect(moved).toBe(false);
      // Key should have been cleared immediately
      // @ts-expect-error accessing private property for verification
      expect(service.botInitiatedMoves.has(`${sampleTargetId}:${channelBId}`)).toBe(false);
    });

    it('permission failure policy: pauses safely without advancing channel index on permission error', async () => {
      const mockRecord: VoicePunishmentRecord = {
        id: 'punish-perm-fail',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(mockRecord);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      vi.spyOn(repo, 'releaseExecutionLease').mockResolvedValue(true);

      const pauseSpy = vi.spyOn(repo, 'pausePunishment');
      const auditSpy = vi.spyOn(repo, 'recordAuditLog');
      const casSpy = vi.spyOn(repo, 'updateProgressCAS');

      const mockMember = {
        id: sampleTargetId,
        voice: {
          channelId: channelAId,
          channel: { id: channelAId },
        },
      } as unknown as GuildMember;

      // Channel B missing permissions for bot!
      const channelB = {
        id: channelBId,
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => false }), // Missing permissions
      };

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelBId, channelB);

      const mockGuild = {
        id: sampleGuildId,
        members: {
          fetch: vi.fn().mockResolvedValue(mockMember),
          me: { permissions: { has: () => true } },
        },
        channels: { cache: channelMap },
      } as unknown as Guild;

      await service.advanceRotation('punish-perm-fail', mockGuild);

      // Must NOT advance index (CAS must not be called)
      expect(casSpy).not.toHaveBeenCalled();

      // Must safely pause punishment
      expect(pauseSpy).toHaveBeenCalledWith('punish-perm-fail', 120, expect.anything());

      // Must record structured error audit event with channelId
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-perm-fail',
        sampleGuildId,
        sampleTargetId,
        'system',
        'error',
        expect.objectContaining({
          reason: 'channel_missing_permissions',
          channelId: channelBId,
        }),
        expect.anything(),
      );
    });
  });

  // ==========================================
  // 10. Strict CAS Ownership Verification (SEC-CONCUR-01)
  // ==========================================
  describe('10. Strict CAS Ownership Verification (SEC-CONCUR-01)', () => {
    it('enforces exact execution_owner and unexpired lease in updateProgressCAS SQL', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const date = new Date();
      await repo.updateProgressCAS('p1', 0, 1, 120, date, 'worker_exact');

      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining('AND execution_owner = $6\n        AND lease_expires_at >= NOW()'),
        [1, 120, date.toISOString(), 'p1', 0, 'worker_exact'],
      );
    });

    it('rejects updateProgressCAS when lease is expired, null, or owned by another worker', async () => {
      // Database returns 0 rows updated (no matching row due to execution_owner / lease_expires_at)
      queryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const success = await repo.updateProgressCAS('p1', 0, 1, 120, new Date(), 'worker_stale');
      expect(success).toBe(false);
    });

    it('accepts updateProgressCAS when worker holds valid unexpired lease', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const success = await repo.updateProgressCAS('p1', 0, 1, 120, new Date(), 'worker_valid');
      expect(success).toBe(true);
    });

    it('aborts advanceRotation cleanly when worker loses execution lease immediately before move', async () => {
      const mockRecord: VoicePunishmentRecord = {
        id: 'punish-lease-lost',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(mockRecord);
      // Worker fails to acquire lease
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValueOnce(false);

      const mockGuild = {
        id: sampleGuildId,
        members: { fetch: vi.fn() },
      } as unknown as Guild;

      await service.advanceRotation('punish-lease-lost', mockGuild);

      // Must abort without attempting member fetch or move
      expect(mockGuild.members.fetch).not.toHaveBeenCalled();
    });
  });

  // ==========================================
  // 11. Paused Punishment Expiration & Background Sweeper (SEC-CONCUR-02)
  // ==========================================
  describe('11. Paused Punishment Expiration & Background Sweeper (SEC-CONCUR-02)', () => {
    it('sweeper completes expired paused punishments under distributed lock', async () => {
      const expiredPaused: VoicePunishmentRecord = {
        id: 'punish-expired-paused',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() - 5000), // Expired 5s ago
        status: 'paused',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'listExpiredPausedPunishments').mockResolvedValueOnce([expiredPaused]);
      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(expiredPaused);
      const completeSpy = vi.spyOn(repo, 'completePunishment').mockResolvedValue(true);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: {
          fetch: vi.fn().mockResolvedValue({ send: vi.fn().mockResolvedValue(true) }),
        },
      };

      const guildCache = new Collection<string, unknown>();
      guildCache.set(sampleGuildId, mockGuild);

      const mockClient = {
        guilds: { cache: guildCache },
      } as unknown as Client;

      await service.sweepExpiredPausedPunishments(mockClient);

      expect(completeSpy).toHaveBeenCalledWith('punish-expired-paused', expect.anything());
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-expired-paused',
        sampleGuildId,
        sampleTargetId,
        'system',
        'complete',
        { reason: 'overall_deadline_expired' },
        expect.anything(),
      );
    });

    it('sweeper avoids overlapping execution when previous sweep is still in progress', async () => {
      const listSpy = vi.spyOn(repo, 'listExpiredPausedPunishments');

      // @ts-expect-error accessing private property to simulate in-flight run
      service.isSweeping = true;

      const mockClient = { guilds: { cache: new Collection() } } as unknown as Client;
      await service.sweepExpiredPausedPunishments(mockClient);

      expect(listSpy).not.toHaveBeenCalled();

      // @ts-expect-error reset property
      service.isSweeping = false;
    });

    it('startPunishment automatically completes expired paused punishment and initiates new punishment', async () => {
      const expiredPaused: VoicePunishmentRecord = {
        id: 'punish-old-paused',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() - 10000), // Expired 10s ago
        status: 'paused',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      // 1st getActiveOrPausedPunishment returns expired record
      // After completion, 2nd call returns null (or create succeeds)
      vi.spyOn(repo, 'getActiveOrPausedPunishment').mockResolvedValueOnce(expiredPaused);
      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(expiredPaused);
      const completeSpy = vi.spyOn(repo, 'completePunishment').mockResolvedValue(true);

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'V1',
        type: ChannelType.GuildVoice,
        rawPosition: 1,
        permissionsFor: () => ({ has: () => true }),
      });
      channelMap.set(channelBId, {
        id: channelBId,
        name: 'V2',
        type: ChannelType.GuildVoice,
        rawPosition: 2,
        permissionsFor: () => ({ has: () => true }),
      });

      const mockTarget = {
        id: sampleTargetId,
        voice: {
          channel: { id: channelAId },
          setChannel: vi.fn().mockResolvedValue(true),
        },
        send: vi.fn().mockResolvedValue(true),
      };

      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue(mockTarget),
        },
        channels: { cache: channelMap },
      } as unknown as Guild;

      const newRecord: VoicePunishmentRecord = {
        ...expiredPaused,
        id: 'punish-new-fresh',
        status: 'active',
        overallDeadlineAt: new Date(Date.now() + 240000),
      };
      vi.spyOn(repo, 'createPunishment').mockResolvedValueOnce(newRecord);

      const res = await service.startPunishment(mockGuild, mockTarget as unknown as GuildMember, {
        ownerId: sampleOwnerId,
      });

      expect(completeSpy).toHaveBeenCalledWith('punish-old-paused', expect.anything());
      expect(res.success).toBe(true);
      expect(res.punishment?.id).toBe('punish-new-fresh');
    });
  });

  // ==========================================
  // 12. Locked Deadline Completion & Multi-Trigger De-duplication (SEC-CONCUR-03)
  // ==========================================
  describe('12. Locked Deadline Completion & Multi-Trigger De-duplication (SEC-CONCUR-03)', () => {
    it('prevents duplicate DMs and duplicate audit logs if simultaneous completion occurs', async () => {
      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-racing-complete',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() - 5000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(activeRecord);
      // Simulate another worker having already completed it in DB (rowCount = 0)
      vi.spyOn(repo, 'completePunishment').mockResolvedValueOnce(false);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog');

      const mockMember = {
        send: vi.fn().mockResolvedValue(true),
      };
      const mockGuild = {
        id: sampleGuildId,
        name: 'Race Guild',
        members: { fetch: vi.fn().mockResolvedValue(mockMember) },
      } as unknown as Guild;

      // @ts-expect-error accessing private method for concurrency test
      await service.completePunishmentInternal('punish-racing-complete', mockGuild, 'overall_deadline_expired');

      // Because completePunishment returned false, no duplicate audit or DM
      expect(auditSpy).not.toHaveBeenCalled();
      expect(mockMember.send).not.toHaveBeenCalled();
    });
  });

  // ==========================================
  // 13. Advisory Lock Connection Cleanup & Destruction (SEC-CONCUR-04)
  // ==========================================
  describe('13. Advisory Lock Connection Cleanup & Destruction (SEC-CONCUR-04)', () => {
    it('releases client normally when unlock succeeds', async () => {
      const mockClient = { query: vi.fn(), release: vi.fn() } as unknown as pg.PoolClient;
      vi.spyOn(repo, 'checkoutClient').mockResolvedValueOnce(mockClient);
      vi.spyOn(repo, 'tryAdvisoryLock').mockResolvedValueOnce(true);
      vi.spyOn(repo, 'unlockAdvisoryLock').mockResolvedValueOnce(true);

      await service.withDistributedLock('clean-key', async () => 'ok');

      expect(mockClient.release).toHaveBeenCalledWith();
    });

    it('destroys and evicts physical client connection when unlock fails', async () => {
      const mockClient = { query: vi.fn(), release: vi.fn() } as unknown as pg.PoolClient;
      vi.spyOn(repo, 'checkoutClient').mockResolvedValueOnce(mockClient);
      vi.spyOn(repo, 'tryAdvisoryLock').mockResolvedValueOnce(true);

      const unlockError = new Error('Advisory unlock failed: socket hang up');
      vi.spyOn(repo, 'unlockAdvisoryLock').mockRejectedValueOnce(unlockError);

      await service.withDistributedLock('dirty-key', async () => 'ok');

      // Must have evicted the connection by calling release with the error
      expect(mockClient.release).toHaveBeenCalledWith(unlockError);
    });
  });

  // ==========================================
  // 14. /punish-resume Command & Lifecycle
  // ==========================================
  describe('14. /punish-resume Command & Lifecycle', () => {
    it('rejects /punish-resume from unauthorized non-owner callers', async () => {
      const interaction = {
        user: { id: 'intruder-id' },
        guild: { id: sampleGuildId },
        options: { getUser: vi.fn().mockReturnValue({ id: sampleTargetId }) },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      await handlePunishResume(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Unauthorized'),
        }),
      );
    });

    it('rejects /punish-resume when target is not currently connected to voice', async () => {
      const pausedRecord: VoicePunishmentRecord = {
        id: 'punish-paused-resume',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 90,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'paused',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getActiveOrPausedPunishment').mockResolvedValue(pausedRecord);

      const mockMember = {
        id: sampleTargetId,
        voice: { channel: null, channelId: null }, // not in voice!
      };

      const interaction = {
        user: { id: sampleOwnerId },
        guild: {
          id: sampleGuildId,
          members: { fetch: vi.fn().mockResolvedValue(mockMember) },
        },
        options: { getUser: vi.fn().mockReturnValue({ id: sampleTargetId }) },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      await handlePunishResume(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('not currently connected to any voice channel'),
        }),
      );
    });

    it('rejects /punish-resume when punishment is already active', async () => {
      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-already-active',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 90,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active', // already active!
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getActiveOrPausedPunishment').mockResolvedValue(activeRecord);

      const mockMember = {
        id: sampleTargetId,
        voice: { channel: { id: channelAId }, channelId: channelAId },
      };

      const interaction = {
        user: { id: sampleOwnerId },
        guild: {
          id: sampleGuildId,
          members: { fetch: vi.fn().mockResolvedValue(mockMember) },
        },
        options: { getUser: vi.fn().mockReturnValue({ id: sampleTargetId }) },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      await handlePunishResume(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('already active and rotating'),
        }),
      );
    });

    it('completes punishment and informs owner if overall deadline has expired when resuming', async () => {
      const expiredRecord: VoicePunishmentRecord = {
        id: 'punish-expired-resume',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 90,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() - 5000), // Expired!
        status: 'paused',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getActiveOrPausedPunishment').mockResolvedValue(expiredRecord);
      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(expiredRecord);
      const completeSpy = vi.spyOn(repo, 'completePunishment').mockResolvedValue(true);

      const mockMember = {
        id: sampleTargetId,
        voice: { channel: { id: channelAId }, channelId: channelAId },
        send: vi.fn().mockResolvedValue(true),
      };

      const interaction = {
        user: { id: sampleOwnerId },
        guild: {
          id: sampleGuildId,
          name: 'Guild Test',
          members: { fetch: vi.fn().mockResolvedValue(mockMember) },
        },
        options: { getUser: vi.fn().mockReturnValue({ id: sampleTargetId }) },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      await handlePunishResume(interaction);

      expect(completeSpy).toHaveBeenCalledWith('punish-expired-resume', expect.anything());
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('passed its overall deadline and has been marked completed'),
        }),
      );
    });

    it('successfully resumes paused punishment, snaps member to destination channel, and arms timer', async () => {
      const pausedRecord: VoicePunishmentRecord = {
        id: 'punish-resume-success',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 90,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'paused',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getActiveOrPausedPunishment').mockResolvedValue(pausedRecord);
      const resumeSpy = vi.spyOn(repo, 'resumePunishment').mockResolvedValue(true);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'Channel Alpha',
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => true }),
      });

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const mockMember = {
        id: sampleTargetId,
        voice: {
          channelId: channelBId, // In channel B, expected channel A
          channel: { id: channelBId },
          setChannel: setChannelMock,
        },
      };

      const interaction = {
        user: { id: sampleOwnerId },
        guild: {
          id: sampleGuildId,
          name: 'Guild Test',
          channels: { cache: channelMap },
          members: {
            me: { permissions: { has: () => true } },
            fetch: vi.fn().mockResolvedValue(mockMember),
          },
        },
        options: { getUser: vi.fn().mockReturnValue({ id: sampleTargetId }) },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      await handlePunishResume(interaction);

      // Moved to expected channel A
      expect(setChannelMock).toHaveBeenCalledWith(channelAId);
      // DB resume
      expect(resumeSpy).toHaveBeenCalledWith('punish-resume-success', expect.any(Date), expect.anything());
      // Audit log
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-resume-success',
        sampleGuildId,
        sampleTargetId,
        sampleOwnerId,
        'resume',
        expect.objectContaining({ manual: true, resumedBy: sampleOwnerId, remainingChannelSeconds: 90 }),
        expect.anything(),
      );
      // Success embed
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('Voice Punishment Resumed'),
              }),
            }),
          ]),
        }),
      );
    });
  });

  // ==========================================
  // 12. Release Consistency & Reconciliation Hardening
  // ==========================================
  describe('12. Release Consistency & Reconciliation Hardening', () => {
    it('renewExecutionLease executes atomic renewal query verifying worker ownership and unexpired lease', async () => {
      queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const renewed = await repo.renewExecutionLease('punish-renew-1', 'worker-xyz', 45);
      expect(renewed).toBe(true);

      const [sql, params] = queryMock.mock.calls[queryMock.mock.calls.length - 1];
      expect(sql).toContain('UPDATE voice_channel_punishments');
      expect(sql).toContain("SET lease_expires_at = NOW() + ($1 || ' seconds')::INTERVAL");
      expect(sql).toContain('WHERE id = $2');
      expect(sql).toContain('AND execution_owner = $3');
      expect(sql).toContain('AND lease_expires_at >= NOW();');
      expect(params).toEqual([45, 'punish-renew-1', 'worker-xyz']);
    });

    it('listActivePunishments queries only active punishments', async () => {
      queryMock.mockResolvedValueOnce({
        rowCount: 1,
        rows: [
          {
            id: 'punish-active-1',
            guild_id: sampleGuildId,
            target_user_id: sampleTargetId,
            initiating_owner_id: sampleOwnerId,
            ordered_channel_ids: [channelAId, channelBId],
            current_channel_index: 0,
            channel_interval_seconds: 120,
            remaining_channel_seconds: 120,
            current_channel_start_timestamp: '2026-11-02T12:00:00.000Z',
            overall_duration_seconds: 240,
            overall_deadline_at: '2026-11-02T12:04:00.000Z',
            status: 'active',
            completion_reason: null,
            created_at: '2026-11-02T12:00:00.000Z',
            updated_at: '2026-11-02T12:00:00.000Z',
          },
        ],
      });

      const list = await repo.listActivePunishments();
      expect(list.length).toBe(1);
      expect(list[0]?.id).toBe('punish-active-1');
      expect(list[0]?.status).toBe('active');

      const [sql] = queryMock.mock.calls[queryMock.mock.calls.length - 1];
      expect(sql).toContain("WHERE status = 'active'");
    });

    it('runs lease renewal heartbeat during long Discord API operation and stops heartbeat on completion', async () => {
      vi.useFakeTimers();

      const record: VoicePunishmentRecord = {
        id: 'punish-heartbeat-test',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(record);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      const renewSpy = vi.spyOn(repo, 'renewExecutionLease').mockResolvedValue(true);
      vi.spyOn(repo, 'updateProgressCAS').mockResolvedValue(true);
      vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelBId, {
        id: channelBId,
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => true }),
      });

      // Simulate Discord move taking 35 seconds
      const setChannelMock = vi.fn().mockImplementation(() => {
        return new Promise<void>((resolve) => {
          setTimeout(resolve, 35_000);
        });
      });

      const mockGuild = {
        id: sampleGuildId,
        channels: { cache: channelMap },
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue({
            id: sampleTargetId,
            voice: { channelId: channelAId, channel: { id: channelAId }, setChannel: setChannelMock },
          }),
        },
      } as unknown as Guild;

      const advancePromise = service.advanceRotation('punish-heartbeat-test', mockGuild);

      // Fast forward 10s: heartbeat tick 1
      await vi.advanceTimersByTimeAsync(10_000);
      expect(renewSpy).toHaveBeenCalledTimes(1);

      // Fast forward 10s: heartbeat tick 2 (total 20s)
      await vi.advanceTimersByTimeAsync(10_000);
      expect(renewSpy).toHaveBeenCalledTimes(2);

      // Fast forward 15s: move resolves (total 35s), advance finishes
      await vi.advanceTimersByTimeAsync(15_000);
      await advancePromise;

      // Dwell heartbeat remains active during dwell, and is stopped when timer is cleared
      service.clearPunishmentTimer('punish-heartbeat-test');
      expect(service.hasHeartbeat('punish-heartbeat-test')).toBe(false);

      vi.useRealTimers();
    });

    it('reconciles channel back to persisted state if Discord move succeeds but CAS fails', async () => {
      const persistedRecord: VoicePunishmentRecord = {
        id: 'punish-cas-fail',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(persistedRecord);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      // Simulate CAS failing (lease lost or index mismatch)
      vi.spyOn(repo, 'updateProgressCAS').mockResolvedValue(false);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => true }),
      });
      channelMap.set(channelBId, {
        id: channelBId,
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => true }),
      });

      const setChannelMock = vi.fn().mockImplementation((channelId: string) => {
        mockMemberVoice.channelId = channelId;
        return Promise.resolve(true);
      });

      const mockMemberVoice = {
        channelId: channelAId,
        channel: { id: channelAId },
        setChannel: setChannelMock,
      };

      const mockGuild = {
        id: sampleGuildId,
        channels: { cache: channelMap },
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue({
            id: sampleTargetId,
            voice: mockMemberVoice,
          }),
        },
      } as unknown as Guild;

      await service.advanceRotation('punish-cas-fail', mockGuild);

      // Move 1: attempt to move to channel B
      // Move 2: reconciliation moves target member BACK to persisted channel A!
      expect(setChannelMock).toHaveBeenCalledWith(channelBId);
      expect(setChannelMock).toHaveBeenCalledWith(channelAId);
      expect(mockMemberVoice.channelId).toBe(channelAId);

      // Verify error audit log was recorded
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-cas-fail',
        sampleGuildId,
        sampleTargetId,
        'system',
        'error',
        expect.objectContaining({
          reason: 'cas_failed_channel_reconciled',
          targetChannelId: channelBId,
        }),
        expect.anything(),
      );

      // Timer should not be armed for the rejected step
      expect(service.hasTimer('punish-cas-fail')).toBe(false);
    });

    it('resumePunishmentCommand arms rotation timer even if recordAuditLog throws an error', async () => {
      const pausedRecord: VoicePunishmentRecord = {
        id: 'punish-audit-fail-resume',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 90,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'paused',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getActiveOrPausedPunishment').mockResolvedValue(pausedRecord);
      const resumeSpy = vi.spyOn(repo, 'resumePunishment').mockResolvedValue(true);
      // Audit log throws database connection error
      vi.spyOn(repo, 'recordAuditLog').mockRejectedValue(new Error('Audit log table unavailable'));

      const channelMap = new Collection<string, unknown>();
      channelMap.set(channelAId, {
        id: channelAId,
        name: 'Channel Alpha',
        type: ChannelType.GuildVoice,
        permissionsFor: () => ({ has: () => true }),
      });

      const mockMember = {
        id: sampleTargetId,
        voice: {
          channelId: channelAId,
          channel: { id: channelAId },
          setChannel: vi.fn().mockResolvedValue(true),
        },
      } as unknown as GuildMember;

      const mockGuild = {
        id: sampleGuildId,
        channels: { cache: channelMap },
        members: {
          me: { permissions: { has: () => true } },
        },
      } as unknown as Guild;

      const result = await service.resumePunishmentCommand(mockGuild, mockMember, sampleOwnerId);

      expect(result.success).toBe(true);
      expect(resumeSpy).toHaveBeenCalled();
      // Rotation timer must be armed despite audit log failure
      expect(service.hasTimer('punish-audit-fail-resume')).toBe(true);
    });

    it('reconcileActivePunishments recovers unmanaged active punishments and avoids duplicate timers', async () => {
      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-recovery-1',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 100,
        currentChannelStartTimestamp: new Date(Date.now() - 20_000), // 20s elapsed
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 180_000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'listActivePunishments').mockResolvedValue([activeRecord]);
      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(activeRecord);

      const mockClient = {
        guilds: {
          cache: new Collection([
            [
              sampleGuildId,
              {
                id: sampleGuildId,
                members: {
                  fetch: vi.fn().mockResolvedValue({
                    id: sampleTargetId,
                    voice: { channel: { id: channelAId } },
                  }),
                },
              },
            ],
          ]),
        },
      } as unknown as Parameters<typeof service.reconcileActivePunishments>[0];

      // First reconciliation sweep: arms timer
      expect(service.hasTimer('punish-recovery-1')).toBe(false);
      await service.reconcileActivePunishments(mockClient);
      expect(service.hasTimer('punish-recovery-1')).toBe(true);

      // Second reconciliation sweep: already armed on this worker, skips duplicate timer creation
      const getByIdSpy = vi.spyOn(repo, 'getPunishmentById');
      getByIdSpy.mockClear();

      await service.reconcileActivePunishments(mockClient);
      expect(getByIdSpy).not.toHaveBeenCalled();
      expect(service.hasTimer('punish-recovery-1')).toBe(true);
    });
  });

  // ==========================================
  // 13. Distributed Multi-Worker Coordination & CAS Hardening
  // ==========================================
  describe('13. Distributed Multi-Worker Coordination & CAS Hardening', () => {
    it('simulates two independent workers sharing repository state: Worker B is excluded while Worker A owns dwell lease', async () => {
      // Shared in-memory database table fixture
      const dbState = {
        id: 'punish-multi-worker-1',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId, channelCId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 360,
        overallDeadlineAt: new Date(Date.now() + 360_000),
        status: 'active' as const,
        cancellationReason: null,
        executionOwner: null as string | null,
        leaseExpiresAt: null as Date | null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const sharedRepo = new PunishmentRepository(fakePool);

      vi.spyOn(sharedRepo, 'checkoutClient').mockResolvedValue(fakeClient);
      vi.spyOn(sharedRepo, 'tryAdvisoryLock').mockResolvedValue(true);
      vi.spyOn(sharedRepo, 'unlockAdvisoryLock').mockResolvedValue(true);

      vi.spyOn(sharedRepo, 'getPunishmentById').mockImplementation(() => {
        return Promise.resolve({ ...dbState });
      });

      vi.spyOn(sharedRepo, 'listActivePunishments').mockImplementation(() => {
        return Promise.resolve(dbState.status === 'active' ? [{ ...dbState }] : []);
      });

      vi.spyOn(sharedRepo, 'acquireExecutionLease').mockImplementation(
        (_id, workerToken, ttlSeconds = 45) => {
          const now = Date.now();
          const isExpired = !dbState.leaseExpiresAt || dbState.leaseExpiresAt.getTime() < now;
          const isOwnedByCaller = dbState.executionOwner === workerToken;

          if (isExpired || isOwnedByCaller || !dbState.executionOwner) {
            dbState.executionOwner = workerToken;
            dbState.leaseExpiresAt = new Date(now + ttlSeconds * 1000);
            return Promise.resolve(true);
          }
          return Promise.resolve(false);
        },
      );

      vi.spyOn(sharedRepo, 'renewExecutionLease').mockImplementation(
        (_id, workerToken, ttlSeconds = 45) => {
          const now = Date.now();
          if (
            dbState.executionOwner === workerToken &&
            dbState.leaseExpiresAt &&
            dbState.leaseExpiresAt.getTime() >= now
          ) {
            dbState.leaseExpiresAt = new Date(now + ttlSeconds * 1000);
            return Promise.resolve(true);
          }
          return Promise.resolve(false);
        },
      );

      vi.spyOn(sharedRepo, 'releaseExecutionLease').mockImplementation((_id, workerToken) => {
        if (dbState.executionOwner === workerToken) {
          dbState.executionOwner = null;
          dbState.leaseExpiresAt = null;
          return Promise.resolve(true);
        }
        return Promise.resolve(false);
      });

      vi.spyOn(sharedRepo, 'updateProgressCAS').mockImplementation(
        (_id, expectedIndex, nextIndex, intervalSeconds, startTimestamp, workerToken, leaseTtlSeconds = 45) => {
          const now = Date.now();
          if (
            dbState.status === 'active' &&
            dbState.currentChannelIndex === expectedIndex &&
            dbState.executionOwner === workerToken &&
            dbState.leaseExpiresAt &&
            dbState.leaseExpiresAt.getTime() >= now
          ) {
            dbState.currentChannelIndex = nextIndex;
            dbState.remainingChannelSeconds = intervalSeconds;
            dbState.currentChannelStartTimestamp = startTimestamp;
            dbState.executionOwner = workerToken; // Preserved for next dwell
            dbState.leaseExpiresAt = new Date(now + (leaseTtlSeconds as number) * 1000);
            return Promise.resolve(true);
          }
          return Promise.resolve(false);
        },
      );

      const workerA = new PunishmentService(sharedRepo);
      const workerB = new PunishmentService(sharedRepo);

      expect(workerA.workerId).not.toEqual(workerB.workerId);

      const mockClient = {
        guilds: {
          cache: new Collection([
            [
              sampleGuildId,
              {
                id: sampleGuildId,
                channels: {
                  cache: new Collection([
                    [channelAId, { id: channelAId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
                    [channelBId, { id: channelBId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
                  ]),
                },
                members: {
                  me: { permissions: { has: () => true } },
                  fetch: vi.fn().mockResolvedValue({
                    id: sampleTargetId,
                    voice: { channel: { id: channelAId }, channelId: channelAId, setChannel: vi.fn().mockResolvedValue(true) },
                  }),
                },
              },
            ],
          ]),
        },
      } as unknown as Parameters<typeof workerA.reconcileActivePunishments>[0];

      // 1. Worker A reconciles and claims dwell lease ownership
      await workerA.reconcileActivePunishments(mockClient);
      expect(workerA.hasTimer(dbState.id)).toBe(true);
      expect(workerA.hasHeartbeat(dbState.id)).toBe(true);
      expect(dbState.executionOwner).toBe(workerA.workerId);

      // 2. Worker B runs reconciliation sweep: MUST BE EXCLUDED!
      await workerB.reconcileActivePunishments(mockClient);
      expect(workerB.hasTimer(dbState.id)).toBe(false);
      expect(workerB.hasHeartbeat(dbState.id)).toBe(false);
      expect(dbState.executionOwner).toBe(workerA.workerId);

      // 3. Worker A advances rotation
      const guild = mockClient.guilds.cache.get(sampleGuildId) as unknown as Guild;
      await workerA.advanceRotation(dbState.id, guild);

      // Verify progress advanced and ownership preserved for next dwell
      expect(dbState.currentChannelIndex).toBe(1);
      expect(dbState.executionOwner).toBe(workerA.workerId);
      expect(workerA.hasTimer(dbState.id)).toBe(true);

      // Worker B sweeps again: STILL EXCLUDED!
      await workerB.reconcileActivePunishments(mockClient);
      expect(workerB.hasTimer(dbState.id)).toBe(false);

      // 4. Worker A crashes (timers and heartbeats stop, lease expires)
      workerA.stopAllTimers();
      // Simulate passage of 50s so lease expires
      dbState.leaseExpiresAt = new Date(Date.now() - 5000);

      // 5. Worker B sweeps now: safely recovers active punishment!
      await workerB.reconcileActivePunishments(mockClient);
      expect(workerB.hasTimer(dbState.id)).toBe(true);
      expect(dbState.executionOwner).toBe(workerB.workerId);

      workerA.stopAllTimers();
      workerB.stopAllTimers();
    });

    it('heartbeat renewal failure sets lostOwnership and aborts tick before moving member', async () => {
      const record: VoicePunishmentRecord = {
        id: 'punish-lost-ownership-test',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: service.workerId,
        leaseExpiresAt: new Date(Date.now() + 30000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(record);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);

      // Start dwell heartbeat then simulate renewal failing (e.g. lease revoked or claimed elsewhere)
      const ctx = service.startDwellHeartbeat(record.id, 45, 100);
      ctx.lostOwnership = true; // Manually simulate lost ownership flag

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const mockGuild = {
        id: sampleGuildId,
        channels: {
          cache: new Collection([
            [channelBId, { id: channelBId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
          ]),
        },
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue({
            id: sampleTargetId,
            voice: { channelId: channelAId, channel: { id: channelAId }, setChannel: setChannelMock },
          }),
        },
      } as unknown as Guild;

      await service.advanceRotation(record.id, mockGuild);

      // Member move must NOT have been called because ownership was lost!
      expect(setChannelMock).not.toHaveBeenCalled();
      expect(service.hasTimer(record.id)).toBe(false);
    });

    it('CAS failure reconciliation: does not rollback if record status is cancelled', async () => {
      const cancelledRecord: VoicePunishmentRecord = {
        id: 'punish-cancelled-cas',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'cancelled', // Record cancelled by owner
        completionReason: 'Stopped by owner',
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      // Initial read active, CAS fails, second read shows cancelled
      vi.spyOn(repo, 'getPunishmentById')
        .mockResolvedValueOnce({ ...cancelledRecord, status: 'active' }) // initial check
        .mockResolvedValueOnce({ ...cancelledRecord, status: 'active' }) // lock check
        .mockResolvedValue({ ...cancelledRecord, status: 'cancelled' }); // reconciliation check

      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      vi.spyOn(repo, 'updateProgressCAS').mockResolvedValue(false);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      const setChannelMock = vi.fn().mockResolvedValue(true);
      const mockGuild = {
        id: sampleGuildId,
        channels: {
          cache: new Collection([
            [channelBId, { id: channelBId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
            [channelAId, { id: channelAId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
          ]),
        },
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue({
            id: sampleTargetId,
            voice: { channelId: channelBId, channel: { id: channelBId }, setChannel: setChannelMock },
          }),
        },
      } as unknown as Guild;

      await service.advanceRotation('punish-cancelled-cas', mockGuild);

      // Move 1 was to channel B. Rollback to channel A must NOT occur because record is cancelled!
      expect(setChannelMock).toHaveBeenCalledTimes(1);
      expect(setChannelMock).toHaveBeenCalledWith(channelBId);
      expect(setChannelMock).not.toHaveBeenCalledWith(channelAId);

      expect(auditSpy).toHaveBeenCalledWith(
        'punish-cancelled-cas',
        sampleGuildId,
        sampleTargetId,
        'system',
        'error',
        expect.objectContaining({
          reason: 'cas_failed_record_inactive_no_rollback',
          persistedStatus: 'cancelled',
        }),
        expect.anything(),
      );
    });

    it('CAS failure reconciliation: records distinct failure if Discord rollback move fails', async () => {
      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-rollback-failed',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(activeRecord);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      vi.spyOn(repo, 'updateProgressCAS').mockResolvedValue(false);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      // First move to B succeeds, second move back to A fails!
      const setChannelMock = vi
        .fn()
        .mockResolvedValueOnce(true) // Move to channel B
        .mockRejectedValueOnce(new Error('Discord 50035 Gateway Timeout')); // Rollback to A fails

      const mockGuild = {
        id: sampleGuildId,
        channels: {
          cache: new Collection([
            [channelBId, { id: channelBId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
            [channelAId, { id: channelAId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
          ]),
        },
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue({
            id: sampleTargetId,
            voice: { channelId: channelBId, channel: { id: channelBId }, setChannel: setChannelMock },
          }),
        },
      } as unknown as Guild;

      await service.advanceRotation('punish-rollback-failed', mockGuild);

      expect(auditSpy).toHaveBeenCalledWith(
        'punish-rollback-failed',
        sampleGuildId,
        sampleTargetId,
        'system',
        'error',
        expect.objectContaining({
          reason: 'cas_failed_channel_reconciliation_failed',
          failureReason: 'discord_move_rejected',
          fromChannelId: channelBId,
          toChannelId: channelAId,
        }),
        expect.anything(),
      );
    });

    it('CAS failure reconciliation: skips rollback if member is not in the target channel', async () => {
      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-not-in-channel',
        guildId: sampleGuildId,
        targetUserId: sampleTargetId,
        initiatingOwnerId: sampleOwnerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 120,
        remainingChannelSeconds: 120,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 240,
        overallDeadlineAt: new Date(Date.now() + 200000),
        status: 'active',
        completionReason: null,
        executionOwner: null,
        leaseExpiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(repo, 'getPunishmentById').mockResolvedValue(activeRecord);
      vi.spyOn(repo, 'acquireExecutionLease').mockResolvedValue(true);
      vi.spyOn(repo, 'updateProgressCAS').mockResolvedValue(false);
      const auditSpy = vi.spyOn(repo, 'recordAuditLog').mockResolvedValue();

      const setChannelMock = vi.fn().mockResolvedValue(true);

      const mockGuild = {
        id: sampleGuildId,
        channels: {
          cache: new Collection([
            [channelBId, { id: channelBId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
            [channelAId, { id: channelAId, type: ChannelType.GuildVoice, permissionsFor: () => ({ has: () => true }) }],
          ]),
        },
        members: {
          me: { permissions: { has: () => true } },
          fetch: vi.fn().mockResolvedValue({
            id: sampleTargetId,
            // Member disconnected or moved elsewhere (not in channel B)
            voice: { channelId: channelCId, channel: { id: channelCId }, setChannel: setChannelMock },
          }),
        },
      } as unknown as Guild;

      await service.advanceRotation('punish-not-in-channel', mockGuild);

      // Rollback not attempted because member is not in channel B
      expect(setChannelMock).toHaveBeenCalledTimes(1); // Only initial move attempt
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-not-in-channel',
        sampleGuildId,
        sampleTargetId,
        'system',
        'error',
        expect.objectContaining({
          reason: 'cas_failed_member_not_in_target_channel',
          actualChannelId: channelCId,
          targetChannelId: channelBId,
        }),
        expect.anything(),
      );
    });
  });

  describe('14. Pilot Safety Hardening: Channel Allowlist, Consent Manager & Participant Self-Opt-Out', () => {
    it('ConsentManager creates request, prevents duplicates, rejects unauthorized clickers, and prevents replay', () => {
      const consentMgr = new ConsentManager();
      const guildId = '1538571109430075432';
      const targetUserId = '888888888888888888';
      const ownerId = '910768180111224842';

      expect(consentMgr.hasPendingRequest(guildId, targetUserId)).toBe(false);

      const req = consentMgr.createPendingRequest({
        guildId,
        targetUserId,
        ownerId,
        durationMinutes: 10,
        intervalSeconds: 60,
        orderedChannelIds: ['vc-1', 'vc-2'],
        ttlSeconds: 60,
      });

      expect(consentMgr.hasPendingRequest(guildId, targetUserId)).toBe(true);

      // Duplicate request rejected
      expect(() => {
        consentMgr.createPendingRequest({
          guildId,
          targetUserId,
          ownerId,
          durationMinutes: 5,
          intervalSeconds: 30,
          orderedChannelIds: ['vc-1', 'vc-2'],
        });
      }).toThrow(/already pending/);

      // Unauthorized user click rejected without consuming request
      const unauthRes = consentMgr.consumeResponse(req.requestId, 'intruder-id', 'accept');
      expect(unauthRes.status).toBe('unauthorized');
      expect(consentMgr.hasPendingRequest(guildId, targetUserId)).toBe(true);

      // Authorized participant click accepted and consumed
      const authRes = consentMgr.consumeResponse(req.requestId, targetUserId, 'accept');
      expect(authRes.status).toBe('accepted');
      expect(consentMgr.hasPendingRequest(guildId, targetUserId)).toBe(false);

      // Replay attack rejected: cannot consume same request twice
      const replayRes = consentMgr.consumeResponse(req.requestId, targetUserId, 'accept');
      expect(replayRes.status).toBe('not_found');
    });

    it('ConsentManager rejects expired requests', () => {
      const consentMgr = new ConsentManager();
      const req = consentMgr.createPendingRequest({
        guildId: 'g1',
        targetUserId: 'u1',
        ownerId: 'o1',
        durationMinutes: 5,
        intervalSeconds: 30,
        orderedChannelIds: ['vc-1', 'vc-2'],
        ttlSeconds: -1, // Expired immediately
      });

      const res = consentMgr.consumeResponse(req.requestId, 'u1', 'accept');
      expect(res.status).toBe('expired');
      expect(consentMgr.hasPendingRequest('g1', 'u1')).toBe(false);
    });

    it('getEligibleVoiceChannels in pilot mode strictly enforces explicit allowlist and rejects all other channels', () => {
      const oldPilotMode = process.env.PUNISHMENT_PILOT_MODE;
      const oldPilotIds = process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS;
      const oldNodeEnv = process.env.NODE_ENV;

      try {
        process.env.NODE_ENV = 'production'; // simulate non-test so pilot mode evaluates
        process.env.PUNISHMENT_PILOT_MODE = 'true';
        process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS = 'pilot-1,pilot-2';

        const service = new PunishmentService();
        const guild = {
          afkChannelId: 'afk-channel',
          members: {
            me: { permissions: { has: () => true } },
          },
          channels: {
            cache: new Collection([
              // In allowlist, valid voice:
              ['pilot-1', { id: 'pilot-1', name: 'Pilot 1', type: ChannelType.GuildVoice, rawPosition: 1, permissionsFor: () => ({ has: () => true }) }],
              ['pilot-2', { id: 'pilot-2', name: 'Pilot 2', type: ChannelType.GuildVoice, rawPosition: 2, permissionsFor: () => ({ has: () => true }) }],
              // NOT in allowlist:
              ['study-room', { id: 'study-room', name: 'Study Room', type: ChannelType.GuildVoice, rawPosition: 3, permissionsFor: () => ({ has: () => true }) }],
              ['hangout', { id: 'hangout', name: 'Hangout', type: ChannelType.GuildVoice, rawPosition: 4, permissionsFor: () => ({ has: () => true }) }],
              // In allowlist, but stage channel:
              ['pilot-stage', { id: 'pilot-stage', name: 'Pilot Stage', type: ChannelType.GuildStageVoice, rawPosition: 5, permissionsFor: () => ({ has: () => true }) }],
            ]),
          },
        } as unknown as Guild;

        const eligible = service.discoverEligibleVoiceChannels(guild);
        expect(eligible.map(c => c.id)).toEqual(['pilot-1', 'pilot-2']);
      } finally {
        process.env.PUNISHMENT_PILOT_MODE = oldPilotMode;
        process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS = oldPilotIds;
        process.env.NODE_ENV = oldNodeEnv;
      }
    });

    it('stopPunishment permits participant self-opt-out and rejects unauthorized third parties', async () => {
      const targetUserId = '888888888888888888';
      const ownerId = '910768180111224842';
      const intruderId = '444444444444444444';
      const otherTargetId = '777777777777777777';

      process.env.BOT_OWNER_ID = ownerId;
      const service = new PunishmentService();
      vi.spyOn(service['repository'], 'checkoutClient').mockResolvedValue({ release: vi.fn(), query: vi.fn().mockResolvedValue({ rowCount: 1, rows: [] }) } as unknown as pg.PoolClient);
      vi.spyOn(service['repository'], 'tryAdvisoryLock').mockResolvedValue(true);
      vi.spyOn(service['repository'], 'unlockAdvisoryLock').mockResolvedValue(true);

      const activeRecord: VoicePunishmentRecord = {
        id: 'punish-opt-out-test',
        guildId: sampleGuildId,
        targetUserId,
        initiatingOwnerId: ownerId,
        orderedChannelIds: [channelAId, channelBId],
        currentChannelIndex: 0,
        channelIntervalSeconds: 60,
        remainingChannelSeconds: 60,
        currentChannelStartTimestamp: new Date(),
        overallDurationSeconds: 600,
        overallDeadlineAt: new Date(Date.now() + 600000),
        status: 'active',
        cancellationReason: null,
        executionOwner: 'worker-1',
        leaseExpiresAt: new Date(Date.now() + 45000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(service['repository'], 'getActiveOrPausedPunishment').mockResolvedValue(activeRecord);
      const cancelSpy = vi.spyOn(service['repository'], 'cancelPunishment').mockResolvedValue(true);
      const auditSpy = vi.spyOn(service['repository'], 'recordAuditLog').mockResolvedValue('audit-id');

      // 1. Intruder attempts to stop -> Rejected
      const intruderRes = await service.stopPunishment(sampleGuildId, targetUserId, intruderId, 'Malicious cancel');
      expect(intruderRes.success).toBe(false);
      expect(intruderRes.message).toMatch(/Unauthorized/);

      // 2. Participant attempts to stop someone else -> Rejected
      const crossCancelRes = await service.stopPunishment(sampleGuildId, otherTargetId, targetUserId, 'Cancel other');
      expect(crossCancelRes.success).toBe(false);
      expect(crossCancelRes.message).toMatch(/Unauthorized/);

      // 3. Participant stops their OWN session -> Accepted as participant opt-out
      const selfOptOutRes = await service.stopPunishment(sampleGuildId, targetUserId, targetUserId, 'I want to leave');
      expect(selfOptOutRes.success).toBe(true);
      expect(cancelSpy).toHaveBeenCalledWith('punish-opt-out-test', 'I want to leave', expect.anything());
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-opt-out-test',
        sampleGuildId,
        targetUserId,
        targetUserId,
        'stop',
        expect.objectContaining({
          stoppedBy: 'participant_opt_out',
        }),
        expect.anything(),
      );

      // 4. Owner stops session -> Accepted as owner stop
      const ownerStopRes = await service.stopPunishment(sampleGuildId, targetUserId, ownerId, 'Owner stopped');
      expect(ownerStopRes.success).toBe(true);
      expect(auditSpy).toHaveBeenCalledWith(
        'punish-opt-out-test',
        sampleGuildId,
        targetUserId,
        ownerId,
        'stop',
        expect.objectContaining({
          stoppedBy: 'owner_stop',
        }),
        expect.anything(),
      );
    });
  });

  // ==========================================
  // 15. Operating Modes: Pilot Mode vs Normal Production Mode
  // ==========================================
  describe('15. Two Distinct Operating Modes: Pilot Mode vs Normal Production Mode', () => {
    const createMockChannel = (
      id: string,
      name: string,
      type: ChannelType,
      position: number,
      hasView = true,
      hasConnect = true,
      hasMove = true,
    ) => {
      let perms = 0n;
      if (hasView) perms |= PermissionsBitField.Flags.ViewChannel;
      if (hasConnect) perms |= PermissionsBitField.Flags.Connect;
      if (hasMove) perms |= PermissionsBitField.Flags.MoveMembers;

      return {
        id,
        name,
        type,
        rawPosition: position,
        permissionsFor: vi.fn().mockReturnValue(new PermissionsBitField(perms)),
      } as unknown as VoiceBasedChannel;
    };

    const mockGuildWithDiverseChannels = (afkId: string | null = null) => {
      const channels = new Collection<string, VoiceBasedChannel>();

      // 2 designated private pilot channels
      channels.set('pilot-1', createMockChannel('pilot-1', '🏛️・the-inner-circle', ChannelType.GuildVoice, 1));
      channels.set('pilot-2', createMockChannel('pilot-2', '✦・Founders-VC', ChannelType.GuildVoice, 2));

      // 3 eligible public community voice channels
      channels.set('pub-study', createMockChannel('pub-study', '📚・Study Room', ChannelType.GuildVoice, 3));
      channels.set('pub-hangout', createMockChannel('pub-hangout', '🎤・Hangout', ChannelType.GuildVoice, 4));
      channels.set('pub-gaming', createMockChannel('pub-gaming', '🎮・Gaming', ChannelType.GuildVoice, 5));

      // Ineligible channels
      channels.set('stage-room', createMockChannel('stage-room', 'Stage Event', ChannelType.GuildStageVoice, 6));
      channels.set('afk-room', createMockChannel('afk-room', 'AFK Channel', ChannelType.GuildVoice, 7));
      channels.set('no-move-room', createMockChannel('no-move-room', 'Restricted VC', ChannelType.GuildVoice, 8, true, true, false));
      channels.set('no-view-room', createMockChannel('no-view-room', 'Hidden VC', ChannelType.GuildVoice, 9, false, true, true));

      const me = {
        permissions: new PermissionsBitField(PermissionsBitField.Flags.MoveMembers),
      } as unknown as GuildMember;

      return {
        id: sampleGuildId,
        afkChannelId: afkId ?? 'afk-room',
        members: { me },
        channels: { cache: channels },
      } as unknown as Guild;
    };

    it('PILOT MODE: strictly restricts discovery to configured pilot channel IDs and cannot escape to public channels', () => {
      process.env.PUNISHMENT_PILOT_MODE = 'true';
      process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS = 'pilot-1,pilot-2';

      const guild = mockGuildWithDiverseChannels();
      const discovered = service.discoverEligibleVoiceChannels(guild);

      // Must discover ONLY the 2 pilot channels, never escaping to pub-study, pub-hangout, pub-gaming
      expect(discovered).toHaveLength(2);
      expect(discovered.map((c) => c.id)).toEqual(['pilot-1', 'pilot-2']);
      expect(discovered.some((c) => c.name.includes('Study Room'))).toBe(false);
      expect(discovered.some((c) => c.name.includes('Hangout'))).toBe(false);
    });

    it('PILOT MODE: fails closed (returns empty list) if allowlist is missing or has fewer than 2 valid channels', () => {
      process.env.PUNISHMENT_PILOT_MODE = 'true';

      // 1. Missing allowlist
      delete process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS;
      const guild = mockGuildWithDiverseChannels();
      expect(service.discoverEligibleVoiceChannels(guild)).toHaveLength(0);

      // 2. Allowlist with only 1 channel ID
      process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS = 'pilot-1';
      expect(service.discoverEligibleVoiceChannels(guild)).toHaveLength(0);

      // 3. Allowlist with channels that do not exist or lack bot permissions
      process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS = 'nonexistent-1,nonexistent-2';
      expect(service.discoverEligibleVoiceChannels(guild)).toHaveLength(0);
    });

    it('NORMAL PRODUCTION MODE: discovers all eligible public standard GuildVoice channels across the guild', () => {
      process.env.PUNISHMENT_PILOT_MODE = 'false';
      delete process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS;

      const guild = mockGuildWithDiverseChannels();
      const discovered = service.discoverEligibleVoiceChannels(guild);

      // Discovers all standard GuildVoice channels that have ViewChannel, Connect, and MoveMembers:
      // pilot-1 (pos 1), pilot-2 (pos 2), pub-study (pos 3), pub-hangout (pos 4), pub-gaming (pos 5)
      expect(discovered).toHaveLength(5);
      const ids = discovered.map((c) => c.id);
      expect(ids).toContain('pub-study');
      expect(ids).toContain('pub-hangout');
      expect(ids).toContain('pub-gaming');
      expect(ids).toContain('pilot-1');
      expect(ids).toContain('pilot-2');

      // Excluded:
      expect(ids).not.toContain('stage-room'); // Excludes Stage channel
      expect(ids).not.toContain('afk-room');   // Excludes AFK channel
      expect(ids).not.toContain('no-move-room'); // Excludes channel lacking MoveMembers
      expect(ids).not.toContain('no-view-room'); // Excludes channel lacking ViewChannel
    });

    it('NORMAL PRODUCTION MODE: preserves participant consent, owner authorization, and audit trail', async () => {
      process.env.PUNISHMENT_PILOT_MODE = 'false';

      // Owner verification still enforced in normal production mode
      const nonOwnerAuth = service.verifyOwner('random-intruder');
      expect(nonOwnerAuth.authorized).toBe(false);

      const ownerAuth = service.verifyOwner(sampleOwnerId);
      expect(ownerAuth.authorized).toBe(true);

      // ConsentManager functions identically in normal production mode
      const consentMgr = new ConsentManager();
      const request = consentMgr.createPendingRequest({
        targetUserId: sampleTargetId,
        ownerId: sampleOwnerId,
        guildId: sampleGuildId,
        durationMinutes: 5,
        intervalSeconds: 60,
        orderedChannelIds: ['pub-study', 'pub-hangout'],
      });

      expect(request).toBeDefined();
      expect(request.orderedChannelIds).toEqual(['pub-study', 'pub-hangout']);

      // Only participant can accept consent
      const accepted = consentMgr.consumeResponse(request.requestId, sampleTargetId, 'accept');
      expect(accepted.status).toBe('accepted');
    });
  });

  // ==========================================
  // 16. Public Consent Delivery & Anti-Abuse Flow (/punish)
  // ==========================================
  describe('16. Public Consent Delivery & Anti-Abuse Flow (/punish)', () => {
    beforeEach(() => {
      getConsentManager().clearForTesting();
      process.env.BOT_OWNER_ID = sampleOwnerId;
      process.env.PUNISHMENT_PILOT_MODE = 'true';
      process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS = `${channelAId},${channelBId}`;
    });
    function createMockTextChannel(hasSend = true, hasEmbed = true, hasView = true) {
      let perms = 0n;
      if (hasView) perms |= PermissionsBitField.Flags.ViewChannel;
      if (hasSend) perms |= PermissionsBitField.Flags.SendMessages;
      if (hasEmbed) perms |= PermissionsBitField.Flags.EmbedLinks;

      const mockPromptMessage = {
        id: 'consent-msg-123',
        awaitMessageComponent: vi.fn(),
        edit: vi.fn().mockResolvedValue(true),
      };

      return {
        id: 'text-ch-456',
        name: 'testing-ground',
        permissionsFor: vi.fn().mockReturnValue(new PermissionsBitField(perms)),
        send: vi.fn().mockResolvedValue(mockPromptMessage),
        mockPromptMessage,
      };
    }

    it('sends consent prompt publicly via channel.send() and gives owner ephemeral confirmation', async () => {
      const mockChannel = createMockTextChannel(true, true, true);
      const targetUser = { id: sampleTargetId };

      const mockInteraction = {
        user: { id: sampleOwnerId },
        guildId: sampleGuildId,
        channelId: mockChannel.id,
        channel: mockChannel,
        guild: {
          id: sampleGuildId,
          name: 'IITJ Production',
          members: {
            me: { id: 'bot-id' },
            fetch: vi.fn().mockResolvedValue({
              id: sampleTargetId,
              voice: { channel: { id: channelAId } },
            }),
          },
          channels: {
            cache: new Collection([
              [channelAId, { id: channelAId, name: 'VC1', type: ChannelType.GuildVoice, rawPosition: 1, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
              [channelBId, { id: channelBId, name: 'VC2', type: ChannelType.GuildVoice, rawPosition: 2, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
            ]),
          },
        },
        options: {
          getUser: vi.fn().mockReturnValue(targetUser),
          getInteger: vi.fn((opt) => (opt === 'duration' ? 5 : 60)),
        },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      // Mock target accepting the button
      const mockButtonResponse = {
        customId: 'punish_consent_accept:pending-req-id',
        user: { id: sampleTargetId },
        update: vi.fn().mockResolvedValue(true),
      };
      mockChannel.mockPromptMessage.awaitMessageComponent.mockImplementation(async (opts: { filter: (i: unknown) => Promise<boolean> }) => {
        // Test filter accepts target
        const allowed = await opts.filter({
          user: { id: sampleTargetId },
          reply: vi.fn(),
        });
        expect(allowed).toBe(true);

        return {
          ...mockButtonResponse,
          customId: `punish_consent_accept:${service.getConsentManager ? '' : ''}`,
        };
      });

      // Spy on startPunishment
      const startSpy = vi.spyOn(service, 'startPunishment').mockResolvedValue({
        success: true,
        message: 'Rotation active',
        punishment: {
          id: 'test-p-1',
          guildId: sampleGuildId,
          targetUserId: sampleTargetId,
          initiatingOwnerId: sampleOwnerId,
          orderedChannelIds: [channelAId, channelBId],
          channelIntervalSeconds: 60,
          overallDurationSeconds: 300,
          overallDeadlineAt: new Date(Date.now() + 300000),
        } as unknown as VoicePunishmentRecord,
      });

      await handlePunish(mockInteraction);

      // Verify channel.send() was used (public), NOT ephemeral followUp
      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      expect(mockChannel.send).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(`<@${sampleTargetId}>, your explicit consent is required`),
          embeds: expect.any(Array),
          components: expect.any(Array),
        }),
      );

      // Verify owner received ephemeral confirmation identifying the channel
      expect(mockInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(`A public consent prompt has been dispatched to <@${sampleTargetId}> in <#${mockChannel.id}>`),
        }),
      );
      expect(startSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects owner or third parties clicking the target buttons with ephemeral error', async () => {
      const mockChannel = createMockTextChannel(true, true, true);
      const targetUser = { id: sampleTargetId };

      let capturedFilter: ((btnInteraction: { user: { id: string }; reply: ReturnType<typeof vi.fn> }) => Promise<boolean>) | null = null;

      mockChannel.mockPromptMessage.awaitMessageComponent.mockImplementation((opts: { filter: typeof capturedFilter }) => {
        capturedFilter = opts.filter;
        return new Promise(() => {}); // hang to check filter
      });

      const mockInteraction = {
        user: { id: sampleOwnerId },
        guildId: sampleGuildId,
        channelId: mockChannel.id,
        channel: mockChannel,
        guild: {
          id: sampleGuildId,
          members: {
            me: { id: 'bot-id' },
            fetch: vi.fn().mockResolvedValue({
              id: sampleTargetId,
              voice: { channel: { id: channelAId } },
            }),
          },
          channels: {
            cache: new Collection([
              [channelAId, { id: channelAId, name: 'VC1', type: ChannelType.GuildVoice, rawPosition: 1, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
              [channelBId, { id: channelBId, name: 'VC2', type: ChannelType.GuildVoice, rawPosition: 2, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
            ]),
          },
        },
        options: {
          getUser: vi.fn().mockReturnValue(targetUser),
          getInteger: vi.fn((opt) => (opt === 'duration' ? 5 : 60)),
        },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      void handlePunish(mockInteraction);

      // Wait a microtask for prompt to be sent
      await new Promise((r) => setTimeout(r, 10));

      expect(capturedFilter).not.toBeNull();

      // 1. Owner clicks -> rejected
      const ownerReplyMock = vi.fn();
      const ownerAllowed = await capturedFilter!({
        user: { id: sampleOwnerId },
        reply: ownerReplyMock,
      });
      expect(ownerAllowed).toBe(false);
      expect(ownerReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(`Only the targeted member (<@${sampleTargetId}>) can respond`),
        }),
      );

      // 2. Unrelated user clicks -> rejected
      const strangerReplyMock = vi.fn();
      const strangerAllowed = await capturedFilter!({
        user: { id: 'stranger-999' },
        reply: strangerReplyMock,
      });
      expect(strangerAllowed).toBe(false);
      expect(strangerReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(`Only the targeted member (<@${sampleTargetId}>) can respond`),
        }),
      );
    });

    it('aborts cleanly and creates no punishment when target declines', async () => {
      const mockChannel = createMockTextChannel(true, true, true);
      const targetUser = { id: sampleTargetId };

      const mockButtonResponse = {
        customId: 'punish_consent_decline:req-1',
        user: { id: sampleTargetId },
        update: vi.fn().mockResolvedValue(true),
      };

      mockChannel.mockPromptMessage.awaitMessageComponent.mockResolvedValue(mockButtonResponse);

      const mockInteraction = {
        user: { id: sampleOwnerId },
        guildId: sampleGuildId,
        channelId: mockChannel.id,
        channel: mockChannel,
        guild: {
          id: sampleGuildId,
          members: {
            me: { id: 'bot-id' },
            fetch: vi.fn().mockResolvedValue({
              id: sampleTargetId,
              voice: { channel: { id: channelAId } },
            }),
          },
          channels: {
            cache: new Collection([
              [channelAId, { id: channelAId, name: 'VC1', type: ChannelType.GuildVoice, rawPosition: 1, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
              [channelBId, { id: channelBId, name: 'VC2', type: ChannelType.GuildVoice, rawPosition: 2, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
            ]),
          },
        },
        options: {
          getUser: vi.fn().mockReturnValue(targetUser),
          getInteger: vi.fn((opt) => (opt === 'duration' ? 5 : 60)),
        },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      const startSpy = vi.spyOn(service, 'startPunishment');

      await handlePunish(mockInteraction);

      expect(mockButtonResponse.update).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('has **declined** consent'),
        }),
      );
      expect(mockInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('declined consent'),
        }),
      );
      expect(startSpy).not.toHaveBeenCalled();
    });

    it('fails closed and creates no punishment when text channel lacks bot permissions', async () => {
      // Channel missing EmbedLinks
      const mockChannel = createMockTextChannel(true, false, true);
      const targetUser = { id: sampleTargetId };

      const mockInteraction = {
        user: { id: sampleOwnerId },
        guildId: sampleGuildId,
        channelId: mockChannel.id,
        channel: mockChannel,
        guild: {
          id: sampleGuildId,
          members: {
            me: { id: 'bot-id' },
            fetch: vi.fn().mockResolvedValue({
              id: sampleTargetId,
              voice: { channel: { id: channelAId } },
            }),
          },
          channels: {
            cache: new Collection([
              [channelAId, { id: channelAId, name: 'VC1', type: ChannelType.GuildVoice, rawPosition: 1, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
              [channelBId, { id: channelBId, name: 'VC2', type: ChannelType.GuildVoice, rawPosition: 2, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
            ]),
          },
        },
        options: {
          getUser: vi.fn().mockReturnValue(targetUser),
          getInteger: vi.fn((opt) => (opt === 'duration' ? 5 : 60)),
        },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      const startSpy = vi.spyOn(service, 'startPunishment');

      await handlePunish(mockInteraction);

      expect(mockChannel.send).not.toHaveBeenCalled();
      expect(mockInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('lacks required permissions'),
        }),
      );
      expect(startSpy).not.toHaveBeenCalled();
    });

    it('fails closed and creates no punishment when channel.send() throws delivery error', async () => {
      const mockChannel = createMockTextChannel(true, true, true);
      mockChannel.send.mockRejectedValue(new Error('Discord API 50001: Missing Access'));
      const targetUser = { id: sampleTargetId };

      const mockInteraction = {
        user: { id: sampleOwnerId },
        guildId: sampleGuildId,
        channelId: mockChannel.id,
        channel: mockChannel,
        guild: {
          id: sampleGuildId,
          members: {
            me: { id: 'bot-id' },
            fetch: vi.fn().mockResolvedValue({
              id: sampleTargetId,
              voice: { channel: { id: channelAId } },
            }),
          },
          channels: {
            cache: new Collection([
              [channelAId, { id: channelAId, name: 'VC1', type: ChannelType.GuildVoice, rawPosition: 1, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
              [channelBId, { id: channelBId, name: 'VC2', type: ChannelType.GuildVoice, rawPosition: 2, permissionsFor: () => new PermissionsBitField(PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.Connect | PermissionsBitField.Flags.MoveMembers) }],
            ]),
          },
        },
        options: {
          getUser: vi.fn().mockReturnValue(targetUser),
          getInteger: vi.fn((opt) => (opt === 'duration' ? 5 : 60)),
        },
        deferReply: vi.fn().mockResolvedValue(true),
        editReply: vi.fn().mockResolvedValue(true),
      } as unknown as ChatInputCommandInteraction;

      const startSpy = vi.spyOn(service, 'startPunishment');

      await handlePunish(mockInteraction);

      expect(mockInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Failed to deliver the consent prompt'),
        }),
      );
      expect(startSpy).not.toHaveBeenCalled();
    });
  });
});
