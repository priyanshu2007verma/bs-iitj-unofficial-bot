import { EmbedBuilder, GuildMember, Message, PartialMessage } from 'discord.js';
import { logger } from '../shared/logger.js';
import { ModerationRepository } from './moderation.repository.js';
import { ModerationService } from './moderation.service.js';
import type {
  AutoModRuleConfig,
  AutoModRuleKey,
  GuildAutoModConfig,
  JoinGateConfig,
} from './types.js';

const DISCORD_INVITE_REGEX = /(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/[a-zA-Z0-9-]+/i;
const URL_REGEX = /https?:\/\/([^\s/$.?#].[^\s]*)/gi;

const SPAM_WINDOW_MS = 6000;
const spamTracker = new Map<string, number[]>();

export function clearAutoModSpamTracker(): void {
  spamTracker.clear();
}

export interface AutoModMatchResult {
  triggered: boolean;
  ruleKey?: AutoModRuleKey;
  rule?: AutoModRuleConfig;
  reason?: string;
}

function isExempt(
  rule: AutoModRuleConfig,
  channelId: string,
  memberRoleIds: string[],
): boolean {
  if (rule.exemptChannelIds.includes(channelId)) return true;
  if (rule.exemptRoleIds.some((r) => memberRoleIds.includes(r))) return true;
  return false;
}

/**
 * Pure Auto-Mod evaluator for unit testing and runtime enforcement.
 */
export function evaluateMessageAgainstAutoMod(params: {
  config: GuildAutoModConfig;
  guildId: string;
  channelId: string;
  userId: string;
  content: string;
  mentionCount: number;
  memberRoleIds: string[];
  isStaff: boolean;
  nowMs?: number;
}): AutoModMatchResult {
  const {
    config,
    guildId,
    channelId,
    userId,
    content,
    mentionCount,
    memberRoleIds,
    isStaff,
    nowMs = Date.now(),
  } = params;

  if (!config.enabled || isStaff) {
    return { triggered: false };
  }

  // 1. Anti-Invite
  const inviteRule = config.rules.antiInvite;
  if (
    inviteRule.enabled &&
    !isExempt(inviteRule, channelId, memberRoleIds) &&
    DISCORD_INVITE_REGEX.test(content)
  ) {
    return {
      triggered: true,
      ruleKey: 'antiInvite',
      rule: inviteRule,
      reason: 'Auto-Mod: Discord invite link detected',
    };
  }

  // 2. Anti-Link (respects allowedDomains)
  const linkRule = config.rules.antiLink;
  if (linkRule.enabled && !isExempt(linkRule, channelId, memberRoleIds)) {
    const matches = content.match(URL_REGEX) ?? [];
    for (const rawUrl of matches) {
      try {
        const hostname = new URL(rawUrl).hostname.toLowerCase();
        const isAllowed = linkRule.allowedDomains.some(
          (d) => hostname === d.toLowerCase() || hostname.endsWith(`.${d.toLowerCase()}`),
        );
        if (!isAllowed) {
          return {
            triggered: true,
            ruleKey: 'antiLink',
            rule: linkRule,
            reason: `Auto-Mod: Disallowed link domain (${hostname})`,
          };
        }
      } catch {
        return {
          triggered: true,
          ruleKey: 'antiLink',
          rule: linkRule,
          reason: 'Auto-Mod: Unapproved URL detected',
        };
      }
    }
  }

  // 3. Anti-Spam (sliding window)
  const spamRule = config.rules.antiSpam;
  if (spamRule.enabled && !isExempt(spamRule, channelId, memberRoleIds)) {
    const key = `${guildId}:${userId}`;
    const recent = (spamTracker.get(key) ?? []).filter((ts) => nowMs - ts <= SPAM_WINDOW_MS);
    recent.push(nowMs);
    spamTracker.set(key, recent);
    if (recent.length >= spamRule.threshold) {
      return {
        triggered: true,
        ruleKey: 'antiSpam',
        rule: spamRule,
        reason: `Auto-Mod: Message flood (${recent.length} messages in 6s)`,
      };
    }
  }

  // 4. Anti-Mass-Mention
  const mentionRule = config.rules.antiMassMention;
  if (
    mentionRule.enabled &&
    !isExempt(mentionRule, channelId, memberRoleIds) &&
    mentionCount >= mentionRule.threshold
  ) {
    return {
      triggered: true,
      ruleKey: 'antiMassMention',
      rule: mentionRule,
      reason: `Auto-Mod: Mass mention (${mentionCount} mentions)`,
    };
  }

  // 5. Bad Words
  const wordsRule = config.rules.badWords;
  if (
    wordsRule.enabled &&
    !isExempt(wordsRule, channelId, memberRoleIds) &&
    wordsRule.wordList.length > 0
  ) {
    const lower = content.toLowerCase();
    const matchedWord = wordsRule.wordList.find((w) => {
      const clean = w.trim().toLowerCase();
      return clean.length > 0 && lower.includes(clean);
    });
    if (matchedWord) {
      return {
        triggered: true,
        ruleKey: 'badWords',
        rule: wordsRule,
        reason: 'Auto-Mod: Prohibited word or phrase detected',
      };
    }
  }

  // 6. Caps Filter (min 12 alpha chars to avoid short acronyms)
  const capsRule = config.rules.capsFilter;
  if (capsRule.enabled && !isExempt(capsRule, channelId, memberRoleIds)) {
    const letters = content.replace(/[^a-zA-Z]/g, '');
    if (letters.length >= 12) {
      const upper = letters.replace(/[^A-Z]/g, '').length;
      const pct = (upper / letters.length) * 100;
      if (pct >= capsRule.threshold) {
        return {
          triggered: true,
          ruleKey: 'capsFilter',
          rule: capsRule,
          reason: `Auto-Mod: Excessive uppercase (${Math.round(pct)}%)`,
        };
      }
    }
  }

  return { triggered: false };
}

export function evaluateJoinGateMember(params: {
  joinGate: JoinGateConfig;
  accountCreatedAtMs: number;
  hasDefaultAvatar: boolean;
  nowMs?: number;
}): { blocked: boolean; reason?: string } {
  const { joinGate, accountCreatedAtMs, hasDefaultAvatar, nowMs = Date.now() } = params;
  if (!joinGate.enabled) {
    return { blocked: false };
  }

  if (joinGate.minAccountAgeDays > 0) {
    const ageDays = (nowMs - accountCreatedAtMs) / 86_400_000;
    if (ageDays < joinGate.minAccountAgeDays) {
      return {
        blocked: true,
        reason: `Join Gate: Account age (${ageDays.toFixed(1)}d) is below minimum ${joinGate.minAccountAgeDays}d.`,
      };
    }
  }

  if (joinGate.blockDefaultAvatar && hasDefaultAvatar) {
    return {
      blocked: true,
      reason: 'Join Gate: Default Discord avatar is blocked.',
    };
  }

  return { blocked: false };
}

export class AutoModService {
  private readonly repo: ModerationRepository;
  private readonly modService: ModerationService;

  constructor(
    repo: ModerationRepository = new ModerationRepository(),
    modService: ModerationService = new ModerationService(repo),
  ) {
    this.repo = repo;
    this.modService = modService;
  }

  async handleMessage(message: Message | PartialMessage, isStaff: boolean): Promise<boolean> {
    if (!message.guild || !message.author || message.author.bot || message.webhookId) {
      return false;
    }

    const config = await this.repo.getAutoModConfig(message.guild.id);
    const content = message.content ?? '';
    const mentionCount =
      (message.mentions?.users?.size ?? 0) + (message.mentions?.roles?.size ?? 0);
    const memberRoleIds = message.member
      ? Array.from(message.member.roles.cache.keys())
      : [];

    const match = evaluateMessageAgainstAutoMod({
      config,
      guildId: message.guild.id,
      channelId: message.channelId,
      userId: message.author.id,
      content,
      mentionCount,
      memberRoleIds,
      isStaff,
    });

    if (!match.triggered || !match.rule || !match.reason) {
      return false;
    }

    const action = match.rule.action;
    try {
      if (
        (action === 'delete' || action === 'delete_warn' || action === 'timeout') &&
        message.deletable
      ) {
        await message.delete().catch(() => {});
      }

      if (action === 'timeout' && message.member?.moderatable) {
        await message.member
          .timeout(match.rule.timeoutMinutes * 60_000, match.reason)
          .catch(() => {});
      }

      const caseAction =
        action === 'timeout'
          ? 'AUTOMOD_TIMEOUT'
          : action === 'delete'
            ? 'AUTOMOD_DELETE'
            : 'AUTOMOD_WARN';

      const modCase = await this.repo.createCase({
        guildId: message.guild.id,
        guildName: message.guild.name,
        userId: message.author.id,
        moderatorId: 'AUTOMOD',
        action: caseAction,
        reason: match.reason,
        metadata: { ruleKey: match.ruleKey, channelId: message.channelId },
      });

      const alertEmbed = new EmbedBuilder()
        .setTitle(`Auto-Mod Triggered • Case #${modCase.caseNumber}`)
        .setColor(0xf59e0b)
        .addFields(
          { name: 'Member', value: `<@${message.author.id}>`, inline: true },
          { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
          { name: 'Action', value: action, inline: true },
          { name: 'Reason', value: match.reason },
        )
        .setTimestamp();

      await this.modService.sendLogEmbed(message.guild, config.modLogChannelId, alertEmbed);
    } catch (err) {
      logger.warn('[AUTOMOD] Error enforcing rule', {
        guildId: message.guild.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return true;
  }

  async handleGuildMemberAdd(member: GuildMember): Promise<void> {
    if (member.user.bot) return;
    const config = await this.repo.getAutoModConfig(member.guild.id);
    const gateCheck = evaluateJoinGateMember({
      joinGate: config.joinGate,
      accountCreatedAtMs: member.user.createdTimestamp,
      hasDefaultAvatar: member.user.avatar === null,
    });

    if (gateCheck.blocked && gateCheck.reason) {
      try {
        if (config.joinGate.action === 'kick' && member.kickable) {
          await member.kick(gateCheck.reason);
        } else if (config.joinGate.action === 'timeout' && member.moderatable) {
          await member.timeout(60 * 60_000, gateCheck.reason);
        }

        const embed = new EmbedBuilder()
          .setTitle('Join Gate Triggered')
          .setColor(0xef4444)
          .addFields(
            { name: 'Member', value: `<@${member.id}> (${member.user.username})`, inline: true },
            { name: 'Action', value: config.joinGate.action.toUpperCase(), inline: true },
            { name: 'Reason', value: gateCheck.reason },
          )
          .setTimestamp();
        await this.modService.sendLogEmbed(member.guild, config.modLogChannelId, embed);
      } catch (err) {
        logger.warn('[JOIN_GATE] Failed to enforce join gate', {
          guildId: member.guild.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // Assign auto-join roles within bot hierarchy
    if (config.joinGate.autoRoleIds.length > 0) {
      const botMember = member.guild.members.me;
      const botPos = botMember?.roles.highest.position ?? 0;
      const assignable = config.joinGate.autoRoleIds.filter((roleId) => {
        const r = member.guild.roles.cache.get(roleId);
        return Boolean(r && r.position < botPos);
      });
      if (assignable.length > 0) {
        await member.roles.add(assignable, 'Join Gate auto-role').catch(() => {});
      }
    }
  }
}
