import fs from 'node:fs';
import path from 'node:path';

/**
 * Regex matching valid forward migration files (e.g., 001_initial_schema.sql, 018_...).
 * Excludes rollback files like rollback_017_harden_bucks_perimeter.sql and any non-prefixed files.
 */
export const FORWARD_MIGRATION_PATTERN = /^\d+.*\.sql$/;

/**
 * Public function allowlist for functions intentionally accessible to anon/authenticated/public.
 * Per security policy, this allowlist is empty by default and requires explicit documented authorization.
 */
export const ALLOWED_PUBLIC_FUNCTIONS: Set<string> = new Set();

/**
 * Historical remediation mapping: maps legacy migrations that defined unhardened routines
 * to the remediation migration that hardened them before deployment.
 */
export const HISTORICAL_REMEDIATION_MAP: Record<string, string> = {
  '015_bucks_economy.sql': '017_harden_bucks_perimeter.sql',
};

/**
 * Required roles that must have EXECUTE / ALL revoked for non-public routines.
 */
export const REQUIRED_REVOKE_ROLES = ['anon', 'authenticated', 'service_role', 'public'] as const;

export interface RoutineIdentity {
  schema: string;
  name: string;
  args: string; // normalized, e.g. "text, text, bigint, integer"
  fullSignature: string; // e.g. "public.fn_bucks_claim_daily(text, text, bigint, integer)"
  routineType: 'FUNCTION' | 'PROCEDURE';
}

export interface RoutineDefinition extends RoutineIdentity {
  fileName: string;
  hasInlineSearchPath: boolean;
}

export interface SecurityStatements {
  revocations: Map<string, Set<string>>; // fullSignature -> Set of revoked roles (lowercased)
  grants: Map<string, Set<string>>; // fullSignature -> Set of granted roles (lowercased)
  searchPaths: Map<string, string>; // fullSignature -> search_path setting
}

export interface ValidationIssue {
  fileName: string;
  signature: string;
  error: string;
}

export interface ValidationReport {
  valid: boolean;
  totalMigrationsScanned: number;
  totalRoutinesFound: number;
  routines: RoutineDefinition[];
  issues: ValidationIssue[];
  allowedPublicRoutines: string[];
}

/**
 * Splits a comma-separated parameter string while respecting parentheses, brackets, and quotes.
 */
export function splitCommaSeparated(str: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingleQuote = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && str[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      cur += ch;
    } else if (inSingleQuote) {
      cur += ch;
    } else if (ch === '(') {
      parenDepth++;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '[') {
      bracketDepth++;
      cur += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) {
    parts.push(cur.trim());
  }
  return parts;
}

/**
 * Normalizes PostgreSQL type aliases to their canonical forms for deterministic signature comparison.
 */
export function normalizePostgresType(rawType: string): string {
  let t = rawType.trim().toLowerCase();

  // Strip pg_catalog schema prefix if present
  if (t.startsWith('pg_catalog.')) {
    t = t.slice('pg_catalog.'.length);
  }

  // Check array notation
  let isArray = false;
  if (t.endsWith('[]')) {
    isArray = true;
    t = t.slice(0, -2).trim();
  }

  // Normalization mappings
  if (t === 'int' || t === 'int4' || t === 'integer') {
    t = 'integer';
  } else if (t === 'int8' || t === 'bigint') {
    t = 'bigint';
  } else if (t === 'int2' || t === 'smallint') {
    t = 'smallint';
  } else if (t === 'bool' || t === 'boolean') {
    t = 'boolean';
  } else if (t === 'varchar' || t.startsWith('varchar(') || t.startsWith('character varying')) {
    t = 'text'; // in PostgreSQL text and varchar are functionally equivalent routine signatures
  } else if (t === 'decimal' || t.startsWith('numeric') || t.startsWith('decimal')) {
    t = 'numeric';
  } else if (t === 'timestamptz' || t === 'timestamp with time zone') {
    t = 'timestamp with time zone';
  } else if (t === 'timestamp' || t === 'timestamp without time zone') {
    t = 'timestamp without time zone';
  } else if (t === 'timetz' || t === 'time with time zone') {
    t = 'time with time zone';
  } else if (t === 'time' || t === 'time without time zone') {
    t = 'time without time zone';
  } else if (t === 'float8' || t === 'double precision') {
    t = 'double precision';
  } else if (t === 'float4' || t === 'real') {
    t = 'real';
  }

  return isArray ? `${t}[]` : t;
}

