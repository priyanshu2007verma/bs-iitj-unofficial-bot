import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type TextBasedChannel,
} from 'discord.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { isStaffOrNightMod } from '../shared/permissions.js';
import { ProxyRepository } from './proxy.repository.js';
import {
  encodeProxyCustomId,
  parseProxyCustomId,
  type ProxyAppeal,
  type ProxyGuildConfig,
  type ProxyMemberStats,
  type ProxyRequest,
} from './types.js';

const REQUEST_STATUS_META: Record<
  ProxyRequest['status'],
  { label: string; color: number }
> = {
  open: { label: 'OPEN', color: 0x5865f2 },
  claimed: { label: 'CLAIMED', color: 0x00e5ff },
  completed: { label: 'COMPLETED', color: 0x10b981 },
  no_show: { label: 'NO-SHOW', color: 0xf43f5e },
  cancelled: { label: 'CANCELLED', color: 0x71717a },
};

const APPEAL_STATUS_META: Record<
  ProxyAppeal['status'],
  { label: string; color: number }
> = {
  pending: { label: 'PENDING REVIEW', color: 0xf59e0b },
  approved: { label: 'APPROVED', color: 0x10b981 },
  rejected: { label: 'REJECTED', color: 0xf43f5e },
};

export function buildProxyRequestEmbed(req: ProxyRequest): EmbedBuilder {
  const meta = REQUEST_STATUS_META[req.status];
  const embed = new EmbedBuilder()
    .setTitle(`◈ Proxy Request #${req.id}  •  ${req.course.slice(0, 120)}`)
    .setColor(meta.color)
    .addFields(
      { name: '▸ Requester', value: `<@${req.requesterId}>`, inline: true },
      { name: '▸ Slot', value: req.slotLabel, inline: true },
      { name: '◉ Status', value: `\`${meta.label}\``, inline: true },
      {
        name: '▸ Claimed By',
        value: req.proxyUserId ? `<@${req.proxyUserId}>` : '*Unclaimed*',
        inline: true,
      },
    )
    .setFooter({ text: `Request ID: ${req.id}  •  Use /proxy appeal if marked no-show` })
    .setTimestamp(req.createdAt);

  if (req.scheduledFor) {
    embed.addFields({ name: '▸ Scheduled', value: req.scheduledFor, inline: true });
  }
  if (req.note) {
    embed.addFields({ name: '▸ Note', value: req.note.slice(0, 500), inline: false });
  }
  return embed;
}

export function buildProxyRequestComponents(
  req: ProxyRequest,
): ActionRowBuilder<ButtonBuilder>[] {
  const isOpen = req.status === 'open';
  const isClaimed = req.status === 'claimed';
  const isResolved = !isOpen && !isClaimed;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeProxyCustomId('claim', req.id))
      .setLabel('▸ Claim')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!isOpen),
    new ButtonBuilder()
      .setCustomId(encodeProxyCustomId('complete', req.id))
      .setLabel('◈ Completed')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!isClaimed),
    new ButtonBuilder()
      .setCustomId(encodeProxyCustomId('noshow', req.id))
      .setLabel('■ No-Show')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!isClaimed),
    new ButtonBuilder()
      .setCustomId(encodeProxyCustomId('cancel', req.id))
      .setLabel('✕ Cancel')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isResolved),
  );

  return [row];
}

export function buildProxyAppealEmbed(
  appeal: ProxyAppeal,
  request?: ProxyRequest | null,
): EmbedBuilder {
  const meta = APPEAL_STATUS_META[appeal.status];
  const embed = new EmbedBuilder()
    .setTitle(`◈ Proxy Appeal #${appeal.id}  •  Request #${appeal.requestId}`)
    .setColor(meta.color)
    .addFields(
      { name: '▸ Appellant', value: `<@${appeal.appellantId}>`, inline: true },
      { name: '◉ Status', value: `\`${meta.label}\``, inline: true },
      {
        name: '▸ Request',
        value: request ? `${request.course} (${request.slotLabel})` : `#${appeal.requestId}`,
        inline: true,
      },
      { name: '▸ Reason', value: appeal.reason.slice(0, 1000), inline: false },
    )
    .setTimestamp(appeal.createdAt);

  if (appeal.proofUrl) {
    embed.addFields({ name: '▸ Proof', value: appeal.proofUrl.slice(0, 500), inline: false });
  }
  if (appeal.reviewedBy) {
    embed.addFields({
      name: '▸ Reviewed By',
      value: `<@${appeal.reviewedBy}>${appeal.reviewNote ? ` — ${appeal.reviewNote}` : ''}`,
      inline: false,
    });
  }

  return embed;
}

