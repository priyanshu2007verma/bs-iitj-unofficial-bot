import { useCallback, useEffect, useState } from 'react';
import { Check, ExternalLink, RefreshCw, Rocket, Save, Trash2 } from 'lucide-react';
import type { GuildChannelBrief, ToastItem } from '../types';

interface ProjectConfigItem {
  channelId: string;
  xpReward: number;
  bucksReward: number;
  cooldownHours: number;
  requireApproval: boolean;
  stickyLauncher: boolean;
}

interface ProjectShowcaseItem {
  id: number;
  userId: string;
  title: string;
  stack: string;
  projectUrl: string;
  githubStars: number | null;
  githubLanguage: string | null;
  status: 'pending' | 'published' | 'rejected';
  upvotesCount: number;
  rewardsGranted: boolean;
  xpAwarded: number;
  bucksAwarded: number;
  createdAt: string;
}

const STATUS_BADGE: Record<string, string> = {
  published: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

export function ProjectsPage({
  isControlAdmin,
  onToast,
}: {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<ProjectConfigItem | null>(null);
  const [projects, setProjects] = useState<ProjectShowcaseItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/projects', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        config: ProjectConfigItem | null;
        projects: ProjectShowcaseItem[];
        channels: GuildChannelBrief[];
      };
      setConfig(
        data.config ?? {
          channelId: data.channels?.[0]?.id ?? '',
          xpReward: 150,
          bucksReward: 60,
          cooldownHours: 168,
          requireApproval: false,
          stickyLauncher: true,
        },
      );
      setProjects(data.projects ?? []);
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
      const res = await fetch('/api/projects/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: config.channelId || undefined,
          xpReward: Number(config.xpReward),
          bucksReward: Number(config.bucksReward),
          cooldownHours: Number(config.cooldownHours),
          requireApproval: config.requireApproval,
          stickyLauncher: config.stickyLauncher,
        }),
      });
      const data = (await res.json()) as { config?: ProjectConfigItem; error?: string };
      if (!res.ok) {
        onToast({ type: 'error', title: 'Failed to Save Config', description: data.error });
        return;
      }
      if (data.config) setConfig(data.config);
      onToast({ type: 'success', title: 'Project Showcase Config Saved' });
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (id: number) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${id}/approve`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        onToast({ type: 'success', title: `Approved Build #${id}` });
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        onToast({ type: 'info', title: `Deleted Build #${id}` });
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading && !config) {
    return <div className="text-xs text-[#71717A]">Loading Project Showcase...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
          <Rocket className="h-4 w-4 text-cyan-400" />
          <span>{projects.length} Submitted Build(s)</span>
        </div>
        <button
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {isControlAdmin && config && (
        <div className="obsidian-card rounded-xl p-5 space-y-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Showcase Bounties, Cooldown &amp; Launcher Rules
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Showcase Channel</label>
              <select
                value={config.channelId}
                onChange={(e) => setConfig({ ...config, channelId: e.target.value })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">XP Bounty</label>
              <input
                type="number"
                min={0}
                value={config.xpReward}
                onChange={(e) => setConfig({ ...config, xpReward: Number(e.target.value) })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Bucks (B$) Bounty</label>
              <input
                type="number"
                min={0}
                value={config.bucksReward}
                onChange={(e) => setConfig({ ...config, bucksReward: Number(e.target.value) })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Cooldown (Hours)</label>
              <input
                type="number"
                min={0}
                value={config.cooldownHours}
                onChange={(e) => setConfig({ ...config, cooldownHours: Number(e.target.value) })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="flex flex-wrap gap-5">
              <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.requireApproval}
                  onChange={(e) => setConfig({ ...config, requireApproval: e.target.checked })}
                />
                Require Staff Approval
              </label>
              <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.stickyLauncher}
                  onChange={(e) => setConfig({ ...config, stickyLauncher: e.target.checked })}
                />
                Sticky Bottom Launcher
              </label>
            </div>
            <button
              disabled={busy}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-2 text-xs font-semibold text-white"
            >
              <Save className="h-3.5 w-3.5" /> Save Config
            </button>
          </div>
        </div>
      )}

      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/60 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-3 px-4">Build</th>
                <th className="py-3 px-4">Builder</th>
                <th className="py-3 px-4">Stack / GitHub</th>
                <th className="py-3 px-4">Upvotes</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {projects.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-4 text-center text-[#71717A]">
                    No projects submitted yet.
                  </td>
                </tr>
              ) : (
                projects.map((p) => (
                  <tr key={p.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4">
                      <a
                        href={p.projectUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-white hover:text-cyan-400"
                      >
                        #{p.id} {p.title} <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                    <td className="py-3 px-4 font-mono text-[#A1A1AA]">{p.userId}</td>
                    <td className="py-3 px-4 text-[#D4D4D8]">
                      {p.stack}
                      {p.githubStars !== null ? ` · ★ ${p.githubStars}` : ''}
                    </td>
                    <td className="py-3 px-4 tabular-nums text-white">{p.upvotesCount}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase ${
                          STATUS_BADGE[p.status] ?? ''
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        {p.status === 'pending' && (
                          <button
                            disabled={busy}
                            onClick={() => void handleApprove(p.id)}
                            className="text-emerald-400 hover:text-emerald-300"
                            aria-label="Approve project"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {isControlAdmin && (
                          <button
                            disabled={busy}
                            onClick={() => void handleDelete(p.id)}
                            className="text-[#71717A] hover:text-rose-400"
                            aria-label="Delete project"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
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
