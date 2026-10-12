import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import { ResourceRepository } from '../src/academic/repositories/resource.repository.js';

describe('ResourceRepository (Mocked Unit Tests)', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;
  let repository: ResourceRepository;

  const sampleGuildId = '123456789012345678';
  const sampleSubjectId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const sampleUserId = '987654321098765432';

  beforeEach(() => {
    queryMock = vi.fn();
    fakePool = {
      query: queryMock,
    } as unknown as pg.Pool;
    repository = new ResourceRepository(fakePool);
  });

  describe('Resource Creation & Deactivation', () => {
    it('creates resource using parameterized SQL with active and published defaults', async () => {
      const fakeRow = {
        id: 'res-uuid-1',
        guild_id: sampleGuildId,
        subject_id: sampleSubjectId,
        title: 'Week 1 Linear Algebra Notes',
        description: 'Matrix multiplication walkthrough',
        url: 'https://drive.google.com/file/d/xyz',
        category: 'Notes',
        contributor_id: sampleUserId,
        is_published: true,
        is_active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const resource = await repository.createResource({
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Week 1 Linear Algebra Notes',
        description: 'Matrix multiplication walkthrough',
        url: 'https://drive.google.com/file/d/xyz',
        category: 'Notes',
        contributorId: sampleUserId,
      });

      expect(resource.id).toBe('res-uuid-1');
      expect(resource.isActive).toBe(true);
      expect(resource.isPublished).toBe(true);
      expect(queryMock).toHaveBeenCalledTimes(1);
      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('INSERT INTO resources');
      expect(params).toEqual([
        sampleGuildId,
        sampleSubjectId,
        'Week 1 Linear Algebra Notes',
        'Matrix multiplication walkthrough',
        'https://drive.google.com/file/d/xyz',
        'Notes',
        sampleUserId,
      ]);
    });

    it('soft-deactivates resource to preserve auditability without hard delete', async () => {
      const fakeRow = {
        id: 'res-uuid-1',
        guild_id: sampleGuildId,
        subject_id: sampleSubjectId,
        title: 'Week 1 Linear Algebra Notes',
        description: null,
        url: 'https://drive.google.com/file/d/xyz',
        category: 'Notes',
        contributor_id: sampleUserId,
        is_published: true,
        is_active: false,
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const deactivated = await repository.deactivateResource(sampleGuildId, 'res-uuid-1');
      expect(deactivated).not.toBeNull();
      expect(deactivated?.isActive).toBe(false);

      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('UPDATE resources');
      expect(sql).toContain('SET is_active = FALSE');
      expect(params).toEqual([sampleGuildId, 'res-uuid-1']);
    });

    it('returns null when deactivating a non-existent or already inactive resource', async () => {
      queryMock.mockResolvedValueOnce({ rows: [] });

      const deactivated = await repository.deactivateResource(sampleGuildId, 'missing-id');
      expect(deactivated).toBeNull();
    });

    it('queries active resource by subject and URL for duplicate prevention', async () => {
      const fakeRow = {
        id: 'res-uuid-1',
        guild_id: sampleGuildId,
        subject_id: sampleSubjectId,
        title: 'Existing Notes',
        description: null,
        url: 'https://drive.google.com/file/d/xyz',
        category: 'Notes',
        contributor_id: sampleUserId,
        is_published: true,
        is_active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };
      queryMock.mockResolvedValueOnce({ rows: [fakeRow] });

      const found = await repository.getActiveResourceBySubjectAndUrl(
        sampleGuildId,
        sampleSubjectId,
        'https://drive.google.com/file/d/xyz',
      );

      expect(found).not.toBeNull();
      expect(found?.id).toBe('res-uuid-1');
      const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain(
        'WHERE guild_id = $1 AND subject_id = $2 AND url = $3 AND is_active = TRUE',
      );
      expect(params).toEqual([
        sampleGuildId,
        sampleSubjectId,
        'https://drive.google.com/file/d/xyz',
      ]);
    });
  });

  describe('Search, Filters, Pagination & Guild Isolation', () => {
    it('enforces guild isolation and excludes inactive resources in search queries', async () => {
      // Call 1: COUNT query
      queryMock.mockResolvedValueOnce({ rows: [{ total: 1 }] });
      // Call 2: Items query
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'res-uuid-1',
            guild_id: sampleGuildId,
            subject_id: sampleSubjectId,
            title: 'Week 1 Notes',
            description: null,
            url: 'https://example.com/notes',
            category: 'Notes',
            contributor_id: sampleUserId,
            is_published: true,
            is_active: true,
            created_at: new Date(),
            updated_at: new Date(),
            subject_code: 'BDA',
            subject_name: 'BDA',
          },
        ],
      });

      const result = await repository.searchResources({
        guildId: sampleGuildId,
        query: 'Week 1',
        subjectCode: 'BDA',
        category: 'Notes',
        page: 1,
        limit: 5,
      });

      expect(result.total).toBe(1);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.subjectCode).toBe('BDA');

      // Verify queries strictly enforce guild isolation and active status
      for (const call of queryMock.mock.calls) {
        const sql = call[0] as string;
        expect(sql).toContain('r.guild_id = $1');
        expect(sql).toContain('r.is_active = TRUE');
        expect(sql).toContain('r.is_published = TRUE');
      }
    });

    it('calculates pagination pages properly', async () => {
      queryMock.mockResolvedValueOnce({ rows: [{ total: 12 }] }); // 12 total items
      queryMock.mockResolvedValueOnce({ rows: [] });

      const result = await repository.searchResources({
        guildId: sampleGuildId,
        page: 2,
        limit: 5,
      });

      expect(result.total).toBe(12);
      expect(result.page).toBe(2);
      expect(result.pageSize).toBe(5);
      expect(result.totalPages).toBe(3); // ceil(12 / 5) = 3
    });
  });
});
