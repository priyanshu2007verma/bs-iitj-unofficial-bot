import path from 'node:path';
import {
  validateMigrationSecurity,
  ALLOWED_PUBLIC_FUNCTIONS,
} from '../src/database/migration-validator.js';

function main(): void {
  const migrationsDir = path.resolve(process.cwd(), 'database/migrations');
  console.log(`[Migration Security Validator] Scanning directory: ${migrationsDir}`);
  console.log(
    `[Migration Security Validator] Public function allowlist size: ${ALLOWED_PUBLIC_FUNCTIONS.size}`,
  );

  const report = validateMigrationSecurity(migrationsDir);

  console.log('------------------------------------------------------------');
  console.log(`Forward migrations scanned: ${report.totalMigrationsScanned}`);
  console.log(`Database routines detected: ${report.totalRoutinesFound}`);

  for (const routine of report.routines) {
    console.log(`  • [${routine.fileName}] ${routine.routineType} ${routine.fullSignature}`);
  }

  if (report.allowedPublicRoutines.length > 0) {
    console.log('\nAllowed Public Routines:');
    for (const pub of report.allowedPublicRoutines) {
      console.log(`  • ${pub}`);
    }
  }

  console.log('------------------------------------------------------------');

  if (!report.valid) {
    console.error(`\n❌ SECURITY VALIDATION FAILED: ${report.issues.length} violation(s) detected:`);
    for (const issue of report.issues) {
      console.error(`  - [${issue.fileName}] ${issue.signature}`);
      console.error(`    Error: ${issue.error}`);
    }
    process.exitCode = 1;
  } else {
    console.log('\n✅ ALL MIGRATION ROUTINES PASS SECURITY VALIDATION!');
    console.log('All functions strictly enforce REVOKE ALL, GRANT TO postgres, and pinned search_path.');
    process.exitCode = 0;
  }
}

main();
