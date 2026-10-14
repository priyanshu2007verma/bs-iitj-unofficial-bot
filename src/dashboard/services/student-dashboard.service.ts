import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import type { Pool } from 'pg';
import { getPool } from '../../database/pool.js';
import { AcademicService } from '../../academic/services/academic.service.js';
import { ScheduleService } from '../../scheduling/services/schedule.service.js';
import { ScheduleRepository } from '../../scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../../scheduling/repositories/reminder.repository.js';
import { AnnouncementRepository } from '../../announcements/repositories/announcement.repository.js';
import { formatIstDateTime } from '../../scheduling/timezone.js';
import {
  serializeStudentDashboardCustomId,
  type StudentDashboardTab,
} from '../types.js';

export interface DashboardViewResult {
  embed: EmbedBuilder;
  components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[];
}

export class StudentDashboardService {
  constructor(
    private readonly academicService: AcademicService,
    private readonly scheduleService: ScheduleService,
    private readonly announcementRepo: AnnouncementRepository,
    private readonly reminderRepo: ReminderRepository,
  ) {}

  public static createDefault(pool: Pool = getPool()): StudentDashboardService {
    const academicService = new AcademicService();
    const scheduleRepo = new ScheduleRepository(pool);
    const reminderRepo = new ReminderRepository(pool);
    const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);
    const announcementRepo = new AnnouncementRepository(pool);
    return new StudentDashboardService(
      academicService,
      scheduleService,
      announcementRepo,
      reminderRepo,
    );
  }

  /**
   * Builds the standard interactive navigation bar for the Student Dashboard.
   * - Select Menu: Quick tab jumping
   * - Button Row: Home, Refresh, Direct links
   */
  public buildNavigationComponents(
    currentTab: StudentDashboardTab,
    userId: string,
    page: number = 1,
  ): (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[] {
    const safeUserId = userId && userId.trim().length > 0 ? userId.trim() : '_';

    // 1. Dropdown Select Menu for tabs
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(
        serializeStudentDashboardCustomId({
          action: 'tab',
          tab: currentTab,
          page,
          userId: safeUserId,
        }),
      )
      .setPlaceholder('🧭 Navigate Dashboard Sections...')
      .addOptions(
        new StringSelectMenuOptionBuilder()
          .setLabel('Home Overview')
          .setValue('home')
          .setDescription('Welcome, upcoming items & summary')
          .setEmoji('🏠')
          .setDefault(currentTab === 'home'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Resource Hub')
          .setValue('resources')
          .setDescription('Course materials, notes & slides')
          .setEmoji('📚')
          .setDefault(currentTab === 'resources'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Schedule & Deadlines')
          .setValue('schedule')
          .setDescription('Upcoming lectures, tutorials & practicals')
          .setEmoji('📅')
          .setDefault(currentTab === 'schedule'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Tests & Quizzes')
          .setValue('tests')
          .setDescription('Upcoming quizzes, exams & assessments')
          .setEmoji('📝')
          .setDefault(currentTab === 'tests'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Announcements')
          .setValue('announcements')
          .setDescription('Official notices & academic updates')
          .setEmoji('📢')
          .setDefault(currentTab === 'announcements'),
        new StringSelectMenuOptionBuilder()
          .setLabel('My Activity & Alerts')
          .setValue('activity')
          .setDescription('Your resource uploads & DM preferences')
          .setEmoji('👤')
          .setDefault(currentTab === 'activity'),
      );

    const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu);

    // 2. Action buttons: Home, Refresh, and section quick-switches
    const buttonRow = new ActionRowBuilder<ButtonBuilder>();

    if (currentTab !== 'home') {
      buttonRow.addComponents(
        new ButtonBuilder()
          .setCustomId(
            serializeStudentDashboardCustomId({
              action: 'tab',
              tab: 'home',
              page: 1,
              userId: safeUserId,
            }),
          )
          .setLabel('🏠 Home')
          .setStyle(ButtonStyle.Secondary),
      );
    }

    buttonRow.addComponents(
      new ButtonBuilder()
        .setCustomId(
          serializeStudentDashboardCustomId({
            action: 'refresh',
            tab: currentTab,
            page,
            userId: safeUserId,
          }),
        )
        .setLabel('🔄 Refresh')
        .setStyle(ButtonStyle.Primary),
    );

    return [selectRow, buttonRow];
  }

  /**
   * Home Dashboard View:
   * Aggregates welcome greeting, next upcoming academic occurrences, latest announcement,
   * resource counts summary, and student reminder setting.
   */
  public async renderHomeView(input: {
    guildId: string;
    userId: string;
    displayName: string;
    avatarUrl?: string;
  }): Promise<DashboardViewResult> {
    const { guildId, userId, displayName, avatarUrl } = input;
    const now = new Date();
    const forwardWindow = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    // Fetch live data concurrently
    const [upcomingOccurrences, recentAnnouncements, isDmEnabled, subjectCounts] =
      await Promise.all([
        this.scheduleService
          .getUpcomingOccurrences({
            guild_id: guildId,
            from: now,
            to: forwardWindow,
            limit: 4,
          })
          .catch(() => []),
        this.announcementRepo.getRecentPublishedAnnouncements(guildId, 1).catch(() => []),
        this.reminderRepo.getMemberPreference(guildId, userId).catch(() => false),
        this.academicService.getSubjectResourceCounts(guildId).catch(() => ({})),
      ]);

    const totalResources = Object.values(subjectCounts).reduce(
      (acc: number, count: unknown) => acc + (typeof count === 'number' ? count : 0),
      0,
    );

    const embed = new EmbedBuilder()
      .setTitle(`🎓 Student Academic Dashboard`)
      .setDescription(
        `Welcome back, **${displayName}**! Here is your unified academic overview for **BS IIT Jodhpur**.\n\n` +
          `Use the navigation menu below to explore study resources, class schedules, exam deadlines, and announcements.`,
      )
      .setColor(0x5865f2)
      .setFooter({
        text: 'BS IIT Jodhpur • Student Dashboard (Private Ephemeral Session)',
      })
      .setTimestamp();

    if (avatarUrl) {
      embed.setThumbnail(avatarUrl);
    }

    // 1. Next Upcoming Class / Assessment
    if (upcomingOccurrences.length > 0) {
      const nextOcc = upcomingOccurrences[0]!;
      const timeStr = formatIstDateTime(nextOcc.occurrence.start_time);
      const subBadge = nextOcc.subjectCode ? `[${nextOcc.subjectCode}] ` : '';
      let details = `🕒 **${timeStr}**\nType: \`${nextOcc.event.event_type.replace('_', ' ').toUpperCase()}\``;
      if (nextOcc.occurrence.location) details += ` • 📍 ${nextOcc.occurrence.location}`;
      if (nextOcc.occurrence.meet_url) details += ` • [🔗 Join Link](${nextOcc.occurrence.meet_url})`;

      embed.addFields({
        name: `⏰ Next Up: ${subBadge}${nextOcc.event.title}`,
        value: details,
        inline: false,
      });
    } else {
      embed.addFields({
        name: '⏰ Next Up',
        value: 'No classes or deadlines scheduled in the next 14 days.',
        inline: false,
      });
    }

    // 2. Latest Academic Announcement
    if (recentAnnouncements.length > 0) {
      const latestAnn = recentAnnouncements[0]!;
      const dateStr = latestAnn.createdAt
        ? latestAnn.createdAt.toISOString().split('T')[0]
        : 'Recent';
      const snippet =
        latestAnn.content.length > 180
          ? `${latestAnn.content.slice(0, 177)}...`
          : latestAnn.content;

      embed.addFields({
        name: `📢 Latest Announcement: ${latestAnn.title} (${dateStr})`,
        value: snippet,
        inline: false,
      });
    } else {
      embed.addFields({
        name: '📢 Announcements',
        value: 'No published announcements available at this time.',
        inline: false,
      });
    }

    // 3. Quick Stats & Preferences
    embed.addFields({
      name: '📊 Hub Status & Settings',
      value:
        `• **Published Resources:** \`${totalResources}\` files across Semester 1 courses\n` +
        `• **Personal DM Alerts:** ${isDmEnabled ? '✅ `Enabled`' : '❌ `Disabled (Opted-out)`'}\n` +
        `• **Active Courses:** \`BDA\`, \`LANA\`, \`ATA\`, \`FSP\``,
      inline: false,
    });

    const components = this.buildNavigationComponents('home', userId, 1);
    return { embed, components };
  }

  /**
   * Schedule & Deadlines View:
   * Shows next 14 days of classes (lectures, tutorials, practicals).
   */
  public async renderScheduleView(input: {
    guildId: string;
    userId: string;
  }): Promise<DashboardViewResult> {
    const { guildId, userId } = input;
    const now = new Date();
    const forwardWindow = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    const items = await this.scheduleService
      .getUpcomingOccurrences({
        guild_id: guildId,
        from: now,
        to: forwardWindow,
        limit: 10,
      })
      .catch(() => []);

    const classItems = items.filter(
      (item: { event: { event_type: string } }) =>
        ['lecture', 'tutorial', 'practical'].includes(item.event.event_type),
    );

    const embed = new EmbedBuilder()
      .setTitle('📅 Class Schedule (Next 14 Days)')
      .setColor(0x1890ff)
      .setFooter({ text: 'BS IIT Jodhpur • Asia/Kolkata (IST)' })
      .setTimestamp();

    if (classItems.length === 0) {
      embed.setDescription(
        'No classes (lectures, tutorials, practicals) found scheduled for the next 14 days.\n\n' +
          '*Check back later or contact your course instructors if a session should be scheduled.*',
      );
    } else {
      embed.setDescription(
        `Found **${classItems.length}** upcoming session${classItems.length === 1 ? '' : 's'} across your courses:`,
      );
      for (const item of classItems) {
        const timeStr = formatIstDateTime(item.occurrence.start_time);
        const subBadge = item.subjectCode ? `[${item.subjectCode}] ` : '';
        let desc = `🕒 **${timeStr}**\nType: \`${item.event.event_type.toUpperCase()}\``;
        if (item.occurrence.location) desc += ` • 📍 ${item.occurrence.location}`;
        if (item.occurrence.meet_url) desc += ` • [🔗 Join Meeting](${item.occurrence.meet_url})`;

        embed.addFields({
          name: `${subBadge}${item.event.title}`,
          value: desc,
          inline: false,
        });
      }
    }

    const components = this.buildNavigationComponents('schedule', userId, 1);
    return { embed, components };
  }

  /**
   * Tests & Quizzes View:
   * Shows next 30 days of assessment deadlines (quizzes, exams, assignment deadlines, presentations).
   */
  public async renderTestsView(input: {
    guildId: string;
    userId: string;
  }): Promise<DashboardViewResult> {
    const { guildId, userId } = input;
    const now = new Date();
    const forwardWindow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const items = await this.scheduleService
      .getUpcomingOccurrences({
        guild_id: guildId,
        from: now,
        to: forwardWindow,
        limit: 10,
      })
      .catch(() => []);

    const testItems = items.filter(
      (item: { event: { event_type: string } }) =>
        ['quiz', 'exam', 'assignment_deadline', 'project_presentation'].includes(
          item.event.event_type,
        ),
    );

    const embed = new EmbedBuilder()
      .setTitle('📝 Tests, Quizzes & Assignment Deadlines')
      .setColor(0xff4d4f)
      .setFooter({ text: 'BS IIT Jodhpur • Assessments for next 30 days (IST)' })
      .setTimestamp();

    if (testItems.length === 0) {
      embed.setDescription(
        'No upcoming tests, quizzes, or assignment deadlines found scheduled for the next 30 days.\n\n' +
          '*Upcoming exams and submission deadlines will appear here once announced.*',
      );
    } else {
      embed.setDescription(
        `Showing **${testItems.length}** upcoming assessment${testItems.length === 1 ? '' : 's'}:`,
      );
      for (const item of testItems) {
        const timeStr = formatIstDateTime(item.occurrence.start_time);
        const subBadge = item.subjectCode ? `[${item.subjectCode}] ` : '';
        let desc = `🕒 **${timeStr}**\nType: \`${item.event.event_type.replace('_', ' ').toUpperCase()}\``;
        if (item.occurrence.location) desc += ` • 📍 ${item.occurrence.location}`;
        if (item.event.description) desc += `\n*${item.event.description}*`;

        embed.addFields({
          name: `${subBadge}${item.event.title}`,
          value: desc,
          inline: false,
        });
      }
    }

    const components = this.buildNavigationComponents('tests', userId, 1);
    return { embed, components };
  }

  /**
   * Announcements View:
   * Lists recent official announcements published to the guild.
   */
  public async renderAnnouncementsView(input: {
    guildId: string;
    userId: string;
    limit?: number;
  }): Promise<DashboardViewResult> {
    const { guildId, userId, limit = 5 } = input;
    const announcements = await this.announcementRepo
      .getRecentPublishedAnnouncements(guildId, limit)
      .catch(() => []);

    const embed = new EmbedBuilder()
      .setTitle('📢 Academic Announcements')
      .setColor(0x5865f2)
      .setFooter({ text: 'BS IIT Jodhpur • Official Announcements' })
      .setTimestamp();

    if (announcements.length === 0) {
      embed.setDescription(
        'No published academic announcements available for this server yet.\n\n' +
          '*Check back later for official updates from course staff.*',
      );
    } else {
      embed.setDescription(`Showing the latest **${announcements.length}** published announcements:\n`);
      for (let i = 0; i < announcements.length; i++) {
        const ann = announcements[i]!;
        const dateStr = ann.createdAt ? ann.createdAt.toISOString().split('T')[0] : 'Recent';
        const snippet = ann.content.length > 250 ? `${ann.content.slice(0, 247)}...` : ann.content;

        embed.addFields({
          name: `${i + 1}. ${ann.title} — \`${dateStr}\``,
          value: `${snippet}\n*Channel: <#${ann.targetChannelId}>*`,
          inline: false,
        });
      }
    }

    const components = this.buildNavigationComponents('announcements', userId, 1);
    return { embed, components };
  }

  /**
   * My Activity & Alerts View:
   * Shows student's own resource contributions and personal notification settings.
   */
  public async renderMyActivityView(input: {
    guildId: string;
    userId: string;
    page?: number;
  }): Promise<DashboardViewResult> {
    const { guildId, userId, page = 1 } = input;
    const limit = 5;
    const offset = (page - 1) * limit;

    const [userSubmissionsResult, isDmEnabled] = await Promise.all([
      this.academicService.listUserSubmissions(guildId, userId, limit, offset).catch(() => ({
        items: [],
        total: 0,
      })),
      this.reminderRepo.getMemberPreference(guildId, userId).catch(() => false),
    ]);

    const totalPages = Math.ceil(userSubmissionsResult.total / limit) || 1;

    const embed = new EmbedBuilder()
      .setTitle('👤 My Activity & Preferences')
      .setColor(0x5865f2)
      .setFooter({
        text: `Page ${page} of ${totalPages} • Total Submissions: ${userSubmissionsResult.total}`,
      })
      .setTimestamp();

    // Preferences Field
    embed.addFields({
      name: '⚙️ Direct Message Notification Preference',
      value:
        `Status: ${isDmEnabled ? '🔔 **Enabled** (Receiving 24h & 1h class/exam alerts)' : '🔕 **Disabled** (Opted out of DMs)'}\n` +
        `*Adjust setting anytime using \`/reminders action:enable\` or \`/reminders action:disable\`.*`,
      inline: false,
    });

    // Submissions Field
    if (userSubmissionsResult.items.length === 0) {
      embed.addFields({
        name: '📝 My Resource Submissions',
        value:
          'You have not submitted any study resources yet.\n\n' +
          'Share lecture notes, slides, or assignments using `/resource-add` with a URL or document attachment!',
        inline: false,
      });
    } else {
      embed.addFields({
        name: `📝 My Resource Submissions (${userSubmissionsResult.total} Total)`,
        value: 'Submissions are reviewed by course staff before publishing to the catalog:',
        inline: false,
      });

      for (let i = 0; i < userSubmissionsResult.items.length; i++) {
        const sub = userSubmissionsResult.items[i]!;
        const title = sub.title.length > 55 ? `${sub.title.slice(0, 52)}...` : sub.title;
        const dateStr = sub.createdAt ? sub.createdAt.toISOString().split('T')[0] : 'Unknown';

        let statusBadge = `\`${sub.status}\``;
        if (sub.status === 'pending_review') {
          statusBadge = '⏳ **Pending Staff Review**';
        } else if (sub.status === 'approved') {
          statusBadge = '✅ **Approved & Published**';
        } else if (sub.status === 'rejected') {
          statusBadge = '❌ **Rejected**';
        } else if (sub.status === 'pending_verification') {
          statusBadge = '⚠️ **Verification Required**';
        } else if (sub.status === 'upload_failed') {
          statusBadge = '⚠️ **Upload Failed**';
        }

        embed.addFields({
          name: `${(page - 1) * limit + i + 1}. [${sub.category}] ${title}`,
          value:
            `• **Status:** ${statusBadge}\n` +
            `• **File:** \`${sub.filename}\` • **Date:** ${dateStr}` +
            (sub.failureReason && sub.status === 'rejected'
              ? `\n• **Feedback:** ${sub.failureReason.slice(0, 120)}`
              : ''),
          inline: false,
        });
      }
    }

    const navComponents = this.buildNavigationComponents('activity', userId, page);

    // If multiple pages of submissions, add previous/next pagination buttons to buttonRow
    if (totalPages > 1) {
      const paginationRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            serializeStudentDashboardCustomId({
              action: 'tab',
              tab: 'activity',
              page: Math.max(1, page - 1),
              userId,
            }),
          )
          .setLabel('◀ Prev Submissions')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 1),
        new ButtonBuilder()
          .setCustomId(
            serializeStudentDashboardCustomId({
              action: 'tab',
              tab: 'activity',
              page: page + 1,
              userId,
            }),
          )
          .setLabel('Next Submissions ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= totalPages),
      );
      return { embed, components: [...navComponents, paginationRow] };
    }

    return { embed, components: navComponents };
  }
}
