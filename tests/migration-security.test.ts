import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import {
  validateMigrationSecurity,
  extractRoutinesAndSecurity,
  parseRoutineSignature,
  normalizePostgresType,
  FORWARD_MIGRATION_PATTERN,
  ALLOWED_PUBLIC_FUNCTIONS,
  HISTORICAL_REMEDIATION_MAP,
  REQUIRED_REVOKE_ROLES,
} from '../src/database/migration-validator.js';
import { getMigrationFiles } from '../src/database/migrator.js';

describe('Migration Security Validator & Discovery Hardening', () => {
  const migrationsDir = path.resolve(process.cwd(), 'database/migrations');

  describe('Discovery Hardening & Rollback Exclusion', () => {
    it('forward migration pattern matches standard migration numbers', () => {
      expect(FORWARD_MIGRATION_PATTERN.test('001_initial_schema.sql')).toBe(true);
      expect(FORWARD_MIGRATION_PATTERN.test('015_bucks_economy.sql')).toBe(true);
      expect(FORWARD_MIGRATION_PATTERN.test('017_harden_bucks_perimeter.sql')).toBe(true);
      expect(FORWARD_MIGRATION_PATTERN.test('018_voice_channel_rotation_punishment.sql')).toBe(true);
    });

    it('strictly excludes rollback files and non-forward migrations', () => {
      expect(FORWARD_MIGRATION_PATTERN.test('rollback_017_harden_bucks_perimeter.sql')).toBe(false);
      expect(FORWARD_MIGRATION_PATTERN.test('rollback_test.sql')).toBe(false);
      expect(FORWARD_MIGRATION_PATTERN.test('schema_patch.sql')).toBe(false);
    });

    it('getMigrationFiles excludes rollback_017_harden_bucks_perimeter.sql from discovery', () => {
      const files = getMigrationFiles(migrationsDir);
      expect(files).not.toContain('rollback_017_harden_bucks_perimeter.sql');
      expect(files.some((f) => f.startsWith('rollback'))).toBe(false);
    });

    it('getMigrationFiles sorts all migrations in numeric order', () => {
      const files = getMigrationFiles(migrationsDir);
      expect(files.length).toBe(18);
      expect(files[0]).toBe('001_initial_schema.sql');
      expect(files[16]).toBe('017_harden_bucks_perimeter.sql');
      expect(files[17]).toBe('018_voice_channel_rotation_punishment.sql');
    });
  });

  describe('Actual Migration Directory Audit', () => {
    it('verifies that the public-function allowlist is strictly empty by default', () => {
      expect(ALLOWED_PUBLIC_FUNCTIONS.size).toBe(0);
    });

    it('recognizes all four Bucks functions in 015_bucks_economy.sql', () => {
      const report = validateMigrationSecurity(migrationsDir);
      expect(report.totalRoutinesFound).toBe(4);

      const sigs = report.routines.map((r) => r.fullSignature);
      expect(sigs).toContain('public.fn_bucks_claim_daily(text, text, bigint, integer)');
      expect(sigs).toContain('public.fn_bucks_claim_work(text, text, bigint, integer)');
      expect(sigs).toContain('public.fn_bucks_transfer(text, text, text, bigint)');
      expect(sigs).toContain(
        'public.fn_bucks_admin_adjust(text, text, text, bigint, text, text)',
      );
    });

    it('passes complete security validation on repository migrations via 017 remediation', () => {
      const report = validateMigrationSecurity(migrationsDir);
      expect(report.valid).toBe(true);
      expect(report.issues).toHaveLength(0);
      expect(report.allowedPublicRoutines).toHaveLength(0);
    });

    it('verifies historical remediation mapping exists for 015 -> 017', () => {
      expect(HISTORICAL_REMEDIATION_MAP['015_bucks_economy.sql']).toBe(
        '017_harden_bucks_perimeter.sql',
      );
    });

    it('requires revocation from all four critical Supabase/PostgreSQL roles', () => {
      expect(REQUIRED_REVOKE_ROLES).toEqual(['anon', 'authenticated', 'service_role', 'public']);
    });
  });

  describe('Type Normalization & Argument Parsing', () => {
    it('normalizes common PostgreSQL type aliases', () => {
      expect(normalizePostgresType('int')).toBe('integer');
      expect(normalizePostgresType('int4')).toBe('integer');
      expect(normalizePostgresType('integer')).toBe('integer');
      expect(normalizePostgresType('bigint')).toBe('bigint');
      expect(normalizePostgresType('int8')).toBe('bigint');
      expect(normalizePostgresType('smallint')).toBe('smallint');
      expect(normalizePostgresType('int2')).toBe('smallint');
      expect(normalizePostgresType('bool')).toBe('boolean');
      expect(normalizePostgresType('boolean')).toBe('boolean');
      expect(normalizePostgresType('varchar')).toBe('text');
      expect(normalizePostgresType('varchar(255)')).toBe('text');
      expect(normalizePostgresType('character varying')).toBe('text');
      expect(normalizePostgresType('character varying(100)')).toBe('text');
      expect(normalizePostgresType('decimal')).toBe('numeric');
      expect(normalizePostgresType('numeric(10, 2)')).toBe('numeric');
      expect(normalizePostgresType('timestamptz')).toBe('timestamp with time zone');
      expect(normalizePostgresType('timestamp with time zone')).toBe('timestamp with time zone');
      expect(normalizePostgresType('double precision')).toBe('double precision');
      expect(normalizePostgresType('float8')).toBe('double precision');
      expect(normalizePostgresType('real')).toBe('real');
      expect(normalizePostgresType('float4')).toBe('real');
      expect(normalizePostgresType('text[]')).toBe('text[]');
      expect(normalizePostgresType('int[]')).toBe('integer[]');
    });

    it('extracts argument types and discards parameter names, defaults, and OUT parameters', () => {
      const raw =
        'p_guild_id TEXT, p_user_id TEXT, p_reward_amount BIGINT DEFAULT 100, p_cooldown_seconds INT DEFAULT 86400, OUT res INT';
      const sig = parseRoutineSignature(raw);
      expect(sig).toBe('text, text, bigint, integer');
    });

    it('handles routines with zero arguments', () => {
      const sig = parseRoutineSignature('');
      expect(sig).toBe('');
    });
  });

  describe('Comments and Function Body Isolation', () => {
    it('does not treat commented-out functions as real definitions', () => {
      const sql = `
        -- CREATE FUNCTION commented_single_line(x int) RETURNS void AS $$ BEGIN END; $$;
        /*
          CREATE FUNCTION commented_multi_line(y text) RETURNS void AS $$ BEGIN END; $$;
        */
        SELECT 1;
      `;
      const res = extractRoutinesAndSecurity(sql, 'test_comments.sql');
      expect(res.routines).toHaveLength(0);
    });

    it('does not parse strings inside dollar-quoted function bodies or DO blocks as definitions', () => {
      const sql = `
        DO $$
        BEGIN
          -- Dynamic query string inside body
          EXECUTE 'CREATE OR REPLACE FUNCTION fake_dynamic() RETURNS void';
        END $$;
      `;
      const res = extractRoutinesAndSecurity(sql, 'test_do_block.sql');
      expect(res.routines).toHaveLength(0);
    });
  });

  describe('Synthetic Security Enforcement Scenarios', () => {
    it('rejects a new unhardened function in migration >= 018 (Same-File Hardening)', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_unhardened');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_new_feature.sql'),
          `CREATE OR REPLACE FUNCTION fn_unhardened(a INT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;`,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(report.issues.some((i) => i.error.includes('Missing explicit REVOKE ALL'))).toBe(
          true,
        );
        expect(report.issues.some((i) => i.error.includes('Missing explicit GRANT EXECUTE'))).toBe(
          true,
        );
        expect(report.issues.some((i) => i.error.includes('Missing search_path pinning'))).toBe(
          true,
        );
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects incomplete REVOKE missing any required role (anon, authenticated, service_role, public)', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_incomplete_revoke');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        // Missing service_role and public
        fs.writeFileSync(
          path.join(testDir, '019_partial_revoke.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_partial(a INT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;
            REVOKE ALL ON FUNCTION public.fn_partial(integer) FROM anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.fn_partial(integer) TO postgres;
            ALTER FUNCTION public.fn_partial(integer) SET search_path = public, pg_temp;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes(
              'missing revocation from required role(s): service_role, public',
            ),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects mismatched signature between CREATE and REVOKE', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_mismatched_sig');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_mismatched.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_calc(a INT, b TEXT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;
            -- Revoke with only a single integer instead of (integer, text)
            REVOKE ALL ON FUNCTION public.fn_calc(integer) FROM anon, authenticated, service_role, PUBLIC;
            GRANT EXECUTE ON FUNCTION public.fn_calc(integer, text) TO postgres;
            ALTER FUNCTION public.fn_calc(integer, text) SET search_path = public, pg_temp;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes(
              'Missing explicit REVOKE ALL ON FUNCTION for exact signature "public.fn_calc(integer, text)"',
            ),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects missing GRANT EXECUTE TO postgres', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_missing_grant');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_no_grant.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_no_grant(a INT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;
            REVOKE ALL ON FUNCTION public.fn_no_grant(integer) FROM anon, authenticated, service_role, PUBLIC;
            ALTER FUNCTION public.fn_no_grant(integer) SET search_path = public, pg_temp;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes('Missing explicit GRANT EXECUTE ON FUNCTION "public.fn_no_grant(integer)" TO postgres'),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects missing search_path pinning', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_missing_sp');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_no_sp.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_no_sp(a INT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;
            REVOKE ALL ON FUNCTION public.fn_no_sp(integer) FROM anon, authenticated, service_role, PUBLIC;
            GRANT EXECUTE ON FUNCTION public.fn_no_sp(integer) TO postgres;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes('Missing search_path pinning for "public.fn_no_sp(integer)"'),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('supports inline SET search_path in routine declaration', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_inline_sp');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_inline_sp.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_inline_sp(a INT)
            RETURNS INT
            LANGUAGE plpgsql
            SET search_path = public, pg_temp
            AS $$ BEGIN RETURN a; END; $$;

            REVOKE ALL ON FUNCTION public.fn_inline_sp(integer) FROM anon, authenticated, service_role, PUBLIC;
            GRANT EXECUTE ON FUNCTION public.fn_inline_sp(integer) TO postgres;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(true);
        expect(report.issues).toHaveLength(0);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('handles overloaded routines independently', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_overloaded');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_overloaded.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_multi(a INT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;
            CREATE OR REPLACE FUNCTION fn_multi(a INT, b TEXT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;

            -- Only harden fn_multi(integer)
            REVOKE ALL ON FUNCTION public.fn_multi(integer) FROM anon, authenticated, service_role, PUBLIC;
            GRANT EXECUTE ON FUNCTION public.fn_multi(integer) TO postgres;
            ALTER FUNCTION public.fn_multi(integer) SET search_path = public, pg_temp;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        // Only fn_multi(integer, text) should fail
        expect(
          report.issues.some((i) => i.signature === 'public.fn_multi(integer, text)'),
        ).toBe(true);
        expect(
          report.issues.some((i) => i.signature === 'public.fn_multi(integer)'),
        ).toBe(false);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('fails migration 015 validation if remediation migration 017 is missing', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_no_017');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        const sql015 = fs.readFileSync(
          path.join(migrationsDir, '015_bucks_economy.sql'),
          'utf-8',
        );
        fs.writeFileSync(path.join(testDir, '015_bucks_economy.sql'), sql015);

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes('requires remediation file 017_harden_bucks_perimeter.sql'),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects unauthorized GRANT combination like TO postgres, anon (grant exclusivity)', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_grant_exclusivity');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_combo_grant.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_combo(a INT) RETURNS INT AS $$ BEGIN RETURN a; END; $$ LANGUAGE plpgsql;
            REVOKE ALL ON FUNCTION public.fn_combo(integer) FROM anon, authenticated, service_role, PUBLIC;
            GRANT EXECUTE ON FUNCTION public.fn_combo(integer) TO postgres, anon;
            ALTER FUNCTION public.fn_combo(integer) SET search_path = public, pg_temp;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes('Unauthorized GRANT EXECUTE on FUNCTION "public.fn_combo(integer)" to role(s): anon'),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects allowlisted public routine if search_path pinning is missing', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_allowlist_no_sp');
      fs.mkdirSync(testDir, { recursive: true });
      ALLOWED_PUBLIC_FUNCTIONS.add('public.fn_pub_leak()');
      try {
        fs.writeFileSync(
          path.join(testDir, '019_allowlist_no_sp.sql'),
          `
            CREATE OR REPLACE FUNCTION fn_pub_leak() RETURNS INT AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes('Missing search_path pinning for "public.fn_pub_leak()"'),
          ),
        ).toBe(true);
      } finally {
        ALLOWED_PUBLIC_FUNCTIONS.delete('public.fn_pub_leak()');
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('rejects cross-migration unauthorized GRANT on existing Bucks routine (privilege escalation)', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_cross_grant');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        const sql015 = fs.readFileSync(path.join(migrationsDir, '015_bucks_economy.sql'), 'utf-8');
        const sql017 = fs.readFileSync(path.join(migrationsDir, '017_harden_bucks_perimeter.sql'), 'utf-8');
        fs.writeFileSync(path.join(testDir, '015_bucks_economy.sql'), sql015);
        fs.writeFileSync(path.join(testDir, '017_harden_bucks_perimeter.sql'), sql017);

        // Migration 019 contains only a standalone grant to anon on an existing Bucks function
        fs.writeFileSync(
          path.join(testDir, '019_exploit_grant.sql'),
          `GRANT EXECUTE ON FUNCTION public.fn_bucks_transfer(text, text, text, bigint) TO anon;`,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(false);
        expect(
          report.issues.some((i) =>
            i.error.includes(
              'Migration 019_exploit_grant.sql contains cross-migration unauthorized GRANT on routine "public.fn_bucks_transfer(text, text, text, bigint)" to role(s): anon',
            ),
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('permits legitimate owner routine grants and does not falsely flag table grants', () => {
      const testDir = path.resolve(process.cwd(), 'tmp/test_migrations_table_grants');
      fs.mkdirSync(testDir, { recursive: true });
      try {
        fs.writeFileSync(
          path.join(testDir, '019_tables_and_routine.sql'),
          `
            CREATE TABLE test_data (id INT PRIMARY KEY);
            GRANT SELECT, INSERT ON TABLE test_data TO anon, authenticated;

            CREATE OR REPLACE FUNCTION fn_secure() RETURNS INT AS $$ BEGIN RETURN 10; END; $$ LANGUAGE plpgsql;
            REVOKE ALL ON FUNCTION public.fn_secure() FROM anon, authenticated, service_role, PUBLIC;
            GRANT EXECUTE ON FUNCTION public.fn_secure() TO postgres;
            ALTER FUNCTION public.fn_secure() SET search_path = public, pg_temp;
          `,
        );

        const report = validateMigrationSecurity(testDir);
        expect(report.valid).toBe(true);
        expect(report.issues).toHaveLength(0);
      } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });
  });
});
