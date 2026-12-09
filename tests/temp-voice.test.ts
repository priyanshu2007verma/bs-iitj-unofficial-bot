import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelType, Collection } from 'discord.js';
import {
  buildTempVoiceControlPanel,
  checkAndRecordCreationCooldown,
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

  it('builds control panel with expected buttons for master and active rooms', () => {
    const masterPanel = buildTempVoiceControlPanel(null);
    expect(masterPanel.embeds).toHaveLength(1);
    expect(masterPanel.components).toHaveLength(2);
  });
});
