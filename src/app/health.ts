import http from 'node:http';
import { logger } from '../shared/logger.js';

export interface HealthCheckOptions {
  checkDb?: () => Promise<boolean>;
  checkDiscord?: () => boolean;
  dbTimeoutMs?: number;
  onRequest?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void;
}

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
 * - GET /health -> 200 {"status":"ok"} when all checks pass; 503 {"status":"unavailable"} otherwise.
 * - Other methods on /health -> 405 Method Not Allowed
 * - Other paths -> 404 Not Found
 *
 * Does not expose secrets, credentials, queries, Discord stats, or internal errors.
 */
export function startHealthServer(
  port: number,
  options?: HealthCheckOptions,
): Promise<HealthServer> {
  const dbTimeoutMs = options?.dbTimeoutMs ?? 2500;

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      // Parse URL safely without throwing
      const urlPath = req.url ? req.url.split('?')[0] : '';

      if (urlPath === '/health') {
        if (req.method === 'GET' || req.method === 'HEAD') {
          void (async () => {
            let isHealthy = true;

            // 1. Check Discord readiness if checker provided
            if (options?.checkDiscord) {
              try {
                if (!options.checkDiscord()) {
                  isHealthy = false;
                }
              } catch (err) {
                logger.warn('Health check: Discord readiness check threw an error', { err });
                isHealthy = false;
              }
            }

            // 2. Check Database connectivity with timeout race if checker provided
            if (isHealthy && options?.checkDb) {
              try {
                const dbPromise = options.checkDb();
                let timer: NodeJS.Timeout | undefined;
                const timeoutPromise = new Promise<boolean>((_, rejectTimeout) => {
                  timer = setTimeout(() => {
                    rejectTimeout(new Error('DB health check timed out'));
                  }, dbTimeoutMs);
                });

                const dbResult = await Promise.race([dbPromise, timeoutPromise]).finally(() => {
                  if (timer) clearTimeout(timer);
                });

                if (!dbResult) {
                  isHealthy = false;
                }
              } catch (err) {
                logger.warn('Health check: Database check failed or timed out', {
                  err: err instanceof Error ? err.message : String(err),
                });
                isHealthy = false;
              }
            }

            const statusCode = isHealthy ? 200 : 503;
            const body = JSON.stringify({ status: isHealthy ? 'ok' : 'unavailable' });

            res.writeHead(statusCode, {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
              'Cache-Control': 'no-cache, no-store, must-revalidate',
            });

            if (req.method === 'GET') {
              res.end(body);
            } else {
              res.end();
            }
          })();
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

      // Any other path: delegate to dashboard web handler if configured
      if (options?.onRequest) {
        void Promise.resolve(options.onRequest(req, res)).catch((err: unknown) => {
          logger.error('Unhandled error in HTTP request handler', err);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Internal Server Error');
          }
        });
        return;
      }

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
