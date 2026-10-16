import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import { createSubjectSchema, CreateSubjectInput, Subject } from '../types.js';

interface RawSubjectRow {
  id: string;
  guild_id: string;
  semester: number;
  code: string;
  name: string;
  description: string | null;
  default_role_id?: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

function mapSubjectRow(row: RawSubjectRow): Subject {
  return {
    id: row.id,
    guildId: row.guild_id,
    semester: row.semester,
    code: row.code,
    name: row.name,
    description: row.description,
    defaultRoleId: row.default_role_id ? String(row.default_role_id) : null,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SubjectRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Safely seeds a subject. If a subject with the same (guild_id, semester, code) exists,
   * it preserves existing data without overwriting.
   */
  async upsertSeedSubject(
    input: CreateSubjectInput,
  ): Promise<{ subject: Subject; created: boolean }> {
    const validated = createSubjectSchema.parse(input);

    const insertQuery = `
      INSERT INTO subjects (guild_id, semester, code, name, description, is_active)
      VALUES ($1, $2, $3, $4, $5, TRUE)
      ON CONFLICT (guild_id, semester, code) DO NOTHING
      RETURNING id, guild_id, semester, code, name, description, is_active, created_at, updated_at;
    `;

    const res = await this.pool.query<RawSubjectRow>(insertQuery, [
      validated.guildId,
      validated.semester,
      validated.code,
      validated.name,
      validated.description ?? null,
    ]);

    if (res.rows[0]) {
      return { subject: mapSubjectRow(res.rows[0]), created: true };
    }

    // Fetch existing row if insert was skipped due to conflict
    const existing = await this.getSubjectByCode(
      validated.guildId,
      validated.code,
      validated.semester,
    );
    if (!existing) {
      throw new Error(`Failed to find or seed subject ${validated.code}`);
    }
    return { subject: existing, created: false };
  }

  /**
   * Retrieves active subjects scoped to a guild and optional semester.
   */
  async getActiveSubjects(guildId: string, semester?: number): Promise<Subject[]> {
    let query = `
      SELECT id, guild_id, semester, code, name, description, is_active, created_at, updated_at
      FROM subjects
      WHERE guild_id = $1 AND is_active = TRUE
    `;
    const params: unknown[] = [guildId];

    if (semester !== undefined) {
      query += ` AND semester = $2`;
      params.push(semester);
    }

    query += ` ORDER BY semester ASC, code ASC;`;

    const res = await this.pool.query<RawSubjectRow>(query, params);
    return res.rows.map(mapSubjectRow);
  }

  /**
   * Finds a subject by its code or UUID ID within a guild.
   */
  async getSubjectByCodeOrId(guildId: string, codeOrId: string): Promise<Subject | null> {
    const query = `
      SELECT id, guild_id, semester, code, name, description, is_active, created_at, updated_at
      FROM subjects
      WHERE guild_id = $1 AND (UPPER(code) = UPPER($2) OR id::text = $2) AND is_active = TRUE
      LIMIT 1;
    `;
    const res = await this.pool.query<RawSubjectRow>(query, [guildId, codeOrId]);
    return res.rows[0] ? mapSubjectRow(res.rows[0]) : null;
  }

  /**
   * Finds a subject by code and semester within a guild.
   */
  async getSubjectByCode(
    guildId: string,
    code: string,
    semester: number = 1,
  ): Promise<Subject | null> {
    const query = `
      SELECT id, guild_id, semester, code, name, description, is_active, created_at, updated_at
      FROM subjects
      WHERE guild_id = $1 AND semester = $2 AND UPPER(code) = UPPER($3)
      LIMIT 1;
    `;
    const res = await this.pool.query<RawSubjectRow>(query, [guildId, semester, code]);
    return res.rows[0] ? mapSubjectRow(res.rows[0]) : null;
  }

  /**
   * Updates the configured default Discord role ID for a subject.
   */
  async updateDefaultRoleId(
    guildId: string,
    subjectCodeOrId: string,
    roleId: string | null,
    client?: pg.PoolClient,
  ): Promise<boolean> {
    const executor = client || this.pool;
    const query = `
      UPDATE subjects
      SET default_role_id = $1, updated_at = NOW()
      WHERE guild_id = $2 AND (UPPER(code) = UPPER($3) OR id::text = $3)
      RETURNING id;
    `;
    const res = await executor.query(query, [roleId, guildId, subjectCodeOrId]);
    return (res.rowCount ?? 0) > 0;
  }
}
