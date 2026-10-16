import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import path from 'node:path';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';
import {
  GoogleDriveService,
  ALLOWED_MIME_TYPES,
  MAX_UPLOAD_SIZE_BYTES,
} from '../academic/services/google-drive.service.js';
import { ResourceSubmissionRepository } from '../academic/repositories/resource-submission.repository.js';
import { isAuthorizedStaff } from '../shared/permissions.js';
import { loadConfig } from '../config/index.js';

export const ALLOWED_EXTENSIONS_MAP: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.zip': 'application/zip',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.json': 'application/json',
};

/**
 * Validates buffer file signatures (magic bytes) against the expected file extension.
 * Rejects mismatched extension/content combinations.
 */
export function validateBufferSignature(
  buffer: Buffer,
  extension: string,
): { valid: boolean; reason?: string } {
  if (buffer.length === 0) {
    return { valid: false, reason: 'File content is completely empty (0 bytes)' };
  }

  const ext = extension.toLowerCase();

  switch (ext) {
    case '.pdf': {
      // PDF must start with '%PDF-' (0x25, 0x50, 0x44, 0x46, 0x2D)
      if (
        buffer.length < 5 ||
        buffer[0] !== 0x25 ||
        buffer[1] !== 0x50 ||
        buffer[2] !== 0x44 ||
        buffer[3] !== 0x46 ||
        buffer[4] !== 0x2d
      ) {
        return { valid: false, reason: 'File does not contain a valid PDF signature (%PDF-)' };
      }
      return { valid: true };
    }

    case '.docx':
    case '.pptx':
    case '.zip': {
      // ZIP-based container formats must start with 'PK\x03\x04' (0x50, 0x4B, 0x03, 0x04)
      if (
        buffer.length < 4 ||
        buffer[0] !== 0x50 ||
        buffer[1] !== 0x4b ||
        buffer[2] !== 0x03 ||
        buffer[3] !== 0x04
      ) {
        return {
          valid: false,
          reason: `File content is not a valid ZIP/Office package for ${ext.toUpperCase()}`,
        };
      }
      return { valid: true };
    }

    case '.doc':
    case '.ppt': {
      // Legacy Microsoft Compound File Binary Format (CFBF/OLE) starts with: 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1
      if (
        buffer.length < 8 ||
        buffer[0] !== 0xd0 ||
        buffer[1] !== 0xcf ||
        buffer[2] !== 0x11 ||
        buffer[3] !== 0xe0 ||
        buffer[4] !== 0xa1 ||
        buffer[5] !== 0xb1 ||
        buffer[6] !== 0x1a ||
        buffer[7] !== 0xe1
      ) {
        return {
          valid: false,
          reason: `File content is not a valid legacy Microsoft Office document for ${ext.toUpperCase()}`,
        };
      }
      return { valid: true };
    }

    case '.png': {
      // PNG signature: 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A
      const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (buffer.length < 8 || !pngSig.every((b, i) => buffer[i] === b)) {
        return { valid: false, reason: 'File content does not match the PNG signature' };
      }
      return { valid: true };
    }

    case '.jpg':
    case '.jpeg': {
      // JPEG SOI marker: 0xFF, 0xD8, 0xFF
      if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
        return { valid: false, reason: 'File content does not match the JPEG SOI signature' };
      }
      return { valid: true };
    }

    case '.json': {
      // JSON must be valid parseable UTF-8 string
      try {
        const text = buffer.toString('utf-8').trim();
        if (!text.startsWith('{') && !text.startsWith('[')) {
          return { valid: false, reason: 'JSON content must start with an object or array' };
        }
        JSON.parse(text);
        return { valid: true };
      } catch {
        return { valid: false, reason: 'File content is not valid JSON' };
      }
    }

    case '.txt':
    case '.md': {
      // Plain text / markdown: ensure no excessive null bytes (which indicate binary executables disguised as text)
      const sampleSize = Math.min(buffer.length, 1024);
      let nullCount = 0;
      for (let i = 0; i < sampleSize; i++) {
        if (buffer[i] === 0x00) nullCount++;
      }
      if (nullCount > 0) {
        return { valid: false, reason: 'Text file contains null bytes or binary characters' };
      }
      return { valid: true };
    }

    default:
      return { valid: false, reason: `Unknown or unverified file extension: ${ext}` };
  }
}