export function buildProxyAppealComponents(
  appeal: ProxyAppeal,
): ActionRowBuilder<ButtonBuilder>[] {
  const decided = appeal.status !== 'pending';
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(encodeProxyCustomId('appeal_approve', appeal.id))
        .setLabel('◈ Approve & Restore Score')
        .setStyle(ButtonStyle.Success)
        .setDisabled(decided),
      new ButtonBuilder()
        .setCustomId(encodeProxyCustomId('appeal_reject', appeal.id))
        .setLabel('■ Reject')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(decided),
    ),
  ];
}

export class ProxyService {
  private readonly repo: ProxyRepository;

  constructor(repo: ProxyRepository = new ProxyRepository()) {
    this.repo = repo;
  }

  async createProxyRequest(input: {
    guildId: string;
    guildName?: string;
    channelId: string;
    requesterId: string;
    course: string;
    slotLabel: string;
    scheduledFor?: string | null;
    note?: string | null;
  }): Promise<{ request: ProxyRequest; config: ProxyGuildConfig }> {
    const config = await this.repo.getConfig(input.guildId);
    const todayCount = await this.repo.countTodayRequestsByUser(
      input.guildId,
      input.requesterId,
    );
    if (todayCount >= config.dailyRequestLimit) {
      throw new Error(
        `Daily proxy request limit reached (${todayCount}/${config.dailyRequestLimit}).`,
      );
    }

    const targetChannelId = config.boardChannelId ?? input.channelId;
    const request = await this.repo.createRequest(
      {
        guildId: input.guildId,
        channelId: targetChannelId,
        requesterId: input.requesterId,
        course: input.course.trim(),
        slotLabel: input.slotLabel.trim(),
        scheduledFor: input.scheduledFor?.trim() || null,
        note: input.note?.trim() || null,
      },
      input.guildName,
    );

    return { request, config };
  }

  async claimRequest(guildId: string, requestId: number, claimerId: string): Promise<ProxyRequest> {
    const config = await this.repo.getConfig(guildId);
    const todayClaims = await this.repo.countTodayClaimsByUser(guildId, claimerId);
    if (todayClaims >= config.dailyClaimLimit) {
      throw new Error(
        `Daily proxy claim limit reached (${todayClaims}/${config.dailyClaimLimit}).`,
      );
    }
    return this.repo.claimRequestAtomic(guildId, requestId, claimerId);
  }

  async resolveRequest(params: {
    guildId: string;
    requestId: number;
    actorId: string;
    isStaff: boolean;
    newStatus: 'completed' | 'no_show' | 'cancelled';
  }): Promise<ProxyRequest> {
    const existing = await this.repo.getRequestById(params.guildId, params.requestId);
    if (!existing) {
      throw new Error(`Proxy request #${params.requestId} not found.`);
    }
    if (existing.requesterId !== params.actorId && !params.isStaff) {
      throw new Error('Only the requester or authorized staff can update this proxy request.');
    }

    const config = await this.repo.getConfig(params.guildId);
    return this.repo.resolveRequestWithStats({
      guildId: params.guildId,
      requestId: params.requestId,
      newStatus: params.newStatus,
      completedReward: config.completedReward,
      noShowPenalty: config.noShowPenalty,
    });
  }

  async getStatsWithRemaining(
    guildId: string,
    userId: string,
  ): Promise<{
    stats: ProxyMemberStats;
    config: ProxyGuildConfig;
    remainingRequests: number;
    remainingClaims: number;
  }> {
    const [stats, config, usedReq, usedClaims] = await Promise.all([
      this.repo.getMemberStats(guildId, userId),
      this.repo.getConfig(guildId),
      this.repo.countTodayRequestsByUser(guildId, userId),
      this.repo.countTodayClaimsByUser(guildId, userId),
    ]);
    return {
      stats,
      config,
      remainingRequests: Math.max(0, config.dailyRequestLimit - usedReq),
      remainingClaims: Math.max(0, config.dailyClaimLimit - usedClaims),
    };
  }

