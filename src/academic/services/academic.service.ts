import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { SubjectRepository } from '../repositories/subject.repository.js';
import { ResourceRepository } from '../repositories/resource.repository.js';
import {
  createResourceSchema,
  CreateResourceInput,
  PaginatedResult,
  Resource,
  ResourceWithSubject,
  SearchResourcesFilter,
  Subject,
  RESOURCE_CATEGORIES,
  OFFICIAL_SUBJECTS,
  getOfficialSubjectName,
  normalizeResourceUrl,
  serializeDashboardCustomId,
} from '../types.js';

// The canonical Semester 1 subjects defined by product decisions
export const SEMESTER_1_INITIAL_SUBJECTS = [
  { code: 'BDA', name: OFFICIAL_SUBJECTS.BDA, semester: 1 },
  { code: 'LANA', name: OFFICIAL_SUBJECTS.LANA, semester: 1 },
  { code: 'ATA', name: OFFICIAL_SUBJECTS.ATA, semester: 1 },
  { code: 'FSP', name: OFFICIAL_SUBJECTS.FSP, semester: 1 },
] as const;

export class AcademicService {
  constructor(
    private readonly subjectRepo: SubjectRepository = new SubjectRepository(),
    private readonly resourceRepo: ResourceRepository = new ResourceRepository(),
  ) {}

  /**
   * Seeds the 4 canonical Semester 1 subjects for a guild idempotently.
   */
  async seedInitialSubjects(guildId: string): Promise<{ created: string[]; existing: string[] }> {
    const created: string[] = [];
    const existing: string[] = [];

    for (const sub of SEMESTER_1_INITIAL_SUBJECTS) {
      const res = await this.subjectRepo.upsertSeedSubject({
        guildId,
        semester: sub.semester,
        code: sub.code,
        name: sub.name,
      });

      if (res.created) {
        created.push(sub.code);
      } else {
        existing.push(sub.code);
      }
    }

    return { created, existing };
  }

  /**
   * Retrieves active subjects for student browsing.
   */
  async listSubjects(guildId: string, semester?: number): Promise<Subject[]> {
    return this.subjectRepo.getActiveSubjects(guildId, semester);
  }

  /**
   * Adds a new resource with input validation, subject resolution, URL normalization,
   * and application-level duplicate check.
   */
  async addResource(input: CreateResourceInput): Promise<Resource> {
    const validated = createResourceSchema.parse(input);
    const normalizedUrl = normalizeResourceUrl(validated.url);

    const subject = await this.subjectRepo.getSubjectByCodeOrId(
      validated.guildId,
      validated.subjectCodeOrId,
    );
    if (!subject) {
      throw new Error(
        `Subject "${validated.subjectCodeOrId}" not found in this server. Please pick an active subject (e.g. BDA, LANA, ATA, FSP).`,
      );
    }

    // Application-level duplicate check (within same guild and subject)
    const existing = await this.resourceRepo.getActiveResourceBySubjectAndUrl(
      validated.guildId,
      subject.id,
      normalizedUrl,
    );
    if (existing) {
      throw new Error(
        `A resource with this URL already exists under ${subject.code} (${subject.name}): "${existing.title}".`,
      );
    }

    return this.resourceRepo.createResource({
      guildId: validated.guildId,
      subjectId: subject.id,
      title: validated.title,
      description: validated.description,
      url: normalizedUrl,
      category: validated.category,
      contributorId: validated.contributorId,
    });
  }

  /**
   * Deactivates a resource, preserving auditability.
   */
  async deactivateResource(guildId: string, resourceId: string): Promise<Resource> {
    const resource = await this.resourceRepo.deactivateResource(guildId, resourceId);
    if (!resource) {
      throw new Error(`Active resource with ID "${resourceId}" not found in this server.`);
    }
    return resource;
  }

  /**
   * Searches and filters active resources.
   */
  async searchResources(
    filter: SearchResourcesFilter,
  ): Promise<PaginatedResult<ResourceWithSubject>> {
    return this.resourceRepo.searchResources(filter);
  }

  // --- UI Formatting Helpers ---

