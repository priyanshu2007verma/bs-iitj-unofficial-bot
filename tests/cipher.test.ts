import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import {
  CIPHER_PREFIX,
  MAX_CIPHER_PLAINTEXT_LENGTH,
  encodeCipher,
  decodeCipher,
  extractCipherPayload,
  isCipherAuthorized,
  checkCipherAuthorization,
} from '../src/cipher/index.js';
import {
  CIPHER_DECODE_BUTTON_ID,
  CIPHER_KEYED_DECODE_BUTTON_ID,
  CIPHER_MODAL_ID,
  CIPHER_MODAL_KEY_INPUT_ID,
  cipherDefinition,
  handleCipher,
  handleCipherButtonInteraction,
  handleCipherModalSubmit,
} from '../src/commands/cipher.js';

const SECRET_SEED = 'test-bot-secret-seed-12345';
const GUILD_ID = '1538571109430075432';
const USER_ID = '200000000000000001';
const VIP_ROLE_ID = '300000000000000001';
const CIPHER_ROLE_ID = '300000000000000002';

describe('Secret Code / Cipher Language (src/cipher)', () => {
  describe('1. Cipher Codec', () => {
    it('encodes and decodes keyless plaintext deterministically with SB1: prefix', () => {
      const plaintext = 'Meet at the Karwar canteen at 11 PM!';
      const encoded1 = encodeCipher(plaintext, SECRET_SEED);
      const encoded2 = encodeCipher(plaintext, SECRET_SEED);

      expect(encoded1.startsWith(CIPHER_PREFIX)).toBe(true);
      expect(encoded1).toBe(encoded2);
      expect(encoded1).not.toContain('Karwar');

      const decoded = decodeCipher(encoded1, SECRET_SEED);
      expect(decoded).toBe(plaintext);
    });

    it('encodes and decodes key-protected plaintext and rejects missing or wrong keys', () => {
      const plaintext = 'Exam paper pattern leaked: 100% MCQ';
      const encoded = encodeCipher(plaintext, SECRET_SEED, 'shiba-secret');

      expect(encoded.startsWith(CIPHER_PREFIX)).toBe(true);
      expect(decodeCipher(encoded, SECRET_SEED, 'shiba-secret')).toBe(plaintext);

      expect(() => decodeCipher(encoded, SECRET_SEED)).toThrow(/key-protected/i);
      expect(() => decodeCipher(encoded, SECRET_SEED, 'wrong-key')).toThrow(/Invalid key or tampered/i);
    });

    it('rejects tampered payloads cleanly', () => {
      const encoded = encodeCipher('Top secret message', SECRET_SEED);
      const lastChar = encoded[encoded.length - 1]!;
      const flippedChar = lastChar === 'A' ? 'B' : 'A';
      const tampered = encoded.slice(0, -1) + flippedChar;

      expect(() => decodeCipher(tampered, SECRET_SEED)).toThrow(/Invalid key or tampered|Corrupted|Truncated/);
    });

    it('enforces plaintext length cap and strips @everyone / @here on decode', () => {
      const tooLong = 'a'.repeat(MAX_CIPHER_PLAINTEXT_LENGTH + 1);
      expect(() => encodeCipher(tooLong, SECRET_SEED)).toThrow(/maximum allowed length/i);

      const withMassMentions = encodeCipher('Alert @everyone and @here right now', SECRET_SEED);
      const decoded = decodeCipher(withMassMentions, SECRET_SEED);
      expect(decoded).toBe('Alert everyone and here right now');
      expect(decoded).not.toContain('@everyone');
      expect(decoded).not.toContain('@here');
    });

    it('extracts SB1 payload from formatted embed descriptions', () => {
      const encoded = encodeCipher('hello', SECRET_SEED);
      const embedDesc = `\`\`\`\n${encoded}\n\`\`\``;
      expect(extractCipherPayload(embedDesc)).toBe(encoded);
      expect(extractCipherPayload('no cipher here')).toBeNull();
    });
  });

  describe('2. Role-Gated Authorization', () => {
    it('allows Staff (Administrator / ManageGuild)', () => {
      const staffInteraction = {
        guild: { ownerId: 'owner-999' },
        guildId: GUILD_ID,
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
          roles: [],
        },
      } as unknown as ChatInputCommandInteraction;

      expect(isCipherAuthorized(staffInteraction, {})).toBe(true);
      expect(() => checkCipherAuthorization(staffInteraction, {})).not.toThrow();
    });

    it('allows members holding VIP_ROLE_ID or CIPHER_ROLE_ID', () => {
      const env = { VIP_ROLE_ID, CIPHER_ROLE_ID };

      const vipInteraction = {
        guild: { ownerId: 'owner-999' },
        guildId: GUILD_ID,
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: [VIP_ROLE_ID],
        },
      } as unknown as ChatInputCommandInteraction;

      const cipherRoleInteraction = {
        guild: { ownerId: 'owner-999' },
        guildId: GUILD_ID,
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: { cache: new Map([[CIPHER_ROLE_ID, { id: CIPHER_ROLE_ID }]]) },
        },
      } as unknown as ChatInputCommandInteraction;

      expect(isCipherAuthorized(vipInteraction, env)).toBe(true);
      expect(isCipherAuthorized(cipherRoleInteraction, env)).toBe(true);
    });

    it('denies regular members without Staff, VIP, or Cipher roles', () => {
      const env = { VIP_ROLE_ID, CIPHER_ROLE_ID };
      const regularInteraction = {
        guild: { ownerId: 'owner-999' },
        guildId: GUILD_ID,
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: ['999999999999999999'],
        },
      } as unknown as ChatInputCommandInteraction;

      expect(isCipherAuthorized(regularInteraction, env)).toBe(false);
      expect(() => checkCipherAuthorization(regularInteraction, env)).toThrow(/not authorized/i);
    });
  });

  describe('3. /cipher Command, Button & Modal Flows', () => {
    const originalToken = process.env.DISCORD_BOT_TOKEN;
    const originalCipherRole = process.env.CIPHER_ROLE_ID;

    beforeEach(() => {
      process.env.DISCORD_BOT_TOKEN = SECRET_SEED;
      process.env.CIPHER_ROLE_ID = CIPHER_ROLE_ID;
    });

    afterEach(() => {
      process.env.DISCORD_BOT_TOKEN = originalToken;
      process.env.CIPHER_ROLE_ID = originalCipherRole;
      vi.restoreAllMocks();
    });

    it('defines /cipher with encode, decode, and post subcommands', () => {
      const json = cipherDefinition.toJSON();
      expect(json.name).toBe('cipher');
      expect(json.options?.map((o) => o.name)).toEqual(['encode', 'decode', 'post']);
    });

    it('denies unauthorized user on /cipher encode ephemerally', async () => {
      const interaction = {
        guildId: GUILD_ID,
        guild: { ownerId: 'owner-999' },
        user: { id: USER_ID, username: 'RegularStudent' },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: [],
        },
        options: {
          getSubcommand: () => 'encode',
          getString: () => 'secret',
        },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleCipher(interaction);
      expect(interaction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('not authorized'),
          flags: MessageFlags.Ephemeral,
        }),
      );
    });

    it('handles keyless cipher:decode button click ephemerally for authorized user', async () => {
      const encoded = encodeCipher('Hostel Wi-Fi password changed', SECRET_SEED);
      const buttonInteraction = {
        customId: CIPHER_DECODE_BUTTON_ID,
        guildId: GUILD_ID,
        guild: { ownerId: 'owner-999' },
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: [CIPHER_ROLE_ID],
        },
        message: {
          embeds: [{ description: `\`\`\`\n${encoded}\n\`\`\``, fields: [] }],
          content: '',
        },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      await handleCipherButtonInteraction(buttonInteraction);
      expect(buttonInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Hostel Wi-Fi password changed'),
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        }),
      );
    });

    it('opens cipher:modal for keyed decode button and decodes on modal submit', async () => {
      const encoded = encodeCipher('Secret batchmate plan', SECRET_SEED, 'meow123');

      const keyedButton = {
        customId: CIPHER_KEYED_DECODE_BUTTON_ID,
        guildId: GUILD_ID,
        guild: { ownerId: 'owner-999' },
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: [CIPHER_ROLE_ID],
        },
        showModal: vi.fn().mockResolvedValue(undefined),
      } as unknown as ButtonInteraction;

      await handleCipherButtonInteraction(keyedButton);
      expect(keyedButton.showModal).toHaveBeenCalled();

      const modalSubmit = {
        customId: CIPHER_MODAL_ID,
        guildId: GUILD_ID,
        guild: { ownerId: 'owner-999' },
        user: { id: USER_ID },
        member: {
          permissions: new PermissionsBitField(0n),
          roles: [CIPHER_ROLE_ID],
        },
        message: {
          embeds: [{ description: `\`\`\`\n${encoded}\n\`\`\``, fields: [] }],
          content: '',
        },
        fields: {
          getTextInputValue: (id: string) => (id === CIPHER_MODAL_KEY_INPUT_ID ? 'meow123' : ''),
        },
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ModalSubmitInteraction;

      await handleCipherModalSubmit(modalSubmit);
      expect(modalSubmit.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Secret batchmate plan'),
          flags: MessageFlags.Ephemeral,
        }),
      );
    });
  });
});
