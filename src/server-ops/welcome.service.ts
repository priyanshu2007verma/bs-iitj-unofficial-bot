import {
  EmbedBuilder,
  Guild,
  GuildMember,
  PartialGuildMember,
  type TextBasedChannel,
} from 'discord.js';
import { logger } from '../shared/logger.js';
import { ServerOpsRepository } from './server-ops.repository.js';
import type { GuildWelcomeConfig, WelcomeEmbedConfig } from './types.js';

export interface WelcomePlaceholderContext {
  userId: string;
  username: string;
  displayName?: string;
  userTag: string;
  avatarUrl?: string | null;
  serverName: string;
  serverIconUrl?: string | null;
  memberCount: number;
  accountCreatedAtMs: number;
}

export function isValidHttpUrl(raw: string | null | undefined): boolean {
  if (!raw || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatAccountAge(createdAtMs: number, nowMs = Date.now()): string {
  const days = Math.max(0, Math.floor((nowMs - createdAtMs) / 86_400_000));
  if (days >= 365) {
    const years = Math.floor(days / 365);
    return `${years}y ${days % 365}d`;
  }
  return `${days}d`;
}

export function interpolateWelcomeTemplate(
  template: string,
  ctx: WelcomePlaceholderContext,
  nowMs = Date.now(),
): string {
  const age = formatAccountAge(ctx.accountCreatedAtMs, nowMs);
  const display = ctx.displayName ?? ctx.username;
  return template
    .replace(/\{user\.mention\}/g, `<@${ctx.userId}>`)
    .replace(/\{user\.tag\}/g, ctx.userTag)
    .replace(/\{user\.avatar\}/g, ctx.avatarUrl ?? '')
    .replace(/\{username\}/g, display)
    .replace(/\{user\}/g, ctx.username)
    .replace(/\{server\.icon\}/g, ctx.serverIconUrl ?? '')
    .replace(/\{server\}/g, ctx.serverName)
    .replace(/\{memberCount\}/g, ctx.memberCount.toLocaleString('en-US'))
    .replace(/\{accountAge\}/g, age);
}

export const renderWelcomePlaceholders = interpolateWelcomeTemplate;

function buildOptionalEmbed(
  embedCfg: WelcomeEmbedConfig,
  ctx: WelcomePlaceholderContext,
  fallbackColorHex: number,
): EmbedBuilder | null {
  if (!embedCfg.enabled) return null;
  const hex = embedCfg.color ? Number.parseInt(embedCfg.color.slice(1), 16) : fallbackColorHex;
  const embed = new EmbedBuilder().setColor(Number.isNaN(hex) ? fallbackColorHex : hex);

  if (embedCfg.title?.trim()) {
    embed.setTitle(interpolateWelcomeTemplate(embedCfg.title, ctx).slice(0, 256));
  }
  if (embedCfg.description?.trim()) {
    embed.setDescription(interpolateWelcomeTemplate(embedCfg.description, ctx).slice(0, 4096));
  }

  const resolvedThumb = embedCfg.thumbnailUrl?.trim()
    ? interpolateWelcomeTemplate(embedCfg.thumbnailUrl, ctx).trim()
    : embedCfg.thumbnailUserAvatar && ctx.avatarUrl
      ? ctx.avatarUrl
      : '';

  if (isValidHttpUrl(resolvedThumb)) {
    embed.setThumbnail(resolvedThumb);
  }

  const resolvedBanner = embedCfg.bannerUrl?.trim()
    ? interpolateWelcomeTemplate(embedCfg.bannerUrl, ctx).trim()
    : '';

  if (isValidHttpUrl(resolvedBanner)) {
    embed.setImage(resolvedBanner);
  }

  if (embedCfg.footer?.trim()) {
    embed.setFooter({ text: interpolateWelcomeTemplate(embedCfg.footer, ctx).slice(0, 2048) });
  }
  embed.setTimestamp();
  return embed;
}

export function buildWelcomeMessagePayload(
  cfg: Pick<GuildWelcomeConfig, 'welcomeMessage' | 'welcomeEmbed'>,
  ctx: WelcomePlaceholderContext,
): { content?: string; embeds: EmbedBuilder[] } {
  const content = cfg.welcomeMessage.trim()
    ? interpolateWelcomeTemplate(cfg.welcomeMessage, ctx)
    : undefined;
  const embed = buildOptionalEmbed(cfg.welcomeEmbed, ctx, 0x38bdf8);
  return {
    ...(content ? { content } : {}),
    embeds: embed ? [embed] : [],
  };
}

export function buildGoodbyeMessagePayload(
  cfg: Pick<GuildWelcomeConfig, 'goodbyeMessage' | 'goodbyeEmbed'>,
  ctx: WelcomePlaceholderContext,
): { content?: string; embeds: EmbedBuilder[] } {
  const content = cfg.goodbyeMessage.trim()
    ? interpolateWelcomeTemplate(cfg.goodbyeMessage, ctx)
    : undefined;
  const embed = buildOptionalEmbed(cfg.goodbyeEmbed, ctx, 0xf43f5e);
  return {
    ...(content ? { content } : {}),
    embeds: embed ? [embed] : [],
  };
}

export class WelcomeService {
  private readonly repo: ServerOpsRepository;

  constructor(repo: ServerOpsRepository = new ServerOpsRepository()) {
    this.repo = repo;
  }

  private buildMemberContext(
    guild: Guild,
    member: GuildMember | PartialGuildMember,
  ): WelcomePlaceholderContext {
    return {
      userId: member.id,
      username: member.user?.username ?? member.id,
      displayName: member.displayName ?? member.user?.username ?? member.id,
      userTag: member.user?.tag ?? member.id,
      avatarUrl: member.user?.displayAvatarURL({ extension: 'png', size: 256 }) ?? null,
      serverName: guild.name,
      serverIconUrl: guild.iconURL({ extension: 'png', size: 256 }) ?? null,
      memberCount: guild.memberCount,
      accountCreatedAtMs: member.user?.createdTimestamp ?? Date.now(),
    };
  }

  async handleMemberJoin(member: GuildMember): Promise<void> {
    if (member.user.bot) return;
    const cfg = await this.repo.getWelcomeConfig(member.guild.id);
    if (!cfg.welcomeEnabled || !cfg.welcomeChannelId) return;

    const payload = buildWelcomeMessagePayload(cfg, this.buildMemberContext(member.guild, member));
    await this.dispatchMessage(member.guild.channels.fetch(cfg.welcomeChannelId), payload);
  }

  async handleMemberLeave(member: GuildMember | PartialGuildMember): Promise<void> {
    if (member.user?.bot) return;
    const cfg = await this.repo.getWelcomeConfig(member.guild.id);
    if (!cfg.goodbyeEnabled || !cfg.goodbyeChannelId) return;

    const payload = buildGoodbyeMessagePayload(cfg, this.buildMemberContext(member.guild, member));
    await this.dispatchMessage(member.guild.channels.fetch(cfg.goodbyeChannelId), payload);
  }

  async sendTestMessage(
    guild: Guild,
    member: GuildMember,
    type: 'welcome' | 'goodbye',
  ): Promise<{ channelId: string }> {
    const cfg = await this.repo.getWelcomeConfig(guild.id, true);
    const channelId = type === 'welcome' ? cfg.welcomeChannelId : cfg.goodbyeChannelId;
    if (!channelId) {
      throw new Error(
        `No ${type} channel configured. Select a channel and save settings before sending a test.`,
      );
    }

    const ctx = this.buildMemberContext(guild, member);
    const payload =
      type === 'welcome'
        ? buildWelcomeMessagePayload(cfg, ctx)
        : buildGoodbyeMessagePayload(cfg, ctx);

    if (!payload.content && payload.embeds.length === 0) {
      throw new Error(`Both plain message and embed are disabled/empty for ${type}.`);
    }

    const ch = (await guild.channels.fetch(channelId).catch(() => null)) as
      | (TextBasedChannel & { send: (data: unknown) => Promise<unknown> })
      | null;
    if (!ch || typeof ch.send !== 'function') {
      throw new Error(`Configured ${type} channel could not be found or is not a text channel.`);
    }

    await ch.send(payload);
    return { channelId };
  }

  private async dispatchMessage(
    channelPromise: Promise<unknown>,
    payload: { content?: string; embeds: EmbedBuilder[] },
  ): Promise<void> {
    if (!payload.content && payload.embeds.length === 0) return;
    try {
      const ch = (await channelPromise.catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<unknown> })
        | null;
      if (!ch || typeof ch.send !== 'function') return;

      await ch.send(payload);
    } catch (err) {
      logger.warn('[WELCOME] Failed to send welcome/goodbye message', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