  async submitAppeal(input: {
    guildId: string;
    requestId: number;
    appellantId: string;
    reason: string;
    proofUrl?: string | null;
  }): Promise<{ appeal: ProxyAppeal; request: ProxyRequest; config: ProxyGuildConfig }> {
    const req = await this.repo.getRequestById(input.guildId, input.requestId);
    if (!req) {
      throw new Error(`Proxy request #${input.requestId} not found.`);
    }
    if (req.status !== 'no_show') {
      throw new Error(
        `Request #${input.requestId} is \`${req.status}\`. Only \`no_show\` requests can be appealed.`,
      );
    }
    if (req.proxyUserId !== input.appellantId) {
      throw new Error('Only the member marked as No-Show on this request can submit an appeal.');
    }

    const existing = await this.repo.getAppealByRequestId(input.guildId, input.requestId);
    if (existing) {
      throw new Error(
        `An appeal (#${existing.id}, status: ${existing.status}) already exists for request #${input.requestId}.`,
      );
    }

    const [appeal, config] = await Promise.all([
      this.repo.createAppeal({
        guildId: input.guildId,
        requestId: input.requestId,
        appellantId: input.appellantId,
        reason: input.reason.trim(),
        proofUrl: input.proofUrl?.trim() || null,
      }),
      this.repo.getConfig(input.guildId),
    ]);

    return { appeal, request: req, config };
  }

  async reviewAppeal(params: {
    guildId: string;
    appealId: number;
    decision: 'approved' | 'rejected';
    reviewerId: string;
    reviewNote?: string | null;
  }): Promise<{ appeal: ProxyAppeal; request: ProxyRequest | null }> {
    const config = await this.repo.getConfig(params.guildId);
    const appeal = await this.repo.resolveAppealWithRestoration({
      guildId: params.guildId,
      appealId: params.appealId,
      decision: params.decision,
      reviewerId: params.reviewerId,
      reviewNote: params.reviewNote,
      noShowPenalty: config.noShowPenalty,
    });
    const request = await this.repo.getRequestById(params.guildId, appeal.requestId);
    return { appeal, request };
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    const parsed = parseProxyCustomId(interaction.customId);
    if (!parsed) return;

    const guildConfig = await new GuildConfigRepository()
      .getGuildConfig(interaction.guildId)
      .catch(() => null);
    const isStaff = isStaffOrNightMod(interaction, guildConfig);

    if (parsed.action === 'appeal_approve' || parsed.action === 'appeal_reject') {
      if (!isStaff) {
        await interaction.reply({
          content: '✕ Only authorized staff/moderators can review proxy appeals.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const decision = parsed.action === 'appeal_approve' ? 'approved' : 'rejected';
      const { appeal, request } = await this.reviewAppeal({
        guildId: interaction.guildId,
        appealId: parsed.targetId,
        decision,
        reviewerId: interaction.user.id,
      });

      await interaction.update({
        embeds: [buildProxyAppealEmbed(appeal, request)],
        components: buildProxyAppealComponents(appeal),
      });

      await interaction.followUp({
        content:
          decision === 'approved'
            ? `◈ Appeal #${appeal.id} approved. Reliability score restored for <@${appeal.appellantId}>.`
            : `■ Appeal #${appeal.id} rejected.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    let updated: ProxyRequest;
    let notice = '';

    if (parsed.action === 'claim') {
      updated = await this.claimRequest(interaction.guildId, parsed.targetId, interaction.user.id);
      notice = `▸ Claimed Proxy Request #${updated.id}.`;
    } else if (parsed.action === 'complete') {
      updated = await this.resolveRequest({
        guildId: interaction.guildId,
        requestId: parsed.targetId,
        actorId: interaction.user.id,
        isStaff,
        newStatus: 'completed',
      });
      notice = `◈ Request #${updated.id} marked Completed.`;
    } else if (parsed.action === 'noshow') {
      updated = await this.resolveRequest({
        guildId: interaction.guildId,
        requestId: parsed.targetId,
        actorId: interaction.user.id,
        isStaff,
        newStatus: 'no_show',
      });
      notice = `■ Request #${updated.id} marked No-Show. Penalty applied to <@${updated.proxyUserId}>.`;
    } else {
      updated = await this.resolveRequest({
        guildId: interaction.guildId,
        requestId: parsed.targetId,
        actorId: interaction.user.id,
        isStaff,
        newStatus: 'cancelled',
      });
      notice = `✕ Request #${updated.id} cancelled.`;
    }

    await interaction.update({
      embeds: [buildProxyRequestEmbed(updated)],
      components: buildProxyRequestComponents(updated),
    });

    await interaction.followUp({
      content: notice,
      flags: MessageFlags.Ephemeral,
    });
  }

  async postBoardCard(
    channel: TextBasedChannel,
    req: ProxyRequest,
  ): Promise<string | null> {
    if (!('send' in channel) || typeof channel.send !== 'function') return null;
    const msg = await channel.send({
      embeds: [buildProxyRequestEmbed(req)],
      components: buildProxyRequestComponents(req),
    });
    await this.repo.attachRequestMessage(req.id, msg.id);
    return msg.id;
  }
}
