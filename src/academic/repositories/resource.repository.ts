import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import {
  PaginatedResult,
  Resource,
  ResourceReplacementStatus,
  ResourceReviewStatus,
  ResourceSubmitterRole,
  ResourceSyncStatus,
  ResourceWithSubject,
  SearchResourcesFilter,
} from '../types.js';

export interface RawResourceRow {
  id: string;
  guild_id: string;
  subject_id: string;
  title: string;
  description: string | null;
  url: string;
  category: string;
  contributor_id: string;
  is_published: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  drive_file_id?: string | null;
  submitter_role?: string | null;
  review_status?: string | null;
  reviewer_id?: string | null;
  reviewed_at?: Date | null;
  rejection_reason?: string | null;
  sync_status?: string | null;
  last_synced_at?: Date | null;
  drive_modified_at?: Date | null;
  file_size_bytes?: string | number | null;
  mime_type?: string | null;
  is_potential_duplicate?: boolean | null;
  duplicate_of_resource_id?: string | null;
  replaced_by_resource_id?: string | null;
  replacement_status?: string | null;
  subject_code?: string;
  subject_name?: string;
  categories?: string[];
}

export function mapResourceRow(row: RawResourceRow): ResourceWithSubject {
  return {
    id: row.id,
    guildId: row.guild_id,
    subjectId: row.subject_id,
    title: row.title,
    description: row.description,
    url: row.url,
    category: row.category,
    contributorId: row.contributor_id,
    isPublished: row.is_published,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    driveFileId: row.drive_file_id ?? null,
    submitterRole: (row.submitter_role as ResourceSubmitterRole) ?? 'staff',
    reviewStatus: (row.review_status as ResourceReviewStatus) ?? 'approved',
    reviewerId: row.reviewer_id ?? null,
    reviewedAt: row.reviewed_at ?? null,
    rejectionReason: row.rejection_reason ?? null,
    syncStatus: (row.sync_status as ResourceSyncStatus) ?? 'not_applicable',
    lastSyncedAt: row.last_synced_at ?? null,
    driveModifiedAt: row.drive_modified_at ?? null,
    fileSizeBytes:
      row.file_size_bytes !== undefined && row.file_size_bytes !== null
        ? Number(row.file_size_bytes)
        : null,
    mimeType: row.mime_type ?? null,
    isPotentialDuplicate: Boolean(row.is_potential_duplicate),
    duplicateOfResourceId: row.duplicate_of_resource_id ?? null,
    replacedByResourceId: row.replaced_by_resource_id ?? null,
    replacementStatus: (row.replacement_status as ResourceReplacementStatus) ?? 'none',
    subjectCode: row.subject_code ?? 'UNKNOWN',
    subjectName: row.subject_name ?? 'Unknown Subject',
    categories: row.categories ?? [row.category],
  };
}