export const resourceAddDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-add')
  .setDescription('Submit a new study resource (Staff publishes directly; Student submissions are moderated)')
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Subject')
      .addChoices(
        { name: 'BDA', value: 'BDA' },
        { name: 'LANA', value: 'LANA' },
        { name: 'ATA', value: 'ATA' },
        { name: 'FSP', value: 'FSP' },
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('title')
      .setDescription('Resource title')
      .setMinLength(3)
      .setMaxLength(150)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('category')
      .setDescription(
        'Category (Notes, Slides, Assignments, Books, PYQs, Practicals, Videos)',
      )
      .addChoices(
        { name: 'Notes', value: 'Notes' },
        { name: 'Slides', value: 'Slides' },
        { name: 'Assignments', value: 'Assignments' },
        { name: 'Books', value: 'Books' },
        { name: 'PYQs', value: 'PYQs' },
        { name: 'Practicals', value: 'Practicals' },
        { name: 'Videos', value: 'Videos' },
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('url')
      .setDescription('Resource URL')
      .setMaxLength(2048)
      .setRequired(false),
  )
  .addAttachmentOption((opt) =>
    opt
      .setName('file')
      .setDescription('Upload a document')
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('description')
      .setDescription('Optional description or additional details')
      .setMaxLength(1000)
      .setRequired(false),
  );

export const handleResourceAdd: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Dynamic server-side authorization: Staff submissions publish immediately; student submissions enter moderation queue
  const isStaff = isAuthorizedStaff(interaction);

  // Acknowledge promptly as ephemeral response before database operations
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const title = interaction.options.getString('title', true);
  const rawUrl = interaction.options.getString('url');
  const attachment = interaction.options.getAttachment('file');
  const subject = interaction.options.getString('subject', true);
  const category = interaction.options.getString('category', true);
  const description = interaction.options.getString('description') ?? null;

  // Validation: Exactly one of url or file must be supplied
  const hasUrl = Boolean(rawUrl && rawUrl.trim().length > 0);
  const hasFile = Boolean(attachment);

  if (!hasUrl && !hasFile) {
    await interaction.editReply({
      content: '❌ Please provide either a `url` link or upload a document using `file` (neither was provided).',
    });
    return;
  }

  if (hasUrl && hasFile) {
    await interaction.editReply({
      content: '❌ Conflicting input: please provide either a `url` link OR a `file` attachment, not both.',
    });
    return;
  }

  let driveService: GoogleDriveService | undefined;
  try {
    const config = loadConfig();
    driveService = new GoogleDriveService(config);
  } catch {
    driveService = undefined;
  }

  const academicService = new AcademicService(
    undefined,
    undefined,
    driveService,
    new ResourceSubmissionRepository(),
  );

  // Branch A: Direct File Upload
  if (hasFile && attachment) {
    // 1. Check size limit prior to download
    if (attachment.size > MAX_UPLOAD_SIZE_BYTES) {
      const sizeMb = (attachment.size / (1024 * 1024)).toFixed(2);
      await interaction.editReply({
        content: `❌ The attached file is too large (${sizeMb} MB). Maximum allowed upload size is 25 MB.`,
      });
      return;
    }

    if (attachment.size <= 0) {
      await interaction.editReply({
        content: '❌ The attached file is empty (0 bytes).',
      });
      return;
    }

    // 2. Validate filename and extension
    const originalName = attachment.name ?? 'attachment.bin';
    const sanitizedFilename = path.basename(originalName).trim();
    const ext = path.extname(sanitizedFilename).toLowerCase();

    const expectedMime = ALLOWED_EXTENSIONS_MAP[ext];
    if (!expectedMime) {
      await interaction.editReply({
        content: `❌ Unsupported file extension \`${ext || 'none'}\`. Supported formats include PDF, DOCX, DOC, PPTX, PPT, TXT, MD, ZIP, and Images.`,
      });
      return;
    }

    // 3. Resolve declared MIME type safely
    const declaredMime = (attachment.contentType ?? expectedMime).toLowerCase().split(';')[0]?.trim() ?? expectedMime;
    if (!ALLOWED_MIME_TYPES.has(declaredMime)) {
      await interaction.editReply({
        content: `❌ Unsupported MIME type (\`${declaredMime}\`). Please upload a valid document or study material.`,
      });
      return;
    }

    // 4. Download attachment content safely with timeout
    let fileBuffer: Buffer;
    try {
      const response = await fetch(attachment.url, {
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        await interaction.editReply({
          content: '❌ Failed to download attachment from Discord. The upload link may have expired or is inaccessible.',
        });
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      fileBuffer = Buffer.from(arrayBuffer);
    } catch {
      await interaction.editReply({
        content: '❌ Network timeout or error while downloading attachment from Discord. Please try uploading again.',
      });
      return;
    }

    // Double check downloaded byte length
    if (fileBuffer.length > MAX_UPLOAD_SIZE_BYTES) {
      await interaction.editReply({
        content: '❌ The downloaded file content exceeds the 25 MB limit.',
      });
      return;
    }

    // 5. Validate file magic bytes / content signature against extension
    const signatureCheck = validateBufferSignature(fileBuffer, ext);
    if (!signatureCheck.valid) {
      await interaction.editReply({
        content: `❌ File signature verification failed: ${signatureCheck.reason ?? 'Mismatched content for extension'}. Upload rejected for security.`,
      });
      return;
    }

    // 6. Submit file via existing academic staging and Drive workflow
    const submissionResult = await academicService.submitFileResource({
      guildId: interaction.guildId,
      subjectCodeOrId: subject,
      title,
      description,
      category,
      categories: [category],
      contributorId: interaction.user.id,
      filename: sanitizedFilename,
      mimeType: declaredMime,
      fileBuffer,
      isStaffVerified: isStaff,
    });

    if (submissionResult.status === 'upload_failed') {
      await interaction.editReply({
        content: `❌ Upload failed: ${submissionResult.message}`,
      });
      return;
    }

    if (submissionResult.status === 'pending_verification') {
      await interaction.editReply({
        content: `⚠️ Upload verification could not be confirmed. Submission \`${submissionResult.submissionId}\` has been staged for staff recovery: ${submissionResult.message}`,
      });
      return;
    }

    const { resource, driveFileId } = submissionResult;

    if (isStaff) {
      const driveLink = resource.url || `https://drive.google.com/file/d/${driveFileId}/view`;
      const embed = new EmbedBuilder()
        .setTitle('✅ Document Uploaded & Verified in Google Drive')
        .setColor(0x00ae86)
        .addFields(
          { name: 'Title', value: resource.title, inline: false },
          { name: 'Subject', value: subject.toUpperCase(), inline: true },
          { name: 'Category', value: resource.category, inline: true },
          { name: 'File', value: `\`${sanitizedFilename}\` (${(fileBuffer.length / 1024).toFixed(1)} KB)`, inline: true },
          { name: 'Google Drive Link', value: `[🔗 View in Drive](${driveLink})`, inline: true },
          { name: 'Verification Status', value: 'Verified in Google Drive Folder', inline: true },
          { name: 'Resource ID', value: `\`${resource.id}\``, inline: false },
        )
        .setFooter({ text: `Uploaded and published by staff ${interaction.user.tag}` })
        .setTimestamp();

      if (description) {
        embed.addFields({ name: 'Description', value: description });
      }

      await interaction.editReply({
        embeds: [embed],
      });
    } else {
      // Student submission: Staged as pending review, unpublished. Do not expose private drive links.
      const embed = new EmbedBuilder()
        .setTitle('📥 Document Uploaded & Verified — Queued for Staff Moderation')
        .setColor(0xffaa00)
        .setDescription(
          'Thank you for your contribution! Your document has been verified in Google Drive and queued for staff review. Once verified by a moderator, it will appear in `/resources`.',
        )
        .addFields(
          { name: 'Title', value: resource.title, inline: false },
          { name: 'Subject', value: subject.toUpperCase(), inline: true },
          { name: 'Category', value: resource.category, inline: true },
          { name: 'File', value: `\`${sanitizedFilename}\` (${(fileBuffer.length / 1024).toFixed(1)} KB)`, inline: true },
          { name: 'Status', value: '⏳ Pending Review', inline: true },
          { name: 'Verification Status', value: 'Verified in Google Drive Folder', inline: true },
          { name: 'Submission ID', value: `\`${submissionResult.submissionId}\``, inline: false },
        )
        .setFooter({ text: `Submitted by ${interaction.user.tag}` })
        .setTimestamp();

      if (description) {
        embed.addFields({ name: 'Description', value: description });
      }

      await interaction.editReply({
        embeds: [embed],
      });
    }
    return;
  }

  // Branch B: Existing URL Submission
  const url = rawUrl!.trim();
  const created = await academicService.addResource({
    guildId: interaction.guildId,
    subjectCodeOrId: subject,
    title,
    url,
    category,
    description,
    contributorId: interaction.user.id,
    isStaffVerified: isStaff,
  });

  if (isStaff) {
    const embed = new EmbedBuilder()
      .setTitle('✅ Resource Added Successfully')
      .setColor(0x00ae86)
      .addFields(
        { name: 'Title', value: created.title, inline: false },
        { name: 'Subject', value: subject.toUpperCase(), inline: true },
        { name: 'Category', value: created.category, inline: true },
        { name: 'URL', value: `[🔗 Open Link](${created.url})`, inline: true },
        { name: 'Resource ID', value: `\`${created.id}\``, inline: false },
      )
      .setFooter({ text: `Added by staff ${interaction.user.tag}` })
      .setTimestamp();

    if (description) {
      embed.addFields({ name: 'Description', value: description });
    }

    await interaction.editReply({
      embeds: [embed],
    });
  } else {
    // Student URL submission: Staged as pending moderation
    const embed = new EmbedBuilder()
      .setTitle('📥 Resource Link Submitted for Moderation')
      .setColor(0xffaa00)
      .setDescription(
        'Thank you! Your resource link has been queued for staff review. Once approved, it will be published to the catalog.',
      )
      .addFields(
        { name: 'Title', value: created.title, inline: false },
        { name: 'Subject', value: subject.toUpperCase(), inline: true },
        { name: 'Category', value: created.category, inline: true },
        { name: 'URL', value: created.url, inline: true },
        { name: 'Status', value: '⏳ Pending Review', inline: true },
        { name: 'Resource ID', value: `\`${created.id}\``, inline: false },
      )
      .setFooter({ text: `Submitted by ${interaction.user.tag}` })
      .setTimestamp();

    if (description) {
      embed.addFields({ name: 'Description', value: description });
    }

    await interaction.editReply({
      embeds: [embed],
    });
  }
};

export const resourceAddCommand: Command = {
  data: resourceAddDefinition,
  execute: handleResourceAdd,
};
