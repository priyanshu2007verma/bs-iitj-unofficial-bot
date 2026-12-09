import { PermissionFlagsBits } from 'discord.js';
import { z } from 'zod';

export type SelfRoleMode = 'toggle' | 'unique' | 'verify';
export type SelfRoleInputType = 'buttons' | 'reactions' | 'dropdown';

export interface SelfRoleMapping {
  emoji: string;
  label?: string | null;
  style?: 'Primary' | 'Secondary' | 'Success' | 'Danger';
  roleId: string;
}

export interface ReactionRolePanel {
  id: string;
  guildId: string;
  name: string;
  channelId: string;
  messageId: string;
  inputType: SelfRoleInputType;
  mode: SelfRoleMode;
  mappings: SelfRoleMapping[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export const DANGEROUS_ROLE_PERMISSIONS: ReadonlyArray<{ flag: bigint; label: string }> = [
  { flag: PermissionFlagsBits.Administrator, label: 'Administrator' },
  { flag: PermissionFlagsBits.ManageGuild, label: 'ManageGuild' },
  { flag: PermissionFlagsBits.ManageRoles, label: 'ManageRoles' },
  { flag: PermissionFlagsBits.BanMembers, label: 'BanMembers' },
  { flag: PermissionFlagsBits.KickMembers, label: 'KickMembers' },
];

export const SelfRoleMappingSchema = z.object({
  emoji: z.string().trim().min(1).max(100),
  label: z.string().trim().max(80).nullable().optional(),
  style: z.enum(['Primary', 'Secondary', 'Success', 'Danger']).optional().default('Primary'),
  roleId: z.string().regex(/^\d{17,20}$/, 'Invalid Discord role ID'),
});

export const ReactionRolePanelUpsertSchema = z.object({
  name: z.string().trim().min(1).max(100).default('Reaction Roles'),
  channelId: z.string().regex(/^\d{17,20}$/, 'Invalid channel ID'),
  messageId: z.string().regex(/^\d{17,20}$/, 'Invalid message ID'),
  inputType: z.enum(['buttons', 'reactions', 'dropdown']).default('reactions'),
  mode: z.enum(['toggle', 'unique', 'verify']).default('toggle'),
  mappings: z.array(SelfRoleMappingSchema).max(20).default([]),
});

export function normalizeEmojiIdentifier(raw: string): string {
  const trimmed = raw.trim();
  const customMatch = /^<a?:[a-zA-Z0-9_]+:(\d{17,20})>$/.exec(trimmed);
  if (customMatch?.[1]) {
    return customMatch[1];
  }
  return trimmed;
}