/**
 * Parses a single argument definition, extracting parameter type and discarding argument name and defaults.
 * Returns null if the argument is an OUT parameter (not part of signature in PostgreSQL).
 */
export function parseArgument(argStr: string): string | null {
  let s = argStr.trim();

  // Strip default expression: DEFAULT ... or := ... or = ...
  const defaultIdx = s.search(/\s+(DEFAULT\s*|:=|=)/i);
  if (defaultIdx !== -1) {
    s = s.slice(0, defaultIdx).trim();
  }

  // Check parameter mode
  const modeMatch = s.match(/^(INOUT|IN|OUT|VARIADIC)\s+/i);
  if (modeMatch && modeMatch[1]) {
    const mode = modeMatch[1].toLowerCase();
    s = s.slice(modeMatch[0].length).trim();
    if (mode === 'out') {
      return null; // OUT parameters do not form routine signature in PostgreSQL
    }
  }

  const words = s.split(/\s+/);
  if (words.length === 1 && words[0]) {
    return normalizePostgresType(words[0]);
  }

  const firstWord = words[0];
  if (!firstWord) return null;

  // Check multi-word types without parameter names
  const firstLower = firstWord.toLowerCase();
  if (
    (firstLower === 'double' && words[1]?.toLowerCase() === 'precision') ||
    (firstLower === 'timestamp' && words[1]?.toLowerCase() === 'with') ||
    (firstLower === 'timestamp' && words[1]?.toLowerCase() === 'without') ||
    (firstLower === 'time' && words[1]?.toLowerCase() === 'with') ||
    (firstLower === 'time' && words[1]?.toLowerCase() === 'without') ||
    (firstLower === 'character' && words[1]?.toLowerCase() === 'varying')
  ) {
    return normalizePostgresType(s);
  }

  // First word is parameter name; remainder is parameter type
  const typePart = words.slice(1).join(' ');
  return normalizePostgresType(typePart);
}

/**
 * Parses and normalizes an entire routine argument list.
 */
export function parseRoutineSignature(rawArgs: string): string {
  const parts = splitCommaSeparated(rawArgs);
  const types: string[] = [];
  for (const part of parts) {
    if (!part.trim()) continue;
    const parsed = parseArgument(part);
    if (parsed) {
      types.push(parsed);
    }
  }
  return types.join(', ');
}

/**
 * Normalizes a routine name to schema-qualified lowercase form (defaults to schema 'public').
 */