  /**
   * Renders the permanent, channel-pinned Resource Hub Home Panel.
   * This message is static and shared; clicking components launches private student sessions.
   * Row 1: Subject buttons (BDA, LANA, ATA, FSP)
   * Row 2: Browse All & Search buttons
   */
  renderPermanentHomePanel(): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 BS IIT Jodhpur — Academic Resource Hub')
      .setDescription(
        'Welcome to the official study materials hub for **Semester 1** (BS in Data Science & Applications).\n\n' +
          'Access lecture slides, textbook notes, practice sets, past quizzes, and reference videos curated for your courses.\n\n' +
          '📌 **Quick Actions:** Click any subject below, browse all resources, or search by keyword to open your interactive browser.',
      )
      .setColor(0x5865f2)
      .addFields(
        { name: '📊 BDA', value: OFFICIAL_SUBJECTS.BDA, inline: true },
        { name: '📐 LANA', value: OFFICIAL_SUBJECTS.LANA, inline: true },
        { name: '💻 ATA', value: OFFICIAL_SUBJECTS.ATA, inline: true },
        { name: '⚡ FSP', value: OFFICIAL_SUBJECTS.FSP, inline: true },
      )
      .setFooter({ text: 'BS IIT Jodhpur • Academic Resource Catalog' })
      .setTimestamp();

    // Row 1: Subject buttons (unlocked, userId = '_')
    const subjRow = new ActionRowBuilder<ButtonBuilder>();
    for (const sub of SEMESTER_1_INITIAL_SUBJECTS) {
      subjRow.addComponents(
        new ButtonBuilder()
          .setCustomId(
            serializeDashboardCustomId({
              action: 'panel_sub',
              subject: sub.code,
              page: 1,
            }),
          )
          .setLabel(sub.code)
          .setStyle(ButtonStyle.Primary),
      );
    }

