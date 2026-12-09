import { useCallback, useEffect, useState } from 'react';
import {
  EyeOff,
  Lock,
  Mic,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Trash2,
  Unlock,
  Users,
  XCircle,
} from 'lucide-react';
import type { ToastItem } from '../types';

interface TempVoiceHub {
  id: string;
  guildId: string;
  triggerChannelId: string;
  categoryId: string;
  nameTemplate: string;
  defaultUserLimit: number;
  defaultBitrate: number;
  defaultLocked: boolean;
  enabled: boolean;
}

interface ActiveTempRoom {
  channelId: string;
  channelName: string;
  hubId: string | null;
  ownerId: string;
  ownerTag: string;
  memberCount: number;
  isLocked: boolean;
  isHidden: boolean;
  createdAt: string;
}

interface ChannelOption {
  id: string;
  name: string;
  parentId?: string | null;
}

interface TempVoicePageProps {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}

export function TempVoicePage({ onToast }: TempVoicePageProps) {
  const [loading, setLoading] = useState(true);
  const [hubs, setHubs] = useState<TempVoiceHub[]>([]);
  const [activeRooms, setActiveRooms] = useState<ActiveTempRoom[]>([]);
  const [voiceChannels, setVoiceChannels] = useState<ChannelOption[]>([]);
  const [categories, setCategories] = useState<ChannelOption[]>([]);
  const [textChannels, setTextChannels] = useState<ChannelOption[]>([]);

  const [triggerChannelId, setTriggerChannelId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [nameTemplate, setNameTemplate] = useState("🎧 {displayName}'s Room");
  const [defaultUserLimit, setDefaultUserLimit] = useState(0);
  const [defaultLocked, setDefaultLocked] = useState(false);
  const [creatingHub, setCreatingHub] = useState(false);

  const [publishChannelId, setPublishChannelId] = useState('');
  const [publishing, setPublishing] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/temp-voice', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to load Temp Voice data');
      setHubs(data.hubs ?? []);
      setActiveRooms(data.activeRooms ?? []);
      setVoiceChannels(data.voiceChannels ?? []);
      setCategories(data.categories ?? []);
      setTextChannels(data.textChannels ?? []);

      if (!triggerChannelId && data.voiceChannels?.length) {
        setTriggerChannelId(data.voiceChannels[0].id);
      }
      if (!categoryId && data.categories?.length) {
        setCategoryId(data.categories[0].id);
      }
      if (!publishChannelId && data.textChannels?.length) {
        setPublishChannelId(data.textChannels[0].id);
      }
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load Temp Voice' });
    } finally {
      setLoading(false);
    }
  }, [categoryId, onToast, publishChannelId, triggerChannelId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateHub = async () => {
    if (!triggerChannelId || !categoryId) {
      onToast({ type: 'error', title: 'Select both a trigger voice channel and a target category.' });
      return;
    }
    setCreatingHub(true);
    try {
      const res = await fetch('/api/temp-voice/hubs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          triggerChannelId,
          categoryId,
          nameTemplate: nameTemplate.trim() || "🎧 {displayName}'s Room",
          defaultUserLimit: Number(defaultUserLimit) || 0,
          defaultBitrate: 64000,
          defaultLocked,
          enabled: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to create hub');
      onToast({ type: 'success', title: 'Join-to-Create hub saved.' });
      await loadData();
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to create hub' });
    } finally {
      setCreatingHub(false);
    }
  };

  const handleToggleHub = async (hub: TempVoiceHub) => {
    try {
      const res = await fetch(`/api/temp-voice/hubs/${encodeURIComponent(hub.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ enabled: !hub.enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to update hub');
      setHubs((prev) => prev.map((h) => (h.id === hub.id ? data.hub : h)));
      onToast({ type: 'success', title: `Hub ${data.hub.enabled ? 'enabled' : 'paused'}.` });
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to toggle hub' });
    }
  };

  const handleDeleteHub = async (hubId: string) => {
    try {
      const res = await fetch(`/api/temp-voice/hubs/${encodeURIComponent(hubId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to delete hub');
      setHubs((prev) => prev.filter((h) => h.id !== hubId));
      onToast({ type: 'success', title: 'Hub deleted.' });
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to delete hub' });
    }
  };

  const handlePublishInterface = async () => {
    if (!publishChannelId) {
      onToast({ type: 'error', title: 'Select a target text channel.' });
      return;
    }
    setPublishing(true);
    try {
      const res = await fetch('/api/temp-voice/interface/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ channelId: publishChannelId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to publish Master Voice Panel');
      onToast({ type: 'success', title: 'Master Voice Control Panel published to Discord.' });
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to publish panel' });
    } finally {
      setPublishing(false);
    }
  };

  const handleCloseRoom = async (channelId: string) => {
    try {
      const res = await fetch(`/api/temp-voice/active/${encodeURIComponent(channelId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to close room');
      setActiveRooms((prev) => prev.filter((r) => r.channelId !== channelId));
      onToast({ type: 'success', title: 'Temporary voice channel closed.' });
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to close room' });
    }
  };

  const voiceName = (id: string) =>
    voiceChannels.find((c) => c.id === id)?.name ?? `#${id.slice(-6)}`;
  const catName = (id: string) =>
    categories.find((c) => c.id === id)?.name ?? `Category ${id.slice(-6)}`;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Join-to-Create Hub Creator */}
        <div className="lg:col-span-2 rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
                <Mic className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F4F4F5]">Join-to-Create Hubs</h2>
                <p className="text-xs text-[#71717A]">
                  Members joining a trigger voice channel automatically spawn a private VC with a built-in control panel
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Trigger Voice Channel
              </label>
              <select
                value={triggerChannelId}
                onChange={(e) => setTriggerChannelId(e.target.value)}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] focus:outline-none focus:border-indigo-500/60"
              >
                <option value="">Select voice channel...</option>
                {voiceChannels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Target Category
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] focus:outline-none focus:border-indigo-500/60"
              >
                <option value="">Select category...</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Room Name Template
              </label>
              <input
                type="text"
                value={nameTemplate}
                onChange={(e) => setNameTemplate(e.target.value)}
                placeholder="🎧 {displayName}'s Room"
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] focus:outline-none focus:border-indigo-500/60"
              />
              <p className="mt-1 text-[10px] text-[#71717A]">
                Variables: <code>{'{displayName}'}</code>, <code>{'{username}'}</code>,{' '}
                <code>{'{index}'}</code>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                  Default User Limit
                </label>
                <input
                  type="number"
                  min={0}
                  max={99}
                  value={defaultUserLimit}
                  onChange={(e) => setDefaultUserLimit(Number(e.target.value))}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] tabular-nums focus:outline-none focus:border-indigo-500/60"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={defaultLocked}
                    onChange={(e) => setDefaultLocked(e.target.checked)}
                    className="rounded border-white/20 bg-[#09090B] text-indigo-500"
                  />
                  Start Locked
                </label>
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={creatingHub}
              onClick={handleCreateHub}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-50 px-3.5 py-2 text-xs font-medium text-white transition"
            >
              <Plus className="w-3.5 h-3.5" />
              {creatingHub ? 'Saving...' : 'Add Join-to-Create Hub'}
            </button>
          </div>

          {/* Configured Hubs List */}
          <div className="border-t border-white/[0.06] pt-4 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
              Configured Hubs ({hubs.length})
            </div>
            {hubs.length === 0 ? (
              <p className="text-xs text-[#71717A] py-3">
                No Join-to-Create hubs configured yet.
              </p>
            ) : (
              <div className="space-y-2">
                {hubs.map((hub) => (
                  <div
                    key={hub.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-[#18181C] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs font-medium text-[#F4F4F5]">
                        <span>{voiceName(hub.triggerChannelId)}</span>
                        <span className="text-[#71717A]">→</span>
                        <span className="text-indigo-300">{catName(hub.categoryId)}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                            hub.enabled
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                              : 'bg-zinc-500/10 text-zinc-400 border border-zinc-500/20'
                          }`}
                        >
                          {hub.enabled ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#71717A] mt-0.5">
                        Template: <code className="text-[#A1A1AA]">{hub.nameTemplate}</code> · Limit:{' '}
                        <span className="tabular-nums">
                          {hub.defaultUserLimit === 0 ? 'Unlimited' : hub.defaultUserLimit}
                        </span>{' '}
                        · {hub.defaultLocked ? 'Starts Locked' : 'Starts Open'}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleHub(hub)}
                        className="rounded-md border border-white/[0.08] bg-[#09090B] hover:bg-white/[0.04] px-2.5 py-1 text-[11px] text-[#D4D4D8] transition"
                      >
                        {hub.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteHub(hub.id)}
                        className="rounded-md border border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20 p-1.5 text-rose-400 transition"
                        title="Delete Hub"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Master Interface Publisher */}
        <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                <Radio className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F4F4F5]">Master Control Panel</h2>
                <p className="text-xs text-[#71717A]">
                  Pin a permanent panel in a text channel so students can manage their active VC from anywhere
                </p>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Target Text Channel
              </label>
              <select
                value={publishChannelId}
                onChange={(e) => setPublishChannelId(e.target.value)}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] focus:outline-none focus:border-indigo-500/60"
              >
                <option value="">Select text channel...</option>
                {textChannels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#09090B] p-3 text-[11px] text-[#A1A1AA] space-y-1">
              <div className="font-medium text-[#F4F4F5]">Included Panel Controls:</div>
              <div>• Rename Room & Set User Limit (Modals)</div>
              <div>• Lock / Unlock & Hide / Unhide Room</div>
              <div>• Permit & Kick Users (User Select Menus)</div>
              <div>• Claim Ownership if original host leaves</div>
            </div>
          </div>

          <button
            type="button"
            disabled={publishing}
            onClick={handlePublishInterface}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3.5 py-2 text-xs font-medium text-white transition"
          >
            <Send className="w-3.5 h-3.5" />
            {publishing ? 'Publishing...' : 'Publish Master Voice Panel'}
          </button>
        </div>
      </div>

      {/* Live Active Rooms Monitor */}
      <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#F4F4F5]">
              Active Temporary Rooms ({activeRooms.length})
            </h2>
            <p className="text-xs text-[#71717A]">
              Empty rooms auto-delete immediately when the last member leaves
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#18181C] hover:bg-white/[0.06] px-3 py-1.5 text-xs text-[#D4D4D8] transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {activeRooms.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/[0.08] py-8 text-center text-xs text-[#71717A]">
            No active temporary voice channels right now.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-[#71717A]">
                  <th className="py-2 pr-4">Channel</th>
                  <th className="py-2 pr-4">Owner</th>
                  <th className="py-2 pr-4">Members</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {activeRooms.map((room) => (
                  <tr key={room.channelId} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 pr-4 font-medium text-[#F4F4F5]">{room.channelName}</td>
                    <td className="py-2.5 pr-4 text-[#A1A1AA]">{room.ownerTag}</td>
                    <td className="py-2.5 pr-4 tabular-nums text-[#D4D4D8]">
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-[#71717A]" />
                        {room.memberCount}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4">
                      <div className="flex items-center gap-1.5">
                        {room.isLocked ? (
                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/20">
                            <Lock className="w-3 h-3" /> Locked
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                            <Unlock className="w-3 h-3" /> Open
                          </span>
                        )}
                        {room.isHidden && (
                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-zinc-500/10 text-zinc-300 border border-zinc-500/20">
                            <EyeOff className="w-3 h-3" /> Hidden
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleCloseRoom(room.channelId)}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-400 transition"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Close Room
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
