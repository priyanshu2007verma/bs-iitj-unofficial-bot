import fs from 'node:fs';
import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import type { Config } from '../../config/index.js';
import { logger } from '../../shared/logger.js';

export type DriveCredentialResolution =
  | {
      status: 'ready';
      client: OAuth2Client;
      source: 'environment' | 'local_file';
      rootFolderId?: string;
    }
  | {
      status: 'disabled';
      reason: string;
    };

interface DesktopClientJson {
  installed?: {
    client_id?: string;
    client_secret?: string;
  };
  web?: {
    client_id?: string;
    client_secret?: string;
  };
}

interface SavedTokenJson {
  refresh_token?: string;
}

/**
 * Resolves Google Drive OAuth credentials based on environment variables or,
 * in development environments only, local secure files in %LOCALAPPDATA%/CHANCELLOR-SHIBA/google-drive.
 *
 * Never modifies or rewrites token files.
 * Never logs credentials or secrets.
 */
export function resolveGoogleDriveCredentials(config: Config): DriveCredentialResolution {
  // 1. Direct environment variable resolution
  if (
    config.GOOGLE_DRIVE_CLIENT_ID &&
    config.GOOGLE_DRIVE_CLIENT_SECRET &&
    config.GOOGLE_DRIVE_REFRESH_TOKEN
  ) {
    try {
      const client = new OAuth2Client(
        config.GOOGLE_DRIVE_CLIENT_ID,
        config.GOOGLE_DRIVE_CLIENT_SECRET,
      );
      client.setCredentials({
        refresh_token: config.GOOGLE_DRIVE_REFRESH_TOKEN,
      });

      logger.info('Google Drive credential provider initialized from environment variables');
      return {
        status: 'ready',
        client,
        source: 'environment',
        rootFolderId: config.GOOGLE_DRIVE_ROOT_FOLDER_ID,
      };
    } catch (error) {
      logger.warn('Failed to initialize Google Drive client from environment variables', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        status: 'disabled',
        reason: 'Failed to initialize Google Drive client from environment variables',
      };
    }
  }

  // 2. Fallback to local files only if strictly in development mode
  if (config.NODE_ENV === 'development') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const baseDir = path.join(localAppData, 'CHANCELLOR-SHIBA', 'google-drive');
      const tokenPath = path.join(baseDir, 'token.json');

      const clientCandidates = [
        path.join(baseDir, 'client-secret.json.json'),
        path.join(baseDir, 'client-secret.json'),
      ];

      const clientSecretPath = clientCandidates.find((candidate) => fs.existsSync(candidate));

      if (clientSecretPath && fs.existsSync(tokenPath)) {
        try {
          const clientContent = fs.readFileSync(clientSecretPath, 'utf8');
          const clientData: DesktopClientJson = JSON.parse(clientContent);
          const creds = clientData.installed ?? clientData.web;

          const clientId = creds?.client_id?.trim();
          const clientSecret = creds?.client_secret?.trim();

          const tokenContent = fs.readFileSync(tokenPath, 'utf8');
          const tokenData: SavedTokenJson = JSON.parse(tokenContent);
          const refreshToken = tokenData.refresh_token?.trim();

          if (clientId && clientSecret && refreshToken) {
            const client = new OAuth2Client(clientId, clientSecret);
            client.setCredentials({ refresh_token: refreshToken });

            let resolvedRootFolderId = config.GOOGLE_DRIVE_ROOT_FOLDER_ID;
            if (!resolvedRootFolderId) {
              const configCandidate = path.join(baseDir, 'resource-hub-config.json');
              if (fs.existsSync(configCandidate)) {
                try {
                  const cfgRaw = fs.readFileSync(configCandidate, 'utf8');
                  const cfgParsed = JSON.parse(cfgRaw);
                  if (typeof cfgParsed.rootFolderId === 'string' && cfgParsed.rootFolderId.trim()) {
                    resolvedRootFolderId = cfgParsed.rootFolderId.trim();
                  }
                } catch {
                  // Fall back gracefully if resource-hub-config.json is malformed
                }
              }
            }

            logger.info('Google Drive credential provider initialized from local AppData files');
            return {
              status: 'ready',
              client,
              source: 'local_file',
              rootFolderId: resolvedRootFolderId,
            };
          } else {
            logger.warn('Local Google Drive credential files are missing required fields');
            return {
              status: 'disabled',
              reason:
                'Local Google Drive credential files are incomplete or missing required fields',
            };
          }
        } catch (error) {
          logger.warn('Error reading local Google Drive credential files in development', {
            error: error instanceof Error ? error.message : String(error),
          });
          return {
            status: 'disabled',
            reason: 'Error reading local Google Drive credential files',
          };
        }
      }
    }
  }

  // 3. Unconfigured / Disabled
  logger.info(
    'Google Drive integration is unconfigured or disabled. Academic resource Hub features requiring Drive will be inactive.',
  );
  return {
    status: 'disabled',
    reason:
      config.NODE_ENV === 'development'
        ? 'No valid Google Drive environment variables or local credentials found'
        : 'Google Drive environment variables are not configured',
  };
}
