import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Globe, RefreshCw, Trash2 } from 'lucide-react';
import type { ToastItem } from '../types';

interface SocialProfileItem {
  userId: string;
  githubUsername: string | null;
  githubUrl: string | null;
  linkedinSlug: string | null;
  linkedinUrl: string | null;
  headline: string | null;
  updatedAt: string;
}

interface SocialPanelConfig {
  channelId: string;
  githubMessageId: string | null;
  linkedinMessageId: string | null;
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
      };
      setProfiles(data.profiles ?? []);
      setPanelConfig(data.panelConfig ?? null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleRefreshPanels = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/socials/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        onToast({ type: 'error', title: 'Refresh Failed', description: data.error ?? 'Unknown error' });
        return;
      }
      onToast({
        type: data.ok ? 'success' : 'info',
        title: data.ok ? 'Live Panels Refreshed' : 'No Panels Deployed Yet',
      });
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
            <RefreshCw className="h-3.5 w-3.5" /> Force Refresh Embeds
          </button>
          <button
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
          >
            Reload
          </button>
        </div>
      </div>

      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/60 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-3 px-4">Member ID</th>
                <th className="py-3 px-4">GitHub</th>
                <th className="py-3 px-4">LinkedIn</th>
                <th className="py-3 px-4">Headline / Stack</th>
                {isControlAdmin && <th className="py-3 px-4 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {profiles.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 px-4 text-center text-[#71717A]">
                    No GitHub or LinkedIn profiles linked yet.
                  </td>
                </tr>
              ) : (
                profiles.map((p) => (
                  <tr key={p.userId} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4 font-mono text-[#E4E4E7]">{p.userId}</td>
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
