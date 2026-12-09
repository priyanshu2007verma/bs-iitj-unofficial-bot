import { useEffect, useState } from 'react';
import { FileText, Save } from 'lucide-react';
import type { GuildChannelBrief, ToastItem } from '../types';

type EventKey =
  | 'messageDelete'
  | 'messageUpdate'
  | 'messageBulkDelete'
  | 'memberJoin'
  | 'memberLeave'
  | 'memberRoleUpdate'
  | 'memberNickUpdate'
  | 'voiceJoin'
  | 'voiceLeave'
  | 'voiceMove'
  | 'channelUpdate'
  | 'roleUpdate'
  | 'banChange';

interface LoggingConfig {
  enabled: boolean;
  messageLogChannelId: string | null;
  memberLogChannelId: string | null;
  voiceLogChannelId: string | null;
  serverLogChannelId: string | null;
  ignoredChannelIds: string[];
  enabledEvents: Record<EventKey, boolean>;
}

const EVENT_LABELS: Array<{ key: EventKey; label: string; group: string }> = [
  { key: 'messageDelete', label: 'Message Deleted', group: 'Messages' },
  { key: 'messageUpdate', label: 'Message Edited (Diff)', group: 'Messages' },
  { key: 'messageBulkDelete', label: 'Bulk Message Purge', group: 'Messages' },
  { key: 'memberJoin', label: 'Member Joined', group: 'Members' },
  { key: 'memberLeave', label: 'Member Left (Roles)', group: 'Members' },
  { key: 'memberRoleUpdate', label: 'Member Roles Changed', group: 'Members' },
  { key: 'memberNickUpdate', label: 'Nickname Changed', group: 'Members' },
  { key: 'voiceJoin', label: 'Voice Channel Joined', group: 'Voice' },
  { key: 'voiceLeave', label: 'Voice Channel Left', group: 'Voice' },
  { key: 'voiceMove', label: 'Voice Channel Switched', group: 'Voice' },
  { key: 'channelUpdate', label: 'Channel Created/Deleted/Updated', group: 'Server' },
  { key: 'roleUpdate', label: 'Role Created/Deleted/Updated', group: 'Server' },
  { key: 'banChange', label: 'Ban / Unban (Audit Executor)', group: 'Server' },
];

export function ServerLogsPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<LoggingConfig | null>(null);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/server-ops/logging', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as {
          config: LoggingConfig;
          channels: GuildChannelBrief[];
        };
        setConfig(data.config);
        setChannels(data.channels);
      }
    })();
  }, []);

  const save = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const res = await fetch('/api/server-ops/logging', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (res.ok) onToast({ type: 'success', title: 'Server audit logging saved' });
      else onToast({ type: 'error', title: 'Failed to save logging config' });
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return <div className="text-xs text-[#71717A]">Loading logging configuration...</div>;
  }

  const channelSlots: Array<{
    key: 'messageLogChannelId' | 'memberLogChannelId' | 'voiceLogChannelId' | 'serverLogChannelId';
    label: string;
  }> = [
    { key: 'messageLogChannelId', label: 'Message Logs Channel' },
    { key: 'memberLogChannelId', label: 'Member Logs Channel' },
    { key: 'voiceLogChannelId', label: 'Voice Logs Channel' },
    { key: 'serverLogChannelId', label: 'Server & Ban Logs Channel' },
  ];

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="obsidian-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <label className="flex items-center gap-2.5 text-xs font-semibold text-[#F4F4F5] cursor-pointer">
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
          />
          <FileText className="h-4 w-4 text-indigo-400" />
          Enable Server Audit Logging
        </label>

        <button
          disabled={saving}
          onClick={() => void save()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white transition"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save Logging Config'}
        </button>
      </div>

      <div className="obsidian-card rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
        {channelSlots.map((slot) => (
          <div key={slot.key}>
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1">{slot.label}</label>
            <select
              value={config[slot.key] ?? ''}
              onChange={(e) => setConfig({ ...config, [slot.key]: e.target.value || null })}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="">— Disabled —</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div className="obsidian-card rounded-xl p-5 space-y-3">
        <h3 className="text-xs font-semibold text-[#F4F4F5]">Event Toggles</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {EVENT_LABELS.map((ev) => (
            <label
              key={ev.key}
              className="flex items-center justify-between rounded-lg bg-[#09090B] border border-white/[0.06] px-3 py-2 text-xs cursor-pointer"
            >
              <div>
                <div className="text-[#E4E4E7]">{ev.label}</div>
                <div className="text-[10px] text-[#71717A]">{ev.group}</div>
              </div>
              <input
                type="checkbox"
                checked={config.enabledEvents[ev.key]}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    enabledEvents: { ...config.enabledEvents, [ev.key]: e.target.checked },
                  })
                }
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
