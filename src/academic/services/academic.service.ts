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
} from '../types.js';

// The canonical Semester 1 subjects defined by product decisions
export const SEMESTER_1_INITIAL_SUBJECTS = [
  { code: 'BDA', name: 'BDA', semester: 1 },
  { code: 'LANA', name: 'LANA', semester: 1 },
  { code: 'ATA', name: 'ATA', semester: 1 },
  { code: 'FSP', name: 'FSP', semester: 1 },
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
   * Adds a new resource with input validation and subject resolution.
   */
  async addResource(input: CreateResourceInput): Promise<Resource> {
    const validated = createResourceSchema.parse(input);

    const subject = await this.subjectRepo.getSubjectByCodeOrId(
      validated.guildId,
      validated.subjectCodeOrId,
    );
    if (!subject) {
      throw new Error(
        `Subject "${validated.subjectCodeOrId}" not found in this server. Please pick an active subject (e.g. BDA, LANA, ATA, FSP).`,
      );
    }

    return this.resourceRepo.createResource({
      guildId: validated.guildId,
      subjectId: subject.id,
      title: validated.title,
      description: validated.description,
      url: validated.url,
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
   * Renders the /subjects catalog overview embed with a selection menu.
   */
  renderSubjectsView(subjects: Subject[]): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<StringSelectMenuBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 Academic Resource Hub — Subjects')
      .setDescription(
        subjects.length > 0
          ? 'Browse subjects for **Semester 1**. Select a subject below to view its available study resources.'
          : 'No active subjects found in this server. Contact staff to seed initial subjects.',
      )
      .setColor(0x5865f2)
      .setTimestamp();

    if (subjects.length > 0) {
      for (const sub of subjects) {
        embed.addFields({
          name: `📌 ${sub.code}`,
          value: `Semester ${sub.semester}${sub.description ? ` • ${sub.description}` : ''}`,
          inline: true,
        });
      }
    }

    const components: ActionRowBuilder<StringSelectMenuBuilder>[] = [];
    if (subjects.length > 0) {
      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId('select_subject_resources')
        .setPlaceholder('Select a subject to view resources...')
        .addOptions(
          subjects.map((sub) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(sub.code)
              .setDescription(`Semester ${sub.semester} study materials`)
              .setValue(sub.code),
          ),
        );

      components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu));
    }

    return { embed, components };
  }

  /**
   * Renders a page of resources with formatted cards and link buttons.
   */
  renderResourcesPage(
    result: PaginatedResult<ResourceWithSubject>,
    title: string,
    filterMeta?: { subject?: string; category?: string; query?: string },
  ): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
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

      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`page_prev:${result.page - 1}`)
          .setLabel('◀ Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page <= 1),
        new ButtonBuilder()
          .setCustomId(`page_next:${result.page + 1}`)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page >= result.totalPages),
      );

      components.push(navRow);
    }

    // Direct link buttons for resources (up to 5 buttons in one ActionRow)
    const linkRow = new ActionRowBuilder<ButtonBuilder>();
    for (let i = 0; i < Math.min(5, result.items.length); i++) {
      const res = result.items[i]!;
      linkRow.addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setURL(res.url)
          .setLabel(`${i + 1}. Open`),
      );
    }
    if (linkRow.components.length > 0) {
      components.push(linkRow);
    }

    return { embed, components };
  }
}
