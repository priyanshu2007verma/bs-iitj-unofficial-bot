import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  Guild,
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
  type MemberSocialProfile,
  type SocialPlatform,
} from './types.js';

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
): { embed: EmbedBuilder; page: number; totalPages: number } {
  const { items, totalIndexed, page, totalPages } = paginateSocialProfiles(
    profiles,
    'github',
    requestedPage,
  );

  const lines =
    items.length > 0
      ? items.map((p) => {
          const stack = p.headline ? ` · \`${p.headline.slice(0, 60)}\`` : '';
          return `▸ <@${p.userId}> — [@${p.githubUsername}](${p.githubUrl})${stack}`;
        })
      : ['*No GitHub profiles linked yet. Click **▸ Link GitHub** below to join the roster.*'];

  const embed = new EmbedBuilder()
    .setAuthor({ name: `BUILDERS ROSTER · ${totalIndexed} INDEXED` })
    .setTitle('◈ GITHUB BUILDERS DIRECTORY')
    .setColor(0x00e5ff)
    .setDescription(lines.join('\n'))
    .setFooter({
      text: `◈ PAGE ${page}/${totalPages} · CLICK BELOW OR RUN /socials TO LINK`,
    })
    .setTimestamp();

  return { embed, page, totalPages };
}

export function buildLinkedInDirectoryEmbed(
  profiles: MemberSocialProfile[],
  requestedPage = 1,
): { embed: EmbedBuilder; page: number; totalPages: number } {
  const { items, totalIndexed, page, totalPages } = paginateSocialProfiles(
    profiles,
    'linkedin',
    requestedPage,
  );

  const lines =
    items.length > 0
      ? items.map((p) => {
          const track = p.headline ? ` · \`${p.headline.slice(0, 60)}\`` : '';
          return `▸ <@${p.userId}> — [/in/${p.linkedinSlug}](${p.linkedinUrl})${track}`;
        })
      : ['*No LinkedIn profiles linked yet. Click **▸ Link LinkedIn** below to join the network.*'];

  const embed = new EmbedBuilder()
    .setAuthor({ name: `PROFESSIONAL NETWORK · ${totalIndexed} INDEXED` })
    .setTitle('◈ LINKEDIN NETWORK DIRECTORY')
    .setColor(0x3b82f6)
    .setDescription(lines.join('\n'))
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
      .setLabel('◉ My Card')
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

export function buildMySocialCardEmbed(
  username: string,
  profile: MemberSocialProfile | null,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(`◈ Social Profile  •  ${username}`)
    .setColor(0x5865f2)
    .addFields(
      {
        name: '▸ GitHub',
        value: profile?.githubUrl
          ? `[@${profile.githubUsername}](${profile.githubUrl})`
          : '*Not linked*',
        inline: true,
      },
      {
        name: '▸ LinkedIn',
        value: profile?.linkedinUrl
          ? `[/in/${profile.linkedinSlug}](${profile.linkedinUrl})`
          : '*Not linked*',
        inline: true,
      },
      {
        name: '◉ Headline / Stack',
        value: profile?.headline ? `\`${profile.headline}\`` : '*Not set*',
        inline: false,
      },
    );
  return embed;
}

export class SocialsService {
  private readonly repo: SocialsRepository;

  constructor(repo: SocialsRepository = new SocialsRepository()) {
    this.repo = repo;
  }

  async deployPanels(guild: Guild, channel: TextBasedChannel): Promise<{
    githubMessageId: string;
    linkedinMessageId: string;
  }> {
    if (!('send' in channel) || typeof channel.send !== 'function') {
      throw new Error('Target channel does not support sending messages.');
    }

    const profiles = await this.repo.listProfiles(guild.id);
    const gh = buildGitHubDirectoryEmbed(profiles, 1);
    const li = buildLinkedInDirectoryEmbed(profiles, 1);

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
      },
      guild.name,
    );

    return { githubMessageId: ghMsg.id, linkedinMessageId: liMsg.id };
  }

  async refreshLivePanels(guild: Guild): Promise<{ refreshed: boolean }> {
    const panelCfg = await this.repo.getPanelConfig(guild.id);
    if (!panelCfg) return { refreshed: false };

    const channel = await guild.channels.fetch(panelCfg.channelId).catch(() => null);
    if (!channel || !('messages' in channel)) {
      return { refreshed: false };
    }

    const profiles = await this.repo.listProfiles(guild.id);
    const gh = buildGitHubDirectoryEmbed(profiles, 1);
    const li = buildLinkedInDirectoryEmbed(profiles, 1);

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
        embeds: [buildMySocialCardEmbed(interaction.user.username, profile)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId.startsWith('socials:page:')) {
      const parts = interaction.customId.split(':');
      const platform = parts[2] as SocialPlatform;
      const requestedPage = Number.parseInt(parts[3] ?? '1', 10) || 1;
      const profiles = await this.repo.listProfiles(interaction.guildId);
      const rendered =
        platform === 'github'
          ? buildGitHubDirectoryEmbed(profiles, requestedPage)
          : buildLinkedInDirectoryEmbed(profiles, requestedPage);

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
      const gh = normalizeGitHubInput(rawGh);
      await this.repo.upsertProfile(
        {
          guildId: interaction.guildId,
          userId: interaction.user.id,
          githubUsername: gh.username,
          githubUrl: gh.url,
          headline,
        },
        interaction.guild.name,
      );
      await this.refreshLivePanels(interaction.guild);
      await interaction.editReply(`◈ Linked GitHub: [@${gh.username}](${gh.url})`);
      return;
    }

    if (interaction.customId === 'socials:modal:linkedin') {
      const rawLi = interaction.fields.getTextInputValue('linkedin_input');
      const li = normalizeLinkedInInput(rawLi);
      await this.repo.upsertProfile(
        {
          guildId: interaction.guildId,
          userId: interaction.user.id,
          linkedinSlug: li.slug,
          linkedinUrl: li.url,
          headline,
        },
        interaction.guild.name,
      );
      await this.refreshLivePanels(interaction.guild);
      await interaction.editReply(`◈ Linked LinkedIn: [/in/${li.slug}](${li.url})`);
    }
  }
}
