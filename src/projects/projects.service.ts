import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Guild,
  Message,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
  type TextBasedChannel,
} from 'discord.js';
import { EconomyRepository } from '../economy/repositories/economy.repository.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { LearningRepository } from '../learning/learning.repository.js';
import { logger } from '../shared/logger.js';
import { isStaffOrNightMod } from '../shared/permissions.js';
import { ProjectsRepository } from './projects.repository.js';
import {
  normalizeProjectUrl,
  type GitHubRepoMetadata,
  type ProjectShowcase,
  type ProjectShowcaseConfig,
} from './types.js';

export async function fetchGitHubRepoMetadata(
  owner: string,
  repo: string,
): Promise<GitHubRepoMetadata | null> {
  const headers: Record<string, string> = {
    'User-Agent': 'ChiefMeow-IITJ-Bot',
    Accept: 'application/vnd.github+json',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { headers, signal: AbortSignal.timeout(5000) },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      stargazers_count?: number;
      language?: string | null;
      owner?: { avatar_url?: string | null };
    };
    return {
      stars: typeof json.stargazers_count === 'number' ? json.stargazers_count : 0,
      language: typeof json.language === 'string' ? json.language : null,
      ownerAvatarUrl:
        typeof json.owner?.avatar_url === 'string' ? json.owner.avatar_url : null,
    };
  } catch {
    return null;
  }
}

export function buildProjectShowcaseEmbed(project: ProjectShowcase): EmbedBuilder {
  const color =
    project.status === 'published'
      ? 0x00e5ff
      : project.status === 'pending'
        ? 0xf59e0b
        : 0xf43f5e;

  const githubFieldVal =
    project.githubStars !== null || project.githubLanguage
      ? `\`★ ${project.githubStars ?? 0} · ${project.githubLanguage ?? 'Repo'}\``
      : `[Open Link](${project.projectUrl})`;

  const bountyFieldVal =
    project.status === 'pending'
      ? '`Pending Review`'
      : project.status === 'rejected'
        ? '`Rejected`'
        : project.rewardsGranted
          ? `\`+${project.xpAwarded} XP · +${project.bucksAwarded} B$\``
          : '`Cooldown Active`';

  const embed = new EmbedBuilder()
    .setAuthor({
      name: `NETWORK SHOWCASE · BUILD #${String(project.id).padStart(2, '0')}`,
    })
    .setTitle(project.title.slice(0, 220).toUpperCase())
    .setURL(project.projectUrl)
    .setColor(color)
    .setDescription(`> ${project.summary.slice(0, 1000)}`)
    .addFields(
      { name: '▸ STACK', value: `\`${project.stack.slice(0, 100)}\``, inline: true },
      { name: '◉ GITHUB / LINK', value: githubFieldVal, inline: true },
      { name: '◈ BOUNTY', value: bountyFieldVal, inline: true },
    )
    .setFooter({
      text: `◈ BUILDER ID: ${project.userId} · ${project.upvotesCount} UPVOTE(S)`,
    })
    .setTimestamp(project.createdAt);

  if (project.githubOwnerAvatar && /^https?:\/\//i.test(project.githubOwnerAvatar)) {
    embed.setThumbnail(project.githubOwnerAvatar);
  }
  if (project.coverImageUrl && /^https?:\/\//i.test(project.coverImageUrl)) {
    embed.setImage(project.coverImageUrl);
  }

  return embed;
}

export function buildProjectShowcaseComponents(
  project: ProjectShowcase,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons: ButtonBuilder[] = [
    new ButtonBuilder()
      .setLabel('▸ Open Project')
      .setStyle(ButtonStyle.Link)
      .setURL(project.projectUrl),
    new ButtonBuilder()
      .setCustomId(`projects:upvote:${project.id}`)
      .setLabel(`◈ Upvote (${project.upvotesCount})`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(project.status !== 'published'),
  ];

  if (project.status === 'pending') {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`projects:approve:${project.id}`)
        .setLabel('◈ Approve')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`projects:reject:${project.id}`)
        .setLabel('■ Reject')
        .setStyle(ButtonStyle.Danger),
    );
  }

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)];
}

