import { z } from 'zod';

export type ModerationAction =
  | 'WARN'
  | 'TIMEOUT'
  | 'KICK'
  | 'BAN'
  | 'UNBAN'
  | 'AUTOMOD_DELETE'
  | 'AUTOMOD_WARN'
  | 'AUTOMOD_TIMEOUT';

export type AutoModRuleAction = 'delete' | 'warn' | 'timeout' | 'delete_warn';

export interface AutoModRuleConfig {
  enabled: boolean;
  action: AutoModRuleAction;
  timeoutMinutes: number;
  threshold: number;
  allowedDomains: string[];
  wordList: string[];
  exemptRoleIds: string[];
  exemptChannelIds: string[];
}

export type AutoModRuleKey =
  | 'antiInvite'
  | 'antiLink'
  | 'antiSpam'
  | 'antiMassMention'
  | 'badWords'
  | 'capsFilter';

export type AutoModRulesMap = Record<AutoModRuleKey, AutoModRuleConfig>;

export interface JoinGateConfig {
  enabled: boolean;
  minAccountAgeDays: number;
  blockDefaultAvatar: boolean;
  autoRoleIds: string[];
  action: 'kick' | 'timeout';
}

export interface GuildAutoModConfig {
  guildId: string;
  enabled: boolean;
  modLogChannelId: string | null;
  dmOnPunish: boolean;
  reasonAliases: Record<string, string>;
  rules: AutoModRulesMap;
  joinGate: JoinGateConfig;
  updatedBy: string | null;
  updatedAt: Date;
}

export interface ModerationCase {
  id: string;
  guildId: string;
  caseNumber: number;
  userId: string;
  moderatorId: string;
  action: ModerationAction;
  reason: string;
  active: boolean;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export const AutoModRuleConfigSchema = z.object({
  enabled: z.boolean().default(false),
  action: z.enum(['delete', 'warn', 'timeout', 'delete_warn']).default('delete_warn'),
  timeoutMinutes: z.coerce.number().int().min(1).max(40320).default(10),
  threshold: z.coerce.number().int().min(1).max(100).default(5),
  allowedDomains: z.array(z.string().min(1).max(120)).max(100).default([]),
  wordList: z.array(z.string().min(1).max(80)).max(500).default([]),
  exemptRoleIds: z.array(z.string().regex(/^\d{17,20}$/)).max(50).default([]),
  exemptChannelIds: z.array(z.string().regex(/^\d{17,20}$/)).max(50).default([]),
});

export const AutoModConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  modLogChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  dmOnPunish: z.boolean(),
  reasonAliases: z.record(z.string().min(1).max(40), z.string().min(1).max(300)),
  rules: z.object({
    antiInvite: AutoModRuleConfigSchema,
    antiLink: AutoModRuleConfigSchema,
    antiSpam: AutoModRuleConfigSchema,
    antiMassMention: AutoModRuleConfigSchema,
    badWords: AutoModRuleConfigSchema,
    capsFilter: AutoModRuleConfigSchema,
  }),
  joinGate: z.object({
    enabled: z.boolean(),
    minAccountAgeDays: z.coerce.number().int().min(0).max(3650),
    blockDefaultAvatar: z.boolean(),
    autoRoleIds: z.array(z.string().regex(/^\d{17,20}$/)).max(20),
    action: z.enum(['kick', 'timeout']),
  }),
});

export function defaultRule(overrides?: Partial<AutoModRuleConfig>): AutoModRuleConfig {
  return {
    enabled: false,
    action: 'delete_warn',
    timeoutMinutes: 10,
    threshold: 5,
    allowedDomains: [],
    wordList: [],
    exemptRoleIds: [],
    exemptChannelIds: [],
    ...overrides,
  };
}

export function createDefaultAutoModConfig(guildId: string): GuildAutoModConfig {
  return {
    guildId,
    enabled: true,
    modLogChannelId: null,
    dmOnPunish: true,
    reasonAliases: {
      spam: 'Spamming or flooding chat',
      ads: 'Unsolicited Discord invite or self-promotion',
      nsfw: 'Inappropriate or NSFW content',
    },
    rules: {
      antiInvite: defaultRule({ action: 'delete_warn' }),
      antiLink: defaultRule({ action: 'delete', allowedDomains: ['iitj.ac.in', 'github.com'] }),
      antiSpam: defaultRule({ action: 'timeout', threshold: 5, timeoutMinutes: 5 }),
      antiMassMention: defaultRule({ action: 'delete_warn', threshold: 5 }),
      badWords: defaultRule({ action: 'delete_warn' }),
      capsFilter: defaultRule({ action: 'delete', threshold: 75 }),
    },
    joinGate: {
      enabled: false,
      minAccountAgeDays: 7,
      blockDefaultAvatar: false,
      autoRoleIds: [],
      action: 'kick',
    },
    updatedBy: null,
    updatedAt: new Date(),
  };
}
