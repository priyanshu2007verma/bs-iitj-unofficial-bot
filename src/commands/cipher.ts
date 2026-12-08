import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import {
  checkCipherAuthorization,
  decodeCipher,
  encodeCipher,
  extractCipherPayload,
  MAX_CIPHER_PLAINTEXT_LENGTH,
} from '../cipher/index.js';
import { loadConfig } from '../config/index.js';

export const CIPHER_DECODE_BUTTON_ID = 'cipher:decode';
export const CIPHER_KEYED_DECODE_BUTTON_ID = 'cipher:decode:keyed';
export const CIPHER_MODAL_ID = 'cipher:modal';
export const CIPHER_MODAL_KEY_INPUT_ID = 'cipher_key';

function getCipherSecretSeed(): string {
  const envSeed = process.env.CIPHER_SECRET_SEED?.trim();
  if (envSeed) return envSeed;
  const envToken = process.env.DISCORD_BOT_TOKEN?.trim();
  if (envToken) return envToken;
  return loadConfig().DISCORD_BOT_TOKEN;
}

export const cipherDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('cipher')
  .setDescription('Role-gated Secret Code / Cipher Language for authorized members')
  .addSubcommand((sub) =>
    sub
      .setName('encode')
      .setDescription('Encode a message into an SB1 secret cipher string (ephemeral)')
      .addStringOption((opt) =>
        opt
          .setName('text')
          .setDescription(`Plaintext message (max ${MAX_CIPHER_PLAINTEXT_LENGTH} chars)`)
          .setRequired(true)
          .setMaxLength(MAX_CIPHER_PLAINTEXT_LENGTH),
      )
      .addStringOption((opt) =>
        opt.setName('key').setDescription('Optional secret key for extra protection').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('decode')
      .setDescription('Decode an SB1 secret cipher string (ephemeral)')
      .addStringOption((opt) =>
        opt.setName('text').setDescription('The SB1:... cipher payload to decode').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('key').setDescription('Secret key (if the cipher is key-protected)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('post')
      .setDescription('Post an encoded cipher message to this channel with a Decode button')
      .addStringOption((opt) =>
        opt
          .setName('text')
          .setDescription(`Plaintext message (max ${MAX_CIPHER_PLAINTEXT_LENGTH} chars)`)
          .setRequired(true)
          .setMaxLength(MAX_CIPHER_PLAINTEXT_LENGTH),
      )
      .addStringOption((opt) =>
        opt.setName('key').setDescription('Optional secret key for extra protection').setRequired(false),
      ),
  );

export const handleCipher: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/cipher` command can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    checkCipherAuthorization(interaction);
  } catch (authErr) {
    await interaction.reply({
      content: `🔒 ${authErr instanceof Error ? authErr.message : 'Unauthorized.'}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand(true);
  const text = interaction.options.getString('text', true);
  const key = interaction.options.getString('key') ?? undefined;
  const secretSeed = getCipherSecretSeed();

  if (subcommand === 'encode') {
    try {
      const encoded = encodeCipher(text, secretSeed, key);
      const keyNote = key?.trim() ? ' 🔒 *(Key Protected)*' : '';
      await interaction.reply({
        content: `🔐 **Encoded Cipher${keyNote}**\n\`\`\`\n${encoded}\n\`\`\``,
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      await interaction.reply({
        content: `❌ ${err instanceof Error ? err.message : 'Failed to encode message.'}`,
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  if (subcommand === 'decode') {
    try {
      const payload = extractCipherPayload(text) ?? text.trim();
      const decoded = decodeCipher(payload, secretSeed, key);
      await interaction.reply({
        content: `🔓 **Decoded Message:**\n${decoded}`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      await interaction.reply({
        content: `❌ ${err instanceof Error ? err.message : 'Failed to decode cipher.'}`,
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  if (subcommand === 'post') {
    try {
      const encoded = encodeCipher(text, secretSeed, key);
      const isKeyed = Boolean(key && key.trim().length > 0);
      const badge = isKeyed ? ' 🔒 `[Key Protected]`' : '';

      const embed = new EmbedBuilder()
        .setTitle(`🕵️ Encrypted Transmission${badge}`)
        .setColor(isKeyed ? 0xe74c3c : 0x2b2d31)
        .setDescription(`\`\`\`\n${encoded}\n\`\`\``)
        .setFooter({
          text: `Sent by ${interaction.user.username} • Authorized roles can click Decode`,
        })
        .setTimestamp();

      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(isKeyed ? CIPHER_KEYED_DECODE_BUTTON_ID : CIPHER_DECODE_BUTTON_ID)
          .setLabel('🔍 Decode')
          .setStyle(ButtonStyle.Secondary),
      );

      await interaction.reply({
        embeds: [embed],
        components: [row],
      });
    } catch (err) {
      await interaction.reply({
        content: `❌ ${err instanceof Error ? err.message : 'Failed to post cipher message.'}`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }
};

function extractPayloadFromMessageEmbed(
  message: ButtonInteraction['message'] | ModalSubmitInteraction['message'],
): string | null {
  if (!message) return null;
  for (const embed of message.embeds ?? []) {
    if (embed.description) {
      const found = extractCipherPayload(embed.description);
      if (found) return found;
    }
    for (const field of embed.fields ?? []) {
      const found = extractCipherPayload(field.value);
      if (found) return found;
    }
  }
  if (message.content) {
    return extractCipherPayload(message.content);
  }
  return null;
}

export async function handleCipherButtonInteraction(
  interaction: ButtonInteraction,
): Promise<void> {
  try {
    checkCipherAuthorization(interaction);
  } catch (authErr) {
    await interaction.reply({
      content: `🔒 ${authErr instanceof Error ? authErr.message : 'Unauthorized.'}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === CIPHER_KEYED_DECODE_BUTTON_ID) {
    const modal = new ModalBuilder()
      .setCustomId(CIPHER_MODAL_ID)
      .setTitle('Enter Cipher Secret Key');

    const keyInput = new TextInputBuilder()
      .setCustomId(CIPHER_MODAL_KEY_INPUT_ID)
      .setLabel('Secret Key')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(100);

    modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(keyInput));
    await interaction.showModal(modal);
    return;
  }

  const payload = extractPayloadFromMessageEmbed(interaction.message);
  if (!payload) {
    await interaction.reply({
      content: '❌ Could not find a valid `SB1:...` cipher payload in this message.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    const decoded = decodeCipher(payload, getCipherSecretSeed());
    await interaction.reply({
      content: `🔓 **Decoded Message:**\n${decoded}`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    await interaction.reply({
      content: `❌ ${err instanceof Error ? err.message : 'Failed to decode cipher.'}`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

export async function handleCipherModalSubmit(
  interaction: ModalSubmitInteraction,
): Promise<void> {
  try {
    checkCipherAuthorization(interaction);
  } catch (authErr) {
    await interaction.reply({
      content: `🔒 ${authErr instanceof Error ? authErr.message : 'Unauthorized.'}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const payload = extractPayloadFromMessageEmbed(interaction.message);
  if (!payload) {
    await interaction.reply({
      content: '❌ Could not find a valid `SB1:...` cipher payload on the original message.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const key = interaction.fields.getTextInputValue(CIPHER_MODAL_KEY_INPUT_ID);
  try {
    const decoded = decodeCipher(payload, getCipherSecretSeed(), key);
    await interaction.reply({
      content: `🔓 **Decoded Message:**\n${decoded}`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    await interaction.reply({
      content: `❌ ${err instanceof Error ? err.message : 'Failed to decode cipher.'}`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

export const cipherCommand: Command = {
  data: cipherDefinition,
  execute: handleCipher,
};
