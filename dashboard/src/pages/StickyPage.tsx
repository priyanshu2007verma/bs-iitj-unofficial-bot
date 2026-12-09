import { useCallback, useEffect, useState } from 'react';
import { Pin, Save, Trash2 } from 'lucide-react';
import type { GuildChannelBrief, ToastItem } from '../types';

interface StickyItem {
  channelId: string;
  enabled: boolean;
  title: string | null;
  content: string;
  embedColor: string;
  messageInterval: number;
  cooldownSeconds: number;
}

export function StickyPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [stickies, setStickies] = useState<StickyItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [channelId, setChannelId] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [interval, setIntervalVal] = useState(5);
  const [cooldown, setCooldown] = useState(15);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/server-ops/sticky', { credentials: 'include' });
    if (res.ok) {
      const data = (await res.json()) as {
        stickies: StickyItem[];
        channels: GuildChannelBrief[];
      };
      setStickies(data.stickies ?? []);
      setChannels(data.channels ?? []);
      setChannelId((prev) => prev || data.channels[0]?.id || '');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveSticky = async () => {
    if (!channelId || !content.trim()) {
      onToast({ type: 'error', title: 'Channel and sticky content are required' });
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/server-ops/sticky/${encodeURIComponent(channelId)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          title: title.trim() || null,
          content: content.trim(),
          embedColor: '#5865F2',
          messageInterval: interval,
          cooldownSeconds: cooldown,
        }),
      });
      if (res.ok) {
        onToast({ type: 'success', title: 'Sticky message saved & posted' });
        setTitle('');
        setContent('');
        await load();
      } else {
        onToast({ type: 'error', title: 'Failed to save sticky message' });
      }
    } finally {
      setSaving(false);
    }
  };

  const removeSticky = async (chId: string) => {
    const res = await fetch(`/api/server-ops/sticky/${encodeURIComponent(chId)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) {
      onToast({ type: 'success', title: 'Sticky message removed' });
      await load();
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-5 obsidian-card rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-white/[0.07] pb-3">
          <Pin className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Configure Sticky Message</h2>
        </div>

        <div>
          <label className="block text-xs text-[#A1A1AA] mb-1">Channel</label>
          <select
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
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
          <label className="block text-xs text-[#A1A1AA] mb-1">Optional Title</label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Channel Rules / Guidelines"
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label className="block text-xs text-[#A1A1AA] mb-1">Sticky Content</label>
          <textarea
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Please keep off-topic chat in #general!"
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-[#A1A1AA] mb-1">Message Interval</label>
            <input
              type="number"
              min={1}
              max={50}
              value={interval}
              onChange={(e) => setIntervalVal(Number(e.target.value) || 5)}
              className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs text-[#A1A1AA] mb-1">Cooldown (sec)</label>
            <input
              type="number"
              min={5}
              max={300}
              value={cooldown}
              onChange={(e) => setCooldown(Number(e.target.value) || 15)}
              className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
            />
          </div>
        </div>

        <button
          disabled={saving}
          onClick={() => void saveSticky()}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] py-2.5 text-xs font-semibold text-white transition"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save & Post Sticky'}
        </button>
      </div>

      <div className="lg:col-span-7 obsidian-card rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-[#F4F4F5] border-b border-white/[0.07] pb-3">
          Active Sticky Channels ({stickies.length})
        </h2>

        {stickies.length === 0 ? (
          <p className="text-xs text-[#71717A]">No sticky messages configured yet.</p>
        ) : (
          <div className="space-y-2.5">
            {stickies.map((s) => {
              const chName = channels.find((c) => c.id === s.channelId)?.name ?? s.channelId;
              return (
                <div
                  key={s.channelId}
                  className="rounded-xl bg-[#09090B] border border-white/[0.06] p-4 flex items-start justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-indigo-300">
                        #{chName}
                      </span>
                      <span className="text-[10px] text-[#71717A] tabular-nums">
                        Every {s.messageInterval} msgs • {s.cooldownSeconds}s cooldown
                      </span>
                    </div>
                    {s.title && <div className="text-xs font-semibold text-white">{s.title}</div>}
                    <p className="text-xs text-[#A1A1AA] line-clamp-2">{s.content}</p>
                  </div>
                  <button
                    onClick={() => void removeSticky(s.channelId)}
                    className="text-[#71717A] hover:text-rose-400 p-1"
                    aria-label="Delete sticky"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
