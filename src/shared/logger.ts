import pino from 'pino';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

let currentLogLevel: LogLevel = 'info';

export function setLogLevel(level: LogLevel): void {
  currentLogLevel = level;
  pinoLogger.level = level;
}

/**
 * Redacts any potential secrets like Discord tokens, PostgreSQL passwords, or sensitive keywords.
 */
export function sanitize(value: unknown): unknown {
  if (typeof value === 'string') {
    // Redact discord bot tokens
    let sanitized = value.replace(
      /[MN][A-Za-z\d]{23,26}\.[A-Za-z\d-_]{6}\.[A-Za-z\d-_]{27,38}/g,
      '[REDACTED_TOKEN]',
    );

    // Redact postgres connection strings containing passwords
    sanitized = sanitized.replace(
      /postgres(?:ql)?:\/\/([^:]+):([^@]+)@/g,
      'postgresql://$1:[REDACTED]@',
    );

    // Redact generic password patterns
    sanitized = sanitized.replace(/password(?:=|:\s*)[^\s;&]+/gi, 'password=[REDACTED]');

    return sanitized;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitize(value.message),
      stack: sanitize(value.stack),
    };
  }

  if (Array.isArray(value)) {
    return value.map(sanitize);
  }

  if (value !== null && typeof value === 'object') {
    const sanitizedObj: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (/token|secret|password|auth|database_url|cookie|session/i.test(key)) {
        sanitizedObj[key] = '[REDACTED]';
      } else {
        sanitizedObj[key] = sanitize(val);
      }
    }
    return sanitizedObj;
  }

  return value;
}

/**
 * Underlying Pino structured logger with configured redaction paths.
 */
export const pinoLogger = pino({
  level: currentLogLevel,
  redact: {
    paths: [
      'token',
      'password',
      'secret',
      'DATABASE_URL',
      'databaseUrl',
      'bot_token',
      'api_secret',
      'DISCORD_CLIENT_SECRET',
      'DASHBOARD_SESSION_SECRET',
      'cookie',
      '*.token',
      '*.password',
      '*.secret',
      '*.cookie',
    ],
    censor: '[REDACTED]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVEL_PRIORITY[level] >= LOG_LEVEL_PRIORITY[currentLogLevel];
}

function formatLog(level: LogLevel, message: string, meta?: Record<string, unknown>): string {
  const timestamp = new Date().toISOString();
  const sanitizedMessage = String(sanitize(message));
  const base = `[${timestamp}] [${level.toUpperCase()}] ${sanitizedMessage}`;
  if (meta && Object.keys(meta).length > 0) {
    const sanitizedMeta = sanitize(meta);
    return `${base} ${JSON.stringify(sanitizedMeta)}`;
  }
  return base;
}

export const logger = {
  debug(message: string, meta?: Record<string, unknown>): void {
    if (shouldLog('debug')) {
      console.debug(formatLog('debug', message, meta));
    }
  },

  info(message: string, meta?: Record<string, unknown>): void {
    if (shouldLog('info')) {
      console.info(formatLog('info', message, meta));
    }
  },

  warn(message: string, meta?: Record<string, unknown>): void {
    if (shouldLog('warn')) {
      console.warn(formatLog('warn', message, meta));
    }
  },

  error(message: string, errorOrMeta?: unknown): void {
    if (shouldLog('error')) {
      let meta: Record<string, unknown> | undefined;
      if (errorOrMeta instanceof Error) {
        meta = { error: sanitize(errorOrMeta) };
      } else if (typeof errorOrMeta === 'object' && errorOrMeta !== null) {
        meta = errorOrMeta as Record<string, unknown>;
      }
      console.error(formatLog('error', message, meta));
    }
  },
};
