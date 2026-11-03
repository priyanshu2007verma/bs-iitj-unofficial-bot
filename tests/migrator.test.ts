import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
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

    it('strictly excludes rollback files like rollback_017_harden_bucks_perimeter.sql', () => {
      const files = getMigrationFiles(migrationsDir);
      expect(files).not.toContain('rollback_017_harden_bucks_perimeter.sql');
      expect(files.some((file) => file.startsWith('rollback_'))).toBe(false);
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

    it('aborts before opening a migration transaction if a pending migration fails offline security validation', async () => {
      const executedQueries: string[] = [];
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrator_security_abort');
      fs.mkdirSync(testDir, { recursive: true });

      try {
        // Create an unhardened pending migration
        fs.writeFileSync(
          path.join(testDir, '019_unhardened.sql'),
          'CREATE FUNCTION fn_bad() RETURNS void AS $$ BEGIN END; $$ LANGUAGE plpgsql;',
        );

        const queryMock = vi.fn().mockImplementation((sql: string) => {
          executedQueries.push(sql);
          if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
            return Promise.resolve({ rows: [] }); // Pending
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

        await expect(runMigrations(fakePool, testDir)).rejects.toThrowError(
          /Database migration aborted by Security Validator!/,
        );

        // Crucial verification: BEGIN was NEVER executed!
        expect(executedQueries).not.toContain('BEGIN');
        expect(executedQueries).not.toContain('COMMIT');
        expect(executedQueries).not.toContain('ROLLBACK');

        // Advisory lock was acquired and cleanly unlocked
        expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_lock($1);', [
          MIGRATION_ADVISORY_LOCK_ID,
        ]);
        expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
          MIGRATION_ADVISORY_LOCK_ID,
        ]);
        expect(releaseMock).toHaveBeenCalledTimes(1);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rolls back migration transaction if schema_migrations insertion fails', async () => {
      const executedQueries: string[] = [];

      const queryMock = vi.fn().mockImplementation((sql: string) => {
        executedQueries.push(sql);

        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          return Promise.resolve({ rows: [] });
        }

        // Simulate failure on inserting into schema_migrations
        if (sql.includes('INSERT INTO schema_migrations')) {
          throw new Error('Simulated schema_migrations unique violation failure');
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
        /Simulated schema_migrations unique violation failure/,
      );

      // Verify ROLLBACK was executed
      expect(executedQueries).toContain('ROLLBACK');
      expect(executedQueries).not.toContain('COMMIT');

      // Verify lock was released
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('Controlled Single-Migration Execution (--only)', () => {
    it('applies only migration 017 when specified via options.only', async () => {
      const executedQueries: Array<{ sql: string; values?: unknown[] }> = [];

      const queryMock = vi.fn().mockImplementation((sql: string, values?: unknown[]) => {
        executedQueries.push({ sql, values });

        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          // Assume migrations 001..016 are already applied, 017 and 018 are pending
          const files = getMigrationFiles(migrationsDir);
          const appliedBefore017 = files.filter((f) => f < '017_');
          return Promise.resolve({
            rows: appliedBefore017.map((f) => ({ name: f, applied_at: new Date() })),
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

      const result = await runMigrations(fakePool, {
        migrationsDir,
        only: '017_harden_bucks_perimeter.sql',
      });

      expect(result.applied).toEqual(['017_harden_bucks_perimeter.sql']);
      expect(result.applied).not.toContain('018_voice_channel_rotation_punishment.sql');

      // Verify schema_migrations recorded ONLY 017
      const insertCalls = executedQueries.filter((q) =>
        q.sql.includes('INSERT INTO schema_migrations'),
      );
      expect(insertCalls).toHaveLength(1);
      expect(insertCalls[0]?.values?.[0]).toBe('017_harden_bucks_perimeter.sql');

      // Advisory lock released
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });

    it('rejects running migration 018 out of order when 017 is still pending', async () => {
      const queryMock = vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          // Migrations 001..016 applied; 017 is next pending
          const files = getMigrationFiles(migrationsDir);
          const appliedBefore017 = files.filter((f) => f < '017_');
          return Promise.resolve({
            rows: appliedBefore017.map((f) => ({ name: f, applied_at: new Date() })),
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

      await expect(
        runMigrations(fakePool, {
          migrationsDir,
          only: '018_voice_channel_rotation_punishment.sql',
        }),
      ).rejects.toThrowError(
        /Cannot apply migration "018_voice_channel_rotation_punishment.sql" out of order. Next pending migration is "017_harden_bucks_perimeter.sql"./,
      );

      // Verify lock was released
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });

    it('rejects unknown migration filenames', async () => {
      const fakePool = {
        connect: vi.fn(),
      } as unknown as pg.Pool;

      await expect(
        runMigrations(fakePool, {
          migrationsDir,
          only: '999_nonexistent_migration.sql',
        }),
      ).rejects.toThrowError(/Unknown migration: "999_nonexistent_migration.sql"/);

      // Pool connect should not even have been called
      expect(fakePool.connect).not.toHaveBeenCalled();
    });

    it('rejects path traversal and directory separators in options.only', async () => {
      const fakePool = {
        connect: vi.fn(),
      } as unknown as pg.Pool;

      await expect(
        runMigrations(fakePool, {
          migrationsDir,
          only: '../database/migrations/017_harden_bucks_perimeter.sql',
        }),
      ).rejects.toThrowError(/Path separators are not allowed/);

      await expect(
        runMigrations(fakePool, {
          migrationsDir,
          only: 'sub\\017_harden_bucks_perimeter.sql',
        }),
      ).rejects.toThrowError(/Path separators are not allowed/);
    });

    it('rejects rollback files passed to options.only', async () => {
      const fakePool = {
        connect: vi.fn(),
      } as unknown as pg.Pool;

      await expect(
        runMigrations(fakePool, {
          migrationsDir,
          only: 'rollback_017_harden_bucks_perimeter.sql',
        }),
      ).rejects.toThrowError(/Must match forward migration pattern/);
    });

    it('skips migration when options.only specifies an already-applied migration', async () => {
      const queryMock = vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('SELECT name, applied_at FROM schema_migrations')) {
          return Promise.resolve({
            rows: [{ name: '017_harden_bucks_perimeter.sql', applied_at: new Date() }],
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

      const result = await runMigrations(fakePool, {
        migrationsDir,
        only: '017_harden_bucks_perimeter.sql',
      });

      expect(result.applied).toHaveLength(0);
      expect(result.skipped).toEqual(['017_harden_bucks_perimeter.sql']);

      // No transaction was opened
      const querySqls = queryMock.mock.calls.map((c) => c[0]);
      expect(querySqls).not.toContain('BEGIN');

      // Lock cleanly released
      expect(queryMock).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1);', [
        MIGRATION_ADVISORY_LOCK_ID,
      ]);
      expect(releaseMock).toHaveBeenCalledTimes(1);
    });

    it('verifies that migration 017 and 018 files have no internal BEGIN or COMMIT statements', () => {
      const m017 = fs.readFileSync(
        path.join(migrationsDir, '017_harden_bucks_perimeter.sql'),
        'utf-8',
      );
      const m018 = fs.readFileSync(
        path.join(migrationsDir, '018_voice_channel_rotation_punishment.sql'),
        'utf-8',
      );

      // Check for standalone transaction control statements
      const standaloneBegin = /^\s*BEGIN\s*;/im;
      const standaloneCommit = /^\s*COMMIT\s*;/im;

      expect(standaloneBegin.test(m017)).toBe(false);
      expect(standaloneCommit.test(m017)).toBe(false);
      expect(standaloneBegin.test(m018)).toBe(false);
      expect(standaloneCommit.test(m018)).toBe(false);
    });
  });
});
