import http from 'node:http';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  StringSelectMenuBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type pg from 'pg';
import { z } from 'zod';
import { encodeCipher, decodeCipher } from '../cipher/index.js';
import { getCommandDefinitions, syncApplicationCommands } from '../commands/index.js';
import { EconomyRepository } from '../economy/repositories/economy.repository.js';
import { EconomyService } from '../economy/services/economy.service.js';
import { GamesService, getActiveGamesService } from '../games/index.js';
import {
  AutoModConfigUpdateSchema,
  DEFAULT_ESCALATION_RULES,
  ModerationRepository,
  ModerationService,
} from '../moderation/index.js';
import {
  LoggingConfigUpdateSchema,
  ServerOpsRepository,
  StickyMessageUpsertSchema,
  StickyService,
  WelcomeConfigUpdateSchema,
  WelcomeService,
} from '../server-ops/index.js';
import {
  TempVoiceHubCreateSchema,
  TempVoiceHubUpdateSchema,
  TempVoiceRepository,
  TempVoiceService,
} from '../temp-voice/index.js';
import {
  TicketPanelUpsertSchema,
  TicketRepository,
  TicketService,
  type TicketStatus,
} from '../tickets/index.js';
import {
  getActiveMusicService,
  GuildMusicConfigUpdateSchema,
  MusicRepository,
} from '../music/index.js';
import {
  assertSafeSelfRole,
  ReactionRolePanelUpsertSchema,
  ReactionRoleRepository,
} from '../reaction-roles/index.js';
import {
  ProxyAppealReviewSchema,
  ProxyConfigUpdateSchema,
  ProxyRepository,
  ProxyService,
} from '../proxy/index.js';
import {
  LearningModuleCreateSchema,
  LearningRepository,
  LearningService,
} from '../learning/index.js';
import { SocialsRepository, SocialsService } from '../socials/index.js';
import {
  ProjectShowcaseConfigUpdateSchema,
  ProjectsRepository,
  ProjectsService,
} from '../projects/index.js';
import {
  GuildXpConfigUpdateSchema,
  LevelsRepository,
  LevelsService,
} from '../levels/index.js';
import {
  ControlPanelRepository,
  type CustomMessagePayload,
} from './control-panel.repository.js';
import type { DashboardSessionPayload, DashboardTier } from './session.js';

export interface ControlPanelAuthContext {
  session: DashboardSessionPayload;
  tier: DashboardTier;
  isStaff: boolean;
  isFounder: boolean;
}

export function isControlPanelAdmin(tier: DashboardTier): boolean {
  return tier === 'founder' || tier === 'management';
}

function inferCommandCategory(name: string): string {
  if (/^(subjects|resources|search|resource-)/.test(name)) return 'Academic';
  if (/^(class|test|schedule|reminders|calendar)/.test(name)) return 'Schedule';
  if (/^(balance|daily|work|pay|leaderboard|shop|buy|inventory|use|bucks-)/.test(name))
    return 'Economy';
  if (name === 'game') return 'Games';
  if (/^(punish|membership-campaign)/.test(name)) return 'Moderation';
  if (name === 'cipher') return 'Cipher';
  if (/^(announcement|say)/.test(name)) return 'Announcements';
  return 'Utility';
}

const CommandRuleBodySchema = z.object({
  enabled: z.boolean(),
  allowedRoleIds: z.array(z.string().regex(/^\d{17,20}$/)).max(50),
  allowedChannelIds: z.array(z.string().regex(/^\d{17,20}$/)).max(50),
  cooldownSeconds: z.coerce.number().int().min(0).max(86400),
});

const ModuleSettingsBodySchema = z.object({
  modLogChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  announcementsChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  gamesChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  notesChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  welcomeChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  welcomeMessageTemplate: z.string().max(1000).optional(),
  dailyRewardAmount: z.coerce.number().int().min(1).max(10000).optional(),
  workMinReward: z.coerce.number().int().min(1).max(10000).optional(),
  workMaxReward: z.coerce.number().int().min(1).max(10000).optional(),
  triviaRewardAmount: z.coerce.number().int().min(1).max(1000).optional(),
  automodAntiSpam: z.boolean().optional(),
  automodLinkFilter: z.boolean().optional(),
  automodCapsFilter: z.boolean().optional(),
});

const CustomMessageBodySchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(100),
  channelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  payload: z.object({
    title: z.string().min(1).max(256),
    description: z.string().min(1).max(4000),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    footer: z.string().max(200).optional(),
    fields: z
      .array(
        z.object({
          name: z.string().min(1).max(256),
          value: z.string().min(1).max(1024),
          inline: z.boolean().optional(),
        }),
      )
      .max(10)
      .optional(),
    buttons: z
      .array(
        z.object({
          label: z.string().min(1).max(80),
          style: z.enum(['Primary', 'Secondary', 'Success', 'Danger']),
          actionType: z.enum(['toggle_role', 'reply']),
          roleId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
          replyText: z.string().max(1500).nullable().optional(),
        }),
      )
      .max(5),
    selectMenu: z
      .object({
        enabled: z.boolean(),
        placeholder: z.string().max(150).optional(),
        minValues: z.coerce.number().int().min(0).max(25).optional(),
        maxValues: z.coerce.number().int().min(1).max(25).optional(),
        mode: z.enum(['toggle', 'single', 'multi', 'verify_only']),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(100),
              description: z.string().max(100).nullable().optional(),
              roleId: z.string().regex(/^\d{17,20}$/),
            }),
          )
          .max(25),
      })
      .optional(),
  }),
});

const MemberActionBodySchema = z.object({
  action: z.enum(['add_role', 'remove_role', 'adjust_bucks']),
  roleId: z.string().regex(/^\d{17,20}$/).optional(),
  amount: z.coerce.number().int().min(1).max(1000000).optional(),
  operation: z.enum(['ADD', 'REMOVE', 'SET']).optional(),
  reason: z.string().max(200).optional(),
});

const ExecuteCommandBodySchema = z.object({
  channelId: z.string().regex(/^\d{17,20}$/).optional(),
  options: z.record(z.unknown()).optional(),
});

const SelfBankBodySchema = z.object({
  action: z.enum(['daily', 'work']),
});

const SelfCipherBodySchema = z.object({
  action: z.enum(['encode', 'decode']),
  text: z.string().min(1).max(1500),
  key: z.string().max(100).optional(),
});

function toButtonStyle(style: 'Primary' | 'Secondary' | 'Success' | 'Danger'): ButtonStyle {
  switch (style) {
    case 'Primary':
      return ButtonStyle.Primary;
    case 'Success':
      return ButtonStyle.Success;
    case 'Danger':
      return ButtonStyle.Danger;
    default:
      return ButtonStyle.Secondary;
  }
}

function buildDiscordMessageFromPayload(
  messageId: string,
  payload: CustomMessagePayload,
): {
  embeds: EmbedBuilder[];
  components: Array<ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>>;
} {
  const hex = payload.color ? Number.parseInt(payload.color.slice(1), 16) : 0x5865f2;
  const embed = new EmbedBuilder()
    .setTitle(payload.title)
    .setDescription(payload.description)
    .setColor(Number.isNaN(hex) ? 0x5865f2 : hex);

  if (payload.footer) {
    embed.setFooter({ text: payload.footer });
  }
  if (payload.fields && payload.fields.length > 0) {
    embed.addFields(payload.fields);
  }

  const components: Array<
    ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>
  > = [];
  if (payload.buttons && payload.buttons.length > 0) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    payload.buttons.slice(0, 5).forEach((btn, idx) => {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`dashmsg:${messageId}:${idx}`)
          .setLabel(btn.label)
          .setStyle(toButtonStyle(btn.style)),
      );
    });
    components.push(row);
  }

  if (payload.selectMenu?.enabled && payload.selectMenu.options.length > 0) {
    const menu = payload.selectMenu;
    const maxVals =
      menu.mode === 'single'
        ? 1
        : Math.min(menu.options.length, Math.max(1, menu.maxValues ?? menu.options.length));
    const minVals = Math.min(maxVals, Math.max(0, menu.minValues ?? (menu.mode === 'single' ? 1 : 0)));

    const select = new StringSelectMenuBuilder()
      .setCustomId(`dashsel:${messageId}`)
      .setPlaceholder(menu.placeholder?.trim() || 'Select roles...')
      .setMinValues(minVals)
      .setMaxValues(maxVals)
      .addOptions(
        menu.options.slice(0, 25).map((opt) => ({
          label: opt.label,
          description: opt.description?.trim() || undefined,
          value: opt.roleId,
        })),
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }

  return { embeds: [embed], components };
}

