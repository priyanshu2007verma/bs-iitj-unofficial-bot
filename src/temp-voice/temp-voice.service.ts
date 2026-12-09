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

export function buildTempVoiceControlPanel(room: ActiveTempVoiceChannel | null): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const isMaster = room === null;
  const embed = new EmbedBuilder()
    .setTitle(isMaster ? 'Voice Room Control Interface' : 'Temporary Voice Controls')
    .setColor(0x5865f2)
    .setDescription(
      isMaster
        ? 'Join any **Join-to-Create** voice channel, then use the buttons below to manage your active room.'
        : `**Owner:** <@${room.ownerId}>\n**Access:** ${room.isLocked ? 'Locked' : 'Open'} • **Visibility:** ${room.isHidden ? 'Hidden' : 'Visible'}\n\nUse the buttons below to configure your room.`,
    )
    .setTimestamp();

  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvc:rename')
      .setLabel('Rename')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:limit')
      .setLabel('Limit')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:lock')
      .setLabel(room?.isLocked ? 'Unlock' : 'Lock')
      .setStyle(room?.isLocked ? ButtonStyle.Danger : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvc:hide')
      .setLabel(room?.isHidden ? 'Unhide' : 'Hide')
      .setStyle(room?.isHidden ? ButtonStyle.Danger : ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvc:permit')
      .setLabel('Permit User')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('tempvc:kick')
      .setLabel('Kick User')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('tempvc:claim')
      .setLabel('Claim')
      .setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], components: [row1, row2] };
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
        bitrate: hub.defaultBitrate,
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
        const panel = buildTempVoiceControlPanel(tempRoom);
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
        logger.debug('[TEMP_VOICE] Error sweeping orphan channel', {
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
  // Interactive Panel Routing (Buttons, Modals, UserSelectMenus)
  // ---------------------------------------------------------------------------

  async resolveTargetTempChannel(
    interaction: ButtonInteraction | ModalSubmitInteraction | UserSelectMenuInteraction,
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
    interaction: ButtonInteraction | ModalSubmitInteraction | UserSelectMenuInteraction,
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
      await msg.edit(buildTempVoiceControlPanel(room));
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

    const action = interaction.customId.split(':')[1];
    const room = await this.resolveTargetTempChannel(interaction);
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
        content: nextLocked ? 'Room locked for `@everyone`.' : 'Room unlocked for `@everyone`.',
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
        content: nextHidden ? 'Room hidden from `@everyone`.' : 'Room visible to `@everyone`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'permit' || action === 'kick') {
      const menu = new UserSelectMenuBuilder()
        .setCustomId(`tempvc:select:${action}:${room.channelId}`)
        .setPlaceholder(
          action === 'permit' ? 'Select user(s) to permit...' : 'Select user(s) to kick...',
        )
        .setMinValues(1)
        .setMaxValues(5);

      await interaction.reply({
        content:
          action === 'permit'
            ? 'Choose who to grant access to your voice room:'
            : 'Choose who to kick and block from your voice room:',
        components: [new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
      });
    }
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
      await interaction.reply({
        content: `Renamed voice room to **${newName}**.`,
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
      await interaction.reply({
        content: limit === 0 ? 'User limit set to **Unlimited**.' : `User limit set to **${limit}**.`,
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

    const targets = interaction.values.filter((id) => id !== room.ownerId);
    if (mode === 'permit') {
      for (const uid of targets) {
        await vc.permissionOverwrites.edit(uid, {
          Connect: true,
          ViewChannel: true,
        });
      }
      await interaction.reply({
        content: `Permitted ${targets.map((id) => `<@${id}>`).join(', ')} to join **${vc.name}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (mode === 'kick') {
      for (const uid of targets) {
        await vc.permissionOverwrites.edit(uid, { Connect: false });
        const member = vc.members.get(uid);
        if (member) {
          await member.voice.disconnect('Kicked by temporary voice room owner').catch(() => {});
        }
      }
      await interaction.reply({
        content:
          targets.length > 0
            ? `Kicked & blocked ${targets.map((id) => `<@${id}>`).join(', ')}.`
            : 'No eligible members selected.',
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  async publishMasterInterface(channel: TextBasedChannel): Promise<string> {
    const sendable = channel as TextBasedChannel & {
      send: (data: unknown) => Promise<{ id: string }>;
    };
    const sent = await sendable.send(buildTempVoiceControlPanel(null));
    return sent.id;
  }
}
