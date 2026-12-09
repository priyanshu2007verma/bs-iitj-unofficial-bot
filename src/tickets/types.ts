import { OverwriteType, PermissionFlagsBits, type OverwriteResolvable } from 'discord.js';
import { z } from 'zod';

export type TicketDisplayMode = 'buttons' | 'select';
export type TicketStatus = 'OPEN' | 'CLAIMED' | 'CLOSED';
export type TicketButtonStyle = 'Primary' | 'Secondary' | 'Success' | 'Danger';

export interface TicketCategoryConfig {
  id: string;
  label: string;
  description: string;
  emoji: string | null;
  style: TicketButtonStyle;
  targetCategoryId: string;
  supportRoleIds: string[];
  welcomeMessage: string;
  askSubjectModal: boolean;
  modalPrompt: string;
}

export interface TicketPanel {
  id: string;
  guildId: string;
  name: string;
  channelId: string | null;
  discordMessageId: string | null;
  displayMode: TicketDisplayMode;
  title: string;
  description: string;
  embedColor: string;
  transcriptChannelId: string | null;
  maxOpenPerUser: number;
  categories: TicketCategoryConfig[];
  enabled: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SupportTicket {
  id: string;
  guildId: string;
  ticketNumber: number;
  panelId: string | null;
  categoryKey: string;
  categoryLabel: string;
  channelId: string;
  openerId: string;
  claimedBy: string | null;
  status: TicketStatus;
  subject: string | null;
  transcriptMarkdown: string | null;
  closedBy: string | null;
  closeReason: string | null;
  createdAt: Date;
  closedAt: Date | null;
}

export const TicketCategorySchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Category ID must be alphanumeric with _ or -'),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(100).default(''),
  emoji: z.string().trim().max(32).nullable().optional().default(null),
  style: z.enum(['Primary', 'Secondary', 'Success', 'Danger']).default('Primary'),
  targetCategoryId: z.string().regex(/^\d{17,20}$/, 'Invalid target category ID'),
  supportRoleIds: z.array(z.string().regex(/^\d{17,20}$/)).max(20).default([]),
  welcomeMessage: z
    .string()
    .trim()
    .max(1500)
    .default('Thank you for reaching out! A staff member will assist you shortly.'),
  askSubjectModal: z.boolean().default(false),
  modalPrompt: z
    .string()
    .trim()
    .max(100)
    .default('Briefly describe your issue or question'),
});

export const TicketPanelUpsertSchema = z.object({
  name: z.string().trim().min(1).max(100),
  displayMode: z.enum(['buttons', 'select']).default('buttons'),
  title: z.string().trim().min(1).max(256).default('Support & Help Desk'),
  description: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .default(
      'Select the category below that best matches your issue. Please open one ticket per issue.',
    ),
  embedColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default('#5865F2'),
  transcriptChannelId: z
    .string()
    .regex(/^\d{17,20}$/)
    .nullable()
    .optional()
    .default(null),
  maxOpenPerUser: z.coerce.number().int().min(1).max(5).default(1),
  categories: z.array(TicketCategorySchema).min(1).max(10),
  enabled: z.boolean().default(true),
});

export function formatTicketChannelName(ticketNumber: number): string {
  return `ticket-${String(ticketNumber).padStart(4, '0')}`;
}

export function buildTicketPermissionOverwrites(params: {
  guildId: string;
  openerId: string;
  botId: string;
  supportRoleIds: string[];
}): OverwriteResolvable[] {
  const uniqueRoles = Array.from(
    new Set(params.supportRoleIds.filter((id) => /^\d{17,20}$/.test(id) && id !== params.guildId)),
  );

  const allowPerms = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.EmbedLinks,
  ];

  return [
    {
      id: params.guildId,
      type: OverwriteType.Role,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: params.openerId,
      type: OverwriteType.Member,
      allow: allowPerms,
    },
    {
      id: params.botId,
      type: OverwriteType.Member,
      allow: [...allowPerms, PermissionFlagsBits.ManageChannels],
    },
    ...uniqueRoles.map((roleId) => ({
      id: roleId,
      type: OverwriteType.Role,
      allow: allowPerms,
    })),
  ];
}

export interface TranscriptMessageInput {
  createdAt: Date;
  authorTag: string;
  authorId: string;
  isBot?: boolean;
  content: string;
  attachmentUrls?: string[];
}

export function formatTicketTranscriptMarkdown(params: {
  ticketNumber: number;
  categoryLabel: string;
  openerId: string;
  closedById: string;
  closeReason: string | null;
  subject: string | null;
  createdAt: Date;
  closedAt: Date;
  messages: TranscriptMessageInput[];
}): string {
  const lines: string[] = [
    `# Ticket #${String(params.ticketNumber).padStart(4, '0')} — ${params.categoryLabel}`,
    '',
    `- **Opened By:** <@${params.openerId}> (\`${params.openerId}\`)`,
    `- **Closed By:** <@${params.closedById}> (\`${params.closedById}\`)`,
    `- **Created At:** ${params.createdAt.toISOString()}`,
    `- **Closed At:** ${params.closedAt.toISOString()}`,
  ];

  if (params.subject) {
    lines.push(`- **Subject:** ${params.subject}`);
  }
  if (params.closeReason) {
    lines.push(`- **Close Reason:** ${params.closeReason}`);
  }

  lines.push('', '---', '', '## Messages', '');

  if (params.messages.length === 0) {
    lines.push('_No messages were recorded in this ticket._');
  } else {
    for (const msg of params.messages) {
      const ts = msg.createdAt.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
      const botTag = msg.isBot ? ' [BOT]' : '';
      const body = msg.content.trim() ? msg.content.replace(/\r?\n/g, '\n  ') : '_[no text]_';
      lines.push(`- **[${ts}] @${msg.authorTag}${botTag}:** ${body}`);
      if (msg.attachmentUrls && msg.attachmentUrls.length > 0) {
        for (const url of msg.attachmentUrls) {
          lines.push(`  - Attachment: ${url}`);
        }
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}
