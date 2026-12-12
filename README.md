# BS IITJ Unofficial Discord Bot

[![Node.js](https://img.shields.io/badge/Node.js-24%2B-green.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue.svg)](https://www.typescriptlang.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2.svg)](https://discord.js.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-336791.svg)](https://supabase.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Production-ready Discord bot foundation and Academic Resource Hub for the BS IITJ community.

---

## Architecture Overview

- **Phase 1: Discord Foundation**
  - Minimal Gateway intent footprint (`GatewayIntentBits.Guilds`).
  - Structured logging with Pino & automatic secret/token redaction.
  - Graceful shutdown handling (`SIGINT`, `SIGTERM`) and process safety.
  - Dedicated development guild slash-command registration.
- **Phase 2: Database Foundation (Supabase PostgreSQL)**
  - Robust connection pooling via `pg`.
  - Transaction-safe SQL migration runner with advisory locks (`schema_migrations`).
  - Strict Discord snowflake ID constraints (`TEXT`, `TIMESTAMPTZ`).
  - Typed repository layer with Zod validation for `guilds` and `guild_config`.
  - Decoupled startup: bot runs smoothly even if database is initially unconfigured.
- **Phase 3: Academic Resource Hub (Semester 1)**
  - Centralized study resource catalog for Semester 1 subjects: **BDA**, **LANA**, **ATA**, **FSP**.
  - Multi-tenant foreign key integrity (`fk_resources_subject_guild`) preventing cross-guild references.
  - Student slash commands: `/subjects`, `/resources`, `/search` with pagination, select menus, and link buttons.
  - Staff commands: `/resource-add` and `/resource-remove` (soft deactivation preserving auditability).
  - Centralized staff permission policy checking Guild Owner, Administrator, Manage Server, or staff role.
  - Idempotent seed script (`npm run db:seed`) to populate canonical Semester 1 subjects safely.
- **Multi-Bot Lavalink v4 Audio Engine (`src/music/`)**
  - Diva-style single `#music-requests` text channel routing multiple simultaneous voice sessions across a pool of companion workers (`KAIRO` & `VESPER` with custom standby/now-playing banner cards).
  - Automatic Lavalink v4 node discovery, distinct worker node assignment, and staggered worker initialization (`2500` ms).
  - Conservative Shoukaku reconnect backoff (`reconnectTries: 2`, `reconnectInterval: 15000`, `restTimeout: 15000`), 10-minute node quarantine on `4000` / `429` / `proxy-close`, and pre-playback on-demand failover to prevent `No node found` errors.
- **Discord OAuth2 Web Dashboard (`dashboard/` & `src/dashboard-web/`)**
  - Obsidian-themed React + Vite + Tailwind control center authenticated via Discord OAuth2 (`founder`, `management`, `moderator`, `night_mod`, `student` tiers).
  - Live management for role hierarchy, unified Button/Reaction/Dropdown role panels (`src/reaction-roles/`), moderation & auto-mod, server audit logs, welcome/goodbye embeds, sticky messages, temp voice, support tickets, music pool controls, and one-click slash command syncing (`src/commands/sync.ts`).
- **Appeal-Based Proxy & Reliability System (`src/proxy/` & `database/migrations/`)**
  - Interactive proxy request board (`/proxy request`) with atomic claiming, completion/no-show tracking, daily IST limits, reliability scoring (`proxy_member_stats`), and staff-reviewed appeals (`/proxy appeal`, `proxy_appeals`) that restore deducted reliability points upon approval.

---

## Project Structure

```
bs-iitj-unofficial-bot/
├── assets/banners/                        # Custom Kairo & Vesper standby music banners
├── dashboard/                             # React + Vite + Tailwind Discord OAuth2 web dashboard
│   └── src/
│       ├── components/                    # Sidebar, TopBar, CommandPalette, SlideOverDrawer
│       └── pages/                         # Role Hierarchy, Music, Proxy, Moderation, Tickets, etc.
├── database/
│   └── migrations/
│       ├── 001_initial_schema.sql         # Initial schema: guilds & guild_config
│       ├── 002_academic_resource_hub.sql  # Schema: subjects & resources tables
│       ├── ...                            # Economy, Games, Moderation, Tickets, Temp Voice, Music
│       ├── 032_unified_reaction_roles.sql # Unified button/reaction/dropdown role panels
│       └── 033_appeal_proxy_system.sql    # Proxy requests, member reliability stats & appeals
├── scripts/
│   ├── migrate.ts                         # Dedicated database migration runner
│   ├── register-commands.ts               # Slash command deployment script
│   └── seed-subjects.ts                   # Idempotent subject seed script
├── src/
│   ├── academic/
│   │   ├── repositories/
│   │   │   ├── resource.repository.ts     # Parameterized resource queries
│   │   │   └── subject.repository.ts      # Parameterized subject queries
│   │   ├── services/
│   │   │   └── academic.service.ts        # Business logic & Discord UI formatters
│   │   └── types.ts                       # Academic domain types & Zod schemas
│   ├── app/
│   │   └── client.ts                      # Discord client lifecycle & shutdown
│   ├── commands/
│   │   ├── help.ts                        # /help command
│   │   ├── index.ts                       # Command registry
│   │   ├── ping.ts                        # /ping command
│   │   ├── proxy.ts                       # /proxy request, stats, appeal & config
│   │   ├── reactionrole.ts                # /reactionrole command
│   │   ├── resource-add.ts                # /resource-add staff command
│   │   ├── resource-remove.ts             # /resource-remove staff command
│   │   ├── resources.ts                   # /resources student command
│   │   ├── search.ts                      # /search student command
│   │   ├── subjects.ts                    # /subjects student command
│   │   ├── sync.ts                        # Startup & dashboard slash command sync helper
│   │   └── types.ts                       # Command interfaces
│   ├── config/
│   │   └── index.ts                       # Environment validation
│   ├── dashboard-web/                     # OAuth2 auth, RBAC guards & control-panel REST API
│   ├── database/
│   │   ├── index.ts                       # Database exports
│   │   ├── migrator.ts                    # Deterministic migration engine
│   │   ├── pool.ts                        # Connection pool & health check
│   │   └── repositories/
│   │       └── guild-config.repository.ts
│   ├── events/
│   │   ├── index.ts                       # Event aggregator
│   │   ├── interactionCreate.ts           # Command, select menu & button dispatcher
│   │   └── ready.ts                       # Client ready handler & non-blocking command sync
│   ├── music/                             # Multi-bot Lavalink v4 pool, quarantine & player cards
│   ├── proxy/                             # Appeal-based proxy repository & service
│   ├── reaction-roles/                    # Unified self-role & hierarchy safety engine
│   ├── shared/
│   │   ├── logger.ts                      # Pino structured logger with redaction
│   │   └── permissions.ts                 # Centralized staff authorization policy
│   └── index.ts                           # Main entry point
├── tests/
│   ├── academic-commands.test.ts          # Unit tests for academic slash commands
│   ├── academic-types.test.ts             # Unit tests for URL and input Zod schemas
│   ├── commands.test.ts                   # Unit tests for ping and help
│   ├── config.test.ts                     # Unit tests for environment validation
│   ├── database-health.test.ts            # Unit tests for DB health check & safety
│   ├── logger.test.ts                     # Unit tests for logger & redaction
│   ├── migrator.test.ts                   # Unit tests for migration runner & locks
│   ├── permissions.test.ts                # Unit tests for staff authorization policy
│   ├── repository.test.ts                 # Unit tests for guild config repository
│   ├── resource-repository.test.ts        # Unit tests for resource repository & search
│   └── subject-repository.test.ts         # Unit tests for subject repository & seeding
├── .env.example                           # Environment variables template
├── .gitignore                             # Git ignore file
├── eslint.config.js                       # ESLint flat config
├── package.json                           # Scripts and dependencies
├── tsconfig.json                          # Strict TypeScript configuration
└── README.md                              # Project documentation
```

---

## Configuration & Environment

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```

2. Configure environment variables in `.env`:
   | Variable | Description | Example |
   | :--- | :--- | :--- |
   | `DISCORD_BOT_TOKEN` | Discord Bot Token | `MTA...` |
   | `DISCORD_APPLICATION_ID` | Application ID | `123456789012345678` |
   | `DISCORD_DEVELOPMENT_GUILD_ID` | Target Discord server ID | `987654321098765432` |
   | `DATABASE_URL` | Supabase PostgreSQL connection string | `postgresql://postgres.[REF]:[PASS]@aws-0-[REGION].pooler.supabase.com:5432/postgres` |
   | `DISCORD_STAFF_ROLE_ID` | *(Optional)* Discord Role ID for staff commands | `111222333444555666` |
   | `NODE_ENV` | Environment mode | `development` |
   | `LOG_LEVEL` | Logging level (`debug`, `info`, `warn`, `error`) | `info` |

---

## Database Migrations & Seeding

### 1. Run Migrations
Run pending migrations against the configured PostgreSQL database:
```bash
npm run db:migrate
```
*Applies `001_initial_schema.sql` and `002_academic_resource_hub.sql` in deterministic order with PostgreSQL advisory locks.*

### 2. Seed Semester 1 Subjects
Populate the 4 canonical Semester 1 subjects (**BDA**, **LANA**, **ATA**, **FSP**) into your server:
```bash
npm run db:seed
```
To seed a specific guild directly:
```bash
npm run db:seed -- --guild <guild_id>
```
*The seed operation is strictly idempotent and repeat-safe using `ON CONFLICT DO NOTHING`.*

---

## Discord Slash Commands

### Student Commands
- **`/subjects [semester]`**
  Lists active Semester 1 subjects with an interactive select menu to browse materials.
- **`/resources [subject] [category] [page]`**
  Browses published resources with filtering and pagination. Displays direct resource links and resource IDs.
- **`/search <query> [subject] [category] [page]`**
  Searches titles and descriptions by keyword with category/subject filtering.

### Staff Commands
- **`/resource-add <title> <url> <subject> <category> [description]`**
  Adds a study resource to the catalog. Validates HTTP/HTTPS & Google Drive URLs.
- **`/resource-remove <resource_id>`**
  Soft-deactivates a resource by ID. Preserves auditability while removing it from student search results.

### Core Commands
- **`/ping`** — Gateway latency & REST API roundtrip time.
- **`/help`** — Overview of active commands.

---

## Slash Command Registration

Deploy all 7 application commands to the development guild:
```bash
npm run register:commands
```

---

## Running the Bot

- **Development Mode** (with file watching):
  ```bash
  npm run dev
  ```
- **Production Mode**:
  ```bash
  npm run build
  npm start
  ```

---

## Quality Controls & Testing

- **Run Automated Test Suite (Vitest)**:
  ```bash
  npm run test
  ```
- **Run Linting (ESLint)**:
  ```bash
  npm run lint
  ```
- **Check Formatting (Prettier)**:
  ```bash
  npm run format:check
  ```
- **Compile TypeScript Build**:
  ```bash
  npm run build
  ```

---

## License

This project is licensed under the [MIT License](LICENSE).
