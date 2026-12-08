import crypto from 'node:crypto';
import type { GuildConfig } from '../database/repositories/guild-config.repository.js';

export type DashboardTier = 'founder' | 'management' | 'moderator' | 'night_mod' | 'student';

export interface DashboardSessionPayload {
  userId: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
  exp: number;
}

export interface OAuthStatePayload {
  nonce: string;
  exp: number;
}

export const SESSION_COOKIE_NAME = 'sb_session';
export const OAUTH_STATE_COOKIE_NAME = 'sb_oauth_state';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const OAUTH_STATE_TTL_SECONDS = 60 * 5; // 5 minutes

export function signPayload(payload: object, secret: string): string {
  if (!secret || secret.length < 32) {
    throw new Error('DASHBOARD_SESSION_SECRET must be at least 32 characters');
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyPayload<T extends { exp?: number }>(token: string, secret: string): T | null {
  if (!token || !secret || secret.length < 32) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return null;
  }

  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

export function buildCookieString(
  name: string,
  value: string,
  options: { maxAgeSeconds: number; secure: boolean },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAgeSeconds}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function resolveDashboardTier(params: {
  userId: string;
  guildOwnerId: string;
  isAdmin: boolean;
  isManageGuild: boolean;
  memberRoleIds: string[];
  guildConfig: GuildConfig | null;
}): DashboardTier {
  const { userId, guildOwnerId, isAdmin, isManageGuild, memberRoleIds, guildConfig } = params;

  if (
    userId === guildOwnerId ||
    isAdmin ||
    (guildConfig?.founderRoleId && memberRoleIds.includes(guildConfig.founderRoleId))
  ) {
    return 'founder';
  }

  if (
    isManageGuild ||
    (guildConfig?.managementRoleId && memberRoleIds.includes(guildConfig.managementRoleId))
  ) {
    return 'management';
  }

  if (guildConfig?.moderatorRoleId && memberRoleIds.includes(guildConfig.moderatorRoleId)) {
    return 'moderator';
  }

  if (guildConfig?.nightModRoleId && memberRoleIds.includes(guildConfig.nightModRoleId)) {
    return 'night_mod';
  }

  return 'student';
}

export function isStaffTier(tier: DashboardTier): boolean {
  return tier !== 'student';
}

export function isFounderTier(tier: DashboardTier): boolean {
  return tier === 'founder';
}
