import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  Guild,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextChannel,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  UserSelectMenuInteraction,
  type TextBasedChannel,
} from 'discord.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { logger } from '../shared/logger.js';
import { isStaffOrNightMod } from '../shared/permissions.js';
import { TicketRepository } from './ticket.repository.js';
import {
  buildTicketPermissionOverwrites,
  formatTicketChannelName,
  formatTicketTranscriptMarkdown,
  type SupportTicket,
  type TicketButtonStyle,
  type TicketCategoryConfig,
  type TicketPanel,
  type TranscriptMessageInput,
} from './types.js';

function mapButtonStyle(style: TicketButtonStyle): ButtonStyle {
  switch (style) {
    case 'Secondary':
      return ButtonStyle.Secondary;
    case 'Success':
      return ButtonStyle.Success;
    case 'Danger':
      return ButtonStyle.Danger;
    default:
      return ButtonStyle.Primary;
  }
}

function parseHexColor(hex: string): number {
  const cleaned = hex.replace(/^#/, '');
  const parsed = Number.parseInt(cleaned, 16);
  return Number.isNaN(parsed) ? 0x5865f2 : parsed;
}

export class TicketService {
  private readonly repo: TicketRepository;

  constructor(repo: TicketRepository = new TicketRepository()) {
    this.repo = repo;
  }

  // ---------------------------------------------------------------------------
  // Panel Rendering & Publishing
  // ---------------------------------------------------------------------------

  buildPanelMessage(panel: TicketPanel): {
    embeds: EmbedBuilder[];
    components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle(panel.title)
      .setDescription(panel.description)
      .setColor(parseHexColor(panel.embedColor))
      .setFooter({ text: 'Select a category below to open a private support ticket' });

    const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];

    if (panel.displayMode === 'select') {
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`ticket:open_select:${panel.id}`)
        .setPlaceholder('Choose a ticket category...')
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(
          panel.categories.slice(0, 25).map((cat) => ({
            label: cat.label.slice(0, 100),
            value: cat.id,
            description: cat.description ? cat.description.slice(0, 100) : undefined,
            emoji: cat.emoji || undefined,
          })),
        );
      components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
    } else {
      for (let i = 0; i < panel.categories.length && components.length < 5; i += 5) {
        const chunk = panel.categories.slice(i, i + 5);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          chunk.map((cat) => {
            const btn = new ButtonBuilder()
              .setCustomId(`ticket:open:${panel.id}:${cat.id}`)
              .setLabel(cat.label.slice(0, 80))
              .setStyle(mapButtonStyle(cat.style));
            if (cat.emoji) btn.setEmoji(cat.emoji);
            return btn;
          }),
        );
        components.push(row);
      }
    }

    return { embeds: [embed], components };
  }

  async publishPanel(
    panel: TicketPanel,
    channel: TextBasedChannel & { id: string },
  ): Promise<TicketPanel> {
    const payload = this.buildPanelMessage(panel);

    if (panel.channelId === channel.id && panel.discordMessageId && 'messages' in channel) {
      try {
        const existing = await channel.messages.fetch(panel.discordMessageId);
        await existing.edit(payload);
        return panel;
      } catch {
        // Message deleted or unreachable; fall through to send a fresh message
      }
    }

    if (!('send' in channel) || typeof channel.send !== 'function') {
      throw new Error('Target channel does not support sending messages.');
    }

    const sent = await channel.send(payload);
    const updated = await this.repo.setPanelPublishedMessage(panel.id, channel.id, sent.id);
    return updated ?? panel;
  }

  // ---------------------------------------------------------------------------
  // Ticket Control Panel Builder
  // ---------------------------------------------------------------------------

  buildTicketWelcomeMessage(
    ticket: SupportTicket,
    category: TicketCategoryConfig | undefined,
    embedColor = '#5865F2',
  ): {
    content: string;
    embeds: EmbedBuilder[];
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const statusText =
      ticket.status === 'CLAIMED' && ticket.claimedBy
        ? `Claimed by <@${ticket.claimedBy}>`
        : 'Open — Awaiting Staff';

    const embed = new EmbedBuilder()
      .setTitle(`Ticket #${String(ticket.ticketNumber).padStart(4, '0')} — ${ticket.categoryLabel}`)
      .setColor(parseHexColor(embedColor))
      .setDescription(
        category?.welcomeMessage ??
          'Thank you for reaching out! A staff member will assist you shortly.',
      )
      .addFields(
        { name: 'Opened By', value: `<@${ticket.openerId}>`, inline: true },
        { name: 'Status', value: statusText, inline: true },
      )
      .setTimestamp(ticket.createdAt);

    if (ticket.subject) {
      embed.addFields({ name: 'Subject / Details', value: ticket.subject.slice(0, 1024) });
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('ticket:claim')
        .setLabel(ticket.claimedBy ? 'Unclaim' : 'Claim Ticket')
        .setStyle(ticket.claimedBy ? ButtonStyle.Secondary : ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('ticket:add_user')
        .setLabel('Add User')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('ticket:close')
        .setLabel('Close Ticket')
        .setStyle(ButtonStyle.Danger),
    );

    const rolePings = (category?.supportRoleIds ?? []).map((id) => `<@&${id}>`).join(' ');
    const content = rolePings ? `<@${ticket.openerId}> ${rolePings}` : `<@${ticket.openerId}>`;

    return { content, embeds: [embed], components: [row] };
  }

  // ---------------------------------------------------------------------------
  // Ticket Creation
  // ---------------------------------------------------------------------------

  async openTicket(params: {
    guild: Guild;
    panel: TicketPanel;
    category: TicketCategoryConfig;
    openerId: string;
    openerTag: string;
    subject: string | null;
  }): Promise<{ ticket: SupportTicket; channel: TextChannel }> {
    const { guild, panel, category, openerId, openerTag, subject } = params;

    if (!panel.enabled) {
      throw new Error('This ticket panel is currently disabled by server staff.');
    }

    const currentOpen = await this.repo.countOpenTicketsByUser(guild.id, openerId);
    if (currentOpen >= panel.maxOpenPerUser) {
      throw new Error(
        `You already have ${currentOpen} open ticket(s) (maximum allowed: ${panel.maxOpenPerUser}). Please close an existing ticket first.`,
      );
    }

    const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!botMember || !botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new Error('Bot lacks ManageChannels permission to create a ticket channel.');
    }

    const guildConfig = await new GuildConfigRepository().getGuildConfig(guild.id).catch(() => null);
    const supportRoleIds = [
      ...category.supportRoleIds,
      ...(guildConfig?.managementRoleId ? [guildConfig.managementRoleId] : []),
      ...(guildConfig?.founderRoleId ? [guildConfig.founderRoleId] : []),
    ];

    const peekNum = await this.repo.peekNextTicketNumber(guild.id);
    const channelName = formatTicketChannelName(peekNum);

    const channel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: category.targetCategoryId,
      permissionOverwrites: buildTicketPermissionOverwrites({
        guildId: guild.id,
        openerId,
        botId: botMember.id,
        supportRoleIds,
      }),
      reason: `Ticket opened by ${openerTag} (${category.label})`,
    });

    let ticket: SupportTicket;
    try {
      ticket = await this.repo.createTicketAtomic({
        guildId: guild.id,
        panelId: panel.id,
        categoryKey: category.id,
        categoryLabel: category.label,
        channelId: channel.id,
        openerId,
        subject,
      });
    } catch (err) {
      await channel.delete('Rollback ticket channel after DB failure').catch(() => {});
      throw err;
    }

    const expectedName = formatTicketChannelName(ticket.ticketNumber);
    if (channel.name !== expectedName) {
      await channel.setName(expectedName).catch(() => {});
    }

    const welcomePayload = this.buildTicketWelcomeMessage(ticket, category, panel.embedColor);
    await channel.send(welcomePayload);

    return { ticket, channel };
  }

  // ---------------------------------------------------------------------------
  // Transcript Generation & Closing
  // ---------------------------------------------------------------------------

  async collectChannelTranscriptMessages(channel: TextChannel): Promise<TranscriptMessageInput[]> {
    const collected: TranscriptMessageInput[] = [];
    let beforeId: string | undefined;

    while (collected.length < 200) {
      const batch = await channel.messages.fetch({
        limit: Math.min(100, 200 - collected.length),
        ...(beforeId ? { before: beforeId } : {}),
      });
      if (batch.size === 0) break;

      for (const msg of batch.values()) {
        collected.push({
          createdAt: msg.createdAt,
          authorTag: msg.author?.tag ?? msg.author?.username ?? 'Unknown',
          authorId: msg.author?.id ?? '0',
          isBot: Boolean(msg.author?.bot),
          content: msg.content ?? '',
          attachmentUrls: Array.from(msg.attachments.values()).map((a) => a.url),
        });
      }

      beforeId = batch.last()?.id;
      if (batch.size < 100) break;
    }

    collected.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return collected;
  }

  async closeTicketAndGenerateTranscript(params: {
    guild: Guild | null;
    ticket: SupportTicket;
    closedById: string;
    closeReason: string | null;
    immediateDelete?: boolean;
  }): Promise<SupportTicket> {
    const { guild, ticket, closedById, closeReason, immediateDelete = false } = params;

    const channel = guild
      ? ((guild.channels.cache.get(ticket.channelId) ??
          (await guild.channels.fetch(ticket.channelId).catch(() => null))) as TextChannel | null)
      : null;

    const messages =
      channel && channel.type === ChannelType.GuildText
        ? await this.collectChannelTranscriptMessages(channel).catch(() => [])
        : [];

    const closedAt = new Date();
    const markdown = formatTicketTranscriptMarkdown({
      ticketNumber: ticket.ticketNumber,
      categoryLabel: ticket.categoryLabel,
      openerId: ticket.openerId,
      closedById,
      closeReason,
      subject: ticket.subject,
      createdAt: ticket.createdAt,
      closedAt,
      messages,
    });

    const closed = await this.repo.closeTicket(ticket.id, closedById, closeReason, markdown);
    if (!closed) {
      throw new Error('Ticket is already closed.');
    }

    const panel = ticket.panelId
      ? await this.repo.getPanelById(ticket.guildId, ticket.panelId).catch(() => null)
      : null;

    const fileName = `${formatTicketChannelName(ticket.ticketNumber)}-transcript.md`;
    const summaryEmbed = new EmbedBuilder()
      .setTitle(`Ticket #${String(ticket.ticketNumber).padStart(4, '0')} Closed`)
      .setColor(0xf43f5e)
      .addFields(
        { name: 'Category', value: ticket.categoryLabel, inline: true },
        { name: 'Opened By', value: `<@${ticket.openerId}>`, inline: true },
        { name: 'Closed By', value: `<@${closedById}>`, inline: true },
        ...(closeReason ? [{ name: 'Reason', value: closeReason.slice(0, 1024) }] : []),
      )
      .setTimestamp(closedAt);

    if (guild && panel?.transcriptChannelId) {
      const logCh = (guild.channels.cache.get(panel.transcriptChannelId) ??
        (await guild.channels.fetch(panel.transcriptChannelId).catch(() => null))) as
        | TextBasedChannel
        | null;
      if (logCh && 'send' in logCh && typeof logCh.send === 'function') {
        const attachment = new AttachmentBuilder(Buffer.from(markdown, 'utf8'), { name: fileName });
        await logCh.send({ embeds: [summaryEmbed], files: [attachment] }).catch((err) => {
          logger.warn('[TICKETS] Failed to post transcript to log channel', {
            ticketId: ticket.id,
            err: err instanceof Error ? err.message : String(err),
          });
        });
      }
    }

    if (guild) {
      const opener = await guild.client.users.fetch(ticket.openerId).catch(() => null);
      if (opener) {
        const dmAttachment = new AttachmentBuilder(Buffer.from(markdown, 'utf8'), {
          name: fileName,
        });
        await opener.send({ embeds: [summaryEmbed], files: [dmAttachment] }).catch(() => {
          // Opener may have DMs disabled
        });
      }
    }

    if (channel && channel.type === ChannelType.GuildText) {
      if (immediateDelete) {
        await channel.delete(`Ticket closed by ${closedById}`).catch(() => {});
      } else {
        await channel
          .send({
            embeds: [
              new EmbedBuilder()
                .setColor(0xf43f5e)
                .setDescription(
                  `Ticket closed by <@${closedById}>. Transcript saved — this channel will be deleted in 5 seconds.`,
                ),
            ],
          })
          .catch(() => {});

        setTimeout(() => {
          void channel.delete(`Ticket #${ticket.ticketNumber} closed`).catch(() => {});
        }, 5_000);
      }
    }

    return closed;
  }

  // ---------------------------------------------------------------------------
  // Discord Interaction Handlers
  // ---------------------------------------------------------------------------

  private async triggerCategoryOpen(
    interaction: ButtonInteraction | StringSelectMenuInteraction,
    panelId: string,
    categoryId: string,
  ): Promise<void> {
    if (!interaction.guild || !interaction.guildId) {
      await interaction.reply({
        content: 'Ticket panels are only available inside a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const panel = await this.repo.getPanelById(interaction.guildId, panelId);
    if (!panel || !panel.enabled) {
      await interaction.reply({
        content: 'This ticket panel is no longer active.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const category = panel.categories.find((c) => c.id === categoryId);
    if (!category) {
      await interaction.reply({
        content: 'Selected ticket category no longer exists.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (category.askSubjectModal) {
      const modal = new ModalBuilder()
        .setCustomId(`ticket:modal:open:${panel.id}:${category.id}`)
        .setTitle(category.label.slice(0, 45));

      const subjectInput = new TextInputBuilder()
        .setCustomId('ticket_subject')
        .setLabel(category.modalPrompt.slice(0, 45) || 'Describe your issue')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1000);

      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(subjectInput));
      await interaction.showModal(modal);
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const { channel } = await this.openTicket({
        guild: interaction.guild,
        panel,
        category,
        openerId: interaction.user.id,
        openerTag: interaction.user.tag,
        subject: null,
      });
      await interaction.editReply({
        content: `Your ticket has been created: <#${channel.id}>`,
      });
    } catch (err) {
      await interaction.editReply({
        content: err instanceof Error ? err.message : 'Failed to create ticket.',
      });
    }
  }

  async handleStringSelectMenu(interaction: StringSelectMenuInteraction): Promise<void> {
    if (!interaction.customId.startsWith('ticket:open_select:')) return;
    const panelId = interaction.customId.slice('ticket:open_select:'.length);
    const categoryId = interaction.values[0];
    if (!categoryId) return;
    await this.triggerCategoryOpen(interaction, panelId, categoryId);
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) {
      await interaction.reply({
        content: 'Ticket actions are only available inside a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId.startsWith('ticket:open:')) {
      const parts = interaction.customId.split(':');
      const panelId = parts[2];
      const categoryId = parts[3];
      if (!panelId || !categoryId) return;
      await this.triggerCategoryOpen(interaction, panelId, categoryId);
      return;
    }

    const ticket = await this.repo.getTicketByChannelId(interaction.channelId);
    if (!ticket || ticket.status === 'CLOSED') {
      await interaction.reply({
        content: 'No active ticket was found for this channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const guildConfig = await new GuildConfigRepository()
      .getGuildConfig(interaction.guildId)
      .catch(() => null);
    const isStaff = isStaffOrNightMod(interaction, guildConfig);

    if (interaction.customId === 'ticket:claim') {
      if (!isStaff) {
        await interaction.reply({
          content: 'Only staff members can claim or unclaim tickets.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const nextClaimedBy =
        ticket.claimedBy === interaction.user.id ? null : interaction.user.id;
      const updated = await this.repo.updateTicketClaim(ticket.id, nextClaimedBy);
      if (updated) {
        const panel = updated.panelId
          ? await this.repo.getPanelById(updated.guildId, updated.panelId).catch(() => null)
          : null;
        const category = panel?.categories.find((c) => c.id === updated.categoryKey);
        const welcome = this.buildTicketWelcomeMessage(updated, category, panel?.embedColor);
        await interaction.update({
          embeds: welcome.embeds,
          components: welcome.components,
        });
        return;
      }
      await interaction.reply({
        content: 'Could not update claim state.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId === 'ticket:add_user') {
      if (!isStaff && ticket.openerId !== interaction.user.id) {
        await interaction.reply({
          content: 'Only the ticket opener or staff can add users to this ticket.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const select = new UserSelectMenuBuilder()
        .setCustomId('ticket:select:add_user')
        .setPlaceholder('Select user(s) to add to this ticket...')
        .setMinValues(1)
        .setMaxValues(5);

      await interaction.reply({
        content: 'Select the member(s) you want to grant access to this ticket:',
        components: [new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(select)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId === 'ticket:close') {
      if (!isStaff && ticket.openerId !== interaction.user.id) {
        await interaction.reply({
          content: 'Only the ticket opener or staff can close this ticket.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('ticket:close_confirm')
          .setLabel('Confirm Close')
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId('ticket:close_with_reason')
          .setLabel('Close with Reason')
          .setStyle(ButtonStyle.Secondary),
      );

      await interaction.reply({
        content: 'Are you sure you want to close this ticket and archive its transcript?',
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId === 'ticket:close_with_reason') {
      const modal = new ModalBuilder()
        .setCustomId('ticket:modal:close')
        .setTitle('Close Ticket');
      const reasonInput = new TextInputBuilder()
        .setCustomId('close_reason')
        .setLabel('Reason for closing (optional)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(500);
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reasonInput));
      await interaction.showModal(modal);
      return;
    }

    if (interaction.customId === 'ticket:close_confirm') {
      await interaction.deferUpdate();
      await this.closeTicketAndGenerateTranscript({
        guild: interaction.guild,
        ticket,
        closedById: interaction.user.id,
        closeReason: null,
      });
    }
  }

  async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;

    if (interaction.customId.startsWith('ticket:modal:open:')) {
      const parts = interaction.customId.split(':');
      const panelId = parts[3];
      const categoryId = parts[4];
      if (!panelId || !categoryId) return;

      const panel = await this.repo.getPanelById(interaction.guildId, panelId);
      const category = panel?.categories.find((c) => c.id === categoryId);
      if (!panel || !category) {
        await interaction.reply({
          content: 'Ticket panel or category no longer exists.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const subject = interaction.fields.getTextInputValue('ticket_subject').trim() || null;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const { channel } = await this.openTicket({
          guild: interaction.guild,
          panel,
          category,
          openerId: interaction.user.id,
          openerTag: interaction.user.tag,
          subject,
        });
        await interaction.editReply({
          content: `Your ticket has been created: <#${channel.id}>`,
        });
      } catch (err) {
        await interaction.editReply({
          content: err instanceof Error ? err.message : 'Failed to create ticket.',
        });
      }
      return;
    }

    if (interaction.customId === 'ticket:modal:close') {
      const ticket = await this.repo.getTicketByChannelId(interaction.channelId ?? '');
      if (!ticket || ticket.status === 'CLOSED') {
        await interaction.reply({
          content: 'No active ticket was found for this channel.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const closeReason = interaction.fields.getTextInputValue('close_reason').trim() || null;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await this.closeTicketAndGenerateTranscript({
        guild: interaction.guild,
        ticket,
        closedById: interaction.user.id,
        closeReason,
      });
      await interaction.editReply({ content: 'Ticket closed and transcript saved.' });
    }
  }

  async handleUserSelectMenu(interaction: UserSelectMenuInteraction): Promise<void> {
    if (interaction.customId !== 'ticket:select:add_user') return;
    if (!interaction.guild || !interaction.channel || interaction.channel.type !== ChannelType.GuildText) {
      return;
    }

    const ticket = await this.repo.getTicketByChannelId(interaction.channelId);
    if (!ticket || ticket.status === 'CLOSED') {
      await interaction.reply({
        content: 'No active ticket was found for this channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const added: string[] = [];
    for (const userId of interaction.values) {
      await interaction.channel.permissionOverwrites.edit(userId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true,
      });
      added.push(`<@${userId}>`);
    }

    await interaction.update({
      content: `Added ${added.join(', ')} to this ticket.`,
      components: [],
    });
  }
}
