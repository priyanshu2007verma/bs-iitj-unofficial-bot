import { z } from 'zod';

export type ModerationAction =
  | 'WARN'
  | 'TIMEOUT'
  | 'UNTIMEOUT'
  | 'KICK'
  | 'BAN'
  | 'UNBAN'
  | 'SOFTBAN'
  | 'TEMPBAN'
  | 'TEMPROLE'
  | 'PURGE'
  | 'LOCK'
  | 'UNLOCK'
  | 'SLOWMODE'
  | 'NUKE'
  | 'VKICK'
  | 'VMOVE'
  | 'AUTOMOD_DELETE'
  | 'AUTOMOD_WARN'
  | 'AUTOMOD_TIMEOUT';

export interface EscalationRule {
  threshold: number;
  action: 'TIMEOUT' | 'KICK' | 'BAN';
  duration?: string;
}

export interface UserNote {
  id: string;
  guildId: string;
  userId: string;
  authorId: string;
  note: string;
  createdAt: Date;
}

export interface TempPunishment {
  id: string;
  guildId: string;
  userId: string;
  moderatorId: string;
  type: 'TEMPBAN' | 'TEMPROLE';
  roleId: string | null;
  caseNumber: number | null;
  reason: string | null;
  expiresAt: Date;
  completed: boolean;
  createdAt: Date;
}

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
  escalationRules?: EscalationRule[];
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
  deleted?: boolean;
  logChannelId?: string | null;
  logMessageId?: string | null;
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

export const EscalationRuleSchema = z.object({
  threshold: z.coerce.number().int().min(1).max(100),
  action: z.enum(['TIMEOUT', 'KICK', 'BAN']),
  duration: z.string().max(16).optional(),
});

export const DEFAULT_ESCALATION_RULES: EscalationRule[] = [
  { threshold: 3, action: 'TIMEOUT', duration: '1h' },
  { threshold: 5, action: 'TIMEOUT', duration: '24h' },
  { threshold: 10, action: 'KICK' },
  { threshold: 15, action: 'BAN' },
];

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
  escalationRules: z.array(EscalationRuleSchema).max(20).optional(),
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
    escalationRules: [...DEFAULT_ESCALATION_RULES],
    updatedBy: null,
    updatedAt: new Date(),
  };
}
