import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Collection } from 'discord.js';
import {
  assertModerationHierarchy,
  DEFAULT_ESCALATION_RULES,
  filterPurgeMessages,
  findMatchingEscalation,
  ModerationRepository,
  ModerationService,
} from '../src/moderation/index.js';

describe('Sapphire-Grade Moderation Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces role hierarchy and Management/Founder protections', () => {
    const guildOwnerId = '100000000000000001';
    const mgmtRole = '800000000000000001';
    const founderRole = '900000000000000001';

    expect(() =>
      assertModerationHierarchy({
        guildOwnerId,
        moderator: { id: '200', roles: { highest: { position: 10 } } },
        target: { id: '200', roles: { highest: { position: 5 } } },
      }),
    ).toThrow(/yourself/i);

    expect(() =>
      assertModerationHierarchy({
        guildOwnerId,
        moderator: { id: '200', roles: { highest: { position: 10 } } },
        target: { id: guildOwnerId, roles: { highest: { position: 5 } } },
      }),
    ).toThrow(/server owner/i);

    expect(() =>
      assertModerationHierarchy({
        guildOwnerId,
        moderator: { id: '200', roles: { highest: { position: 20 }, cache: new Collection() } },
        target: {
          id: '300',
          roles: { highest: { position: 10 }, cache: new Collection([[mgmtRole, true]]) },
        },
        managementRoleId: mgmtRole,
        founderRoleId: founderRole,
      }),
    ).toThrow(/Management or Founder/i);

    expect(() =>
      assertModerationHierarchy({
        guildOwnerId,
        moderator: { id: '200', roles: { highest: { position: 5 } } },
        target: { id: '300', roles: { highest: { position: 10 } } },
      }),
    ).toThrow(/equal or higher role/i);

    expect(() =>
      assertModerationHierarchy({
        guildOwnerId,
        moderator: { id: '200', roles: { highest: { position: 20 } } },
        target: { id: '300', roles: { highest: { position: 10 } } },
        botMember: { id: '999', roles: { highest: { position: 8 } } },
      }),
    ).toThrow(/My highest role/i);
  });

  it('filters purge messages by user, botsOnly, linksOnly, contains, and 14-day limit', () => {
    const now = 1_700_000_000_000;
    const oldTs = now - 15 * 86_400_000;
    const recentTs = now - 60_000;

    const msgs = [
      { createdTimestamp: oldTs, author: { id: 'u1', bot: false }, content: 'old https://a.com', embeds: [] },
      { createdTimestamp: recentTs, author: { id: 'u1', bot: false }, content: 'hello https://a.com', embeds: [] },
      { createdTimestamp: recentTs, author: { id: 'b1', bot: true }, content: 'bot alert', embeds: [] },
      { createdTimestamp: recentTs, author: { id: 'u2', bot: false }, content: 'spam word here', embeds: [] },
    ] as never[];

    expect(filterPurgeMessages(msgs, { botsOnly: true, nowMs: now })).toHaveLength(1);
    expect(filterPurgeMessages(msgs, { linksOnly: true, nowMs: now })).toHaveLength(1);
    expect(filterPurgeMessages(msgs, { contains: 'SPAM', nowMs: now })).toHaveLength(1);
    expect(filterPurgeMessages(msgs, { userId: 'u1', nowMs: now })).toHaveLength(1);
  });

  it('updates case reason in DB and edits existing mod-log message in-place', async () => {
    const editMock = vi.fn().mockResolvedValue(undefined);
    const updatedCase = {
      id: '1',
      guildId: '100',
      caseNumber: 12,
      userId: '200',
      moderatorId: '300',
      action: 'WARN' as const,
      reason: 'Updated reason',
      active: true,
      logChannelId: '500',
      logMessageId: '600',
      metadata: {},
      createdAt: new Date(),
    };

    const fakeRepo = {
      getAutoModConfig: vi.fn().mockResolvedValue({ reasonAliases: {} }),
      updateCaseReason: vi.fn().mockResolvedValue(updatedCase),
    } as unknown as ModerationRepository;

    const service = new ModerationService(fakeRepo);
    const guild = {
      id: '100',
      channels: {
        fetch: vi.fn().mockResolvedValue({
          messages: { fetch: vi.fn().mockResolvedValue({ edit: editMock }) },
        }),
      },
    } as never;

    const res = await service.updateCaseReasonAndLog(guild, 12, 'Updated reason');
    expect(res?.reason).toBe('Updated reason');
    expect(editMock).toHaveBeenCalledTimes(1);
  });

  it('triggers automatic escalation when active warnings hit configured threshold', async () => {
    expect(findMatchingEscalation(3, DEFAULT_ESCALATION_RULES)?.action).toBe('TIMEOUT');
    expect(findMatchingEscalation(10, DEFAULT_ESCALATION_RULES)?.action).toBe('KICK');
    expect(findMatchingEscalation(2, DEFAULT_ESCALATION_RULES)).toBeNull();

    const timeoutMock = vi.fn().mockResolvedValue(undefined);
    const fakeRepo = {
      getAutoModConfig: vi.fn().mockResolvedValue({
        modLogChannelId: null,
        dmOnPunish: false,
        reasonAliases: {},
        escalationRules: [{ threshold: 3, action: 'TIMEOUT', duration: '1h' }],
      }),
      createCase: vi
        .fn()
        .mockResolvedValueOnce({
          id: '1',
          guildId: '100',
          caseNumber: 1,
          userId: '200',
          moderatorId: '300',
          action: 'WARN',
          reason: 'Strike 3',
          active: true,
          metadata: {},
          createdAt: new Date(),
        })
        .mockResolvedValueOnce({
          id: '2',
          guildId: '100',
          caseNumber: 2,
          userId: '200',
          moderatorId: '999',
          action: 'TIMEOUT',
          reason: 'Auto-escalation (3 active warnings)',
          active: true,
          metadata: {},
          createdAt: new Date(),
        }),
      countActiveWarnings: vi.fn().mockResolvedValue(3),
    } as unknown as ModerationRepository;

    const service = new ModerationService(fakeRepo);
    const result = await service.warn({
      guild: { id: '100', name: 'Test Guild', members: { cache: new Collection() } } as never,
      client: { user: { id: '999' } } as never,
      targetUserId: '200',
      moderatorId: '300',
      rawReason: 'Strike 3',
      member: { id: '200', timeout: timeoutMock } as never,
    });

    expect(timeoutMock).toHaveBeenCalledWith(3_600_000, 'Auto-escalation (3 active warnings)');
    expect(result.escalationCase?.action).toBe('TIMEOUT');
  });

  it('expires due tempbans and temproles in processDueTempPunishments', async () => {
    const unbanMock = vi.fn().mockResolvedValue(undefined);
    const removeRoleMock = vi.fn().mockResolvedValue(undefined);
    const markCompleted = vi.fn().mockResolvedValue(undefined);

    const fakeRepo = {
      getDueTempPunishments: vi.fn().mockResolvedValue([
        { id: '1', guildId: '100', userId: 'u1', type: 'TEMPBAN', roleId: null },
        { id: '2', guildId: '100', userId: 'u2', type: 'TEMPROLE', roleId: 'r1' },
      ]),
      markTempPunishmentCompleted: markCompleted,
    } as unknown as ModerationRepository;

    const service = new ModerationService(fakeRepo);
    const client = {
      guilds: {
        cache: new Collection([
          [
            '100',
            {
              members: {
                unban: unbanMock,
                cache: new Collection([['u2', { roles: { remove: removeRoleMock } }]]),
              },
            },
          ],
        ]),
      },
    } as never;

    const count = await service.processDueTempPunishments(client);
    expect(count).toBe(2);
    expect(unbanMock).toHaveBeenCalledWith('u1', 'Tempban expired');
    expect(removeRoleMock).toHaveBeenCalledWith('r1', 'Temprole expired');
    expect(markCompleted).toHaveBeenCalledTimes(2);
  });
});
