import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { logger, setLogLevel } from '../src/shared/logger.js';

describe('Structured Logger', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setLogLevel('info');
  });

  it('redacts tokens matching discord bot token format in messages', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sensitiveToken = 'MTIzNDU2Nzg5MDEyMzQ1Njc4.Ga12Bc.abcdefghijklmnopqrstuvwxyz123456';

    logger.error(`Connection failed with token ${sensitiveToken}`);

    expect(errorSpy).toHaveBeenCalled();
    const loggedMessage = errorSpy.mock.calls[0]?.[0];
    expect(loggedMessage).toContain('[REDACTED_TOKEN]');
    expect(loggedMessage).not.toContain(sensitiveToken);
  });

  it('redacts sensitive keys in metadata objects', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    logger.info('Processing auth info', {
      bot_token: 'secret-token-val',
      api_secret: 'api-secret-key',
      safeField: 'safeValue',
    });

    expect(infoSpy).toHaveBeenCalled();
    const loggedMessage = infoSpy.mock.calls[0]?.[0];
    expect(loggedMessage).toContain('"bot_token":"[REDACTED]"');
    expect(loggedMessage).toContain('"api_secret":"[REDACTED]"');
    expect(loggedMessage).toContain('"safeField":"safeValue"');
    expect(loggedMessage).not.toContain('secret-token-val');
  });

  it('filters out debug logs when log level is info', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    setLogLevel('info');

    logger.debug('This is a debug message');
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('outputs debug logs when log level is debug', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    setLogLevel('debug');

    logger.debug('This is a debug message');
    expect(debugSpy).toHaveBeenCalled();
  });
});
