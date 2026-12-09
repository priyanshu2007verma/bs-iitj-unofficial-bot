import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  OverwriteType,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  UserSelectMenuInteraction,
  VoiceChannel,
  VoiceState,
  type TextBasedChannel,
} from 'discord.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { logger } from '../shared/logger.js';
import { isStaffOrNightMod } from '../shared/permissions.js';
import { TempVoiceRepository } from './temp-voice.repository.js';
import {
  TEMP_VC_CREATION_COOLDOWN_MS,
  type ActiveTempVoiceChannel,
} from './types.js';

const creationCooldowns = new Map<string, number>();

export function clearTempVoiceCooldowns(): void {
  creationCooldowns.clear();
}

export function checkAndRecordCreationCooldown(
  guildId: string,
  userId: string,
  nowMs = Date.now(),
): boolean {
  const key = `${guildId}:${userId}`;
  const last = creationCooldowns.get(key);
  if (last !== undefined && nowMs - last < TEMP_VC_CREATION_COOLDOWN_MS) {
    return false;
  }
  creationCooldowns.set(key, nowMs);
  return true;
}

export function formatTempVoiceName(
  template: string,
  ctx: { displayName: string; username: string; index: number },
): string {
  const rendered = template
    .replace(/\{displayName\}/g, ctx.displayName)
    .replace(/\{username\}/g, ctx.username)
    .replace(/\{index\}/g, String(ctx.index))
    .trim();
  return (rendered || `${ctx.displayName}'s Room`).slice(0, 100);
}

export function clampBitrateToGuildMax(requestedBps: number, guildMaxBps = 96_000): number {
  const safeMax = Math.max(8_000, guildMaxBps || 96_000);
  return Math.max(8_000, Math.min(requestedBps, safeMax));
}

export function extractPermittedAndBlockedUsers(
  vc: Pick<VoiceChannel, 'guild' | 'permissionOverwrites'> | null | undefined,
  ownerId: string,
  botId?: string,
): { permittedIds: string[]; blockedIds: string[] } {
  const permittedIds: string[] = [];
  const blockedIds: string[] = [];
  const cache = vc?.permissionOverwrites?.cache;
  if (!cache) return { permittedIds, blockedIds };

  const guildId = vc?.guild?.id;
  for (const ow of cache.values()) {
    if (ow.type !== OverwriteType.Member) continue;
    if (ow.id === ownerId || ow.id === botId || ow.id === guildId) continue;

    if (ow.deny.has(PermissionFlagsBits.Connect)) {
      blockedIds.push(ow.id);
    } else if (ow.allow.has(PermissionFlagsBits.Connect)) {
      permittedIds.push(ow.id);
    }
  }
  return { permittedIds, blockedIds };
}

