import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelType, Collection, OverwriteType } from 'discord.js';
import {
  buildTempVoiceControlPanel,
  checkAndRecordCreationCooldown,
  clampBitrateToGuildMax,
  clearTempVoiceCooldowns,
  formatTempVoiceName,
  TempVoiceRepository,
  TempVoiceService,
  type ActiveTempVoiceChannel,
} from '../src/temp-voice/index.js';

describe('Temp Voice System', () => {
  beforeEach(() => {
    clearTempVoiceCooldowns();
    vi.restoreAllMocks();
  });

  it('renders room name templates with displayName, username, and index', () => {
    expect(
      formatTempVoiceName("🎧 {displayName}'s Study #{index}", {
        displayName: 'Aarav',
        username: 'aarav_iitj',
        index: 3,
      }),
    ).toBe("🎧 Aarav's Study #3");

    expect(
      formatTempVoiceName('   ', {
        displayName: 'Meera',
        username: 'meera',
        index: 1,
      }),
    ).toBe("Meera's Room");
  });

  it('enforces 5-second per-user creation cooldown', () => {
    const guildId = '111111111111111111';
    const userId = '222222222222222222';

    expect(checkAndRecordCreationCooldown(guildId, userId, 10_000)).toBe(true);
    expect(checkAndRecordCreationCooldown(guildId, userId, 12_000)).toBe(false);
    expect(checkAndRecordCreationCooldown(guildId, userId, 15_000)).toBe(true);
  });

  it('auto-deletes empty temporary voice channel when last member leaves', async () => {
    const deleteChannelMock = vi.fn().mockResolvedValue(undefined);
    const deleteActiveChannelMock = vi.fn().mockResolvedValue(true);

    const fakeRepo = {
      getActiveChannel: vi.fn().mockResolvedValue({
        channelId: '900000000000000001',
        guildId: '100000000000000001',
        hubId: 'hub-1',
        ownerId: '300000000000000001',
        controlMessageId: null,
        isLocked: false,
        isHidden: false,
        createdAt: new Date(),
      } satisfies ActiveTempVoiceChannel),
      deleteActiveChannel: deleteActiveChannelMock,
      listHubs: vi.fn().mockResolvedValue([]),
    } as unknown as TempVoiceRepository;

    const service = new TempVoiceService(fakeRepo);
    const emptyMembers = new Collection<string, { user: { bot: boolean } }>();

    const oldState = {
      guild: { id: '100000000000000001' },
      channelId: '900000000000000001',
      channel: {
        members: emptyMembers,
        delete: deleteChannelMock,
      },
    } as never;

    const newState = {
      guild: { id: '100000000000000001' },
      channelId: null,
    } as never;

    await service.handleVoiceStateUpdate(oldState, newState);

    expect(deleteChannelMock).toHaveBeenCalledTimes(1);
    expect(deleteActiveChannelMock).toHaveBeenCalledWith('900000000000000001');
  });

  it('resolves target temp channel from voice state when clicked on Master Interface', async () => {
    const room: ActiveTempVoiceChannel = {
      channelId: '900000000000000002',
      guildId: '100000000000000001',
      hubId: 'hub-1',
      ownerId: '300000000000000001',
      controlMessageId: null,
      isLocked: false,
      isHidden: false,
      createdAt: new Date(),
    };

    const getActiveChannel = vi
      .fn()
      .mockResolvedValueOnce(null) // interaction.channelId is #voice-controls (not a temp VC)
      .mockResolvedValueOnce(room); // member.voice.channelId is the temp VC

    const service = new TempVoiceService({ getActiveChannel } as unknown as TempVoiceRepository);

    const interaction = {
      channelId: '888888888888888888',
      user: { id: '300000000000000001' },
      member: { id: '300000000000000001' },
      guild: {
        members: {
          cache: new Collection([
            ['300000000000000001', { voice: { channelId: '900000000000000002' } }],
          ]),
        },
      },
    } as never;

    const resolved = await service.resolveTargetTempChannel(interaction);
    expect(resolved?.channelId).toBe('900000000000000002');
  });

  it('transfers room ownership on tempvc:claim when original owner is absent', async () => {
    const room: ActiveTempVoiceChannel = {
      channelId: '900000000000000003',
      guildId: '100000000000000001',
      hubId: 'hub-1',
      ownerId: '300000000000000001',
      controlMessageId: null,
      isLocked: false,
      isHidden: false,
      createdAt: new Date(),
    };

    const updateActiveChannelState = vi.fn().mockResolvedValue({
      ...room,
      ownerId: '300000000000000002',
    });

    const editMock = vi.fn().mockResolvedValue(undefined);
    const replyMock = vi.fn().mockResolvedValue(undefined);

    const service = new TempVoiceService({
      getActiveChannel: vi.fn().mockResolvedValue(room),
      updateActiveChannelState,
    } as unknown as TempVoiceRepository);

    const vcMembers = new Collection([
      ['300000000000000002', { id: '300000000000000002', user: { bot: false } }],
    ]);

    const interaction = {
      customId: 'tempvc:claim',
      channelId: '900000000000000003',
      guildId: '100000000000000001',
      user: { id: '300000000000000002' },
      guild: {
        channels: {
          fetch: vi.fn().mockResolvedValue({
            id: '900000000000000003',
            name: "Aarav's Room",
            type: ChannelType.GuildVoice,
            members: vcMembers,
            permissionOverwrites: { edit: editMock, delete: vi.fn().mockResolvedValue(undefined) },
          }),
        },
      },
      reply: replyMock,
    } as never;

    await service.handleButtonInteraction(interaction);

    expect(editMock).toHaveBeenCalledWith(
      '300000000000000002',
      expect.objectContaining({ ManageChannels: true, MoveMembers: true }),
    );
    expect(updateActiveChannelState).toHaveBeenCalledWith('900000000000000003', {
      ownerId: '300000000000000002',
    });
    expect(replyMock).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('You are now the owner') }),
    );
  });

  it('cleans up orphan and empty temporary voice channels on startup', async () => {
    const deleteMissingDb = vi.fn().mockResolvedValue(true);
    const deleteEmptyDiscord = vi.fn().mockResolvedValue(undefined);

    const fakeRepo = {
      listActiveChannels: vi.fn().mockResolvedValue([
        {
          channelId: '900000000000000010',
          guildId: '100000000000000001',
          hubId: null,
          ownerId: '1',
          controlMessageId: null,
          isLocked: false,
          isHidden: false,
          createdAt: new Date(),
        },
        {
          channelId: '900000000000000011',
          guildId: '100000000000000001',
          hubId: null,
          ownerId: '1',
          controlMessageId: null,
          isLocked: false,
          isHidden: false,
          createdAt: new Date(),
        },
      ]),
      deleteActiveChannel: deleteMissingDb,
    } as unknown as TempVoiceRepository;

    const service = new TempVoiceService(fakeRepo);
    const client = {
      channels: {
        fetch: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            type: ChannelType.GuildVoice,
            members: new Collection(),
            delete: deleteEmptyDiscord,
          }),
      },
    } as never;

    const cleaned = await service.cleanupOrphanTempChannels(client);
    expect(cleaned).toBe(2);
    expect(deleteEmptyDiscord).toHaveBeenCalledTimes(1);
    expect(deleteMissingDb).toHaveBeenCalledTimes(2);
  });

  it('builds control panel with 3 button rows, minimalist symbols, and dynamic lock/hide telemetry', () => {
    const masterPanel = buildTempVoiceControlPanel(
      null,
      null,
      'https://cdn.discordapp.com/icons/1/server.png',
    );
    expect(masterPanel.embeds).toHaveLength(1);
    expect(masterPanel.components).toHaveLength(3);
    expect(masterPanel.embeds[0]?.data.title).toBe('◈ Master Voice Control Interface');
    expect(masterPanel.embeds[0]?.data.thumbnail?.url).toBe(
      'https://cdn.discordapp.com/icons/1/server.png',
    );
    expect(masterPanel.embeds[0]?.data.description).toContain('▸ **Room**');
    expect(masterPanel.embeds[0]?.data.footer?.text).toBe(
      'Controls apply automatically to your active temporary voice channel',
    );

    const masterRow1 = masterPanel.components[0]!.toJSON();
    const masterRow2 = masterPanel.components[1]!.toJSON();
    const masterRow3 = masterPanel.components[2]!.toJSON();
    expect(masterRow1.components.map((c) => c.label)).toEqual([
      '▸ Rename',
      '◉ Limit',
      '◈ Lock',
      '⊘ Hide',
      '∿ Bitrate',
    ]);
    expect(masterRow2.components.map((c) => c.label)).toEqual([
      '+ Permit',
      '− Block',
      '✕ Kick',
      '↻ Reset Perms',
    ]);
    expect(masterRow3.components.map((c) => c.label)).toEqual([
      '⇄ Transfer',
      '★ Claim',
      'ⓘ Room Info',
      '■ Delete VC',
    ]);

    const lockedRoom: ActiveTempVoiceChannel = {
      channelId: '900000000000000099',
      guildId: '100000000000000001',
      hubId: null,
      ownerId: '300000000000000001',
      controlMessageId: null,
      isLocked: true,
      isHidden: true,
      createdAt: new Date(),
    };

    const activePanel = buildTempVoiceControlPanel(lockedRoom);
    expect(activePanel.embeds[0]?.data.color).toBe(0xef4444);
    expect(activePanel.components).toHaveLength(3);
    const row1Json = activePanel.components[0]!.toJSON();
    expect(row1Json.components[2]?.label).toBe('◈ Unlock');
    expect(row1Json.components[3]?.label).toBe('⊘ Unhide');
  });

  it('clamps requested bitrate to guild maximumBitrate', () => {
    expect(clampBitrateToGuildMax(256_000, 96_000)).toBe(96_000);
    expect(clampBitrateToGuildMax(128_000, 256_000)).toBe(128_000);
    expect(clampBitrateToGuildMax(4_000, 96_000)).toBe(8_000);
  });

  it('distinguishes block (denies Connect+ViewChannel) from kick (disconnect only)', async () => {
    const room: ActiveTempVoiceChannel = {
      channelId: '900000000000000020',
      guildId: '100000000000000001',
      hubId: null,
      ownerId: '300000000000000001',
      controlMessageId: null,
      isLocked: false,
      isHidden: false,
      createdAt: new Date(),
    };

    const editMock = vi.fn().mockResolvedValue(undefined);
    const disconnectMock = vi.fn().mockResolvedValue(undefined);
    const updateMock = vi.fn().mockResolvedValue(undefined);

    const vcMembers = new Collection([
      ['300000000000000055', { voice: { disconnect: disconnectMock } }],
    ]);

    const service = new TempVoiceService({
      getActiveChannel: vi.fn().mockResolvedValue(room),
    } as unknown as TempVoiceRepository);

    const baseInteraction = {
      guildId: '100000000000000001',
      user: { id: '300000000000000001' },
      values: ['300000000000000055'],
      guild: {
        channels: {
          fetch: vi.fn().mockResolvedValue({
            id: '900000000000000020',
            name: 'Study Room',
            type: ChannelType.GuildVoice,
            members: vcMembers,
            permissionOverwrites: { edit: editMock },
          }),
        },
      },
      update: updateMock,
    };

    // Kick: disconnects without editing overwrites
    await service.handleUserSelectMenu({
      ...baseInteraction,
      customId: 'tempvc:select:kick:900000000000000020',
    } as never);
    expect(disconnectMock).toHaveBeenCalledTimes(1);
    expect(editMock).not.toHaveBeenCalled();

    // Block: denies Connect & ViewChannel and disconnects
    await service.handleUserSelectMenu({
      ...baseInteraction,
      customId: 'tempvc:select:block:900000000000000020',
    } as never);
    expect(editMock).toHaveBeenCalledWith('300000000000000055', {
      Connect: false,
      ViewChannel: false,
    });
    expect(disconnectMock).toHaveBeenCalledTimes(2);
  });

  it('resets custom member overwrites on clear_perms while preserving owner and bot', async () => {
    const room: ActiveTempVoiceChannel = {
      channelId: '900000000000000021',
      guildId: '100000000000000001',
      hubId: null,
      ownerId: '300000000000000001',
      controlMessageId: null,
      isLocked: false,
      isHidden: false,
      createdAt: new Date(),
    };

    const deleteOverwriteMock = vi.fn().mockResolvedValue(undefined);
    const replyMock = vi.fn().mockResolvedValue(undefined);
    const overwriteCache = new Collection([
      ['300000000000000001', { id: '300000000000000001', type: OverwriteType.Member }],
      ['999999999999999999', { id: '999999999999999999', type: OverwriteType.Member }],
      ['300000000000000077', { id: '300000000000000077', type: OverwriteType.Member }],
    ]);

    const service = new TempVoiceService({
      getActiveChannel: vi.fn().mockResolvedValue(room),
    } as unknown as TempVoiceRepository);

    await service.handleButtonInteraction({
      customId: 'tempvc:clear_perms',
      channelId: '900000000000000021',
      guildId: '100000000000000001',
      user: { id: '300000000000000001' },
      guild: {
        members: { me: { id: '999999999999999999' } },
        channels: {
          fetch: vi.fn().mockResolvedValue({
            id: '900000000000000021',
            type: ChannelType.GuildVoice,
            permissionOverwrites: { cache: overwriteCache, delete: deleteOverwriteMock },
          }),
        },
      },
      reply: replyMock,
    } as never);

    expect(deleteOverwriteMock).toHaveBeenCalledTimes(1);
    expect(deleteOverwriteMock).toHaveBeenCalledWith('300000000000000077');
  });

  it('transfers ownership via tempvc:select:transfer and deletes VC via delete_confirm', async () => {
    const room: ActiveTempVoiceChannel = {
      channelId: '900000000000000022',
      guildId: '100000000000000001',
      hubId: null,
      ownerId: '300000000000000001',
      controlMessageId: null,
      isLocked: false,
      isHidden: false,
      createdAt: new Date(),
    };

    const updateActiveChannelState = vi.fn().mockResolvedValue({
      ...room,
      ownerId: '300000000000000088',
    });
    const deleteActiveChannel = vi.fn().mockResolvedValue(true);
    const editMock = vi.fn().mockResolvedValue(undefined);
    const deleteOwMock = vi.fn().mockResolvedValue(undefined);
    const deleteChannelMock = vi.fn().mockResolvedValue(undefined);
    const updateMock = vi.fn().mockResolvedValue(undefined);

    const service = new TempVoiceService({
      getActiveChannel: vi.fn().mockResolvedValue(room),
      updateActiveChannelState,
      deleteActiveChannel,
    } as unknown as TempVoiceRepository);

    const vcObj = {
      id: '900000000000000022',
      name: 'Room',
      type: ChannelType.GuildVoice,
      permissionOverwrites: { edit: editMock, delete: deleteOwMock },
      delete: deleteChannelMock,
    };

    await service.handleUserSelectMenu({
      customId: 'tempvc:select:transfer:900000000000000022',
      guildId: '100000000000000001',
      user: { id: '300000000000000001' },
      values: ['300000000000000088'],
      guild: { channels: { fetch: vi.fn().mockResolvedValue(vcObj) } },
      update: updateMock,
    } as never);

    expect(updateActiveChannelState).toHaveBeenCalledWith('900000000000000022', {
      ownerId: '300000000000000088',
    });

    await service.handleButtonInteraction({
      customId: 'tempvc:delete_confirm:900000000000000022',
      channelId: '900000000000000022',
      guildId: '100000000000000001',
      user: { id: '300000000000000001', tag: 'owner#0001' },
      guild: { channels: { fetch: vi.fn().mockResolvedValue(vcObj) } },
      update: updateMock,
    } as never);

    expect(deleteChannelMock).toHaveBeenCalledTimes(1);
    expect(deleteActiveChannel).toHaveBeenCalledWith('900000000000000022');
  });
});
