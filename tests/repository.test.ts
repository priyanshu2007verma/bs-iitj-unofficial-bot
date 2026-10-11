import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import {
  GuildConfigRepository,
  snowflakeSchema,
  updateGuildConfigSchema,
} from '../src/database/repositories/guild-config.repository.js';

describe('GuildConfigRepository (Mocked Unit Tests)', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;
  let repository: GuildConfigRepository;

  const sampleGuildId = '123456789012345678';
  const sampleChannelId = '987654321098765432';

  beforeEach(() => {
    queryMock = vi.fn();
    fakePool = {
      query: queryMock,
    } as unknown as pg.Pool;
    repository = new GuildConfigRepository(fakePool);
  });

  describe('Zod Input Validation', () => {
    it('validates Discord snowflake IDs properly', () => {
      expect(snowflakeSchema.safeParse('123456789012345678').success).toBe(true);
      expect(snowflakeSchema.safeParse('not-a-snowflake').success).toBe(false);
      expect(snowflakeSchema.safeParse('12345').success).toBe(false); // too short
    });

    it('validates updateGuildConfigSchema with optional/nullable fields', () => {
      const valid = updateGuildConfigSchema.safeParse({
        announcementsChannelId: sampleChannelId,
        resourcesChannelId: null,
      });
      expect(valid.success).toBe(true);

      const invalid = updateGuildConfigSchema.safeParse({
        announcementsChannelId: 'invalid-id',
      });
      expect(invalid.success).toBe(false);
    });

    it('rejects invalid inputs before sending SQL queries', async () => {
      await expect(repository.upsertGuild({ id: 'invalid', name: 'Valid Name' })).rejects.toThrow();
      expect(queryMock).not.toHaveBeenCalled();

      await expect(repository.getGuildConfig('invalid-id')).rejects.toThrow();
      expect(queryMock).not.toHaveBeenCalled();
    });
  });

  describe('Guild Upsert and Retrieval', () => {
    it('uses parameterized SQL to upsert a guild record', async () => {
      const fakeRow = {
        id: sampleGuildId,
        name: 'IITJ BS Server',
        joined_at: new Date('2026-01-01T00:00:00Z'),
        created_at: new Date('2026-01-01T00:00:00Z'),
        updated_at: new Date('2026-01-01T00:00:00Z'),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const guild = await repository.upsertGuild({
        id: sampleGuildId,
        name: 'IITJ BS Server',
      });

      expect(guild.id).toBe(sampleGuildId);
      expect(guild.name).toBe('IITJ BS Server');
      expect(queryMock).toHaveBeenCalledTimes(1);
      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('INSERT INTO guilds (id, name, updated_at)');
      expect(sql).toContain('ON CONFLICT (id) DO UPDATE');
      expect(params).toEqual([sampleGuildId, 'IITJ BS Server']);
    });

    it('retrieves an existing guild by ID using parameterized query', async () => {
      const fakeRow = {
        id: sampleGuildId,
        name: 'IITJ BS Server',
        joined_at: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const guild = await repository.getGuild(sampleGuildId);
      expect(guild).not.toBeNull();
      expect(guild?.id).toBe(sampleGuildId);

      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('WHERE id = $1');
      expect(params).toEqual([sampleGuildId]);
    });

    it('returns null when guild does not exist', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] });

      const guild = await repository.getGuild(sampleGuildId);
      expect(guild).toBeNull();
    });
  });

  describe('Guild Configuration Operations', () => {
    it('explicitly returns null when guild config does not exist', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] });

      const config = await repository.getGuildConfig(sampleGuildId);
      expect(config).toBeNull();
      expect(queryMock).toHaveBeenCalledWith(expect.stringContaining('WHERE guild_id = $1'), [
        sampleGuildId,
      ]);
    });

    it('returns parsed GuildConfig when record exists', async () => {
      const fakeRow = {
        guild_id: sampleGuildId,
        announcements_channel_id: sampleChannelId,
        resources_channel_id: null,
        classes_channel_id: null,
        tests_channel_id: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const config = await repository.getGuildConfig(sampleGuildId);
      expect(config).not.toBeNull();
      expect(config?.guildId).toBe(sampleGuildId);
      expect(config?.announcementsChannelId).toBe(sampleChannelId);
      expect(config?.resourcesChannelId).toBeNull();
    });

    it('throws explicit error on update if configuration does not exist', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] }); // 0 rows updated

      await expect(
        repository.updateGuildConfig(sampleGuildId, {
          announcementsChannelId: sampleChannelId,
        }),
      ).rejects.toThrowError(/Configuration for guild "123456789012345678" not found/);
    });

    it('updates configuration using parameterized query', async () => {
      const fakeUpdatedRow = {
        guild_id: sampleGuildId,
        announcements_channel_id: sampleChannelId,
        resources_channel_id: '111222333444555666',
        classes_channel_id: null,
        tests_channel_id: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeUpdatedRow] });

      const result = await repository.updateGuildConfig(sampleGuildId, {
        announcementsChannelId: sampleChannelId,
        resourcesChannelId: '111222333444555666',
      });

      expect(result.announcementsChannelId).toBe(sampleChannelId);
      expect(result.resourcesChannelId).toBe('111222333444555666');

      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('UPDATE guild_config');
      expect(params).toEqual([sampleGuildId, sampleChannelId, '111222333444555666']);
    });

    it('upsertGuildConfig initializes missing guild and config safely', async () => {
      const fakeGuildRow = {
        id: sampleGuildId,
        name: 'IITJ BS Server',
        joined_at: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      };
      const fakeConfigRow = {
        guild_id: sampleGuildId,
        announcements_channel_id: sampleChannelId,
        resources_channel_id: null,
        classes_channel_id: null,
        tests_channel_id: null,
        created_at: new Date(),
        updated_at: new Date(),
      };

      // Call 1: upsertGuild
      queryMock.mockResolvedValueOnce({ rows: [fakeGuildRow] });
      // Call 2: getGuildConfig (returns null -> not found)
      queryMock.mockResolvedValueOnce({ rows: [] });
      // Call 3: initGuildConfig -> upsertGuild
      queryMock.mockResolvedValueOnce({ rows: [fakeGuildRow] });
      // Call 4: initGuildConfig -> insert guild_config
      queryMock.mockResolvedValueOnce({ rows: [fakeConfigRow] });
      // Call 5: updateGuildConfig
      queryMock.mockResolvedValueOnce({ rows: [fakeConfigRow] });

      const config = await repository.upsertGuildConfig(
        sampleGuildId,
        { announcementsChannelId: sampleChannelId },
        'IITJ BS Server',
      );

      expect(config.guildId).toBe(sampleGuildId);
      expect(config.announcementsChannelId).toBe(sampleChannelId);
    });
  });
});
