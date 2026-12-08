import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PermissionFlagsBits, type Client } from 'discord.js';
import type pg from 'pg';
import { startHealthServer } from '../src/app/health.js';
import {
  createDashboardWebHandler,
  resolveDashboardTier,
  SESSION_COOKIE_NAME,
  signPayload,
  verifyPayload,
  type DashboardSessionPayload,
} from '../src/dashboard-web/index.js';
import { configSchema } from '../src/config/index.js';

const SESSION_SECRET = 'super-secret-dashboard-session-key-32chars!';
const GUILD_ID = '1538571109430075432';
const OWNER_ID = '900000000000000001';
const STUDENT_ID = '200000000000000001';
const MOD_ROLE_ID = '300000000000000001';

describe('Web Dashboard Backend (src/dashboard-web)', () => {
  const serversToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const s = serversToClose.pop();
      if (s) await s.close();
    }
    vi.restoreAllMocks();
  });

  describe('1. Signed Session & RBAC Tier Resolution', () => {
    it('signs and verifies session payloads and rejects tampered tokens', () => {
      const payload: DashboardSessionPayload = {
        userId: STUDENT_ID,
        username: 'student1',
        globalName: 'Student One',
        avatarUrl: null,
        exp: Date.now() + 60_000,
      };
      const token = signPayload(payload, SESSION_SECRET);
      expect(verifyPayload<DashboardSessionPayload>(token, SESSION_SECRET)).toEqual(payload);

      const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
      expect(verifyPayload<DashboardSessionPayload>(tampered, SESSION_SECRET)).toBeNull();
    });

    it('resolves founder, moderator, and student tiers accurately', () => {
      const baseConfig = {
        guildId: GUILD_ID,
        announcementsChannelId: null,
        resourcesChannelId: null,
        classesChannelId: null,
        testsChannelId: null,
        founderRoleId: null,
        managementRoleId: null,
        moderatorRoleId: MOD_ROLE_ID,
        nightModRoleId: null,
        verifiedRoleId: null,
        dualDegreeRoleId: null,
        probationRoleId: null,
        cipherRoleId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      expect(
        resolveDashboardTier({
          userId: OWNER_ID,
          guildOwnerId: OWNER_ID,
          isAdmin: false,
          isManageGuild: false,
          memberRoleIds: [],
          guildConfig: baseConfig,
        }),
      ).toBe('founder');

      expect(
        resolveDashboardTier({
          userId: STUDENT_ID,
          guildOwnerId: OWNER_ID,
          isAdmin: false,
          isManageGuild: false,
          memberRoleIds: [MOD_ROLE_ID],
          guildConfig: baseConfig,
        }),
      ).toBe('moderator');

      expect(
        resolveDashboardTier({
          userId: STUDENT_ID,
          guildOwnerId: OWNER_ID,
          isAdmin: false,
          isManageGuild: false,
          memberRoleIds: [],
          guildConfig: baseConfig,
        }),
      ).toBe('student');
    });

    it('accepts optional OAuth2 env vars in configSchema without breaking minimal config', () => {
      const minimal = configSchema.parse({
        DISCORD_BOT_TOKEN: 'bot-token',
        DISCORD_APPLICATION_ID: '1558854087108464670',
        DISCORD_DEVELOPMENT_GUILD_ID: GUILD_ID,
      });
      expect(minimal.DISCORD_CLIENT_ID).toBeUndefined();

      const withOAuth = configSchema.parse({
        DISCORD_BOT_TOKEN: 'bot-token',
        DISCORD_APPLICATION_ID: '1558854087108464670',
        DISCORD_DEVELOPMENT_GUILD_ID: GUILD_ID,
        DISCORD_CLIENT_ID: '1558854087108464670',
        DISCORD_CLIENT_SECRET: 'client-secret',
        DISCORD_REDIRECT_URI: 'https://bs-iitj-unofficial-bot.onrender.com/api/auth/callback',
        DASHBOARD_SESSION_SECRET: SESSION_SECRET,
      });
      expect(withOAuth.DISCORD_CLIENT_ID).toBe('1558854087108464670');
    });
  });

  describe('2. HTTP Endpoints, RBAC Guards & /health Preservation', () => {
    it('preserves GET /health, enforces 401/403 RBAC, and serves SPA static fallback', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-dash-'));
      fs.writeFileSync(path.join(tmpDir, 'index.html'), '<html><body>Control Center</body></html>');

      const mockMember = {
        id: STUDENT_ID,
        permissions: { has: (bit: bigint) => bit === PermissionFlagsBits.ManageGuild ? false : false },
        roles: { cache: new Map<string, { id: string }>() },
      };

      const mockGuild = {
        id: GUILD_ID,
        name: 'BS IITJ',
        ownerId: OWNER_ID,
        memberCount: 150,
        members: {
          cache: new Map([[STUDENT_ID, mockMember]]),
          fetch: vi.fn().mockResolvedValue(mockMember),
        },
        roles: { cache: new Map() },
      };

      const mockClient = {
        isReady: () => true,
        ws: { ping: 42 },
        guilds: {
          cache: new Map([[GUILD_ID, mockGuild]]),
          fetch: vi.fn().mockResolvedValue(mockGuild),
        },
      } as unknown as Client;

      const mockPool = {
        query: vi.fn().mockResolvedValue({ rows: [{ health: 1 }] }),
      } as unknown as pg.Pool;

      const handler = createDashboardWebHandler({
        config: {
          NODE_ENV: 'test',
          DISCORD_DEVELOPMENT_GUILD_ID: GUILD_ID,
          DISCORD_CLIENT_ID: '1558854087108464670',
          DISCORD_CLIENT_SECRET: 'secret',
          DISCORD_REDIRECT_URI: 'http://localhost:10000/api/auth/callback',
          DASHBOARD_SESSION_SECRET: SESSION_SECRET,
        },
        client: mockClient,
        getPool: () => mockPool,
        staticDir: tmpDir,
      });

      const server = await startHealthServer(0, {
        checkDiscord: () => true,
        checkDb: async () => true,
        onRequest: handler,
      });
      serversToClose.push(server);

      const baseUrl = `http://127.0.0.1:${server.port}`;

      // 1. /health preserved verbatim
      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ status: 'ok' });

      // 2. Unauthenticated /api/auth/me returns 401
      const unauthRes = await fetch(`${baseUrl}/api/auth/me`);
      expect(unauthRes.status).toBe(401);

      // 3. Student session cannot access Founder-only /api/roles or Staff-only /api/resources/pending (403)
      const studentToken = signPayload(
        {
          userId: STUDENT_ID,
          username: 'student1',
          globalName: 'Student One',
          avatarUrl: null,
          exp: Date.now() + 60_000,
        } satisfies DashboardSessionPayload,
        SESSION_SECRET,
      );

      const rolesRes = await fetch(`${baseUrl}/api/roles`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(studentToken)}` },
      });
      expect(rolesRes.status).toBe(403);

      const pendingRes = await fetch(`${baseUrl}/api/resources/pending`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(studentToken)}` },
      });
      expect(pendingRes.status).toBe(403);

      // 4. SPA fallback serves index.html
      const spaRes = await fetch(`${baseUrl}/overview`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('Control Center');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });
});
