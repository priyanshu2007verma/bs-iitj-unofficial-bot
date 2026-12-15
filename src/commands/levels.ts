import {
  ChannelType,
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { isManagementOrAbove } from '../shared/permissions.js';
import {
  buildRankCardEmbed,
  LevelsRepository,
  LevelsService,
} from '../levels/index.js';

export const rankDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('rank')
  .setDescription('View your or another member’s unified XP level, rank, and source breakdown')
  .addUserOption((opt) =>
    opt.setName('user').setDescription('Member to inspect (defaults to you)').setRequired(false),
  );

export const handleRank: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/rank` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();
  const targetUser = interaction.options.getUser('user') ?? interaction.user;
  const repo = new LevelsRepository();
  const { record, rank, totalMembers } = await repo.getMemberRank(
    interaction.guildId,
    targetUser.id,
  );

  const embed = buildRankCardEmbed({
    username: targetUser.username,
    avatarUrl: targetUser.displayAvatarURL({ size: 256 }),
    record,
    rank,
    totalMembers,
  });

  await interaction.editReply({ embeds: [embed] });
};

export const rankCommand: Command = {
  data: rankDefinition,
  execute: handleRank,
};

export const xpDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('xp')
  .setDescription('Manage unified XP, level progression, role rewards, and the live XP leaderboard')
  .addSubcommand((sub) =>
    sub
      .setName('deploy-panel')
      .setDescription('Deploy the official live XP & Level Leaderboard Panel in a channel')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target leaderboard channel')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('refresh-panel').setDescription('Force-refresh the live XP & Level Leaderboard Panel'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('grant')
      .setDescription('Grant XP to a member')
      .addUserOption((opt) => opt.setName('member').setDescription('Target member').setRequired(true))
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('XP amount').setMinValue(1).setMaxValue(100000).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('remove')
      .setDescription('Deduct XP from a member')
      .addUserOption((opt) => opt.setName('member').setDescription('Target member').setRequired(true))
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('XP amount').setMinValue(1).setMaxValue(100000).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Set a member’s exact total XP')
      .addUserOption((opt) => opt.setName('member').setDescription('Target member').setRequired(true))
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Total XP').setMinValue(0).setMaxValue(1000000).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reset')
      .setDescription('Reset a member’s XP and level to 0')
      .addUserOption((opt) => opt.setName('member').setDescription('Target member').setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('role-reward')
      .setDescription('Bind or remove a milestone role reward for a level')
      .addIntegerOption((opt) =>
        opt.setName('level').setDescription('Target level (1-200)').setMinValue(1).setMaxValue(200).setRequired(true),
      )
      .addRoleOption((opt) =>
        opt.setName('role').setDescription('Role to unlock (omit to remove reward)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('config')
      .setDescription('Configure XP rates, cooldowns, level-up channel, and sticky leaderboard')
      .addBooleanOption((opt) =>
        opt.setName('enabled').setDescription('Enable/disable passive chat & voice XP').setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('message_xp_min').setDescription('Min XP per message').setMinValue(0).setMaxValue(500).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('message_xp_max').setDescription('Max XP per message').setMinValue(0).setMaxValue(500).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('cooldown_seconds').setDescription('Chat XP cooldown in seconds').setMinValue(0).setMaxValue(3600).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('voice_xp_per_minute').setDescription('Voice XP per minute').setMinValue(0).setMaxValue(200).setRequired(false),
      )
      .addChannelOption((opt) =>
        opt
          .setName('level_up_channel')
          .setDescription('Channel for rank promotion cards')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt.setName('sticky_leaderboard').setDescription('Keep XP leaderboard sticky at bottom').setRequired(false),
      ),
  );

export const handleXp: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/xp` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);
  if (!isManagementOrAbove(interaction, guildConfig)) {
    await interaction.reply({
      content: '✕ Only Founder or Ops Lead can manage server XP settings.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new LevelsRepository();
  const service = new LevelsService(repo);

  if (sub === 'deploy-panel') {
    const channel = interaction.options.getChannel('channel', true);
    const fetched = await interaction.guild.channels.fetch(channel.id).catch(() => null);
    if (!fetched || !('send' in fetched)) {
      await interaction.editReply('✕ Target channel must be a text channel.');
      return;
    }

    const cfg = await service.deployLeaderboardPanel(
      interaction.guild,
      fetched as unknown as TextBasedChannel,
    );
    await interaction.editReply(
      `◈ Deployed Official XP & Level Leaderboard Panel in <#${cfg.leaderboardChannelId}> (Message: \`${cfg.leaderboardMessageId}\`).`,
    );
    return;
  }

  if (sub === 'refresh-panel') {
    const res = await service.repostStickyLeaderboardAtBottom(interaction.guild);
    await interaction.editReply(
      res.updated
        ? '◈ Refreshed live XP & Level Leaderboard Panel.'
        : '■ No XP leaderboard panel deployed yet. Run `/xp deploy-panel` first.',
    );
    return;
  }

  if (sub === 'grant' || sub === 'remove') {
    const target = interaction.options.getUser('member', true);
    const amount = interaction.options.getInteger('amount', true);
    const delta = sub === 'grant' ? amount : -amount;
    const res = await service.awardXp(interaction.client, {
      guildId: interaction.guildId,
      guildName: interaction.guild.name,
      userId: target.id,
      amount: delta,
      source: 'bounty',
      announceChannelId: interaction.channelId,
    });
    await interaction.editReply(
      `◈ Updated <@${target.id}> → **${res.record.totalXp.toLocaleString()} XP** (\`LVL ${res.record.level}\`).`,
    );
    return;
  }

  if (sub === 'set') {
    const target = interaction.options.getUser('member', true);
    const amount = interaction.options.getInteger('amount', true);
    const rec = await repo.setMemberXp(interaction.guildId, target.id, amount);
    await interaction.editReply(
      `◈ Set <@${target.id}> to **${rec.totalXp.toLocaleString()} XP** (\`LVL ${rec.level}\`).`,
    );
    return;
  }

  if (sub === 'reset') {
    const target = interaction.options.getUser('member', true);
    await repo.resetMemberXp(interaction.guildId, target.id);
    await interaction.editReply(`◈ Reset XP & level for <@${target.id}> to 0.`);
    return;
  }

  if (sub === 'role-reward') {
    const level = interaction.options.getInteger('level', true);
    const role = interaction.options.getRole('role');
    if (!role) {
      const deleted = await repo.deleteRoleReward(interaction.guildId, level);
      await interaction.editReply(
        deleted
          ? `◈ Removed role reward for Level **${level}**.`
          : `■ No role reward was configured for Level **${level}**.`,
      );
      return;
    }

    await repo.upsertRoleReward(interaction.guildId, level, role.id, role.name);
    await interaction.editReply(
      `◈ Bound milestone **Level ${level}** → <@&${role.id}>.`,
    );
    return;
  }

  if (sub === 'config') {
    const levelUpCh = interaction.options.getChannel('level_up_channel');
    const updated = await repo.upsertConfig(
      {
        guildId: interaction.guildId,
        enabled: interaction.options.getBoolean('enabled') ?? undefined,
        messageXpMin: interaction.options.getInteger('message_xp_min') ?? undefined,
        messageXpMax: interaction.options.getInteger('message_xp_max') ?? undefined,
        messageCooldownSeconds: interaction.options.getInteger('cooldown_seconds') ?? undefined,
        voiceXpPerMinute: interaction.options.getInteger('voice_xp_per_minute') ?? undefined,
        levelUpChannelId: levelUpCh ? levelUpCh.id : undefined,
        stickyLeaderboard: interaction.options.getBoolean('sticky_leaderboard') ?? undefined,
      },
      interaction.guild.name,
    );
    await interaction.editReply(
      `◈ Updated XP Config — Enabled: \`${updated.enabled}\` · Chat: \`${updated.messageXpMin}-${updated.messageXpMax} XP\` (${updated.messageCooldownSeconds}s cooldown) · Voice: \`${updated.voiceXpPerMinute} XP/min\`.`,
    );
  }
};

export const xpCommand: Command = {
  data: xpDefinition,
  execute: handleXp,
};
