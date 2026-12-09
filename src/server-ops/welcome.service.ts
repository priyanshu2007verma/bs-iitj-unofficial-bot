import {
  EmbedBuilder,
  GuildMember,
  PartialGuildMember,
  type TextBasedChannel,
} from 'discord.js';
import { logger } from '../shared/logger.js';
import { ServerOpsRepository } from './server-ops.repository.js';
import type { WelcomeEmbedConfig } from './types.js';

export interface WelcomePlaceholderContext {
  userId: string;
  username: string;
  userTag: string;
  serverName: string;
  memberCount: number;
  accountCreatedAtMs: number;
}

export function formatAccountAge(createdAtMs: number, nowMs = Date.now()): string {
  const days = Math.max(0, Math.floor((nowMs - createdAtMs) / 86_400_000));
  if (days >= 365) {
    const years = Math.floor(days / 365);
    return `${years}y ${days % 365}d`;
  }
  return `${days}d`;
}

export function renderWelcomePlaceholders(
  template: string,
  ctx: WelcomePlaceholderContext,
  nowMs = Date.now(),
): string {
  const age = formatAccountAge(ctx.accountCreatedAtMs, nowMs);
  return template
    .replace(/\{user\.mention\}/g, `<@${ctx.userId}>`)
    .replace(/\{user\.tag\}/g, ctx.userTag)
    .replace(/\{user\}/g, ctx.username)
    .replace(/\{server\}/g, ctx.serverName)
    .replace(/\{memberCount\}/g, String(ctx.memberCount))
    .replace(/\{accountAge\}/g, age);
}

function buildOptionalEmbed(
  embedCfg: WelcomeEmbedConfig,
  ctx: WelcomePlaceholderContext,
  avatarUrl: string | null,
): EmbedBuilder | null {
  if (!embedCfg.enabled) return null;
  const hex = embedCfg.color ? Number.parseInt(embedCfg.color.slice(1), 16) : 0x5865f2;
  const embed = new EmbedBuilder().setColor(Number.isNaN(hex) ? 0x5865f2 : hex);

  if (embedCfg.title) embed.setTitle(renderWelcomePlaceholders(embedCfg.title, ctx));
  if (embedCfg.description) {
    embed.setDescription(renderWelcomePlaceholders(embedCfg.description, ctx));
  }
  if (embedCfg.thumbnailUserAvatar && avatarUrl) {
    embed.setThumbnail(avatarUrl);
  }
  if (embedCfg.bannerUrl) {
    embed.setImage(embedCfg.bannerUrl);
  }
  if (embedCfg.footer) {
    embed.setFooter({ text: renderWelcomePlaceholders(embedCfg.footer, ctx) });
  }
  embed.setTimestamp();
  return embed;
}

export class WelcomeService {
  private readonly repo: ServerOpsRepository;

  constructor(repo: ServerOpsRepository = new ServerOpsRepository()) {
    this.repo = repo;
  }

  async handleMemberJoin(member: GuildMember): Promise<void> {
    if (member.user.bot) return;
    const cfg = await this.repo.getWelcomeConfig(member.guild.id);
    if (!cfg.welcomeEnabled || !cfg.welcomeChannelId) return;

    const ctx: WelcomePlaceholderContext = {
      userId: member.id,
      username: member.user.username,
      userTag: member.user.tag,
      serverName: member.guild.name,
      memberCount: member.guild.memberCount,
      accountCreatedAtMs: member.user.createdTimestamp,
    };

    await this.dispatchMessage(
      member.guild.channels.fetch(cfg.welcomeChannelId),
      renderWelcomePlaceholders(cfg.welcomeMessage, ctx),
      buildOptionalEmbed(cfg.welcomeEmbed, ctx, member.user.displayAvatarURL()),
    );
  }

  async handleMemberLeave(member: GuildMember | PartialGuildMember): Promise<void> {
    if (member.user?.bot) return;
    const cfg = await this.repo.getWelcomeConfig(member.guild.id);
    if (!cfg.goodbyeEnabled || !cfg.goodbyeChannelId) return;

    const ctx: WelcomePlaceholderContext = {
      userId: member.id,
      username: member.user?.username ?? member.id,
      userTag: member.user?.tag ?? member.id,
      serverName: member.guild.name,
      memberCount: member.guild.memberCount,
      accountCreatedAtMs: member.user?.createdTimestamp ?? Date.now(),
    };

    await this.dispatchMessage(
      member.guild.channels.fetch(cfg.goodbyeChannelId),
      renderWelcomePlaceholders(cfg.goodbyeMessage, ctx),
      buildOptionalEmbed(cfg.goodbyeEmbed, ctx, member.user?.displayAvatarURL() ?? null),
    );
  }

  private async dispatchMessage(
    channelPromise: Promise<unknown>,
    content: string,
    embed: EmbedBuilder | null,
  ): Promise<void> {
    try {
      const ch = (await channelPromise.catch(() => null)) as
        | (TextBasedChannel & { send: (data: unknown) => Promise<unknown> })
        | null;
      if (!ch || typeof ch.send !== 'function') return;

      await ch.send({
        content,
        embeds: embed ? [embed] : [],
      });
    } catch (err) {
      logger.warn('[WELCOME] Failed to send welcome/goodbye message', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
