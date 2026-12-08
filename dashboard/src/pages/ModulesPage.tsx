import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import type { GuildChannelBrief, ModuleSettings, ToastItem } from '../types';

export function ModulesPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [settings, setSettings] = useState<ModuleSettings>({});
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/modules', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as {
          settings: ModuleSettings;
          channels: GuildChannelBrief[];
        };
        setSettings(data.settings);
        setChannels(data.channels);
      }
    })();
  }, []);

  const update = (patch: Partial<ModuleSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/modules', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      if (res.ok) {
        setDirty(false);
        onToast({ type: 'success', title: 'Module settings saved' });
      } else {
        onToast({ type: 'error', title: 'Failed to save module settings' });
      }
    } finally {
      setSaving(false);
    }
  };

  const channelBindings: Array<{ key: keyof ModuleSettings; label: string; hint: string }> = [
    { key: 'modLogChannelId', label: 'Moderation Logs', hint: '#mod-logs' },
    { key: 'announcementsChannelId', label: 'Announcements', hint: '#announcements' },
    { key: 'gamesChannelId', label: 'Arcade & Games', hint: '#arcade' },
    { key: 'notesChannelId', label: 'Academic Notes', hint: '#notes' },
    { key: 'welcomeChannelId', label: 'Welcome Channel', hint: '#welcome' },
  ];

  return (
    <div className="space-y-8 max-w-4xl pb-20">
      {/* Section 1: Channel Bindings */}
      <section className="grid grid-cols-1 md:grid-cols-12 gap-6 pb-8 border-b border-white/[0.07]">
        <div className="md:col-span-4 space-y-1">
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Channel Bindings</h2>
          <p className="text-xs text-[#71717A] leading-relaxed">
            Route automated bot announcements, arcade drops, and moderation logs to dedicated
            channels.
          </p>
        </div>

        <div className="md:col-span-8 obsidian-card rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {channelBindings.map((b) => (
            <div key={b.key}>
              <label className="block text-xs font-medium text-[#E4E4E7] mb-1">
                {b.label} <span className="text-[#71717A] font-mono">({b.hint})</span>
              </label>
              <select
                value={String(settings[b.key] ?? '')}
                onChange={(e) => update({ [b.key]: e.target.value || null })}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">— Unbound —</option>
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    #{ch.name}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </section>

      {/* Section 2: Welcome Template */}
      <section className="grid grid-cols-1 md:grid-cols-12 gap-6 pb-8 border-b border-white/[0.07]">
        <div className="md:col-span-4 space-y-1">
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Welcome &amp; Onboarding</h2>
          <p className="text-xs text-[#71717A] leading-relaxed">
            Customize the welcome message template shown to newly verified BS IITJ students.
          </p>
        </div>

        <div className="md:col-span-8 obsidian-card rounded-xl p-5 space-y-2">
          <label className="block text-xs font-medium text-[#E4E4E7]">
            Welcome Message Template
          </label>
          <textarea
            rows={3}
            value={settings.welcomeMessageTemplate ?? ''}
            onChange={(e) => update({ welcomeMessageTemplate: e.target.value })}
            placeholder="Welcome {user} to the BS IITJ Unofficial Server!"
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          />
        </div>
      </section>

      {/* Section 3: Economy & Auto-Mod */}
      <section className="grid grid-cols-1 md:grid-cols-12 gap-6">
        <div className="md:col-span-4 space-y-1">
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Economy &amp; Auto-Mod</h2>
          <p className="text-xs text-[#71717A] leading-relaxed">
            Configure Chancellor Shiba Bucks rewards and real-time chat protection toggles.
          </p>
        </div>

        <div className="md:col-span-8 obsidian-card rounded-xl p-5 space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Daily B$</label>
              <input
                type="number"
                value={settings.dailyRewardAmount ?? 100}
                onChange={(e) => update({ dailyRewardAmount: Number(e.target.value) || 100 })}
                className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Work Min B$</label>
              <input
                type="number"
                value={settings.workMinReward ?? 20}
                onChange={(e) => update({ workMinReward: Number(e.target.value) || 20 })}
                className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Work Max B$</label>
              <input
                type="number"
                value={settings.workMaxReward ?? 60}
                onChange={(e) => update({ workMaxReward: Number(e.target.value) || 60 })}
                className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Trivia B$</label>
              <input
                type="number"
                value={settings.triviaRewardAmount ?? 25}
                onChange={(e) => update({ triviaRewardAmount: Number(e.target.value) || 25 })}
                className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-white/[0.07]">
            {[
              { key: 'automodAntiSpam' as const, label: 'Anti-Spam Guard' },
              { key: 'automodLinkFilter' as const, label: 'Invite Link Filter' },
              { key: 'automodCapsFilter' as const, label: 'Excess Caps Filter' },
            ].map((toggle) => (
              <label
                key={toggle.key}
                className="flex items-center justify-between rounded-lg bg-[#09090B] border border-white/[0.06] px-3 py-2.5 text-xs cursor-pointer"
              >
                <span className="text-[#E4E4E7]">{toggle.label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(settings[toggle.key])}
                  onChange={(e) => update({ [toggle.key]: e.target.checked })}
                />
              </label>
            ))}
          </div>
        </div>
      </section>

      {/* Sticky Unsaved Changes Bar */}
      {dirty && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-30 flex items-center gap-4 rounded-xl bg-[#18181C] border border-indigo-500/40 px-5 py-3 shadow-2xl">
          <span className="text-xs font-medium text-[#F4F4F5]">You have unsaved module changes</span>
          <button
            disabled={saving}
            onClick={() => void save()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-1.5 text-xs font-semibold text-white transition"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      )}
    </div>
  );
}
