# Contributing to BS IITJ Unofficial Discord Bot

Thank you for your interest in contributing to `bs-iitj-unofficial-bot`! This guide covers local environment setup, verification commands, and pull request standards.

## Prerequisites

- **Node.js 24+** (with `npm`)
- **PostgreSQL / Supabase** database (`DATABASE_URL` configured in `.env`)
- **Discord Bot Application** (`DISCORD_BOT_TOKEN`, `DISCORD_APPLICATION_ID`, `DISCORD_DEVELOPMENT_GUILD_ID`)
- **Lavalink v4 Node** *(optional, for music features)* — configure `LAVALINK_HOST`, `LAVALINK_PORT`, `LAVALINK_PASSWORD`, `LAVALINK_SECURE`, or leave `LAVALINK_AUTO_DISCOVER=true` (default) to probe public v4 nodes automatically

## Local Setup

1. Clone the repository and install dependencies (the `postinstall` hook automatically installs `dashboard/` dependencies):
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your credentials.
3. Validate and apply PostgreSQL migrations:
   ```bash
   npm run validate:migrations
   npm run db:migrate
   ```
4. Build the dashboard and TypeScript backend, then start the bot:
   ```bash
   npm run build
   npm run dev
   ```

## Testing, Linting & Migrations

- **Run unit tests (Vitest):**
  ```bash
  npm test
  ```
- **Run ESLint:**
  ```bash
  npm run lint
  ```
- **Run database migrations:**
  ```bash
  npm run db:migrate
  ```
- **Check TypeScript compilation & Vite dashboard build:**
  ```bash
  npm run build
  ```

## Pull Request Guidelines

- **TypeScript Strict Mode:** All code under `src/`, `scripts/`, and `tests/` must compile cleanly under `tsconfig.json` strict mode with ESM `.js` relative import extensions.
- **Zod Validation:** Validate all environment variables, API request bodies, and external payloads using `zod` schemas.
- **Unit Tests Required:** Add or update unit tests in `tests/` covering new features, edge cases, and regressions.
- **Database Migrations:** Any schema change must include both a numbered forward migration (`NNN_description.sql`) and a matching `rollback_NNN_description.sql` in `database/migrations/`, with Row Level Security (RLS) enabled and `npm run validate:migrations` passing.
- **Keep PRs Focused:** Avoid unrelated refactoring and verify `npm test`, `npm run lint`, and `npm run build` pass before opening a pull request.
