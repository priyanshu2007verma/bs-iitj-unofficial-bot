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
import { logger } from '../shared/logger.js';
import { SocialsRepository } from './socials.repository.js';
import {
  normalizeGitHubInput,
  normalizeLinkedInInput,
  SOCIALS_PAGE_SIZE,
  type GitHubEnrichmentMetadata,
  type GuildSocialDirectoryPanel,
  type MemberSocialProfile,
  type SocialPlatform,
} from './types.js';

export async function fetchGitHubProfileMetadata(
  username: string,
): Promise<GitHubEnrichmentMetadata | null> {
  const headers: Record<string, string> = {
    'User-Agent': 'ChiefMeow-IITJ-Bot',
    Accept: 'application/vnd.github+json',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      avatar_url?: string | null;
      name?: string | null;
      bio?: string | null;
      public_repos?: number | null;
      followers?: number | null;
    };

    return {
      avatarUrl: typeof json.avatar_url === 'string' ? json.avatar_url : null,
      name: typeof json.name === 'string' && json.name.trim() ? json.name.trim().slice(0, 120) : null,
      bio: typeof json.bio === 'string' && json.bio.trim() ? json.bio.trim().slice(0, 500) : null,
      publicRepos: typeof json.public_repos === 'number' ? json.public_repos : null,
      followers: typeof json.followers === 'number' ? json.followers : null,
      enrichedAt: new Date(),
    };
  } catch {
    return null;
  }
}

export function paginateSocialProfiles(
  profiles: MemberSocialProfile[],
  platform: SocialPlatform,
  requestedPage = 1,
): {
  items: MemberSocialProfile[];
  totalIndexed: number;
  page: number;
  totalPages: number;
} {
  const filtered =
    platform === 'github'
      ? profiles.filter((p) => Boolean(p.githubUsername && p.githubUrl))
      : profiles.filter((p) => Boolean(p.linkedinSlug && p.linkedinUrl));

  const totalIndexed = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalIndexed / SOCIALS_PAGE_SIZE));
  const page = Math.min(Math.max(1, requestedPage), totalPages);
  const start = (page - 1) * SOCIALS_PAGE_SIZE;
  return {
    items: filtered.slice(start, start + SOCIALS_PAGE_SIZE),
    totalIndexed,
    page,
    totalPages,
  };
}

export function buildGitHubDirectoryEmbed(
  profiles: MemberSocialProfile[],
  requestedPage = 1,
  panelConfig?: GuildSocialDirectoryPanel | null,
): { embed: EmbedBuilder; page: number; totalPages: number } {
  const { items, totalIndexed, page, totalPages } = paginateSocialProfiles(
    profiles,
    'github',
    requestedPage,
  );

  const githubProfiles = profiles.filter((p) => Boolean(p.githubUsername && p.githubUrl));
  const totalRepos = githubProfiles.reduce(
    (sum, p) => sum + (p.githubPublicRepos ?? 0),
    0,
  );
  const latestWithAvatar = githubProfiles.find((p) => Boolean(p.githubAvatarUrl));

  const lines =
    items.length > 0
      ? items.map((p) => {
          const telemetry =
            p.githubPublicRepos !== null
              ? ` · \`${p.githubPublicRepos} repos · ${p.githubFollowers ?? 0} followers\``
              : '';
          const stack = p.headline ? ` · \`${p.headline.slice(0, 50)}\`` : '';
          return `▸ <@${p.userId}> · [@${p.githubUsername}](${p.githubUrl})${telemetry}${stack}`;
        })
      : ['*No GitHub profiles linked yet. Click **▸ Link / Update GitHub** below to join.*'];

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'NETWORK REGISTRY · GITHUB' })
    .setTitle('◈ GITHUB BUILDERS DIRECTORY')
    .setColor(0x00e5ff)
    .setDescription(lines.join('\n'))
    .addFields(
      { name: '◉ INDEXED', value: `\`${totalIndexed} Builders\``, inline: true },
      {
        name: '▸ TARGET ROLE',
        value: panelConfig?.targetRoleId ? `<@&${panelConfig.targetRoleId}>` : 'All Members',
        inline: true,
      },
      { name: '◈ STATS', value: `\`${totalRepos} Total Repos\``, inline: true },
    )
    .setFooter({
      text: `◈ PAGE ${page}/${totalPages} · CLICK BELOW OR RUN /socials TO LINK`,
    })
    .setTimestamp();

  if (latestWithAvatar?.githubAvatarUrl) {
    embed.setThumbnail(latestWithAvatar.githubAvatarUrl);
  }

  return { embed, page, totalPages };
}

