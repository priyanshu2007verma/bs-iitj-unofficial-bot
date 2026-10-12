import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import { PaginatedResult, Resource, ResourceWithSubject, SearchResourcesFilter } from '../types.js';

interface RawResourceRow {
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
  subject_code?: string;
  subject_name?: string;
}

function mapResourceRow(row: RawResourceRow): ResourceWithSubject {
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
    subjectCode: row.subject_code ?? 'UNKNOWN',
    subjectName: row.subject_name ?? 'Unknown Subject',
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
  }): Promise<Resource> {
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
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, TRUE, NOW(), NOW())
      RETURNING
        id, guild_id, subject_id, title, description, url,
        category, contributor_id, is_published, is_active, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceRow>(query, [
      params.guildId,
      params.subjectId,
      params.title,
      params.description ?? null,
      params.url,
      params.category,
      params.contributorId,
    ]);

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert resource record');
    }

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
    };
  }

  /**
   * Retrieves an active resource by ID scoped to the specified guild.
   */
  async getResourceById(guildId: string, resourceId: string): Promise<ResourceWithSubject | null> {
    const query = `
      SELECT
        r.id, r.guild_id, r.subject_id, r.title, r.description, r.url,
        r.category, r.contributor_id, r.is_published, r.is_active, r.created_at, r.updated_at,
        s.code AS subject_code, s.name AS subject_name
      FROM resources r
      JOIN subjects s ON s.id = r.subject_id AND s.guild_id = r.guild_id
      WHERE r.guild_id = $1 AND r.id = $2
      LIMIT 1;
    `;
    const res = await this.pool.query<RawResourceRow>(query, [guildId, resourceId]);
    return res.rows[0] ? mapResourceRow(res.rows[0]) : null;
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
        category, contributor_id, is_published, is_active, created_at, updated_at
      FROM resources
      WHERE guild_id = $1 AND subject_id = $2 AND url = $3 AND is_active = TRUE
      LIMIT 1;
    `;
    const res = await this.pool.query<RawResourceRow>(query, [guildId, subjectId, url]);
    const row = res.rows[0];
    if (!row) return null;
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
    };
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
        category, contributor_id, is_published, is_active, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceRow>(query, [guildId, resourceId]);
    const row = res.rows[0];
    if (!row) {
      return null;
    }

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
    };
  }

  /**
   * Searches and filters active, published resources for students.
   * Parameterized SQL supports optional query keyword, subject code, and category filters.
   */
  async searchResources(
    filter: SearchResourcesFilter,
  ): Promise<PaginatedResult<ResourceWithSubject>> {
    const conditions: string[] = ['r.guild_id = $1', 'r.is_active = TRUE', 'r.is_published = TRUE'];
    const params: unknown[] = [filter.guildId];
    let paramIndex = 2;

    if (filter.subjectCode) {
      conditions.push(`UPPER(s.code) = UPPER($${paramIndex++})`);
      params.push(filter.subjectCode);
    }

    if (filter.category) {
      conditions.push(`LOWER(r.category) = LOWER($${paramIndex++})`);
      params.push(filter.category);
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
        r.category, r.contributor_id, r.is_published, r.is_active, r.created_at, r.updated_at,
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
}
