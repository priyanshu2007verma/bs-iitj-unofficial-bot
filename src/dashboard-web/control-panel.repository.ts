import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';

export interface GuildCommandRule {
  guildId: string;
  commandName: string;
  enabled: boolean;
  allowedRoleIds: string[];
  allowedChannelIds: string[];
  cooldownSeconds: number;
  updatedBy: string | null;
  updatedAt: Date;
}

export interface GuildModuleSettings {
  modLogChannelId?: string | null;
  announcementsChannelId?: string | null;
  gamesChannelId?: string | null;
  notesChannelId?: string | null;
  welcomeChannelId?: string | null;
  welcomeMessageTemplate?: string;
  dailyRewardAmount?: number;
  workMinReward?: number;
  workMaxReward?: number;
  triviaRewardAmount?: number;
  automodAntiSpam?: boolean;
  automodLinkFilter?: boolean;
  automodCapsFilter?: boolean;
}

export interface CustomMessageButtonDef {
  label: string;
  style: 'Primary' | 'Secondary' | 'Success' | 'Danger';
  actionType: 'toggle_role' | 'reply';
  roleId?: string | null;
  replyText?: string | null;
}

export interface CustomMessageSelectOptionDef {
  label: string;
  description?: string | null;
  roleId: string;
}

export interface CustomMessageSelectMenuDef {
  enabled: boolean;
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  mode: 'toggle' | 'single' | 'multi' | 'verify_only';
  options: CustomMessageSelectOptionDef[];
}

export interface CustomMessagePayload {
  title: string;
  description: string;
  color?: string;
  footer?: string;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  buttons: CustomMessageButtonDef[];
  selectMenu?: CustomMessageSelectMenuDef;
}

export interface DashboardCustomMessage {
  id: string;
  guildId: string;
  name: string;
  channelId: string | null;
  discordMessageId: string | null;
  payload: CustomMessagePayload;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DashboardAuditLogEntry {
  id: string;
  guildId: string;
  actorId: string;
  actorTag: string;
  action: string;
  target: string | null;
  details: Record<string, unknown>;
  createdAt: Date;
}

const COMMAND_RULES_TTL_MS = 30_000;
const commandRulesCache = new Map<string, { expiresAt: number; rules: Map<string, GuildCommandRule> }>();
const commandCooldownCache = new Map<string, number>();

export function invalidateCommandRulesCache(guildId?: string): void {
  if (guildId) {
    commandRulesCache.delete(guildId);
  } else {
    commandRulesCache.clear();
  }
}

export function clearCommandCooldownCache(): void {
  commandCooldownCache.clear();
}

export function evaluateCommandRule(params: {
  rule: GuildCommandRule | undefined;
  guildId: string;
  commandName: string;
  userId: string;
  channelId: string;
  memberRoleIds: string[];
  isStaff: boolean;
  isFounder: boolean;
  nowMs?: number;
}): { allowed: true } | { allowed: false; reason: string } {
  const {
    rule,
    guildId,
    commandName,
    userId,
    channelId,
    memberRoleIds,
    isStaff,
    isFounder,
    nowMs = Date.now(),
  } = params;

  if (!rule) {
    return { allowed: true };
  }

  if (!rule.enabled && !isFounder) {
    return {
      allowed: false,
      reason: '🚫 This command is currently disabled by server staff.',
    };
  }

  if (rule.allowedChannelIds.length > 0 && !isStaff && !rule.allowedChannelIds.includes(channelId)) {
    const channelMentions = rule.allowedChannelIds.map((id) => `<#${id}>`).join(', ');
    return {
      allowed: false,
      reason: `🚫 This command can only be used in: ${channelMentions}.`,
    };
  }

  if (
    rule.allowedRoleIds.length > 0 &&
    !isStaff &&
    !rule.allowedRoleIds.some((roleId) => memberRoleIds.includes(roleId))
  ) {
    return {
      allowed: false,
      reason: '🚫 You do not have any of the required roles to use this command.',
    };
  }

  if (rule.cooldownSeconds > 0 && !isStaff) {
    const cooldownKey = `${guildId}:${commandName}:${userId}`;
    const lastUsedAt = commandCooldownCache.get(cooldownKey);
    const cooldownMs = rule.cooldownSeconds * 1000;
    if (lastUsedAt !== undefined && nowMs - lastUsedAt < cooldownMs) {
      const remainingSec = Math.ceil((cooldownMs - (nowMs - lastUsedAt)) / 1000);
      return {
        allowed: false,
        reason: `⏳ Please wait **${remainingSec}s** before using \`/${commandName}\` again.`,
      };
    }
    commandCooldownCache.set(cooldownKey, nowMs);
  }

  return { allowed: true };
}

export class ControlPanelRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  async ensureGuildRow(guildId: string, guildName = 'BS IITJ'): Promise<void> {
    await this.pool.query(
      `INSERT INTO guilds (id, name, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (id) DO NOTHING;`,
      [guildId, guildName],
    );
  }

