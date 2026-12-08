import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  Coins,
  Gamepad2,
  KeyRound,
  Layers,
  LogOut,
  MessageSquarePlus,
  Shield,
  Sliders,
  Terminal,
  Trophy,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  CommandsTab,
  ConsoleTab,
  MembersTab,
  MessagesTab,
  ModulesTab,
} from './components/ControlPanelTabs';
import type { AuditLogEntry, AuthUser, TabId } from './types';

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
  }>;
}

interface LeaderboardData {
  leaderboard: Array<{
    rank: number;
    userId: string;
    displayName: string;
    walletBalance: string;
  }>;
  recentGames: Array<{
    id: string;
    gameType: string;
    status: string;
    winnerName: string | null;
    betAmount: string;
  }>;
}

interface GuildRoleItem {
  id: string;
  name: string;
  colorHex: string;
  position: number;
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
  driveUrl?: string | null;
  urlOrFileName?: string;
}

const ROLE_SLOTS: Array<{ key: keyof RoleConfigFields; label: string; description: string }> = [
  { key: 'founderRoleId', label: 'Founder', description: 'Full server & role config control' },
  { key: 'managementRoleId', label: 'Ops Lead', description: 'Control panel & module operations' },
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
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [summary, setSummary] = useState<MySummaryData | null>(null);
  const [bankMsg, setBankMsg] = useState<string | null>(null);
  const [cipherText, setCipherText] = useState('');
  const [cipherKey, setCipherKey] = useState('');
  const [cipherOut, setCipherOut] = useState<string | null>(null);

  const [leaderboard, setLeaderboard] = useState<LeaderboardData | null>(null);
  const [rolesData, setRolesData] = useState<{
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
      if (res.ok) setUser((await res.json()) as AuthUser);
      else setUser(null);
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
      if (user.isStaff) {
        const aRes = await fetch('/api/audit', { credentials: 'include' });
        if (aRes.ok) {
          const aData = (await aRes.json()) as { logs: AuditLogEntry[] };
          setAuditLogs(aData.logs ?? []);
        }
      }
    } else if (activeTab === 'me') {
      const res = await fetch('/api/me/summary', { credentials: 'include' });
      if (res.ok) setSummary((await res.json()) as MySummaryData);
    } else if (activeTab === 'leaderboard') {
      const res = await fetch('/api/economy/leaderboard', { credentials: 'include' });
      if (res.ok) setLeaderboard((await res.json()) as LeaderboardData);
    } else if (activeTab === 'roles' && user.isFounder) {
      const res = await fetch('/api/roles', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as { roles: GuildRoleItem[]; config: RoleConfigFields };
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

  const handleBankAction = async (action: 'daily' | 'work') => {
    setBankMsg(null);
    const res = await fetch('/api/me/bank', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const data = (await res.json()) as {
      success?: boolean;
      claimedAmount?: string;
      remainingSeconds?: number;
    };
    if (data.success) {
      setBankMsg(`Claimed +B$${data.claimedAmount}!`);
      void loadTabData();
    } else {
      setBankMsg(`On cooldown (${Math.ceil((data.remainingSeconds ?? 0) / 60)}m remaining).`);
    }
  };

  const handleCipher = async (action: 'encode' | 'decode') => {
    setCipherOut(null);
    const res = await fetch('/api/me/cipher', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, text: cipherText, key: cipherKey || undefined }),
    });
    const data = (await res.json()) as { output?: string; error?: string };
    setCipherOut(res.ok ? (data.output ?? '') : `Error: ${data.error ?? 'Failed'}`);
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
      const data = (await res.json()) as { warnings?: string[]; error?: string };
      if (!res.ok) setRoleStatus({ type: 'err', text: data.error ?? 'Save failed.' });
      else if (data.warnings?.length)
        setRoleStatus({ type: 'warn', text: `Saved with warning: ${data.warnings.join(' ')}` });
      else setRoleStatus({ type: 'ok', text: 'Role mappings saved.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewResource = async (resourceId: string, action: 'approve' | 'reject') => {
    setBusyAction(resourceId);
    try {
      const reason =
        action === 'reject'
          ? window.prompt('Rejection reason:', 'Does not meet guidelines') ?? 'Rejected by staff'
          : undefined;
      const res = await fetch(`/api/resources/${encodeURIComponent(resourceId)}/review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason }),
      });
      if (res.ok) setPendingResources((prev) => prev.filter((r) => r.id !== resourceId));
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
          <h1 className="text-2xl font-bold text-white">Chancellor Shiba</h1>
          <p className="mt-1 text-sm font-medium text-[#5865f2]">IITJ BS Control Center</p>
          <p className="mt-4 text-sm text-[#b5bac1]">
            Sign in with Discord to access bot modules, command permissions, message builders,
            and your student portal.
          </p>
          <a
            href="/api/auth/login"
            className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-[#5865f2] px-5 py-3 text-sm font-semibold text-white hover:bg-[#4752c4]"
          >
            Login with Discord
          </a>
        </div>
      </div>
    );
  }

  const isControlAdmin = user.tier === 'founder' || user.tier === 'management';
  const navItems: Array<{
    id: TabId;
    label: string;
    icon: typeof Activity;
    badge?: string;
    visible: boolean;
  }> = [
    { id: 'overview', label: 'Overview', icon: Activity, visible: true },
    { id: 'commands', label: 'Commands', icon: Sliders, badge: '47+', visible: isControlAdmin },
    { id: 'console', label: 'Bot Console', icon: Terminal, visible: isControlAdmin },
    { id: 'messages', label: 'Messages', icon: MessageSquarePlus, visible: isControlAdmin },
    { id: 'modules', label: 'Modules', icon: Layers, visible: isControlAdmin },
    { id: 'roles', label: 'Roles', icon: Shield, visible: user.isFounder },
    { id: 'members', label: 'Members', icon: Users, visible: isControlAdmin },
    { id: 'resources', label: 'Review Queue', icon: BookOpen, visible: user.isStaff },
    { id: 'me', label: 'Student Portal', icon: User, visible: true },
    { id: 'leaderboard', label: 'Leaderboard', icon: Trophy, visible: true },
  ];

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#1e1f22] text-[#f2f3f5]">
      <aside className="w-full md:w-64 bg-[#2b2d31] border-b md:border-b-0 md:border-r border-[#3f4147] flex flex-col justify-between p-4">
        <div>
          <div className="flex items-center gap-3 px-2 py-3 mb-4 border-b border-[#3f4147]">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#5865f2] text-white font-bold">
              CS
            </div>
            <div>
              <div className="text-sm font-bold text-white">Chancellor Shiba</div>
              <div className="text-xs text-[#949ba4]">Sapphire Control Panel</div>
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
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition ${
                      active
                        ? 'bg-[#5865f2] text-white'
                        : 'text-[#b5bac1] hover:bg-[#35373c] hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {item.badge && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1e1f22]/70 text-[#dbdee1]">
                        {item.badge}
                      </span>
                    )}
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
            onClick={async () => {
              await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
              setUser(null);
            }}
            className="p-2 rounded-lg text-[#949ba4] hover:text-white hover:bg-[#35373c]"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      <main className="flex-1 p-6 md:p-8 overflow-y-auto">
        {activeTab === 'overview' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-white">Control Panel Overview</h2>
                <p className="text-sm text-[#949ba4]">Live bot health, telemetry, and audit trail</p>
              </div>
              <span
                className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${
                  overview?.botOnline
                    ? 'bg-[#23a559]/20 text-[#23a559] border border-[#23a559]/40'
                    : 'bg-[#da373c]/20 text-[#da373c] border border-[#da373c]/40'
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-current" />
                {overview?.botOnline ? 'Bot Online' : 'Connecting'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <MetricCard label="Uptime" value={overview ? formatUptime(overview.uptimeSeconds) : '—'} />
              <MetricCard label="Gateway Ping" value={overview ? `${overview.gatewayPingMs} ms` : '—'} />
              <MetricCard label="Members" value={overview ? String(overview.memberCount) : '—'} />
              <MetricCard label="Total B$ Supply" value={overview ? `B$${overview.totalBucksSupply}` : '—'} />
            </div>

            {user.isStaff && (
              <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5">
                <h3 className="text-base font-semibold text-white mb-3">Recent Audit Activity</h3>
                {auditLogs.length === 0 ? (
                  <p className="text-xs text-[#949ba4]">No dashboard audit events recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {auditLogs.slice(0, 10).map((log) => (
                      <div
                        key={log.id}
                        className="flex flex-wrap items-center justify-between rounded-lg bg-[#1e1f22] px-3 py-2 text-xs"
                      >
                        <span>
                          <strong className="text-white">{log.actorTag}</strong> —{' '}
                          <span className="text-[#5865f2]">{log.action}</span>{' '}
                          {log.target && <span className="text-[#b5bac1]">({log.target})</span>}
                        </span>
                        <span className="text-[#949ba4]">
                          {new Date(log.createdAt).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'commands' && isControlAdmin && <CommandsTab />}
        {activeTab === 'console' && isControlAdmin && <ConsoleTab />}
        {activeTab === 'messages' && isControlAdmin && <MessagesTab />}
        {activeTab === 'modules' && isControlAdmin && <ModulesTab />}
        {activeTab === 'members' && isControlAdmin && <MembersTab />}

        {activeTab === 'roles' && user.isFounder && (
          <div className="space-y-5 max-w-3xl">
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-bold text-white">Role Configuration</h2>
              <button
                onClick={() => void handleSaveRoles()}
                disabled={busyAction === 'save-roles'}
                className="rounded-lg bg-[#5865f2] px-4 py-2 text-sm font-semibold text-white"
              >
                {busyAction === 'save-roles' ? 'Saving...' : 'Save Mappings'}
              </button>
            </div>
            {roleStatus && (
              <div className="rounded-lg bg-[#2b2d31] border border-[#3f4147] px-4 py-2 text-sm text-[#23a559]">
                {roleStatus.text}
              </div>
            )}
            <div className="space-y-2">
              {ROLE_SLOTS.map((slot) => {
                const selectedId = roleDraft?.[slot.key] ?? '';
                const selectedRole = rolesData?.roles.find((r) => r.id === selectedId);
                return (
                  <div
                    key={slot.key}
                    className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <div className="font-semibold text-white text-sm">{slot.label}</div>
                      <div className="text-xs text-[#949ba4]">{slot.description}</div>
                      {selectedRole?.aboveBot && (
                        <div className="mt-1 inline-flex items-center gap-1 text-xs text-[#f0b232]">
                          <AlertTriangle className="h-3.5 w-3.5" /> Above bot highest role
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
                          @{role.name}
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
            <h2 className="text-2xl font-bold text-white">Resource Review Queue</h2>
            {pendingResources.length === 0 ? (
              <p className="text-sm text-[#949ba4]">No pending resource submissions.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {pendingResources.map((r) => (
                  <div key={r.id} className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4 space-y-3">
                    <div className="text-xs font-semibold text-[#5865f2]">
                      {r.subjectCode} • {r.category}
                    </div>
                    <div className="font-bold text-white">{r.title}</div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => void handleReviewResource(r.id, 'approve')}
                        disabled={busyAction === r.id}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded bg-[#23a559] py-2 text-xs font-semibold text-white"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve
                      </button>
                      <button
                        onClick={() => void handleReviewResource(r.id, 'reject')}
                        disabled={busyAction === r.id}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded bg-[#da373c] py-2 text-xs font-semibold text-white"
                      >
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'me' && (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-white">Student Portal</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <MetricCard
                label="Wallet Balance"
                value={summary ? `B$${summary.walletBalance}` : '—'}
                icon={<Coins className="h-4 w-4 text-[#f0b232]" />}
              />
              <MetricCard
                label="Games Won / Played"
                value={summary ? `${summary.gameStats.gamesWon} / ${summary.gameStats.gamesPlayed}` : '—'}
                icon={<Gamepad2 className="h-4 w-4 text-[#5865f2]" />}
              />
              <MetricCard
                label="Win Streak (Best)"
                value={summary ? `${summary.gameStats.currentStreak} (${summary.gameStats.bestStreak})` : '—'}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">Bucks Quick Actions</h3>
                <div className="flex gap-2">
                  <button
                    onClick={() => void handleBankAction('daily')}
                    className="rounded-lg bg-[#5865f2] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Claim Daily B$
                  </button>
                  <button
                    onClick={() => void handleBankAction('work')}
                    className="rounded-lg bg-[#23a559] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Do Work Shift
                  </button>
                </div>
                {bankMsg && <div className="text-xs text-[#f0b232]">{bankMsg}</div>}
              </div>

              <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#5865f2]" /> Cipher Studio
                </h3>
                <input
                  value={cipherText}
                  onChange={(e) => setCipherText(e.target.value)}
                  placeholder="Plaintext or SB1:... payload"
                  className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-xs text-white"
                />
                <input
                  value={cipherKey}
                  onChange={(e) => setCipherKey(e.target.value)}
                  placeholder="Optional key"
                  className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-xs text-white"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => void handleCipher('encode')}
                    className="rounded bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Encode
                  </button>
                  <button
                    onClick={() => void handleCipher('decode')}
                    className="rounded bg-[#35373c] px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Decode
                  </button>
                </div>
                {cipherOut && (
                  <div className="rounded bg-[#1e1f22] p-2.5 font-mono text-xs break-all text-[#dbdee1]">
                    {cipherOut}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'leaderboard' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-2">
              <h2 className="text-lg font-bold text-white mb-2">Bucks Leaderboard</h2>
              {(leaderboard?.leaderboard ?? []).map((e) => (
                <div
                  key={e.userId}
                  className="flex justify-between rounded bg-[#1e1f22] px-3 py-2 text-xs"
                >
                  <span>
                    #{e.rank} {e.displayName}
                  </span>
                  <span className="text-[#f0b232] font-semibold">B${e.walletBalance}</span>
                </div>
              ))}
            </div>
            <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-2">
              <h2 className="text-lg font-bold text-white mb-2">Recent Arcade Matches</h2>
              {(leaderboard?.recentGames ?? []).map((g) => (
                <div key={g.id} className="rounded bg-[#1e1f22] px-3 py-2 text-xs">
                  <span className="uppercase text-[#5865f2] font-semibold">{g.gameType}</span> —{' '}
                  {g.winnerName ? `Winner: ${g.winnerName}` : g.status}
                </div>
              ))}
            </div>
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
      <div className="flex items-center justify-between text-xs text-[#949ba4]">
        <span>{label}</span>
        {icon}
      </div>
      <div className="mt-2 text-xl font-bold text-white">{value}</div>
    </div>
  );
}
