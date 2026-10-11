import { describe, it, expect } from 'vitest';
import { loadConfig, getDatabaseUrl } from '../src/config/index.js';

describe('Configuration Validation', () => {
  const validEnv = {
    DISCORD_BOT_TOKEN: 'valid.discord.bot.token.example.value',
    DISCORD_APPLICATION_ID: '123456789012345678',
    DISCORD_DEVELOPMENT_GUILD_ID: '987654321098765432',
    DATABASE_URL: 'postgresql://postgres:secretpassword@db.example.supabase.co:5432/postgres',
    NODE_ENV: 'test',
    LOG_LEVEL: 'debug',
  };

  it('successfully validates a complete and valid environment configuration including DATABASE_URL', () => {
    const config = loadConfig(validEnv as unknown as NodeJS.ProcessEnv);
    expect(config.DISCORD_BOT_TOKEN).toBe(validEnv.DISCORD_BOT_TOKEN);
    expect(config.DISCORD_APPLICATION_ID).toBe(validEnv.DISCORD_APPLICATION_ID);
    expect(config.DISCORD_DEVELOPMENT_GUILD_ID).toBe(validEnv.DISCORD_DEVELOPMENT_GUILD_ID);
    expect(config.DATABASE_URL).toBe(validEnv.DATABASE_URL);
    expect(config.NODE_ENV).toBe('test');
    expect(config.LOG_LEVEL).toBe('debug');
  });

  it('applies default values for NODE_ENV and LOG_LEVEL if omitted', () => {
    const minimalEnv = {
      DISCORD_BOT_TOKEN: 'sample_token',
      DISCORD_APPLICATION_ID: '123456789012345678',
      DISCORD_DEVELOPMENT_GUILD_ID: '987654321098765432',
    };
    const config = loadConfig(minimalEnv as unknown as NodeJS.ProcessEnv);
    expect(config.NODE_ENV).toBe('development');
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.DATABASE_URL).toBeUndefined();
  });

  it('accepts both postgresql:// and postgres:// protocols for DATABASE_URL', () => {
    const postgresProtoEnv = {
      ...validEnv,
      DATABASE_URL: 'postgres://user:pass@localhost:5432/testdb',
    };
    const config = loadConfig(postgresProtoEnv as unknown as NodeJS.ProcessEnv);
    expect(config.DATABASE_URL).toBe('postgres://user:pass@localhost:5432/testdb');
  });

  it('rejects invalid or non-postgres DATABASE_URL formats', () => {
    const invalidUrlEnv = {
      ...validEnv,
      DATABASE_URL: 'mysql://user:pass@localhost:3306/testdb',
    };
    expect(() => loadConfig(invalidUrlEnv as unknown as NodeJS.ProcessEnv)).toThrowError(
      /DATABASE_URL must be a valid PostgreSQL connection URL/,
    );
  });

  it('coerces empty string DATABASE_URL to undefined so bot can start without DB configured', () => {
    const emptyDbEnv = {
      ...validEnv,
      DATABASE_URL: '',
    };
    const config = loadConfig(emptyDbEnv as unknown as NodeJS.ProcessEnv);
    expect(config.DATABASE_URL).toBeUndefined();
  });

  it('getDatabaseUrl helper throws a clear, safe error if DATABASE_URL is missing', () => {
    const envWithoutDb = {
      DISCORD_BOT_TOKEN: 'sample_token',
      DISCORD_APPLICATION_ID: '123456789012345678',
      DISCORD_DEVELOPMENT_GUILD_ID: '987654321098765432',
    };
    const config = loadConfig(envWithoutDb as unknown as NodeJS.ProcessEnv);
    expect(() => getDatabaseUrl(config)).toThrowError(/DATABASE_URL is not configured/);
  });

  it('fails with a clear error message when DISCORD_BOT_TOKEN is missing', () => {
    const invalidEnv = {
      ...validEnv,
      DISCORD_BOT_TOKEN: undefined,
    };
    expect(() => loadConfig(invalidEnv as unknown as NodeJS.ProcessEnv)).toThrowError(
      /DISCORD_BOT_TOKEN is required/,
    );
  });

  it('fails when snowflake IDs have invalid formats (e.g. non-numeric or wrong length)', () => {
    const invalidEnv = {
      ...validEnv,
      DISCORD_APPLICATION_ID: 'not-a-snowflake',
    };
    expect(() => loadConfig(invalidEnv as unknown as NodeJS.ProcessEnv)).toThrowError(
      /DISCORD_APPLICATION_ID must be a valid Discord snowflake ID/,
    );
  });

  it('fails when DISCORD_DEVELOPMENT_GUILD_ID is missing', () => {
    const invalidEnv = {
      ...validEnv,
      DISCORD_DEVELOPMENT_GUILD_ID: undefined,
    };
    expect(() => loadConfig(invalidEnv as unknown as NodeJS.ProcessEnv)).toThrowError(
      /DISCORD_DEVELOPMENT_GUILD_ID is required/,
    );
  });

  it('never leaks secret token or db password values in validation error output', () => {
    const secretValue = 'super_secret_discord_bot_token_value_xyz123';
    const secretDbPassword = 'mySuperSecretPassword123!';
    const invalidEnv = {
      DISCORD_BOT_TOKEN: secretValue,
      DISCORD_APPLICATION_ID: 'invalid', // will trigger error
      DISCORD_DEVELOPMENT_GUILD_ID: '123456789012345678',
      DATABASE_URL: `postgresql://user:${secretDbPassword}@localhost:5432/db`,
    };
    try {
      loadConfig(invalidEnv as unknown as NodeJS.ProcessEnv);
      expect.unreachable('Should have thrown an error');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(secretValue);
      expect(message).not.toContain(secretDbPassword);
    }
  });
});
