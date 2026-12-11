import dotenv from 'dotenv';
import { z } from 'zod';

// Load environment variables from .env file
dotenv.config();

export const databaseUrlSchema = z
  .string({
    required_error: 'DATABASE_URL is required',
  })
  .min(1, 'DATABASE_URL must not be empty')
  .refine(
    (url) => {
      try {
        const parsed = new URL(url);
        return parsed.protocol === 'postgresql:' || parsed.protocol === 'postgres:';
      } catch {
        return false;
      }
    },
    {
      message:
        'DATABASE_URL must be a valid PostgreSQL connection URL (e.g. postgresql://user:password@host:port/dbname)',
    },
  );

export const configSchema = z
  .object({
    DISCORD_BOT_TOKEN: z
      .string({
        required_error: 'DISCORD_BOT_TOKEN is required',
      })
      .min(1, 'DISCORD_BOT_TOKEN must not be empty'),
    DISCORD_APPLICATION_ID: z
      .string({
        required_error: 'DISCORD_APPLICATION_ID is required',
      })
      .regex(
        /^\d{17,20}$/,
        'DISCORD_APPLICATION_ID must be a valid Discord snowflake ID (17-20 digits)',
      ),
    DISCORD_DEVELOPMENT_GUILD_ID: z
      .string({
        required_error: 'DISCORD_DEVELOPMENT_GUILD_ID is required',
      })
      .regex(
        /^\d{17,20}$/,
        'DISCORD_DEVELOPMENT_GUILD_ID must be a valid Discord snowflake ID (17-20 digits)',
      ),
    DATABASE_URL: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      databaseUrlSchema.optional(),
    ),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    ENABLE_REMINDER_TEST_COMMAND: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(false),
    ENABLE_DATA_RETENTION_CLEANUP: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(false),
    DATA_RETENTION_DRY_RUN: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(false),
    DATA_RETENTION_DAYS: z.coerce.number().int().positive().default(10),
    DATA_RETENTION_BATCH_SIZE: z.coerce.number().int().positive().max(500).default(500),
    BOT_OWNER_ID: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z
        .string()
        .regex(/^\d{17,20}$/, 'BOT_OWNER_ID must be a valid Discord snowflake ID (17-20 digits)')
        .optional(),
    ),
    VIP_ROLE_ID: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z
        .string()
        .regex(/^\d{17,20}$/, 'VIP_ROLE_ID must be a valid Discord snowflake ID (17-20 digits)')
        .optional(),
    ),
    CIPHER_ROLE_ID: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z
        .string()
        .regex(/^\d{17,20}$/, 'CIPHER_ROLE_ID must be a valid Discord snowflake ID (17-20 digits)')
        .optional(),
    ),
    HALL_OF_FAME_CHANNEL_ID: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z
        .string()
        .regex(
          /^\d{17,20}$/,
          'HALL_OF_FAME_CHANNEL_ID must be a valid Discord snowflake ID (17-20 digits)',
        )
        .optional(),
    ),
    PORT: z.coerce.number().int().min(1).max(65535).default(10000),
    PUNISHMENT_PILOT_MODE: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(true),
    PUNISHMENT_PILOT_VOICE_CHANNEL_IDS: z.string().optional(),
    GOOGLE_DRIVE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_DRIVE_CLIENT_SECRET: z.string().min(1).optional(),
    GOOGLE_DRIVE_REFRESH_TOKEN: z.string().min(1).optional(),
    GOOGLE_DRIVE_ROOT_FOLDER_ID: z.string().min(1).optional(),
    ENABLE_MOODLE_CALENDAR_SYNC: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(false),
    MOODLE_CALENDAR_FEED_URL: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().url().optional(),
    ),
    MOODLE_CALENDAR_SYNC_INTERVAL_MINUTES: z.coerce.number().int().positive().default(60),
    AI_CONVERSATION_ENABLED: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(false),
    AI_PROVIDER: z
      .enum(['gemini', 'openai', 'groq', 'openrouter', 'custom'])
      .default('groq'),
    AI_API_KEY: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().min(1).optional(),
    ),
    AI_MODEL: z.string().default('openai/gpt-oss-20b'),
    AI_BASE_URL: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().url().default('https://api.groq.com/openai/v1'),
    ),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
    AI_USER_COOLDOWN_SECONDS: z.coerce.number().int().nonnegative().default(4),
    AI_MAX_CONTEXT_EXCHANGES: z.coerce.number().int().positive().max(50).default(15),
    AI_MAX_RESPONSE_TOKENS: z.coerce.number().int().positive().max(2000).default(1024),
    AI_DAILY_USER_LIMIT: z.coerce.number().int().positive().default(20),
    DISCORD_CLIENT_ID: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().min(1).optional(),
    ),
    DISCORD_CLIENT_SECRET: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().min(1).optional(),
    ),
    DISCORD_REDIRECT_URI: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().url().optional(),
    ),
    DASHBOARD_SESSION_SECRET: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().min(32, 'DASHBOARD_SESSION_SECRET must be at least 32 characters').optional(),
    ),
    LAVALINK_HOST: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().min(1).optional(),
    ),
    LAVALINK_PORT: z.coerce.number().int().min(1).max(65535).default(2333),
    LAVALINK_PASSWORD: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().min(1).optional(),
    ),
    LAVALINK_SECURE: z
      .preprocess((val) => String(val).toLowerCase() === 'true', z.boolean())
      .default(false),
    LAVALINK_FALLBACK_NODES: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().optional(),
    ),
    LAVALINK_AUTO_DISCOVER: z
      .preprocess(
        (val) => (val === undefined || val === '' ? true : String(val).toLowerCase() !== 'false'),
        z.boolean(),
      )
      .default(true),
    MUSIC_WORKER_TOKENS: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().optional(),
    ),
    MUSIC_WORKER_TOKEN: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().optional(),
    ),
    MUSIC_USE_PRIMARY_BOT: z
      .preprocess(
        (val) => (val === undefined || val === '' ? true : String(val).toLowerCase() !== 'false'),
        z.boolean(),
      )
      .default(true),
    MUSIC_WORKER_BANNERS: z.preprocess(
      (val) => (val === '' || val === undefined ? undefined : val),
      z.string().optional(),
    ),
  })
  .superRefine((data, ctx) => {
    const creds = [
      data.GOOGLE_DRIVE_CLIENT_ID,
      data.GOOGLE_DRIVE_CLIENT_SECRET,
      data.GOOGLE_DRIVE_REFRESH_TOKEN,
    ];
    const presentCount = creds.filter((c) => c !== undefined && c !== '').length;

    if (presentCount > 0 && presentCount < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Partial Google Drive environment configuration detected. GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET, and GOOGLE_DRIVE_REFRESH_TOKEN must all be provided together.',
        path: ['GOOGLE_DRIVE_CLIENT_ID'],
      });
    }
  });

export type Config = z.infer<typeof configSchema>;

/**
 * Validates and returns the configuration object safely.
 * Throws a clean, safe Error without leaking secret values if validation fails.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = configSchema.safeParse(env);

  if (!result.success) {
    const errorDetails = result.error.errors
      .map((issue) => {
        const field = issue.path.join('.');
        return `  - ${field}: ${issue.message}`;
      })
      .join('\n');

    throw new Error(
      `Invalid environment configuration. Please check your .env file:\n${errorDetails}`,
    );
  }

  return result.data;
}

/**
 * Retrieves the validated DATABASE_URL, throwing a clear error if it is missing.
 */
export function getDatabaseUrl(config: Config = loadConfig()): string {
  if (!config.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is not configured. Please set a valid PostgreSQL connection string in your .env file.',
    );
  }
  return config.DATABASE_URL;
}
