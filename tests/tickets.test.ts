import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelType, Collection, OverwriteType, PermissionFlagsBits } from 'discord.js';
import {
  buildTicketPermissionOverwrites,
  formatTicketChannelName,
  formatTicketTranscriptMarkdown,
  TicketRepository,
  TicketService,
  type SupportTicket,
  type TicketPanel,
} from '../src/tickets/index.js';

describe('Ticket System', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('formats sequential ticket channel names cleanly', () => {
    expect(formatTicketChannelName(1)).toBe('ticket-0001');
    expect(formatTicketChannelName(42)).toBe('ticket-0042');
    expect(formatTicketChannelName(1234)).toBe('ticket-1234');
  });

  it('generates private permission overwrites for @everyone, opener, bot, and support roles', () => {
    const overwrites = buildTicketPermissionOverwrites({
      guildId: '100000000000000001',
      openerId: '200000000000000001',
      botId: '300000000000000001',
      supportRoleIds: ['400000000000000001', '400000000000000001', '100000000000000001'],
    });

    expect(overwrites).toHaveLength(4);
    expect(overwrites[0]).toEqual({
      id: '100000000000000001',
      type: OverwriteType.Role,
      deny: [PermissionFlagsBits.ViewChannel],
    });
    expect(overwrites[1]).toMatchObject({
      id: '200000000000000001',
      type: OverwriteType.Member,
    });
    expect(overwrites[2]).toMatchObject({
      id: '300000000000000001',
      type: OverwriteType.Member,
    });
    expect(overwrites[3]).toMatchObject({
      id: '400000000000000001',
      type: OverwriteType.Role,
    });
  });

  it('enforces maxOpenPerUser limit when opening a ticket', async () => {
    const fakeRepo = {
      countOpenTicketsByUser: vi.fn().mockResolvedValue(1),
    } as unknown as TicketRepository;

    const service = new TicketService(fakeRepo);
    const panel: TicketPanel = {
      id: 'panel-1',
      guildId: '100000000000000001',
      name: 'Support',
      channelId: null,
      discordMessageId: null,
      displayMode: 'buttons',
      title: 'Support',
      description: 'Help',
      embedColor: '#5865F2',
      transcriptChannelId: null,
      maxOpenPerUser: 1,
      categories: [
        {
          id: 'general',
          label: 'General',
          description: '',
          emoji: null,
          style: 'Primary',
          targetCategoryId: '500000000000000001',
          supportRoleIds: [],
          welcomeMessage: 'Hi',
          askSubjectModal: false,
          modalPrompt: 'Subject',
        },
      ],
      enabled: true,
      createdBy: '999',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    await expect(
      service.openTicket({
        guild: { id: '100000000000000001' } as never,
        panel,
        category: panel.categories[0]!,
        openerId: '200000000000000001',
        openerTag: 'student#0001',
        subject: null,
      }),
    ).rejects.toThrow(/maximum allowed: 1/i);
  });

  it('handles claim and unclaim state transitions via ticket:claim button', async () => {
    const openTicket: SupportTicket = {
      id: '10',
      guildId: '100000000000000001',
      ticketNumber: 5,
      panelId: null,
      categoryKey: 'general',
      categoryLabel: 'General Support',
      channelId: '700000000000000001',
      openerId: '200000000000000001',
      claimedBy: null,
      status: 'OPEN',
      subject: 'Need help with Moodle',
      transcriptMarkdown: null,
      closedBy: null,
      closeReason: null,
      createdAt: new Date(),
      closedAt: null,
    };

    const updateTicketClaim = vi.fn().mockResolvedValue({
      ...openTicket,
      claimedBy: '300000000000000009',
      status: 'CLAIMED',
    });

    const service = new TicketService({
      getTicketByChannelId: vi.fn().mockResolvedValue(openTicket),
      updateTicketClaim,
    } as unknown as TicketRepository);

    const updateMock = vi.fn().mockResolvedValue(undefined);
    const interaction = {
      customId: 'ticket:claim',
      channelId: '700000000000000001',
      guildId: '100000000000000001',
      user: { id: '300000000000000009' },
      guild: { ownerId: '300000000000000009' },
      member: { permissions: PermissionFlagsBits.Administrator.toString(), roles: new Collection() },
      update: updateMock,
    } as never;

    await service.handleButtonInteraction(interaction);

    expect(updateTicketClaim).toHaveBeenCalledWith('10', '300000000000000009');
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('formats Markdown transcripts with metadata, messages, and attachments', () => {
    const md = formatTicketTranscriptMarkdown({
      ticketNumber: 7,
      categoryLabel: 'Academic Help',
      openerId: '200000000000000001',
      closedById: '300000000000000009',
      closeReason: 'Resolved',
      subject: 'Course registration query',
      createdAt: new Date('2026-12-09T04:00:00.000Z'),
      closedAt: new Date('2026-12-09T04:30:00.000Z'),
      messages: [
        {
          createdAt: new Date('2026-12-09T04:01:00.000Z'),
          authorTag: 'student',
          authorId: '200000000000000001',
          content: 'Hello, here is my screenshot.',
          attachmentUrls: ['https://cdn.discordapp.com/attachments/1/2/screen.png'],
        },
        {
          createdAt: new Date('2026-12-09T04:05:00.000Z'),
          authorTag: 'mod',
          authorId: '300000000000000009',
          content: 'Got it, sorted!',
        },
      ],
    });

    expect(md).toContain('# Ticket #0007 — Academic Help');
    expect(md).toContain('- **Subject:** Course registration query');
    expect(md).toContain('- **Close Reason:** Resolved');
    expect(md).toContain('**[2026-12-09 04:01:00 UTC] @student:** Hello, here is my screenshot.');
    expect(md).toContain('Attachment: https://cdn.discordapp.com/attachments/1/2/screen.png');
    expect(md).toContain('**[2026-12-09 04:05:00 UTC] @mod:** Got it, sorted!');
  });

  it('renders ticket panel in select mode when displayMode is select', () => {
    const service = new TicketService({} as TicketRepository);
    const panel: TicketPanel = {
      id: 'panel-2',
      guildId: '100000000000000001',
      name: 'Desk',
      channelId: null,
      discordMessageId: null,
      displayMode: 'select',
      title: 'Desk',
      description: 'Pick one',
      embedColor: '#5865F2',
      transcriptChannelId: null,
      maxOpenPerUser: 2,
      categories: [
        {
          id: 'bug',
          label: 'Bug Report',
          description: 'Report an issue',
          emoji: null,
          style: 'Danger',
          targetCategoryId: '500000000000000001',
          supportRoleIds: [],
          welcomeMessage: 'Hi',
          askSubjectModal: true,
          modalPrompt: 'Describe the bug',
        },
      ],
      enabled: true,
      createdBy: '999',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const rendered = service.buildPanelMessage(panel);
    expect(rendered.embeds).toHaveLength(1);
    expect(rendered.components).toHaveLength(1);
    expect(rendered.components[0]?.toJSON().components[0]?.type).toBe(3); // StringSelectMenu
    expect(ChannelType.GuildText).toBe(0);
  });
});
