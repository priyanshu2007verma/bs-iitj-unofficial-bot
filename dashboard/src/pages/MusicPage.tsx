import { useCallback, useEffect, useState } from 'react';
import {
  Disc3,
  Music,
  Radio,
  RefreshCw,
  Save,
  Square,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { GuildChannelBrief, GuildRoleBrief, ToastItem } from '../types';

interface GuildMusicConfig {
  enabled: boolean;
  requestChannelId: string | null;
  djRoleId: string | null;
  defaultVolume: number;
  maxQueueSize: number;
  idleDisconnectSeconds: number;
  deleteUserMessages: boolean;
}

interface WorkerSlotStatus {
  id: string;
  botUserId: string | null;
  tag: string;
  isPrimary: boolean;
  ready: boolean;
  lavalinkConnected: boolean;
  connectedNode: string | null;
  connectedNodes: string[];
  lastError: string | null;
  activeGuildId: string | null;
  activeVoiceChannelId: string | null;
}

interface ActivePlayerSummary {
  guildId: string;
  voiceChannelId: string;
  voiceChannelName: string;
  workerBotUserId: string | null;
  workerTag: string;
  paused: boolean;
  loop: 'none' | 'track' | 'queue';
  volume: number;
  currentTrack: {
    title: string;
    author: string;
    uri: string;
    lengthMs: number;
    requesterId: string | null;
  } | null;
  queueLength: number;
}

export function MusicPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [config, setConfig] = useState<GuildMusicConfig | null>(null);
  const [lavalinkConfigured, setLavalinkConfigured] = useState(false);
  const [connectedNodes, setConnectedNodes] = useState<string[]>([]);
  const [workers, setWorkers] = useState<WorkerSlotStatus[]>([]);
  const [activePlayers, setActivePlayers] = useState<ActivePlayerSummary[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/music', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to load Music System');
      setConfig(data.config);
      setLavalinkConfigured(Boolean(data.lavalinkConfigured));
      setConnectedNodes(data.connectedNodes ?? []);
      setWorkers(data.workers ?? []);
      setActivePlayers(data.activePlayers ?? []);
      setChannels(data.channels ?? []);
      setRoles(data.roles ?? []);
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load Music System' });
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const res = await fetch('/api/music', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to save music config');
      setConfig(data.config);
      onToast({ type: 'success', title: 'Music System settings saved' });
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to save config' });
    } finally {
      setSaving(false);
    }
  };

  const handleStopPlayer = async (vcId: string) => {
    try {
      const res = await fetch(`/api/music/players/${encodeURIComponent(vcId)}/stop`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to stop player');
      onToast({ type: 'success', title: 'Disconnected worker and cleared player' });
      await loadData();
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to stop player' });
    }
  };

  const handleReconnectNodes = async () => {
    setReconnecting(true);
    try {
      const res = await fetch('/api/music/reconnect', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to reconnect Lavalink nodes');
      onToast({
        type: data.nodesFound > 0 ? 'success' : 'info',
        title:
          data.nodesFound > 0
            ? `Discovered ${data.nodesFound} live Lavalink node(s)`
            : 'No reachable Lavalink v4 nodes found',
      });
      await loadData();
    } catch (err) {
      onToast({
        type: 'error',
        title: err instanceof Error ? err.message : 'Failed to reconnect nodes',
      });
    } finally {
      setReconnecting(false);
    }
  };

  if (!config) {
    return <div className="text-xs text-[#71717A]">Loading Music System...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Worker Pool & Lavalink Telemetry */}
      <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
              <Radio className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F5]">
                Lavalink &amp; Voice Worker Pool
              </h2>
              <p className="text-xs text-[#71717A]">
                Dedicated worker bots let multiple voice channels play independent queues from one request channel
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {connectedNodes.map((nodeName) => (
              <span
                key={nodeName}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-1 text-[11px] font-mono text-indigo-300"
              >
                Node: {nodeName}
              </span>
            ))}
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                lavalinkConfigured
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
              }`}
            >
              {lavalinkConfigured ? (
                <>
                  <Wifi className="w-3.5 h-3.5" /> Lavalink Configured
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5" /> Lavalink Not Configured
                </>
              )}
            </span>

            <button
              type="button"
              onClick={() => void handleReconnectNodes()}
              disabled={reconnecting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-indigo-300 transition"
            >
              <Wifi className={`w-3.5 h-3.5 ${reconnecting ? 'animate-pulse' : ''}`} />
              {reconnecting ? 'Probing...' : 'Reconnect Nodes'}
            </button>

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
        </div>

        {!lavalinkConfigured ? (
          <div className="rounded-lg border border-dashed border-amber-500/30 bg-amber-500/5 p-4 text-xs text-amber-200">
            Set <code className="font-mono">LAVALINK_HOST</code>,{' '}
            <code className="font-mono">LAVALINK_PORT</code>,{' '}
            <code className="font-mono">LAVALINK_PASSWORD</code>, and optional{' '}
            <code className="font-mono">MUSIC_WORKER_TOKENS</code> in your environment to activate audio playback.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {workers.map((w) => (
              <div
                key={w.id}
                className="rounded-lg border border-white/[0.06] bg-[#18181C] p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#F4F4F5] truncate">{w.tag}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                      w.activeVoiceChannelId
                        ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                        : w.lavalinkConnected
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                          : 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20'
                    }`}
                  >
                    {w.activeVoiceChannelId
                      ? 'Playing'
                      : w.lavalinkConnected
                        ? 'Idle'
                        : 'Connecting'}
                  </span>
                </div>
                <div className="text-[11px] text-[#71717A] flex items-center justify-between gap-2">
                  <span>{w.isPrimary ? 'Primary Bot' : `Worker (${w.id})`}</span>
                  {w.connectedNode ? (
                    <span className="font-mono text-emerald-400 truncate">{w.connectedNode}</span>
                  ) : w.activeVoiceChannelId ? (
                    <span className="font-mono text-[#A1A1AA]">
                      VC #{w.activeVoiceChannelId.slice(-4)}
                    </span>
                  ) : null}
                </div>
                {w.lastError && !w.lavalinkConnected && (
                  <div className="text-[10px] text-rose-400 truncate" title={w.lastError}>
                    {w.lastError}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Single-Channel Configuration */}
        <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div className="flex items-center gap-2">
              <Music className="w-4 h-4 text-indigo-400" />
              <h2 className="text-sm font-semibold text-[#F4F4F5]">
                Single-Channel Request Setup
              </h2>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
              />
              Enabled
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                #music-requests Channel
              </label>
              <select
                value={config.requestChannelId ?? ''}
                onChange={(e) =>
                  setConfig({ ...config, requestChannelId: e.target.value || null })
                }
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
              >
                <option value="">Not configured...</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Optional DJ Role
              </label>
              <select
                value={config.djRoleId ?? ''}
                onChange={(e) => setConfig({ ...config, djRoleId: e.target.value || null })}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
              >
                <option value="">Anyone inside the VC</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    @{r.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Default Volume (1–150%)
              </label>
              <input
                type="number"
                min={1}
                max={150}
                value={config.defaultVolume}
                onChange={(e) => setConfig({ ...config, defaultVolume: Number(e.target.value) })}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] tabular-nums"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Max Queue Size (5–500)
              </label>
              <input
                type="number"
                min={5}
                max={500}
                value={config.maxQueueSize}
                onChange={(e) => setConfig({ ...config, maxQueueSize: Number(e.target.value) })}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] tabular-nums"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Idle Disconnect (seconds)
              </label>
              <input
                type="number"
                min={15}
                max={900}
                value={config.idleDisconnectSeconds}
                onChange={(e) =>
                  setConfig({ ...config, idleDisconnectSeconds: Number(e.target.value) })
                }
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] tabular-nums"
              />
            </div>

            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.deleteUserMessages}
                  onChange={(e) =>
                    setConfig({ ...config, deleteUserMessages: e.target.checked })
                  }
                />
                Auto-delete raw request messages
              </label>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white transition"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Save Music Settings'}
            </button>
          </div>
        </div>

        {/* Active Voice Players */}
        <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div className="flex items-center gap-2">
              <Disc3 className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-[#F4F4F5]">
                Active Voice Players ({activePlayers.length})
              </h2>
            </div>
          </div>

          {activePlayers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-[#71717A]">
              No active voice music sessions right now.
            </div>
          ) : (
            <div className="space-y-3">
              {activePlayers.map((p) => (
                <div
                  key={p.voiceChannelId}
                  className="rounded-lg border border-white/[0.07] bg-[#18181C] p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#F4F4F5] truncate">
                        🔊 {p.voiceChannelName}
                      </div>
                      <div className="text-[11px] text-[#71717A]">
                        Streamer: {p.workerTag} · Queue: <span className="tabular-nums">{p.queueLength}</span> ·{' '}
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Volume2 className="w-3 h-3" /> {p.volume}%
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleStopPlayer(p.voiceChannelId)}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-400"
                    >
                      <Square className="w-3 h-3" />
                      Stop &amp; Disconnect
                    </button>
                  </div>

                  {p.currentTrack && (
                    <div className="rounded bg-[#09090B] px-2.5 py-1.5 text-[11px] text-[#D4D4D8] truncate">
                      🎵 <strong>{p.currentTrack.title}</strong> — {p.currentTrack.author}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
