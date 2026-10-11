import dotenv from 'dotenv';
import { z } from 'zod';

// Load environment variables from .env file
dotenv.config();

export const configSchema = z.object({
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
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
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
