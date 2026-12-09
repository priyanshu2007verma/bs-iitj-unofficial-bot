import { useCallback, useEffect, useState } from 'react';
import { Plus, Save, Send, Trash2 } from 'lucide-react';
import type {
  CustomMessageButton,
  CustomMessageItem,
  CustomMessageSelectMenu,
  GuildChannelBrief,
  GuildRoleBrief,
  ToastItem,
} from '../types';

const COLOR_SWATCHES = ['#5865F2', '#10B981', '#F59E0B', '#F43F5E', '#8B5CF6', '#06B6D4'];

const DISCORD_BTN_STYLES: Record<CustomMessageButton['style'], string> = {
  Primary: 'bg-[#5865F2] hover:bg-[#4752C4] text-white',
  Secondary: 'bg-[#4E5058] hover:bg-[#6D6F78] text-white',
  Success: 'bg-[#248046] hover:bg-[#1A6334] text-white',
  Danger: 'bg-[#DA373C] hover:bg-[#A12828] text-white',
};

export function MessagesPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [messages, setMessages] = useState<CustomMessageItem[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [isPublished, setIsPublished] = useState(false);

  const [name, setName] = useState('Role Selector Panel');
  const [channelId, setChannelId] = useState('');
  const [title, setTitle] = useState('Choose Your Community Roles');
  const [description, setDescription] = useState(
    'Click a button below to toggle your server roles or receive quick information.',
  );
  const [color, setColor] = useState('#5865F2');
  const [footer, setFooter] = useState('Chancellor Shiba — IITJ BS Control Center');
  const [buttons, setButtons] = useState<CustomMessageButton[]>([
    { label: 'Get Role', style: 'Primary', actionType: 'toggle_role', roleId: null, replyText: null },
  ]);
  const [selectMenu, setSelectMenu] = useState<CustomMessageSelectMenu>({
    enabled: false,
    placeholder: 'Select your roles...',
    mode: 'multi',
    options: [],
  });
  const [busy, setBusy] = useState(false);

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
      setChannelId((prev) => prev || data.channels[0]?.id || '');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (): Promise<string | null> => {
    setBusy(true);
    try {
      const res = await fetch('/api/messages', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingId,
          name,
          channelId: channelId || null,
          payload: { title, description, color, footer, buttons, selectMenu },
        }),
      });
      const data = (await res.json()) as { message?: CustomMessageItem; error?: string };
      if (!res.ok || !data.message) {
        onToast({ type: 'error', title: 'Failed to save draft', description: data.error });
        return null;
      }
      setEditingId(data.message.id);
      setIsPublished(Boolean(data.message.discordMessageId));
      onToast({ type: 'success', title: 'Draft saved', description: data.message.name });
      await load();
      return data.message.id;
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    const id = editingId ?? (await handleSave());
    if (!id) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/messages/${encodeURIComponent(id)}/publish`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId }),
      });
      const data = (await res.json()) as { discordMessageId?: string; error?: string };
      if (res.ok) {
        setIsPublished(true);
        onToast({
          type: 'success',
          title: isPublished ? 'Live message updated' : 'Published to Discord',
          description: `Message ID: ${data.discordMessageId}`,
        });
        await load();
      } else {
        onToast({ type: 'error', title: 'Publish failed', description: data.error });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left: Studio Editor */}
      <div className="xl:col-span-7 obsidian-card rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Panel Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Target Channel</label>
            <select
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            >
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  #{ch.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Embed Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Accent Color</label>
            <div className="flex items-center gap-1.5">
              {COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => setColor(swatch)}
                  className={`h-6 w-6 rounded-md border transition ${
                    color.toUpperCase() === swatch ? 'border-white scale-110' : 'border-white/10'
                  }`}
                  style={{ backgroundColor: swatch }}
                  aria-label={`Select color ${swatch}`}
                />
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#A1A1AA] mb-1">
            Markdown Description
          </label>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Footer Text</label>
          <input
            value={footer}
            onChange={(e) => setFooter(e.target.value)}
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          />
        </div>

        {/* Interactive Buttons */}
        <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#E4E4E7]">
              Interactive Buttons ({buttons.length}/5)
            </span>
            {buttons.length < 5 && (
              <button
                onClick={() =>
                  setButtons((prev) => [
                    ...prev,
                    {
                      label: 'New Button',
                      style: 'Secondary',
                      actionType: 'toggle_role',
                      roleId: null,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-400 hover:text-indigo-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Button
              </button>
            )}
          </div>

          <div className="space-y-2">
            {buttons.map((btn, idx) => (
              <div
                key={idx}
                className="rounded-lg bg-[#09090B] border border-white/[0.07] p-3 space-y-2"
              >
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    value={btn.label}
                    onChange={(e) =>
                      setButtons((prev) =>
                        prev.map((b, i) => (i === idx ? { ...b, label: e.target.value } : b)),
                      )
                    }
                    placeholder="Button label"
                    className="obsidian-input sm:col-span-5 rounded px-2.5 py-1.5 text-xs"
                  />
                  <select
                    value={btn.style}
                    onChange={(e) =>
                      setButtons((prev) =>
                        prev.map((b, i) =>
                          i === idx
                            ? { ...b, style: e.target.value as CustomMessageButton['style'] }
                            : b,
                        ),
                      )
                    }
                    className="obsidian-input sm:col-span-3 rounded px-2 py-1.5 text-xs"
                  >
                    <option value="Primary">Blurple</option>
                    <option value="Secondary">Gray</option>
                    <option value="Success">Green</option>
                    <option value="Danger">Red</option>
                  </select>
                  <select
                    value={btn.actionType}
                    onChange={(e) =>
                      setButtons((prev) =>
                        prev.map((b, i) =>
                          i === idx
                            ? {
                                ...b,
                                actionType: e.target.value as CustomMessageButton['actionType'],
                              }
                            : b,
                        ),
                      )
                    }
                    className="obsidian-input sm:col-span-3 rounded px-2 py-1.5 text-xs"
                  >
                    <option value="toggle_role">Toggle Role</option>
                    <option value="reply">Ephemeral Reply</option>
                  </select>
                  <button
                    onClick={() => setButtons((prev) => prev.filter((_, i) => i !== idx))}
                    className="sm:col-span-1 flex items-center justify-center text-[#71717A] hover:text-rose-400"
                    aria-label="Remove button"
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
                    className="obsidian-input w-full rounded px-2.5 py-1.5 text-xs"
                  >
                    <option value="">Select Discord Role...</option>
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
                        prev.map((b, i) =>
                          i === idx ? { ...b, replyText: e.target.value } : b,
                        ),
                      )
                    }
                    placeholder="Ephemeral reply text..."
                    className="obsidian-input w-full rounded px-2.5 py-1.5 text-xs"
                  />
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#E4E4E7] cursor-pointer">
              <input
                type="checkbox"
                checked={selectMenu.enabled}
                onChange={(e) => setSelectMenu({ ...selectMenu, enabled: e.target.checked })}
              />
              Dropdown Select-Menu Self-Roles
            </label>
            {selectMenu.enabled && selectMenu.options.length < 25 && (
              <button
                onClick={() =>
                  setSelectMenu({
                    ...selectMenu,
                    options: [
                      ...selectMenu.options,
                      { label: 'Role Option', description: '', roleId: roles[0]?.id ?? '' },
                    ],
                  })
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-400"
              >
                <Plus className="h-3.5 w-3.5" /> Add Option
              </button>
            )}
          </div>

          {selectMenu.enabled && (
            <div className="space-y-2 rounded-lg bg-[#09090B] border border-white/[0.07] p-3">
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={selectMenu.placeholder ?? ''}
                  onChange={(e) => setSelectMenu({ ...selectMenu, placeholder: e.target.value })}
                  placeholder="Placeholder text..."
                  className="obsidian-input rounded px-2.5 py-1.5 text-xs"
                />
                <select
                  value={selectMenu.mode}
                  onChange={(e) =>
                    setSelectMenu({
                      ...selectMenu,
                      mode: e.target.value as CustomMessageSelectMenu['mode'],
                    })
                  }
                  className="obsidian-input rounded px-2.5 py-1.5 text-xs"
                >
                  <option value="multi">Multi-Select</option>
                  <option value="single">Single-Select</option>
                  <option value="toggle">Toggle Selected</option>
                  <option value="verify_only">Grant Only</option>
                </select>
              </div>
              {selectMenu.options.map((opt, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    value={opt.label}
                    onChange={(e) =>
                      setSelectMenu({
                        ...selectMenu,
                        options: selectMenu.options.map((o, i) =>
                          i === idx ? { ...o, label: e.target.value } : o,
                        ),
                      })
                    }
                    placeholder="Option label"
                    className="obsidian-input col-span-5 rounded px-2 py-1 text-xs"
                  />
                  <select
                    value={opt.roleId}
                    onChange={(e) =>
                      setSelectMenu({
                        ...selectMenu,
                        options: selectMenu.options.map((o, i) =>
                          i === idx ? { ...o, roleId: e.target.value } : o,
                        ),
                      })
                    }
                    className="obsidian-input col-span-6 rounded px-2 py-1 text-xs"
                  >
                    <option value="">Select Role...</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        @{r.name}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() =>
                      setSelectMenu({
                        ...selectMenu,
                        options: selectMenu.options.filter((_, i) => i !== idx),
                      })
                    }
                    className="col-span-1 text-[#71717A] hover:text-rose-400 flex justify-center"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2.5 pt-2">
          <button
            disabled={busy}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] hover:border-white/[0.2] px-4 py-2 text-xs font-semibold text-white transition"
          >
            <Save className="h-3.5 w-3.5" />
            Save Draft
          </button>
          <button
            disabled={busy}
            onClick={() => void handlePublish()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-2 text-xs font-semibold text-white transition"
          >
            <Send className="h-3.5 w-3.5" />
            {isPublished ? 'Update Live Message' : 'Publish to Channel'}
          </button>
        </div>
      </div>

      {/* Right: Authentic Discord Preview & Saved Drafts */}
      <div className="xl:col-span-5 space-y-5">
        <div className="rounded-xl bg-[#313338] border border-white/[0.08] p-4 shadow-xl">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#949BA4] mb-3">
            Discord Preview
          </div>
          <div className="flex items-start gap-3">
            <div className="h-9 w-9 rounded-full bg-[#5865F2] flex items-center justify-center text-xs font-bold text-white shrink-0">
              CS
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-white">Chancellor Shiba</span>
                <span className="rounded bg-[#5865F2] px-1 py-0.5 text-[9px] font-bold text-white leading-none">
                  APP
                </span>
                <span className="text-[10px] text-[#949BA4]">Today at 9:30 PM</span>
              </div>

              <div
                className="mt-1.5 rounded bg-[#2B2D31] p-3.5 border-l-4"
                style={{ borderLeftColor: color }}
              >
                <div className="text-sm font-semibold text-white">{title || 'Untitled Embed'}</div>
                <div className="mt-1 text-xs text-[#DBDEE1] whitespace-pre-wrap leading-relaxed">
                  {description}
                </div>
                {footer && <div className="mt-2.5 text-[11px] text-[#949BA4]">{footer}</div>}
              </div>

              {buttons.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {buttons.map((b, i) => (
                    <span
                      key={i}
                      className={`rounded px-3 py-1.5 text-xs font-medium ${DISCORD_BTN_STYLES[b.style]}`}
                    >
                      {b.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="obsidian-card rounded-xl p-4 space-y-2">
          <div className="text-xs font-semibold text-[#A1A1AA]">Saved Message Panels</div>
          {messages.length === 0 ? (
            <p className="text-xs text-[#71717A]">No saved panels yet.</p>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto">
              {messages.map((m) => (
                <button
                  key={m.id}
                  onClick={() => {
                    setEditingId(m.id);
                    setIsPublished(Boolean(m.discordMessageId));
                    setName(m.name);
                    setChannelId(m.channelId ?? '');
                    setTitle(m.payload.title);
                    setDescription(m.payload.description);
                    setColor(m.payload.color ?? '#5865F2');
                    setFooter(m.payload.footer ?? '');
                    setButtons(m.payload.buttons ?? []);
                    setSelectMenu(
                      m.payload.selectMenu ?? {
                        enabled: false,
                        placeholder: 'Select your roles...',
                        mode: 'multi',
                        options: [],
                      },
                    );
                  }}
                  className="w-full flex items-center justify-between rounded-lg bg-[#09090B] border border-white/[0.06] hover:border-white/[0.14] px-3 py-2 text-xs transition"
                >
                  <span className="font-medium text-[#F4F4F5] truncate">{m.name}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      m.discordMessageId
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-white/[0.06] text-[#71717A]'
                    }`}
                  >
                    {m.discordMessageId ? 'Published' : 'Draft'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>

    <ReactionRoleBinderSection channels={channels} roles={roles} onToast={onToast} />
    </div>
  );
}