export function buildStickyLauncherEmbed(
  stats: { totalBuilds: number; totalUpvotes: number },
  config: ProjectShowcaseConfig,
): EmbedBuilder {
  return new EmbedBuilder()
    .setAuthor({ name: 'NETWORK REGISTRY · PROJECT SHOWCASE' })
    .setTitle('◈ PROJECT SHOWCASE · SUBMIT YOUR BUILD')
    .setColor(0x00e5ff)
    .setDescription(
      '> Ship a real project, tool, or open-source repo to earn XP and `B$` bounties, spawn a feedback thread, and collect community upvotes.',
    )
    .addFields(
      { name: '◉ BUILDS SHIPPED', value: `\`${stats.totalBuilds}\``, inline: true },
      { name: '▸ TOTAL UPVOTES', value: `\`${stats.totalUpvotes}\``, inline: true },
      {
        name: '◈ BOUNTY',
        value: `\`+${config.xpReward} XP · +${config.bucksReward} B$\``,
        inline: true,
      },
    )
    .setFooter({
      text: `◈ COOLDOWN: ${config.cooldownHours}H · ONE SUBMISSION PER UNIQUE URL`,
    })
    .setTimestamp();
}

export function buildStickyLauncherComponents(): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('projects:open_modal')
        .setLabel('▸ Submit Project')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('projects:my_builds')
        .setLabel('◉ My Builds')
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
}

const stickyLauncherTimers = new Map<string, NodeJS.Timeout>();
const launcherRepostInFlight = new Set<string>();

export class ProjectsService {
  private readonly repo: ProjectsRepository;
  private readonly learningRepo: LearningRepository;
  private readonly economyRepo: EconomyRepository;

  constructor(
    repo: ProjectsRepository = new ProjectsRepository(),
    learningRepo: LearningRepository = new LearningRepository(),
    economyRepo: EconomyRepository = new EconomyRepository(),
  ) {
    this.repo = repo;
    this.learningRepo = learningRepo;
    this.economyRepo = economyRepo;
  }

  async deployLauncher(
    guild: Guild,
    channel: TextBasedChannel,
    options?: Partial<{
      xpReward: number;
      bucksReward: number;
      cooldownHours: number;
      requireApproval: boolean;
      stickyLauncher: boolean;
    }>,
  ): Promise<ProjectShowcaseConfig> {
    if (!('send' in channel) || typeof channel.send !== 'function') {
      throw new Error('Target channel does not support sending messages.');
    }

    const config = await this.repo.upsertConfig(
      {
        guildId: guild.id,
        channelId: (channel as { id: string }).id,
        ...options,
      },
      guild.name,
    );

    const stats = await this.repo.getGuildAggregateStats(guild.id);
    const msg = await channel.send({
      embeds: [buildStickyLauncherEmbed(stats, config)],
      components: buildStickyLauncherComponents(),
    });

    return this.repo.upsertConfig(
      {
        guildId: guild.id,
        channelId: config.channelId,
        launcherMessageId: msg.id,
      },
      guild.name,
    );
  }

