import { describe, it, expect } from 'vitest';
import {
  ChatInputCommandInteraction,
  GuildMember,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { isAuthorizedStaff, checkStaffAuthorization } from '../src/shared/permissions.js';

describe('Staff Authorization Policy', () => {
  const sampleUserId = '123456789012345678';
  const ownerId = '999999999999999999';

  function createFakeInteraction(params: {
    userId?: string;
    ownerId?: string;
    admin?: boolean;
    manageGuild?: boolean;
    inGuild?: boolean;
  }): ChatInputCommandInteraction {
    const userId = params.userId ?? sampleUserId;

    if (params.inGuild === false) {
      return {
        user: { id: userId },
        guild: null,
        member: null,
        commandName: 'resource-add',
      } as unknown as ChatInputCommandInteraction;
    }

    const bitfield = new PermissionsBitField();
    if (params.admin) {
      bitfield.add(PermissionFlagsBits.Administrator);
    }
    if (params.manageGuild) {
      bitfield.add(PermissionFlagsBits.ManageGuild);
    }

    const member = {
      id: userId,
      permissions: bitfield,
      roles: { cache: new Map() },
    };

    return {
      user: { id: userId },
      guild: {
        id: '111222333444555666',
        ownerId: params.ownerId ?? ownerId,
      },
      member,
      commandName: 'resource-add',
    } as unknown as ChatInputCommandInteraction;
  }

  it('authorizes guild owner even without explicit admin role', () => {
    const interaction = createFakeInteraction({
      userId: ownerId,
      ownerId: ownerId,
      admin: false,
    });
    expect(isAuthorizedStaff(interaction)).toBe(true);
    expect(() => checkStaffAuthorization(interaction)).not.toThrow();
  });

  it('authorizes members with Administrator permission', () => {
    const interaction = createFakeInteraction({ admin: true });
    expect(isAuthorizedStaff(interaction)).toBe(true);
    expect(() => checkStaffAuthorization(interaction)).not.toThrow();
  });

  it('authorizes members with ManageGuild permission', () => {
    const interaction = createFakeInteraction({ manageGuild: true });
    expect(isAuthorizedStaff(interaction)).toBe(true);
    expect(() => checkStaffAuthorization(interaction)).not.toThrow();
  });

  it('denies regular users without permissions and throws in checkStaffAuthorization', () => {
    const interaction = createFakeInteraction({
      admin: false,
      manageGuild: false,
    });
    expect(isAuthorizedStaff(interaction)).toBe(false);
    expect(() => checkStaffAuthorization(interaction)).toThrowError(
      /You do not have permission to execute this staff command/,
    );
  });

  it('denies DM interactions outside of a guild', () => {
    const interaction = createFakeInteraction({ inGuild: false });
    expect(isAuthorizedStaff(interaction)).toBe(false);
    expect(() => checkStaffAuthorization(interaction)).toThrow();
  });
});
