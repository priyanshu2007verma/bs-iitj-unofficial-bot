import { useCallback, useEffect, useState } from 'react';
import {
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  CommandItem,
  CustomMessageButton,
  CustomMessageItem,
  GuildChannelBrief,
  GuildRoleBrief,
  MemberItem,
  ModuleSettings,
} from '../types';

export function CommandsTab() {
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('ALL');
  const [saving, setSaving] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/commands', { credentials: 'include' });
    if (res.ok) {
      const data = (await res.json()) as {
        commands: CommandItem[];
        roles: GuildRoleBrief[];
        channels: GuildChannelBrief[];
      };
      setCommands(data.commands);
      setRoles(data.roles);
      setChannels(data.channels);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveRule = async (cmd: CommandItem, nextRule: CommandItem['rule']) => {
    setSaving(cmd.name);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/commands/${encodeURIComponent(cmd.name)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextRule),
      });
      if (res.ok) {
        setCommands((prev) =>
          prev.map((c) => (c.name === cmd.name ? { ...c, rule: nextRule } : c)),
        );
        setStatusMsg(`Saved rule for /${cmd.name}`);
      }
    } finally {
      setSaving(null);
    }
  };

  const categories = ['ALL', ...Array.from(new Set(commands.map((c) => c.category)))];
  const filtered = commands.filter((c) => {
    const matchesCat = category === 'ALL' || c.category === category;
    const q = query.trim().toLowerCase();
    const matchesQ = !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q);
    return matchesCat && matchesQ;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white">Commands & Permissions</h2>
          <p className="text-sm text-[#949ba4]">
            Toggle commands, restrict roles/channels, and set per-user cooldowns.
          </p>
        </div>
        {statusMsg && (
          <span className="text-xs font-medium text-[#23a559] bg-[#23a559]/15 px-3 py-1.5 rounded-lg">
            {statusMsg}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-[#949ba4] absolute left-3 top-2.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search 47+ commands..."
            className="w-full rounded-lg bg-[#2b2d31] border border-[#3f4147] pl-9 pr-3 py-2 text-sm text-white"
          />
        </div>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="rounded-lg bg-[#2b2d31] border border-[#3f4147] px-3 py-2 text-sm text-white"
        >
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filtered.map((cmd) => (
          <div
            key={cmd.name}
            className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-white text-sm">/{cmd.name}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-[#1e1f22] text-[#949ba4]">
                    {cmd.category}
                  </span>
                </div>
                <p className="text-xs text-[#b5bac1] mt-1">{cmd.description}</p>
              </div>
              <button
                onClick={() => void saveRule(cmd, { ...cmd.rule, enabled: !cmd.rule.enabled })}
                disabled={saving === cmd.name}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition ${
                  cmd.rule.enabled
                    ? 'bg-[#23a559]/20 text-[#23a559] border border-[#23a559]/40'
                    : 'bg-[#da373c]/20 text-[#da373c] border border-[#da373c]/40'
                }`}
              >
                {cmd.rule.enabled ? 'Enabled' : 'Disabled'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[#3f4147]">
              <div>
                <label className="block text-[11px] text-[#949ba4] mb-1">Allowed Channel</label>
                <select
                  value={cmd.rule.allowedChannelIds[0] ?? ''}
                  onChange={(e) =>
                    void saveRule(cmd, {
                      ...cmd.rule,
                      allowedChannelIds: e.target.value ? [e.target.value] : [],
                    })
                  }
                  className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-2 py-1.5 text-xs text-white"
                >
                  <option value="">All Channels</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      #{ch.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[#949ba4] mb-1">Allowed Role</label>
                <select
                  value={cmd.rule.allowedRoleIds[0] ?? ''}
                  onChange={(e) =>
                    void saveRule(cmd, {
                      ...cmd.rule,
                      allowedRoleIds: e.target.value ? [e.target.value] : [],
                    })
                  }
                  className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-2 py-1.5 text-xs text-white"
                >
                  <option value="">Everyone</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      @{r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[#949ba4] mb-1">Cooldown (sec)</label>
                <input
                  type="number"
                  min={0}
                  max={86400}
                  value={cmd.rule.cooldownSeconds}
                  onChange={(e) =>
                    setCommands((prev) =>
                      prev.map((c) =>
                        c.name === cmd.name
                          ? { ...c, rule: { ...c.rule, cooldownSeconds: Number(e.target.value) || 0 } }
                          : c,
                      ),
                    )
                  }
                  onBlur={() => void saveRule(cmd, cmd.rule)}
                  className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-2 py-1.5 text-xs text-white"
                />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ConsoleTab() {
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [selectedCmd, setSelectedCmd] = useState('ping');
  const [channelId, setChannelId] = useState('');
  const [options, setOptions] = useState<Record<string, string>>({});
  const [output, setOutput] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/commands', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as {
          commands: CommandItem[];
          channels: GuildChannelBrief[];
        };
        setCommands(data.commands);
        setChannels(data.channels);
        if (data.channels[0]) setChannelId(data.channels[0].id);
      }
    })();
  }, []);

  const currentCmd = commands.find((c) => c.name === selectedCmd);
  const flatOptions = (currentCmd?.options ?? []).filter((o) => o.type !== 1);

  const runCommand = async () => {
    setRunning(true);
    setOutput(null);
    try {
      const res = await fetch(`/api/commands/${encodeURIComponent(selectedCmd)}/execute`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: channelId || undefined,
          options,
        }),
      });
      const data = (await res.json()) as { output?: string; error?: string };
      setOutput(res.ok ? (data.output ?? 'Done.') : `Error: ${data.error ?? 'Execution failed'}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h2 className="text-2xl font-bold text-white">Bot Console</h2>
        <p className="text-sm text-[#949ba4]">
          Execute supported bot actions and announcements directly from the dashboard.
        </p>
      </div>

      <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#b5bac1] mb-1">Command</label>
            <select
              value={selectedCmd}
              onChange={(e) => {
                setSelectedCmd(e.target.value);
                setOptions({});
              }}
              className="w-full rounded-lg bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
            >
              {commands.map((c) => (
                <option key={c.name} value={c.name}>
                  /{c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#b5bac1] mb-1">Target Channel</label>
            <select
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              className="w-full rounded-lg bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
            >
              <option value="">(None / Direct Output)</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  #{ch.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {flatOptions.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-[#3f4147]">
            <div className="text-xs font-semibold text-[#949ba4] uppercase">Parameters</div>
            {flatOptions.map((opt) => (
              <div key={opt.name}>
                <label className="block text-xs text-[#b5bac1] mb-1">
                  {opt.name} {opt.required ? '*' : ''} — {opt.description}
                </label>
                <input
                  value={options[opt.name] ?? ''}
                  onChange={(e) => setOptions((prev) => ({ ...prev, [opt.name]: e.target.value }))}
                  className="w-full rounded-lg bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
                />
              </div>
            ))}
          </div>
        )}

        <button
          onClick={() => void runCommand()}
          disabled={running}
          className="inline-flex items-center gap-2 rounded-lg bg-[#5865f2] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4752c4] disabled:opacity-50"
        >
          <Play className="h-4 w-4" />
          {running ? 'Running...' : 'Run Command'}
        </button>

        {output && (
          <div className="rounded-lg bg-[#1e1f22] border border-[#3f4147] p-4 font-mono text-xs text-[#f2f3f5]">
            {output}
          </div>
        )}
      </div>
    </div>
  );
}

export function MessagesTab() {
  const [messages, setMessages] = useState<CustomMessageItem[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [name, setName] = useState('Role Selector Panel');
  const [channelId, setChannelId] = useState('');
  const [title, setTitle] = useState('Choose Your Roles');
  const [description, setDescription] = useState('Click a button below to toggle your server role.');
  const [color, setColor] = useState('#5865f2');
  const [footer, setFooter] = useState('Chancellor Shiba Control Center');
  const [buttons, setButtons] = useState<CustomMessageButton[]>([
    { label: 'Get Role', style: 'Primary', actionType: 'toggle_role', roleId: null, replyText: null },
  ]);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/messages', { credentials: 'include' });
    if (res.ok) {
      const data = (await res.json()) as {
        messages: CustomMessageItem[];
        roles: GuildRoleBrief[];
        channels: GuildChannelBrief[];
      };
      setMessages(data.messages);
      setRoles(data.roles);
      setChannels(data.channels);
      if (!channelId && data.channels[0]) setChannelId(data.channels[0].id);
    }
  }, [channelId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (): Promise<string | null> => {
    setStatus(null);
    const res = await fetch('/api/messages', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: editingId,
        name,
        channelId: channelId || null,
        payload: { title, description, color, footer, buttons },
      }),
    });
    const data = (await res.json()) as { message?: CustomMessageItem; error?: string };
    if (!res.ok || !data.message) {
      setStatus(`Error: ${data.error ?? 'Save failed'}`);
      return null;
    }
    setEditingId(data.message.id);
    setStatus('Draft saved.');
    await load();
    return data.message.id;
  };

  const handlePublish = async () => {
    const id = editingId ?? (await handleSave());
    if (!id) return;
    const res = await fetch(`/api/messages/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId }),
    });
    const data = (await res.json()) as { discordMessageId?: string; error?: string };
    if (res.ok) {
      setStatus(`Published to Discord (Message ID: ${data.discordMessageId})`);
      await load();
    } else {
      setStatus(`Publish failed: ${data.error ?? 'Unknown error'}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white">Messages & Button Roles</h2>
          <p className="text-sm text-[#949ba4]">
            Build interactive embeds with role-toggle or reply buttons and publish live to Discord.
          </p>
        </div>
        {status && <span className="text-xs text-[#5865f2] font-medium">{status}</span>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#949ba4] mb-1">Panel Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-[#949ba4] mb-1">Target Channel</label>
              <select
                value={channelId}
                onChange={(e) => setChannelId(e.target.value)}
                className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
              >
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    #{ch.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-xs text-[#949ba4] mb-1">Embed Title</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-[#949ba4] mb-1">Color</label>
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="w-full h-9 rounded bg-[#1e1f22] border border-[#3f4147] p-1"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-[#949ba4] mb-1">Embed Description</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[#b5bac1]">Interactive Buttons (max 5)</span>
              {buttons.length < 5 && (
                <button
                  onClick={() =>
                    setButtons((prev) => [
                      ...prev,
                      { label: 'New Button', style: 'Secondary', actionType: 'toggle_role', roleId: null },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-xs text-[#5865f2]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Button
                </button>
              )}
            </div>

            <div className="space-y-2">
              {buttons.map((btn, idx) => (
                <div key={idx} className="rounded-lg bg-[#1e1f22] p-3 space-y-2">
                  <div className="flex gap-2">
                    <input
                      value={btn.label}
                      onChange={(e) =>
                        setButtons((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, label: e.target.value } : b)),
                        )
                      }
                      placeholder="Label"
                      className="flex-1 rounded bg-[#2b2d31] border border-[#3f4147] px-2 py-1 text-xs text-white"
                    />
                    <select
                      value={btn.actionType}
                      onChange={(e) =>
                        setButtons((prev) =>
                          prev.map((b, i) =>
                            i === idx
                              ? { ...b, actionType: e.target.value as 'toggle_role' | 'reply' }
                              : b,
                          ),
                        )
                      }
                      className="rounded bg-[#2b2d31] border border-[#3f4147] px-2 py-1 text-xs text-white"
                    >
                      <option value="toggle_role">Toggle Role</option>
                      <option value="reply">Ephemeral Reply</option>
                    </select>
                    <button
                      onClick={() => setButtons((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-[#da373c] p-1"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {btn.actionType === 'toggle_role' ? (
                    <select
                      value={btn.roleId ?? ''}
                      onChange={(e) =>
                        setButtons((prev) =>
                          prev.map((b, i) =>
                            i === idx ? { ...b, roleId: e.target.value || null } : b,
                          ),
                        )
                      }
                      className="w-full rounded bg-[#2b2d31] border border-[#3f4147] px-2 py-1 text-xs text-white"
                    >
                      <option value="">Select Role to Toggle...</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          @{r.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={btn.replyText ?? ''}
                      onChange={(e) =>
                        setButtons((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, replyText: e.target.value } : b)),
                        )
                      }
                      placeholder="Ephemeral reply text..."
                      className="w-full rounded bg-[#2b2d31] border border-[#3f4147] px-2 py-1 text-xs text-white"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex gap-2 pt-2">
            <button
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#35373c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#404249]"
            >
              <Save className="h-3.5 w-3.5" /> Save Draft
            </button>
            <button
              onClick={() => void handlePublish()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865f2] px-4 py-2 text-xs font-semibold text-white hover:bg-[#4752c4]"
            >
              <Send className="h-3.5 w-3.5" />
              {editingId ? 'Publish / Edit Live Message' : 'Publish to Channel'}
            </button>
          </div>
        </div>

        {/* Live Preview + Saved Panels */}
        <div className="space-y-4">
          <div className="rounded-xl bg-[#313338] border border-[#3f4147] p-5">
            <div className="text-[11px] uppercase tracking-wider text-[#949ba4] mb-3">
              Discord Live Preview
            </div>
            <div
              className="rounded-md bg-[#2b2d31] p-4 border-l-4"
              style={{ borderLeftColor: color }}
            >
              <div className="font-bold text-white text-sm">{title || 'Untitled'}</div>
              <div className="mt-1 text-xs text-[#dbdee1] whitespace-pre-wrap">{description}</div>
              {footer && <div className="mt-3 text-[11px] text-[#949ba4]">{footer}</div>}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {buttons.map((b, i) => (
                <span
                  key={i}
                  className="rounded bg-[#5865f2] px-3 py-1.5 text-xs font-medium text-white"
                >
                  {b.label}
                </span>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4 space-y-2">
            <div className="text-xs font-semibold text-[#949ba4] uppercase">Saved Panels</div>
            {messages.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  setEditingId(m.id);
                  setName(m.name);
                  setChannelId(m.channelId ?? '');
                  setTitle(m.payload.title);
                  setDescription(m.payload.description);
                  setColor(m.payload.color ?? '#5865f2');
                  setFooter(m.payload.footer ?? '');
                  setButtons(m.payload.buttons ?? []);
                }}
                className="w-full text-left rounded-lg bg-[#1e1f22] px-3 py-2 text-xs text-white hover:bg-[#35373c] flex justify-between"
              >
                <span>{m.name}</span>
                <span className="text-[#949ba4]">
                  {m.discordMessageId ? 'Published' : 'Draft'}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ModulesTab() {
  const [settings, setSettings] = useState<ModuleSettings>({});
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [status, setStatus] = useState<string | null>(null);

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

  const save = async () => {
    setStatus(null);
    const res = await fetch('/api/modules', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    setStatus(res.ok ? 'Module settings saved.' : 'Failed to save module settings.');
  };

  const bindingFields: Array<{ key: keyof ModuleSettings; label: string }> = [
    { key: 'modLogChannelId', label: '#mod-logs' },
    { key: 'announcementsChannelId', label: '#announcements' },
    { key: 'gamesChannelId', label: '#arcade' },
    { key: 'notesChannelId', label: '#notes' },
    { key: 'welcomeChannelId', label: '#welcome' },
  ];

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-white">Modules & Channel Bindings</h2>
          <p className="text-sm text-[#949ba4]">
            Configure module channels, welcome templates, economy rates, and auto-mod toggles.
          </p>
        </div>
        <button
          onClick={() => void save()}
          className="rounded-lg bg-[#5865f2] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4752c4]"
        >
          Save Settings
        </button>
      </div>

      {status && <div className="text-xs text-[#23a559] font-medium">{status}</div>}

      <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white">Channel Bindings</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {bindingFields.map((f) => (
            <div key={f.key}>
              <label className="block text-xs text-[#949ba4] mb-1">{f.label}</label>
              <select
                value={String(settings[f.key] ?? '')}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, [f.key]: e.target.value || null }))
                }
                className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-3 py-2 text-xs text-white"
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
      </div>

      <div className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white">Economy & Auto-Mod</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-[#949ba4] mb-1">Daily B$</label>
            <input
              type="number"
              value={settings.dailyRewardAmount ?? 100}
              onChange={(e) =>
                setSettings((p) => ({ ...p, dailyRewardAmount: Number(e.target.value) || 100 }))
              }
              className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-2 py-1.5 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-[#949ba4] mb-1">Trivia B$</label>
            <input
              type="number"
              value={settings.triviaRewardAmount ?? 25}
              onChange={(e) =>
                setSettings((p) => ({ ...p, triviaRewardAmount: Number(e.target.value) || 25 }))
              }
              className="w-full rounded bg-[#1e1f22] border border-[#3f4147] px-2 py-1.5 text-xs text-white"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-white pt-4">
            <input
              type="checkbox"
              checked={Boolean(settings.automodAntiSpam)}
              onChange={(e) => setSettings((p) => ({ ...p, automodAntiSpam: e.target.checked }))}
            />
            Anti-Spam
          </label>
          <label className="flex items-center gap-2 text-xs text-white pt-4">
            <input
              type="checkbox"
              checked={Boolean(settings.automodLinkFilter)}
              onChange={(e) => setSettings((p) => ({ ...p, automodLinkFilter: e.target.checked }))}
            />
            Link Filter
          </label>
        </div>
      </div>
    </div>
  );
}

export function MembersTab() {
  const [members, setMembers] = useState<MemberItem[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async (search: string) => {
    const res = await fetch(`/api/members?q=${encodeURIComponent(search)}`, {
      credentials: 'include',
    });
    if (res.ok) {
      const data = (await res.json()) as { members: MemberItem[]; roles: GuildRoleBrief[] };
      setMembers(data.members);
      setRoles(data.roles);
    }
  }, []);

  useEffect(() => {
    void load('');
  }, [load]);

  const adjustBucks = async (userId: string, operation: 'ADD' | 'REMOVE', amount: number) => {
    const res = await fetch(`/api/members/${encodeURIComponent(userId)}/action`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'adjust_bucks', operation, amount }),
    });
    if (res.ok) {
      setStatus(`Updated Bucks for ${userId}`);
      await load(q);
    }
  };

  const toggleRole = async (userId: string, roleId: string, hasRole: boolean) => {
    const res = await fetch(`/api/members/${encodeURIComponent(userId)}/action`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: hasRole ? 'remove_role' : 'add_role', roleId }),
    });
    const data = (await res.json()) as { error?: string };
    if (res.ok) {
      setStatus('Updated member role.');
      await load(q);
    } else {
      setStatus(`Error: ${data.error ?? 'Failed'}`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white">Member Manager</h2>
          <p className="text-sm text-[#949ba4]">Search members, inspect balances, and manage roles.</p>
        </div>
        {status && <span className="text-xs text-[#5865f2]">{status}</span>}
      </div>

      <div className="flex gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search username or Discord ID..."
          className="flex-1 rounded-lg bg-[#2b2d31] border border-[#3f4147] px-3 py-2 text-sm text-white"
        />
        <button
          onClick={() => void load(q)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865f2] px-4 py-2 text-xs font-semibold text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Search
        </button>
      </div>

      <div className="space-y-2">
        {members.map((m) => (
          <div
            key={m.userId}
            className="rounded-xl bg-[#2b2d31] border border-[#3f4147] p-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div>
              <div className="font-semibold text-white text-sm">
                {m.displayName} <span className="text-xs text-[#949ba4]">(@{m.username})</span>
              </div>
              <div className="text-xs text-[#f0b232]">Wallet: B${m.walletBalance}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => void adjustBucks(m.userId, 'ADD', 50)}
                className="rounded bg-[#23a559]/20 text-[#23a559] px-2.5 py-1 text-xs font-semibold"
              >
                +50 B$
              </button>
              <button
                onClick={() => void adjustBucks(m.userId, 'REMOVE', 50)}
                className="rounded bg-[#da373c]/20 text-[#da373c] px-2.5 py-1 text-xs font-semibold"
              >
                -50 B$
              </button>
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    void toggleRole(m.userId, e.target.value, m.roleIds.includes(e.target.value));
                  }
                }}
                className="rounded bg-[#1e1f22] border border-[#3f4147] px-2 py-1 text-xs text-white"
              >
                <option value="">Toggle Role...</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {m.roleIds.includes(r.id) ? '✓ ' : '+ '}@{r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
