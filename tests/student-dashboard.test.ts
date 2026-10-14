import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ChatInputCommandInteraction,
  MessageFlags,
  EmbedBuilder,
} from 'discord.js';
import { handleMyDashboard, myDashboardDefinition } from '../src/commands/my-dashboard.js';
import {
  serializeStudentDashboardCustomId,
  parseStudentDashboardCustomId,
} from '../src/dashboard/types.js';
import { StudentDashboardService } from '../src/dashboard/services/student-dashboard.service.js';

describe('Student Dashboard Implementation', () => {
  const sampleGuildId = '123456789012345678';
  const sampleUserId = '987654321098765432';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function createMockInteraction(userId = sampleUserId, guildId: string | null = sampleGuildId) {
    const replyMock = vi.fn().mockResolvedValue(undefined);
    const deferReplyMock = vi.fn().mockImplementation(async () => {
      mock.deferred = true;
    });
    const editReplyMock = vi.fn().mockResolvedValue(undefined);

    const mock = {
      guildId,
      user: {
        id: userId,
        username: 'StudentShiba',
        globalName: 'Shiba Student',
        displayAvatarURL: vi.fn(() => 'https://cdn.discordapp.com/avatars/sample.png'),
      },
      guild: {
        id: guildId,
        members: {
          me: { displayName: 'CHANCELLOR SHIBA' },
        },
      },
      member: {
        displayName: 'Shiba Student',
      },
      deferred: false,
      replied: false,
      reply: replyMock,
      deferReply: deferReplyMock,
      editReply: editReplyMock,
    };

    return mock;
  }

  describe('Slash Command Definition & Registration', () => {
    it('defines /my-dashboard with expected name and description', () => {
      expect(myDashboardDefinition.name).toBe('my-dashboard');
      expect(myDashboardDefinition.description).toContain('Student Dashboard');
    });

    it('rejects execution when invoked in DM (no guildId)', async () => {
      const interaction = createMockInteraction(sampleUserId, null);
      await handleMyDashboard(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.reply).toHaveBeenCalledWith({
        content: expect.stringContaining('only available inside a server'),
        flags: MessageFlags.Ephemeral,
      });
      expect(interaction.deferReply).not.toHaveBeenCalled();
    });

    it('defers ephemerally and delivers Home dashboard view', async () => {
      const interaction = createMockInteraction();

      const mockRenderHomeView = vi.spyOn(
        StudentDashboardService.prototype,
        'renderHomeView',
      ).mockResolvedValue({
        embed: new EmbedBuilder().setTitle('🎓 Student Academic Dashboard'),
        components: [],
      });

      await handleMyDashboard(interaction as unknown as ChatInputCommandInteraction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(mockRenderHomeView).toHaveBeenCalledWith({
        guildId: sampleGuildId,
        userId: sampleUserId,
        displayName: 'CHANCELLOR SHIBA',
        avatarUrl: 'https://cdn.discordapp.com/avatars/sample.png',
      });
      expect(interaction.editReply).toHaveBeenCalledWith({
        embeds: expect.any(Array),
        components: expect.any(Array),
      });
    });
  });

  describe('Custom ID Serialization and Deserialization', () => {
    it('serializes and parses state correctly within Discord character limits', () => {
      const state = {
        action: 'tab' as const,
        tab: 'schedule' as const,
        page: 2,
        userId: sampleUserId,
      };

      const customId = serializeStudentDashboardCustomId(state);
      expect(customId).toBe(`sdash:tab:schedule:2:${sampleUserId}`);
      expect(customId.length).toBeLessThanOrEqual(100);

      const parsed = parseStudentDashboardCustomId(customId);
      expect(parsed).toEqual(state);
    });

    it('handles empty/underscore userId correctly', () => {
      const state = {
        action: 'refresh' as const,
        tab: 'home' as const,
        page: 1,
        userId: '',
      };

      const customId = serializeStudentDashboardCustomId(state);
      expect(customId).toBe('sdash:refresh:home:1:_');

      const parsed = parseStudentDashboardCustomId(customId);
      expect(parsed?.userId).toBe('');
    });

    it('returns null for non-dashboard or malformed custom IDs', () => {
      expect(parseStudentDashboardCustomId('rhub:nav:BDA:Notes:1:user123')).toBeNull();
      expect(parseStudentDashboardCustomId('random_button_id')).toBeNull();
      expect(parseStudentDashboardCustomId('sdash:unknown_action:home:1:user123')).toBeNull();
      expect(parseStudentDashboardCustomId('sdash:tab:unknown_tab:1:user123')).toBeNull();
      expect(parseStudentDashboardCustomId('sdash:tab:home')).toBeNull();
    });
  });

  describe('StudentDashboardService Section Views', () => {
    let mockAcademicService: {
      getSubjectResourceCounts: ReturnType<typeof vi.fn>;
      listUserSubmissions: ReturnType<typeof vi.fn>;
      renderPermanentHomePanel: ReturnType<typeof vi.fn>;
    };
    let mockScheduleService: {
      getUpcomingOccurrences: ReturnType<typeof vi.fn>;
    };
    let mockAnnouncementRepo: {
      getRecentPublishedAnnouncements: ReturnType<typeof vi.fn>;
    };
    let mockReminderRepo: {
      getMemberPreference: ReturnType<typeof vi.fn>;
    };
    let service: StudentDashboardService;

    beforeEach(() => {
      mockAcademicService = {
        getSubjectResourceCounts: vi.fn().mockResolvedValue({ BDA: 5, LANA: 3, ATA: 2, FSP: 4 }),
        listUserSubmissions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
        renderPermanentHomePanel: vi.fn().mockReturnValue({
          embed: new EmbedBuilder().setTitle('Resource Hub'),
          components: [],
        }),
      };

      mockScheduleService = {
        getUpcomingOccurrences: vi.fn().mockResolvedValue([]),
      };

      mockAnnouncementRepo = {
        getRecentPublishedAnnouncements: vi.fn().mockResolvedValue([]),
      };

      mockReminderRepo = {
        getMemberPreference: vi.fn().mockResolvedValue(true),
      };

      service = new StudentDashboardService(
        mockAcademicService as unknown as import('../src/academic/services/academic.service.js').AcademicService,
        mockScheduleService as unknown as import('../src/scheduling/services/schedule.service.js').ScheduleService,
        mockAnnouncementRepo as unknown as import('../src/announcements/repositories/announcement.repository.js').AnnouncementRepository,
        mockReminderRepo as unknown as import('../src/scheduling/repositories/reminder.repository.js').ReminderRepository,
      );
    });

    it('renders Home view with upcoming items and announcements when available', async () => {
      mockScheduleService.getUpcomingOccurrences.mockResolvedValueOnce([
        {
          occurrence: {
            start_time: new Date('2026-10-15T10:00:00Z'),
            location: 'Room 204',
            meet_url: 'https://meet.google.com/abc-defg-hij',
          },
          event: {
            title: 'Linear Algebra Lecture 5',
            event_type: 'lecture',
          },
          subjectCode: 'LANA',
        },
      ]);

      mockAnnouncementRepo.getRecentPublishedAnnouncements.mockResolvedValueOnce([
        {
          title: 'Midterm Guidelines Released',
          content: 'Please review the exam instructions before next Monday.',
          createdAt: new Date('2026-10-14T08:00:00Z'),
          targetChannelId: 'channel_123',
        },
      ]);

      const result = await service.renderHomeView({
        guildId: sampleGuildId,
        userId: sampleUserId,
        displayName: 'Shiba Student',
      });

      expect(result.embed.data.title).toBe('🎓 Student Academic Dashboard');
      const fields = result.embed.data.fields || [];
      expect(fields.some((f) => f.name.includes('Next Up'))).toBe(true);
      expect(fields.some((f) => f.name.includes('Midterm Guidelines Released'))).toBe(true);
      expect(fields.some((f) => f.name.includes('Hub Status & Settings'))).toBe(true);
      expect(result.components.length).toBeGreaterThanOrEqual(1);
    });

    it('renders Schedule view with empty state when no classes are scheduled', async () => {
      mockScheduleService.getUpcomingOccurrences.mockResolvedValueOnce([]);

      const result = await service.renderScheduleView({
        guildId: sampleGuildId,
        userId: sampleUserId,
      });

      expect(result.embed.data.title).toContain('Class Schedule');
      expect(result.embed.data.description).toContain('No classes (lectures, tutorials, practicals) found');
    });

    it('renders Tests view with formatted assessment occurrences', async () => {
      mockScheduleService.getUpcomingOccurrences.mockResolvedValueOnce([
        {
          occurrence: {
            start_time: new Date('2026-10-20T14:00:00Z'),
            location: 'LH-1',
          },
          event: {
            title: 'Quiz 2 - Data Structures',
            event_type: 'quiz',
            description: 'Covers modules 1 to 3',
          },
          subjectCode: 'BDA',
        },
      ]);

      const result = await service.renderTestsView({
        guildId: sampleGuildId,
        userId: sampleUserId,
      });

      expect(result.embed.data.title).toContain('Tests, Quizzes & Assignment Deadlines');
      const fields = result.embed.data.fields || [];
      expect(fields.length).toBe(1);
      expect(fields[0]?.name).toContain('[BDA] Quiz 2 - Data Structures');
    });

    it('renders Announcements view with published announcements', async () => {
      mockAnnouncementRepo.getRecentPublishedAnnouncements.mockResolvedValueOnce([
        {
          title: 'Guest Lecture on AI',
          content: 'Dr. Sharma from IIT Delhi will present on Machine Learning foundations.',
          createdAt: new Date('2026-10-14T09:00:00Z'),
          targetChannelId: '999888777',
        },
      ]);

      const result = await service.renderAnnouncementsView({
        guildId: sampleGuildId,
        userId: sampleUserId,
      });

      expect(result.embed.data.title).toContain('Academic Announcements');
      const fields = result.embed.data.fields || [];
      expect(fields[0]?.name).toContain('Guest Lecture on AI');
      expect(fields[0]?.value).toContain('<#999888777>');
    });

    it('renders My Activity view with user submissions and DM reminder preferences', async () => {
      mockAcademicService.listUserSubmissions.mockResolvedValueOnce({
        items: [
          {
            id: 'sub-1',
            title: 'Lecture 1 Handwritten Notes',
            category: 'Notes',
            filename: 'notes_lec1.pdf',
            status: 'approved',
            createdAt: new Date('2026-10-13T10:00:00Z'),
          },
        ],
        total: 1,
      });
      mockReminderRepo.getMemberPreference.mockResolvedValueOnce(true);

      const result = await service.renderMyActivityView({
        guildId: sampleGuildId,
        userId: sampleUserId,
        page: 1,
      });

      expect(result.embed.data.title).toContain('My Activity & Preferences');
      const fields = result.embed.data.fields || [];
      expect(fields.some((f) => f.name.includes('Notification Preference'))).toBe(true);
      expect(fields.some((f) => f.name.includes('Lecture 1 Handwritten Notes'))).toBe(true);
      expect(fields.some((f) => f.value.includes('Approved & Published'))).toBe(true);
    });
  });
});