export function buildTempVoicePanelEmbed(
  room: ActiveTempVoiceChannel | null,
  vc?: VoiceChannel | null,
  serverIconUrl?: string | null,
): EmbedBuilder {
  const isMaster = room === null;
  const color =
    room?.isLocked && room?.isHidden
      ? 0xef4444
      : room?.isLocked
        ? 0xf59e0b
        : 0x10b981;

  const embed = new EmbedBuilder()
    .setTitle(isMaster ? '◈ Master Voice Control Interface' : '◈ Voice Room Control Deck')
    .setColor(color)
    .setFooter({ text: 'Controls apply automatically to your active temporary voice channel' })
    .setTimestamp();

  const iconUrl = serverIconUrl ?? vc?.guild?.iconURL?.({ size: 256 }) ?? null;
  if (iconUrl && /^https?:\/\//i.test(iconUrl)) {
    embed.setThumbnail(iconUrl);
  }

  if (isMaster) {
    embed.setDescription(
      [
        'Join any **Join-to-Create** voice channel to spawn your private room, then manage it anytime from the deck below.',
        '',
        '▸ **Room** — Rename • Limit • Lock • Hide • Bitrate',
        '▸ **Access** — Permit • Block • Kick • Reset Perms',
        '▸ **Ownership** — Transfer • Claim • Room Info • Delete VC',
      ].join('\n'),
    );
  } else {
    const ownerPresent = vc?.members ? vc.members.has(room.ownerId) : true;
    const ownerValue = ownerPresent
      ? `<@${room.ownerId}>`
      : `<@${room.ownerId}> *(Unclaimed — Click ★ Claim)*`;
    const privacyValue = `${room.isLocked ? '◈ Locked' : '◈ Open'} • ${
      room.isHidden ? '⊘ Hidden' : '◉ Visible'
    }`;

    const nonBotCount = vc?.members ? vc.members.filter((m) => !m.user.bot).size : 1;
    const userLimit = vc?.userLimit ?? 0;
    const capacityValue = `${nonBotCount} / ${userLimit > 0 ? `${userLimit} Users` : '∞ Unlimited'}`;
    const bitrateKbps = Math.round((vc?.bitrate ?? 64_000) / 1000);
    const botId = vc?.guild?.members?.me?.id;
    const { permittedIds } = extractPermittedAndBlockedUsers(vc, room.ownerId, botId);
    const permittedValue =
      permittedIds.length > 0
        ? permittedIds.slice(0, 8).map((id) => `<@${id}>`).join(', ') +
          (permittedIds.length > 8 ? ` +${permittedIds.length - 8} more` : '')
        : 'Default rules';

    embed
      .setDescription(`Live telemetry & controls for **${vc?.name ?? 'Temporary Voice Room'}**`)
      .addFields(
        { name: '★ Owner', value: ownerValue, inline: true },
        { name: '◈ Privacy', value: privacyValue, inline: true },
        { name: '◉ Capacity', value: capacityValue, inline: true },
        { name: '∿ Audio', value: `${bitrateKbps} kbps`, inline: true },
        { name: '+ Permitted', value: permittedValue, inline: true },
      );
  }

  return embed;
}

export function buildTempVoiceControlPanel(
  room: ActiveTempVoiceChannel | null,
  vc?: VoiceChannel | null,
  serverIconUrl?: string | null,
): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const embed = buildTempVoicePanelEmbed(room, vc, serverIconUrl);

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvc:rename')
      .setLabel('▸ Rename')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:limit')
      .setLabel('◉ Limit')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:lock')
      .setLabel(room?.isLocked ? '◈ Unlock' : '◈ Lock')
      .setStyle(room?.isLocked ? ButtonStyle.Danger : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:hide')
      .setLabel(room?.isHidden ? '⊘ Unhide' : '⊘ Hide')
      .setStyle(room?.isHidden ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:bitrate')
      .setLabel('∿ Bitrate')
      .setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvc:permit')
      .setLabel('+ Permit')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('tempvc:block')
      .setLabel('− Block')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('tempvc:kick')
      .setLabel('✕ Kick')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:clear_perms')
      .setLabel('↻ Reset Perms')
      .setStyle(ButtonStyle.Secondary),
  );

  const row3 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvc:transfer')
      .setLabel('⇄ Transfer')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('tempvc:claim')
      .setLabel('★ Claim')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('tempvc:info')
      .setLabel('ⓘ Room Info')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:delete')
      .setLabel('■ Delete VC')
      .setStyle(ButtonStyle.Danger),
  );

  return { embeds: [embed], components: [row1, row2, row3] };
}

export class TempVoiceService {
  private readonly repo: TempVoiceRepository;

  constructor(repo: TempVoiceRepository = new TempVoiceRepository()) {
    this.repo = repo;
  }

  // ---------------------------------------------------------------------------
  // VoiceStateUpdate Lifecycle
  // ---------------------------------------------------------------------------

  async handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    const guild = newState.guild ?? oldState.guild;
    if (!guild) return;

    // 1. Handle leaving an active temp VC
    if (oldState.channelId && oldState.channelId !== newState.channelId) {
      const activeRoom = await this.repo.getActiveChannel(oldState.channelId);
      if (activeRoom && oldState.channel) {
        const nonBotMembers = oldState.channel.members.filter((m) => !m.user.bot).size;
        if (nonBotMembers === 0) {
          await oldState.channel.delete('Temporary voice room is empty').catch(() => {});
          await this.repo.deleteActiveChannel(oldState.channelId);
        } else if (
          oldState.member?.id === activeRoom.ownerId &&
          oldState.channel.type === ChannelType.GuildVoice
        ) {
          await this.refreshRoomControlPanel(oldState.channel, activeRoom);
        }
      }
    }

