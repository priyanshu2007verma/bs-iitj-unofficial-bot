import { z } from 'zod';

export type LoggingEventKey =
  | 'messageDelete'
  | 'messageUpdate'
  | 'messageBulkDelete'
  | 'memberJoin'
  | 'memberLeave'
  | 'memberRoleUpdate'
  | 'memberNickUpdate'
  | 'voiceJoin'
  | 'voiceLeave'
  | 'voiceMove'
  | 'channelUpdate'
  | 'roleUpdate'
  | 'banChange';

export type EnabledLoggingEvents = Record<LoggingEventKey, boolean>;

export interface GuildLoggingConfig {
  guildId: string;
  enabled: boolean;
  messageLogChannelId: string | null;
  memberLogChannelId: string | null;
  voiceLogChannelId: string | null;
  serverLogChannelId: string | null;
  ignoredChannelIds: string[];
  enabledEvents: EnabledLoggingEvents;
  updatedBy: string | null;
  updatedAt: Date;
}

export interface WelcomeEmbedConfig {
  enabled: boolean;
  title?: string;
  description?: string;
  color?: string;
  thumbnailUserAvatar?: boolean;
  thumbnailUrl?: string;
  bannerUrl?: string;
  footer?: string;
}

export interface GuildWelcomeConfig {
  guildId: string;
  welcomeEnabled: boolean;
  welcomeChannelId: string | null;
  welcomeMessage: string;
  welcomeEmbed: WelcomeEmbedConfig;
  goodbyeEnabled: boolean;
  goodbyeChannelId: string | null;
  goodbyeMessage: string;
  goodbyeEmbed: WelcomeEmbedConfig;
  updatedBy: string | null;
  updatedAt: Date;
}

export interface ChannelStickyMessage {
  guildId: string;
  channelId: string;
  enabled: boolean;
  title: string | null;
  content: string;
  embedColor: string;
  messageInterval: number;
  cooldownSeconds: number;
  lastStickyMessageId: string | null;
  createdBy: string;
  updatedAt: Date;
}

const snowflakeNullable = z.string().regex(/^\d{17,20}$/).nullable().optional();

export const LoggingConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  messageLogChannelId: snowflakeNullable,
  memberLogChannelId: snowflakeNullable,
  voiceLogChannelId: snowflakeNullable,
  serverLogChannelId: snowflakeNullable,
  ignoredChannelIds: z.array(z.string().regex(/^\d{17,20}$/)).max(50),
  enabledEvents: z.object({
    messageDelete: z.boolean(),
    messageUpdate: z.boolean(),
    messageBulkDelete: z.boolean(),
    memberJoin: z.boolean(),
    memberLeave: z.boolean(),
    memberRoleUpdate: z.boolean(),
    memberNickUpdate: z.boolean(),
    voiceJoin: z.boolean(),
    voiceLeave: z.boolean(),
    voiceMove: z.boolean(),
    channelUpdate: z.boolean(),
    roleUpdate: z.boolean(),
    banChange: z.boolean(),
  }),
});

export const WelcomeEmbedSchema = z.object({
  enabled: z.boolean().default(false),
  title: z.string().max(256).optional(),
  description: z.string().max(4000).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  thumbnailUserAvatar: z.boolean().optional(),
  thumbnailUrl: z.string().max(500).optional(),
  bannerUrl: z.string().max(500).optional(),
  footer: z.string().max(256).optional(),
});

export const WelcomeConfigUpdateSchema = z.object({
  welcomeEnabled: z.boolean(),
  welcomeChannelId: snowflakeNullable,
  welcomeMessage: z.string().max(2000),
  welcomeEmbed: WelcomeEmbedSchema,
  goodbyeEnabled: z.boolean(),
  goodbyeChannelId: snowflakeNullable,
  goodbyeMessage: z.string().max(2000),
  goodbyeEmbed: WelcomeEmbedSchema,
});

export const StickyMessageUpsertSchema = z.object({
  enabled: z.boolean().default(true),
  title: z.string().max(256).nullable().optional(),
  content: z.string().min(1).max(2000),
  embedColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#5865F2'),
  messageInterval: z.coerce.number().int().min(1).max(50).default(5),
  cooldownSeconds: z.coerce.number().int().min(5).max(300).default(15),
});

export function createDefaultLoggingConfig(guildId: string): GuildLoggingConfig {
  return {
    guildId,
    enabled: false,
    messageLogChannelId: null,
    memberLogChannelId: null,
    voiceLogChannelId: null,
    serverLogChannelId: null,
    ignoredChannelIds: [],
    enabledEvents: {
      messageDelete: true,
      messageUpdate: true,
      messageBulkDelete: true,
      memberJoin: true,
      memberLeave: true,
      memberRoleUpdate: true,
      memberNickUpdate: true,
      voiceJoin: true,
      voiceLeave: true,
      voiceMove: true,
      channelUpdate: true,
      roleUpdate: true,
      banChange: true,
    },
    updatedBy: null,
    updatedAt: new Date(),
  };
}

export function createDefaultWelcomeConfig(guildId: string): GuildWelcomeConfig {
  return {
    guildId,
    welcomeEnabled: false,
    welcomeChannelId: null,
    welcomeMessage: 'Welcome aboard, {user.mention}! 🎓',
    welcomeEmbed: {
      enabled: true,
      title: 'Welcome to IITJ BS 2026 [UNOFFICIALS]',
      description:
        'Hey **{username}**, glad you found your way to the **IIT Jodhpur BS** student hub — the home for notes, study rooms, exam prep, and late-night campus banter.\n\n**📜 Step 1 — Read the Ground Rules**\nSkim your rules channel so everyone keeps chat sharp, respectful, and spam-free.\n\n**✅ Step 2 — Unlock Full Server Access**\nGrab your batch/program roles to unlock study channels.\n\n**👋 Step 3 — Say Hello & Jump In**\nDrop a quick intro, hop into a **Temp Study VC**, or ask **@Chancellor Shiba** anything about the server.',
      color: '#38BDF8',
      thumbnailUserAvatar: false,
      thumbnailUrl: '',
      bannerUrl: '',
      footer: 'Member #{memberCount} • IITJ BS 2026 [UNOFFICIALS]',
    },
    goodbyeEnabled: false,
    goodbyeChannelId: null,
    goodbyeMessage: '',
    goodbyeEmbed: {
      enabled: true,
      title: 'A Cohort Member Has Departed',
      description:
        '**{user.tag}** has left **IITJ BS 2026 [UNOFFICIALS]**.\n\nWe wish them the best ahead with their coursework and journey—the doors are always open if they decide to drop back in.',
      color: '#F43F5E',
      thumbnailUserAvatar: true,
      thumbnailUrl: '{user.avatar}',
      bannerUrl: '',
      footer: '{memberCount} members remaining • IITJ BS 2026 [UNOFFICIALS]',
    },
    updatedBy: null,
    updatedAt: new Date(),
  };
}
