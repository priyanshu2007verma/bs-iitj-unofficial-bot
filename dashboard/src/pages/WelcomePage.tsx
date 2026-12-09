import { useEffect, useState } from 'react';
import {
  Image as ImageIcon,
  Save,
  Send,
  Sparkles,
  UserMinus,
  UserPlus,
} from 'lucide-react';
import type { GuildChannelBrief, ToastItem } from '../types';

interface WelcomeEmbed {
  enabled: boolean;
  title?: string;
  description?: string;
  color?: string;
  thumbnailUserAvatar?: boolean;
  thumbnailUrl?: string;
  bannerUrl?: string;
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

const PLACEHOLDERS = [
  '{user.mention}',
  '{username}',
  '{user.tag}',
  '{server}',
  '{memberCount}',
  '{user.avatar}',
  '{server.icon}',
];

function previewPlaceholders(template: string): string {
  return template
    .replace(/\{user\.mention\}/g, '@Aarav')
    .replace(/\{user\.tag\}/g, 'aarav_iitj')
    .replace(/\{username\}/g, 'Aarav')
    .replace(/\{user\}/g, 'Aarav')
    .replace(/\{user\.avatar\}/g, 'https://cdn.discordapp.com/embed/avatars/0.png')
    .replace(/\{server\.icon\}/g, 'https://cdn.discordapp.com/embed/avatars/1.png')
    .replace(/\{server\}/g, 'IITJ BS 2026 [UNOFFICIALS]')
    .replace(/\{memberCount\}/g, '420')
    .replace(/\{accountAge\}/g, '2y 14d');
}

function isPreviewableUrl(raw?: string): boolean {
  if (!raw?.trim()) return false;
  const resolved = previewPlaceholders(raw).trim();
  return resolved.startsWith('http://') || resolved.startsWith('https://');
}

export function WelcomePage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<WelcomeConfig | null>(null);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [activeTab, setActiveTab] = useState<'welcome' | 'goodbye'>('welcome');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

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
      const data = await res.json();
      if (res.ok) {
        setConfig(data.config);
        onToast({ type: 'success', title: 'Welcome & Goodbye settings saved' });
      } else {
        onToast({ type: 'error', title: data.error ?? 'Failed to save settings' });
      }
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/server-ops/welcome/test', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: activeTab }),
      });
      const data = await res.json();
      if (res.ok) {
        onToast({
          type: 'success',
          title: `Test ${activeTab} message sent to Discord`,
        });
      } else {
        onToast({ type: 'error', title: data.error ?? 'Failed to send test message' });
      }
    } finally {
      setTesting(false);
    }
  };

  const loadPreset = () => {
    if (!config) return;
    if (activeTab === 'welcome') {
      setConfig({
        ...config,
        welcomeMessage: 'Welcome aboard, {user.mention}! 🎓',
        welcomeEmbed: {
          ...config.welcomeEmbed,
          enabled: true,
          title: 'Welcome to IITJ BS 2026 [UNOFFICIALS]',
          description:
            'Hey **{username}**, glad you found your way to the **IIT Jodhpur BS** student hub — the home for notes, study rooms, exam prep, and late-night campus banter.\n\n**📜 Step 1 — Read the Ground Rules**\nSkim your rules channel so everyone keeps chat sharp, respectful, and spam-free.\n\n**✅ Step 2 — Unlock Full Server Access**\nGrab your batch/program roles to unlock study channels.\n\n**👋 Step 3 — Say Hello & Jump In**\nDrop a quick intro, hop into a **Temp Study VC**, or ask **@Chancellor Shiba** anything about the server.',
          color: '#38BDF8',
          footer: 'Member #{memberCount} • IITJ BS 2026 [UNOFFICIALS]',
        },
      });
      onToast({ type: 'info', title: 'Loaded IITJ BS 2026 Welcome preset' });
    } else {
      setConfig({
        ...config,
        goodbyeMessage: '',
        goodbyeEmbed: {
          ...config.goodbyeEmbed,
          enabled: true,
          title: 'A Cohort Member Has Departed',
          description:
            '**{user.tag}** has left **IITJ BS 2026 [UNOFFICIALS]**.\n\nWe wish them the best ahead with their coursework and journey—the doors are always open if they decide to drop back in.',
          color: '#F43F5E',
          thumbnailUserAvatar: true,
          thumbnailUrl: '{user.avatar}',
          footer: '{memberCount} members remaining • IITJ BS 2026 [UNOFFICIALS]',
        },
      });
      onToast({ type: 'info', title: 'Loaded IITJ BS 2026 Goodbye preset' });
    }
  };

  if (!config) {
    return <div className="text-xs text-[#71717A]">Loading welcome configuration...</div>;
  }

  const isWelcome = activeTab === 'welcome';
  const enabled = isWelcome ? config.welcomeEnabled : config.goodbyeEnabled;
  const channelId = isWelcome ? config.welcomeChannelId : config.goodbyeChannelId;
  const plainMessage = isWelcome ? config.welcomeMessage : config.goodbyeMessage;
  const embed = isWelcome ? config.welcomeEmbed : config.goodbyeEmbed;

  const updateCurrent = (patch: Partial<WelcomeConfig>) => {
    setConfig({ ...config, ...patch });
  };

  const updateEmbed = (patch: Partial<WelcomeEmbed>) => {
    if (isWelcome) {
      updateCurrent({ welcomeEmbed: { ...config.welcomeEmbed, ...patch } });
    } else {
      updateCurrent({ goodbyeEmbed: { ...config.goodbyeEmbed, ...patch } });
    }
  };

  const appendPlaceholder = (token: string) => {
    updateEmbed({ description: `${embed.description ?? ''}${token}` });
  };

  const resolvedThumb = embed.thumbnailUrl?.trim()
    ? previewPlaceholders(embed.thumbnailUrl).trim()
    : embed.thumbnailUserAvatar
      ? 'https://cdn.discordapp.com/embed/avatars/0.png'
      : '';
  const resolvedBanner = embed.bannerUrl?.trim()
    ? previewPlaceholders(embed.bannerUrl).trim()
    : '';

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#09090B] p-1">
          <button
            type="button"
            onClick={() => setActiveTab('welcome')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              isWelcome
                ? 'bg-[#18181C] text-[#F4F4F5] border border-white/[0.08]'
                : 'text-[#A1A1AA] hover:text-[#F4F4F5]'
            }`}
          >
            <UserPlus className="h-3.5 w-3.5 text-emerald-400" />
            Welcome Builder
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('goodbye')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              !isWelcome
                ? 'bg-[#18181C] text-[#F4F4F5] border border-white/[0.08]'
                : 'text-[#A1A1AA] hover:text-[#F4F4F5]'
            }`}
          >
            <UserMinus className="h-3.5 w-3.5 text-rose-400" />
            Goodbye Builder
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadPreset}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 px-3 py-2 text-xs font-medium text-indigo-300 transition"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Load IITJ BS 2026 Preset
          </button>
          <button
            type="button"
            disabled={testing}
            onClick={() => void sendTest()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#18181C] hover:bg-white/[0.06] disabled:opacity-50 px-3 py-2 text-xs font-medium text-[#E4E4E7] transition"
          >
            <Send className="h-3.5 w-3.5 text-emerald-400" />
            {testing ? 'Sending...' : 'Send Test Message'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white transition"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Editor Column */}
        <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F5]">
                {isWelcome ? 'Welcome Embed & Ping' : 'Goodbye Embed & Ping'}
              </h2>
              <p className="text-xs text-[#71717A]">
                {isWelcome
                  ? 'Triggered automatically when a new student joins the server'
                  : 'Triggered automatically when a member leaves the server'}
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) =>
                  updateCurrent(
                    isWelcome
                      ? { welcomeEnabled: e.target.checked }
                      : { goodbyeEnabled: e.target.checked },
                  )
                }
              />
              Enabled
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Target Channel
              </label>
              <select
                value={channelId ?? ''}
                onChange={(e) =>
                  updateCurrent(
                    isWelcome
                      ? { welcomeChannelId: e.target.value || null }
                      : { goodbyeChannelId: e.target.value || null },
                  )
                }
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
              >
                <option value="">Select channel...</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Plain Ping Content (above embed)
              </label>
              <input
                type="text"
                value={plainMessage}
                placeholder="Welcome aboard, {user.mention}! 🎓"
                onChange={(e) =>
                  updateCurrent(
                    isWelcome
                      ? { welcomeMessage: e.target.value }
                      : { goodbyeMessage: e.target.value },
                  )
                }
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-2 text-xs font-medium text-[#E4E4E7] cursor-pointer">
              <input
                type="checkbox"
                checked={embed.enabled}
                onChange={(e) => updateEmbed({ enabled: e.target.checked })}
              />
              Include Rich Embed
            </label>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#71717A]">Accent</span>
              <input
                type="color"
                value={embed.color ?? (isWelcome ? '#38BDF8' : '#F43F5E')}
                onChange={(e) => updateEmbed({ color: e.target.value })}
                className="h-6 w-10 rounded bg-transparent border border-white/10 cursor-pointer"
              />
            </div>
          </div>

          {embed.enabled && (
            <div className="space-y-3 pt-1">
              <div>
                <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                  Embed Title
                </label>
                <input
                  type="text"
                  value={embed.title ?? ''}
                  onChange={(e) => updateEmbed({ title: e.target.value })}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                />
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                  <label className="text-[11px] font-medium text-[#A1A1AA]">
                    Body / Sections (Markdown supported)
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {PLACEHOLDERS.map((tok) => (
                      <button
                        key={tok}
                        type="button"
                        onClick={() => appendPlaceholder(tok)}
                        className="rounded bg-[#18181C] hover:bg-indigo-500/20 border border-white/[0.07] px-1.5 py-0.5 text-[10px] font-mono text-indigo-300 transition"
                      >
                        {tok}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={6}
                  value={embed.description ?? ''}
                  onChange={(e) => updateEmbed({ description: e.target.value })}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] leading-relaxed"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                    Top-Right Logo / Thumbnail URL
                  </label>
                  <input
                    type="text"
                    value={embed.thumbnailUrl ?? ''}
                    placeholder="https://... or {user.avatar} / {server.icon}"
                    onChange={(e) => updateEmbed({ thumbnailUrl: e.target.value })}
                    className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                    Bottom Wide GIF / Banner URL
                  </label>
                  <input
                    type="text"
                    value={embed.bannerUrl ?? ''}
                    placeholder="https://.../welcome-banner.gif"
                    onChange={(e) => updateEmbed({ bannerUrl: e.target.value })}
                    className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                    Footer Text
                  </label>
                  <input
                    type="text"
                    value={embed.footer ?? ''}
                    onChange={(e) => updateEmbed({ footer: e.target.value })}
                    className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-[#D4D4D8] pt-4 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(embed.thumbnailUserAvatar)}
                    onChange={(e) => updateEmbed({ thumbnailUserAvatar: e.target.checked })}
                  />
                  Fallback thumbnail to user avatar
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Live Discord Preview Column */}
        <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F5]">Live Discord Preview</h2>
              <p className="text-xs text-[#71717A]">
                Real-time render with top-right logo thumbnail and bottom GIF banner
              </p>
            </div>
            <ImageIcon className="h-4 w-4 text-[#71717A]" />
          </div>

          <div className="rounded-xl bg-[#313338] p-4 border border-black/30 space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-full bg-[#5865F2] flex items-center justify-center text-[11px] font-bold text-white">
                CS
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-white">Chancellor Shiba</span>
                <span className="rounded bg-[#5865F2] px-1 text-[9px] font-semibold text-white">
                  APP
                </span>
                <span className="text-[10px] text-[#949BA4]">Today at 11:20 AM</span>
              </div>
            </div>

            {plainMessage.trim() && (
              <div className="text-xs text-[#DBDEE1] pl-9">
                {previewPlaceholders(plainMessage)}
              </div>
            )}

            {embed.enabled && (
              <div
                className="ml-9 rounded bg-[#2B2D31] p-3.5 border-l-4 space-y-2.5"
                style={{ borderLeftColor: embed.color ?? (isWelcome ? '#38BDF8' : '#F43F5E') }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    {embed.title?.trim() && (
                      <div className="text-sm font-semibold text-white">
                        {previewPlaceholders(embed.title)}
                      </div>
                    )}
                    {embed.description?.trim() && (
                      <div className="text-xs text-[#DBDEE1] whitespace-pre-wrap leading-relaxed">
                        {previewPlaceholders(embed.description)}
                      </div>
                    )}
                  </div>

                  {isPreviewableUrl(resolvedThumb) && (
                    <img
                      src={resolvedThumb}
                      alt="Logo thumbnail"
                      className="w-16 h-16 rounded-lg object-cover shrink-0 border border-white/10"
                    />
                  )}
                </div>

                {isPreviewableUrl(resolvedBanner) && (
                  <img
                    src={resolvedBanner}
                    alt="Banner GIF"
                    className="w-full max-h-56 rounded-lg object-cover border border-white/10"
                  />
                )}

                {embed.footer?.trim() && (
                  <div className="text-[10px] text-[#949BA4] pt-1">
                    {previewPlaceholders(embed.footer)}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
