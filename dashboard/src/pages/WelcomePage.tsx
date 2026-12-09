import { useEffect, useState } from 'react';
import { Save, UserPlus } from 'lucide-react';
import type { GuildChannelBrief, ToastItem } from '../types';

interface WelcomeEmbed {
  enabled: boolean;
  title?: string;
  description?: string;
  color?: string;
  thumbnailUserAvatar?: boolean;
  footer?: string;
}

interface WelcomeConfig {
  welcomeEnabled: boolean;
  welcomeChannelId: string | null;
  welcomeMessage: string;
  welcomeEmbed: WelcomeEmbed;
  goodbyeEnabled: boolean;
  goodbyeChannelId: string | null;
  goodbyeMessage: string;
  goodbyeEmbed: WelcomeEmbed;
}

function previewPlaceholders(template: string): string {
  return template
    .replace(/\{user\.mention\}/g, '@Student')
    .replace(/\{user\.tag\}/g, 'student#0001')
    .replace(/\{user\}/g, 'Student')
    .replace(/\{server\}/g, 'BS IITJ Unofficial')
    .replace(/\{memberCount\}/g, '420')
    .replace(/\{accountAge\}/g, '2y 14d');
}

export function WelcomePage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<WelcomeConfig | null>(null);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/server-ops/welcome', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as {
          config: WelcomeConfig;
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
      const res = await fetch('/api/server-ops/welcome', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (res.ok) onToast({ type: 'success', title: 'Welcome & Goodbye settings saved' });
      else onToast({ type: 'error', title: 'Failed to save settings' });
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return <div className="text-xs text-[#71717A]">Loading welcome configuration...</div>;
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="obsidian-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[#A1A1AA]">
          Placeholders:{' '}
          <code className="text-indigo-300">
            {'{user.mention} {user.tag} {user} {server} {memberCount} {accountAge}'}
          </code>
        </div>
        <button
          disabled={saving}
          onClick={() => void save()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white transition"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save Welcome Config'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Welcome Card */}
        <div className="obsidian-card rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <span className="flex items-center gap-2 text-xs font-semibold text-[#F4F4F5]">
              <UserPlus className="h-4 w-4 text-emerald-400" />
              Welcome Messages
            </span>
            <input
              type="checkbox"
              checked={config.welcomeEnabled}
              onChange={(e) => setConfig({ ...config, welcomeEnabled: e.target.checked })}
            />
          </div>

          <div>
            <label className="block text-xs text-[#A1A1AA] mb-1">Welcome Channel</label>
            <select
              value={config.welcomeChannelId ?? ''}
              onChange={(e) =>
                setConfig({ ...config, welcomeChannelId: e.target.value || null })
              }
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="">— Select Channel —</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-[#A1A1AA] mb-1">Message Template</label>
            <textarea
              rows={3}
              value={config.welcomeMessage}
              onChange={(e) => setConfig({ ...config, welcomeMessage: e.target.value })}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>

          <div className="rounded-lg bg-[#313338] p-3 text-xs text-[#DBDEE1]">
            <div className="text-[10px] uppercase text-[#949BA4] mb-1">Live Preview</div>
            {previewPlaceholders(config.welcomeMessage)}
          </div>
        </div>

        {/* Goodbye Card */}
        <div className="obsidian-card rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <span className="text-xs font-semibold text-[#F4F4F5]">Goodbye Messages</span>
            <input
              type="checkbox"
              checked={config.goodbyeEnabled}
              onChange={(e) => setConfig({ ...config, goodbyeEnabled: e.target.checked })}
            />
          </div>

          <div>
            <label className="block text-xs text-[#A1A1AA] mb-1">Goodbye Channel</label>
            <select
              value={config.goodbyeChannelId ?? ''}
              onChange={(e) =>
                setConfig({ ...config, goodbyeChannelId: e.target.value || null })
              }
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="">— Select Channel —</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-[#A1A1AA] mb-1">Message Template</label>
            <textarea
              rows={3}
              value={config.goodbyeMessage}
              onChange={(e) => setConfig({ ...config, goodbyeMessage: e.target.value })}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>

          <div className="rounded-lg bg-[#313338] p-3 text-xs text-[#DBDEE1]">
            <div className="text-[10px] uppercase text-[#949BA4] mb-1">Live Preview</div>
            {previewPlaceholders(config.goodbyeMessage)}
          </div>
        </div>
      </div>
    </div>
  );
}