export function buildLinkedInDirectoryEmbed(
  profiles: MemberSocialProfile[],
  requestedPage = 1,
  panelConfig?: GuildSocialDirectoryPanel | null,
): { embed: EmbedBuilder; page: number; totalPages: number } {
  const { items, totalIndexed, page, totalPages } = paginateSocialProfiles(
    profiles,
    'linkedin',
    requestedPage,
  );

  const dualLinkedCount = profiles.filter(
    (p) => Boolean(p.githubUrl && p.linkedinUrl),
  ).length;

  const lines =
    items.length > 0
      ? items.map((p) => {
          const track = p.headline ? ` · \`${p.headline.slice(0, 55)}\`` : '';
          return `▸ <@${p.userId}> · [/in/${p.linkedinSlug}](${p.linkedinUrl})${track}`;
        })
      : ['*No LinkedIn profiles linked yet. Click **▸ Link / Update LinkedIn** below to join.*'];

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'NETWORK REGISTRY · LINKEDIN' })
    .setTitle('◈ LINKEDIN NETWORK DIRECTORY')
    .setColor(0x3b82f6)
    .setDescription(lines.join('\n'))
    .addFields(
      { name: '◉ INDEXED', value: `\`${totalIndexed} Profiles\``, inline: true },
      {
        name: '▸ TARGET ROLE',
        value: panelConfig?.targetRoleId ? `<@&${panelConfig.targetRoleId}>` : 'All Members',
        inline: true,
      },
      { name: '◈ STATS', value: `\`${dualLinkedCount} Dual-Linked\``, inline: true },
    )
    .setFooter({
      text: `◈ PAGE ${page}/${totalPages} · CLICK BELOW OR RUN /socials TO LINK`,
    })
    .setTimestamp();

  return { embed, page, totalPages };
}

export function buildDirectoryPanelComponents(
  platform: SocialPlatform,
  page: number,
  totalPages: number,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons: ButtonBuilder[] = [
    new ButtonBuilder()
      .setCustomId(
        platform === 'github' ? 'socials:open_github_modal' : 'socials:open_linkedin_modal',
      )
      .setLabel(platform === 'github' ? '▸ Link / Update GitHub' : '▸ Link / Update LinkedIn')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('socials:my_card')
      .setLabel('◉ My Profile Card')
      .setStyle(ButtonStyle.Secondary),
  ];

  if (totalPages > 1) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`socials:page:${platform}:${page - 1}`)
        .setLabel('◂ Prev')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(`socials:page:${platform}:${page + 1}`)
        .setLabel('Next ▸')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages),
    );
  }

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)];
}

export function buildMyProfileCardEmbed(
  username: string,
  profile: MemberSocialProfile | null,
): EmbedBuilder {
  const displayName = profile?.githubName || username;
  const linkParts: string[] = [];
  if (profile?.githubUrl) linkParts.push(`[@${profile.githubUsername}](${profile.githubUrl})`);
  if (profile?.linkedinUrl) linkParts.push(`[/in/${profile.linkedinSlug}](${profile.linkedinUrl})`);

  const brief =
    profile?.headline || profile?.githubBio || 'No bio or headline linked yet.';

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'BUILDER TELEMETRY · PROFILE CARD' })
    .setTitle(`◈ ${displayName.toUpperCase()}`)
    .setColor(0x00e5ff)
    .setDescription(`> ${brief.slice(0, 300)}`)
    .addFields(
      {
        name: '◉ REPOS',
        value: `\`${profile?.githubPublicRepos ?? 0}\``,
        inline: true,
      },
      {
        name: '▸ FOLLOWERS',
        value: `\`${profile?.githubFollowers ?? 0}\``,
        inline: true,
      },
      {
        name: '◈ LINKS',
        value: linkParts.length > 0 ? linkParts.join(' · ') : '*None linked*',
        inline: true,
      },
    );

  if (profile?.githubAvatarUrl) {
    embed.setThumbnail(profile.githubAvatarUrl);
  }

  return embed;
}

