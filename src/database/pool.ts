import pg from 'pg';
import { getDatabaseUrl } from '../config/index.js';
import { logger } from '../shared/logger.js';

const { Pool } = pg;

export interface DatabasePoolOptions {
  connectionString?: string;
  max?: number;
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
}

let poolInstance: pg.Pool | null = null;

export function getDatabasePool(options?: DatabasePoolOptions): pg.Pool {
  if (poolInstance) {
    return poolInstance;
  }

  const connectionString = options?.connectionString ?? getDatabaseUrl();

  // Supabase PostgreSQL requires SSL for remote connections
  const isLocal = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
  const isTest = process.env.NODE_ENV === 'test';

  const ssl = isTest || isLocal ? false : { rejectUnauthorized: false };

  poolInstance = new Pool({
    connectionString,
    max: options?.max ?? 10,
    connectionTimeoutMillis: options?.connectionTimeoutMillis ?? 5000,
    idleTimeoutMillis: options?.idleTimeoutMillis ?? 30000,
    ssl,
  });

  poolInstance.on('error', (err) => {
    logger.error('Unexpected idle client error on PostgreSQL pool', err);
  });

  logger.info('PostgreSQL connection pool initialized', {
    max: options?.max ?? 10,
    idleTimeoutMillis: options?.idleTimeoutMillis ?? 30000,
  });

  return poolInstance;
}

export const getPool = getDatabasePool;

export function isPoolInitialized(): boolean {
  return poolInstance !== null;
}

export function setPoolInstance(pool: pg.Pool | null): void {
  poolInstance = pool;
}

/**
 * Health check function that executes a trivial query and measures latency.
 * Safely reports failure without leaking connection secrets.
 */
export async function checkDatabaseHealth(
  pool: pg.Pool = getDatabasePool(),
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    const res = await pool.query('SELECT 1 AS health');
    const latencyMs = Date.now() - start;

    if (res.rows?.[0]?.health === 1) {
      return { ok: true, latencyMs };
    }
    return { ok: false, latencyMs, error: 'Unexpected response from database' };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const safeErrorMessage = err instanceof Error ? err.message : String(err);
    logger.error('Database health check failed', err);
    return { ok: false, latencyMs, error: safeErrorMessage };
  }
}

/**
 * Gracefully terminates all pool connections.
 */
export async function closeDatabasePool(): Promise<void> {
  if (!poolInstance) {
    return;
  }

  logger.info('Closing PostgreSQL connection pool...');
  try {
    await poolInstance.end();
    logger.info('PostgreSQL connection pool closed cleanly.');
  } catch (err) {
    logger.error('Error while closing PostgreSQL connection pool', err);
  } finally {
    poolInstance = null;
  }
}