  async getCommandRulesMap(guildId: string, bypassCache = false): Promise<Map<string, GuildCommandRule>> {
    const now = Date.now();
    if (!bypassCache) {
      const cached = commandRulesCache.get(guildId);
      if (cached && cached.expiresAt > now) {
        return cached.rules;
      }
    }

    const res = await this.pool.query<{
      guild_id: string;
      command_name: string;
      enabled: boolean;
      allowed_role_ids: string[];
      allowed_channel_ids: string[];
      cooldown_seconds: number;
      updated_by: string | null;
      updated_at: Date;
    }>(
      `SELECT guild_id, command_name, enabled, allowed_role_ids, allowed_channel_ids,
              cooldown_seconds, updated_by, updated_at
       FROM guild_command_rules
       WHERE guild_id = $1;`,
      [guildId],
    );

    const rules = new Map<string, GuildCommandRule>();
    for (const row of res.rows) {
      rules.set(row.command_name, {
        guildId: row.guild_id,
        commandName: row.command_name,
        enabled: Boolean(row.enabled),
        allowedRoleIds: row.allowed_role_ids ?? [],
        allowedChannelIds: row.allowed_channel_ids ?? [],
        cooldownSeconds: Number(row.cooldown_seconds ?? 0),
        updatedBy: row.updated_by,
        updatedAt: new Date(row.updated_at),
      });
    }

    commandRulesCache.set(guildId, { expiresAt: now + COMMAND_RULES_TTL_MS, rules });
    return rules;
  }

  async upsertCommandRule(input: {
    guildId: string;
    guildName?: string;
    commandName: string;
    enabled: boolean;
    allowedRoleIds: string[];
    allowedChannelIds: string[];
    cooldownSeconds: number;
    updatedBy: string;
  }): Promise<GuildCommandRule> {
    await this.ensureGuildRow(input.guildId, input.guildName);

    const res = await this.pool.query<{
      guild_id: string;
      command_name: string;
      enabled: boolean;
      allowed_role_ids: string[];
      allowed_channel_ids: string[];
      cooldown_seconds: number;
      updated_by: string | null;
      updated_at: Date;
    }>(
      `INSERT INTO guild_command_rules (
        guild_id, command_name, enabled, allowed_role_ids, allowed_channel_ids, cooldown_seconds, updated_by, updated_at
      )
      VALUES ($1, $2, $3, $4::text[], $5::text[], $6, $7, NOW())
      ON CONFLICT (guild_id, command_name) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        allowed_role_ids = EXCLUDED.allowed_role_ids,
        allowed_channel_ids = EXCLUDED.allowed_channel_ids,
        cooldown_seconds = EXCLUDED.cooldown_seconds,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING *;`,
      [
        input.guildId,
        input.commandName,
        input.enabled,
        input.allowedRoleIds,
        input.allowedChannelIds,
        input.cooldownSeconds,
        input.updatedBy,
      ],
    );

    invalidateCommandRulesCache(input.guildId);
    const row = res.rows[0]!;
    return {
      guildId: row.guild_id,
      commandName: row.command_name,
      enabled: Boolean(row.enabled),
      allowedRoleIds: row.allowed_role_ids ?? [],
      allowedChannelIds: row.allowed_channel_ids ?? [],
      cooldownSeconds: Number(row.cooldown_seconds ?? 0),
      updatedBy: row.updated_by,
      updatedAt: new Date(row.updated_at),
    };
  }

  async getModuleSettings(guildId: string): Promise<GuildModuleSettings> {
    const res = await this.pool.query<{ settings: GuildModuleSettings }>(
      `SELECT settings FROM guild_module_settings WHERE guild_id = $1;`,
      [guildId],
    );
    return res.rows[0]?.settings ?? {};
  }

  async upsertModuleSettings(
    guildId: string,
    settings: GuildModuleSettings,
    updatedBy: string,
    guildName?: string,
  ): Promise<GuildModuleSettings> {
    await this.ensureGuildRow(guildId, guildName);
    const res = await this.pool.query<{ settings: GuildModuleSettings }>(
      `INSERT INTO guild_module_settings (guild_id, settings, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         settings = EXCLUDED.settings,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       RETURNING settings;`,
      [guildId, JSON.stringify(settings), updatedBy],
    );
    return res.rows[0]?.settings ?? settings;
  }

