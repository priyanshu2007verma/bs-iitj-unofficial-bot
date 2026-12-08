import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  Coins,
  Gamepad2,
  LogOut,
  Shield,
  Trophy,
  User,
  X,
} from 'lucide-react';

type DashboardTier = 'founder' | 'management' | 'moderator' | 'night_mod' | 'student';
type TabId = 'overview' | 'profile' | 'leaderboard' | 'roles' | 'resources';

interface AuthUser {
  userId: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
  tier: DashboardTier;
  isStaff: boolean;
  isFounder: boolean;
}

interface OverviewData {
  botOnline: boolean;
  uptimeSeconds: number;
  gatewayPingMs: number;
  dbHealthy: boolean;
  memberCount: number;
  totalBucksSupply: string;
  activeGames: number;
  pendingReviews: number;
}

interface MySummaryData {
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
    endTime: string | null;
    location: string | null;
  }>;
}

interface LeaderboardData {
  leaderboard: Array<{
    rank: number;
    userId: string;
    displayName: string;
    walletBalance: string;
    bankBalance: string;
  }>;
  recentGames: Array<{
    id: string;
    gameType: string;
    status: string;
    hostName: string;
    opponentName: string | null;
    winnerName: string | null;
    betAmount: string;
    updatedAt: string;
  }>;
}

interface GuildRoleItem {
  id: string;
  name: string;
  colorHex: string;
  position: number;
  managed: boolean;
  aboveBot: boolean;
}

type RoleConfigFields = {
  founderRoleId: string | null;
  managementRoleId: string | null;
  moderatorRoleId: string | null;
  nightModRoleId: string | null;
  verifiedRoleId: string | null;
  dualDegreeRoleId: string | null;
  probationRoleId: string | null;
  cipherRoleId: string | null;
};

interface PendingResource {
  id: string;
  title: string;
  subjectCode: string;
  category: string;
  resourceType: string;
  urlOrFileName?: string;
  driveUrl?: string | null;
  contributorId: string;
  createdAt: string;
}