export function normalizeRoutineName(rawName: string): string {
  const name = rawName.trim().toLowerCase().replace(/"/g, '');
  if (!name.includes('.')) {
    return `public.${name}`;
  }
  return name;
}

/**
 * Strips SQL comments and replaces dollar-quoted blocks with placeholders,
 * preventing comments or function body strings from triggering false positives.
 */
export function stripCommentsAndDollarQuotes(sql: string): string {
  let cleaned = '';
  let i = 0;
  const len = sql.length;

  while (i < len) {
    // Single-line comment
    if (sql[i] === '-' && sql[i + 1] === '-') {
      while (i < len && sql[i] !== '\n') i++;
      cleaned += ' ';
      continue;
    }

    // Multi-line block comment
    if (sql[i] === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      cleaned += ' ';
      continue;
    }

    // Dollar quote: $tag$ ... $tag$
    if (sql[i] === '$') {
      const match = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
      if (match) {
        const tag = match[0];
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        if (closeIdx === -1) {
          throw new Error(`Unterminated dollar-quoted block in migration: ${tag}`);
        }
        cleaned += ' /* BODY */ ';
        i = closeIdx + tag.length;
        continue;
      }
    }

    // Single-quoted string literal
    if (sql[i] === "'") {
      i++;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      cleaned += " '' ";
      continue;
    }

    cleaned += sql[i];
    i++;
  }

  return cleaned;
}

/**
 * Finds the index of the matching closing parenthesis.
 */
export function findMatchingParen(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '(') depth++;
    else if (str[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Extracts routine definitions and security statements from SQL text.
 */
export function extractRoutinesAndSecurity(
  sql: string,
  fileName: string,
): {
  routines: RoutineDefinition[];
  security: SecurityStatements;
} {
  const cleaned = stripCommentsAndDollarQuotes(sql);

  const routines: RoutineDefinition[] = [];
  const createRegex = /CREATE\s+(?:OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\s+([^(\s]+)\s*\(/gi;

  let match: RegExpExecArray | null;
  while ((match = createRegex.exec(cleaned)) !== null) {
    const routineTypeStr = match[1];
    const rawName = match[2];
    if (!routineTypeStr || !rawName) continue;

    const routineType = routineTypeStr.toUpperCase() as 'FUNCTION' | 'PROCEDURE';
    const openParenIdx = match.index + match[0].length - 1;

    const closeParenIdx = findMatchingParen(cleaned, openParenIdx);
    if (closeParenIdx === -1) {
      throw new Error(
        `Malformed routine definition in ${fileName}: unmatched parenthesis for ${rawName}`,
      );
    }

    const rawArgs = cleaned.slice(openParenIdx + 1, closeParenIdx);
    const semicolonIdx = cleaned.indexOf(';', closeParenIdx);
    if (semicolonIdx === -1) {
      throw new Error(
        `Malformed routine definition in ${fileName}: missing terminating semicolon for ${rawName}`,
      );
    }

    const postHeader = cleaned.slice(closeParenIdx + 1, semicolonIdx);

    const fullName = normalizeRoutineName(rawName);
    const parsedArgs = parseRoutineSignature(rawArgs);
    const fullSignature = `${fullName}(${parsedArgs})`;
    const dotIdx = fullName.indexOf('.');
    const schema = dotIdx !== -1 ? fullName.slice(0, dotIdx) : 'public';
    const name = dotIdx !== -1 ? fullName.slice(dotIdx + 1) : fullName;

    // Check if inline SET search_path is present in function declaration
    const hasInlineSearchPath =
      /SET\s+search_path\s*(?:=|TO)\s*public\s*,\s*pg_temp/i.test(postHeader);

    routines.push({
      fileName,
      schema,
      name,
      args: parsedArgs,
      fullSignature,
      routineType,
      hasInlineSearchPath,
    });
  }

  // Extract REVOKE statements
  const revocations = new Map<string, Set<string>>();
  const revokeRegex =
    /REVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+([^(\s]+)\s*\(/gi;

  while ((match = revokeRegex.exec(cleaned)) !== null) {
    const rawName = match[1];
    if (!rawName) continue;

    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingParen(cleaned, openIdx);
    if (closeIdx === -1) continue;

    const rawArgs = cleaned.slice(openIdx + 1, closeIdx);
    const fullName = normalizeRoutineName(rawName);
    const parsedArgs = parseRoutineSignature(rawArgs);
    const fullSig = `${fullName}(${parsedArgs})`;

    // Match remainder up to semicolon
    const semiIdx = cleaned.indexOf(';', closeIdx);
    if (semiIdx === -1) continue;
    const remainder = cleaned.slice(closeIdx + 1, semiIdx);

    const fromMatch = remainder.match(/FROM\s+([^;]+)/i);
    if (fromMatch && fromMatch[1]) {
      const roles = fromMatch[1].split(',').map((r) => r.trim().toLowerCase());
      if (!revocations.has(fullSig)) {
        revocations.set(fullSig, new Set());
      }
      const roleSet = revocations.get(fullSig)!;
      for (const r of roles) {
        if (r) roleSet.add(r);
      }
    }
  }

  // Extract GRANT statements
  const grants = new Map<string, Set<string>>();
  const grantRegex =
    /GRANT\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+([^(\s]+)\s*\(/gi;

  while ((match = grantRegex.exec(cleaned)) !== null) {
    const rawName = match[1];
    if (!rawName) continue;

    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingParen(cleaned, openIdx);
    if (closeIdx === -1) continue;

    const rawArgs = cleaned.slice(openIdx + 1, closeIdx);
    const fullName = normalizeRoutineName(rawName);
    const parsedArgs = parseRoutineSignature(rawArgs);
    const fullSig = `${fullName}(${parsedArgs})`;

    const semiIdx = cleaned.indexOf(';', closeIdx);
    if (semiIdx === -1) continue;
    const remainder = cleaned.slice(closeIdx + 1, semiIdx);

    const toMatch = remainder.match(/TO\s+([^;]+)/i);
    if (toMatch && toMatch[1]) {
      const roles = toMatch[1].split(',').map((r) => r.trim().toLowerCase());
      if (!grants.has(fullSig)) {
        grants.set(fullSig, new Set());
      }
      const roleSet = grants.get(fullSig)!;
      for (const r of roles) {
        if (r) roleSet.add(r);
      }
    }
  }

  // Extract ALTER ... SET search_path statements
  const searchPaths = new Map<string, string>();
  const alterRegex =
    /ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+([^(\s]+)\s*\(/gi;

  while ((match = alterRegex.exec(cleaned)) !== null) {
    const rawName = match[1];
    if (!rawName) continue;

    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingParen(cleaned, openIdx);
    if (closeIdx === -1) continue;

    const rawArgs = cleaned.slice(openIdx + 1, closeIdx);
    const fullName = normalizeRoutineName(rawName);
    const parsedArgs = parseRoutineSignature(rawArgs);
    const fullSig = `${fullName}(${parsedArgs})`;

    const semiIdx = cleaned.indexOf(';', closeIdx);
    if (semiIdx === -1) continue;
    const remainder = cleaned.slice(closeIdx + 1, semiIdx);

    const spMatch = remainder.match(/SET\s+search_path\s*(?:=|TO)\s*([^;]+)/i);
    if (spMatch && spMatch[1]) {
      const spVal = spMatch[1].replace(/\s+/g, ' ').trim().toLowerCase();
      searchPaths.set(fullSig, spVal);
    }
  }

  return {
    routines,
    security: { revocations, grants, searchPaths },
  };
}

/**
 * Validates migration security across all forward migrations in the specified directory.
 * If pendingFiles is supplied, also verifies that the pending set does not violate security rules.
 */
export function validateMigrationSecurity(
  migrationsDir: string,
  pendingFiles?: string[],
): ValidationReport {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found at: ${migrationsDir}`);
  }

  const allFiles = fs
    .readdirSync(migrationsDir)
    .filter((file) => FORWARD_MIGRATION_PATTERN.test(file))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  const filesToScan = allFiles;
  const fileContents = new Map<string, string>();
  const fileData = new Map<
    string,
    { routines: RoutineDefinition[]; security: SecurityStatements }
  >();

  for (const file of filesToScan) {
    const fullPath = path.join(migrationsDir, file);
    const sql = fs.readFileSync(fullPath, 'utf-8');
    fileContents.set(file, sql);
    fileData.set(file, extractRoutinesAndSecurity(sql, file));
  }

  const issues: ValidationIssue[] = [];
  const allRoutines: RoutineDefinition[] = [];
  const allowedPublicRoutines: string[] = [];

  for (const [file, data] of fileData.entries()) {
    for (const routine of data.routines) {
      allRoutines.push(routine);
      const sig = routine.fullSignature;
      const isPublic = ALLOWED_PUBLIC_FUNCTIONS.has(sig);

      if (isPublic) {
        allowedPublicRoutines.push(sig);
      }

      // Check historical exception remediation
      const remediationFile = HISTORICAL_REMEDIATION_MAP[file];
      let secSource: SecurityStatements;

      if (remediationFile) {
        const remediator = fileData.get(remediationFile);
        if (!remediator) {
          issues.push({
            fileName: file,
            signature: sig,
            error: `Historical routine defined in ${file} requires remediation file ${remediationFile}, but it was not found.`,
          });
          continue;
        }
        secSource = remediator.security;
      } else {
        // Enforce Same-File Hardening Policy for non-exempted migrations
        secSource = data.security;
      }

      // If NOT public, enforce REVOKE ALL and exclusive GRANT TO postgres
      if (!isPublic) {
        // 1. Verify REVOKE ALL from anon, authenticated, service_role, PUBLIC
        const revokedRoles = secSource.revocations.get(sig);
        if (!revokedRoles) {
          issues.push({
            fileName: file,
            signature: sig,
            error: `Missing explicit REVOKE ALL ON ${routine.routineType} for exact signature "${sig}" from anon, authenticated, service_role, PUBLIC.`,
          });
        } else {
          const missingRoles = REQUIRED_REVOKE_ROLES.filter((role) => !revokedRoles.has(role));
          if (missingRoles.length > 0) {
            issues.push({
              fileName: file,
              signature: sig,
              error: `Incomplete REVOKE for "${sig}": missing revocation from required role(s): ${missingRoles.join(', ')}.`,
            });
          }
        }

        // 2. Verify GRANT EXECUTE exclusively TO postgres
        const grantedRoles = secSource.grants.get(sig);
        if (!grantedRoles || !grantedRoles.has('postgres')) {
          issues.push({
            fileName: file,
            signature: sig,
            error: `Missing explicit GRANT EXECUTE ON ${routine.routineType} "${sig}" TO postgres.`,
          });
        } else {
          const unauthorizedGrants = [...grantedRoles].filter((role) => role !== 'postgres');
          if (unauthorizedGrants.length > 0) {
            issues.push({
              fileName: file,
              signature: sig,
              error: `Unauthorized GRANT EXECUTE on ${routine.routineType} "${sig}" to role(s): ${unauthorizedGrants.join(', ')}. Routine execution must be granted exclusively to postgres.`,
            });
          }
        }
      }

      // 3. Verify search_path pinning to "public, pg_temp" (ENFORCED UNCONDITIONALLY FOR ALL ROUTINES)
      const alterSp = secSource.searchPaths.get(sig);
      const hasValidSp =
        routine.hasInlineSearchPath ||
        (alterSp !== undefined && alterSp.replace(/\s+/g, '') === 'public,pg_temp');

      if (!hasValidSp) {
        issues.push({
          fileName: file,
          signature: sig,
          error: `Missing search_path pinning for "${sig}". Expected: SET search_path = public, pg_temp.`,
        });
      }
    }
  }

  // 4. Cross-migration privilege escalation scan:
  // Detect any standalone GRANT ON FUNCTION/PROCEDURE/ROUTINE granting execution to unauthorized roles
  for (const [file, data] of fileData.entries()) {
    for (const [grantSig, roleSet] of data.security.grants.entries()) {
      if (ALLOWED_PUBLIC_FUNCTIONS.has(grantSig)) continue;

      const unauthorizedRoles = [...roleSet].filter((role) => role !== 'postgres');
      if (unauthorizedRoles.length > 0) {
        // If this routine was defined in this exact file, the per-routine grant check already caught it
        const definedInThisFile = data.routines.some((r) => r.fullSignature === grantSig);
        if (!definedInThisFile) {
          issues.push({
            fileName: file,
            signature: grantSig,
            error: `Migration ${file} contains cross-migration unauthorized GRANT on routine "${grantSig}" to role(s): ${unauthorizedRoles.join(', ')}. Protected routine execution must be granted exclusively to postgres.`,
          });
        }
      }
    }
  }

  // If pendingFiles are specified, ensure all pending files meet these criteria
  if (pendingFiles && pendingFiles.length > 0) {
    for (const pending of pendingFiles) {
      if (!FORWARD_MIGRATION_PATTERN.test(pending)) {
        issues.push({
          fileName: pending,
          signature: 'N/A',
          error: `Pending file "${pending}" does not match forward migration pattern ${FORWARD_MIGRATION_PATTERN}.`,
        });
      }
    }
  }

  return {
    valid: issues.length === 0,
    totalMigrationsScanned: filesToScan.length,
    totalRoutinesFound: allRoutines.length,
    routines: allRoutines,
    issues,
    allowedPublicRoutines,
  };
}

/**
 * Validates pending migrations before execution, throwing an Error if any security violation is detected.
 */
export function validatePendingMigrationsSecurity(
  migrationsDir: string,
  pendingFiles: string[],
): void {
  const report = validateMigrationSecurity(migrationsDir, pendingFiles);
  if (!report.valid) {
    const issueSummary = report.issues
      .map((iss) => `[${iss.fileName}] ${iss.signature}: ${iss.error}`)
      .join('\n');
    throw new Error(
      `Database migration aborted by Security Validator! Pending migrations contain ${report.issues.length} security violation(s):\n${issueSummary}`,
    );
  }
}