  async listCustomMessages(guildId: string): Promise<DashboardCustomMessage[]> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      name: string;
      channel_id: string | null;
      discord_message_id: string | null;
      payload: CustomMessagePayload;
      created_by: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT * FROM dashboard_custom_messages
       WHERE guild_id = $1
       ORDER BY updated_at DESC
       LIMIT 50;`,
      [guildId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      guildId: r.guild_id,
      name: r.name,
      channelId: r.channel_id,
      discordMessageId: r.discord_message_id,
      payload: r.payload,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at),
      updatedAt: new Date(r.updated_at),
    }));
  }

  async getCustomMessageById(
    guildId: string,
    messageId: string,
  ): Promise<DashboardCustomMessage | null> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      name: string;
      channel_id: string | null;
      discord_message_id: string | null;
      payload: CustomMessagePayload;
      created_by: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT * FROM dashboard_custom_messages WHERE id = $1 AND guild_id = $2;`,
      [messageId, guildId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      guildId: r.guild_id,
      name: r.name,
      channelId: r.channel_id,
      discordMessageId: r.discord_message_id,
      payload: r.payload,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at),
      updatedAt: new Date(r.updated_at),
    };
  }

  async upsertCustomMessage(input: {
    id?: string;
    guildId: string;
    guildName?: string;
    name: string;
    channelId?: string | null;
    payload: CustomMessagePayload;
    createdBy: string;
  }): Promise<DashboardCustomMessage> {
    await this.ensureGuildRow(input.guildId, input.guildName);

    if (input.id) {
      const res = await this.pool.query<{
        id: string;
        guild_id: string;
        name: string;
        channel_id: string | null;
        discord_message_id: string | null;
        payload: CustomMessagePayload;
        created_by: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `UPDATE dashboard_custom_messages
         SET name = $3,
             channel_id = COALESCE($4, channel_id),
             payload = $5::jsonb,
             updated_at = NOW()
         WHERE id = $1 AND guild_id = $2
         RETURNING *;`,
        [
          input.id,
          input.guildId,
          input.name,
          input.channelId ?? null,
          JSON.stringify(input.payload),
        ],
      );
      const r = res.rows[0];
      if (!r) throw new Error('Custom message not found.');
      return {
        id: r.id,
        guildId: r.guild_id,
        name: r.name,
        channelId: r.channel_id,
        discordMessageId: r.discord_message_id,
        payload: r.payload,
        createdBy: r.created_by,
        createdAt: new Date(r.created_at),
        updatedAt: new Date(r.updated_at),
      };
    }

    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      name: string;
      channel_id: string | null;
      discord_message_id: string | null;
      payload: CustomMessagePayload;
      created_by: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO dashboard_custom_messages (guild_id, name, channel_id, payload, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING *;`,
      [
        input.guildId,
        input.name,
        input.channelId ?? null,
        JSON.stringify(input.payload),
        input.createdBy,
      ],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      guildId: r.guild_id,
      name: r.name,
      channelId: r.channel_id,
      discordMessageId: r.discord_message_id,
      payload: r.payload,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at),
      updatedAt: new Date(r.updated_at),
    };
  }

  async markCustomMessagePublished(
    guildId: string,
    id: string,
    channelId: string,
    discordMessageId: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE dashboard_custom_messages
       SET channel_id = $3, discord_message_id = $4, updated_at = NOW()
       WHERE id = $1 AND guild_id = $2;`,
      [id, guildId, channelId, discordMessageId],
    );
  }

  async recordAuditLog(input: {
    guildId: string;
    actorId: string;
    actorTag: string;
    action: string;
    target?: string | null;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO dashboard_audit_logs (guild_id, actor_id, actor_tag, action, target, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb);`,
      [
        input.guildId,
        input.actorId,
        input.actorTag,
        input.action,
        input.target ?? null,
        JSON.stringify(input.details ?? {}),
      ],
    );
  }

  async listAuditLogs(guildId: string, limit = 30): Promise<DashboardAuditLogEntry[]> {
    const res = await this.pool.query<{
      id: string;
      guild_id: string;
      actor_id: string;
      actor_tag: string;
      action: string;
      target: string | null;
      details: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id::text, guild_id, actor_id, actor_tag, action, target, details, created_at
       FROM dashboard_audit_logs
       WHERE guild_id = $1
       ORDER BY created_at DESC
       LIMIT $2;`,
      [guildId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      guildId: r.guild_id,
      actorId: r.actor_id,
      actorTag: r.actor_tag,
      action: r.action,
      target: r.target,
      details: r.details ?? {},
      createdAt: new Date(r.created_at),
    }));
  }
}
