import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { startHealthServer, type HealthServer } from '../src/app/health.js';

describe('HTTP Health Check Server (Render & Uptime Monitoring)', () => {
  let activeServer: HealthServer | null = null;

  afterEach(async () => {
    if (activeServer) {
      await activeServer.close();
      activeServer = null;
    }
  });

  function makeRequest(
    port: number,
    path: string,
    method: string = 'GET',
  ): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
              body: data,
            });
          });
        },
      );

      req.on('error', reject);
      req.end();
    });
  }

  it('GET /health returns 200 with JSON {"status":"ok"}', async () => {
    // Port 0 binds to an ephemeral OS-assigned port
    activeServer = await startHealthServer(0);

    const res = await makeRequest(activeServer.port, '/health', 'GET');

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(JSON.parse(res.body)).toEqual({ status: 'ok' });
  });

  it('HEAD /health returns 200 with headers but empty body', async () => {
    activeServer = await startHealthServer(0);

    const res = await makeRequest(activeServer.port, '/health', 'HEAD');

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.body).toBe('');
  });

  it('unknown path returns 404 Not Found', async () => {
    activeServer = await startHealthServer(0);

    const res = await makeRequest(activeServer.port, '/random-path', 'GET');

    expect(res.statusCode).toBe(404);
    expect(res.body).toBe('Not Found');
  });

  it('root path / returns 404 Not Found', async () => {
    activeServer = await startHealthServer(0);

    const res = await makeRequest(activeServer.port, '/', 'GET');

    expect(res.statusCode).toBe(404);
    expect(res.body).toBe('Not Found');
  });

  it('unsupported HTTP method on /health (e.g. POST, PUT, DELETE) returns 405 Method Not Allowed', async () => {
    activeServer = await startHealthServer(0);

    const resPost = await makeRequest(activeServer.port, '/health', 'POST');
    expect(resPost.statusCode).toBe(405);
    expect(resPost.headers['allow']).toBe('GET, HEAD');
    expect(resPost.body).toBe('Method Not Allowed');

    const resDelete = await makeRequest(activeServer.port, '/health', 'DELETE');
    expect(resDelete.statusCode).toBe(405);
  });

  it('does not leak internal information, environment variables, or database details', async () => {
    activeServer = await startHealthServer(0);

    const res = await makeRequest(activeServer.port, '/health', 'GET');

    // Confirm headers do not expose framework, server stack or secrets
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.body).toBe('{"status":"ok"}');
    expect(res.body).not.toContain('postgres');
    expect(res.body).not.toContain('discord');
  });

  it('can be closed cleanly and stops accepting requests', async () => {
    activeServer = await startHealthServer(0);
    const port = activeServer.port;

    await activeServer.close();
    activeServer = null;

    // Subsequent request should fail because port is closed
    await expect(makeRequest(port, '/health', 'GET')).rejects.toThrow();
  });

  it('handles startup port collision or listen errors gracefully by rejecting promise', async () => {
    activeServer = await startHealthServer(0);
    const boundPort = activeServer.port;

    // Attempting to listen on the exact same port should reject with EADDRINUSE
    await expect(startHealthServer(boundPort)).rejects.toThrow();
  });

  describe('Deep Readiness Probes (PostgreSQL & Discord Client)', () => {
    it('returns 200 {"status":"ok"} when both DB check and Discord check pass', async () => {
      activeServer = await startHealthServer(0, {
        checkDiscord: () => true,
        checkDb: async () => true,
      });

      const res = await makeRequest(activeServer.port, '/health', 'GET');
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ status: 'ok' });
    });

    it('returns 503 {"status":"unavailable"} when Discord client is not ready', async () => {
      activeServer = await startHealthServer(0, {
        checkDiscord: () => false,
        checkDb: async () => true,
      });

      const res = await makeRequest(activeServer.port, '/health', 'GET');
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({ status: 'unavailable' });
      expect(res.body).not.toContain('false');
      expect(res.body).not.toContain('discord');
    });

    it('returns 503 {"status":"unavailable"} when Discord check throws', async () => {
      activeServer = await startHealthServer(0, {
        checkDiscord: () => {
          throw new Error('Discord client disconnected unexpectedly');
        },
        checkDb: async () => true,
      });

      const res = await makeRequest(activeServer.port, '/health', 'GET');
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({ status: 'unavailable' });
      expect(res.body).not.toContain('disconnected');
    });

    it('returns 503 {"status":"unavailable"} when database query fails', async () => {
      activeServer = await startHealthServer(0, {
        checkDiscord: () => true,
        checkDb: async () => false,
      });

      const res = await makeRequest(activeServer.port, '/health', 'GET');
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({ status: 'unavailable' });
      expect(res.body).not.toContain('database');
    });

    it('returns 503 {"status":"unavailable"} when database check throws an error without leaking details', async () => {
      activeServer = await startHealthServer(0, {
        checkDiscord: () => true,
        checkDb: async () => {
          throw new Error('FATAL: password authentication failed for user postgres');
        },
      });

      const res = await makeRequest(activeServer.port, '/health', 'GET');
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({ status: 'unavailable' });
      expect(res.body).not.toContain('password');
      expect(res.body).not.toContain('postgres');
    });

    it('returns 503 {"status":"unavailable"} when database check times out', async () => {
      activeServer = await startHealthServer(0, {
        checkDiscord: () => true,
        checkDb: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 500)),
        dbTimeoutMs: 50,
      });

      const res = await makeRequest(activeServer.port, '/health', 'GET');
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({ status: 'unavailable' });
    });
  });
});
