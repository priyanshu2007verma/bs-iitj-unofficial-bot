import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PermissionFlagsBits, type Guild, type GuildMember, type Role } from 'discord.js';
import {
  applySelfRoleAction,
  assertSafeSelfRole,
  DANGEROUS_ROLE_PERMISSIONS,
  normalizeEmojiIdentifier,
  ReactionRoleService,
  type ReactionRolePanel,
} from '../src/reaction-roles/index.js';

function makeRole(overrides: {
  id?: string;
  name?: string;
  position?: number;
  managed?: boolean;
  permissions?: bigint[];
}): Role {
  const perms = new Set(overrides.permissions ?? []);
  return {
    id: overrides.id ?? '111111111111111111',
    name: overrides.name ?? 'Student',
    position: overrides.position ?? 5,
    managed: overrides.managed ?? false,
    permissions: {
      has: (flag: bigint) => perms.has(flag),
    },
  } as unknown as Role;
}

function makeBotMember(highestPos = 10): GuildMember {
  return {
    id: '999999999999999999',
    roles: {
      highest: { position: highestPos },
    },
  } as unknown as GuildMember;
}

function makeMemberWithRoles(initialRoleIds: string[]) {
  const held = new Set<string>(initialRoleIds);
  const add = vi.fn(async (id: string) => {
    held.add(id);
  });
  const remove = vi.fn(async (id: string) => {
    held.delete(id);
  });

  const member = {
    id: '222222222222222222',
    roles: {
      cache: {
        has: (id: string) => held.has(id),
      },
      add,
      remove,
    },
  } as unknown as GuildMember;

  return { member, held, add, remove };
}

function makeGuild(roles: Role[], botHighestPos = 10): Guild {
  const roleMap = new Map(roles.map((r) => [r.id, r]));
  const botMember = makeBotMember(botHighestPos);
  return {
    id: '333333333333333333',
    members: {
      me: botMember,
      fetchMe: vi.fn().mockResolvedValue(botMember),
      cache: new Map(),
      fetch: vi.fn(),
    },
    roles: {
      cache: {
        get: (id: string) => roleMap.get(id),
      },
      fetch: vi.fn(async (id: string) => roleMap.get(id) ?? null),
    },
  } as unknown as Guild;
}