export const buildMySocialCardEmbed = buildMyProfileCardEmbed;

export function buildNewBuilderSpotlightEmbed(profile: MemberSocialProfile): EmbedBuilder {
  const links: string[] = [];
  if (profile.githubUrl) links.push(`GitHub: [@${profile.githubUsername}](${profile.githubUrl})`);
  if (profile.linkedinUrl) links.push(`LinkedIn: [/in/${profile.linkedinSlug}](${profile.linkedinUrl})`);

  const embed = new EmbedBuilder()
    .setAuthor({ name: 'NETWORK REGISTRY · NEW ENTRY' })
    .setTitle('◈ NEW BUILDER INDEXED')
    .setColor(0x10b981)
    .setDescription(
      `▸ <@${profile.userId}> joined the directory\n` +
        (profile.headline ? `> \`${profile.headline}\`\n\n` : '\n') +
        links.join('  •  '),
    )
    .setTimestamp();

  if (profile.githubAvatarUrl) {
    embed.setThumbnail(profile.githubAvatarUrl);
  }
  if (profile.githubPublicRepos !== null) {
    embed.addFields(
      { name: '◉ REPOS', value: `\`${profile.githubPublicRepos}\``, inline: true },
      { name: '▸ FOLLOWERS', value: `\`${profile.githubFollowers ?? 0}\``, inline: true },
    );
  }

  return embed;
}

const stickyDebounceTimers = new Map<string, NodeJS.Timeout>();
const repostInFlight = new Set<string>();

export class SocialsService {
  private readonly repo: SocialsRepository;

  constructor(repo: SocialsRepository = new SocialsRepository()) {
    this.repo = repo;
  }

  async deployPanels(
    guild: Guild,
    channel: TextBasedChannel,
    options?: { targetRoleId?: string | null; announceNewLinks?: boolean },
  ): Promise<{
    githubMessageId: string;
    linkedinMessageId: string;
  }> {
    if (!('send' in channel) || typeof channel.send !== 'function') {
      throw new Error('Target channel does not support sending messages.');
    }

    const existingCfg = await this.repo.getPanelConfig(guild.id);
    const panelCfg = await this.repo.upsertPanelConfig(
      {
        guildId: guild.id,
        channelId: (channel as { id: string }).id,
        targetRoleId:
          options?.targetRoleId !== undefined
            ? options.targetRoleId
            : (existingCfg?.targetRoleId ?? null),
        announceNewLinks:
          options?.announceNewLinks !== undefined
            ? options.announceNewLinks
            : (existingCfg?.announceNewLinks ?? true),
      },
      guild.name,
    );

    const profiles = await this.repo.listProfiles(guild.id);
    const gh = buildGitHubDirectoryEmbed(profiles, 1, panelCfg);
    const li = buildLinkedInDirectoryEmbed(profiles, 1, panelCfg);

    const ghMsg = await channel.send({
      embeds: [gh.embed],
      components: buildDirectoryPanelComponents('github', gh.page, gh.totalPages),
    });
    const liMsg = await channel.send({
      embeds: [li.embed],
      components: buildDirectoryPanelComponents('linkedin', li.page, li.totalPages),
    });

    await this.repo.upsertPanelConfig(
      {
        guildId: guild.id,
        channelId: (channel as { id: string }).id,
        githubMessageId: ghMsg.id,
        linkedinMessageId: liMsg.id,
        targetRoleId: panelCfg.targetRoleId,
        announceNewLinks: panelCfg.announceNewLinks,
      },
      guild.name,
    );

    return { githubMessageId: ghMsg.id, linkedinMessageId: liMsg.id };
  }

