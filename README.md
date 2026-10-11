# BS IITJ Unofficial Discord Bot

[![Node.js](https://img.shields.io/badge/Node.js-24%2B-green.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue.svg)](https://www.typescriptlang.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2.svg)](https://discord.js.org/)

Production-ready Discord bot foundation for the BS IITJ community.

---

## Phase 1: Foundation Overview

Phase 1 establishes a modular, strictly typed, and reliable Discord bot architecture supporting:
- Validated environment configuration with secret safety guarantees.
- Minimal Gateway intent footprint (`GatewayIntentBits.Guilds`).
- Structured logging with automatic secret/token redaction.
- Graceful shutdown handling (`SIGINT`, `SIGTERM`) and process safety.
- Dedicated development guild slash-command registration script.
- `/ping` command (reporting Gateway latency and REST API roundtrip time).
- `/help` command (clean Discord embed with available commands).
- Comprehensive automated test suite with Vitest.

---

## Project Structure

```
bs-iitj-unofficial-bot/
├── scripts/
│   └── register-commands.ts     # Command registration to Discord REST API
├── src/
│   ├── app/
│   │   └── client.ts            # Client creation, intents, shutdown & error handlers
│   ├── commands/
│   │   ├── help.ts              # /help command definition & handler
│   │   ├── index.ts             # Command aggregator and lookup map
│   │   ├── ping.ts              # /ping command definition & handler
│   │   └── types.ts             # Strongly typed command interfaces
│   ├── config/
│   │   └── index.ts             # Zod environment schema validation
│   ├── events/
│   │   ├── index.ts             # Event registration aggregator
│   │   ├── interactionCreate.ts # ChatInputCommand dispatcher & error boundary
│   │   └── ready.ts             # ClientReady logger
│   ├── shared/
│   │   └── logger.ts            # Structured logger with secret redaction
│   └── index.ts                 # Main application entry point
├── tests/
│   ├── commands.test.ts         # Unit tests for ping and help handlers
│   ├── config.test.ts           # Unit tests for environment validation
│   └── logger.test.ts           # Unit tests for logger and redaction
├── .env.example                 # Environment variables template
├── .gitignore                   # Git ignore file protecting secrets & build artifacts
├── eslint.config.js             # ESLint flat config
├── package.json                 # Dependencies and npm scripts
├── tsconfig.json                # Strict TypeScript configuration
└── README.md                    # Project documentation
```

---

## Prerequisites

- **Node.js**: v22+ or v24+
- **npm**: v10+
- A Discord Bot Application created on the [Discord Developer Portal](https://discord.com/developers/applications).

---

## Installation

1. Clone or navigate into the project directory:
   ```bash
   cd bs-iitj-unofficial-bot
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

---

## Configuration

1. Copy the example environment file to `.env`:
   ```bash
   cp .env.example .env
   ```
   *(On Windows PowerShell: `Copy-Item .env.example .env`)*

2. Configure the following variables in `.env`:
   | Variable | Description | Example |
   | :--- | :--- | :--- |
   | `DISCORD_BOT_TOKEN` | Discord Bot Token from Bot tab | `MTA...` |
   | `DISCORD_APPLICATION_ID` | Application ID from General Information | `123456789012345678` |
   | `DISCORD_DEVELOPMENT_GUILD_ID` | Target Discord server ID for development | `987654321098765432` |
   | `NODE_ENV` | Environment mode (`development`, `production`, `test`) | `development` |
   | `LOG_LEVEL` | Logging level (`debug`, `info`, `warn`, `error`) | `info` |

> [!IMPORTANT]
> Never commit your `.env` file or bot token to version control. The `.gitignore` is preconfigured to ignore `.env`.

---

## Command Registration

Slash commands are maintained separately from bot execution. To register slash commands (`/ping`, `/help`) to your development guild without waiting for global cache propagation:

```bash
npm run register:commands
```

This uses Discord REST API v10 to immediately publish commands to the configured `DISCORD_DEVELOPMENT_GUILD_ID`.

---

## Running the Bot

### Development Mode
Runs the bot with file-watching via `tsx`:
```bash
npm run dev
```

### Production Build & Startup
1. Compile TypeScript into standard ECMAScript in `dist/`:
   ```bash
   npm run build
   ```
2. Start the production build:
   ```bash
   npm start
   ```

---

## Quality Controls & Testing

Run all quality checks before committing changes:

- **Run Automated Tests**:
  ```bash
  npm run test
  ```
- **Run Linting**:
  ```bash
  npm run lint
  ```
- **Check Code Formatting**:
  ```bash
  npm run format:check
  ```
- **Auto-format Code**:
  ```bash
  npm run format
  ```