export async function handleControlPanelRoutes(params: {
  pathname: string;
  method: string;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  parsedUrl: URL;
  auth: ControlPanelAuthContext;
  guildId: string;
  client: Client;
  pool: pg.Pool;
  sendJson: (res: http.ServerResponse, status: number, data: unknown) => void;
  readJsonBody: (req: http.IncomingMessage) => Promise<unknown>;
}): Promise<boolean> {
  const { pathname, method, req, res, parsedUrl, auth, guildId, client, pool, sendJson, readJsonBody } =
    params;

  const repo = new ControlPanelRepository(pool);
  const actorTag = auth.session.globalName ?? auth.session.username;

  // ---------------------------------------------------------------------------
  // Self-service Student Portal tools (/api/me/bank, /api/me/cipher)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/me/bank' && method === 'POST') {
    const raw = await readJsonBody(req);
    const parsed = SelfBankBodySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: 'Invalid bank action.' });
      return true;
    }

    const economyService = new EconomyService(new EconomyRepository(pool));
    if (parsed.data.action === 'daily') {
      const result = await economyService.claimDaily(guildId, auth.session.userId);
      sendJson(res, 200, {
        success: result.success,
        remainingSeconds: result.remainingSeconds,
        newBalance: result.newBalance.toString(),
        claimedAmount: result.claimedAmount.toString(),
      });
    } else {
      const result = await economyService.claimWork(guildId, auth.session.userId);
      sendJson(res, 200, {
        success: result.success,
        remainingSeconds: result.remainingSeconds,
        newBalance: result.newBalance.toString(),
        claimedAmount: result.claimedAmount.toString(),
      });
    }
    return true;
  }

  if (pathname === '/api/me/cipher' && method === 'POST') {
    const guild = client.guilds.cache.get(guildId);
    const member = guild?.members.cache.get(auth.session.userId);
    const memberRoles = member ? Array.from(member.roles.cache.keys()) : [];
    const vipRoleId = process.env.VIP_ROLE_ID?.trim();
    const cipherRoleId = process.env.CIPHER_ROLE_ID?.trim();
    const hasCipherAccess =
      auth.isStaff ||
      Boolean(vipRoleId && memberRoles.includes(vipRoleId)) ||
      Boolean(cipherRoleId && memberRoles.includes(cipherRoleId));

    if (!hasCipherAccess) {
      sendJson(res, 403, { error: 'Forbidden: Staff, VIP, or Cipher role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = SelfCipherBodySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: 'Invalid cipher payload.' });
      return true;
    }

    const secretSeed =
      process.env.CIPHER_SECRET_SEED?.trim() ||
      process.env.DISCORD_BOT_TOKEN?.trim() ||
      'fallback-seed';
    try {
      const output =
        parsed.data.action === 'encode'
          ? encodeCipher(parsed.data.text, secretSeed, parsed.data.key)
          : decodeCipher(parsed.data.text, secretSeed, parsed.data.key);
      sendJson(res, 200, { output });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : 'Cipher operation failed.' });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Audit Log Feed (Staff+)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/audit' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }
    const logs = await repo.listAuditLogs(guildId, 30);
    sendJson(res, 200, { logs });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Commands & Permissions (/api/commands, /api/commands/:name, /api/commands/:name/execute)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/commands' && method === 'GET') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const defs = getCommandDefinitions().map((d) => d.toJSON());
    const rulesMap = await repo.getCommandRulesMap(guildId, true);
    const guild = client.guilds.cache.get(guildId);

    const roles = guild
      ? Array.from(guild.roles.cache.values())
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
      : [];

    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText ||
              c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
      : [];

    const commands = defs.map((def) => {
      const rule = rulesMap.get(def.name);
      return {
        name: def.name,
        description: def.description,
        category: inferCommandCategory(def.name),
        options: def.options ?? [],
        rule: {
          enabled: rule?.enabled ?? true,
          allowedRoleIds: rule?.allowedRoleIds ?? [],
          allowedChannelIds: rule?.allowedChannelIds ?? [],
          cooldownSeconds: rule?.cooldownSeconds ?? 0,
        },
      };
    });

    sendJson(res, 200, { commands, roles, channels });
    return true;
  }

  if (pathname === '/api/commands/sync' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    try {
      const result = await syncApplicationCommands({
        applicationId: client.user?.id,
        guildId,
      });

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'SLASH_COMMANDS_SYNCED',
        target: result.scope,
        details: { syncedCount: result.syncedCount, guildId: result.guildId },
      });

      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 502, {
        error: err instanceof Error ? err.message : 'Failed to sync slash commands with Discord.',
      });
    }
    return true;
  }

  const cmdRuleMatch = pathname.match(/^\/api\/commands\/([^/]+)$/);
  if (cmdRuleMatch && method === 'PUT') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const commandName = decodeURIComponent(cmdRuleMatch[1]!);
    const raw = await readJsonBody(req);
    const parsed = CommandRuleBodySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid command rule payload.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const updated = await repo.upsertCommandRule({
      guildId,
      guildName: guild?.name,
      commandName,
      enabled: parsed.data.enabled,
      allowedRoleIds: parsed.data.allowedRoleIds,
      allowedChannelIds: parsed.data.allowedChannelIds,
      cooldownSeconds: parsed.data.cooldownSeconds,
      updatedBy: auth.session.userId,
    });

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'COMMAND_RULE_UPDATED',
      target: commandName,
      details: parsed.data,
    });

    sendJson(res, 200, { rule: updated });
    return true;
  }

  const cmdExecMatch = pathname.match(/^\/api\/commands\/([^/]+)\/execute$/);
  if (cmdExecMatch && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const commandName = decodeURIComponent(cmdExecMatch[1]!);
    const raw = await readJsonBody(req);
    const parsed = ExecuteCommandBodySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: 'Invalid command execution payload.' });
      return true;
    }

    const opts = parsed.data.options ?? {};
    const targetChannelId = parsed.data.channelId;
    let outputMessage = '';

    if (commandName === 'ping') {
      outputMessage = `🏓 Pong! WebSocket Ping: ${Math.round(client.ws.ping)} ms | Uptime: ${Math.floor(process.uptime())}s`;
    } else if (commandName === 'say' || commandName === 'announcement-create') {
      if (!targetChannelId) {
        sendJson(res, 400, { error: 'Target channelId is required for posting messages.' });
        return true;
      }
      const text = String(opts.message ?? opts.content ?? opts.title ?? '').trim();
      if (!text) {
        sendJson(res, 400, { error: 'Message content is required.' });
        return true;
      }
      const channel = (await client.channels.fetch(targetChannelId).catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<{ id: string }> })
        | null;
      if (!channel || typeof channel.send !== 'function') {
        sendJson(res, 400, { error: 'Target channel is not sendable.' });
        return true;
      }
      const sent = await channel.send(
        commandName === 'announcement-create'
          ? {
              embeds: [
                new EmbedBuilder()
                  .setTitle(String(opts.title ?? 'Announcement'))
                  .setDescription(String(opts.body ?? opts.message ?? text))
                  .setColor(0x5865f2)
                  .setTimestamp(),
              ],
            }
          : { content: text },
      );
      outputMessage = `✅ Posted to <#${targetChannelId}> (Message ID: ${sent.id}).`;
    } else if (commandName === 'game') {
      if (!targetChannelId) {
        sendJson(res, 400, { error: 'Target channelId is required to launch a trivia drop.' });
        return true;
      }
      const gamesService = getActiveGamesService() ?? new GamesService();
      const { session, message } = await gamesService.createTriviaSession({
        guildId,
        channelId: targetChannelId,
        hostUserId: auth.session.userId,
      });
      const channel = (await client.channels.fetch(targetChannelId).catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<{ id: string }> })
        | null;
      if (!channel || typeof channel.send !== 'function') {
        sendJson(res, 400, { error: 'Target channel is not sendable.' });
        return true;
      }
      const sent = await channel.send({ embeds: message.embeds, components: message.components });
      await gamesService.attachMessageId(session.id, sent.id);
      outputMessage = `🎮 Rapid Trivia launched in <#${targetChannelId}> (Session: ${session.id}).`;
    } else if (commandName === 'bucks-admin') {
      const targetUserId = String(opts.member ?? opts.userId ?? '').trim();
      const amountNum = Number(opts.amount ?? 0);
      const operation = String(opts.operation ?? 'ADD').toUpperCase() as 'ADD' | 'REMOVE' | 'SET';
      const reason = String(opts.reason ?? 'Web Console adjustment').trim();
      if (!/^\d{17,20}$/.test(targetUserId) || !Number.isFinite(amountNum) || amountNum < 0) {
        sendJson(res, 400, { error: 'Valid target userId and non-negative amount required.' });
        return true;
      }
      const economyRepo = new EconomyRepository(pool);
      const resAdj = await economyRepo.adminAdjust(
        guildId,
        auth.session.userId,
        targetUserId,
        BigInt(Math.floor(amountNum)),
        operation,
        reason,
      );
      outputMessage = `💰 Adjusted <@${targetUserId}> (${operation} B$${amountNum}). New balance: B$${resAdj.resultingBalance}.`;
    } else {
      outputMessage = `✅ Executed administrative trigger for \`/${commandName}\` (options recorded in audit log).`;
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'CONSOLE_COMMAND_EXECUTED',
      target: commandName,
      details: { channelId: targetChannelId ?? null, options: opts },
    });

    sendJson(res, 200, { ok: true, output: outputMessage });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Modules & Channel Bindings (/api/modules)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/modules') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText ||
              c.type === ChannelType.GuildAnnouncement ||
              c.type === ChannelType.GuildVoice,
          )
          .map((c) => ({ id: c.id, name: c.name, type: c.type }))
      : [];

    if (method === 'GET') {
      const settings = await repo.getModuleSettings(guildId);
      sendJson(res, 200, { settings, channels });
      return true;
    }

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = ModuleSettingsBodySchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid module settings.' });
        return true;
      }

      const saved = await repo.upsertModuleSettings(
        guildId,
        parsed.data,
        auth.session.userId,
        guild?.name,
      );

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'MODULE_SETTINGS_UPDATED',
        target: 'guild_module_settings',
        details: parsed.data,
      });

      sendJson(res, 200, { settings: saved });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // Custom Messages & Button Roles (/api/messages, /api/messages/:id/publish)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/messages' && method === 'GET') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const messages = await repo.listCustomMessages(guildId);
    const roles = guild
      ? Array.from(guild.roles.cache.values())
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
      : [];
    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText ||
              c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
      : [];

    sendJson(res, 200, { messages, roles, channels });
    return true;
  }

  if (pathname === '/api/messages' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = CustomMessageBodySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid custom message payload.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const saved = await repo.upsertCustomMessage({
      id: parsed.data.id,
      guildId,
      guildName: guild?.name,
      name: parsed.data.name,
      channelId: parsed.data.channelId ?? null,
      payload: parsed.data.payload,
      createdBy: auth.session.userId,
    });

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: parsed.data.id ? 'CUSTOM_MESSAGE_UPDATED' : 'CUSTOM_MESSAGE_CREATED',
      target: saved.name,
      details: { messageId: saved.id },
    });

    sendJson(res, 200, { message: saved });
    return true;
  }

  const publishMatch = pathname.match(/^\/api\/messages\/([^/]+)\/publish$/);
  if (publishMatch && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const messageId = decodeURIComponent(publishMatch[1]!);
    const raw = (await readJsonBody(req)) as { channelId?: string };
    const customMsg = await repo.getCustomMessageById(guildId, messageId);
    if (!customMsg) {
      sendJson(res, 404, { error: 'Custom message not found.' });
      return true;
    }

    const targetChannelId = raw.channelId ?? customMsg.channelId;
    if (!targetChannelId) {
      sendJson(res, 400, { error: 'Target channelId is required to publish.' });
      return true;
    }

    const channel = (await client.channels.fetch(targetChannelId).catch(() => null)) as
      | (TextBasedChannel & {
          send: (data: unknown) => Promise<{ id: string }>;
          messages: {
            fetch: (id: string) => Promise<{ edit: (data: unknown) => Promise<{ id: string }> }>;
          };
        })
      | null;

    if (!channel || typeof channel.send !== 'function') {
      sendJson(res, 400, { error: 'Target channel is not sendable.' });
      return true;
    }

    const built = buildDiscordMessageFromPayload(customMsg.id, customMsg.payload);
    let discordMessageId = customMsg.discordMessageId;

    if (discordMessageId && customMsg.channelId === targetChannelId) {
      try {
        const existing = await channel.messages.fetch(discordMessageId);
        await existing.edit(built);
      } catch {
        const sent = await channel.send(built);
        discordMessageId = sent.id;
      }
    } else {
      const sent = await channel.send(built);
      discordMessageId = sent.id;
    }

    await repo.markCustomMessagePublished(guildId, customMsg.id, targetChannelId, discordMessageId);
    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'CUSTOM_MESSAGE_PUBLISHED',
      target: customMsg.name,
      details: { channelId: targetChannelId, discordMessageId },
    });

    sendJson(res, 200, { ok: true, channelId: targetChannelId, discordMessageId });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Members Lookup & Quick Actions (/api/members, /api/members/:userId/action)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/members' && method === 'GET') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const q = (parsedUrl.searchParams.get('q') ?? '').trim().toLowerCase();
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 503, { error: 'Guild unavailable.' });
      return true;
    }

    const matched = Array.from(guild.members.cache.values())
      .filter((m) => {
        if (!q) return true;
        return (
          m.user.username.toLowerCase().includes(q) ||
          m.displayName.toLowerCase().includes(q) ||
          m.id === q
        );
      })
      .slice(0, 40);

    const economyRepo = new EconomyRepository(pool);
    const items = await Promise.all(
      matched.map(async (m) => {
        const bal = await economyRepo.getBalance(guildId, m.id).catch(() => null);
        return {
          userId: m.id,
          username: m.user.username,
          displayName: m.displayName,
          bot: m.user.bot,
          roleIds: Array.from(m.roles.cache.keys()).filter((id) => id !== guildId),
          walletBalance: bal ? bal.balance.toString() : '0',
        };
      }),
    );

    const roles = Array.from(guild.roles.cache.values())
      .filter((r) => r.id !== guild.id)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }));

    sendJson(res, 200, { members: items, roles });
    return true;
  }

  const memberActionMatch = pathname.match(/^\/api\/members\/([^/]+)\/action$/);
  if (memberActionMatch && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const targetUserId = decodeURIComponent(memberActionMatch[1]!);
    const raw = await readJsonBody(req);
    const parsed = MemberActionBodySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: 'Invalid member action payload.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 503, { error: 'Guild unavailable.' });
      return true;
    }

    const { action, roleId, amount, operation, reason } = parsed.data;
    if (action === 'add_role' || action === 'remove_role') {
      if (!roleId) {
        sendJson(res, 400, { error: 'roleId is required for role actions.' });
        return true;
      }
      const role = guild.roles.cache.get(roleId);
      const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      if (!role) {
        sendJson(res, 404, { error: 'Role not found.' });
        return true;
      }
      if (botMember && role.position >= botMember.roles.highest.position) {
        sendJson(res, 400, {
          error: `Role "@${role.name}" is positioned at or above the bot's highest role.`,
        });
        return true;
      }
      const member = await guild.members.fetch(targetUserId);
      if (action === 'add_role') {
        await member.roles.add(roleId, `Dashboard action by ${actorTag}`);
      } else {
        await member.roles.remove(roleId, `Dashboard action by ${actorTag}`);
      }
    } else if (action === 'adjust_bucks') {
      if (!amount || !operation) {
        sendJson(res, 400, { error: 'amount and operation are required for Bucks adjustments.' });
        return true;
      }
      const economyRepo = new EconomyRepository(pool);
      await economyRepo.adminAdjust(
        guildId,
        auth.session.userId,
        targetUserId,
        BigInt(amount),
        operation,
        reason?.trim() || `Web Dashboard adjustment by ${actorTag}`,
      );
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: `MEMBER_${action.toUpperCase()}`,
      target: targetUserId,
      details: parsed.data,
    });

    sendJson(res, 200, { ok: true });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Moderation Cases & Auto-Mod Config (/api/moderation/*)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/moderation/cases' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }
    const modRepo = new ModerationRepository(pool);
    const cases = await modRepo.getRecentCases(guildId, 50);
    sendJson(res, 200, { cases });
    return true;
  }

  const pardonMatch = pathname.match(/^\/api\/moderation\/cases\/(\d+)\/pardon$/);
  if (pardonMatch && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }
    const caseNumber = Number.parseInt(pardonMatch[1]!, 10);
    const raw = (await readJsonBody(req)) as { reason?: string };
    const reason = raw.reason?.trim() || 'Pardoned via Web Dashboard';
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 503, { error: 'Guild unavailable.' });
      return true;
    }

    const modRepo = new ModerationRepository(pool);
    const modService = new ModerationService(modRepo);
    const updated = await modService.pardonCase({
      guild,
      caseNumber,
      moderatorId: auth.session.userId,
      reason,
    });
    if (!updated) {
      sendJson(res, 404, { error: `Case #${caseNumber} not found.` });
      return true;
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'MOD_CASE_PARDONED',
      target: `#${caseNumber}`,
      details: { reason },
    });

    sendJson(res, 200, { case: updated });
    return true;
  }

  if (pathname === '/api/moderation/automod') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const modRepo = new ModerationRepository(pool);
    const guild = client.guilds.cache.get(guildId);

    if (method === 'GET') {
      const config = await modRepo.getAutoModConfig(guildId, true);
      const roles = guild
        ? Array.from(guild.roles.cache.values())
            .filter((r) => r.id !== guild.id)
            .sort((a, b) => b.position - a.position)
            .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
        : [];
      const channels = guild
        ? Array.from(guild.channels.cache.values())
            .filter(
              (c) =>
                c.type === ChannelType.GuildText ||
                c.type === ChannelType.GuildAnnouncement,
            )
            .map((c) => ({ id: c.id, name: c.name }))
        : [];

      sendJson(res, 200, { config, roles, channels });
      return true;
    }

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = AutoModConfigUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: parsed.error.errors[0]?.message ?? 'Invalid Auto-Mod config payload.',
        });
        return true;
      }

      const saved = await modRepo.upsertAutoModConfig(
        {
          guildId,
          enabled: parsed.data.enabled,
          modLogChannelId: parsed.data.modLogChannelId ?? null,
          dmOnPunish: parsed.data.dmOnPunish,
          reasonAliases: parsed.data.reasonAliases,
          rules: parsed.data.rules,
          joinGate: parsed.data.joinGate,
          escalationRules: parsed.data.escalationRules ?? DEFAULT_ESCALATION_RULES,
          updatedBy: auth.session.userId,
        },
        guild?.name,
      );

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'AUTOMOD_CONFIG_UPDATED',
        target: 'guild_automod_config',
        details: { enabled: saved.enabled },
      });

      sendJson(res, 200, { config: saved });
      return true;
    }
  }

  if (pathname === '/api/moderation/notes' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const userId = reqUrl.searchParams.get('userId')?.trim() ?? '';
    if (!/^\d{17,20}$/.test(userId)) {
      sendJson(res, 400, { error: 'Valid Discord userId query parameter is required.' });
      return true;
    }

    const modRepo = new ModerationRepository(pool);
    const notes = await modRepo.listNotes(guildId, userId);
    sendJson(res, 200, { notes });
    return true;
  }

  if (pathname === '/api/server-ops/welcome/test' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as { type?: unknown };
    const type = raw?.type === 'goodbye' ? 'goodbye' : raw?.type === 'welcome' ? 'welcome' : null;
    if (!type) {
      sendJson(res, 400, { error: "Body must specify type: 'welcome' | 'goodbye'." });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 404, { error: 'Guild not found in bot cache.' });
      return true;
    }

    const member =
      guild.members.cache.get(auth.session.userId) ??
      (await guild.members.fetch(auth.session.userId).catch(() => null));
    if (!member) {
      sendJson(res, 404, { error: 'Your member profile was not found in this guild.' });
      return true;
    }

    try {
      const welcomeService = new WelcomeService(new ServerOpsRepository(pool));
      const result = await welcomeService.sendTestMessage(guild, member, type);
      sendJson(res, 200, { ok: true, channelId: result.channelId });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to send test message.',
      });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Server Ops: Audit Logging, Welcome/Goodbye & Sticky (/api/server-ops/*)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/server-ops/logging') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }
    const opsRepo = new ServerOpsRepository(pool);
    const guild = client.guilds.cache.get(guildId);

    if (method === 'GET') {
      const config = await opsRepo.getLoggingConfig(guildId, true);
      const channels = guild
        ? Array.from(guild.channels.cache.values())
            .filter(
              (c) =>
                c.type === ChannelType.GuildText ||
                c.type === ChannelType.GuildAnnouncement,
            )
            .map((c) => ({ id: c.id, name: c.name }))
        : [];
      sendJson(res, 200, { config, channels });
      return true;
    }

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = LoggingConfigUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid logging config.' });
        return true;
      }
      const saved = await opsRepo.upsertLoggingConfig(
        {
          guildId,
          enabled: parsed.data.enabled,
          messageLogChannelId: parsed.data.messageLogChannelId ?? null,
          memberLogChannelId: parsed.data.memberLogChannelId ?? null,
          voiceLogChannelId: parsed.data.voiceLogChannelId ?? null,
          serverLogChannelId: parsed.data.serverLogChannelId ?? null,
          ignoredChannelIds: parsed.data.ignoredChannelIds,
          enabledEvents: parsed.data.enabledEvents,
          updatedBy: auth.session.userId,
        },
        guild?.name,
      );
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'SERVER_LOGGING_UPDATED',
        target: 'guild_logging_config',
        details: { enabled: saved.enabled },
      });
      sendJson(res, 200, { config: saved });
      return true;
    }
  }

  if (pathname === '/api/moderation/notes' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const userId = reqUrl.searchParams.get('userId')?.trim() ?? '';
    if (!/^\d{17,20}$/.test(userId)) {
      sendJson(res, 400, { error: 'Valid Discord userId query parameter is required.' });
      return true;
    }

    const modRepo = new ModerationRepository(pool);
    const notes = await modRepo.listNotes(guildId, userId);
    sendJson(res, 200, { notes });
    return true;
  }

  if (pathname === '/api/server-ops/welcome/test' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as { type?: unknown };
    const type = raw?.type === 'goodbye' ? 'goodbye' : raw?.type === 'welcome' ? 'welcome' : null;
    if (!type) {
      sendJson(res, 400, { error: "Body must specify type: 'welcome' | 'goodbye'." });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 404, { error: 'Guild not found in bot cache.' });
      return true;
    }

    const member =
      guild.members.cache.get(auth.session.userId) ??
      (await guild.members.fetch(auth.session.userId).catch(() => null));
    if (!member) {
      sendJson(res, 404, { error: 'Your member profile was not found in this guild.' });
      return true;
    }

    try {
      const welcomeService = new WelcomeService(new ServerOpsRepository(pool));
      const result = await welcomeService.sendTestMessage(guild, member, type);
      sendJson(res, 200, { ok: true, channelId: result.channelId });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to send test message.',
      });
    }
    return true;
  }

  if (pathname === '/api/server-ops/welcome') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }
    const opsRepo = new ServerOpsRepository(pool);
    const guild = client.guilds.cache.get(guildId);

    if (method === 'GET') {
      const config = await opsRepo.getWelcomeConfig(guildId, true);
      const channels = guild
        ? Array.from(guild.channels.cache.values())
            .filter(
              (c) =>
                c.type === ChannelType.GuildText ||
                c.type === ChannelType.GuildAnnouncement,
            )
            .map((c) => ({ id: c.id, name: c.name }))
        : [];
      sendJson(res, 200, { config, channels });
      return true;
    }

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = WelcomeConfigUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid welcome config.' });
        return true;
      }
      const saved = await opsRepo.upsertWelcomeConfig(
        {
          guildId,
          welcomeEnabled: parsed.data.welcomeEnabled,
          welcomeChannelId: parsed.data.welcomeChannelId ?? null,
          welcomeMessage: parsed.data.welcomeMessage,
          welcomeEmbed: parsed.data.welcomeEmbed,
          goodbyeEnabled: parsed.data.goodbyeEnabled,
          goodbyeChannelId: parsed.data.goodbyeChannelId ?? null,
          goodbyeMessage: parsed.data.goodbyeMessage,
          goodbyeEmbed: parsed.data.goodbyeEmbed,
          updatedBy: auth.session.userId,
        },
        guild?.name,
      );
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'WELCOME_CONFIG_UPDATED',
        target: 'guild_welcome_config',
        details: {
          welcomeEnabled: saved.welcomeEnabled,
          goodbyeEnabled: saved.goodbyeEnabled,
        },
      });
      sendJson(res, 200, { config: saved });
      return true;
    }
  }

  if (pathname === '/api/moderation/notes' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const userId = reqUrl.searchParams.get('userId')?.trim() ?? '';
    if (!/^\d{17,20}$/.test(userId)) {
      sendJson(res, 400, { error: 'Valid Discord userId query parameter is required.' });
      return true;
    }

    const modRepo = new ModerationRepository(pool);
    const notes = await modRepo.listNotes(guildId, userId);
    sendJson(res, 200, { notes });
    return true;
  }

  if (pathname === '/api/server-ops/welcome/test' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as { type?: unknown };
    const type = raw?.type === 'goodbye' ? 'goodbye' : raw?.type === 'welcome' ? 'welcome' : null;
    if (!type) {
      sendJson(res, 400, { error: "Body must specify type: 'welcome' | 'goodbye'." });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 404, { error: 'Guild not found in bot cache.' });
      return true;
    }

    const member =
      guild.members.cache.get(auth.session.userId) ??
      (await guild.members.fetch(auth.session.userId).catch(() => null));
    if (!member) {
      sendJson(res, 404, { error: 'Your member profile was not found in this guild.' });
      return true;
    }

    try {
      const welcomeService = new WelcomeService(new ServerOpsRepository(pool));
      const result = await welcomeService.sendTestMessage(guild, member, type);
      sendJson(res, 200, { ok: true, channelId: result.channelId });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to send test message.',
      });
    }
    return true;
  }

  if (pathname === '/api/server-ops/sticky' && method === 'GET') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }
    const opsRepo = new ServerOpsRepository(pool);
    const guild = client.guilds.cache.get(guildId);
    const stickies = await opsRepo.listStickyMessages(guildId);
    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText ||
              c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
      : [];
    sendJson(res, 200, { stickies, channels });
    return true;
  }

  const stickyMatch = pathname.match(/^\/api\/server-ops\/sticky\/(\d{17,20})$/);
  if (stickyMatch) {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }
    const channelId = stickyMatch[1]!;
    const opsRepo = new ServerOpsRepository(pool);
    const guild = client.guilds.cache.get(guildId);

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = StickyMessageUpsertSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, { error: parsed.error.errors[0]?.message ?? 'Invalid sticky payload.' });
        return true;
      }
      const saved = await opsRepo.upsertStickyMessage({
        guildId,
        guildName: guild?.name,
        channelId,
        enabled: parsed.data.enabled,
        title: parsed.data.title ?? null,
        content: parsed.data.content,
        embedColor: parsed.data.embedColor,
        messageInterval: parsed.data.messageInterval,
        cooldownSeconds: parsed.data.cooldownSeconds,
        createdBy: auth.session.userId,
      });

      if (guild && saved.enabled) {
        const ch = await guild.channels.fetch(channelId).catch(() => null);
        if (ch && 'send' in ch) {
          await new StickyService(opsRepo).repostSticky(
            ch as unknown as TextBasedChannel,
            saved,
          );
        }
      }

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'STICKY_UPSERTED',
        target: channelId,
        details: { interval: saved.messageInterval },
      });
      sendJson(res, 200, { sticky: saved });
      return true;
    }

    if (method === 'DELETE') {
      const deleted = await opsRepo.deleteStickyMessage(guildId, channelId);
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'STICKY_DELETED',
        target: channelId,
      });
      sendJson(res, 200, { ok: deleted });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // Temp Voice System (/api/temp-voice/*)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/temp-voice' && method === 'GET') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const tvRepo = new TempVoiceRepository(pool);
    const [hubs, activeRows] = await Promise.all([
      tvRepo.listHubs(guildId, true),
      tvRepo.listActiveChannels(guildId),
    ]);

    const activeRooms = activeRows.map((room) => {
      const vc = guild?.channels.cache.get(room.channelId);
      const voiceMembers = vc && vc.isVoiceBased() ? vc.members.filter((m) => !m.user.bot).size : 0;
      const ownerMember = guild?.members.cache.get(room.ownerId);
      return {
        channelId: room.channelId,
        channelName: vc?.name ?? `Deleted Room (${room.channelId.slice(-4)})`,
        hubId: room.hubId,
        ownerId: room.ownerId,
        ownerTag: ownerMember?.user.tag ?? ownerMember?.displayName ?? room.ownerId,
        memberCount: voiceMembers,
        isLocked: room.isLocked,
        isHidden: room.isHidden,
        createdAt: room.createdAt.toISOString(),
      };
    });

    const voiceChannels = guild
      ? Array.from(guild.channels.cache.values())
          .filter((c) => c.type === ChannelType.GuildVoice)
          .map((c) => ({ id: c.id, name: c.name, parentId: c.parentId ?? null }))
      : [];

    const categories = guild
      ? Array.from(guild.channels.cache.values())
          .filter((c) => c.type === ChannelType.GuildCategory)
          .map((c) => ({ id: c.id, name: c.name }))
      : [];

    const textChannels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
      : [];

    sendJson(res, 200, {
      hubs,
      activeRooms,
      voiceChannels,
      categories,
      textChannels,
    });
    return true;
  }

  if (pathname === '/api/temp-voice/hubs' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = TempVoiceHubCreateSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid Temp Voice hub payload.',
      });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const tvRepo = new TempVoiceRepository(pool);
    if (guild?.name) {
      await tvRepo.ensureGuildRow(guildId, guild.name);
    }
    const hub = await tvRepo.createHub({
      guildId,
      triggerChannelId: parsed.data.triggerChannelId,
      categoryId: parsed.data.categoryId,
      nameTemplate: parsed.data.nameTemplate,
      defaultUserLimit: parsed.data.defaultUserLimit,
      defaultBitrate: parsed.data.defaultBitrate,
      defaultLocked: parsed.data.defaultLocked,
      enabled: parsed.data.enabled,
      createdBy: auth.session.userId,
    });

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'TEMP_VOICE_HUB_CREATED',
      target: hub.triggerChannelId,
      details: { hubId: hub.id, categoryId: hub.categoryId },
    });

    sendJson(res, 201, { hub });
    return true;
  }

  if (pathname.startsWith('/api/temp-voice/hubs/')) {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const hubId = decodeURIComponent(pathname.slice('/api/temp-voice/hubs/'.length));
    const tvRepo = new TempVoiceRepository(pool);

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = TempVoiceHubUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: parsed.error.errors[0]?.message ?? 'Invalid Temp Voice hub update.',
        });
        return true;
      }

      const updated = await tvRepo.updateHub(guildId, hubId, parsed.data);
      if (!updated) {
        sendJson(res, 404, { error: 'Temp Voice hub not found.' });
        return true;
      }

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'TEMP_VOICE_HUB_UPDATED',
        target: hubId,
        details: { enabled: updated.enabled },
      });

      sendJson(res, 200, { hub: updated });
      return true;
    }

    if (method === 'DELETE') {
      const deleted = await tvRepo.deleteHub(guildId, hubId);
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'TEMP_VOICE_HUB_DELETED',
        target: hubId,
      });
      sendJson(res, 200, { ok: deleted });
      return true;
    }
  }

  if (pathname === '/api/temp-voice/interface/publish' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as { channelId?: unknown };
    const channelId = typeof raw?.channelId === 'string' ? raw.channelId.trim() : '';
    if (!/^\d{17,20}$/.test(channelId)) {
      sendJson(res, 400, { error: 'Valid target text channelId is required.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (!channel || !channel.isTextBased()) {
      sendJson(res, 404, { error: 'Target text channel not found in guild.' });
      return true;
    }

    const tvService = new TempVoiceService(new TempVoiceRepository(pool));
    const messageId = await tvService.publishMasterInterface(channel as TextBasedChannel);
    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'TEMP_VOICE_INTERFACE_PUBLISHED',
      target: channelId,
      details: { messageId },
    });

    sendJson(res, 200, { ok: true, messageId });
    return true;
  }

  if (pathname.startsWith('/api/temp-voice/active/') && method === 'DELETE') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const channelId = decodeURIComponent(pathname.slice('/api/temp-voice/active/'.length));
    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (channel && channel.isVoiceBased()) {
      try {
        await channel.delete(`Force-closed from Dashboard by ${actorTag}`);
      } catch {
        // Ignore if already deleted
      }
    }

    const tvRepo = new TempVoiceRepository(pool);
    await tvRepo.deleteActiveChannel(channelId);
    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'TEMP_VOICE_ROOM_CLOSED',
      target: channelId,
    });

    sendJson(res, 200, { ok: true });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Support Ticket System (/api/tickets/*)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/tickets/panels') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const ticketRepo = new TicketRepository(pool);
    const guild = client.guilds.cache.get(guildId);

    if (method === 'GET') {
      const panels = await ticketRepo.listPanels(guildId);
      const categories = guild
        ? Array.from(guild.channels.cache.values())
            .filter((c) => c.type === ChannelType.GuildCategory)
            .map((c) => ({ id: c.id, name: c.name }))
        : [];
      const textChannels = guild
        ? Array.from(guild.channels.cache.values())
            .filter(
              (c) =>
                c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
            )
            .map((c) => ({ id: c.id, name: c.name }))
        : [];
      const roles = guild
        ? Array.from(guild.roles.cache.values())
            .filter((r) => r.id !== guild.id)
            .sort((a, b) => b.position - a.position)
            .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
        : [];

      sendJson(res, 200, { panels, categories, textChannels, roles });
      return true;
    }

    if (method === 'POST') {
      const raw = await readJsonBody(req);
      const parsed = TicketPanelUpsertSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: parsed.error.errors[0]?.message ?? 'Invalid ticket panel payload.',
        });
        return true;
      }

      if (guild?.name) {
        await ticketRepo.ensureGuildRow(guildId, guild.name);
      }

      const panel = await ticketRepo.createPanel({
        guildId,
        name: parsed.data.name,
        displayMode: parsed.data.displayMode,
        title: parsed.data.title,
        description: parsed.data.description,
        embedColor: parsed.data.embedColor,
        transcriptChannelId: parsed.data.transcriptChannelId ?? null,
        maxOpenPerUser: parsed.data.maxOpenPerUser,
        categories: parsed.data.categories,
        enabled: parsed.data.enabled,
        createdBy: auth.session.userId,
      });

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'TICKET_PANEL_CREATED',
        target: panel.name,
        details: { panelId: panel.id },
      });

      sendJson(res, 201, { panel });
      return true;
    }
  }

  if (pathname.startsWith('/api/tickets/panels/') && pathname.endsWith('/publish') && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const panelId = decodeURIComponent(
      pathname.slice('/api/tickets/panels/'.length, -'/publish'.length),
    );
    const raw = (await readJsonBody(req)) as { channelId?: unknown };
    const channelId = typeof raw?.channelId === 'string' ? raw.channelId.trim() : '';
    if (!/^\d{17,20}$/.test(channelId)) {
      sendJson(res, 400, { error: 'Valid target channelId is required.' });
      return true;
    }

    const ticketRepo = new TicketRepository(pool);
    const panel = await ticketRepo.getPanelById(guildId, panelId);
    if (!panel) {
      sendJson(res, 404, { error: 'Ticket panel not found.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (!channel || !channel.isTextBased()) {
      sendJson(res, 404, { error: 'Target text channel not found in guild.' });
      return true;
    }

    const ticketService = new TicketService(ticketRepo);
    const published = await ticketService.publishPanel(panel, channel as TextBasedChannel & { id: string });

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'TICKET_PANEL_PUBLISHED',
      target: panel.name,
      details: { panelId: panel.id, channelId },
    });

    sendJson(res, 200, { panel: published });
    return true;
  }

  if (pathname.startsWith('/api/tickets/panels/')) {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const panelId = decodeURIComponent(pathname.slice('/api/tickets/panels/'.length));
    const ticketRepo = new TicketRepository(pool);

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = TicketPanelUpsertSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: parsed.error.errors[0]?.message ?? 'Invalid ticket panel payload.',
        });
        return true;
      }

      const updated = await ticketRepo.updatePanel(guildId, panelId, {
        name: parsed.data.name,
        displayMode: parsed.data.displayMode,
        title: parsed.data.title,
        description: parsed.data.description,
        embedColor: parsed.data.embedColor,
        transcriptChannelId: parsed.data.transcriptChannelId ?? null,
        maxOpenPerUser: parsed.data.maxOpenPerUser,
        categories: parsed.data.categories,
        enabled: parsed.data.enabled,
      });

      if (!updated) {
        sendJson(res, 404, { error: 'Ticket panel not found.' });
        return true;
      }

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'TICKET_PANEL_UPDATED',
        target: updated.name,
        details: { panelId: updated.id },
      });

      sendJson(res, 200, { panel: updated });
      return true;
    }

    if (method === 'DELETE') {
      const deleted = await ticketRepo.deletePanel(guildId, panelId);
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'TICKET_PANEL_DELETED',
        target: panelId,
      });
      sendJson(res, 200, { ok: deleted });
      return true;
    }
  }

  if (pathname === '/api/tickets' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const rawStatus = reqUrl.searchParams.get('status');
    const statusFilter: TicketStatus | undefined =
      rawStatus === 'OPEN' || rawStatus === 'CLAIMED' || rawStatus === 'CLOSED'
        ? rawStatus
        : undefined;

    const ticketRepo = new TicketRepository(pool);
    const tickets = await ticketRepo.listTickets(guildId, statusFilter);
    const guild = client.guilds.cache.get(guildId);

    const enriched = tickets.map((t) => {
      const opener = guild?.members.cache.get(t.openerId);
      const claimer = t.claimedBy ? guild?.members.cache.get(t.claimedBy) : null;
      return {
        id: t.id,
        ticketNumber: t.ticketNumber,
        panelId: t.panelId,
        categoryKey: t.categoryKey,
        categoryLabel: t.categoryLabel,
        channelId: t.channelId,
        openerId: t.openerId,
        openerTag: opener?.user.tag ?? opener?.displayName ?? t.openerId,
        claimedBy: t.claimedBy,
        claimedByTag: claimer?.user.tag ?? claimer?.displayName ?? t.claimedBy,
        status: t.status,
        subject: t.subject,
        hasTranscript: Boolean(t.transcriptMarkdown),
        closedBy: t.closedBy,
        closeReason: t.closeReason,
        createdAt: t.createdAt.toISOString(),
        closedAt: t.closedAt ? t.closedAt.toISOString() : null,
      };
    });

    sendJson(res, 200, { tickets: enriched });
    return true;
  }

  if (pathname.startsWith('/api/tickets/') && pathname.endsWith('/transcript') && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const ticketId = decodeURIComponent(
      pathname.slice('/api/tickets/'.length, -'/transcript'.length),
    );
    const ticketRepo = new TicketRepository(pool);
    const ticket = await ticketRepo.getTicketById(guildId, ticketId);
    if (!ticket) {
      sendJson(res, 404, { error: 'Ticket not found.' });
      return true;
    }

    sendJson(res, 200, {
      ticket: {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        categoryLabel: ticket.categoryLabel,
        status: ticket.status,
        openerId: ticket.openerId,
        subject: ticket.subject,
        closeReason: ticket.closeReason,
        createdAt: ticket.createdAt.toISOString(),
        closedAt: ticket.closedAt ? ticket.closedAt.toISOString() : null,
      },
      transcriptMarkdown: ticket.transcriptMarkdown ?? '_No transcript recorded for this ticket yet._',
    });
    return true;
  }

  if (pathname.startsWith('/api/tickets/') && pathname.endsWith('/close') && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const ticketId = decodeURIComponent(pathname.slice('/api/tickets/'.length, -'/close'.length));
    const raw = (await readJsonBody(req)) as { reason?: unknown };
    const closeReason =
      typeof raw?.reason === 'string' && raw.reason.trim() ? raw.reason.trim().slice(0, 500) : null;

    const ticketRepo = new TicketRepository(pool);
    const ticket = await ticketRepo.getTicketById(guildId, ticketId);
    if (!ticket) {
      sendJson(res, 404, { error: 'Ticket not found.' });
      return true;
    }
    if (ticket.status === 'CLOSED') {
      sendJson(res, 400, { error: 'Ticket is already closed.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId) ?? null;
    const ticketService = new TicketService(ticketRepo);
    const closed = await ticketService.closeTicketAndGenerateTranscript({
      guild,
      ticket,
      closedById: auth.session.userId,
      closeReason,
      immediateDelete: true,
    });

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'TICKET_CLOSED_REMOTE',
      target: `#${String(closed.ticketNumber).padStart(4, '0')}`,
      details: { ticketId: closed.id, reason: closeReason },
    });

    sendJson(res, 200, { ok: true, ticket: closed });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Music System (/api/music*)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/music') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const musicRepo = new MusicRepository(pool);
    const guild = client.guilds.cache.get(guildId);

    if (method === 'GET') {
      const config = await musicRepo.getMusicConfig(guildId, true);
      const poolStatus = getActiveMusicService()?.getPoolStatus(guildId) ?? {
        lavalinkConfigured: false,
        workers: [],
        activePlayers: [],
      };
      const channels = guild
        ? Array.from(guild.channels.cache.values())
            .filter(
              (c) =>
                c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
            )
            .map((c) => ({ id: c.id, name: c.name }))
        : [];
      const roles = guild
        ? Array.from(guild.roles.cache.values())
            .filter((r) => r.id !== guild.id)
            .sort((a, b) => b.position - a.position)
            .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
        : [];

      sendJson(res, 200, {
        config,
        ...poolStatus,
        channels,
        roles,
      });
      return true;
    }

    if (method === 'PUT') {
      const raw = await readJsonBody(req);
      const parsed = GuildMusicConfigUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: parsed.error.errors[0]?.message ?? 'Invalid music configuration.',
        });
        return true;
      }

      const saved = await musicRepo.upsertMusicConfig(
        {
          guildId,
          enabled: parsed.data.enabled,
          requestChannelId: parsed.data.requestChannelId ?? null,
          djRoleId: parsed.data.djRoleId ?? null,
          defaultVolume: parsed.data.defaultVolume,
          maxQueueSize: parsed.data.maxQueueSize,
          idleDisconnectSeconds: parsed.data.idleDisconnectSeconds,
          deleteUserMessages: parsed.data.deleteUserMessages,
          updatedBy: auth.session.userId,
        },
        guild?.name,
      );

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'MUSIC_CONFIG_UPDATED',
        target: 'guild_music_config',
        details: {
          enabled: saved.enabled,
          requestChannelId: saved.requestChannelId,
        },
      });

      sendJson(res, 200, { config: saved });
      return true;
    }
  }

  if (pathname === '/api/moderation/notes' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const userId = reqUrl.searchParams.get('userId')?.trim() ?? '';
    if (!/^\d{17,20}$/.test(userId)) {
      sendJson(res, 400, { error: 'Valid Discord userId query parameter is required.' });
      return true;
    }

    const modRepo = new ModerationRepository(pool);
    const notes = await modRepo.listNotes(guildId, userId);
    sendJson(res, 200, { notes });
    return true;
  }

  if (pathname.startsWith('/api/music/players/') && pathname.endsWith('/stop') && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const vcId = decodeURIComponent(
      pathname.slice('/api/music/players/'.length, -'/stop'.length),
    );
    const musicService = getActiveMusicService();
    if (musicService) {
      await musicService.stopAndReleaseVoiceChannel(guildId, vcId);
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'MUSIC_PLAYER_STOPPED',
      target: vcId,
    });

    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === '/api/music/reconnect' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const musicService = getActiveMusicService();
    if (!musicService) {
      sendJson(res, 503, { error: 'Music Service is not initialized.' });
      return true;
    }

    const result = await musicService.reconnectLavalinkNodes();
    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'MUSIC_NODES_RECONNECTED',
      target: 'lavalink',
      details: result,
    });

    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Unified Reaction Roles API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/reaction-roles' && method === 'GET') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const rrRepo = new ReactionRoleRepository(pool);
    const panels = await rrRepo.listPanels(guildId);
    sendJson(res, 200, { panels });
    return true;
  }

  if (pathname === '/api/reaction-roles' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = ReactionRolePanelUpsertSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid reaction-role panel payload.',
      });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (guild) {
      const botMember =
        guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      for (const mapping of parsed.data.mappings) {
        const role =
          guild.roles.cache.get(mapping.roleId) ??
          (await guild.roles.fetch(mapping.roleId).catch(() => null));
        if (!role) {
          sendJson(res, 400, {
            error: `Role ${mapping.roleId} was not found in this server.`,
          });
          return true;
        }
        try {
          assertSafeSelfRole(role, botMember);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : 'Role failed safety validation.',
          });
          return true;
        }
      }
    }

    const rrRepo = new ReactionRoleRepository(pool);
    const panel = await rrRepo.upsertPanel({
      guildId,
      guildName: guild?.name,
      channelId: parsed.data.channelId,
      messageId: parsed.data.messageId,
      name: parsed.data.name,
      inputType: parsed.data.inputType,
      mode: parsed.data.mode,
      mappings: parsed.data.mappings,
      createdBy: auth.session.userId,
    });

    if (guild && panel.inputType === 'reactions') {
      const ch = await guild.channels.fetch(panel.channelId).catch(() => null);
      if (ch && 'messages' in ch) {
        const msg = await (ch as unknown as TextBasedChannel).messages
          .fetch(panel.messageId)
          .catch(() => null);
        if (msg) {
          for (const m of panel.mappings) {
            await msg.react(m.emoji).catch(() => {});
          }
        }
      }
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'REACTION_ROLE_PANEL_SAVED',
      target: panel.messageId,
      details: { name: panel.name, mode: panel.mode, count: panel.mappings.length },
    });

    sendJson(res, 200, { panel });
    return true;
  }

  const rrDeleteMatch = pathname.match(/^\/api\/reaction-roles\/(\d{17,20})$/);
  if (rrDeleteMatch && method === 'DELETE') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const messageId = rrDeleteMatch[1]!;
    const rrRepo = new ReactionRoleRepository(pool);
    const deleted = await rrRepo.deletePanelByMessageId(guildId, messageId);

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'REACTION_ROLE_PANEL_DELETED',
      target: messageId,
      details: { deleted },
    });

    sendJson(res, 200, { ok: deleted });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Appeal-Based Proxy System API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/proxy' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const proxyRepo = new ProxyRepository(pool);
    const [config, requests, appeals, stats, channels] = await Promise.all([
      proxyRepo.getConfig(guildId),
      proxyRepo.listRequests(guildId, 50),
      proxyRepo.listAppeals(guildId, 50),
      proxyRepo.listStats(guildId, 50),
      Promise.resolve(
        (() => {
          const g = client.guilds.cache.get(guildId);
          return g
            ? Array.from(g.channels.cache.values())
                .filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
                .map((c) => ({ id: c.id, name: c.name }))
                .sort((a, b) => a.name.localeCompare(b.name))
            : [];
        })(),
      ),
    ]);

    sendJson(res, 200, { config, requests, appeals, stats, channels });
    return true;
  }

  if (pathname === '/api/proxy/config' && method === 'PUT') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = ProxyConfigUpdateSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid proxy config payload.',
      });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const proxyRepo = new ProxyRepository(pool);
    const config = await proxyRepo.upsertConfig(
      { guildId, ...parsed.data },
      guild?.name,
    );

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'PROXY_CONFIG_UPDATED',
      target: 'proxy_guild_config',
      details: parsed.data,
    });

    sendJson(res, 200, { config });
    return true;
  }

  const proxyAppealReviewMatch = pathname.match(/^\/api\/proxy\/appeals\/(\d+)\/review$/);
  if (proxyAppealReviewMatch && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const appealId = Number.parseInt(proxyAppealReviewMatch[1]!, 10);
    const raw = await readJsonBody(req);
    const parsed = ProxyAppealReviewSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid appeal review payload.',
      });
      return true;
    }

    try {
      const proxyService = new ProxyService(new ProxyRepository(pool));
      const { appeal } = await proxyService.reviewAppeal({
        guildId,
        appealId,
        decision: parsed.data.decision,
        reviewerId: auth.session.userId,
        reviewNote: parsed.data.reviewNote ?? null,
      });

      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: `PROXY_APPEAL_${parsed.data.decision.toUpperCase()}`,
        target: String(appealId),
        details: { requestId: appeal.requestId, appellantId: appeal.appellantId },
      });

      sendJson(res, 200, { appeal });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to review appeal.',
      });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Video Learning Modules API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/learning/modules' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const learningRepo = new LearningRepository(pool);
    const guild = client.guilds.cache.get(guildId);
    const modules = await learningRepo.listModulesWithStats(guildId);

    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];

    const roles = guild
      ? Array.from(guild.roles.cache.values())
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
      : [];

    sendJson(res, 200, { modules, channels, roles });
    return true;
  }

  if (pathname === '/api/learning/modules' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = LearningModuleCreateSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid learning module payload.',
      });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const learningRepo = new LearningRepository(pool);
    const learningService = new LearningService(learningRepo);

    const mod = await learningService.publishModule({
      guildId,
      guildName: guild?.name,
      channelId: parsed.data.channelId,
      title: parsed.data.title,
      description: parsed.data.description,
      videoUrl: parsed.data.videoUrl,
      thumbnailUrl: parsed.data.thumbnailUrl ?? null,
      trackTag: parsed.data.trackTag,
      requirementType: parsed.data.requirementType,
      targetRoleId: parsed.data.targetRoleId ?? null,
      xpReward: parsed.data.xpReward,
      bucksReward: parsed.data.bucksReward,
      timeLimitSeconds: parsed.data.timeLimitSeconds,
      questions: parsed.data.questions,
      createdBy: auth.session.userId,
    });

    if (guild) {
      const ch = await guild.channels.fetch(mod.channelId).catch(() => null);
      if (ch && 'send' in ch) {
        await learningService
          .postModuleToChannel(ch as unknown as TextBasedChannel, mod)
          .catch(() => {});
      }
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'LEARNING_MODULE_PUBLISHED',
      target: String(mod.id),
      details: { title: mod.title, trackTag: mod.trackTag },
    });

    sendJson(res, 200, { module: mod });
    return true;
  }

  const learningDeleteMatch = pathname.match(/^\/api\/learning\/modules\/(\d+)$/);
  if (learningDeleteMatch && method === 'DELETE') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const moduleId = Number.parseInt(learningDeleteMatch[1]!, 10);
    const learningRepo = new LearningRepository(pool);
    const deleted = await learningRepo.deleteModule(guildId, moduleId);

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'LEARNING_MODULE_DELETED',
      target: String(moduleId),
      details: { deleted },
    });

    sendJson(res, 200, { ok: deleted });
    return true;
  }

  if (pathname === '/api/learning/reset-attempt' && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as { moduleId?: number; userId?: string };
    const moduleId = Number(raw?.moduleId);
    const userId = String(raw?.userId ?? '').trim();
    if (!Number.isFinite(moduleId) || moduleId <= 0 || !/^\d{17,20}$/.test(userId)) {
      sendJson(res, 400, { error: 'Valid moduleId and Discord userId are required.' });
      return true;
    }

    const learningRepo = new LearningRepository(pool);
    const reset = await learningRepo.resetAttempt(guildId, moduleId, userId);

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'LEARNING_ATTEMPT_RESET',
      target: `${moduleId}:${userId}`,
      details: { reset },
    });

    sendJson(res, 200, { ok: reset });
    return true;
  }

  // ---------------------------------------------------------------------------
  // GitHub & LinkedIn Directory API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/socials' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const socialsRepo = new SocialsRepository(pool);
    const guild = client.guilds.cache.get(guildId);
    const [profiles, panelConfig] = await Promise.all([
      socialsRepo.listProfiles(guildId),
      socialsRepo.getPanelConfig(guildId),
    ]);

    const roles = guild
      ? Array.from(guild.roles.cache.values())
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
      : [];

    sendJson(res, 200, { profiles, panelConfig, roles });
    return true;
  }

  if (pathname === '/api/socials/config' && method === 'PUT') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as {
      targetRoleId?: string | null;
      announceNewLinks?: boolean;
      stickyBottom?: boolean;
    };
    const targetRoleId =
      raw?.targetRoleId && /^\d{17,20}$/.test(raw.targetRoleId) ? raw.targetRoleId : null;
    const announceNewLinks = raw?.announceNewLinks !== false;
    const stickyBottom = raw?.stickyBottom !== false;

    const guild = client.guilds.cache.get(guildId);
    const socialsRepo = new SocialsRepository(pool);
    try {
      const panelConfig = await socialsRepo.upsertPanelConfig(
        { guildId, targetRoleId, announceNewLinks, stickyBottom },
        guild?.name,
      );
      if (guild) {
        await new SocialsService(socialsRepo).refreshLivePanels(guild).catch(() => {});
      }
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'SOCIAL_DIRECTORY_CONFIG_UPDATED',
        target: 'guild_social_directory_panels',
        details: { targetRoleId, announceNewLinks, stickyBottom },
      });
      sendJson(res, 200, { panelConfig });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to update socials config.',
      });
    }
    return true;
  }

  const socialsDeleteMatch = pathname.match(/^\/api\/socials\/(\d{17,20})$/);
  if (socialsDeleteMatch && method === 'DELETE') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const userId = socialsDeleteMatch[1]!;
    const socialsRepo = new SocialsRepository(pool);
    const removed = await socialsRepo.removePlatform(guildId, userId, 'both');

    const guild = client.guilds.cache.get(guildId);
    if (guild && removed) {
      await new SocialsService(socialsRepo).refreshLivePanels(guild).catch(() => {});
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'SOCIAL_PROFILE_REMOVED',
      target: userId,
      details: { removed },
    });

    sendJson(res, 200, { ok: removed });
    return true;
  }

  if (pathname === '/api/socials/refresh' && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 404, { error: 'Guild not found in bot cache.' });
      return true;
    }

    const service = new SocialsService(new SocialsRepository(pool));
    const enrichedCount = await service.enrichAllProfiles(guildId).catch(() => 0);
    const resRefresh = await service.refreshLivePanels(guild);
    sendJson(res, 200, { ok: resRefresh.refreshed, enrichedCount });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Project Showcase & Builder Bounty API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/projects' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const projectsRepo = new ProjectsRepository(pool);
    const guild = client.guilds.cache.get(guildId);
    const [config, projects] = await Promise.all([
      projectsRepo.getConfig(guildId),
      projectsRepo.listProjects(guildId, 50),
    ]);

    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];

    sendJson(res, 200, { config, projects, channels });
    return true;
  }

  if (pathname === '/api/projects/config' && method === 'PUT') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = ProjectShowcaseConfigUpdateSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid project showcase config payload.',
      });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const projectsRepo = new ProjectsRepository(pool);
    try {
      const config = await projectsRepo.upsertConfig(
        { guildId, ...parsed.data },
        guild?.name,
      );
      if (guild && config.stickyLauncher) {
        await new ProjectsService(projectsRepo)
          .repostStickyLauncherAtBottom(guild)
          .catch(() => {});
      }
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'PROJECT_SHOWCASE_CONFIG_UPDATED',
        target: 'guild_project_showcase_config',
        details: parsed.data,
      });
      sendJson(res, 200, { config });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to save showcase config.',
      });
    }
    return true;
  }

  const projectApproveMatch = pathname.match(/^\/api\/projects\/(\d+)\/approve$/);
  if (projectApproveMatch && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const projectId = Number.parseInt(projectApproveMatch[1]!, 10);
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 404, { error: 'Guild not found in bot cache.' });
      return true;
    }

    try {
      const { project, bountyGranted } = await new ProjectsService(
        new ProjectsRepository(pool),
      ).approveProject(guild, projectId);
      await repo.recordAuditLog({
        guildId,
        actorId: auth.session.userId,
        actorTag,
        action: 'PROJECT_SHOWCASE_APPROVED',
        target: String(projectId),
        details: { bountyGranted },
      });
      sendJson(res, 200, { project, bountyGranted });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to approve project.',
      });
    }
    return true;
  }

  const projectDeleteMatch = pathname.match(/^\/api\/projects\/(\d+)$/);
  if (projectDeleteMatch && method === 'DELETE') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const projectId = Number.parseInt(projectDeleteMatch[1]!, 10);
    const projectsRepo = new ProjectsRepository(pool);
    const deleted = await projectsRepo.deleteProject(guildId, projectId);
    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'PROJECT_SHOWCASE_DELETED',
      target: String(projectId),
      details: { deleted },
    });
    sendJson(res, 200, { ok: deleted });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Unified XP & Level Progression API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/levels' && method === 'GET') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const levelsRepo = new LevelsRepository(pool);
    const guild = client.guilds.cache.get(guildId);
    const [config, leaderboardData, roleRewards] = await Promise.all([
      levelsRepo.getConfig(guildId),
      levelsRepo.listLeaderboard(guildId, 1, 25),
      levelsRepo.listRoleRewards(guildId),
    ]);

    const channels = guild
      ? Array.from(guild.channels.cache.values())
          .filter(
            (c) =>
              c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
          )
          .map((c) => ({ id: c.id, name: c.name }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];

    const roles = guild
      ? Array.from(guild.roles.cache.values())
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, colorHex: r.hexColor }))
      : [];

    sendJson(res, 200, {
      config,
      leaderboard: leaderboardData.entries,
      totalMembers: leaderboardData.totalMembers,
      roleRewards,
      channels,
      roles,
    });
    return true;
  }

  if (pathname === '/api/levels/config' && method === 'PUT') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = await readJsonBody(req);
    const parsed = GuildXpConfigUpdateSchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, {
        error: parsed.error.errors[0]?.message ?? 'Invalid XP config payload.',
      });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    const levelsRepo = new LevelsRepository(pool);
    const config = await levelsRepo.upsertConfig(
      { guildId, ...parsed.data },
      guild?.name,
    );

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: 'XP_CONFIG_UPDATED',
      target: 'guild_xp_config',
      details: parsed.data,
    });

    sendJson(res, 200, { config });
    return true;
  }

  if (pathname === '/api/levels/role-rewards' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as {
      level?: number;
      roleId?: string;
      label?: string;
    };
    const level = Number(raw?.level);
    const roleId = String(raw?.roleId ?? '').trim();
    if (!Number.isFinite(level) || level < 1 || level > 200 || !/^\d{17,20}$/.test(roleId)) {
      sendJson(res, 400, { error: 'Valid level (1-200) and Discord roleId are required.' });
      return true;
    }

    const levelsRepo = new LevelsRepository(pool);
    const reward = await levelsRepo.upsertRoleReward(guildId, level, roleId, raw?.label ?? null);
    sendJson(res, 200, { reward });
    return true;
  }

  const levelRewardDelMatch = pathname.match(/^\/api\/levels\/role-rewards\/(\d+)$/);
  if (levelRewardDelMatch && method === 'DELETE') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const level = Number.parseInt(levelRewardDelMatch[1]!, 10);
    const deleted = await new LevelsRepository(pool).deleteRoleReward(guildId, level);
    sendJson(res, 200, { ok: deleted });
    return true;
  }

  if (pathname === '/api/levels/adjust' && method === 'POST') {
    if (!isControlPanelAdmin(auth.tier)) {
      sendJson(res, 403, { error: 'Forbidden: Founder or Ops Lead role required.' });
      return true;
    }

    const raw = (await readJsonBody(req)) as {
      userId?: string;
      operation?: 'grant' | 'set' | 'reset';
      amount?: number;
    };
    const userId = String(raw?.userId ?? '').trim();
    const op = raw?.operation;
    const amount = Number(raw?.amount ?? 0);
    if (!/^\d{17,20}$/.test(userId) || !['grant', 'set', 'reset'].includes(String(op))) {
      sendJson(res, 400, { error: 'Valid userId and operation (grant/set/reset) are required.' });
      return true;
    }

    const levelsRepo = new LevelsRepository(pool);
    if (op === 'reset') {
      await levelsRepo.resetMemberXp(guildId, userId);
    } else if (op === 'set') {
      await levelsRepo.setMemberXp(guildId, userId, Math.max(0, amount));
    } else {
      await new LevelsService(levelsRepo).awardXp(client, {
        guildId,
        userId,
        amount: Math.floor(amount),
        source: 'bounty',
      });
    }

    await repo.recordAuditLog({
      guildId,
      actorId: auth.session.userId,
      actorTag,
      action: `XP_${String(op).toUpperCase()}`,
      target: userId,
      details: { amount },
    });

    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === '/api/levels/refresh-panel' && method === 'POST') {
    if (!auth.isStaff) {
      sendJson(res, 403, { error: 'Forbidden: Staff role required.' });
      return true;
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      sendJson(res, 404, { error: 'Guild not found in bot cache.' });
      return true;
    }

    const resPanel = await new LevelsService(
      new LevelsRepository(pool),
    ).repostStickyLeaderboardAtBottom(guild);
    sendJson(res, 200, { ok: resPanel.updated });
    return true;
  }

  return false;
}
