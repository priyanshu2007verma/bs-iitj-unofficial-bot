import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import { handleSchedule, scheduleDefinition } from '../src/commands/schedule.js';
import * as poolModule from '../src/database/pool.js';
import { ScheduleService } from '../src/scheduling/services/schedule.service.js';

describe('/schedule Command', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleEventId = 'fc41b3ad-2c79-4702-9622-9a42097195c3';
  const sampleOccurrenceId = 'f4827923-82ab-4e06-8de1-d57d16114736';

  let mockPool: unknown;
  let deferReplyMock: ReturnType<typeof vi.fn>;
  let editReplyMock: ReturnType<typeof vi.fn>;
  let replyMock: ReturnType<typeof vi.fn>;

  const createMockInteraction = (options: { days?: number; subject?: string } = {}, inGuild = true) => {
    deferReplyMock = vi.fn().mockResolvedValue(undefined);
    editReplyMock = vi.fn().mockResolvedValue(undefined);
    replyMock = vi.fn().mockResolvedValue(undefined);

    return {
      guildId: inGuild ? sampleGuildId : null,
      options: {
        getInteger: vi.fn((name: string) => (name === 'days' ? options.days ?? null : null)),
        getString: vi.fn((name: string) => (name === 'subject' ? options.subject ?? null : null)),
      },
      deferReply: deferReplyMock,
      editReply: editReplyMock,
      reply: replyMock,
    } as unknown as ChatInputCommandInteraction;
  };

  beforeEach(() => {
    vi.restoreAllMocks();

    mockPool = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      connect: vi.fn().mockResolvedValue({
        query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
        release: vi.fn(),
      }),
    };

    vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);
  });

  it('defines /schedule with proper name, description, and options', () => {
    expect(scheduleDefinition.name).toBe('schedule');
    const json = scheduleDefinition.toJSON();
    expect(json.description).toContain('academic agenda');
    expect(json.options).toHaveLength(2);

    const daysOpt = json.options?.find((o) => o.name === 'days');
    expect(daysOpt).toBeDefined();

    const subjectOpt = json.options?.find((o) => o.name === 'subject');
    expect(subjectOpt).toBeDefined();
  });

  it('rejects execution outside of a guild and replies ephemerally', async () => {
    const interaction = createMockInteraction({}, false);

    await handleSchedule(interaction);

    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    expect(deferReplyMock).not.toHaveBeenCalled();
    expect(editReplyMock).not.toHaveBeenCalled();
  });

  it('defers reply and renders empty state when no events exist in window', async () => {
    const interaction = createMockInteraction({ days: 5 });

    vi.spyOn(ScheduleService.prototype, 'getUpcomingOccurrences').mockResolvedValueOnce([]);

    await handleSchedule(interaction);

    expect(deferReplyMock).toHaveBeenCalledTimes(1);
    expect(editReplyMock).toHaveBeenCalledTimes(1);

    const callArg = editReplyMock.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    expect(callArg.embeds).toHaveLength(1);
    const data = callArg.embeds[0].data;
    expect(data.title).toBe('📅 Academic Schedule (Next 5 Days)');
    expect(data.description).toBe('No scheduled academic events found in the next 5 days.');
  });

  it('displays both Event ID and Occurrence ID with copy-friendly formatting for each occurrence', async () => {
    const interaction = createMockInteraction({ days: 7, subject: 'BDA' });

    const mockOccurrences = [
      {
        occurrence: {
          id: sampleOccurrenceId,
          event_id: sampleEventId,
          guild_id: sampleGuildId,
          occurrence_date: '2026-10-16',
          start_time: new Date('2026-10-16T12:30:00.000Z'), // 18:00 IST
          end_time: new Date('2026-10-16T14:30:00.000Z'),   // 20:00 IST
          title: null,
          description: null,
          location: 'Lab 2',
          meet_url: 'https://meet.google.com/bda-demo',
          status: 'scheduled' as const,
          rescheduled_from_id: null,
          cancellation_reason: null,
          created_at: new Date('2026-10-10T00:00:00.000Z'),
        },
        event: {
          id: sampleEventId,
          guild_id: sampleGuildId,
          subject_id: 'sub-bda',
          title: 'BDA || Live Doubt Clearing Session',
          description: 'Q&A session',
          event_type: 'tutorial' as const,
          is_recurring: false,
          recurrence_rule: null,
          start_time: new Date('2026-10-16T12:30:00.000Z'),
          end_time: new Date('2026-10-16T14:30:00.000Z'),
          location: 'Lab 2',
          meet_url: 'https://meet.google.com/bda-demo',
          lead_time_minutes: [60],
          target_role_id: '1538774486957170759',
          is_active: true,
          created_by: 'staff-1',
          created_at: new Date('2026-10-10T00:00:00.000Z'),
          updated_at: new Date('2026-10-10T00:00:00.000Z'),
        },
        subjectCode: 'BDA',
        subjectName: 'Big Data Analysis',
      },
    ];

    const getUpcomingSpy = vi
      .spyOn(ScheduleService.prototype, 'getUpcomingOccurrences')
      .mockResolvedValueOnce(mockOccurrences);

    await handleSchedule(interaction);

    expect(getUpcomingSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        guild_id: sampleGuildId,
        subjectCode: 'BDA',
        limit: 15,
      }),
    );

    expect(editReplyMock).toHaveBeenCalledTimes(1);
    const callArg = editReplyMock.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    expect(callArg.embeds).toHaveLength(1);

    const embed = callArg.embeds[0].data;
    expect(embed.title).toBe('📅 Academic Schedule (Next 7 Days)');
    expect(embed.fields).toHaveLength(1);

    const field = embed.fields?.[0];
    expect(field?.name).toBe('[BDA] BDA || Live Doubt Clearing Session');

    // Verify explicit labels and copy-friendly backtick UUID formatting
    expect(field?.value).toContain(`**Event ID:** \`${sampleEventId}\``);
    expect(field?.value).toContain(`**Occurrence ID:** \`${sampleOccurrenceId}\``);
    expect(field?.value).toContain('Type: `TUTORIAL`');
    expect(field?.value).toContain('📍 Lab 2');
    expect(field?.value).toContain('[🔗 Link](https://meet.google.com/bda-demo)');
  });

  it('safely handles missing or empty IDs without fabricating UUIDs', async () => {
    const interaction = createMockInteraction();

    const mockOccurrences = [
      {
        occurrence: {
          id: '',
          event_id: '',
          guild_id: sampleGuildId,
          occurrence_date: '2026-10-16',
          start_time: new Date('2026-10-16T12:30:00.000Z'),
          end_time: new Date('2026-10-16T14:30:00.000Z'),
          title: null,
          description: null,
          location: null,
          meet_url: null,
          status: 'scheduled' as const,
          rescheduled_from_id: null,
          cancellation_reason: null,
          created_at: new Date('2026-10-10T00:00:00.000Z'),
        },
        event: {
          id: '',
          guild_id: sampleGuildId,
          subject_id: null,
          title: 'Legacy Event',
          description: null,
          event_type: 'lecture' as const,
          is_recurring: false,
          recurrence_rule: null,
          start_time: new Date('2026-10-16T12:30:00.000Z'),
          end_time: new Date('2026-10-16T14:30:00.000Z'),
          location: null,
          meet_url: null,
          lead_time_minutes: [60],
          target_role_id: null,
          is_active: true,
          created_by: 'staff-1',
          created_at: new Date('2026-10-10T00:00:00.000Z'),
          updated_at: new Date('2026-10-10T00:00:00.000Z'),
        },
        subjectCode: null,
        subjectName: null,
      },
    ];

    vi.spyOn(ScheduleService.prototype, 'getUpcomingOccurrences').mockResolvedValueOnce(
      mockOccurrences,
    );

    await handleSchedule(interaction);

    const callArg = editReplyMock.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    const field = callArg.embeds[0].data.fields?.[0];
    expect(field?.name).toBe('Legacy Event');
    expect(field?.value).toContain('**Event ID:** *(Not available)*');
    expect(field?.value).toContain('**Occurrence ID:** *(Not available)*');
    // Ensure no random or synthetic UUID was fabricated
    expect(field?.value).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it('defensively truncates field values exceeding Discord 1024 character limit', async () => {
    const interaction = createMockInteraction();

    const superLongLocation = 'A'.repeat(1200);
    const mockOccurrences = [
      {
        occurrence: {
          id: sampleOccurrenceId,
          event_id: sampleEventId,
          guild_id: sampleGuildId,
          occurrence_date: '2026-10-16',
          start_time: new Date('2026-10-16T12:30:00.000Z'),
          end_time: new Date('2026-10-16T14:30:00.000Z'),
          title: null,
          description: null,
          location: superLongLocation,
          meet_url: null,
          status: 'scheduled' as const,
          rescheduled_from_id: null,
          cancellation_reason: null,
          created_at: new Date('2026-10-10T00:00:00.000Z'),
        },
        event: {
          id: sampleEventId,
          guild_id: sampleGuildId,
          subject_id: null,
          title: 'Long Event',
          description: null,
          event_type: 'lecture' as const,
          is_recurring: false,
          recurrence_rule: null,
          start_time: new Date('2026-10-16T12:30:00.000Z'),
          end_time: new Date('2026-10-16T14:30:00.000Z'),
          location: superLongLocation,
          meet_url: null,
          lead_time_minutes: [60],
          target_role_id: null,
          is_active: true,
          created_by: 'staff-1',
          created_at: new Date('2026-10-10T00:00:00.000Z'),
          updated_at: new Date('2026-10-10T00:00:00.000Z'),
        },
        subjectCode: null,
        subjectName: null,
      },
    ];

    vi.spyOn(ScheduleService.prototype, 'getUpcomingOccurrences').mockResolvedValueOnce(
      mockOccurrences,
    );

    await handleSchedule(interaction);

    const callArg = editReplyMock.mock.calls[0]?.[0] as { embeds: EmbedBuilder[] };
    const field = callArg.embeds[0].data.fields?.[0];
    expect(field?.value.length).toBeLessThanOrEqual(1024);
    expect(field?.value.endsWith('...')).toBe(true);
  });
});
