import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Client, PermissionFlagsBits } from 'discord.js';
import type pg from 'pg';
import { z } from 'zod';
import { AcademicService } from '../academic/services/academic.service.js';
import type { Config } from '../config/index.js';
import {
  GuildConfigRepository,
  snowflakeSchema,
} from '../database/repositories/guild-config.repository.js';
import { EconomyRepository } from '../economy/repositories/economy.repository.js';
import { GamesRepository } from '../games/repositories/games.repository.js';
import { ScheduleRepository } from '../scheduling/repositories/schedule.repository.js';
import { logger } from '../shared/logger.js';
import { handleControlPanelRoutes } from './control-panel.routes.js';
import {
  buildCookieString,
  type DashboardSessionPayload,
  type DashboardTier,
  isFounderTier,
  isStaffTier,
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_STATE_TTL_SECONDS,
  type OAuthStatePayload,
  parseCookies,
  resolveDashboardTier,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  signPayload,
  verifyPayload,
} from './session.js';

export interface DashboardWebDeps {
  config: Pick<
    Config,
    | 'NODE_ENV'
    | 'DISCORD_DEVELOPMENT_GUILD_ID'
    | 'DISCORD_CLIENT_ID'
    | 'DISCORD_CLIENT_SECRET'
    | 'DISCORD_REDIRECT_URI'
    | 'DASHBOARD_SESSION_SECRET'
  >;
  client: Client;
  getPool: () => pg.Pool;
  staticDir?: string;
  fetchFn?: typeof fetch;
}

interface AuthenticatedMemberContext {
  session: DashboardSessionPayload;
  tier: DashboardTier;
  isStaff: boolean;
  isFounder: boolean;
}

const RoleConfigUpdateBodySchema = z.object({
  founderRoleId: snowflakeSchema.nullable().optional(),
  managementRoleId: snowflakeSchema.nullable().optional(),
  moderatorRoleId: snowflakeSchema.nullable().optional(),
  nightModRoleId: snowflakeSchema.nullable().optional(),
  verifiedRoleId: snowflakeSchema.nullable().optional(),
  dualDegreeRoleId: snowflakeSchema.nullable().optional(),
  probationRoleId: snowflakeSchema.nullable().optional(),
  cipherRoleId: snowflakeSchema.nullable().optional(),
});

const ResourceReviewBodySchema = z.object({
  action: z.enum(['approve', 'reject']),
  reason: z.string().max(500).optional(),
});

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown, headers?: Record<string, string | string[]>): void {
  const body = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });

    req.on('error', reject);
  });
}

function isRequestSecure(req: http.IncomingMessage, nodeEnv: string): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.toLowerCase().includes('https')) {
    return true;
  }
  return nodeEnv === 'production';
}

function getOAuthConfig(deps: DashboardWebDeps): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  sessionSecret: string;
} | null {
  const { DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI, DASHBOARD_SESSION_SECRET } =
    deps.config;
  if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET || !DISCORD_REDIRECT_URI || !DASHBOARD_SESSION_SECRET) {
    return null;
  }
  return {
    clientId: DISCORD_CLIENT_ID,
    clientSecret: DISCORD_CLIENT_SECRET,
    redirectUri: DISCORD_REDIRECT_URI,
    sessionSecret: DASHBOARD_SESSION_SECRET,
  };
}

