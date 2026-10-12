import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runStartupGuildDiagnostics } from '../src/events/ready.js';
import type { GuildConfigRepository } from '../src/database/repositories/guild-config.repository.js';
import { logger } from '../src/shared/logger.js';

describe('Startup Guild Configuration Diagnostics', () => {
  let mockGuildConfigRepo: {
    getGuildConfig: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGuildConfigRepo = {
      getGuildConfig: vi.fn(),
    };
  });

  it('logs complete and healthy channel configuration when all channels are present', async () => {
    mockGuildConfigRepo.getGuildConfig.mockResolvedValue({
      guildId: '1538571109430075432',
      classesChannelId: '1538622874586321037',
      testsChannelId: '1538622874586321037',
      announcementsChannelId: '1538622874586321037',
      resourcesChannelId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const infoSpy = vi.spyOn(logger, 'info');
    const warnSpy = vi.spyOn(logger, 'warn');

    await runStartupGuildDiagnostics(
      mockGuildConfigRepo as unknown as GuildConfigRepository,
      '1538571109430075432',
    );

    expect(mockGuildConfigRepo.getGuildConfig).toHaveBeenCalledWith('1538571109430075432');
    expect(infoSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Startup guild channel configuration diagnostic for guild 1538571109430075432:',
      ),
      expect.objectContaining({
        guildId: '1538571109430075432',
        classesChannel: '1538622874586321037',
        testsChannel: '1538622874586321037',
        announcementsChannel: '1538622874586321037',
        classesChannelConfigured: true,
        testsChannelConfigured: true,
        announcementsChannelConfigured: true,
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('warns when guild configuration row does not exist in guild_config', async () => {
    mockGuildConfigRepo.getGuildConfig.mockResolvedValue(null);

    const warnSpy = vi.spyOn(logger, 'warn');

    await runStartupGuildDiagnostics(
      mockGuildConfigRepo as unknown as GuildConfigRepository,
      '1538571109430075432',
    );

    expect(mockGuildConfigRepo.getGuildConfig).toHaveBeenCalledWith('1538571109430075432');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Guild configuration does not exist in guild_config for guild 1538571109430075432',
      ),
      { guildId: '1538571109430075432' },
    );
  });

  it('logs individual missing channels accurately when partially configured', async () => {
    mockGuildConfigRepo.getGuildConfig.mockResolvedValue({
      guildId: '1538571109430075432',
      classesChannelId: '1538622874586321037',
      testsChannelId: null,
      announcementsChannelId: null,
      resourcesChannelId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const infoSpy = vi.spyOn(logger, 'info');

    await runStartupGuildDiagnostics(
      mockGuildConfigRepo as unknown as GuildConfigRepository,
      '1538571109430075432',
    );

    expect(infoSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Startup guild channel configuration diagnostic for guild 1538571109430075432:',
      ),
      expect.objectContaining({
        classesChannel: '1538622874586321037',
        testsChannel: 'MISSING',
        announcementsChannel: 'MISSING',
        classesChannelConfigured: true,
        testsChannelConfigured: false,
        announcementsChannelConfigured: false,
      }),
    );
  });

  it('handles database repository lookup failure cleanly without throwing or crashing', async () => {
    const dbError = new Error('Database connection refused');
    mockGuildConfigRepo.getGuildConfig.mockRejectedValue(dbError);

    const errorSpy = vi.spyOn(logger, 'error');

    await expect(
      runStartupGuildDiagnostics(
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        '1538571109430075432',
      ),
    ).resolves.not.toThrow();

    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to query guild configuration during startup diagnostics',
      expect.objectContaining({
        guildId: '1538571109430075432',
        err: 'Database connection refused',
      }),
    );
  });

  it('safely skips diagnostics if no guildId is provided', async () => {
    const infoSpy = vi.spyOn(logger, 'info');

    await runStartupGuildDiagnostics(
      mockGuildConfigRepo as unknown as GuildConfigRepository,
      undefined,
    );

    expect(mockGuildConfigRepo.getGuildConfig).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      'No development guild configured for startup diagnostics.',
    );
  });
});