  async saveProfileAndRefresh(params: {
    guild: Guild;
    userId: string;
    githubInput?: string | null;
    linkedinInput?: string | null;
    headline?: string | null;
  }): Promise<MemberSocialProfile> {
    const gh = params.githubInput ? normalizeGitHubInput(params.githubInput) : undefined;
    const li = params.linkedinInput ? normalizeLinkedInInput(params.linkedinInput) : undefined;
    const meta = gh ? await fetchGitHubProfileMetadata(gh.username) : null;

    const { profile, isNewGitHub, isNewLinkedIn } = await this.repo.upsertProfile(
      {
        guildId: params.guild.id,
        userId: params.userId,
        githubUsername: gh?.username,
        githubUrl: gh?.url,
        githubAvatarUrl: meta ? meta.avatarUrl : undefined,
        githubName: meta ? meta.name : undefined,
        githubBio: meta ? meta.bio : undefined,
        githubPublicRepos: meta ? meta.publicRepos : undefined,
        githubFollowers: meta ? meta.followers : undefined,
        lastEnrichedAt: meta ? meta.enrichedAt : undefined,
        linkedinSlug: li?.slug,
        linkedinUrl: li?.url,
        headline: params.headline,
      },
      params.guild.name,
    );

    if (isNewGitHub || isNewLinkedIn) {
      const panelCfg = await this.repo.getPanelConfig(params.guild.id);
      if (panelCfg?.targetRoleId && panelCfg.announceNewLinks) {
        const ch = await params.guild.channels.fetch(panelCfg.channelId).catch(() => null);
        if (ch && 'send' in ch && typeof ch.send === 'function') {
          await (ch as unknown as { send: (d: unknown) => Promise<unknown> })
            .send({
              content: `<@&${panelCfg.targetRoleId}>`,
              embeds: [buildNewBuilderSpotlightEmbed(profile)],
              allowedMentions: { roles: [panelCfg.targetRoleId] },
            })
            .catch(() => {});
        }
      }
    }

    await this.refreshLivePanels(params.guild);

    return profile;
  }

  async enrichAllProfiles(guildId: string): Promise<number> {
    const profiles = await this.repo.listProfiles(guildId);
    let updated = 0;
    for (const p of profiles) {
      if (!p.githubUsername) continue;
      const meta = await fetchGitHubProfileMetadata(p.githubUsername);
      if (!meta) continue;
      await this.repo.upsertProfile({
        guildId,
        userId: p.userId,
        githubAvatarUrl: meta.avatarUrl,
        githubName: meta.name,
        githubBio: meta.bio,
        githubPublicRepos: meta.publicRepos,
        githubFollowers: meta.followers,
        lastEnrichedAt: meta.enrichedAt,
      });
      updated++;
    }
    return updated;
  }