function ReactionRoleBinderSection({
  channels,
  roles,
  onToast,
}: {
  channels: GuildChannelBrief[];
  roles: GuildRoleBrief[];
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [panels, setPanels] = useState<
    Array<{
      id: string;
      channelId: string;
      messageId: string;
      name: string;
      mode: 'toggle' | 'unique' | 'verify';
      mappings: Array<{ emoji: string; roleId: string; label?: string }>;
    }>
  >([]);
  const [rrName, setRrName] = useState('Self-Role Reactions');
  const [rrChannelId, setRrChannelId] = useState(channels[0]?.id ?? '');
  const [rrMessageId, setRrMessageId] = useState('');
  const [rrMode, setRrMode] = useState<'toggle' | 'unique' | 'verify'>('toggle');
  const [rrMappings, setRrMappings] = useState<
    Array<{ emoji: string; roleId: string; label?: string }>
  >([{ emoji: '🎓', roleId: roles[0]?.id ?? '' }]);
  const [rrBusy, setRrBusy] = useState(false);

  const loadPanels = async () => {
    try {
      const res = await fetch('/api/reaction-roles');
      if (!res.ok) return;
      const data = (await res.json()) as { panels?: typeof panels };
      setPanels(data.panels ?? []);
    } catch {
      // ignore transient error
    }
  };

  useState(() => {
    void loadPanels();
    return true;
  });

  const handleSaveReactionPanel = async () => {
    if (!rrChannelId || !/^\d{17,20}$/.test(rrMessageId.trim())) {
      onToast({
        type: 'error',
        title: 'Invalid Target Message',
        description: 'Select a channel and enter a valid 17-20 digit Discord message ID.',
      });
      return;
    }
    const validMappings = rrMappings.filter((m) => m.emoji.trim() && m.roleId);
    if (validMappings.length === 0) {
      onToast({
        type: 'error',
        title: 'No Emoji Mappings',
        description: 'Add at least one emoji-to-role mapping.',
      });
      return;
    }

    setRrBusy(true);
    try {
      const res = await fetch('/api/reaction-roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: rrName.trim() || 'Reaction Roles',
          channelId: rrChannelId,
          messageId: rrMessageId.trim(),
          inputType: 'reactions',
          mode: rrMode,
          mappings: validMappings,
          enabled: true,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast({
          type: 'error',
          title: 'Failed to Sync Reaction Roles',
          description: data.error ?? 'Check bot permissions and role hierarchy.',
        });
        return;
      }
      onToast({
        type: 'success',
        title: 'Reaction Roles Synced',
        description: `Bound ${validMappings.length} emoji(s) in ${rrMode.toUpperCase()} mode.`,
      });
      await loadPanels();
    } finally {
      setRrBusy(false);
    }
  };

  const handleDeleteReactionPanel = async (messageId: string) => {
    setRrBusy(true);
    try {
      const res = await fetch(`/api/reaction-roles/${encodeURIComponent(messageId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        onToast({ type: 'info', title: 'Reaction Panel Removed' });
        await loadPanels();
      }
    } finally {
      setRrBusy(false);
    }
  };

  return (
    <div className="obsidian-card rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">
            Emoji Reaction Roles (Existing Message Binder)
          </h3>
          <p className="text-xs text-[#71717A]">
            Attach Unicode or custom &lt;:name:id&gt; reaction roles to any existing Discord message
            with Toggle, Unique, or Verify mode.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPanels()}
          className="rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7] hover:border-white/[0.2]"
        >
          Refresh Panels
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div>
          <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Panel Name</label>
          <input
            value={rrName}
            onChange={(e) => setRrName(e.target.value)}
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Channel</label>
          <select
            value={rrChannelId}
            onChange={(e) => setRrChannelId(e.target.value)}
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          >
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                #{ch.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-[#A1A1AA] mb-1">
            Target Message ID
          </label>
          <input
            value={rrMessageId}
            onChange={(e) => setRrMessageId(e.target.value)}
            placeholder="123456789012345678"
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs font-mono"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#A1A1AA] mb-1">Behavior Mode</label>
          <select
            value={rrMode}
            onChange={(e) => setRrMode(e.target.value as 'toggle' | 'unique' | 'verify')}
            className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
          >
            <option value="toggle">Toggle (Add &amp; Remove)</option>
            <option value="unique">Unique (Only 1 From Panel)</option>
            <option value="verify">Verify (One-Way Grant)</option>
          </select>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#E4E4E7]">
            Emoji → Role Mappings ({rrMappings.length}/20)
          </span>
          {rrMappings.length < 20 && (
            <button
              type="button"
              onClick={() =>
                setRrMappings((prev) => [...prev, { emoji: '✨', roleId: roles[0]?.id ?? '' }])
              }
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-400 hover:text-indigo-300"
            >
              <Plus className="h-3.5 w-3.5" /> Add Emoji Role
            </button>
          )}
        </div>

        {rrMappings.map((m, idx) => (
          <div key={idx} className="grid grid-cols-12 gap-2 items-center">
            <input
              value={m.emoji}
              onChange={(e) =>
                setRrMappings((prev) =>
                  prev.map((item, i) => (i === idx ? { ...item, emoji: e.target.value } : item)),
                )
              }
              placeholder="🎓 or <:name:id>"
              className="obsidian-input col-span-4 rounded px-2.5 py-1.5 text-xs"
            />
            <select
              value={m.roleId}
              onChange={(e) =>
                setRrMappings((prev) =>
                  prev.map((item, i) => (i === idx ? { ...item, roleId: e.target.value } : item)),
                )
              }
              className="obsidian-input col-span-7 rounded px-2.5 py-1.5 text-xs"
            >
              <option value="">Select Discord Role...</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  @{r.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setRrMappings((prev) => prev.filter((_, i) => i !== idx))}
              className="col-span-1 flex justify-center text-[#71717A] hover:text-rose-400"
              aria-label="Remove mapping"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          type="button"
          disabled={rrBusy}
          onClick={() => void handleSaveReactionPanel()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-2 text-xs font-semibold text-white transition"
        >
          <Send className="h-3.5 w-3.5" /> Sync Reactions to Message
        </button>

        {panels.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {panels.map((p) => (
              <div
                key={p.messageId}
                className="inline-flex items-center gap-2 rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-1.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => {
                    setRrName(p.name);
                    setRrChannelId(p.channelId);
                    setRrMessageId(p.messageId);
                    setRrMode(p.mode);
                    setRrMappings(p.mappings);
                  }}
                  className="text-[#F4F4F5] hover:text-indigo-400 font-medium"
                >
                  {p.name} ({p.mode})
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteReactionPanel(p.messageId)}
                  className="text-[#71717A] hover:text-rose-400"
                  aria-label="Delete reaction panel"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
