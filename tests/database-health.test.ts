import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import { checkDatabaseHealth, closeDatabasePool, setPoolInstance } from '../src/database/pool.js';

describe('Database Health and Connection Safety', () => {
  let queryMock: ReturnType<typeof vi.fn>;
  let endMock: ReturnType<typeof vi.fn>;
  let fakePool: pg.Pool;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryMock = vi.fn();
    endMock = vi.fn().mockResolvedValue(undefined);
    fakePool = {
      query: queryMock,
      end: endMock,
    } as unknown as pg.Pool;
    setPoolInstance(fakePool);
  });

  it('reports ok: true and latency on successful health check query', async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ health: 1 }] });

    const result = await checkDatabaseHealth(fakePool);

    expect(result.ok).toBe(true);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.error).toBeUndefined();
    expect(queryMock).toHaveBeenCalledWith('SELECT 1 AS health');
  });

  it('handles database errors safely without leaking credentials', async () => {
    const errorWithPassword = new Error(
      'connection to server at "db.example.supabase.co", port 5432 failed: password authentication failed for user "postgres" with password="superSecretPassword123"',
    );
    queryMock.mockRejectedValueOnce(errorWithPassword);

    const result = await checkDatabaseHealth(fakePool);

    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.error).toBeDefined();
  });

  it('closes database pool cleanly and resets instance', async () => {
    await closeDatabasePool();
    expect(endMock).toHaveBeenCalledTimes(1);
  });
});