const ROLE_SLOTS: Array<{ key: keyof RoleConfigFields; label: string; description: string }> = [
  { key: 'founderRoleId', label: 'Founder', description: 'Full server & role config control' },
  { key: 'managementRoleId', label: 'Ops Lead', description: 'Server operations & resource moderation' },
  { key: 'moderatorRoleId', label: 'Moderator', description: 'Moderation & resource review access' },
  { key: 'nightModRoleId', label: 'Night Watch', description: 'Overnight moderation & queue access' },
  { key: 'verifiedRoleId', label: 'IITJ BS', description: 'Verified BS IITJ student role' },
  { key: 'dualDegreeRoleId', label: 'Dual Degree', description: 'Dual degree student role' },
  { key: 'cipherRoleId', label: 'Inner Circle', description: 'Secret Cipher Language access' },
  { key: 'probationRoleId', label: 'On Probation', description: 'Restricted probation member role' },
];

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('overview');

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [summary, setSummary] = useState<MySummaryData | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardData | null>(null);
  const [rolesData, setRolesData] = useState<{
    botHighestPosition: number;
    roles: GuildRoleItem[];
    config: RoleConfigFields;
  } | null>(null);
  const [roleDraft, setRoleDraft] = useState<RoleConfigFields | null>(null);
  const [roleStatus, setRoleStatus] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [pendingResources, setPendingResources] = useState<PendingResource[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as AuthUser;
        setUser(data);
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const loadTabData = useCallback(async () => {
    if (!user) return;

    if (activeTab === 'overview') {
      const res = await fetch('/api/overview', { credentials: 'include' });
      if (res.ok) setOverview((await res.json()) as OverviewData);
    } else if (activeTab === 'profile') {
      const res = await fetch('/api/me/summary', { credentials: 'include' });
      if (res.ok) setSummary((await res.json()) as MySummaryData);
    } else if (activeTab === 'leaderboard') {
      const res = await fetch('/api/economy/leaderboard', { credentials: 'include' });
      if (res.ok) setLeaderboard((await res.json()) as LeaderboardData);
    } else if (activeTab === 'roles' && user.isFounder) {
      const res = await fetch('/api/roles', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as {
          botHighestPosition: number;
          roles: GuildRoleItem[];
          config: RoleConfigFields;
        };
        setRolesData(data);
        setRoleDraft(data.config);
      }
    } else if (activeTab === 'resources' && user.isStaff) {
      const res = await fetch('/api/resources/pending', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as { resources: PendingResource[] };
        setPendingResources(data.resources ?? []);
      }
    }
  }, [activeTab, user]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    setUser(null);
  };

  const handleSaveRoles = async () => {
    if (!roleDraft) return;
    setBusyAction('save-roles');
    setRoleStatus(null);
    try {
      const res = await fetch('/api/roles', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(roleDraft),
      });
      const data = (await res.json()) as {
        config?: RoleConfigFields;
        warnings?: string[];
        error?: string;
      };
      if (!res.ok) {
        setRoleStatus({ type: 'err', text: data.error ?? 'Failed to save role config.' });
      } else if (data.warnings && data.warnings.length > 0) {
        setRoleStatus({ type: 'warn', text: `Saved with hierarchy warning: ${data.warnings.join(' ')}` });
      } else {
        setRoleStatus({ type: 'ok', text: 'Role mappings saved successfully.' });
      }
    } catch {
      setRoleStatus({ type: 'err', text: 'Network error while saving role mappings.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewResource = async (resourceId: string, action: 'approve' | 'reject') => {
    setBusyAction(resourceId);
    try {
      const reason =
        action === 'reject'
          ? window.prompt('Optional rejection reason:', 'Does not meet academic guidelines') ??
            'Rejected by staff'
          : undefined;
      const res = await fetch(`/api/resources/${encodeURIComponent(resourceId)}/review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason }),
      });
      if (res.ok) {
        setPendingResources((prev) => prev.filter((r) => r.id !== resourceId));
      }
    } finally {
      setBusyAction(null);
    }
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#1e1f22] text-[#b5bac1]">
        Loading Control Center...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#1e1f22] p-4">
        <div className="w-full max-w-md rounded-2xl bg-[#2b2d31] border border-[#3f4147] p-8 shadow-2xl text-center">
          <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#5865f2]/20 text-[#5865f2] border border-[#5865f2]/30">
            <Shield className="h-8 w-8" />
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">
            Chancellor Shiba
          </h1>
          <p className="mt-1 text-sm font-medium text-[#5865f2]">
            IITJ BS Control Center
          </p>
          <p className="mt-4 text-sm text-[#b5bac1] leading-relaxed">
            Sign in with your Discord account to view your Bucks balance, arcade stats,
            upcoming schedule, and server administration tools.
          </p>
          <a
            href="/api/auth/login"
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#5865f2] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#4752c4]"
          >
            Login with Discord
          </a>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: TabId; label: string; icon: typeof Activity; visible: boolean }> = [
    { id: 'overview', label: 'Overview', icon: Activity, visible: true },
    { id: 'profile', label: 'My Profile & Economy', icon: User, visible: true },
    { id: 'leaderboard', label: 'Leaderboard & Arcade', icon: Trophy, visible: true },
    { id: 'roles', label: 'Role Config', icon: Shield, visible: user.isFounder },
    { id: 'resources', label: 'Resource Review Queue', icon: BookOpen, visible: user.isStaff },
  ];

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#1e1f22] text-[#f2f3f5]">
      {/* Sidebar */}
      <aside className="w-full md:w-64 bg-[#2b2d31] border-b md:border-b-0 md:border-r border-[#3f4147] flex flex-col justify-between p-4">
        <div>
          <div className="flex items-center gap-3 px-2 py-3 mb-4 border-b border-[#3f4147]">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#5865f2] text-white font-bold">
              CS
            </div>
            <div>
              <div className="text-sm font-bold text-white">Chancellor Shiba</div>
              <div className="text-xs text-[#949ba4]">IITJ BS Control Center</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems
              .filter((item) => item.visible)
              .map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition ${
                      active
                        ? 'bg-[#5865f2] text-white'
                        : 'text-[#b5bac1] hover:bg-[#35373c] hover:text-white'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
          </nav>
        </div>

        <div className="mt-6 pt-4 border-t border-[#3f4147] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt={user.username} className="h-8 w-8 rounded-full" />
            ) : (
              <div className="h-8 w-8 rounded-full bg-[#3f4147] flex items-center justify-center text-xs font-bold">
                {user.username[0]?.toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">
                {user.globalName ?? user.username}
              </div>
              <div className="text-[11px] uppercase tracking-wider text-[#949ba4]">
                {user.tier.replace('_', ' ')}
              </div>
            </div>
          </div>
          <button
            onClick={() => void handleLogout()}
            title="Log out"
            className="p-2 rounded-lg text-[#949ba4] hover:text-white hover:bg-[#35373c]"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 md:p-8 overflow-y-auto">
        {activeTab === 'overview' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-white">Server Overview</h2>
                <p className="text-sm text-[#949ba4]">Live bot health and community telemetry</p>
              </div>
              <span
                className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${
                  overview?.botOnline
                    ? 'bg-[#23a559]/20 text-[#23a559] border border-[#23a559]/40'
                    : 'bg-[#da373c]/20 text-[#da373c] border border-[#da373c]/40'
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-current" />
                {overview?.botOnline ? 'Bot Online' : 'Connecting / Offline'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <MetricCard label="Uptime" value={overview ? formatUptime(overview.uptimeSeconds) : '—'} />
              <MetricCard label="Gateway Ping" value={overview ? `${overview.gatewayPingMs} ms` : '—'} />
              <MetricCard label="Members" value={overview ? String(overview.memberCount) : '—'} />
              <MetricCard
                label="Database"
                value={overview ? (overview.dbHealthy ? 'Healthy' : 'Degraded') : '—'}
              />
              <MetricCard
                label="Total B$ Supply"
                value={overview ? `B$${overview.totalBucksSupply}` : '—'}
              />
              <MetricCard label="Active Games" value={overview ? String(overview.activeGames) : '—'} />
              <MetricCard
                label="Pending Reviews"
                value={overview ? String(overview.pendingReviews) : '—'}
              />
            </div>
          </div>
        )}

        {activeTab === 'profile' && (
          <div className="space-y-6">
            <div>
              <h2 className="text-2xl font-bold text-white">My Profile & Economy</h2>
              <p className="text-sm text-[#949ba4]">Your Bucks wallet, arcade record, and upcoming schedule</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <MetricCard
                label="Wallet Balance"
                value={summary ? `B$${summary.walletBalance}` : '—'}
                icon={<Coins className="h-4 w-4 text-[#f0b232]" />}
              />
              <MetricCard
                label="Bank Vault"
                value={summary ? `B$${summary.bankBalance}` : '—'}
              />
              <MetricCard
                label="Win Streak (Best)"
                value={
                  summary
                    ? `${summary.gameStats.currentStreak} (${summary.gameStats.bestStreak})`
                    : '—'
                }
                icon={<Gamepad2 className="h-4 w-4 text-[#5865f2]" />}
              />
            </div>

            <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5">
              <h3 className="text-base font-semibold text-white mb-3">Upcoming Classes & Tests (7 Days)</h3>
              {summary && summary.upcomingSchedule.length > 0 ? (
                <div className="space-y-2">
                  {summary.upcomingSchedule.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#1e1f22] px-4 py-3 text-sm"
                    >
                      <div>
                        <span className="font-semibold text-white">{item.title}</span>
                        {item.subjectCode && (
                          <span className="ml-2 text-xs text-[#5865f2]">[{item.subjectCode}]</span>
                        )}
                      </div>
                      <div className="text-xs text-[#949ba4]">
                        {new Date(item.startTime).toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-[#949ba4]">No upcoming scheduled classes or tests in the next 7 days.</p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'leaderboard' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5">
              <h2 className="text-lg font-bold text-white mb-4">Chancellor Shiba Bucks Leaderboard</h2>
              <div className="space-y-2">
                {(leaderboard?.leaderboard ?? []).map((entry) => (
                  <div
                    key={entry.userId}
                    className="flex items-center justify-between rounded-lg bg-[#1e1f22] px-4 py-2.5 text-sm"
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-bold text-[#949ba4] w-6">#{entry.rank}</span>
                      <span className="font-medium text-white">{entry.displayName}</span>
                    </div>
                    <span className="font-semibold text-[#f0b232]">B${entry.walletBalance}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5">
              <h2 className="text-lg font-bold text-white mb-4">Recent Arcade Matches</h2>
              <div className="space-y-2">
                {(leaderboard?.recentGames ?? []).length === 0 && (
                  <p className="text-sm text-[#949ba4]">No completed matches yet.</p>
                )}
                {(leaderboard?.recentGames ?? []).map((g) => (
                  <div key={g.id} className="rounded-lg bg-[#1e1f22] px-4 py-2.5 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold uppercase text-xs text-[#5865f2]">
                        {g.gameType}
                      </span>
                      <span className="text-xs text-[#949ba4]">
                        {Number(g.betAmount) > 0 ? `Pot B$${Number(g.betAmount) * 2}` : 'Friendly'}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-[#b5bac1]">
                      {g.winnerName ? `Winner: ${g.winnerName}` : `Status: ${g.status}`}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'roles' && user.isFounder && (
          <div className="space-y-6 max-w-3xl">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-2xl font-bold text-white">Role Configuration</h2>
                <p className="text-sm text-[#949ba4]">
                  Map Discord roles to bot permission tiers and features.
                </p>
              </div>
              <button
                onClick={() => void handleSaveRoles()}
                disabled={busyAction === 'save-roles'}
                className="rounded-lg bg-[#5865f2] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4752c4] disabled:opacity-50"
              >
                {busyAction === 'save-roles' ? 'Saving...' : 'Save Mappings'}
              </button>
            </div>

            {roleStatus && (
              <div
                className={`rounded-lg px-4 py-3 text-sm border ${
                  roleStatus.type === 'ok'
                    ? 'bg-[#23a559]/15 border-[#23a559]/40 text-[#23a559]'
                    : roleStatus.type === 'warn'
                      ? 'bg-[#f0b232]/15 border-[#f0b232]/40 text-[#f0b232]'
                      : 'bg-[#da373c]/15 border-[#da373c]/40 text-[#da373c]'
                }`}
              >
                {roleStatus.text}
              </div>
            )}

            <div className="space-y-3">
              {ROLE_SLOTS.map((slot) => {
                const selectedId = roleDraft?.[slot.key] ?? '';
                const selectedRole = rolesData?.roles.find((r) => r.id === selectedId);
                return (
                  <div
                    key={slot.key}
                    className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        {selectedRole && (
                          <span
                            className="h-3 w-3 rounded-full"
                            style={{ backgroundColor: selectedRole.colorHex }}
                          />
                        )}
                        <span className="font-semibold text-white text-sm">{slot.label}</span>
                      </div>
                      <div className="text-xs text-[#949ba4]">{slot.description}</div>
                      {selectedRole?.aboveBot && (
                        <div className="mt-1 inline-flex items-center gap-1 text-xs text-[#f0b232]">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Positioned above bot&apos;s highest role
                        </div>
                      )}
                    </div>

                    <select
                      value={selectedId}
                      onChange={(e) =>
                        setRoleDraft((prev) =>
                          prev ? { ...prev, [slot.key]: e.target.value || null } : prev,
                        )
                      }
                      className="rounded-lg bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white min-w-[220px]"
                    >
                      <option value="">— Unassigned —</option>
                      {(rolesData?.roles ?? []).map((role) => (
                        <option key={role.id} value={role.id}>
                          @{role.name} {role.aboveBot ? '⚠ (Above Bot)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'resources' && user.isStaff && (
          <div className="space-y-4">
            <div>
              <h2 className="text-2xl font-bold text-white">Resource Review Queue</h2>
              <p className="text-sm text-[#949ba4]">
                Approve or reject pending student notes and links.
              </p>
            </div>

            {pendingResources.length === 0 ? (
              <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-6 text-sm text-[#949ba4]">
                No pending resource submissions right now.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {pendingResources.map((resItem) => (
                  <div
                    key={resItem.id}
                    className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold uppercase text-[#5865f2]">
                          {resItem.subjectCode} • {resItem.category}
                        </span>
                      </div>
                      <h3 className="mt-1 text-base font-bold text-white">{resItem.title}</h3>
                      {(resItem.driveUrl || resItem.urlOrFileName) && (
                        <p className="mt-2 text-xs text-[#b5bac1] break-all">
                          {resItem.driveUrl ?? resItem.urlOrFileName}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => void handleReviewResource(resItem.id, 'approve')}
                        disabled={busyAction === resItem.id}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#23a559] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1e8e4c] disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </button>
                      <button
                        onClick={() => void handleReviewResource(resItem.id, 'reject')}
                        disabled={busyAction === resItem.id}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#da373c] px-3 py-2 text-xs font-semibold text-white hover:bg-[#b82d31] disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function MetricCard({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4">
      <div className="flex items-center justify-between text-xs font-medium text-[#949ba4]">
        <span>{label}</span>
        {icon}
      </div>
      <div className="mt-2 text-xl font-bold text-white">{value}</div>
    </div>
  );
}
