# BS IITJ Unofficial Discord Bot

[![Node.js](https://img.shields.io/badge/Node.js-24%2B-green.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue.svg)](https://www.typescriptlang.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2.svg)](https://discord.js.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-336791.svg)](https://supabase.com/)

Production-ready Discord bot foundation for the BS IITJ community.

---

## Architecture Overview

- **Phase 1: Discord Foundation**
  - Minimal Gateway intent footprint (`GatewayIntentBits.Guilds`).
  - Structured logging with Pino & automatic secret/token redaction.
  - Graceful shutdown handling (`SIGINT`, `SIGTERM`) and process safety.
  - Dedicated development guild slash-command registration (`/ping`, `/help`).
- **Phase 2: Database Foundation (Supabase PostgreSQL)**
  - Robust connection pooling via `pg`.
  - Transaction-safe SQL migration runner with advisory locks (`schema_migrations`).
  - Strict Discord snowflake ID constraints (`TEXT`, `TIMESTAMPTZ`).
  - Typed repository layer with Zod validation for `guilds` and `guild_config`.
  - Decoupled startup: bot runs smoothly even if database is initially unconfigured.

---

## Project Structure

```
bs-iitj-unofficial-bot/
├── database/
│   └── migrations/
│       └── 001_initial_schema.sql  # Initial schema: guilds & guild_config
├── scripts/
│   ├── migrate.ts                  # Dedicated database migration runner
│   └── register-commands.ts        # Slash command deployment script
├── src/
│   ├── app/
│   │   └── client.ts               # Discord client lifecycle & shutdown
│   ├── commands/
│   │   ├── help.ts                 # /help command definition & handler
│   │   ├── index.ts                # Command registry and lookup mapping
│   │   ├── ping.ts                 # /ping command definition & handler
│   │   └── types.ts                # Strongly typed command interfaces
│   ├── config/
│   │   └── index.ts                # Zod environment schema & DATABASE_URL
│   ├── database/
│   │   ├── index.ts                # Database module barrel exports
│   │   ├── migrator.ts             # Deterministic migration engine
│   │   ├── pool.ts                 # Connection pool & health-check
│   │   └── repositories/
│   │       └── guild-config.repository.ts # Typed guild config repository
│   ├── events/
│   │   ├── index.ts                # Event registration aggregator
│   │   ├── interactionCreate.ts    # Command dispatcher & error boundary
│   │   └── ready.ts                # ClientReady logger
│   ├── shared/
│   │   └── logger.ts               # Pino structured logger with secret redaction
│   └── index.ts                    # Main application entry point
├── tests/
│   ├── commands.test.ts            # Unit tests for slash commands
│   ├── config.test.ts              # Unit tests for environment validation
│   ├── database-health.test.ts     # Unit tests for DB health check & safety
│   ├── logger.test.ts              # Unit tests for logger & secret redaction
│   ├── migrator.test.ts            # Unit tests for migration runner & locks
│   └── repository.test.ts          # Unit tests for repository & Zod validation
├── .env.example                    # Environment variables template
├── .gitignore                      # Git ignore file protecting secrets & build artifacts
├── eslint.config.js                # ESLint flat config
├── package.json                    # Dependencies and npm scripts
├── tsconfig.json                   # Strict TypeScript configuration
└── README.md                       # Project documentation
```

---

## Prerequisites

- **Node.js**: v22+ or v24+
- **npm**: v10+
- A Discord Application from [Discord Developer Portal](https://discord.com/developers/applications)
- A PostgreSQL Database instance (e.g. [Supabase](https://supabase.com/))

---

## Configuration & Environment

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
   *(On Windows PowerShell: `Copy-Item .env.example .env`)*

2. Configure environment variables in `.env`:
   | Variable | Description | Example |
   | :--- | :--- | :--- |
   | `DISCORD_BOT_TOKEN` | Discord Bot Token | `MTA...` |
   | `DISCORD_APPLICATION_ID` | Application ID | `123456789012345678` |
   | `DISCORD_DEVELOPMENT_GUILD_ID` | Target Discord server ID | `987654321098765432` |
   | `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:[PASSWORD]@db.[REF].supabase.co:5432/postgres` |
   | `NODE_ENV` | Environment mode (`development`, `production`, `test`) | `development` |
   | `LOG_LEVEL` | Logging level (`debug`, `info`, `warn`, `error`) | `info` |

> [!IMPORTANT]
> Never commit `.env` or database credentials to version control.

---

## Supabase PostgreSQL Setup Guide

### 1. Creating a Supabase Project
1. Go to [Supabase](https://supabase.com/) and sign in.
2. Click **New Project**, select your organization, and choose a region close to your bot server.
3. Choose a strong database password and store it safely.

### 2. Retrieving Your Connection String
1. Navigate to **Project Settings** -> **Database**.
2. Scroll to **Connection string** and select **URI**.

### 3. Selecting a Compatible Connection Method
Supabase provides multiple connection modes:
- **Session Pooler (Port 5432)**:
  `postgresql://postgres.[PROJECT-REF]:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:5432/postgres`
  *Recommended for long-running stateful Node.js servers with connection pooling (`pg.Pool`). Supports PostgreSQL session features and advisory locks.*
- **Transaction Pooler (Port 6543)**:
  `postgresql://postgres.[PROJECT-REF]:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres`
  *Best suited for serverless/stateless environments. Note: Transaction poolers do not support session-level advisory locks; for migrations, connect via Session Pooler or direct connection.*
- **Direct Connection (Port 5432)**:
  `postgresql://postgres:[PASSWORD]@db.[PROJECT-REF].supabase.co:5432/postgres`
  *Direct connection if IPv6 is supported by your network environment.*

### 4. Running Migrations Explicitly
Migrations are **never** executed automatically on bot startup to prevent accidental schema changes or race conditions across instances. Run migrations using:

```bash
npm run db:migrate
```

The migration runner:
- Acquires a PostgreSQL advisory lock (`pg_advisory_lock`) to prevent concurrent executions.
- Creates `schema_migrations` to track applied files.
- Executes each migration in a dedicated transaction (`BEGIN` / `COMMIT`).
- Rolls back (`ROLLBACK`) on error without recording failed migrations.

---

## Running the Bot

### 1. Deploy Slash Commands
Deploy `/ping` and `/help` directly to your development guild:
```bash
npm run register:commands
```

### 2. Development Mode
Run the bot with file-watching:
```bash
npm run dev
```

### 3. Production Build & Startup
```bash
npm run build
npm start
```

---

## Troubleshooting Database Connections

- **`password authentication failed for user "postgres"`**:
  Verify the password in `DATABASE_URL`. If special characters (`@`, `:`, `#`, `%`) are in the password, ensure they are URL-encoded.
- **`ETIMEDOUT` or connection timeout**:
  Ensure your network can reach Supabase. If your ISP/network does not support IPv6, switch from the direct host (`db.[REF].supabase.co`) to the Supabase connection pooler host (`aws-0-[REGION].pooler.supabase.com`).
- **SSL / Self-signed certificate error**:
  Remote Supabase connections require SSL. The pool is configured to use SSL automatically for non-local hosts.
- **Advisory lock timeout during migration**:
  Another migration runner process may be active. Wait for it to finish, or verify active locks with `SELECT * FROM pg_locks;`.

---

## Quality Controls & Testing

- **Run Automated Test Suite (Vitest)**:
  ```bash
  npm run test
  ```
- **Lint Code (ESLint)**:
  ```bash
  npm run lint
  ```
- **Verify Code Formatting (Prettier)**:
  ```bash
  npm run format:check
  ```
- **Build TypeScript Project**:
  ```bash
  npm run build
  ```
