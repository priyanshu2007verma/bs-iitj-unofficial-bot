import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config/index.js';

describe('Configuration Validation', () => {
  const validEnv = {
    DISCORD_BOT_TOKEN: 'valid.discord.bot.token.example.value',
    DISCORD_APPLICATION_ID: '123456789012345678',
    DISCORD_DEVELOPMENT_GUILD_ID: '987654321098765432',
    NODE_ENV: 'test',
    LOG_LEVEL: 'debug',
  };

  it('successfully validates a complete and valid environment configuration', () => {
    const config = loadConfig(validEnv as unknown as NodeJS.ProcessEnv);
    expect(config.DISCORD_BOT_TOKEN).toBe(validEnv.DISCORD_BOT_TOKEN);
    expect(config.DISCORD_APPLICATION_ID).toBe(validEnv.DISCORD_APPLICATION_ID);
    expect(config.DISCORD_DEVELOPMENT_GUILD_ID).toBe(validEnv.DISCORD_DEVELOPMENT_GUILD_ID);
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

  it('never leaks secret token values in validation error output', () => {
    const secretValue = 'super_secret_discord_bot_token_value_xyz123';
    const invalidEnv = {
      DISCORD_BOT_TOKEN: secretValue,
      DISCORD_APPLICATION_ID: 'invalid', // will trigger error
      DISCORD_DEVELOPMENT_GUILD_ID: '123456789012345678',
    };
    try {
      loadConfig(invalidEnv as unknown as NodeJS.ProcessEnv);
      expect.unreachable('Should have thrown an error');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(secretValue);
    }
  });
});