    // Row 2: Browse All & Search actions (unlocked, userId = '_')
    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'panel_all',
            page: 1,
          }),
        )
        .setLabel('📚 Browse All Resources')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'panel_search',
            page: 1,
          }),
        )
        .setLabel('🔍 Search Catalog')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embed, components: [subjRow, actionRow] };
  }

  /**
   * Renders the /subjects catalog overview embed with a selection menu and Return to Dashboard option.
   */
  renderSubjectsView(
    subjects: Subject[],
    userId?: string,
  ): {
    embed: EmbedBuilder;
    components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 Academic Resource Hub — Subjects')
      .setDescription(
        subjects.length > 0
          ? 'Browse Semester 1 subjects for BS IIT Jodhpur. Select a subject below to explore notes, lecture slides, assignments, and videos.'
          : 'No active subjects found in this server. Contact staff to seed initial subjects.',
      )
      .setColor(0x5865f2)
      .setTimestamp();

    if (subjects.length > 0) {
      for (const sub of subjects) {
        const displayName = getOfficialSubjectName(sub.code) ?? sub.name;
        embed.addFields({
          name: `📌 ${sub.code} — ${displayName}`,
          value: `Semester ${sub.semester}${sub.description ? ` • ${sub.description}` : ''}`,
          inline: true,
        });
      }
    }

    const components: (
      ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>
    )[] = [];
    if (subjects.length > 0) {
      // Row 1: Subject Selection Menu with user tag in customId
      const selectMenuCustomId = serializeDashboardCustomId({
        action: 'sub',
        page: 1,
        userId,
      });

      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(selectMenuCustomId)
        .setPlaceholder('Select a subject to view resources...')
        .addOptions(
          subjects.map((sub) => {
            const displayName = getOfficialSubjectName(sub.code) ?? sub.name;
            return new StringSelectMenuOptionBuilder()
              .setLabel(`${sub.code} (${displayName})`)
              .setDescription(`Semester ${sub.semester} resources`)
              .setValue(sub.code);
          }),
        );

      components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu));

      // Row 2: Direct button to view All Resources
      const allBtnCustomId = serializeDashboardCustomId({
        action: 'reset',
        page: 1,
        userId,
      });

      const searchBtnCustomId = serializeDashboardCustomId({
        action: 'search',
        page: 1,
        userId,
      });

      const homeBtnCustomId = serializeDashboardCustomId({
        action: 'home',
        page: 1,
        userId,
      });

      const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(allBtnCustomId)
          .setLabel('📚 View All Resources')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(searchBtnCustomId)
          .setLabel('🔍 Search')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(homeBtnCustomId)
          .setLabel('🏠 Home')
          .setStyle(ButtonStyle.Secondary),
      );

      components.push(btnRow);
    }

    return { embed, components };
  }

  /**
   * Renders the comprehensive, interactive Resource Hub Dashboard.
   * Constraints checked:
   * - Max 4 ActionRows (Discord limit is 5)
   * - Max 5 link buttons (Discord limit is 5 per row)
   * - Short custom IDs (<= 100 chars)
   */
  renderDashboardPage(
    result: PaginatedResult<ResourceWithSubject>,
    subjects: Subject[],
    state: {
      subject?: string;
      category?: string;
      page: number;
      userId?: string;
      query?: string;
    },
  ): {
    embed: EmbedBuilder;
    components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 Academic Resource Hub')
      .setColor(0x5865f2)
      .setFooter({
        text: `Page ${result.page} of ${result.totalPages} • Total: ${result.total} resource${result.total === 1 ? '' : 's'}`,
      })
      .setTimestamp();

    const filterTags: string[] = [];
    if (state.subject) {
      const officialName = getOfficialSubjectName(state.subject);
      filterTags.push(
        officialName && officialName !== state.subject
          ? `Subject: **${state.subject}** (${officialName})`
          : `Subject: **${state.subject}**`,
      );
    } else {
      filterTags.push('Subject: **All**');
    }

    if (state.category) filterTags.push(`Category: **${state.category}**`);
    else filterTags.push('Category: **All**');

    if (state.query) filterTags.push(`Query: "*${state.query}*"`);

    embed.setDescription(`Active Filters: ${filterTags.join(' • ')}`);

    if (result.items.length === 0) {
      embed.addFields({
        name: 'No resources found',
        value:
          'No active resources match your current selection. Try switching subject, choosing "All Categories", or searching with different keywords.',
      });
    } else {
      for (let i = 0; i < result.items.length; i++) {
        const res = result.items[i]!;
        const desc = res.description
          ? `\n${res.description.slice(0, 200)}${res.description.length > 200 ? '...' : ''}`
          : '';
        embed.addFields({
          name: `${i + 1}. [${res.subjectCode}] ${res.title}`,
          value: `📁 **${res.category}** • [🔗 Direct Link](${res.url})${desc}\n\`ID: ${res.id}\``,
        });
      }
    }

    const components: (
      ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>
    )[] = [];

    // Row 1: Subject Select Menu (switch subject in-place)
    if (subjects.length > 0) {
      const selectMenuCustomId = serializeDashboardCustomId({
        action: 'sub',
        category: state.category,
        page: 1,
        userId: state.userId,
      });

      const options = [
        new StringSelectMenuOptionBuilder()
          .setLabel('All Subjects')
          .setDescription('View resources across all subjects')
          .setValue('ALL')
          .setDefault(!state.subject),
        ...subjects.map((s) => {
          const displayName = getOfficialSubjectName(s.code) ?? s.name;
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${s.code} (${displayName})`)
            .setDescription(`Semester ${s.semester} materials`)
            .setValue(s.code)
            .setDefault(state.subject?.toUpperCase() === s.code.toUpperCase());
        }),
      ];

      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(selectMenuCustomId)
        .setPlaceholder('Filter by subject...')
        .addOptions(options);

      components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu));
    }

    // Row 2: Category Filter Buttons (All, Notes, Slides, Assignments, Videos)
    const catRow = new ActionRowBuilder<ButtonBuilder>();
    const currentCat = state.category?.toLowerCase();

    for (const cat of RESOURCE_CATEGORIES) {
      const isSelected = (!currentCat && cat === 'All') || currentCat === cat.toLowerCase();
      const customId = serializeDashboardCustomId({
        action: 'cat',
        subject: state.subject,
        category: cat === 'All' ? undefined : cat,
        page: 1,
        userId: state.userId,
      });

      catRow.addComponents(
        new ButtonBuilder()
          .setCustomId(customId)
          .setLabel(cat)
          .setStyle(isSelected ? ButtonStyle.Primary : ButtonStyle.Secondary),
      );
    }
    components.push(catRow);

    // Row 3: Link buttons for resources (up to 5 buttons in one row, descriptive labels)
    if (result.items.length > 0) {
      const linkRow = new ActionRowBuilder<ButtonBuilder>();
      for (let i = 0; i < Math.min(5, result.items.length); i++) {
        const res = result.items[i]!;
        // Descriptive label: e.g. "1. [Slides]" or "2. [Notes]"
        const label = `${i + 1}. [${res.category.slice(0, 15)}]`;
        linkRow.addComponents(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(res.url).setLabel(label),
        );
      }
      components.push(linkRow);
    }

    // Row 4: Navigation controls (Previous, Next, Search, Reset / Back to Subjects)
    const navRow = new ActionRowBuilder<ButtonBuilder>();

    const prevCustomId = serializeDashboardCustomId({
      action: 'nav',
      subject: state.subject,
      category: state.category,
      page: Math.max(1, result.page - 1),
      userId: state.userId,
    });

    const nextCustomId = serializeDashboardCustomId({
      action: 'nav',
      subject: state.subject,
      category: state.category,
      page: result.page + 1,
      userId: state.userId,
    });

    const searchCustomId = serializeDashboardCustomId({
      action: 'search',
      subject: state.subject,
      category: state.category,
      page: 1,
      userId: state.userId,
    });

    const subjectsViewCustomId = serializeDashboardCustomId({
      action: 'view_subs',
      page: 1,
      userId: state.userId,
    });

    const homeCustomId = serializeDashboardCustomId({
      action: 'home',
      page: 1,
      userId: state.userId,
    });

    navRow.addComponents(
      new ButtonBuilder()
        .setCustomId(prevCustomId)
        .setLabel('◀ Prev')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(result.page <= 1),
      new ButtonBuilder()
        .setCustomId(nextCustomId)
        .setLabel('Next ▶')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(result.page >= result.totalPages),
      new ButtonBuilder()
        .setCustomId(searchCustomId)
        .setLabel('🔍 Search')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(subjectsViewCustomId)
        .setLabel('📋 Subjects')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(homeCustomId)
        .setLabel('🏠 Home')
        .setStyle(ButtonStyle.Secondary),
    );

    components.push(navRow);

    return { embed, components };
  }

  /**
   * Backwards-compatible wrapper for renderResourcesPage used by tests and existing commands.
   */
  renderResourcesPage(
    result: PaginatedResult<ResourceWithSubject>,
    title: string,
    filterMeta?: { subject?: string; category?: string; query?: string; userId?: string },
  ): {
    embed: EmbedBuilder;
    components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[];
  } {
    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(0x5865f2)
      .setFooter({
        text: `Page ${result.page} of ${result.totalPages} • Total: ${result.total} resource${result.total === 1 ? '' : 's'}`,
      })
      .setTimestamp();

    const filterTags: string[] = [];
    if (filterMeta?.subject) filterTags.push(`Subject: **${filterMeta.subject}**`);
    if (filterMeta?.category) filterTags.push(`Category: **${filterMeta.category}**`);
    if (filterMeta?.query) filterTags.push(`Query: "*${filterMeta.query}*"`);

    if (filterTags.length > 0) {
      embed.setDescription(`Filters: ${filterTags.join(' • ')}`);
    }

    if (result.items.length === 0) {
      embed.addFields({
        name: 'No resources found',
        value:
          'There are currently no active resources matching your criteria. Check back soon or add one via `/resource-add`!',
      });
      return { embed, components: [] };
    }

    for (let i = 0; i < result.items.length; i++) {
      const res = result.items[i]!;
      const desc = res.description
        ? `\n${res.description.slice(0, 250)}${res.description.length > 250 ? '...' : ''}`
        : '';
      embed.addFields({
        name: `${i + 1}. [${res.subjectCode}] ${res.title}`,
        value: `**Category:** ${res.category} • [🔗 Open Resource](${res.url})${desc}\n\`ID: ${res.id}\``,
      });
    }

    const components: ActionRowBuilder<ButtonBuilder>[] = [];

    // Navigation buttons (Previous / Next)
    if (result.totalPages > 1) {
      const navRow = new ActionRowBuilder<ButtonBuilder>();

      const prevCustomId = serializeDashboardCustomId({
        action: 'nav',
        subject: filterMeta?.subject,
        category: filterMeta?.category,
        page: Math.max(1, result.page - 1),
        userId: filterMeta?.userId,
      });

      const nextCustomId = serializeDashboardCustomId({
        action: 'nav',
        subject: filterMeta?.subject,
        category: filterMeta?.category,
        page: result.page + 1,
        userId: filterMeta?.userId,
      });

      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(prevCustomId)
          .setLabel('◀ Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page <= 1),
        new ButtonBuilder()
          .setCustomId(nextCustomId)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page >= result.totalPages),
      );

      components.push(navRow);
    }

    // Direct link buttons for resources (up to 5 buttons in one ActionRow) with descriptive labels
    const linkRow = new ActionRowBuilder<ButtonBuilder>();
    for (let i = 0; i < Math.min(5, result.items.length); i++) {
      const res = result.items[i]!;
      linkRow.addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setURL(res.url)
          .setLabel(`${i + 1}. [${res.category.slice(0, 15)}]`),
      );
    }
    if (linkRow.components.length > 0) {
      components.push(linkRow);
    }

    return { embed, components };
  }
}
