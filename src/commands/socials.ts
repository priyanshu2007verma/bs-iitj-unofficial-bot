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
  buildMyProfileCardEmbed,
  SocialsRepository,
  SocialsService,
} from '../socials/index.js';

export const socialsDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('socials')
  .setDescription('Manage your GitHub & LinkedIn links and live community directory panels')
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Link or update your GitHub, LinkedIn, and short stack/headline')
      .addStringOption((opt) =>
        opt.setName('github').setDescription('GitHub username or github.com/username URL').setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('linkedin').setDescription('LinkedIn slug or linkedin.com/in/slug URL').setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('headline').setDescription('Short stack / track headline (max 120 chars)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('remove')
      .setDescription('Unlink your GitHub and/or LinkedIn from the directory')
      .addStringOption((opt) =>
        opt
          .setName('platform')
          .setDescription('Which platform to remove')
          .addChoices(
            { name: 'GitHub', value: 'github' },
            { name: 'LinkedIn', value: 'linkedin' },
            { name: 'Both', value: 'both' },
          )
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('view')
      .setDescription('View your or another member’s linked social card')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Member to inspect (defaults to you)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('deploy-panels')
      .setDescription('Post the permanent dual GitHub & LinkedIn directory panels in a channel')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target directory channel (e.g. #github-linkedin)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      )
      .addRoleOption((opt) =>
        opt
          .setName('target_role')
          .setDescription('Role displayed on panels & pinged when a new member links')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('announce_new_links')
          .setDescription('Post a spotlight ping when a member adds a new profile (default true)')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('sticky_bottom')
          .setDescription('Keep directory panels pinned at the bottom of the channel (default true)')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('config')
      .setDescription('Update target role, spotlight, and sticky settings for directory panels')
      .addRoleOption((opt) =>
        opt
          .setName('target_role')
          .setDescription('Role displayed on panels & pinged when a new member links')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('announce_new_links')
          .setDescription('Post a spotlight ping when a member adds a new profile')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('sticky_bottom')
          .setDescription('Keep directory panels sticky at the bottom of the channel')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('refresh').setDescription('Re-enrich GitHub stats and refresh live directory panels'),
  );

export const handleSocials: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/socials` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new SocialsRepository();
  const service = new SocialsService(repo);

  if (sub === 'set') {
    const rawGh = interaction.options.getString('github');
    const rawLi = interaction.options.getString('linkedin');
    const headlineRaw = interaction.options.getString('headline');

    if (!rawGh && !rawLi && !headlineRaw) {
      await interaction.editReply(
        'Provide at least one field (`github`, `linkedin`, or `headline`).',
      );
      return;
    }

    const headline = headlineRaw !== null ? headlineRaw.trim().slice(0, 120) || null : undefined;
    const saved = await service.saveProfileAndRefresh({
      guild: interaction.guild,
      userId: interaction.user.id,
      githubInput: rawGh,
      linkedinInput: rawLi,
      headline,
    });

    await interaction.editReply({
      content: '◈ Your social directory profile has been updated.',
      embeds: [buildMyProfileCardEmbed(interaction.user.username, saved)],
    });
    return;
  }

  if (sub === 'remove') {
    const platform = interaction.options.getString('platform', true) as
      | 'github'
      | 'linkedin'
      | 'both';
    const removed = await repo.removePlatform(interaction.guildId, interaction.user.id, platform);
    if (removed) {
      await service.refreshLivePanels(interaction.guild);
    }
    await interaction.editReply(
      removed
        ? `◈ Removed \`${platform}\` from your social directory profile.`
        : '■ You do not have a linked social profile in this server.',
    );
    return;
  }

  if (sub === 'view') {
    const targetUser = interaction.options.getUser('member') ?? interaction.user;
    const profile = await repo.getProfile(interaction.guildId, targetUser.id);
    await interaction.editReply({
      embeds: [buildMyProfileCardEmbed(targetUser.username, profile)],
    });
    return;
  }

  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);
  if (!isManagementOrAbove(interaction, guildConfig)) {
    await interaction.editReply(
      '✕ Only Founder or Ops Lead can deploy, configure, or refresh directory panels.',
    );
    return;
  }

  if (sub === 'deploy-panels') {
    const channel = interaction.options.getChannel('channel', true);
    const targetRole = interaction.options.getRole('target_role');
    const announceNewLinks = interaction.options.getBoolean('announce_new_links') ?? undefined;
    const fetchedChannel = await interaction.guild.channels.fetch(channel.id).catch(() => null);
    if (!fetchedChannel || !('send' in fetchedChannel)) {
      await interaction.editReply('✕ Target channel must be a text channel.');
      return;
    }

    const deployed = await service.deployPanels(
      interaction.guild,
      fetchedChannel as unknown as TextBasedChannel,
      {
        targetRoleId: targetRole ? targetRole.id : undefined,
        announceNewLinks,
      },
    );
    await interaction.editReply(
      `◈ Deployed Dual GitHub & LinkedIn Directory Panels in <#${channel.id}> (` +
        `GH: \`${deployed.githubMessageId}\`, LI: \`${deployed.linkedinMessageId}\`).`,
    );
    return;
  }

  if (sub === 'config') {
    const targetRole = interaction.options.getRole('target_role');
    const announceNewLinks = interaction.options.getBoolean('announce_new_links') ?? undefined;
    const stickyBottom = interaction.options.getBoolean('sticky_bottom') ?? undefined;

    const updated = await repo.upsertPanelConfig(
      {
        guildId: interaction.guildId,
        targetRoleId: targetRole ? targetRole.id : undefined,
        announceNewLinks,
        stickyBottom,
      },
      interaction.guild.name,
    );
    await service.refreshLivePanels(interaction.guild);
    await interaction.editReply(
      `◈ Updated directory config — Target Role: ${
        updated.targetRoleId ? `<@&${updated.targetRoleId}>` : '*All Members*'
      } · New-Link Spotlight: \`${updated.announceNewLinks ? 'ON' : 'OFF'}\` · Sticky Bottom: \`${
        updated.stickyBottom ? 'ON' : 'OFF'
      }\`.`,
    );
    return;
  }

  if (sub === 'refresh') {
    const enrichedCount = await service.enrichAllProfiles(interaction.guildId);
    const res = await service.refreshLivePanels(interaction.guild);
    await interaction.editReply(
      res.refreshed
        ? `◈ Refreshed live GitHub & LinkedIn directory panels (${enrichedCount} GitHub profile(s) re-enriched).`
        : '■ No deployed directory panels found. Run `/socials deploy-panels` first.',
    );
  }
};

export const socialsCommand: Command = {
  data: socialsDefinition,
  execute: handleSocials,
};