    // 2. Handle joining a Join-to-Create trigger hub
    if (
      newState.channelId &&
      newState.channelId !== oldState.channelId &&
      newState.member &&
      !newState.member.user.bot
    ) {
      const hubs = await this.repo.listHubs(guild.id);
      const hub = hubs.find((h) => h.enabled && h.triggerChannelId === newState.channelId);
      if (!hub) return;

      if (!checkAndRecordCreationCooldown(guild.id, newState.member.id)) {
        return;
      }

      const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      if (
        !botMember ||
        !botMember.permissions.has(PermissionFlagsBits.ManageChannels) ||
        !botMember.permissions.has(PermissionFlagsBits.MoveMembers)
      ) {
        logger.warn('[TEMP_VOICE] Bot lacks ManageChannels or MoveMembers permission', {
          guildId: guild.id,
        });
        return;
      }

      const categoryChildren = guild.channels.cache.filter(
        (c) => c.parentId === hub.categoryId,
      ).size;
      if (categoryChildren >= 50) {
        logger.warn('[TEMP_VOICE] Target category reached Discord 50-channel limit', {
          guildId: guild.id,
          categoryId: hub.categoryId,
        });
        return;
      }

      const existingActive = await this.repo.listActiveChannels(guild.id);
      const roomName = formatTempVoiceName(hub.nameTemplate, {
        displayName: newState.member.displayName,
        username: newState.member.user.username,
        index: existingActive.length + 1,
      });

      const permissionOverwrites = [
        {
          id: newState.member.id,
          type: OverwriteType.Member,
          allow: [
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.ViewChannel,
          ],
        },
        {
          id: botMember.id,
          type: OverwriteType.Member,
          allow: [
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.ViewChannel,
          ],
        },
        ...(hub.defaultLocked
          ? [
              {
                id: guild.id,
                type: OverwriteType.Role,
                deny: [PermissionFlagsBits.Connect],
              },
            ]
          : []),
      ];

      const vc = await guild.channels.create({
        name: roomName,
        type: ChannelType.GuildVoice,
        parent: hub.categoryId,
        userLimit: hub.defaultUserLimit,
        bitrate: clampBitrateToGuildMax(hub.defaultBitrate, guild.maximumBitrate),
        permissionOverwrites,
        reason: `Temp Voice room created for ${newState.member.user.tag}`,
      });

      await newState.member.voice.setChannel(vc).catch(() => {});

      const tempRoom: ActiveTempVoiceChannel = {
        channelId: vc.id,
        guildId: guild.id,
        hubId: hub.id,
        ownerId: newState.member.id,
        controlMessageId: null,
        isLocked: hub.defaultLocked,
        isHidden: false,
        createdAt: new Date(),
      };

      let controlMessageId: string | null = null;
      try {
        const panel = buildTempVoiceControlPanel(tempRoom, vc);
        const sent = await vc.send(panel);
        controlMessageId = sent.id;
      } catch {
        // Built-in VC text chat may be disabled by server permissions
      }

      await this.repo.createActiveChannel({
        ...tempRoom,
        controlMessageId,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Startup Orphan Sweep
  // ---------------------------------------------------------------------------

  async cleanupOrphanTempChannels(client: Client): Promise<number> {
    const activeRooms = await this.repo.listActiveChannels();
    let cleaned = 0;

    for (const room of activeRooms) {
      try {
        const ch = await client.channels.fetch(room.channelId).catch(() => null);
        if (!ch) {
          await this.repo.deleteActiveChannel(room.channelId);
          cleaned++;
          continue;
        }
        if (ch.type === ChannelType.GuildVoice) {
          const nonBotCount = ch.members.filter((m) => !m.user.bot).size;
          if (nonBotCount === 0) {
            await ch.delete('Orphan empty temporary voice channel cleanup').catch(() => {});
            await this.repo.deleteActiveChannel(room.channelId);
            cleaned++;
          }
        }
      } catch (err) {
        logger.warn('[TEMP_VOICE] Orphan cleanup error', {
          channelId: room.channelId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (cleaned > 0) {
      logger.info('[TEMP_VOICE] Cleaned up orphan temporary voice channels', { cleaned });
    }
    return cleaned;
  }

  // ---------------------------------------------------------------------------
  // Interactive Panel Routing (Buttons, Modals, Select Menus)
  // ---------------------------------------------------------------------------

  async resolveTargetTempChannel(
    interaction:
      | ButtonInteraction
      | ModalSubmitInteraction
      | UserSelectMenuInteraction
      | StringSelectMenuInteraction,
    explicitChannelId?: string,
  ): Promise<ActiveTempVoiceChannel | null> {
    if (explicitChannelId) {
      return this.repo.getActiveChannel(explicitChannelId);
    }

    if (interaction.channelId) {
      const fromTextChat = await this.repo.getActiveChannel(interaction.channelId);
      if (fromTextChat) return fromTextChat;
    }

    if (interaction.guild && interaction.member) {
      const member =
        interaction.guild.members.cache.get(interaction.user.id) ??
        (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));
      if (member?.voice?.channelId) {
        return this.repo.getActiveChannel(member.voice.channelId);
      }
    }

    return null;
  }

  private async isAuthorizedForRoom(
    interaction:
      | ButtonInteraction
      | ModalSubmitInteraction
      | UserSelectMenuInteraction
      | StringSelectMenuInteraction,
    room: ActiveTempVoiceChannel,
  ): Promise<boolean> {
    if (room.ownerId === interaction.user.id) return true;
    if (!interaction.guildId) return false;
    const guildConfig = await new GuildConfigRepository()
      .getGuildConfig(interaction.guildId)
      .catch(() => null);
    return isStaffOrNightMod(interaction, guildConfig);
  }

  private async refreshRoomControlPanel(
    vc: VoiceChannel,
    room: ActiveTempVoiceChannel,
  ): Promise<void> {
    if (!room.controlMessageId) return;
    try {
      const msg = await vc.messages.fetch(room.controlMessageId);
      await msg.edit(buildTempVoiceControlPanel(room, vc));
    } catch {
      // Ignore if control message was deleted
    }
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) {
      await interaction.reply({
        content: 'Temp Voice controls are only available inside a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const parts = interaction.customId.split(':');
    const action = parts[1];
    const explicitChannelId = parts[2];

    const room = await this.resolveTargetTempChannel(interaction, explicitChannelId);
    if (!room) {
      await interaction.reply({
        content: 'You must be inside (or use the chat of) an active temporary voice channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const vc = (await interaction.guild.channels.fetch(room.channelId).catch(() => null)) as
      | VoiceChannel
      | null;
    if (!vc || vc.type !== ChannelType.GuildVoice) {
      await this.repo.deleteActiveChannel(room.channelId);
      await interaction.reply({
        content: 'This temporary voice room no longer exists.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'info') {
      const botId = interaction.guild.members.me?.id;
      const { permittedIds, blockedIds } = extractPermittedAndBlockedUsers(
        vc,
        room.ownerId,
        botId,
      );
      const infoEmbed = new EmbedBuilder()
        .setTitle(`ⓘ Room Info — ${vc.name}`)
        .setColor(0x10b981)
        .addFields(
          { name: 'Channel ID', value: `\`${vc.id}\``, inline: true },
          { name: '★ Owner', value: `<@${room.ownerId}>`, inline: true },
          {
            name: 'Created',
            value: `<t:${Math.floor(room.createdAt.getTime() / 1000)}:R>`,
            inline: true,
          },
          {
            name: '+ Permitted Users',
            value:
              permittedIds.length > 0 ? permittedIds.map((id) => `<@${id}>`).join(', ') : 'None',
          },
          {
            name: '− Blocked Users',
            value: blockedIds.length > 0 ? blockedIds.map((id) => `<@${id}>`).join(', ') : 'None',
          },
        );
      await interaction.reply({ embeds: [infoEmbed], flags: MessageFlags.Ephemeral });
      return;
    }

    if (action === 'claim') {
      if (room.ownerId === interaction.user.id) {
        await interaction.reply({
          content: 'You already own this voice room.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (vc.members.has(room.ownerId)) {
        await interaction.reply({
          content: `The current owner (<@${room.ownerId}>) is still inside the voice channel.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await vc.permissionOverwrites.delete(room.ownerId).catch(() => {});
      await vc.permissionOverwrites.edit(interaction.user.id, {
        ManageChannels: true,
        MoveMembers: true,
        Connect: true,
        ViewChannel: true,
      });
      const updated = await this.repo.updateActiveChannelState(room.channelId, {
        ownerId: interaction.user.id,
      });
      if (updated) await this.refreshRoomControlPanel(vc, updated);
      await interaction.reply({
        content: `You are now the owner of **${vc.name}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!(await this.isAuthorizedForRoom(interaction, room))) {
      await interaction.reply({
        content: `Only the room owner (<@${room.ownerId}>) or staff can manage this channel.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'rename') {
      const modal = new ModalBuilder()
        .setCustomId(`tempvc:modal:rename:${room.channelId}`)
        .setTitle('Rename Voice Room');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('room_name')
            .setLabel('New Channel Name')
            .setStyle(TextInputStyle.Short)
            .setValue(vc.name)
            .setMaxLength(100)
            .setRequired(true),
        ),
      );
      await interaction.showModal(modal);
      return;
    }

    if (action === 'limit') {
      const modal = new ModalBuilder()
        .setCustomId(`tempvc:modal:limit:${room.channelId}`)
        .setTitle('Set User Limit');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('user_limit')
            .setLabel('Max Users (0 for unlimited, max 99)')
            .setStyle(TextInputStyle.Short)
            .setValue(String(vc.userLimit))
            .setMaxLength(2)
            .setRequired(true),
        ),
      );
      await interaction.showModal(modal);
      return;
    }

    if (action === 'lock') {
      const nextLocked = !room.isLocked;
      await vc.permissionOverwrites.edit(interaction.guild.id, {
        Connect: nextLocked ? false : null,
      });
      const updated = await this.repo.updateActiveChannelState(room.channelId, {
        isLocked: nextLocked,
      });
      if (updated) await this.refreshRoomControlPanel(vc, updated);
      await interaction.reply({
        content: nextLocked ? '◈ Room locked for `@everyone`.' : '◈ Room unlocked for `@everyone`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'hide') {
      const nextHidden = !room.isHidden;
      await vc.permissionOverwrites.edit(interaction.guild.id, {
        ViewChannel: nextHidden ? false : null,
      });
      const updated = await this.repo.updateActiveChannelState(room.channelId, {
        isHidden: nextHidden,
      });
      if (updated) await this.refreshRoomControlPanel(vc, updated);
      await interaction.reply({
        content: nextHidden ? '⊘ Room hidden from `@everyone`.' : '◉ Room visible to `@everyone`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'bitrate') {
      const maxBps = interaction.guild.maximumBitrate ?? 96_000;
      const options = [
        { label: '64 kbps Standard', value: '64000', description: 'Balanced voice quality' },
        { label: '96 kbps High', value: '96000', description: 'Crisp audio (default server cap)' },
        { label: '128 kbps Studio', value: '128000', description: 'Boosted server clarity' },
        { label: '256 kbps Max', value: '256000', description: 'Maximum fidelity (if boosted)' },
      ].map((o) => ({
        ...o,
        description:
          Number(o.value) > maxBps
            ? `Capped to ${Math.round(maxBps / 1000)} kbps on this server`
            : o.description,
      }));

      const menu = new StringSelectMenuBuilder()
        .setCustomId(`tempvc:select:bitrate:${room.channelId}`)
        .setPlaceholder('Select audio bitrate...')
        .addOptions(options);

      await interaction.reply({
        content: `Select audio bitrate for **${vc.name}** (server max: **${Math.round(maxBps / 1000)} kbps**):`,
        components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'clear_perms') {
      const botId = interaction.guild.members.me?.id;
      const cache = vc.permissionOverwrites.cache;
      let removed = 0;
      for (const ow of cache.values()) {
        if (ow.type === OverwriteType.Member && ow.id !== room.ownerId && ow.id !== botId) {
          await vc.permissionOverwrites.delete(ow.id).catch(() => {});
          removed++;
        }
      }
      await this.refreshRoomControlPanel(vc, room);
      await interaction.reply({
        content: `↻ Reset ${removed} custom member permission overwrite(s).`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'delete') {
      const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`tempvc:delete_confirm:${room.channelId}`)
          .setLabel('■ Confirm Delete VC')
          .setStyle(ButtonStyle.Danger),
      );
      await interaction.reply({
        content: `Are you sure you want to permanently close **${vc.name}**?`,
        components: [confirmRow],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'delete_confirm') {
      await interaction.update({ content: '■ Closing voice room...', components: [] });
      await vc.delete(`Closed by room owner ${interaction.user.tag}`).catch(() => {});
      await this.repo.deleteActiveChannel(room.channelId);
      return;
    }

    if (action === 'permit' || action === 'block' || action === 'kick' || action === 'transfer') {
      const placeholders: Record<string, string> = {
        permit: 'Select user(s) to permit...',
        block: 'Select user(s) to block & disconnect...',
        kick: 'Select user(s) to kick from VC...',
        transfer: 'Select new owner from VC...',
      };
      const prompts: Record<string, string> = {
        permit: 'Choose who to grant access to your voice room:',
        block: 'Choose who to permanently block from your voice room:',
        kick: 'Choose who to disconnect from your voice room (no permanent block):',
        transfer: 'Choose a member to transfer ownership to:',
      };

      const menu = new UserSelectMenuBuilder()
        .setCustomId(`tempvc:select:${action}:${room.channelId}`)
        .setPlaceholder(placeholders[action] ?? 'Select member(s)...')
        .setMinValues(1)
        .setMaxValues(action === 'transfer' ? 1 : 5);

      await interaction.reply({
        content: prompts[action] ?? 'Select member(s):',
        components: [new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  async handleStringSelectMenu(interaction: StringSelectMenuInteraction): Promise<void> {
    if (!interaction.guild) return;
    const [, , mode, channelId] = interaction.customId.split(':');
    if (mode !== 'bitrate') return;

    const room = await this.resolveTargetTempChannel(interaction, channelId);
    if (!room || !(await this.isAuthorizedForRoom(interaction, room))) {
      await interaction.reply({
        content: 'You are not authorized to modify this temporary voice channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const vc = (await interaction.guild.channels.fetch(room.channelId).catch(() => null)) as
      | VoiceChannel
      | null;
    if (!vc) {
      await interaction.reply({
        content: 'Voice channel no longer exists.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const requestedBps = Number.parseInt(interaction.values[0] ?? '64000', 10) || 64_000;
    const clampedBps = clampBitrateToGuildMax(requestedBps, interaction.guild.maximumBitrate);
    await vc.setBitrate(clampedBps);
    await this.refreshRoomControlPanel(vc, room);

    await interaction.update({
      content: `∿ Audio bitrate set to **${Math.round(clampedBps / 1000)} kbps**.`,
      components: [],
    });
  }

  async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.guild) return;
    const [, , mode, channelId] = interaction.customId.split(':');
    const room = await this.resolveTargetTempChannel(interaction, channelId);
    if (!room || !(await this.isAuthorizedForRoom(interaction, room))) {
      await interaction.reply({
        content: 'You are not authorized to modify this temporary voice channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const vc = (await interaction.guild.channels.fetch(room.channelId).catch(() => null)) as
      | VoiceChannel
      | null;
    if (!vc) {
      await interaction.reply({
        content: 'Voice channel no longer exists.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (mode === 'rename') {
      const newName = interaction.fields.getTextInputValue('room_name').trim().slice(0, 100);
      if (!newName) {
        await interaction.reply({
          content: 'Channel name cannot be empty.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await vc.setName(newName);
      await this.refreshRoomControlPanel(vc, room);
      await interaction.reply({
        content: `▸ Renamed voice room to **${newName}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (mode === 'limit') {
      const raw = interaction.fields.getTextInputValue('user_limit').trim();
      const limit = Number.parseInt(raw, 10);
      if (Number.isNaN(limit) || limit < 0 || limit > 99) {
        await interaction.reply({
          content: 'User limit must be a number between 0 and 99.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await vc.setUserLimit(limit);
      await this.refreshRoomControlPanel(vc, room);
      await interaction.reply({
        content:
          limit === 0
            ? '◉ User limit set to **∞ Unlimited**.'
            : `◉ User limit set to **${limit}**.`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  async handleUserSelectMenu(interaction: UserSelectMenuInteraction): Promise<void> {
    if (!interaction.guild) return;
    const [, , mode, channelId] = interaction.customId.split(':');
    const room = await this.resolveTargetTempChannel(interaction, channelId);
    if (!room || !(await this.isAuthorizedForRoom(interaction, room))) {
      await interaction.reply({
        content: 'You are not authorized to modify this temporary voice channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const vc = (await interaction.guild.channels.fetch(room.channelId).catch(() => null)) as
      | VoiceChannel
      | null;
    if (!vc) {
      await interaction.reply({
        content: 'Voice channel no longer exists.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (mode === 'transfer') {
      const targetId = interaction.values[0];
      if (!targetId || targetId === room.ownerId) {
        await interaction.reply({
          content: 'Select another user to transfer ownership to.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await vc.permissionOverwrites.delete(room.ownerId).catch(() => {});
      await vc.permissionOverwrites.edit(targetId, {
        ManageChannels: true,
        MoveMembers: true,
        Connect: true,
        ViewChannel: true,
      });
      const updated = await this.repo.updateActiveChannelState(room.channelId, {
        ownerId: targetId,
      });
      if (updated) await this.refreshRoomControlPanel(vc, updated);
      await interaction.update({
        content: `⇄ Ownership transferred to <@${targetId}>.`,
        components: [],
      });
      return;
    }

    const targets = interaction.values.filter((id) => id !== room.ownerId);
    if (mode === 'permit') {
      for (const uid of targets) {
        await vc.permissionOverwrites.edit(uid, {
          Connect: true,
          ViewChannel: true,
        });
      }
      await this.refreshRoomControlPanel(vc, room);
      await interaction.update({
        content:
          targets.length > 0
            ? `+ Permitted ${targets.map((id) => `<@${id}>`).join(', ')} to join **${vc.name}**.`
            : 'No eligible members selected.',
        components: [],
      });
      return;
    }

    if (mode === 'block') {
      for (const uid of targets) {
        await vc.permissionOverwrites.edit(uid, {
          Connect: false,
          ViewChannel: false,
        });
        const member = vc.members.get(uid);
        if (member) {
          await member.voice.disconnect('Blocked by temporary voice room owner').catch(() => {});
        }
      }
      await this.refreshRoomControlPanel(vc, room);
      await interaction.update({
        content:
          targets.length > 0
            ? `− Blocked ${targets.map((id) => `<@${id}>`).join(', ')} from **${vc.name}**.`
            : 'No eligible members selected.',
        components: [],
      });
      return;
    }

    if (mode === 'kick') {
      for (const uid of targets) {
        const member = vc.members.get(uid);
        if (member) {
          await member.voice.disconnect('Kicked by temporary voice room owner').catch(() => {});
        }
      }
      await this.refreshRoomControlPanel(vc, room);
      await interaction.update({
        content:
          targets.length > 0
            ? `✕ Kicked ${targets.map((id) => `<@${id}>`).join(', ')} from **${vc.name}**.`
            : 'No eligible members selected.',
        components: [],
      });
    }
  }

  async publishMasterInterface(channel: TextBasedChannel): Promise<string> {
    const sendable = channel as TextBasedChannel & {
      guild?: { iconURL?: (opts?: { size?: number }) => string | null };
      send: (data: unknown) => Promise<{ id: string }>;
    };
    const serverIconUrl = sendable.guild?.iconURL?.({ size: 256 }) ?? null;
    const sent = await sendable.send(buildTempVoiceControlPanel(null, null, serverIconUrl));
    return sent.id;
  }
}
