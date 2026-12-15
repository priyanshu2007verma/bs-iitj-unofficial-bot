export type DashboardTier = 'founder' | 'management' | 'moderator' | 'night_mod' | 'student';

export type TabId =
  | 'overview'
  | 'commands'
  | 'console'
  | 'moderation'
  | 'logging'
  | 'welcome'
  | 'sticky'
  | 'temp-voice'
  | 'tickets'
  | 'music'
  | 'proxy'
  | 'learning'
  | 'socials'
  | 'projects'
  | 'levels'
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

export interface OverviewData {
  botOnline: boolean;
  uptimeSeconds: number;
  gatewayPingMs: number;
  dbHealthy: boolean;
  memberCount: number;
  totalBucksSupply: string;
  activeGames: number;
  pendingReviews: number;
}

export interface MySummaryData {
  walletBalance: string;
  bankBalance: string;
  gameStats: {
    gamesPlayed: number;
    gamesWon: number;
    currentStreak: number;
    bestStreak: number;
    totalBucksWon: string;
  };
  upcomingSchedule: Array<{
    id: string;
    title: string;
    type: string;
    subjectCode: string | null;
    startTime: string;
    endTime?: string | null;
    location?: string | null;
  }>;
}

export interface LeaderboardData {
  leaderboard: Array<{
    rank: number;
    userId: string;
    displayName: string;
    walletBalance: string;
    bankBalance?: string;
  }>;
  recentGames: Array<{
    id: string;
    gameType: string;
    status: string;
    hostName?: string;
    opponentName?: string | null;
    winnerName: string | null;
    betAmount: string;
    updatedAt?: string;
  }>;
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

export interface GuildRoleItem extends GuildRoleBrief {
  position: number;
  managed?: boolean;
  aboveBot: boolean;
}

export type RoleConfigFields = {
  founderRoleId: string | null;
  managementRoleId: string | null;
  moderatorRoleId: string | null;
  nightModRoleId: string | null;
  verifiedRoleId: string | null;
  dualDegreeRoleId: string | null;
  probationRoleId: string | null;
  cipherRoleId: string | null;
};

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

export interface CustomMessageSelectOption {
  label: string;
  description?: string | null;
  roleId: string;
}

export interface CustomMessageSelectMenu {
  enabled: boolean;
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  mode: 'toggle' | 'single' | 'multi' | 'verify_only';
  options: CustomMessageSelectOption[];
}

export type SelfRoleMode = 'toggle' | 'unique' | 'verify';
export type SelfRoleInputType = 'buttons' | 'reactions' | 'dropdown';

export interface ReactionRoleMapping {
  emoji: string;
  roleId: string;
  label?: string;
}

export interface ReactionRolePanelItem {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string;
  name: string;
  inputType: SelfRoleInputType;
  mode: SelfRoleMode;
  mappings: ReactionRoleMapping[];
  enabled: boolean;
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
    inputType?: SelfRoleInputType;
    mode?: SelfRoleMode;
    buttons: CustomMessageButton[];
    selectMenu?: CustomMessageSelectMenu;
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

export interface PendingResource {
  id: string;
  title: string;
  subjectCode: string;
  category: string;
  resourceType?: string;
  driveUrl?: string | null;
  urlOrFileName?: string;
  contributorId?: string;
  createdAt?: string;
}

export interface AuditLogEntry {
  id: string;
  actorTag: string;
  action: string;
  target: string | null;
  createdAt: string;
}

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}