describe('Unified Reaction & Self-Role System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('normalizeEmojiIdentifier', () => {
    it('normalizes unicode and custom Discord emojis consistently', () => {
      expect(normalizeEmojiIdentifier('🎓')).toBe('🎓');
      expect(normalizeEmojiIdentifier('<:verified:123456789012345678>')).toBe(
        '123456789012345678',
      );
      expect(normalizeEmojiIdentifier('<a:party:987654321098765432>')).toBe(
        '987654321098765432',
      );
    });
  });

  describe('assertSafeSelfRole hierarchy & dangerous permission guards', () => {
    it('allows a normal role positioned below the bot', () => {
      const role = makeRole({ position: 5 });
      expect(() => assertSafeSelfRole(role, makeBotMember(10))).not.toThrow();
    });

    it('blocks managed integration roles', () => {
      const role = makeRole({ managed: true, position: 2 });
      expect(() => assertSafeSelfRole(role, makeBotMember(10))).toThrow(/managed/i);
    });

    it('blocks roles at or above bot highest role', () => {
      const equal = makeRole({ position: 10 });
      const above = makeRole({ position: 15 });
      expect(() => assertSafeSelfRole(equal, makeBotMember(10))).toThrow(/hierarchy/i);
      expect(() => assertSafeSelfRole(above, makeBotMember(10))).toThrow(/hierarchy/i);
    });

    it.each(DANGEROUS_ROLE_PERMISSIONS.map((p) => [p.label, p.flag]))(
      'blocks roles holding dangerous permission %s',
      (_label, flag) => {
        const role = makeRole({ position: 3, permissions: [flag] });
        expect(() => assertSafeSelfRole(role, makeBotMember(10))).toThrow(/dangerous permission/i);
      },
    );
  });

  describe('applySelfRoleAction modes (toggle, unique, verify)', () => {
    const r1 = makeRole({ id: '101', name: 'Year 1', position: 2 });
    const r2 = makeRole({ id: '102', name: 'Year 2', position: 3 });

    it('toggles role on and off in toggle mode', async () => {
      const guild = makeGuild([r1, r2]);
      const { member, held } = makeMemberWithRoles([]);

      const first = await applySelfRoleAction({
        guild,
        member,
        roleId: '101',
        mode: 'toggle',
        action: 'toggle',
        siblingRoleIds: ['101', '102'],
      });
      expect(first.added).toEqual(['101']);
      expect(held.has('101')).toBe(true);

      const second = await applySelfRoleAction({
        guild,
        member,
        roleId: '101',
        mode: 'toggle',
        action: 'toggle',
        siblingRoleIds: ['101', '102'],
      });
      expect(second.removed).toEqual(['101']);
      expect(held.has('101')).toBe(false);
    });

    it('removes sibling roles in unique mode when assigning a new role', async () => {
      const guild = makeGuild([r1, r2]);
      const { member, held } = makeMemberWithRoles(['101']);

      const result = await applySelfRoleAction({
        guild,
        member,
        roleId: '102',
        mode: 'unique',
        action: 'add',
        siblingRoleIds: ['101', '102'],
      });
      expect(result.added).toEqual(['102']);
      expect(result.removed).toEqual(['101']);
      expect(held.has('101')).toBe(false);
      expect(held.has('102')).toBe(true);
    });

    it('grants one-way only in verify mode and refuses removal', async () => {
      const guild = makeGuild([r1]);
      const { member, held } = makeMemberWithRoles([]);

      const granted = await applySelfRoleAction({
        guild,
        member,
        roleId: '101',
        mode: 'verify',
        action: 'add',
        siblingRoleIds: ['101'],
      });
      expect(granted.added).toEqual(['101']);
      expect(held.has('101')).toBe(true);

      const attemptRemove = await applySelfRoleAction({
        guild,
        member,
        roleId: '101',
        mode: 'verify',
        action: 'remove',
        siblingRoleIds: ['101'],
      });
      expect(attemptRemove.unchanged).toBe(true);
      expect(held.has('101')).toBe(true);
    });
  });

  describe('ReactionRoleService gateway handlers', () => {
    it('handles messageReactionAdd in unique mode and removes sibling reaction', async () => {
      const r1 = makeRole({ id: '101', name: 'Batch A', position: 2 });
      const r2 = makeRole({ id: '102', name: 'Batch B', position: 3 });
      const guild = makeGuild([r1, r2]);
      const { member, held } = makeMemberWithRoles(['101']);
      (guild.members.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(member);

      const siblingReactionRemove = vi.fn().mockResolvedValue(undefined);
      const mockMessage = {
        id: '777777777777777777',
        guildId: guild.id,
        guild,
        reactions: {
          cache: {
            values: () => [
              {
                emoji: { id: null, name: '🅰️' },
                users: { remove: siblingReactionRemove },
              },
            ],
          },
        },
      };

      const panel: ReactionRolePanel = {
        id: 'panel-1',
        guildId: guild.id,
        channelId: '555',
        messageId: '777777777777777777',
        name: 'Batch Picker',
        inputType: 'reactions',
        mode: 'unique',
        mappings: [
          { emoji: '🅰️', roleId: '101', style: 'Secondary' },
          { emoji: '🅱️', roleId: '102', style: 'Secondary' },
        ],
        createdBy: '1',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const repo = {
        getPanelByMessageId: vi.fn().mockResolvedValue(panel),
      };
      const service = new ReactionRoleService(repo as never);

      await service.handleReactionAdd(
        {
          partial: false,
          emoji: { id: null, name: '🅱️' },
          message: mockMessage,
        } as never,
        { id: member.id, bot: false } as never,
      );

      expect(held.has('101')).toBe(false);
      expect(held.has('102')).toBe(true);
      expect(siblingReactionRemove).toHaveBeenCalledWith(member.id);
    });

    it('does not strip role on messageReactionRemove when panel mode is verify', async () => {
      const r1 = makeRole({ id: '101', name: 'Verified', position: 2 });
      const guild = makeGuild([r1]);
      const { member, held, remove } = makeMemberWithRoles(['101']);
      (guild.members.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(member);

      const panel: ReactionRolePanel = {
        id: 'panel-2',
        guildId: guild.id,
        channelId: '555',
        messageId: '888888888888888888',
        name: 'Verify Gate',
        inputType: 'reactions',
        mode: 'verify',
        mappings: [{ emoji: '✅', roleId: '101', style: 'Secondary' }],
        createdBy: '1',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const service = new ReactionRoleService({
        getPanelByMessageId: vi.fn().mockResolvedValue(panel),
      } as never);

      await service.handleReactionRemove(
        {
          partial: false,
          emoji: { id: null, name: '✅' },
          message: { id: '888888888888888888', guildId: guild.id, guild },
        } as never,
        { id: member.id, bot: false } as never,
      );

      expect(remove).not.toHaveBeenCalled();
      expect(held.has('101')).toBe(true);
    });

    it('blocks Administrator role assignment on reaction add', async () => {
      const adminRole = makeRole({
        id: '900',
        name: 'Admin',
        position: 2,
        permissions: [PermissionFlagsBits.Administrator],
      });
      const guild = makeGuild([adminRole]);
      const { member, add } = makeMemberWithRoles([]);
      (guild.members.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(member);

      const panel: ReactionRolePanel = {
        id: 'panel-3',
        guildId: guild.id,
        channelId: '555',
        messageId: '999999999999999999',
        name: 'Unsafe',
        inputType: 'reactions',
        mode: 'toggle',
        mappings: [{ emoji: '👑', roleId: '900', style: 'Secondary' }],
        createdBy: '1',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const service = new ReactionRoleService({
        getPanelByMessageId: vi.fn().mockResolvedValue(panel),
      } as never);

      await service.handleReactionAdd(
        {
          partial: false,
          emoji: { id: null, name: '👑' },
          message: { id: '999999999999999999', guildId: guild.id, guild },
        } as never,
        { id: member.id, bot: false } as never,
      );

      expect(add).not.toHaveBeenCalled();
    });
  });
});