export function createDashboardWebHandler(deps: DashboardWebDeps) {
  const fetchImpl = deps.fetchFn ?? fetch;
  const staticDir = path.resolve(deps.staticDir ?? path.join(process.cwd(), 'dashboard', 'dist'));

  async function resolveAuthContext(req: http.IncomingMessage): Promise<AuthenticatedMemberContext | null> {
    const sessionSecret = deps.config.DASHBOARD_SESSION_SECRET;
    if (!sessionSecret) {
      return null;
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (!rawSession) {
      return null;
    }

    const session = verifyPayload<DashboardSessionPayload>(rawSession, sessionSecret);
    if (!session) {
      return null;
    }

    const guildId = deps.config.DISCORD_DEVELOPMENT_GUILD_ID;
    const guild = deps.client.guilds.cache.get(guildId) ?? (await deps.client.guilds.fetch(guildId).catch(() => null));
    if (!guild) {
      return null;
    }

    const member =
      guild.members.cache.get(session.userId) ??
      (await guild.members.fetch(session.userId).catch(() => null));
    if (!member) {
      return null;
    }

    const pool = deps.getPool();
    const guildConfigRepo = new GuildConfigRepository(pool);
    const guildConfig = await guildConfigRepo.getGuildConfig(guildId).catch(() => null);

    const tier = resolveDashboardTier({
      userId: member.id,
      guildOwnerId: guild.ownerId,
      isAdmin: member.permissions.has(PermissionFlagsBits.Administrator),
      isManageGuild: member.permissions.has(PermissionFlagsBits.ManageGuild),
      memberRoleIds: Array.from(member.roles.cache.keys()),
      guildConfig,
    });

    return {
      session,
      tier,
      isStaff: isStaffTier(tier),
      isFounder: isFounderTier(tier),
    };
  }

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://localhost');
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? 'GET').toUpperCase();
    const secure = isRequestSecure(req, deps.config.NODE_ENV);

    try {
      // -----------------------------------------------------------------------
      // 1. Auth Endpoints (/api/auth/*)
      // -----------------------------------------------------------------------
      if (pathname === '/api/auth/login' && method === 'GET') {
        const oauth = getOAuthConfig(deps);
        if (!oauth) {
          sendJson(res, 503, { error: 'Discord OAuth2 is not configured on this server.' });
          return;
        }

        const nonce = crypto.randomBytes(16).toString('hex');
        const stateToken = signPayload(
          { nonce, exp: Date.now() + OAUTH_STATE_TTL_SECONDS * 1000 } satisfies OAuthStatePayload,
          oauth.sessionSecret,
        );

        const authUrl = new URL('https://discord.com/api/oauth2/authorize');
        authUrl.searchParams.set('client_id', oauth.clientId);
        authUrl.searchParams.set('redirect_uri', oauth.redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', 'identify guilds');
        authUrl.searchParams.set('state', nonce);

        res.writeHead(302, {
          Location: authUrl.toString(),
          'Set-Cookie': buildCookieString(OAUTH_STATE_COOKIE_NAME, stateToken, {
            maxAgeSeconds: OAUTH_STATE_TTL_SECONDS,
            secure,
          }),
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (pathname === '/api/auth/callback' && method === 'GET') {
        const oauth = getOAuthConfig(deps);
        if (!oauth) {
          sendJson(res, 503, { error: 'Discord OAuth2 is not configured on this server.' });
          return;
        }

        const code = parsedUrl.searchParams.get('code');
        const stateParam = parsedUrl.searchParams.get('state');
        const cookies = parseCookies(req.headers.cookie);
        const stateCookie = cookies[OAUTH_STATE_COOKIE_NAME];

        const verifiedState = stateCookie
          ? verifyPayload<OAuthStatePayload>(stateCookie, oauth.sessionSecret)
          : null;

        if (!code || !stateParam || !verifiedState || verifiedState.nonce !== stateParam) {
          sendJson(res, 400, { error: 'Invalid or expired OAuth2 state.' });
          return;
        }

        const tokenRes = await fetchImpl('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: oauth.clientId,
            client_secret: oauth.clientSecret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: oauth.redirectUri,
          }),
        });

        if (!tokenRes.ok) {
          logger.warn('[DASHBOARD_WEB] Discord OAuth2 token exchange failed', {
            status: tokenRes.status,
          });
          sendJson(res, 401, { error: 'Failed to authenticate with Discord.' });
          return;
        }

        const tokenData = (await tokenRes.json()) as { access_token?: string };
        if (!tokenData.access_token) {
          sendJson(res, 401, { error: 'Missing Discord access token.' });
          return;
        }

        const userRes = await fetchImpl('https://discord.com/api/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (!userRes.ok) {
          sendJson(res, 401, { error: 'Failed to fetch Discord user profile.' });
          return;
        }

        const discordUser = (await userRes.json()) as {
          id: string;
          username: string;
          global_name?: string | null;
          avatar?: string | null;
        };

        const guildId = deps.config.DISCORD_DEVELOPMENT_GUILD_ID;
        const guild =
          deps.client.guilds.cache.get(guildId) ??
          (await deps.client.guilds.fetch(guildId).catch(() => null));
        if (!guild) {
          sendJson(res, 503, { error: 'Bot is not connected to the target Discord server.' });
          return;
        }

        const member =
          guild.members.cache.get(discordUser.id) ??
          (await guild.members.fetch(discordUser.id).catch(() => null));
        if (!member) {
          sendJson(res, 403, { error: 'You must be a member of the BS IITJ Discord server to access this dashboard.' });
          return;
        }

        const avatarUrl = discordUser.avatar
          ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
          : null;

        const sessionPayload: DashboardSessionPayload = {
          userId: discordUser.id,
          username: discordUser.username,
          globalName: discordUser.global_name ?? null,
          avatarUrl,
          exp: Date.now() + SESSION_TTL_SECONDS * 1000,
        };

        const signedSession = signPayload(sessionPayload, oauth.sessionSecret);
        res.writeHead(302, {
          Location: '/',
          'Set-Cookie': [
            buildCookieString(SESSION_COOKIE_NAME, signedSession, {
              maxAgeSeconds: SESSION_TTL_SECONDS,
              secure,
            }),
            buildCookieString(OAUTH_STATE_COOKIE_NAME, '', { maxAgeSeconds: 0, secure }),
          ],
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': buildCookieString(SESSION_COOKIE_NAME, '', {
              maxAgeSeconds: 0,
              secure,
            }),
          },
        );
        return;
      }

      if (pathname === '/api/auth/me' && method === 'GET') {
        const auth = await resolveAuthContext(req);
        if (!auth) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return;
        }
        sendJson(res, 200, {
          userId: auth.session.userId,
          username: auth.session.username,
          globalName: auth.session.globalName,
          avatarUrl: auth.session.avatarUrl,
          tier: auth.tier,
          isStaff: auth.isStaff,
          isFounder: auth.isFounder,
        });
        return;
      }

      // -----------------------------------------------------------------------
      // 2. Authenticated API Endpoints (/api/*)
      // -----------------------------------------------------------------------
      if (pathname.startsWith('/api/')) {
        const auth = await resolveAuthContext(req);
        if (!auth) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return;
        }

        const pool = deps.getPool();
        const guildId = deps.config.DISCORD_DEVELOPMENT_GUILD_ID;

        if (pathname === '/api/overview' && method === 'GET') {
          const guild = deps.client.guilds.cache.get(guildId);
          let dbHealthy = false;
          let totalBucksSupply = '0';
          let activeGames = 0;
          let pendingReviews = 0;

          try {
            const dbCheck = await pool.query('SELECT 1 AS ok');
            dbHealthy = dbCheck.rows?.[0]?.ok === 1;

            const [supplyRes, gamesRes, reviewsRes] = await Promise.all([
              pool.query<{ total: string }>(
                'SELECT COALESCE(SUM(balance), 0)::text AS total FROM bucks_balances WHERE guild_id = $1;',
                [guildId],
              ),
              pool.query<{ cnt: string }>(
                "SELECT COUNT(*)::text AS cnt FROM game_sessions WHERE guild_id = $1 AND status IN ('pending', 'active');",
                [guildId],
              ),
              pool
                .query<{ cnt: string }>(
                  "SELECT COUNT(*)::text AS cnt FROM academic_resources WHERE guild_id = $1 AND review_status = 'pending';",
                  [guildId],
                )
                .catch((err: { code?: string }) => {
                  if (err?.code === '42P01') return { rows: [{ cnt: '0' }] };
                  throw err;
                }),
            ]);

            totalBucksSupply = supplyRes.rows[0]?.total ?? '0';
            activeGames = Number(gamesRes.rows[0]?.cnt ?? 0);
            pendingReviews = Number(reviewsRes.rows[0]?.cnt ?? 0);
          } catch (err) {
            logger.warn('[DASHBOARD_WEB] Failed to load overview metrics', {
              error: err instanceof Error ? err.message : String(err),
            });
          }

          sendJson(res, 200, {
            botOnline: deps.client.isReady(),
            uptimeSeconds: Math.floor(process.uptime()),
            gatewayPingMs: Math.round(deps.client.ws.ping),
            dbHealthy,
            memberCount: guild?.memberCount ?? 0,
            totalBucksSupply,
            activeGames,
            pendingReviews,
          });
          return;
        }

        if (pathname === '/api/me/summary' && method === 'GET') {
          const economyRepo = new EconomyRepository(pool);
          const gamesRepo = new GamesRepository(pool);
          const scheduleRepo = new ScheduleRepository(pool);

          const now = new Date();
          const inSevenDays = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

          const [balance, gameStats, upcoming] = await Promise.all([
            economyRepo.getBalance(guildId, auth.session.userId),
            gamesRepo.getPlayerStats(guildId, auth.session.userId),
            scheduleRepo
              .queryUpcomingOccurrences({
                guild_id: guildId,
                from: now,
                to: inSevenDays,
                limit: 10,
              })
              .catch(() => []),
          ]);

          sendJson(res, 200, {
            walletBalance: balance.balance.toString(),
            bankBalance: '0',
            gameStats: {
              gamesPlayed: gameStats?.gamesPlayed ?? 0,
              gamesWon: gameStats?.gamesWon ?? 0,
              currentStreak: gameStats?.currentStreak ?? 0,
              bestStreak: gameStats?.bestStreak ?? 0,
              totalBucksWon: (gameStats?.totalBucksWon ?? 0n).toString(),
            },
            upcomingSchedule: upcoming.map((u) => ({
              id: u.occurrence.id,
              title: u.event.title,
              type: u.event.event_type,
              subjectCode: u.subjectCode,
              startTime: u.occurrence.start_time.toISOString(),
              endTime: u.occurrence.end_time ? u.occurrence.end_time.toISOString() : null,
              location: u.event.location ?? null,
            })),
          });
          return;
        }

        if (pathname === '/api/economy/leaderboard' && method === 'GET') {
          const economyRepo = new EconomyRepository(pool);
          const guild = deps.client.guilds.cache.get(guildId);

          const [leaders, recentGamesRes] = await Promise.all([
            economyRepo.getLeaderboard(guildId, 15),
            pool.query<{
              id: string;
              game_type: string;
              status: string;
              host_user_id: string;
              opponent_user_id: string | null;
              winner_user_id: string | null;
              bet_amount: string;
              updated_at: string;
            }>(
              `SELECT id, game_type, status, host_user_id, opponent_user_id, winner_user_id, bet_amount::text, updated_at
               FROM game_sessions
               WHERE guild_id = $1 AND status IN ('completed', 'expired')
               ORDER BY updated_at DESC
               LIMIT 10;`,
              [guildId],
            ),
          ]);

          const resolveName = (uid: string | null): string | null => {
            if (!uid) return null;
            const m = guild?.members.cache.get(uid);
            return m ? m.displayName : uid;
          };

          sendJson(res, 200, {
            leaderboard: leaders.map((entry) => ({
              rank: entry.rank,
              userId: entry.userId,
              displayName: resolveName(entry.userId) ?? entry.userId,
              walletBalance: entry.balance.toString(),
              bankBalance: '0',
            })),
            recentGames: recentGamesRes.rows.map((g) => ({
              id: g.id,
              gameType: g.game_type,
              status: g.status,
              hostName: resolveName(g.host_user_id) ?? g.host_user_id,
              opponentName: resolveName(g.opponent_user_id),
              winnerName: resolveName(g.winner_user_id),
              betAmount: g.bet_amount,
              updatedAt: g.updated_at,
            })),
          });
          return;
        }

        if (pathname === '/api/roles') {
          if (!auth.isFounder) {
            sendJson(res, 403, { error: 'Forbidden: Founder or Administrator role required.' });
            return;
          }

          const guild =
            deps.client.guilds.cache.get(guildId) ??
            (await deps.client.guilds.fetch(guildId).catch(() => null));
          if (!guild) {
            sendJson(res, 503, { error: 'Guild not available.' });
            return;
          }

          const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
          const botHighestPosition = botMember?.roles.highest.position ?? 0;
          const guildConfigRepo = new GuildConfigRepository(pool);

          if (method === 'GET') {
            const configRow = await guildConfigRepo.getGuildConfig(guildId);
            const roles = Array.from(guild.roles.cache.values())
              .filter((r) => r.id !== guild.id)
              .sort((a, b) => b.position - a.position)
              .map((r) => ({
                id: r.id,
                name: r.name,
                colorHex: r.hexColor,
                position: r.position,
                managed: r.managed,
                aboveBot: r.position >= botHighestPosition,
              }));

            sendJson(res, 200, {
              botHighestPosition,
              roles,
              config: {
                founderRoleId: configRow?.founderRoleId ?? null,
                managementRoleId: configRow?.managementRoleId ?? null,
                moderatorRoleId: configRow?.moderatorRoleId ?? null,
                nightModRoleId: configRow?.nightModRoleId ?? null,
                verifiedRoleId: configRow?.verifiedRoleId ?? null,
                dualDegreeRoleId: configRow?.dualDegreeRoleId ?? null,
                probationRoleId: configRow?.probationRoleId ?? null,
                cipherRoleId: configRow?.cipherRoleId ?? null,
              },
            });
            return;
          }

          if (method === 'PUT') {
            const rawBody = await readJsonBody(req);
            const parsed = RoleConfigUpdateBodySchema.safeParse(rawBody);
            if (!parsed.success) {
              sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid role config payload.' });
              return;
            }

            const updated = await guildConfigRepo.upsertGuildConfig(
              guildId,
              parsed.data,
              guild.name,
            );

            const warnings: string[] = [];
            for (const [label, roleId] of Object.entries(parsed.data)) {
              if (!roleId) continue;
              const role = guild.roles.cache.get(roleId);
              if (role && role.position >= botHighestPosition) {
                warnings.push(
                  `Role "${role.name}" (${label}) is positioned at or above the bot's highest role.`,
                );
              }
            }

            sendJson(res, 200, {
              config: {
                founderRoleId: updated.founderRoleId,
                managementRoleId: updated.managementRoleId,
                moderatorRoleId: updated.moderatorRoleId,
                nightModRoleId: updated.nightModRoleId,
                verifiedRoleId: updated.verifiedRoleId,
                dualDegreeRoleId: updated.dualDegreeRoleId,
                probationRoleId: updated.probationRoleId,
                cipherRoleId: updated.cipherRoleId,
              },
              warnings,
            });
            return;
          }
        }

        if (pathname === '/api/resources/pending' && method === 'GET') {
          if (!auth.isStaff) {
            sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
            return;
          }
          const academicService = new AcademicService();
          const pending = await academicService.listPendingSubmissions(guildId, true, 50, 0);
          sendJson(res, 200, { resources: pending });
          return;
        }

        const reviewMatch = pathname.match(/^\/api\/resources\/([^/]+)\/review$/);
        if (reviewMatch && method === 'POST') {
          if (!auth.isStaff) {
            sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
            return;
          }
          const resourceId = decodeURIComponent(reviewMatch[1]!);
          const rawBody = await readJsonBody(req);
          const parsed = ResourceReviewBodySchema.safeParse(rawBody);
          if (!parsed.success) {
            sendJson(res, 400, { error: 'Invalid review payload.' });
            return;
          }

          const academicService = new AcademicService();
          if (parsed.data.action === 'approve') {
            const updated = await academicService.approveSubmission(
              guildId,
              resourceId,
              auth.session.userId,
              true,
            );
            sendJson(res, 200, { resource: updated });
            return;
          } else {
            const reason = parsed.data.reason?.trim() || 'Rejected by staff via Web Dashboard.';
            const updated = await academicService.rejectSubmission(
              guildId,
              resourceId,
              auth.session.userId,
              reason,
              true,
            );
            sendJson(res, 200, { resource: updated });
            return;
          }
        }

        const handledControlPanel = await handleControlPanelRoutes({
          pathname,
          method,
          req,
          res,
          parsedUrl,
          auth,
          guildId,
          client: deps.client,
          pool,
          sendJson,
          readJsonBody,
        });
        if (handledControlPanel) {
          return;
        }

        sendJson(res, 404, { error: 'API route not found.' });
        return;
      }

      // -----------------------------------------------------------------------
      // 3. Static Frontend Serving (dashboard/dist/* with SPA fallback)
      // -----------------------------------------------------------------------
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const safeRelPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let targetPath = path.resolve(staticDir, safeRelPath);

      if (!targetPath.startsWith(staticDir)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
        targetPath = path.join(staticDir, 'index.html');
      }

      if (!fs.existsSync(targetPath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Dashboard frontend not built.');
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const content = fs.readFileSync(targetPath);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': content.length,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (err) {
      logger.error('[DASHBOARD_WEB] Unhandled request error', err);
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Internal Server Error',
        });
      }
    }
  };
}