  private async grantBountyIfEligible(
    guildId: string,
    project: ProjectShowcase,
    config: ProjectShowcaseConfig,
  ): Promise<{ project: ProjectShowcase; bountyGranted: boolean }> {
    if (project.rewardsGranted) {
      return { project, bountyGranted: false };
    }

    const onCooldown = await this.repo.hasClaimedBountyWithinCooldown(
      guildId,
      project.userId,
      config.cooldownHours,
    );
    if (onCooldown) {
      return { project, bountyGranted: false };
    }

    const updated = await this.repo.markRewardsGranted(
      guildId,
      project.id,
      config.xpReward,
      config.bucksReward,
    );

    if (config.xpReward > 0) {
      await this.learningRepo.addMemberXp(guildId, project.userId, config.xpReward);
    }
    if (config.bucksReward > 0) {
      await this.economyRepo
        .adminAdjust(
          guildId,
          'SYSTEM_PROJECTS',
          project.userId,
          BigInt(config.bucksReward),
          'ADD',
          `Project Showcase #${project.id} bounty`,
        )
        .catch((err) =>
          logger.warn('[PROJECTS] Failed to credit Bucks bounty', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
    }

    return { project: updated, bountyGranted: true };
  }

  async submitProject(params: {
    guild: Guild;
    userId: string;
    fallbackChannelId: string;
    title: string;
    stack: string;
    projectUrl: string;
    summary: string;
    coverImageUrl?: string | null;
  }): Promise<{ project: ProjectShowcase; bountyGranted: boolean }> {
    const { url, normalizedUrl, githubRepo } = normalizeProjectUrl(params.projectUrl);

    const duplicate = await this.repo.findByNormalizedUrl(params.guild.id, normalizedUrl);
    if (duplicate) {
      throw new Error(
        `Duplicate project URL: **${duplicate.title}** (#${duplicate.id}) already registered this link.`,
      );
    }

    const existingCfg = await this.repo.getConfig(params.guild.id);
    const config =
      existingCfg ??
      (await this.repo.upsertConfig(
        { guildId: params.guild.id, channelId: params.fallbackChannelId },
        params.guild.name,
      ));

    const ghMeta = githubRepo
      ? await fetchGitHubRepoMetadata(githubRepo.owner, githubRepo.repo)
      : null;

    const initialStatus = config.requireApproval ? 'pending' : 'published';
    let project = await this.repo.createProject(
      {
        guildId: params.guild.id,
        userId: params.userId,
        channelId: config.channelId,
        title: params.title.trim().slice(0, 150),
        stack: params.stack.trim().slice(0, 100),
        projectUrl: url,
        normalizedUrl,
        summary: params.summary.trim().slice(0, 1000),
        coverImageUrl:
          params.coverImageUrl && /^https?:\/\//i.test(params.coverImageUrl.trim())
            ? params.coverImageUrl.trim()
            : null,
        githubStars: ghMeta?.stars ?? null,
        githubLanguage: ghMeta?.language ?? null,
        githubOwnerAvatar: ghMeta?.ownerAvatarUrl ?? null,
        status: initialStatus,
      },
      params.guild.name,
    );

    let bountyGranted = false;
    if (project.status === 'published') {
      const bountyRes = await this.grantBountyIfEligible(params.guild.id, project, config);
      project = bountyRes.project;
      bountyGranted = bountyRes.bountyGranted;
    }

    const ch = await params.guild.channels.fetch(config.channelId).catch(() => null);
    if (ch && 'send' in ch && typeof ch.send === 'function') {
      const textChannel = ch as unknown as TextBasedChannel & {
        send: (data: unknown) => Promise<{
          id: string;
          startThread?: (opts: { name: string; autoArchiveDuration?: number }) => Promise<{
            id: string;
            send?: (d: unknown) => Promise<unknown>;
          }>;
        }>;
      };
      const sent = await textChannel.send({
        embeds: [buildProjectShowcaseEmbed(project)],
        components: buildProjectShowcaseComponents(project),
      });

      let threadId: string | null = null;
      if (project.status === 'published' && typeof sent.startThread === 'function') {
        const thread = await sent
          .startThread({
            name: `▸ Feedback & Collab · ${project.title.slice(0, 70)}`,
            autoArchiveDuration: 1440,
          })
          .catch(() => null);
        if (thread) {
          threadId = thread.id;
          if (typeof thread.send === 'function') {
            await thread
              .send({
                content: `◈ Feedback, code reviews, and collab requests for <@${project.userId}>'s **${project.title}** belong here.`,
              })
              .catch(() => {});
          }
        }
      }

      await this.repo.attachDiscordIds(project.id, sent.id, threadId);
      project.messageId = sent.id;
      project.threadId = threadId;

      if (config.stickyLauncher) {
        await this.repostStickyLauncherAtBottom(params.guild);
      }
    }

    return { project, bountyGranted };
  }

  async approveProject(guild: Guild, projectId: number): Promise<{
    project: ProjectShowcase;
    bountyGranted: boolean;
  }> {
    const existing = await this.repo.getProjectById(guild.id, projectId);
    if (!existing) throw new Error(`Project #${projectId} not found.`);
    if (existing.status === 'published') {
      return { project: existing, bountyGranted: false };
    }

    let project = await this.repo.updateStatus(guild.id, projectId, 'published');
    const config = await this.repo.getConfig(guild.id);
    let bountyGranted = false;
    if (config) {
      const bountyRes = await this.grantBountyIfEligible(guild.id, project, config);
      project = bountyRes.project;
      bountyGranted = bountyRes.bountyGranted;
    }

    if (project.messageId) {
      const ch = await guild.channels.fetch(project.channelId).catch(() => null);
      if (ch && 'messages' in ch) {
        const msg = await (ch as unknown as TextBasedChannel).messages
          .fetch(project.messageId)
          .catch(() => null);
        if (msg) {
          await msg
            .edit({
              embeds: [buildProjectShowcaseEmbed(project)],
              components: buildProjectShowcaseComponents(project),
            })
            .catch(() => {});
        }
      }
    }

    return { project, bountyGranted };
  }

  async rejectProject(guild: Guild, projectId: number): Promise<ProjectShowcase> {
    const project = await this.repo.updateStatus(guild.id, projectId, 'rejected');
    if (project.messageId) {
      const ch = await guild.channels.fetch(project.channelId).catch(() => null);
      if (ch && 'messages' in ch) {
        const msg = await (ch as unknown as TextBasedChannel).messages
          .fetch(project.messageId)
          .catch(() => null);
        if (msg) {
          await msg
            .edit({
              embeds: [buildProjectShowcaseEmbed(project)],
              components: buildProjectShowcaseComponents(project),
            })
            .catch(() => {});
        }
      }
    }
    return project;
  }

  scheduleStickyReposition(clientOrGuild: Client | Guild, guildId: string, delayMs = 2500): void {
    const existing = stickyLauncherTimers.get(guildId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      stickyLauncherTimers.delete(guildId);
      void this.repostStickyLauncherAtBottom(clientOrGuild, guildId).catch((err) => {
        logger.warn('[PROJECTS] Scheduled sticky launcher reposition failed', {
          guildId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    stickyLauncherTimers.set(guildId, timer);
  }

  async repostStickyLauncherAtBottom(
    clientOrGuild: Client | Guild,
    guildIdArg?: string,
  ): Promise<{ reposted: boolean; launcherMessageId?: string }> {
    const guild: Guild | undefined =
      'channels' in clientOrGuild && 'id' in clientOrGuild && !('guilds' in clientOrGuild)
        ? (clientOrGuild as Guild)
        : guildIdArg
          ? (clientOrGuild as Client).guilds.cache.get(guildIdArg)
          : undefined;

    if (!guild) return { reposted: false };
    if (launcherRepostInFlight.has(guild.id)) return { reposted: false };

    const config = await this.repo.getConfig(guild.id, true);
    if (!config) return { reposted: false };

    launcherRepostInFlight.add(guild.id);
    try {
      const ch = await guild.channels.fetch(config.channelId).catch(() => null);
      if (!ch || !('send' in ch) || typeof ch.send !== 'function') {
        return { reposted: false };
      }
      const textChannel = ch as unknown as TextBasedChannel & {
        send: (data: unknown) => Promise<{ id: string }>;
      };

      if (config.launcherMessageId) {
        const oldMsg = await textChannel.messages?.fetch(config.launcherMessageId).catch(() => null);
        if (oldMsg && typeof oldMsg.delete === 'function') {
          await oldMsg.delete().catch(() => {});
        }
      }

      const stats = await this.repo.getGuildAggregateStats(guild.id);
      const sent = await textChannel.send({
        embeds: [buildStickyLauncherEmbed(stats, config)],
        components: buildStickyLauncherComponents(),
      });

      await this.repo.upsertConfig(
        {
          guildId: guild.id,
          channelId: config.channelId,
          launcherMessageId: sent.id,
        },
        guild.name,
      );

      return { reposted: true, launcherMessageId: sent.id };
    } finally {
      launcherRepostInFlight.delete(guild.id);
    }
  }

  async handleChannelMessageForSticky(message: Message, client: Client): Promise<void> {
    if (!message.guildId || !message.guild) return;
    const config = await this.repo.getConfig(message.guildId);
    if (!config || !config.stickyLauncher || config.channelId !== message.channelId) return;
    if (message.id === config.launcherMessageId) return;
    if (
      message.author?.id === client.user?.id &&
      message.embeds?.[0]?.title?.includes('PROJECT SHOWCASE')
    ) {
      return;
    }
    this.scheduleStickyReposition(client, message.guildId);
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;

    if (interaction.customId === 'projects:open_modal') {
      const modal = new ModalBuilder()
        .setCustomId('projects:modal:submit')
        .setTitle('Submit Project Showcase')
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('project_title')
              .setLabel('Project Title')
              .setPlaceholder('Chief Meow Bot / IITJ CGPA Tracker')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(150)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('project_stack')
              .setLabel('Tech Stack')
              .setPlaceholder('TypeScript · PostgreSQL · React')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(100)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('project_url')
              .setLabel('Project URL (https://)')
              .setPlaceholder('https://github.com/username/repo')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('project_summary')
              .setLabel('Summary')
              .setPlaceholder('What problem does it solve and how does it work?')
              .setStyle(TextInputStyle.Paragraph)
              .setMaxLength(1000)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('project_cover')
              .setLabel('Cover Image URL (Optional)')
              .setPlaceholder('https://example.com/preview.png')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
        );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.customId === 'projects:my_builds') {
      const builds = await this.repo.listUserProjects(interaction.guildId, interaction.user.id);
      const embed = new EmbedBuilder()
        .setTitle(`◈ My Builds  •  ${interaction.user.username}`)
        .setColor(0x00e5ff)
        .setDescription(
          builds.length > 0
            ? builds
                .map(
                  (b) =>
                    `**#${b.id} ${b.title}** (\`${b.status.toUpperCase()}\`) · ${b.upvotesCount} upvotes\n` +
                    `▸ [${b.projectUrl}](${b.projectUrl})`,
                )
                .join('\n\n')
            : '*You have not submitted any builds yet.*',
        );
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    if (interaction.customId.startsWith('projects:upvote:')) {
      const projectId = Number.parseInt(interaction.customId.split(':')[2] ?? '', 10);
      if (!Number.isFinite(projectId) || projectId <= 0) return;

      const { project, upvoted } = await this.repo.toggleUpvoteAtomic(
        interaction.guildId,
        projectId,
        interaction.user.id,
      );

      await interaction.update({
        embeds: [buildProjectShowcaseEmbed(project)],
        components: buildProjectShowcaseComponents(project),
      });
      await interaction.followUp({
        content: upvoted
          ? `◈ Upvoted **${project.title}** (${project.upvotesCount} total).`
          : `▸ Removed upvote from **${project.title}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (
      interaction.customId.startsWith('projects:approve:') ||
      interaction.customId.startsWith('projects:reject:')
    ) {
      const guildConfig = await new GuildConfigRepository()
        .getGuildConfig(interaction.guildId)
        .catch(() => null);
      if (!isStaffOrNightMod(interaction, guildConfig)) {
        await interaction.reply({
          content: '✕ Only authorized staff can approve or reject showcase submissions.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const isApprove = interaction.customId.startsWith('projects:approve:');
      const projectId = Number.parseInt(interaction.customId.split(':')[2] ?? '', 10);
      if (!Number.isFinite(projectId) || projectId <= 0) return;

      if (isApprove) {
        const { project, bountyGranted } = await this.approveProject(interaction.guild, projectId);
        await interaction.update({
          embeds: [buildProjectShowcaseEmbed(project)],
          components: buildProjectShowcaseComponents(project),
        });
        await interaction.followUp({
          content: bountyGranted
            ? `◈ Approved **${project.title}** and credited +${project.xpAwarded} XP / +${project.bucksAwarded} B$.`
            : `◈ Approved **${project.title}** (bounty on cooldown).`,
          flags: MessageFlags.Ephemeral,
        });
      } else {
        const project = await this.rejectProject(interaction.guild, projectId);
        await interaction.update({
          embeds: [buildProjectShowcaseEmbed(project)],
          components: buildProjectShowcaseComponents(project),
        });
        await interaction.followUp({
          content: `■ Rejected **${project.title}**.`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  }

  async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    if (interaction.customId !== 'projects:modal:submit') return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const title = interaction.fields.getTextInputValue('project_title');
    const stack = interaction.fields.getTextInputValue('project_stack');
    const projectUrl = interaction.fields.getTextInputValue('project_url');
    const summary = interaction.fields.getTextInputValue('project_summary');
    const coverImageUrl = interaction.fields.getTextInputValue('project_cover');

    const { project, bountyGranted } = await this.submitProject({
      guild: interaction.guild,
      userId: interaction.user.id,
      fallbackChannelId: interaction.channelId ?? '',
      title,
      stack,
      projectUrl,
      summary,
      coverImageUrl,
    });

    const note =
      project.status === 'pending'
        ? 'Submitted for staff review.'
        : bountyGranted
          ? `Credited **+${project.xpAwarded} XP** & **+${project.bucksAwarded} B$**.`
          : 'Published! (Bounty on cooldown.)';

    await interaction.editReply(
      `◈ Project **#${project.id} ${project.title}** submitted! ${note}`,
    );
  }
}