export class ResourceRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Inserts a new resource record.
   * Parameterized SQL enforces multi-tenant foreign key integrity to the subject.
   */
  async createResource(params: {
    guildId: string;
    subjectId: string;
    title: string;
    description?: string | null;
    url: string;
    category: string;
    contributorId: string;
    submitterRole?: ResourceSubmitterRole;
    reviewStatus?: ResourceReviewStatus;
    isPublished?: boolean;
    isActive?: boolean;
    driveFileId?: string | null;
    categories?: string[];
  }): Promise<Resource> {
    const submitterRole = params.submitterRole ?? 'staff';
    const reviewStatus = params.reviewStatus ?? 'approved';
    const isPublished = params.isPublished ?? true;
    const isActive = params.isActive ?? true;
    const driveFileId = params.driveFileId ?? null;
    const syncStatus: ResourceSyncStatus = driveFileId ? 'synced' : 'not_applicable';

    const query = `
      INSERT INTO resources (
        guild_id,
        subject_id,
        title,
        description,
        url,
        category,
        contributor_id,
        is_published,
        is_active,
        drive_file_id,
        submitter_role,
        review_status,
        sync_status,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
      RETURNING
        id, guild_id, subject_id, title, description, url,
        category, contributor_id, is_published, is_active,
        drive_file_id, submitter_role, review_status, reviewer_id, reviewed_at, rejection_reason,
        sync_status, last_synced_at, drive_modified_at, file_size_bytes, mime_type,
        is_potential_duplicate, duplicate_of_resource_id, replaced_by_resource_id, replacement_status,
        created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceRow>(query, [
      params.guildId,
      params.subjectId,
      params.title,
      params.description ?? null,
      params.url,
      params.category,
      params.contributorId,
      isPublished,
      isActive,
      driveFileId,
      submitterRole,
      reviewStatus,
      syncStatus,
    ]);

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert resource record');
    }

    // Attach primary category and any additional categories into resource_categories
    const allCategories = Array.from(
      new Set([params.category, ...(params.categories ?? [])].map((c) => c.trim()).filter(Boolean)),
    );

    for (const cat of allCategories) {
      await this.attachCategory(params.guildId, row.id, cat).catch(() => {
        // Safe fallback if migration 010 table is not present or conflict occurs
      });
    }

    return mapResourceRow({ ...row, categories: allCategories });
  }

  /**
   * Retrieves an active resource by ID scoped to the specified guild.
   * If requireApproved is true (default for student-facing access), returns only approved resources.
   */
  async getResourceById(
    guildId: string,
    resourceId: string,
    options: { requireApproved?: boolean } = { requireApproved: true },
  ): Promise<ResourceWithSubject | null> {
    let query = `
      SELECT
        r.id, r.guild_id, r.subject_id, r.title, r.description, r.url,
        r.category, r.contributor_id, r.is_published, r.is_active,
        r.drive_file_id, r.submitter_role, r.review_status, r.reviewer_id, r.reviewed_at, r.rejection_reason,
        r.sync_status, r.last_synced_at, r.drive_modified_at, r.file_size_bytes, r.mime_type,
        r.is_potential_duplicate, r.duplicate_of_resource_id, r.replaced_by_resource_id, r.replacement_status,
        r.created_at, r.updated_at,
        s.code AS subject_code, s.name AS subject_name
      FROM resources r
      JOIN subjects s ON s.id = r.subject_id AND s.guild_id = r.guild_id
      WHERE r.guild_id = $1 AND r.id = $2
    `;

    if (options.requireApproved) {
      query += ` AND r.is_active = TRUE AND r.is_published = TRUE AND r.review_status = 'approved'`;
    }

    query += ` LIMIT 1;`;

    const res = await this.pool.query<RawResourceRow>(query, [guildId, resourceId]);
    if (!res.rows[0]) return null;

    const row = res.rows[0];
    const categories = await this.getResourceCategories(guildId, row.id).catch(() => [
      row.category,
    ]);
    return mapResourceRow({ ...row, categories });
  }

  /**
   * Retrieves an active resource by subject and URL scoped to the guild.
   * Used for application-level duplicate resource checks.
   */
  async getActiveResourceBySubjectAndUrl(
    guildId: string,
    subjectId: string,
    url: string,
  ): Promise<Resource | null> {
    const query = `
      SELECT
        id, guild_id, subject_id, title, description, url,
        category, contributor_id, is_published, is_active,
        drive_file_id, submitter_role, review_status, reviewer_id, reviewed_at, rejection_reason,
        sync_status, last_synced_at, drive_modified_at, file_size_bytes, mime_type,
        is_potential_duplicate, duplicate_of_resource_id, replaced_by_resource_id, replacement_status,
        created_at, updated_at
      FROM resources
      WHERE guild_id = $1 AND subject_id = $2 AND url = $3 AND is_active = TRUE
      LIMIT 1;
    `;
    const res = await this.pool.query<RawResourceRow>(query, [guildId, subjectId, url]);
    const row = res.rows[0];
    if (!row) return null;
    return mapResourceRow(row);
  }

  /**
   * Soft-deactivates a resource by ID. Preserves auditability.
   */
  async deactivateResource(guildId: string, resourceId: string): Promise<Resource | null> {
    const query = `
      UPDATE resources
      SET is_active = FALSE, updated_at = NOW()
      WHERE guild_id = $1 AND id = $2 AND is_active = TRUE
      RETURNING
        id, guild_id, subject_id, title, description, url,
        category, contributor_id, is_published, is_active,
        drive_file_id, submitter_role, review_status, reviewer_id, reviewed_at, rejection_reason,
        sync_status, last_synced_at, drive_modified_at, file_size_bytes, mime_type,
        is_potential_duplicate, duplicate_of_resource_id, replaced_by_resource_id, replacement_status,
        created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceRow>(query, [guildId, resourceId]);
    const row = res.rows[0];
    if (!row) {
      return null;
    }
    return mapResourceRow(row);
  }

  /**
   * Searches and filters active, published, and approved resources for students.
   * Parameterized SQL supports optional query keyword, subject code, and category filters.
   */
  async searchResources(
    filter: SearchResourcesFilter,
  ): Promise<PaginatedResult<ResourceWithSubject>> {
    const conditions: string[] = [
      'r.guild_id = $1',
      'r.is_active = TRUE',
      'r.is_published = TRUE',
      "r.review_status = 'approved'",
    ];
    const params: unknown[] = [filter.guildId];
    let paramIndex = 2;

    if (filter.subjectCode) {
      conditions.push(`UPPER(s.code) = UPPER($${paramIndex++})`);
      params.push(filter.subjectCode);
    }

    if (filter.category) {
      // Support matching either legacy primary category or resource_categories association
      conditions.push(
        `(LOWER(r.category) = LOWER($${paramIndex}) OR EXISTS (
          SELECT 1 FROM resource_categories rc
          WHERE rc.resource_id = r.id AND rc.guild_id = r.guild_id AND LOWER(rc.category) = LOWER($${paramIndex})
        ))`,
      );
      params.push(filter.category);
      paramIndex++;
    }

    if (filter.query && filter.query.trim().length > 0) {
      const searchParam = `%${filter.query.trim()}%`;
      conditions.push(
        `(r.title ILIKE $${paramIndex} OR COALESCE(r.description, '') ILIKE $${paramIndex})`,
      );
      params.push(searchParam);
      paramIndex++;
    }

    const whereClause = conditions.join(' AND ');

    // 1. Total count query for pagination
    const countQuery = `
      SELECT COUNT(*)::int AS total
      FROM resources r
      JOIN subjects s ON s.id = r.subject_id AND s.guild_id = r.guild_id
      WHERE ${whereClause};
    `;
    const countRes = await this.pool.query<{ total: number }>(countQuery, params);
    const total = countRes.rows[0]?.total ?? 0;

    // 2. Fetch page items
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(25, Math.max(1, filter.limit ?? 5));
    const offset = (page - 1) * limit;

    const itemsQuery = `
      SELECT
        r.id, r.guild_id, r.subject_id, r.title, r.description, r.url,
        r.category, r.contributor_id, r.is_published, r.is_active,
        r.drive_file_id, r.submitter_role, r.review_status, r.reviewer_id, r.reviewed_at, r.rejection_reason,
        r.sync_status, r.last_synced_at, r.drive_modified_at, r.file_size_bytes, r.mime_type,
        r.is_potential_duplicate, r.duplicate_of_resource_id, r.replaced_by_resource_id, r.replacement_status,
        r.created_at, r.updated_at,
        s.code AS subject_code, s.name AS subject_name
      FROM resources r
      JOIN subjects s ON s.id = r.subject_id AND s.guild_id = r.guild_id
      WHERE ${whereClause}
      ORDER BY r.created_at DESC
      LIMIT $${paramIndex++} OFFSET $${paramIndex++};
    `;

    const itemsParams = [...params, limit, offset];
    const itemsRes = await this.pool.query<RawResourceRow>(itemsQuery, itemsParams);
    const items = itemsRes.rows.map(mapResourceRow);

    return {
      items,
      total,
      page,
      pageSize: limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Efficiently aggregates published resource counts grouped by subject code for a guild.
   */
  async getSubjectResourceCounts(guildId: string): Promise<Record<string, number>> {
    const query = `
      SELECT UPPER(s.code) AS subject_code, COUNT(r.id)::int AS count
      FROM subjects s
      LEFT JOIN resources r ON r.subject_id = s.id
        AND r.guild_id = s.guild_id
        AND r.is_active = TRUE
        AND r.is_published = TRUE
        AND r.review_status = 'approved'
      WHERE s.guild_id = $1 AND s.is_active = TRUE
      GROUP BY UPPER(s.code);
    `;
    const res = await this.pool.query<{ subject_code: string; count: number }>(query, [guildId]);
    const counts: Record<string, number> = {};
    for (const row of res.rows) {
      counts[row.subject_code] = Number(row.count);
    }
    return counts;
  }

  /**
   * Efficiently aggregates published resource counts grouped by category for a specific subject within a guild.
   * Only approved, active, and published resources are counted.
   */
  async getSubjectCategoryResourceCounts(
    guildId: string,
    subjectId: string,
  ): Promise<Record<string, number>> {
    const query = `
      SELECT r.category, COUNT(r.id)::int AS count
      FROM resources r
      WHERE r.guild_id = $1
        AND r.subject_id = $2
        AND r.is_active = TRUE
        AND r.is_published = TRUE
        AND r.review_status = 'approved'
      GROUP BY r.category;
    `;
    const res = await this.pool.query<{ category: string; count: number }>(query, [
      guildId,
      subjectId,
    ]);
    const counts: Record<string, number> = {};
    for (const row of res.rows) {
      counts[row.category] = Number(row.count);
    }
    return counts;
  }

  // --- Staff Review & Moderation Workflow ---

  /**
   * Retrieves pending resource submissions for staff review queue.
   */
  async getPendingResources(
    guildId: string,
    limit: number = 20,
    offset: number = 0,
  ): Promise<ResourceWithSubject[]> {
    const query = `
      SELECT
        r.id, r.guild_id, r.subject_id, r.title, r.description, r.url,
        r.category, r.contributor_id, r.is_published, r.is_active,
        r.drive_file_id, r.submitter_role, r.review_status, r.reviewer_id, r.reviewed_at, r.rejection_reason,
        r.sync_status, r.last_synced_at, r.drive_modified_at, r.file_size_bytes, r.mime_type,
        r.is_potential_duplicate, r.duplicate_of_resource_id, r.replaced_by_resource_id, r.replacement_status,
        r.created_at, r.updated_at,
        s.code AS subject_code, s.name AS subject_name
      FROM resources r
      JOIN subjects s ON s.id = r.subject_id AND s.guild_id = r.guild_id
      WHERE r.guild_id = $1 AND r.is_active = TRUE AND r.review_status = 'pending'
      ORDER BY r.created_at ASC
      LIMIT $2 OFFSET $3;
    `;
    const res = await this.pool.query<RawResourceRow>(query, [guildId, limit, offset]);
    return res.rows.map(mapResourceRow);
  }

  /**
   * Counts the total number of pending resources for staff review queue.
   */
  async countPendingResources(guildId: string): Promise<number> {
    const query = `
      SELECT COUNT(*)::int AS count
      FROM resources
      WHERE guild_id = $1 AND is_active = TRUE AND review_status = 'pending';
    `;
    const res = await this.pool.query<{ count: number }>(query, [guildId]);
    return Number(res.rows[0]?.count ?? 0);
  }

  /**
   * Atomically transitions a pending resource to 'approved' or 'rejected'.
   * Safe against concurrent review attempts: will only update if review_status is still 'pending'.
   */
  async updateReviewStatus(params: {
    guildId: string;
    resourceId: string;
    status: 'approved' | 'rejected';
    reviewerId: string;
    rejectionReason?: string | null;
  }): Promise<ResourceWithSubject | null> {
    const isPublished = params.status === 'approved';
    const rejectionReason = params.status === 'rejected' ? (params.rejectionReason ?? null) : null;

    const query = `
      UPDATE resources
      SET
        review_status = $1,
        is_published = $2,
        reviewer_id = $3,
        reviewed_at = NOW(),
        rejection_reason = $4,
        updated_at = NOW()
      WHERE guild_id = $5 AND id = $6 AND review_status = 'pending' AND is_active = TRUE
      RETURNING
        id, guild_id, subject_id, title, description, url,
        category, contributor_id, is_published, is_active,
        drive_file_id, submitter_role, review_status, reviewer_id, reviewed_at, rejection_reason,
        sync_status, last_synced_at, drive_modified_at, file_size_bytes, mime_type,
        is_potential_duplicate, duplicate_of_resource_id, replaced_by_resource_id, replacement_status,
        created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceRow>(query, [
      params.status,
      isPublished,
      params.reviewerId,
      rejectionReason,
      params.guildId,
      params.resourceId,
    ]);

    const row = res.rows[0];
    if (!row) {
      return null;
    }
    return mapResourceRow(row);
  }

  // --- Multi-Category Association Operations ---

  /**
   * Attaches a category to a resource within the specified guild.
   * Multi-tenant composite constraint guarantees matching guild.
   */
  async attachCategory(guildId: string, resourceId: string, category: string): Promise<void> {
    const trimmed = category.trim();
    if (!trimmed) return;

    const query = `
      INSERT INTO resource_categories (guild_id, resource_id, category, created_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (resource_id, category) DO NOTHING;
    `;
    await this.pool.query(query, [guildId, resourceId, trimmed]);
  }

  /**
   * Removes a category from a resource.
   */
  async removeCategory(guildId: string, resourceId: string, category: string): Promise<boolean> {
    const query = `
      DELETE FROM resource_categories
      WHERE guild_id = $1 AND resource_id = $2 AND category = $3;
    `;
    const res = await this.pool.query(query, [guildId, resourceId, category.trim()]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Lists all categories attached to a resource.
   */
  async getResourceCategories(guildId: string, resourceId: string): Promise<string[]> {
    const query = `
      SELECT category
      FROM resource_categories
      WHERE guild_id = $1 AND resource_id = $2
      ORDER BY category ASC;
    `;
    const res = await this.pool.query<{ category: string }>(query, [guildId, resourceId]);
    return res.rows.map((r) => r.category);
  }
}
