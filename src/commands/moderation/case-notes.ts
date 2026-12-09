import { EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types.js';
import { ModerationService } from '../../moderation/index.js';
import { ensureModPermission } from './helpers.js';

export const caseCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('case')
    .setDescription('Inspect a specific moderation case by number')
    .addIntegerOption((o) =>
      o.setName('case_number').setDescription('Case number').setMinValue(1).setRequired(true),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const caseNumber = interaction.options.getInteger('case_number', true);
    const modService = new ModerationService();
    const modCase = await modService.getCaseByNumber(interaction.guildId!, caseNumber);
    if (!modCase) {
      await interaction.editReply(`■ Case **#${caseNumber}** not found.`);
      return;
    }

    await interaction.editReply({ embeds: [modService.buildCaseEmbed(modCase)] });
  },
};

export const reasonCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('reason')
    .setDescription('Update the reason for a moderation case and edit its mod-log message in-place')
    .addIntegerOption((o) =>
      o.setName('case_number').setDescription('Case number').setMinValue(1).setRequired(true),
    )
    .addStringOption((o) =>
      o.setName('new_reason').setDescription('Updated reason or alias').setRequired(true),
    ),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const caseNumber = interaction.options.getInteger('case_number', true);
    const newReason = interaction.options.getString('new_reason', true);
    const updated = await new ModerationService().updateCaseReasonAndLog(
      interaction.guild!,
      caseNumber,
      newReason,
    );

    await interaction.editReply(
      updated
        ? `◈ Updated **Case #${updated.caseNumber}** reason to: ${updated.reason}`
        : `■ Case **#${caseNumber}** not found.`,
    );
  },
};

export const historyCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('history')
    .setDescription('View unified moderation case and staff note timeline for a member')
    .addUserOption((o) => o.setName('user').setDescription('Member to inspect').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const modService = new ModerationService();
    const [cases, notes] = await Promise.all([
      modService.getUserCases(interaction.guildId!, target.id),
      modService.listNotes(interaction.guildId!, target.id),
    ]);

    const caseLines =
      cases.length === 0
        ? '*No moderation cases recorded.*'
        : cases
            .slice(0, 12)
            .map(
              (c) =>
                `▸ **#${c.caseNumber}** \`${c.action}\` ${c.active ? '' : '*(pardoned)* '}— ${c.reason}`,
            )
            .join('\n');

    const noteLines =
      notes.length === 0
        ? '*No staff notes recorded.*'
        : notes
            .slice(0, 5)
            .map((n) => `◉ ${n.note} *(by <@${n.authorId}>)*`)
            .join('\n');

    const embed = new EmbedBuilder()
      .setTitle(`◈ Infraction Timeline  •  ${target.tag}`)
      .setColor(0x5865f2)
      .addFields(
        { name: `▸ Cases (${cases.length})`, value: caseLines.slice(0, 1024) },
        { name: `◉ Staff Notes (${notes.length})`, value: noteLines.slice(0, 1024) },
      )
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};

export const noteCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('note')
    .setDescription('Add a private staff note to a member')
    .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
    .addStringOption((o) => o.setName('note').setDescription('Staff note text').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const text = interaction.options.getString('note', true).trim();
    await new ModerationService().addNote(
      interaction.guildId!,
      target.id,
      interaction.user.id,
      text,
      interaction.guild!.name,
    );

    await interaction.editReply(`◈ Added staff note for <@${target.id}>.`);
  },
};

export const notesCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('notes')
    .setDescription('View private staff notes for a member')
    .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)),
  execute: async (interaction) => {
    if (!(await ensureModPermission(interaction, PermissionFlagsBits.ModerateMembers))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser('user', true);
    const notes = await new ModerationService().listNotes(interaction.guildId!, target.id);

    const embed = new EmbedBuilder()
      .setTitle(`◈ Staff Notes  •  ${target.tag}`)
      .setColor(0x6366f1)
      .setDescription(
        notes.length === 0
          ? '*No staff notes recorded for this member.*'
          : notes
              .slice(0, 15)
              .map(
                (n) =>
                  `◉ **#${n.id}** (<t:${Math.floor(n.createdAt.getTime() / 1000)}:R> by <@${n.authorId}>)\n${n.note}`,
              )
              .join('\n\n'),
      )
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};

export const caseNoteCommands: Command[] = [
  caseCommand,
  reasonCommand,
  historyCommand,
  noteCommand,
  notesCommand,
];
