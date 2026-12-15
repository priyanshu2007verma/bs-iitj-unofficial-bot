import { useCallback, useEffect, useState } from 'react';
import { Award, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { GuildChannelBrief, GuildRoleBrief, ToastItem } from '../types';

interface XpConfigItem {
  enabled: boolean;
  messageXpMin: number;
  messageXpMax: number;
  messageCooldownSeconds: number;
  voiceXpPerMinute: number;
  levelUpChannelId: string | null;
  leaderboardChannelId: string | null;
  stickyLeaderboard: boolean;
}

interface XpLeaderboardRow {
  rank: number;
  userId: string;
  totalXp: number;
  level: number;
  chatXp: number;
  voiceXp: number;
  bountyXp: number;
}

interface RoleRewardItem {
  level: number;
  roleId: string;
  label: string | null;
}

export function LevelsPage({
  isControlAdmin,
  onToast,
}: {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<XpConfigItem | null>(null);
  const [leaderboard, setLeaderboard] = useState<XpLeaderboardRow[]>([]);
  const [roleRewards, setRoleRewards] = useState<RoleRewardItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [newRewardLevel, setNewRewardLevel] = useState(5);
  const [newRewardRoleId, setNewRewardRoleId] = useState('');
  const [adjustUserId, setAdjustUserId] = useState('');
  const [adjustOp, setAdjustOp] = useState<'grant' | 'set' | 'reset'>('grant');
  const [adjustAmount, setAdjustAmount] = useState(100);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/levels', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        config: XpConfigItem;
        leaderboard: XpLeaderboardRow[];
        roleRewards: RoleRewardItem[];
        channels: GuildChannelBrief[];
        roles: GuildRoleBrief[];
      };
      setConfig(data.config);
      setLeaderboard(data.leaderboard ?? []);
      setRoleRewards(data.roleRewards ?? []);
      setChannels(data.channels ?? []);
      setRoles(data.roles ?? []);
      if (!newRewardRoleId && data.roles?.[0]) setNewRewardRoleId(data.roles[0].id);
    } finally {
      setLoading(false);
    }
  }, [newRewardRoleId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveConfig = async () => {
    if (!config) return;
    setBusy(true);
    try {
      const res = await fetch('/api/levels/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: config.enabled,
          messageXpMin: Number(config.messageXpMin),
          messageXpMax: Number(config.messageXpMax),
          messageCooldownSeconds: Number(config.messageCooldownSeconds),
          voiceXpPerMinute: Number(config.voiceXpPerMinute),
          levelUpChannelId: config.levelUpChannelId || null,
          leaderboardChannelId: config.leaderboardChannelId || null,
          stickyLeaderboard: config.stickyLeaderboard,
        }),
      });
      const data = (await res.json()) as { config?: XpConfigItem; error?: string };
      if (!res.ok) {
        onToast({ type: 'error', title: 'Failed to Save XP Config', description: data.error });
        return;
      }
      if (data.config) setConfig(data.config);
      onToast({ type: 'success', title: 'XP & Level Config Saved' });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshPanel = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/levels/refresh-panel', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json()) as { ok?: boolean };
      onToast({
        type: data.ok ? 'success' : 'info',
        title: data.ok ? 'Live XP Leaderboard Refreshed' : 'Deploy panel via /xp deploy-panel first',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddRoleReward = async () => {
    if (!newRewardRoleId || newRewardLevel < 1) return;
    setBusy(true);
    try {
      const res = await fetch('/api/levels/role-rewards', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: Number(newRewardLevel), roleId: newRewardRoleId }),
      });
      if (res.ok) {
        onToast({ type: 'success', title: `Added Level ${newRewardLevel} Role Reward` });
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRoleReward = async (level: number) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/levels/role-rewards/${level}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        onToast({ type: 'info', title: `Removed Level ${level} Role Reward` });
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAdjustXp = async () => {
    if (!/^\d{17,20}$/.test(adjustUserId.trim())) {
      onToast({ type: 'error', title: 'Enter a valid Discord User ID' });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/levels/adjust', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: adjustUserId.trim(),
          operation: adjustOp,
          amount: Number(adjustAmount),
        }),
      });
      if (res.ok) {
        onToast({ type: 'success', title: `XP ${adjustOp} applied` });
        setAdjustUserId('');
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading && !config) {
    return <div className="text-xs text-[#71717A]">Loading XP &amp; Levels...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
          <Award className="h-4 w-4 text-cyan-400" />
          <span>Unified Progression Engine • Chat, Voice &amp; Bounties</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            disabled={busy}
            onClick={() => void handleRefreshPanel()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-3 py-1.5 text-xs font-semibold text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh Live XP Board
          </button>
          <button
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
          >
            Reload
          </button>
        </div>
      </div>

      {isControlAdmin && config && (
        <div className="obsidian-card rounded-xl p-5 space-y-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            XP Rates, Cooldowns &amp; Channel Routing
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Chat Min XP</label>
              <input
                type="number"
                value={config.messageXpMin}
                onChange={(e) => setConfig({ ...config, messageXpMin: Number(e.target.value) })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Chat Max XP</label>
              <input
                type="number"
                value={config.messageXpMax}
                onChange={(e) => setConfig({ ...config, messageXpMax: Number(e.target.value) })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Cooldown (s)</label>
              <input
                type="number"
                value={config.messageCooldownSeconds}
                onChange={(e) =>
                  setConfig({ ...config, messageCooldownSeconds: Number(e.target.value) })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Voice XP / Min</label>
              <input
                type="number"
                value={config.voiceXpPerMinute}
                onChange={(e) =>
                  setConfig({ ...config, voiceXpPerMinute: Number(e.target.value) })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Level-Up Channel</label>
              <select
                value={config.levelUpChannelId ?? ''}
                onChange={(e) =>
                  setConfig({ ...config, levelUpChannelId: e.target.value || null })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">Trigger Channel (Default)</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Live XP Leaderboard Channel</label>
              <select
                value={config.leaderboardChannelId ?? ''}
                onChange={(e) =>
                  setConfig({ ...config, leaderboardChannelId: e.target.value || null })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">Not Set</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap gap-5">
              <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                />
                Enable Passive Chat &amp; Voice XP
              </label>
              <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.stickyLeaderboard}
                  onChange={(e) => setConfig({ ...config, stickyLeaderboard: e.target.checked })}
                />
                Sticky Bottom XP Leaderboard
              </label>
            </div>
            <button
              disabled={busy}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-2 text-xs font-semibold text-white"
            >
              <Save className="h-3.5 w-3.5" /> Save XP Config
            </button>
          </div>
        </div>
      )}

      {isControlAdmin && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          {/* Milestone Role Rewards */}
          <div className="obsidian-card rounded-xl p-5 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
              Level Milestone Role Rewards
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={200}
                value={newRewardLevel}
                onChange={(e) => setNewRewardLevel(Number(e.target.value))}
                className="obsidian-input w-20 rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
              />
              <select
                value={newRewardRoleId}
                onChange={(e) => setNewRewardRoleId(e.target.value)}
                className="obsidian-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    @{r.name}
                  </option>
                ))}
              </select>
              <button
                disabled={busy}
                onClick={() => void handleAddRoleReward()}
                className="inline-flex items-center gap-1 rounded-lg bg-[#18181C] border border-white/[0.12] px-3 py-1.5 text-xs font-medium text-white"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
            <div className="space-y-1.5">
              {roleRewards.map((rw) => (
                <div
                  key={rw.level}
                  className="flex items-center justify-between rounded-lg bg-[#09090B] border border-white/[0.06] px-3 py-2 text-xs"
                >
                  <span>
                    <strong className="text-cyan-400">LVL {rw.level}</strong> →{' '}
                    <span className="font-mono text-[#E4E4E7]">{rw.roleId}</span>
                  </span>
                  <button
                    onClick={() => void handleDeleteRoleReward(rw.level)}
                    className="text-[#71717A] hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Manual XP Adjustment */}
          <div className="obsidian-card rounded-xl p-5 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
              Manual XP Grant / Set / Reset
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                value={adjustUserId}
                onChange={(e) => setAdjustUserId(e.target.value)}
                placeholder="Discord User ID"
                className="obsidian-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
              <select
                value={adjustOp}
                onChange={(e) => setAdjustOp(e.target.value as 'grant' | 'set' | 'reset')}
                className="obsidian-input rounded-lg px-2.5 py-1.5 text-xs"
              >
                <option value="grant">Grant (+XP)</option>
                <option value="set">Set Exact XP</option>
                <option value="reset">Reset to 0</option>
              </select>
              <input
                type="number"
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(Number(e.target.value))}
                disabled={adjustOp === 'reset'}
                className="obsidian-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
              />
            </div>
            <button
              disabled={busy}
              onClick={() => void handleAdjustXp()}
              className="rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-1.5 text-xs font-semibold text-white"
            >
              Apply XP Adjustment
            </button>
          </div>
        </div>
      )}

      {/* Live Unified XP Leaderboard */}
      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/60 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-3 px-4">Rank</th>
                <th className="py-3 px-4">Member ID</th>
                <th className="py-3 px-4">Level</th>
                <th className="py-3 px-4">Total XP</th>
                <th className="py-3 px-4">Bounties / Chat / Voice</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] tabular-nums">
              {leaderboard.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 px-4 text-center text-[#71717A]">
                    No XP records yet.
                  </td>
                </tr>
              ) : (
                leaderboard.map((row) => (
                  <tr key={row.userId} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4 font-mono text-white">
                      #{String(row.rank).padStart(2, '0')}
                    </td>
                    <td className="py-3 px-4 font-mono text-[#E4E4E7]">{row.userId}</td>
                    <td className="py-3 px-4 font-semibold text-cyan-400">LVL {row.level}</td>
                    <td className="py-3 px-4 font-semibold text-white">
                      {row.totalXp.toLocaleString()} XP
                    </td>
                    <td className="py-3 px-4 text-[#A1A1AA]">
                      {row.bountyXp} / {row.chatXp} / {row.voiceXp}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