  scheduleStickyReposition(clientOrGuild: Client | Guild, guildId: string, delayMs = 2500): void {
    const existingTimer = stickyDebounceTimers.get(guildId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      stickyDebounceTimers.delete(guildId);
      void this.repostStickyPanelsAtBottom(clientOrGuild, guildId).catch((err) => {
        logger.warn('[SOCIALS] Scheduled sticky panel reposition failed', {
          guildId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, delayMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    stickyDebounceTimers.set(guildId, timer);
  }

  async repostStickyPanelsAtBottom(
    clientOrGuild: Client | Guild,
    guildIdArg?: string,
  ): Promise<{ reposted: boolean; githubMessageId?: string; linkedinMessageId?: string }> {
    const guild: Guild | undefined =
      'channels' in clientOrGuild && 'id' in clientOrGuild && !('guilds' in clientOrGuild)
        ? (clientOrGuild as Guild)
        : guildIdArg
          ? (clientOrGuild as Client).guilds.cache.get(guildIdArg)
          : undefined;

    if (!guild) return { reposted: false };
    if (repostInFlight.has(guild.id)) return { reposted: false };

    const panelCfg = await this.repo.getPanelConfig(guild.id, true);
    if (!panelCfg) return { reposted: false };

    repostInFlight.add(guild.id);
    try {
      const channel = await guild.channels.fetch(panelCfg.channelId).catch(() => null);
      if (!channel || !('send' in channel) || typeof channel.send !== 'function') {
        return { reposted: false };
      }
      const textChannel = channel as unknown as TextBasedChannel & {
        send: (data: unknown) => Promise<{ id: string }>;
      };

      // Delete old panels gracefully (ignoring 10008 Unknown Message)
      for (const oldId of [panelCfg.githubMessageId, panelCfg.linkedinMessageId]) {
        if (!oldId) continue;
        const oldMsg = await textChannel.messages?.fetch(oldId).catch(() => null);
        if (oldMsg && typeof oldMsg.delete === 'function') {
          await oldMsg.delete().catch(() => {});
        }
      }

      const profiles = await this.repo.listProfiles(guild.id);
      const gh = buildGitHubDirectoryEmbed(profiles, 1, panelCfg);
      const li = buildLinkedInDirectoryEmbed(profiles, 1, panelCfg);

      const newGhMsg = await textChannel.send({
        embeds: [gh.embed],
        components: buildDirectoryPanelComponents('github', gh.page, gh.totalPages),
      });
      const newLiMsg = await textChannel.send({
        embeds: [li.embed],
        components: buildDirectoryPanelComponents('linkedin', li.page, li.totalPages),
      });

      await this.repo.upsertPanelConfig(
        {
          guildId: guild.id,
          channelId: panelCfg.channelId,
          githubMessageId: newGhMsg.id,
          linkedinMessageId: newLiMsg.id,
          targetRoleId: panelCfg.targetRoleId,
          announceNewLinks: panelCfg.announceNewLinks,
          stickyBottom: panelCfg.stickyBottom,
        },
        guild.name,
      );

      return {
        reposted: true,
        githubMessageId: newGhMsg.id,
        linkedinMessageId: newLiMsg.id,
      };
    } finally {
      repostInFlight.delete(guild.id);
    }
  }

  async handleChannelMessageForSticky(message: Message, client: Client): Promise<void> {
    if (!message.guildId || !message.guild) return;
    const panelCfg = await this.repo.getPanelConfig(message.guildId);
    if (!panelCfg || !panelCfg.stickyBottom || panelCfg.channelId !== message.channelId) {
      return;
    }
    if (
      message.id === panelCfg.githubMessageId ||
      message.id === panelCfg.linkedinMessageId
    ) {
      return;
    }
    // Ignore messages authored by our own bot when it's posting directory panels
    if (message.author?.id === client.user?.id && message.embeds?.[0]?.title?.includes('DIRECTORY')) {
      return;
    }
    this.scheduleStickyReposition(client, message.guildId);
  }

  async refreshLivePanels(guild: Guild): Promise<{ refreshed: boolean }> {
    const panelCfg = await this.repo.getPanelConfig(guild.id);
    if (!panelCfg) return { refreshed: false };

    if (panelCfg.stickyBottom) {
      const res = await this.repostStickyPanelsAtBottom(guild);
      return { refreshed: res.reposted };
    }

    const channel = await guild.channels.fetch(panelCfg.channelId).catch(() => null);
    if (!channel || !('messages' in channel)) {
      return { refreshed: false };
    }

    const profiles = await this.repo.listProfiles(guild.id);
    const gh = buildGitHubDirectoryEmbed(profiles, 1, panelCfg);
    const li = buildLinkedInDirectoryEmbed(profiles, 1, panelCfg);

    const msgs = (channel as unknown as TextBasedChannel).messages;

    if (panelCfg.githubMessageId) {
      const ghMsg = await msgs.fetch(panelCfg.githubMessageId).catch(() => null);
      if (ghMsg) {
        await ghMsg
          .edit({
            embeds: [gh.embed],
            components: buildDirectoryPanelComponents('github', gh.page, gh.totalPages),
          })
          .catch((err) =>
            logger.warn('[SOCIALS] Failed to edit GitHub directory panel', {
              error: err instanceof Error ? err.message : String(err),
            }),
          );
      }
    }

    if (panelCfg.linkedinMessageId) {
      const liMsg = await msgs.fetch(panelCfg.linkedinMessageId).catch(() => null);
      if (liMsg) {
        await liMsg
          .edit({
            embeds: [li.embed],
            components: buildDirectoryPanelComponents('linkedin', li.page, li.totalPages),
          })
          .catch((err) =>
            logger.warn('[SOCIALS] Failed to edit LinkedIn directory panel', {
              error: err instanceof Error ? err.message : String(err),
            }),
          );
      }
    }

    return { refreshed: true };
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;

    if (interaction.customId === 'socials:open_github_modal') {
      const modal = new ModalBuilder()
        .setCustomId('socials:modal:github')
        .setTitle('Link GitHub Profile')
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('github_input')
              .setLabel('GitHub Username or Profile URL')
              .setPlaceholder('octocat or https://github.com/octocat')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('headline_input')
              .setLabel('Short Stack / Headline (Optional)')
              .setPlaceholder('TypeScript · Rust · AI Systems')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(120)
              .setRequired(false),
          ),
        );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.customId === 'socials:open_linkedin_modal') {
      const modal = new ModalBuilder()
        .setCustomId('socials:modal:linkedin')
        .setTitle('Link LinkedIn Profile')
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('linkedin_input')
              .setLabel('LinkedIn /in/ URL or Slug')
              .setPlaceholder('john-doe or https://www.linkedin.com/in/john-doe')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('headline_input')
              .setLabel('Short Track / Headline (Optional)')
              .setPlaceholder('IITJ BS · ML Intern')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(120)
              .setRequired(false),
          ),
        );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.customId === 'socials:my_card') {
      const profile = await this.repo.getProfile(interaction.guildId, interaction.user.id);
      await interaction.reply({
        embeds: [buildMyProfileCardEmbed(interaction.user.username, profile)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId.startsWith('socials:page:')) {
      const parts = interaction.customId.split(':');
      const platform = parts[2] as SocialPlatform;
      const requestedPage = Number.parseInt(parts[3] ?? '1', 10) || 1;
      const [profiles, panelCfg] = await Promise.all([
        this.repo.listProfiles(interaction.guildId),
        this.repo.getPanelConfig(interaction.guildId),
      ]);
      const rendered =
        platform === 'github'
          ? buildGitHubDirectoryEmbed(profiles, requestedPage, panelCfg)
          : buildLinkedInDirectoryEmbed(profiles, requestedPage, panelCfg);

      await interaction.update({
        embeds: [rendered.embed],
        components: buildDirectoryPanelComponents(platform, rendered.page, rendered.totalPages),
      });
    }
  }

  async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const headlineRaw = interaction.fields.getTextInputValue('headline_input').trim();
    const headline = headlineRaw.length > 0 ? headlineRaw.slice(0, 120) : undefined;

    if (interaction.customId === 'socials:modal:github') {
      const rawGh = interaction.fields.getTextInputValue('github_input');
      const saved = await this.saveProfileAndRefresh({
        guild: interaction.guild,
        userId: interaction.user.id,
        githubInput: rawGh,
        headline,
      });
      await interaction.editReply({
        content: `◈ Linked GitHub: [@${saved.githubUsername}](${saved.githubUrl})`,
        embeds: [buildMyProfileCardEmbed(interaction.user.username, saved)],
      });
      return;
    }

    if (interaction.customId === 'socials:modal:linkedin') {
      const rawLi = interaction.fields.getTextInputValue('linkedin_input');
      const saved = await this.saveProfileAndRefresh({
        guild: interaction.guild,
        userId: interaction.user.id,
        linkedinInput: rawLi,
        headline,
      });
      await interaction.editReply({
        content: `◈ Linked LinkedIn: [/in/${saved.linkedinSlug}](${saved.linkedinUrl})`,
        embeds: [buildMyProfileCardEmbed(interaction.user.username, saved)],
      });
    }
  }
}
