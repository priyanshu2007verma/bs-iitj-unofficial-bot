import http from 'node:http';
import { logger } from '../shared/logger.js';

export interface HealthServer {
  server: http.Server;
  close: () => Promise<void>;
  port: number;
}

/**
 * Starts a minimal HTTP health check server for Render / uptime monitoring.
 * Listens on 0.0.0.0 at the specified port.
 *
 * Supported endpoints:
 * - GET /health -> 200 {"status":"ok"}
 * - Other methods on /health -> 405 Method Not Allowed
 * - Other paths -> 404 Not Found
 *
 * Does not expose secrets, database queries, Discord stats, or internal errors.
 */
export function startHealthServer(port: number): Promise<HealthServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      // Parse URL safely without throwing
      const urlPath = req.url ? req.url.split('?')[0] : '';

      if (urlPath === '/health') {
        if (req.method === 'GET' || req.method === 'HEAD') {
          const body = JSON.stringify({ status: 'ok' });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          });
          if (req.method === 'GET') {
            res.end(body);
          } else {
            res.end();
          }
          return;
        }

        // Unsupported method on /health
        res.writeHead(405, {
          'Content-Type': 'text/plain; charset=utf-8',
          Allow: 'GET, HEAD',
        });
        res.end('Method Not Allowed');
        return;
      }

      // Any other path
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Not Found');
    });

    server.once('error', (err: Error) => {
      logger.error('Failed to start HTTP health check server', { error: err.message });
      reject(err);
    });

    server.listen(port, '0.0.0.0', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address !== null ? address.port : port;

      logger.info('HTTP health check server listening', {
        host: '0.0.0.0',
        port: actualPort,
      });

      const close = (): Promise<void> => {
        return new Promise((closeResolve, closeReject) => {
          server.close((closeErr) => {
            if (closeErr) {
              logger.error('Error closing HTTP health check server', { error: closeErr.message });
              closeReject(closeErr);
            } else {
              logger.info('HTTP health check server closed cleanly.');
              closeResolve();
            }
          });
        });
      };

      resolve({
        server,
        close,
        port: actualPort,
      });
    });
  });
}
