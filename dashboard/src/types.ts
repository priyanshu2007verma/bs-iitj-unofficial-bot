export type DashboardTier = 'founder' | 'management' | 'moderator' | 'night_mod' | 'student';

export type TabId =
  | 'overview'
  | 'commands'
  | 'console'
  | 'messages'
  | 'modules'
  | 'roles'
  | 'members'
  | 'resources'
  | 'me'
  | 'leaderboard';

export interface AuthUser {
  userId: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
  tier: DashboardTier;
  isStaff: boolean;
  isFounder: boolean;
}

export interface CommandOptionDef {
  name: string;
  description?: string;
  type: number;
  required?: boolean;
  options?: CommandOptionDef[];
}

export interface CommandItem {
  name: string;
  description: string;
  category: string;
  options: CommandOptionDef[];
  rule: {
    enabled: boolean;
    allowedRoleIds: string[];
    allowedChannelIds: string[];
    cooldownSeconds: number;
  };
}

export interface GuildRoleBrief {
  id: string;
  name: string;
  colorHex: string;
}

export interface GuildChannelBrief {
  id: string;
  name: string;
  type?: number;
}

export interface ModuleSettings {
  modLogChannelId?: string | null;
  announcementsChannelId?: string | null;
  gamesChannelId?: string | null;
  notesChannelId?: string | null;
  welcomeChannelId?: string | null;
  welcomeMessageTemplate?: string;
  dailyRewardAmount?: number;
  workMinReward?: number;
  workMaxReward?: number;
  triviaRewardAmount?: number;
  automodAntiSpam?: boolean;
  automodLinkFilter?: boolean;
  automodCapsFilter?: boolean;
}

export interface CustomMessageButton {
  label: string;
  style: 'Primary' | 'Secondary' | 'Success' | 'Danger';
  actionType: 'toggle_role' | 'reply';
  roleId?: string | null;
  replyText?: string | null;
}

export interface CustomMessageItem {
  id: string;
  name: string;
  channelId: string | null;
  discordMessageId: string | null;
  payload: {
    title: string;
    description: string;
    color?: string;
    footer?: string;
    buttons: CustomMessageButton[];
  };
}

export interface MemberItem {
  userId: string;
  username: string;
  displayName: string;
  bot: boolean;
  roleIds: string[];
  walletBalance: string;
}

export interface AuditLogEntry {
  id: string;
  actorTag: string;
  action: string;
  target: string | null;
  createdAt: string;
}
