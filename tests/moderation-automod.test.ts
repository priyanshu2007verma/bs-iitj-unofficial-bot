import { describe, it, expect, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import {
  clearAutoModSpamTracker,
  createDefaultAutoModConfig,
  evaluateJoinGateMember,
  evaluateMessageAgainstAutoMod,
  ModerationRepository,
  parseDurationMs,
  resolveReasonAlias,
} from '../src/moderation/index.js';
import { modDefinition } from '../src/commands/mod.js';

const GUILD_ID = '1538571109430075432';
const CHANNEL_ID = '100000000000000001';
const USER_ID = '200000000000000001';
const MOD_ID = '900000000000000001';

describe('Sapphire Moderation, Auto-Mod & Join Gate (src/moderation)', () => {
  beforeEach(() => {
    clearAutoModSpamTracker();
  });

  describe('1. Reason Aliases, Duration Parsing & Case Numbering', () => {
    it('expands configured reason aliases case-insensitively', () => {
      const aliases = {
        spam: 'Spamming or flooding chat',
        ads: 'Unsolicited invite or self-promotion',
      };
      expect(resolveReasonAlias('SPAM', aliases)).toBe('Spamming or flooding chat');
      expect(resolveReasonAlias('ads', aliases)).toBe('Unsolicited invite or self-promotion');
      expect(resolveReasonAlias('Custom reason', aliases)).toBe('Custom reason');
    });

    it('parses valid timeout durations and rejects invalid ones', () => {
      expect(parseDurationMs('10m')).toBe(600_000);
      expect(parseDurationMs('2h')).toBe(7_200_000);
      expect(parseDurationMs('1d')).toBe(86_400_000);
      expect(() => parseDurationMs('99d')).toThrow();
      expect(() => parseDurationMs('abc')).toThrow();
    });

    it('increments per-guild case_number atomically with advisory lock', async () => {
      const queries: string[] = [];
      const mockClient = {
        query: vi.fn(async (sql: string) => {
          queries.push(sql);
          if (sql.includes('MAX(case_number)')) {
            return { rows: [{ next_num: 42 }] };
          }
          if (sql.includes('INSERT INTO moderation_cases')) {
            return {
              rows: [
                {
                  id: '101',
                  guild_id: GUILD_ID,
                  case_number: 42,
                  user_id: USER_ID,
                  moderator_id: MOD_ID,
                  action: 'WARN',
                  reason: 'Spamming or flooding chat',
                  active: true,
                  metadata: {},
                  created_at: new Date(),
                },
              ],
            };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      } as unknown as pg.PoolClient;

      const mockPool = {
        query: vi.fn().mockResolvedValue({ rows: [] }),
        connect: vi.fn().mockResolvedValue(mockClient),
      } as unknown as pg.Pool;

      const repo = new ModerationRepository(mockPool);
      const created = await repo.createCase({
        guildId: GUILD_ID,
        userId: USER_ID,
        moderatorId: MOD_ID,
        action: 'WARN',
        reason: 'Spamming or flooding chat',
      });

      expect(created.caseNumber).toBe(42);
      expect(queries.some((q) => q.includes('pg_advisory_xact_lock'))).toBe(true);
    });
  });

  describe('2. Auto-Mod Rule Engine', () => {
    it('detects Discord invite links and respects staff exemptions', () => {
      const cfg = createDefaultAutoModConfig(GUILD_ID);
      cfg.rules.antiInvite.enabled = true;

      const hit = evaluateMessageAgainstAutoMod({
        config: cfg,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        content: 'Join my server https://discord.gg/fake123',
        mentionCount: 0,
        memberRoleIds: [],
        isStaff: false,
      });
      expect(hit.triggered).toBe(true);
      expect(hit.ruleKey).toBe('antiInvite');

      const staffBypass = evaluateMessageAgainstAutoMod({
        config: cfg,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: MOD_ID,
        content: 'https://discord.gg/fake123',
        mentionCount: 0,
        memberRoleIds: [],
        isStaff: true,
      });
      expect(staffBypass.triggered).toBe(false);
    });

    it('blocks disallowed links while permitting allowedDomains', () => {
      const cfg = createDefaultAutoModConfig(GUILD_ID);
      cfg.rules.antiLink.enabled = true;
      cfg.rules.antiLink.allowedDomains = ['iitj.ac.in'];

      const allowed = evaluateMessageAgainstAutoMod({
        config: cfg,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        content: 'Check https://moodle.iitj.ac.in/course',
        mentionCount: 0,
        memberRoleIds: [],
        isStaff: false,
      });
      expect(allowed.triggered).toBe(false);

      const blocked = evaluateMessageAgainstAutoMod({
        config: cfg,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        content: 'Click https://evil-phishing.example.com/login',
        mentionCount: 0,
        memberRoleIds: [],
        isStaff: false,
      });
      expect(blocked.triggered).toBe(true);
      expect(blocked.ruleKey).toBe('antiLink');
    });

    it('detects spam flood, mass mentions, bad words, and excess caps', () => {
      const cfg = createDefaultAutoModConfig(GUILD_ID);
      cfg.rules.antiSpam.enabled = true;
      cfg.rules.antiSpam.threshold = 3;

      for (let i = 0; i < 2; i++) {
        expect(
          evaluateMessageAgainstAutoMod({
            config: cfg,
            guildId: GUILD_ID,
            channelId: CHANNEL_ID,
            userId: USER_ID,
            content: `msg ${i}`,
            mentionCount: 0,
            memberRoleIds: [],
            isStaff: false,
            nowMs: 1000 + i * 500,
          }).triggered,
        ).toBe(false);
      }

      const spamHit = evaluateMessageAgainstAutoMod({
        config: cfg,
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        content: 'msg 3',
        mentionCount: 0,
        memberRoleIds: [],
        isStaff: false,
        nowMs: 2500,
      });
      expect(spamHit.triggered).toBe(true);
      expect(spamHit.ruleKey).toBe('antiSpam');

      // Mass Mention
      cfg.rules.antiSpam.enabled = false;
      cfg.rules.antiMassMention.enabled = true;
      cfg.rules.antiMassMention.threshold = 4;
      expect(
        evaluateMessageAgainstAutoMod({
          config: cfg,
          guildId: GUILD_ID,
          channelId: CHANNEL_ID,
          userId: USER_ID,
          content: 'pinging everyone',
          mentionCount: 5,
          memberRoleIds: [],
          isStaff: false,
        }).ruleKey,
      ).toBe('antiMassMention');

      // Bad Words
      cfg.rules.antiMassMention.enabled = false;
      cfg.rules.badWords.enabled = true;
      cfg.rules.badWords.wordList = ['scamcoin'];
      expect(
        evaluateMessageAgainstAutoMod({
          config: cfg,
          guildId: GUILD_ID,
          channelId: CHANNEL_ID,
          userId: USER_ID,
          content: 'Buy SCAMCOIN today!',
          mentionCount: 0,
          memberRoleIds: [],
          isStaff: false,
        }).ruleKey,
      ).toBe('badWords');

      // Caps Filter
      cfg.rules.badWords.enabled = false;
      cfg.rules.capsFilter.enabled = true;
      cfg.rules.capsFilter.threshold = 70;
      expect(
        evaluateMessageAgainstAutoMod({
          config: cfg,
          guildId: GUILD_ID,
          channelId: CHANNEL_ID,
          userId: USER_ID,
          content: 'WHY IS NOBODY ANSWERING ME RIGHT NOW',
          mentionCount: 0,
          memberRoleIds: [],
          isStaff: false,
        }).ruleKey,
      ).toBe('capsFilter');
    });
  });

  describe('3. Join Gate & /mod Command Schema', () => {
    it('blocks accounts younger than minAccountAgeDays or with default avatars', () => {
      const now = 1_700_000_000_000;
      const twoDaysMs = 2 * 86_400_000;

      const tooYoung = evaluateJoinGateMember({
        joinGate: {
          enabled: true,
          minAccountAgeDays: 7,
          blockDefaultAvatar: false,
          autoRoleIds: [],
          action: 'kick',
        },
        accountCreatedAtMs: now - twoDaysMs,
        hasDefaultAvatar: false,
        nowMs: now,
      });
      expect(tooYoung.blocked).toBe(true);

      const defaultAvatar = evaluateJoinGateMember({
        joinGate: {
          enabled: true,
          minAccountAgeDays: 0,
          blockDefaultAvatar: true,
          autoRoleIds: [],
          action: 'kick',
        },
        accountCreatedAtMs: now - 30 * 86_400_000,
        hasDefaultAvatar: true,
        nowMs: now,
      });
      expect(defaultAvatar.blocked).toBe(true);
    });

    it('defines /mod with all 8 moderation subcommands', () => {
      const json = modDefinition.toJSON();
      expect(json.name).toBe('mod');
      expect(json.options?.map((o) => o.name)).toEqual([
        'warn',
        'timeout',
        'kick',
        'ban',
        'unban',
        'cases',
        'pardon',
        'purge',
      ]);
    });
  });
});
