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
import { isManagementOrAbove, isStaffOrNightMod } from '../shared/permissions.js';
import { ProjectsRepository, ProjectsService } from '../projects/index.js';

export const projectsDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('projects')
  .setDescription('Project Showcase, launcher panel, upvotes, and builder bounties')
  .addSubcommand((sub) =>
    sub
      .setName('deploy-panel')
      .setDescription('Deploy the sticky Project Showcase launcher panel in a channel')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target showcase channel')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('submit')
      .setDescription('Submit a project build to the showcase')
      .addStringOption((opt) =>
        opt.setName('title').setDescription('Project title').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('stack').setDescription('Tech stack (e.g. TypeScript · Postgres)').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('url').setDescription('Project https:// URL or GitHub repo URL').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('summary').setDescription('Brief project summary').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('cover_url').setDescription('Optional 16:9 cover image URL').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('config')
      .setDescription('Configure showcase rewards, cooldown, approval mode, and sticky launcher')
      .addIntegerOption((opt) =>
        opt.setName('xp_reward').setDescription('XP reward (0-5000)').setMinValue(0).setMaxValue(5000).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('bucks_reward').setDescription('Bucks reward (0-5000)').setMinValue(0).setMaxValue(5000).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('cooldown_hours').setDescription('Bounty cooldown in hours (0-8760)').setMinValue(0).setMaxValue(8760).setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt.setName('require_approval').setDescription('Require staff approval before publishing').setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt.setName('sticky_launcher').setDescription('Keep launcher pinned at channel bottom').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('approve')
      .setDescription('Approve a pending showcase submission (Staff only)')
      .addIntegerOption((opt) =>
        opt.setName('project_id').setDescription('Project ID').setMinValue(1).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reject')
      .setDescription('Reject a pending showcase submission (Staff only)')
      .addIntegerOption((opt) =>
        opt.setName('project_id').setDescription('Project ID').setMinValue(1).setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('list').setDescription('List recent project showcase builds'),
  );

export const handleProjects: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/projects` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new ProjectsRepository();
  const service = new ProjectsService(repo);
  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);

  if (sub === 'submit') {
    const { project, bountyGranted } = await service.submitProject({
      guild: interaction.guild,
      userId: interaction.user.id,
      fallbackChannelId: interaction.channelId,
      title: interaction.options.getString('title', true),
      stack: interaction.options.getString('stack', true),
      projectUrl: interaction.options.getString('url', true),
      summary: interaction.options.getString('summary', true),
      coverImageUrl: interaction.options.getString('cover_url'),
    });

    const msg =
      project.status === 'pending'
        ? `◈ Project **#${project.id} ${project.title}** submitted for staff review.`
        : bountyGranted
          ? `◈ Project **#${project.id} ${project.title}** published! Credited **+${project.xpAwarded} XP** & **+${project.bucksAwarded} B$**.`
          : `◈ Project **#${project.id} ${project.title}** published! (Bounty is currently on cooldown.)`;
    await interaction.editReply(msg);
    return;
  }

  if (sub === 'list') {
    const items = await repo.listProjects(interaction.guildId, 15);
    if (items.length === 0) {
      await interaction.editReply('No project builds submitted yet.');
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle('◈ Project Showcase Builds')
      .setColor(0x00e5ff)
      .setDescription(
        items
          .map(
            (p) =>
              `**#${p.id} ${p.title}** (\`${p.status.toUpperCase()}\`) · ${p.upvotesCount} upvotes\n` +
              `▸ <@${p.userId}> · \`${p.stack}\` · [${p.projectUrl}](${p.projectUrl})`,
          )
          .join('\n\n'),
      );
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (sub === 'approve' || sub === 'reject') {
    if (!isStaffOrNightMod(interaction, guildConfig)) {
      await interaction.editReply('✕ Only authorized staff can moderate showcase submissions.');
      return;
    }
    const projectId = interaction.options.getInteger('project_id', true);
    if (sub === 'approve') {
      const { project, bountyGranted } = await service.approveProject(interaction.guild, projectId);
      await interaction.editReply(
        bountyGranted
          ? `◈ Approved **#${project.id} ${project.title}** and credited +${project.xpAwarded} XP / +${project.bucksAwarded} B$.`
          : `◈ Approved **#${project.id} ${project.title}** (bounty on cooldown).`,
      );
    } else {
      const project = await service.rejectProject(interaction.guild, projectId);
      await interaction.editReply(`■ Rejected **#${project.id} ${project.title}**.`);
    }
    return;
  }

  if (!isManagementOrAbove(interaction, guildConfig)) {
    await interaction.editReply('✕ Only Founder or Ops Lead can deploy or configure Project Showcase.');
    return;
  }

  if (sub === 'deploy-panel') {
    const channel = interaction.options.getChannel('channel', true);
    const fetched = await interaction.guild.channels.fetch(channel.id).catch(() => null);
    if (!fetched || !('send' in fetched)) {
      await interaction.editReply('✕ Target channel must be a text channel.');
      return;
    }

    const cfg = await service.deployLauncher(
      interaction.guild,
      fetched as unknown as TextBasedChannel,
    );
    await interaction.editReply(
      `◈ Deployed Project Showcase Launcher in <#${cfg.channelId}> (Message: \`${cfg.launcherMessageId}\`).`,
    );
    return;
  }

  if (sub === 'config') {
    const updated = await repo.upsertConfig(
      {
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        xpReward: interaction.options.getInteger('xp_reward') ?? undefined,
        bucksReward: interaction.options.getInteger('bucks_reward') ?? undefined,
        cooldownHours: interaction.options.getInteger('cooldown_hours') ?? undefined,
        requireApproval: interaction.options.getBoolean('require_approval') ?? undefined,
        stickyLauncher: interaction.options.getBoolean('sticky_launcher') ?? undefined,
      },
      interaction.guild.name,
    );
    await interaction.editReply(
      `◈ Updated Showcase Config — Bounty: **+${updated.xpReward} XP / +${updated.bucksReward} B$**, ` +
        `Cooldown: **${updated.cooldownHours}h**, Approval: \`${updated.requireApproval ? 'ON' : 'OFF'}\`, ` +
        `Sticky: \`${updated.stickyLauncher ? 'ON' : 'OFF'}\`.`,
    );
  }
};

export const projectsCommand: Command = {
  data: projectsDefinition,
  execute: handleProjects,
};
