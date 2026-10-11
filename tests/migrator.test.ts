import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import type pg from 'pg';
import {
  getMigrationFiles,
  runMigrations,
  ensureMigrationTable,
  MIGRATION_ADVISORY_LOCK_ID,
} from '../src/database/migrator.js';

describe('Database Migration System (Mocked Unit Tests)', () => {
  const migrationsDir = path.resolve(process.cwd(), 'database/migrations');

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Migration Discovery and Ordering', () => {
    it('discovers and sorts migration files in deterministic ascending order', () => {
      const files = getMigrationFiles(migrationsDir);
      expect(files.length).toBeGreaterThanOrEqual(1);
      expect(files).toContain('001_initial_schema.sql');

      // Verify strict sorting order
      const sorted = [...files].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
      );
      expect(files).toEqual(sorted);
    });

    it('throws a descriptive error if the migrations directory does not exist', () => {
      const invalidPath = path.resolve(process.cwd(), 'non_existent_migrations_dir');
      expect(() => getMigrationFiles(invalidPath)).toThrowError(/Migrations directory not found/);
    });
  });

  describe('Migration Table Initialization', () => {
    it('executes CREATE TABLE IF NOT EXISTS schema_migrations', async () => {
      const queryMock = vi.fn().mockResolvedValue({ rows: [] });
      const fakeClient = { query: queryMock } as unknown as pg.PoolClient;

      await ensureMigrationTable(fakeClient);

      expect(queryMock).toHaveBeenCalledTimes(1);
      const queryStr = queryMock.mock.calls[0]?.[0] as string;
      expect(queryStr).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
    });
  });

  describe('Migration Execution Workflow', () => {
    it('acquires advisory lock, applies pending migration in a transaction, and records it', async () => {
      const executedQueries: Array<{ sql: string; values?: unknown[] }> = [];

      const queryMock = vi.fn().mockImplementation((sql: string, values?: unknown[]) => {
        executedQueries.push({ sql, values });

        // When checking applied migrations:
        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          return Promise.resolve({ rows: [] }); // None applied yet
        }
        return Promise.resolve({ rows: [] });
      });

      const releaseMock = vi.fn();
      const fakeClient = {
        query: queryMock,
        release: releaseMock,
      } as unknown as pg.PoolClient;

      const fakePool = {
        connect: vi.fn().mockResolvedValue(fakeClient),
      } as unknown as pg.Pool;

      const result = await runMigrations(fakePool, migrationsDir);

      expect(result.applied).toContain('001_initial_schema.sql');
      expect(result.skipped).toHaveLength(0);

      // Verify advisory lock was acquired with expected lock ID
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_lock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);

      // Verify transaction cycle: BEGIN -> Migration SQL -> INSERT INTO schema_migrations -> COMMIT
      const querySqls = executedQueries.map((q) => q.sql);
      expect(querySqls).toContain('BEGIN');
      expect(querySqls).toContain('COMMIT');
      expect(
        executedQueries.some(
          (q) =>
            q.sql.includes('INSERT INTO schema_migrations') &&
            q.values?.[0] === '001_initial_schema.sql',
        ),
      ).toBe(true);

      // Verify advisory lock was unlocked in finally block and client released
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });

    it('skips migrations that have already been applied', async () => {
      const queryMock = vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          const files = getMigrationFiles(migrationsDir);
          return Promise.resolve({
            rows: files.map((f) => ({ name: f, applied_at: new Date() })),
          });
        }
        return Promise.resolve({ rows: [] });
      });

      const releaseMock = vi.fn();
      const fakeClient = {
        query: queryMock,
        release: releaseMock,
      } as unknown as pg.PoolClient;

      const fakePool = {
        connect: vi.fn().mockResolvedValue(fakeClient),
      } as unknown as pg.Pool;

      const result = await runMigrations(fakePool, migrationsDir);

      expect(result.applied).toHaveLength(0);
      expect(result.skipped).toContain('001_initial_schema.sql');

      // Should not have started a transaction for skipped migration
      const querySqls = queryMock.mock.calls.map((c) => c[0]);
      expect(querySqls).not.toContain('BEGIN');
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });

    it('rolls back transaction on failure and does not record the failed migration in schema_migrations', async () => {
      const executedQueries: string[] = [];

      const queryMock = vi.fn().mockImplementation((sql: string) => {
        executedQueries.push(sql);

        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          return Promise.resolve({ rows: [] });
        }

        // Simulate failure on executing migration DDL
        if (sql.includes('CREATE TABLE IF NOT EXISTS guilds')) {
          throw new Error('Simulated PostgreSQL syntax error');
        }

        return Promise.resolve({ rows: [] });
      });

      const releaseMock = vi.fn();
      const fakeClient = {
        query: queryMock,
        release: releaseMock,
      } as unknown as pg.PoolClient;

      const fakePool = {
        connect: vi.fn().mockResolvedValue(fakeClient),
      } as unknown as pg.Pool;

      await expect(runMigrations(fakePool, migrationsDir)).rejects.toThrowError(
        /Simulated PostgreSQL syntax error/,
      );

      // Verify ROLLBACK was executed
      expect(executedQueries).toContain('ROLLBACK');

      // Verify migration was NOT committed or inserted into schema_migrations
      expect(executedQueries).not.toContain('COMMIT');
      expect(executedQueries.some((sql) => sql.includes('INSERT INTO schema_migrations'))).toBe(
        false,
      );

      // Verify lock was released even on failure
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });
  });
});
