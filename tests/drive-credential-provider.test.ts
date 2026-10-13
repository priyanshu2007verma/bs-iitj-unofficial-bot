import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig } from '../src/config/index.js';
import { resolveGoogleDriveCredentials } from '../src/academic/services/drive-credential.provider.js';
import { logger } from '../src/shared/logger.js';

describe('Google Drive Credential Provider and Configuration', () => {
  const baseValidEnv = {
    DISCORD_BOT_TOKEN: 'valid.discord.bot.token.example.value',
    DISCORD_APPLICATION_ID: '123456789012345678',
    DISCORD_DEVELOPMENT_GUILD_ID: '987654321098765432',
    NODE_ENV: 'test',
  };

  describe('Configuration Schema Validation', () => {
    it('accepts completely omitted Google Drive environment variables', () => {
      const config = loadConfig(baseValidEnv as unknown as NodeJS.ProcessEnv);
      expect(config.GOOGLE_DRIVE_CLIENT_ID).toBeUndefined();
      expect(config.GOOGLE_DRIVE_CLIENT_SECRET).toBeUndefined();
      expect(config.GOOGLE_DRIVE_REFRESH_TOKEN).toBeUndefined();
      expect(config.GOOGLE_DRIVE_ROOT_FOLDER_ID).toBeUndefined();
    });

    it('accepts full Google Drive environment variables including root folder ID', () => {
      const env = {
        ...baseValidEnv,
        GOOGLE_DRIVE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
        GOOGLE_DRIVE_CLIENT_SECRET: 'test-client-secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: '1//test-refresh-token',
        GOOGLE_DRIVE_ROOT_FOLDER_ID: 'folder-12345',
      };
      const config = loadConfig(env as unknown as NodeJS.ProcessEnv);
      expect(config.GOOGLE_DRIVE_CLIENT_ID).toBe('test-client-id.apps.googleusercontent.com');
      expect(config.GOOGLE_DRIVE_CLIENT_SECRET).toBe('test-client-secret');
      expect(config.GOOGLE_DRIVE_REFRESH_TOKEN).toBe('1//test-refresh-token');
      expect(config.GOOGLE_DRIVE_ROOT_FOLDER_ID).toBe('folder-12345');
    });

    it('rejects partial credentials: only CLIENT_ID provided', () => {
      const env = {
        ...baseValidEnv,
        GOOGLE_DRIVE_CLIENT_ID: 'test-client-id',
      };
      expect(() => loadConfig(env as unknown as NodeJS.ProcessEnv)).toThrowError(
        /Partial Google Drive environment configuration detected/,
      );
    });

    it('rejects partial credentials: CLIENT_ID and CLIENT_SECRET provided without REFRESH_TOKEN', () => {
      const env = {
        ...baseValidEnv,
        GOOGLE_DRIVE_CLIENT_ID: 'test-client-id',
        GOOGLE_DRIVE_CLIENT_SECRET: 'test-client-secret',
      };
      expect(() => loadConfig(env as unknown as NodeJS.ProcessEnv)).toThrowError(
        /Partial Google Drive environment configuration detected/,
      );
    });

    it('rejects partial credentials: only REFRESH_TOKEN provided', () => {
      const env = {
        ...baseValidEnv,
        GOOGLE_DRIVE_REFRESH_TOKEN: '1//test-refresh-token',
      };
      expect(() => loadConfig(env as unknown as NodeJS.ProcessEnv)).toThrowError(
        /Partial Google Drive environment configuration detected/,
      );
    });
  });

  describe('Credential Provider Resolution', () => {
    let tempDir: string | undefined;
    const originalLocalAppData = process.env.LOCALAPPDATA;

    beforeEach(() => {
      tempDir = undefined;
    });

    afterEach(() => {
      process.env.LOCALAPPDATA = originalLocalAppData;
      if (tempDir && fs.existsSync(tempDir)) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors in tests
        }
      }
      vi.restoreAllMocks();
    });

    it('resolves ready status from complete environment variables', () => {
      const config = loadConfig({
        ...baseValidEnv,
        GOOGLE_DRIVE_CLIENT_ID: 'env-client-id',
        GOOGLE_DRIVE_CLIENT_SECRET: 'env-client-secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: '1//env-refresh-token',
        GOOGLE_DRIVE_ROOT_FOLDER_ID: 'env-root-folder',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('ready');
      if (resolution.status === 'ready') {
        expect(resolution.source).toBe('environment');
        expect(resolution.rootFolderId).toBe('env-root-folder');
        expect(resolution.client).toBeDefined();
      }
    });

    it('resolves disabled status when unconfigured in production', () => {
      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'production',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('disabled');
      if (resolution.status === 'disabled') {
        expect(resolution.reason).toContain('not configured');
      }
    });

    it('resolves from local AppData files in development mode', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-drive-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json.json'),
        JSON.stringify({
          installed: {
            client_id: 'mock-local-client-id',
            client_secret: 'mock-local-client-secret',
          },
        }),
      );

      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({
          refresh_token: '1//mock-local-refresh-token',
        }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('ready');
      if (resolution.status === 'ready') {
        expect(resolution.source).toBe('local_file');
        expect(resolution.client).toBeDefined();
      }
    });

    it('does not read local AppData files in production mode even if files exist', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-drive-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json.json'),
        JSON.stringify({
          installed: {
            client_id: 'mock-local-client-id',
            client_secret: 'mock-local-client-secret',
          },
        }),
      );

      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({
          refresh_token: '1//mock-local-refresh-token',
        }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'production',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('disabled');
      if (resolution.status === 'disabled') {
        expect(resolution.reason).toContain('not configured');
      }
    });

    it('does not read local AppData files in test mode even if files exist', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-drive-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json.json'),
        JSON.stringify({
          installed: {
            client_id: 'mock-local-client-id',
            client_secret: 'mock-local-client-secret',
          },
        }),
      );

      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({
          refresh_token: '1//mock-local-refresh-token',
        }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'test',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('disabled');
      if (resolution.status === 'disabled') {
        expect(resolution.reason).toContain('not configured');
      }
    });

    it('handles incomplete local files gracefully in development mode', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-drive-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json'),
        JSON.stringify({ installed: {} }),
      );

      fs.writeFileSync(path.join(targetSubdir, 'token.json'), JSON.stringify({}));

      process.env.LOCALAPPDATA = tempDir;

      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('disabled');
      if (resolution.status === 'disabled') {
        expect(resolution.reason).toBe(
          'Local Google Drive credential files are incomplete or missing required fields',
        );
      }
    });

    it('handles malformed JSON in local OAuth client file safely without throwing in development mode', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-drive-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json'),
        '{ INVALID_JSON_SYNTAX: true ',
      );

      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({ refresh_token: '1//some-token' }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv);

      const resolution = resolveGoogleDriveCredentials(config);
      expect(resolution.status).toBe('disabled');
      if (resolution.status === 'disabled') {
        expect(resolution.reason).toBe('Error reading local Google Drive credential files');
      }
    });

    it('ensures client secret and refresh token are never emitted to logger in environment or local-file resolution', () => {
      const infoSpy = vi.spyOn(logger, 'info');
      const warnSpy = vi.spyOn(logger, 'warn');
      const debugSpy = vi.spyOn(logger, 'debug');
      const errorSpy = vi.spyOn(logger, 'error');

      const FAKE_ENV_SECRET = 'SECRET_ENV_STRING_XYZ_987654';
      const FAKE_ENV_TOKEN = 'TOKEN_ENV_REFRESH_XYZ_987654';

      const envConfig = loadConfig({
        ...baseValidEnv,
        GOOGLE_DRIVE_CLIENT_ID: 'fake-env-client-id',
        GOOGLE_DRIVE_CLIENT_SECRET: FAKE_ENV_SECRET,
        GOOGLE_DRIVE_REFRESH_TOKEN: FAKE_ENV_TOKEN,
      } as unknown as NodeJS.ProcessEnv);

      const envRes = resolveGoogleDriveCredentials(envConfig);
      expect(envRes.status).toBe('ready');

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-drive-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      const FAKE_LOCAL_SECRET = 'SECRET_LOCAL_STRING_ABC_123456';
      const FAKE_LOCAL_TOKEN = 'TOKEN_LOCAL_REFRESH_ABC_123456';

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json.json'),
        JSON.stringify({
          installed: {
            client_id: 'fake-local-client-id',
            client_secret: FAKE_LOCAL_SECRET,
          },
        }),
      );

      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({
          refresh_token: FAKE_LOCAL_TOKEN,
        }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const localConfig = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv);

      const localRes = resolveGoogleDriveCredentials(localConfig);
      expect(localRes.status).toBe('ready');

      const allLoggedContent: string[] = [];
      const spies = [infoSpy, warnSpy, debugSpy, errorSpy];

      for (const spy of spies) {
        for (const call of spy.mock.calls) {
          allLoggedContent.push(JSON.stringify(call));
        }
      }

      const combinedLogs = allLoggedContent.join('\n');
      expect(combinedLogs).not.toContain(FAKE_ENV_SECRET);
      expect(combinedLogs).not.toContain(FAKE_ENV_TOKEN);
      expect(combinedLogs).not.toContain(FAKE_LOCAL_SECRET);
      expect(combinedLogs).not.toContain(FAKE_LOCAL_TOKEN);
    });
  });
});
