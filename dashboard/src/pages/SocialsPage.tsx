import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Globe, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { GuildRoleBrief, ToastItem } from '../types';

interface SocialProfileItem {
  userId: string;
  githubUsername: string | null;
  githubUrl: string | null;
  githubAvatarUrl: string | null;
  githubName: string | null;
  githubPublicRepos: number | null;
  githubFollowers: number | null;
  linkedinSlug: string | null;
  linkedinUrl: string | null;
  headline: string | null;
  updatedAt: string;
}

interface SocialPanelConfig {
  channelId: string;
  githubMessageId: string | null;
  linkedinMessageId: string | null;
  targetRoleId: string | null;
  announceNewLinks: boolean;
  stickyBottom?: boolean;
}

export function SocialsPage({
  isControlAdmin,
  onToast,
}: {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [profiles, setProfiles] = useState<SocialProfileItem[]>([]);
  const [panelConfig, setPanelConfig] = useState<SocialPanelConfig | null>(null);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [targetRoleId, setTargetRoleId] = useState('');
  const [announceNewLinks, setAnnounceNewLinks] = useState(true);
  const [stickyBottom, setStickyBottom] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/socials', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        profiles: SocialProfileItem[];
        panelConfig: SocialPanelConfig | null;
        roles: GuildRoleBrief[];
      };
      setProfiles(data.profiles ?? []);
      setPanelConfig(data.panelConfig ?? null);
      setRoles(data.roles ?? []);
      if (data.panelConfig) {
        setTargetRoleId(data.panelConfig.targetRoleId ?? '');
        setAnnounceNewLinks(data.panelConfig.announceNewLinks !== false);
        setStickyBottom(data.panelConfig.stickyBottom !== false);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveConfig = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/socials/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetRoleId: targetRoleId || null,
          announceNewLinks,
          stickyBottom,
        }),
      });
      const data = (await res.json()) as { panelConfig?: SocialPanelConfig; error?: string };
      if (!res.ok) {
        onToast({
          type: 'error',
          title: 'Failed to Update Config',
          description: data.error ?? 'Deploy panels first with /socials deploy-panels.',
        });
        return;
      }
      if (data.panelConfig) setPanelConfig(data.panelConfig);
      onToast({ type: 'success', title: 'Directory Config Updated' });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshPanels = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/socials/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json()) as { ok?: boolean; enrichedCount?: number; error?: string };
      if (!res.ok) {
        onToast({ type: 'error', title: 'Refresh Failed', description: data.error ?? 'Unknown error' });
        return;
      }
      onToast({
        type: data.ok ? 'success' : 'info',
        title: data.ok ? 'Live Panels Refreshed' : 'No Panels Deployed Yet',
        description:
          typeof data.enrichedCount === 'number'
            ? `Re-enriched ${data.enrichedCount} GitHub profile(s).`
            : undefined,
      });
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (userId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/socials/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        onToast({ type: 'info', title: `Removed profile for ${userId}` });
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading && profiles.length === 0) {
    return <div className="text-xs text-[#71717A]">Loading Socials Directory...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
          <Globe className="h-4 w-4 text-cyan-400" />
          <span>
            {profiles.length} Linked Member(s) •{' '}
            {panelConfig
              ? `Live Channel: ${panelConfig.channelId}`
              : 'Run /socials deploy-panels in Discord'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            disabled={busy}
            onClick={() => void handleRefreshPanels()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-3 py-1.5 text-xs font-semibold text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Re-Enrich &amp; Refresh Embeds
          </button>
          <button
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
          >
            Reload
          </button>
        </div>
      </div>

      {isControlAdmin && panelConfig && (
        <div className="obsidian-card rounded-xl p-5 flex flex-wrap items-end justify-between gap-4">
          <div className="flex-1 min-w-[220px]">
            <label className="block text-xs text-[#A1A1AA] mb-1">
              Target Role (Shown on Panels &amp; Mentioned on New Entry)
            </label>
            <select
              value={targetRoleId}
              onChange={(e) => setTargetRoleId(e.target.value)}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="">All Members (No Role Ping)</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  @{r.name}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-[#E4E4E7] pb-2 cursor-pointer">
            <input
              type="checkbox"
              checked={announceNewLinks}
              onChange={(e) => setAnnounceNewLinks(e.target.checked)}
            />
            Announce &amp; Ping Role on New Profile
          </label>
          <label className="flex items-center gap-2 text-xs text-[#E4E4E7] pb-2 cursor-pointer">
            <input
              type="checkbox"
              checked={stickyBottom}
              onChange={(e) => setStickyBottom(e.target.checked)}
            />
            Sticky Panels at Channel Bottom
          </label>
          <button
            disabled={busy}
            onClick={() => void handleSaveConfig()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.12] hover:border-white/[0.24] px-4 py-2 text-xs font-semibold text-white"
          >
            <Save className="h-3.5 w-3.5" /> Save Directory Config
          </button>
        </div>
      )}

      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/60 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-3 px-4">Builder</th>
                <th className="py-3 px-4">GitHub</th>
                <th className="py-3 px-4">Telemetry</th>
                <th className="py-3 px-4">LinkedIn</th>
                <th className="py-3 px-4">Headline / Stack</th>
                {isControlAdmin && <th className="py-3 px-4 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {profiles.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-4 text-center text-[#71717A]">
                    No GitHub or LinkedIn profiles linked yet.
                  </td>
                </tr>
              ) : (
                profiles.map((p) => (
                  <tr key={p.userId} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        {p.githubAvatarUrl ? (
                          <img
                            src={p.githubAvatarUrl}
                            alt={p.githubUsername ?? p.userId}
                            className="h-7 w-7 rounded-full border border-white/[0.1] object-cover"
                          />
                        ) : (
                          <div className="h-7 w-7 rounded-full bg-white/[0.06] flex items-center justify-center text-[10px] text-[#71717A]">
                            ?
                          </div>
                        )}
                        <div>
                          {p.githubName && (
                            <div className="font-medium text-white">{p.githubName}</div>
                          )}
                          <div className="font-mono text-[11px] text-[#A1A1AA]">{p.userId}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      {p.githubUrl ? (
                        <a
                          href={p.githubUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                        >
                          @{p.githubUsername} <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-[#71717A]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 tabular-nums text-[#E4E4E7]">
                      {p.githubPublicRepos !== null
                        ? `${p.githubPublicRepos} repos · ${p.githubFollowers ?? 0} followers`
                        : '—'}
                    </td>
                    <td className="py-3 px-4">
                      {p.linkedinUrl ? (
                        <a
                          href={p.linkedinUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-blue-400 hover:underline"
                        >
                          /in/{p.linkedinSlug} <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-[#71717A]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-[#A1A1AA]">{p.headline ?? '—'}</td>
                    {isControlAdmin && (
                      <td className="py-3 px-4 text-right">
                        <button
                          disabled={busy}
                          onClick={() => void handleDelete(p.userId)}
                          className="text-[#71717A] hover:text-rose-400"
                          aria-label="Remove profile"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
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
