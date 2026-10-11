import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import { SubjectRepository } from '../src/academic/repositories/subject.repository.js';

describe('SubjectRepository (Mocked Unit Tests)', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;
  let repository: SubjectRepository;

  const sampleGuildId = '123456789012345678';

  beforeEach(() => {
    queryMock = vi.fn();
    fakePool = {
      query: queryMock,
    } as unknown as pg.Pool;
    repository = new SubjectRepository(fakePool);
  });

  describe('Subject Seeding & Idempotency', () => {
    it('inserts new subject when not present and reports created: true', async () => {
      const fakeRow = {
        id: 'uuid-1',
        guild_id: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'BDA',
        description: null,
        is_active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const result = await repository.upsertSeedSubject({
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'BDA',
      });

      expect(result.created).toBe(true);
      expect(result.subject.code).toBe('BDA');
      expect(queryMock).toHaveBeenCalledTimes(1);
      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('ON CONFLICT (guild_id, semester, code) DO NOTHING');
      expect(params).toEqual([sampleGuildId, 1, 'BDA', 'BDA', null]);
    });

    it('returns existing subject without duplicate insert and reports created: false', async () => {
      const existingRow = {
        id: 'uuid-existing',
        guild_id: sampleGuildId,
        semester: 1,
        code: 'LANA',
        name: 'LANA',
        description: 'Custom notes',
        is_active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };

      // Call 1: INSERT returns 0 rows (conflict occurred)
      queryMock.mockResolvedValueOnce({ rows: [] });
      // Call 2: SELECT existing subject
      queryMock.mockResolvedValueOnce({ rows: [existingRow] });

      const result = await repository.upsertSeedSubject({
        guildId: sampleGuildId,
        semester: 1,
        code: 'LANA',
        name: 'LANA',
      });

      expect(result.created).toBe(false);
      expect(result.subject.code).toBe('LANA');
      expect(result.subject.description).toBe('Custom notes');
    });
  });

  describe('Active Subjects Querying & Guild Isolation', () => {
    it('scopes subject retrieval strictly to the guildId with active filter', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'uuid-1',
            guild_id: sampleGuildId,
            semester: 1,
            code: 'BDA',
            name: 'BDA',
            description: null,
            is_active: true,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      const subjects = await repository.getActiveSubjects(sampleGuildId, 1);
      expect(subjects).toHaveLength(1);
      expect(subjects[0]?.code).toBe('BDA');

      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('WHERE guild_id = $1 AND is_active = TRUE');
      expect(params).toEqual([sampleGuildId, 1]);
    });
  });
});
