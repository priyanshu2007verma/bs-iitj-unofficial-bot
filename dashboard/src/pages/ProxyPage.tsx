import { useCallback, useEffect, useState } from 'react';
import { Check, RefreshCw, Save, Scale, X } from 'lucide-react';
import type { GuildChannelBrief, ToastItem } from '../types';

interface ProxyConfig {
  guildId: string;
  boardChannelId: string | null;
  appealChannelId: string | null;
  dailyRequestLimit: number;
  dailyClaimLimit: number;
  noShowPenalty: number;
  completedReward: number;
}

interface ProxyRequestItem {
  id: number;
  requesterId: string;
  proxyUserId: string | null;
  course: string;
  slotLabel: string;
  scheduledFor: string | null;
  status: 'open' | 'claimed' | 'completed' | 'no_show' | 'cancelled';
  createdAt: string;
}

interface ProxyAppealItem {
  id: number;
  requestId: number;
  appellantId: string;
  reason: string;
  proofUrl: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy: string | null;
  reviewNote: string | null;
  createdAt: string;
}

interface ProxyStatItem {
  userId: string;
  reliabilityScore: number;
  completedCount: number;
  noShowCount: number;
  requestsCount: number;
}

const STATUS_BADGE: Record<string, string> = {
  open: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  claimed: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  completed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  no_show: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  cancelled: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

export function ProxyPage({
  isControlAdmin,
  onToast,
}: {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<ProxyConfig | null>(null);
  const [requests, setRequests] = useState<ProxyRequestItem[]>([]);
  const [appeals, setAppeals] = useState<ProxyAppealItem[]>([]);
  const [stats, setStats] = useState<ProxyStatItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/proxy', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        config: ProxyConfig;
        requests: ProxyRequestItem[];
        appeals: ProxyAppealItem[];
        stats: ProxyStatItem[];
        channels: GuildChannelBrief[];
      };
      setConfig(data.config);
      setRequests(data.requests ?? []);
      setAppeals(data.appeals ?? []);
      setStats(data.stats ?? []);
      setChannels(data.channels ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveConfig = async () => {
    if (!config) return;
    setBusy(true);
    try {
      const res = await fetch('/api/proxy/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardChannelId: config.boardChannelId || null,
          appealChannelId: config.appealChannelId || null,
          dailyRequestLimit: Number(config.dailyRequestLimit),
          dailyClaimLimit: Number(config.dailyClaimLimit),
          noShowPenalty: Number(config.noShowPenalty),
          completedReward: Number(config.completedReward),
        }),
      });
      const data = (await res.json()) as { config?: ProxyConfig; error?: string };
      if (!res.ok) {
        onToast({
          type: 'error',
          title: 'Failed to Save Config',
          description: data.error ?? 'Unknown error',
        });
        return;
      }
      if (data.config) setConfig(data.config);
      onToast({ type: 'success', title: 'Proxy Configuration Saved' });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewAppeal = async (appealId: number, decision: 'approved' | 'rejected') => {
    setBusy(true);
    try {
      const res = await fetch(`/api/proxy/appeals/${appealId}/review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast({
          type: 'error',
          title: 'Appeal Review Failed',
          description: data.error ?? 'Unknown error',
        });
        return;
      }
      onToast({
        type: decision === 'approved' ? 'success' : 'info',
        title: `Appeal #${appealId} ${decision === 'approved' ? 'Approved' : 'Rejected'}`,
        description:
          decision === 'approved' ? 'Reliability score restored.' : 'Penalty remains active.',
      });
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  if (loading && !config) {
    return <div className="text-xs text-[#71717A]">Loading Proxy System telemetry...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
          <Scale className="h-4 w-4 text-indigo-400" />
          <span>
            {requests.length} Requests • {appeals.filter((a) => a.status === 'pending').length}{' '}
            Pending Appeals • {stats.length} Tracked Members
          </span>
        </div>
        <button
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] hover:border-white/[0.2] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* Config */}
      {isControlAdmin && config && (
        <div className="obsidian-card rounded-xl p-5 space-y-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Board, Appeal Routing & Scoring Rules
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Proxy Board Channel</label>
              <select
                value={config.boardChannelId ?? ''}
                onChange={(e) =>
                  setConfig({ ...config, boardChannelId: e.target.value || null })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">Command Channel (Default)</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Appeal Review Channel</label>
              <select
                value={config.appealChannelId ?? ''}
                onChange={(e) =>
                  setConfig({ ...config, appealChannelId: e.target.value || null })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">Board / Current Channel</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Daily Req Limit</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={config.dailyRequestLimit}
                  onChange={(e) =>
                    setConfig({ ...config, dailyRequestLimit: Number(e.target.value) })
                  }
                  className="obsidian-input w-full rounded-lg px-2.5 py-2 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Daily Claim Limit</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={config.dailyClaimLimit}
                  onChange={(e) =>
                    setConfig({ ...config, dailyClaimLimit: Number(e.target.value) })
                  }
                  className="obsidian-input w-full rounded-lg px-2.5 py-2 text-xs tabular-nums"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">No-Show Penalty (pts)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={config.noShowPenalty}
                onChange={(e) =>
                  setConfig({ ...config, noShowPenalty: Number(e.target.value) })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Completed Reward (pts)</label>
              <input
                type="number"
                min={0}
                max={50}
                value={config.completedReward}
                onChange={(e) =>
                  setConfig({ ...config, completedReward: Number(e.target.value) })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <button
                disabled={busy}
                onClick={() => void handleSaveConfig()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-2 text-xs font-semibold text-white transition"
              >
                <Save className="h-3.5 w-3.5" /> Save Proxy Config
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Appeals Queue */}
      <div className="obsidian-card rounded-xl p-5 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
          No-Show Appeals Queue
        </div>
        {appeals.length === 0 ? (
          <p className="text-xs text-[#71717A]">No proxy appeals submitted yet.</p>
        ) : (
          <div className="space-y-2.5">
            {appeals.map((a) => (
              <div
                key={a.id}
                className="rounded-lg bg-[#09090B] border border-white/[0.07] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-white font-semibold">
                      Appeal #{a.id} • Request #{a.requestId}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase ${
                        STATUS_BADGE[a.status] ?? ''
                      }`}
                    >
                      {a.status}
                    </span>
                  </div>
                  <div className="text-xs text-[#D4D4D8]">{a.reason}</div>
                  <div className="text-[11px] text-[#71717A] font-mono">
                    Appellant: {a.appellantId}
                    {a.proofUrl ? ` • Proof: ${a.proofUrl}` : ''}
                  </div>
                </div>

                {a.status === 'pending' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      disabled={busy}
                      onClick={() => void handleReviewAppeal(a.id, 'approved')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 px-3 py-1.5 text-xs font-medium text-emerald-300"
                    >
                      <Check className="h-3.5 w-3.5" /> Approve
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => void handleReviewAppeal(a.id, 'rejected')}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 border border-rose-500/30 hover:bg-rose-500/25 px-3 py-1.5 text-xs font-medium text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Requests & Reliability Stats */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="obsidian-card rounded-xl p-5 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Recent Proxy Requests
          </div>
          {requests.length === 0 ? (
            <p className="text-xs text-[#71717A]">No proxy requests recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {requests.map((r) => (
                <div
                  key={r.id}
                  className="rounded-lg bg-[#09090B] border border-white/[0.06] px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">
                      #{r.id} {r.course} — {r.slotLabel}
                    </div>
                    <div className="text-[11px] text-[#71717A] font-mono">
                      Req: {r.requesterId} • Claimer: {r.proxyUserId ?? 'None'}
                    </div>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase shrink-0 ${
                      STATUS_BADGE[r.status] ?? ''
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Member Reliability Scores
          </div>
          {stats.length === 0 ? (
            <p className="text-xs text-[#71717A]">No member stats recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {stats.map((s) => (
                <div
                  key={s.userId}
                  className="rounded-lg bg-[#09090B] border border-white/[0.06] px-3 py-2 flex items-center justify-between text-xs tabular-nums"
                >
                  <span className="font-mono text-[#E4E4E7]">{s.userId}</span>
                  <div className="flex items-center gap-3">
                    <span className="text-emerald-400">+{s.completedCount}</span>
                    <span className="text-rose-400">-{s.noShowCount}</span>
                    <span className="font-semibold text-white">{s.reliabilityScore}/100</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
