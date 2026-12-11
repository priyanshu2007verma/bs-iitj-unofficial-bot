import {
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { isManagementOrAbove } from '../shared/permissions.js';
import {
  buildProxyAppealComponents,
  buildProxyAppealEmbed,
  ProxyRepository,
  ProxyService,
} from '../proxy/index.js';

export const proxyDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('proxy')
  .setDescription('Appeal-based proxy request, reliability tracking, and appeal system')
  .addSubcommand((sub) =>
    sub
      .setName('request')
      .setDescription('Post a proxy request card to the board')
      .addStringOption((opt) =>
        opt.setName('course').setDescription('Course code or name').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('slot').setDescription('Class / lab / tutorial slot label').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('when').setDescription('Date / time window (optional)').setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('note').setDescription('Additional instructions (optional)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('stats')
      .setDescription('View reliability score, completed/no-show counts, and daily limits')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Member to inspect (defaults to you)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('appeal')
      .setDescription('Appeal a No-Show penalty on a proxy request')
      .addIntegerOption((opt) =>
        opt.setName('request_id').setDescription('Proxy request ID').setRequired(true).setMinValue(1),
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Reason for the appeal').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('proof_url').setDescription('Optional proof URL / screenshot link').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('config')
      .setDescription('Configure proxy board channel, appeal channel, limits, and penalties')
      .addChannelOption((opt) =>
        opt
          .setName('board_channel')
          .setDescription('Channel for proxy request cards')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false),
      )
      .addChannelOption((opt) =>
        opt
          .setName('appeal_channel')
          .setDescription('Channel for staff appeal review cards')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('daily_request_limit')
          .setDescription('Max proxy requests per member per day (1-50)')
          .setMinValue(1)
          .setMaxValue(50)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('daily_claim_limit')
          .setDescription('Max proxy claims per member per day (1-50)')
          .setMinValue(1)
          .setMaxValue(50)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('no_show_penalty')
          .setDescription('Reliability points deducted on No-Show (1-100)')
          .setMinValue(1)
          .setMaxValue(100)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('completed_reward')
          .setDescription('Reliability points awarded on completion (0-50)')
          .setMinValue(0)
          .setMaxValue(50)
          .setRequired(false),
      ),
  );

export const handleProxy: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/proxy` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new ProxyRepository();
  const service = new ProxyService(repo);

  if (sub === 'request') {
    const course = interaction.options.getString('course', true);
    const slotLabel = interaction.options.getString('slot', true);
    const scheduledFor = interaction.options.getString('when');
    const note = interaction.options.getString('note');

    const { request } = await service.createProxyRequest({
      guildId: interaction.guildId,
      guildName: interaction.guild.name,
      channelId: interaction.channelId,
      requesterId: interaction.user.id,
      course,
      slotLabel,
      scheduledFor,
      note,
    });

    const targetChannel =
      (await interaction.guild.channels.fetch(request.channelId).catch(() => null)) ??
      interaction.channel;

    if (targetChannel && 'send' in targetChannel) {
      await service.postBoardCard(targetChannel as unknown as TextBasedChannel, request);
    }

    await interaction.editReply(
      `◈ Proxy Request **#${request.id}** posted in <#${request.channelId}>.`,
    );
    return;
  }

  if (sub === 'stats') {
    const targetUser = interaction.options.getUser('member') ?? interaction.user;
    const { stats, config, remainingRequests, remainingClaims } =
      await service.getStatsWithRemaining(interaction.guildId, targetUser.id);

    const embed = new EmbedBuilder()
      .setTitle(`◈ Proxy Reliability  •  ${targetUser.username}`)
      .setColor(stats.reliabilityScore >= 75 ? 0x10b981 : stats.reliabilityScore >= 50 ? 0xf59e0b : 0xf43f5e)
      .addFields(
        { name: '◉ Reliability Score', value: `**${stats.reliabilityScore} / 100**`, inline: true },
        { name: '◈ Completed', value: String(stats.completedCount), inline: true },
        { name: '■ No-Shows', value: String(stats.noShowCount), inline: true },
        { name: '▸ Requests Made', value: String(stats.requestsCount), inline: true },
        {
          name: '▸ Daily Requests Left',
          value: `${remainingRequests} / ${config.dailyRequestLimit}`,
          inline: true,
        },
        {
          name: '▸ Daily Claims Left',
          value: `${remainingClaims} / ${config.dailyClaimLimit}`,
          inline: true,
        },
      );

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (sub === 'appeal') {
    const requestId = interaction.options.getInteger('request_id', true);
    const reason = interaction.options.getString('reason', true);
    const proofUrl = interaction.options.getString('proof_url');

    const { appeal, request, config } = await service.submitAppeal({
      guildId: interaction.guildId,
      requestId,
      appellantId: interaction.user.id,
      reason,
      proofUrl,
    });

    const reviewChannelId = config.appealChannelId ?? config.boardChannelId ?? interaction.channelId;
    const reviewChannel = await interaction.guild.channels.fetch(reviewChannelId).catch(() => null);
    if (reviewChannel && 'send' in reviewChannel && typeof reviewChannel.send === 'function') {
      await (reviewChannel as unknown as { send: (data: unknown) => Promise<unknown> }).send({
        embeds: [buildProxyAppealEmbed(appeal, request)],
        components: buildProxyAppealComponents(appeal),
      });
    }

    await interaction.editReply(
      `◈ Appeal **#${appeal.id}** submitted for Request **#${requestId}** and routed to <#${reviewChannelId}> for staff review.`,
    );
    return;
  }

  if (sub === 'config') {
    const guildConfig = await new GuildConfigRepository()
      .getGuildConfig(interaction.guildId)
      .catch(() => null);
    if (!isManagementOrAbove(interaction, guildConfig)) {
      await interaction.editReply('✕ Only Founder or Ops Lead can configure the Proxy System.');
      return;
    }

    const boardChannel = interaction.options.getChannel('board_channel');
    const appealChannel = interaction.options.getChannel('appeal_channel');
    const dailyRequestLimit = interaction.options.getInteger('daily_request_limit') ?? undefined;
    const dailyClaimLimit = interaction.options.getInteger('daily_claim_limit') ?? undefined;
    const noShowPenalty = interaction.options.getInteger('no_show_penalty') ?? undefined;
    const completedReward = interaction.options.getInteger('completed_reward') ?? undefined;

    const saved = await repo.upsertConfig(
      {
        guildId: interaction.guildId,
        boardChannelId: boardChannel ? boardChannel.id : undefined,
        appealChannelId: appealChannel ? appealChannel.id : undefined,
        dailyRequestLimit,
        dailyClaimLimit,
        noShowPenalty,
        completedReward,
      },
      interaction.guild.name,
    );

    const embed = new EmbedBuilder()
      .setTitle('◈ Proxy System Configuration')
      .setColor(0x5865f2)
      .addFields(
        {
          name: '▸ Board Channel',
          value: saved.boardChannelId ? `<#${saved.boardChannelId}>` : '*Current Channel*',
          inline: true,
        },
        {
          name: '▸ Appeal Channel',
          value: saved.appealChannelId ? `<#${saved.appealChannelId}>` : '*Board / Current*',
          inline: true,
        },
        {
          name: '◉ Daily Limits',
          value: `Req: **${saved.dailyRequestLimit}** • Claim: **${saved.dailyClaimLimit}**`,
          inline: true,
        },
        {
          name: '▸ Scoring',
          value: `Completed: **+${saved.completedReward}** • No-Show: **-${saved.noShowPenalty}**`,
          inline: true,
        },
      );

    await interaction.editReply({ embeds: [embed] });
  }
};

export const proxyCommand: Command = {
  data: proxyDefinition,
  execute: handleProxy,
};
