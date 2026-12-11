import { useCallback, useEffect, useState } from 'react';
import { Clock, Hash, RefreshCw, Search, Settings2, Shield } from 'lucide-react';
import { SlideOverDrawer } from '../components/SlideOverDrawer';
import type { CommandItem, GuildChannelBrief, GuildRoleBrief, ToastItem } from '../types';

export function CommandsPage({
  onToast,
  initialSearch = '',
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
  initialSearch?: string;
}) {
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [query, setQuery] = useState(initialSearch);
  const [category, setCategory] = useState('ALL');
  const [editingCmd, setEditingCmd] = useState<CommandItem | null>(null);
  const [draftRule, setDraftRule] = useState<CommandItem['rule'] | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (initialSearch) setQuery(initialSearch);
  }, [initialSearch]);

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

  const saveRule = async (cmdName: string, nextRule: CommandItem['rule']) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/commands/${encodeURIComponent(cmdName)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextRule),
      });
      if (res.ok) {
        setCommands((prev) =>
          prev.map((c) => (c.name === cmdName ? { ...c, rule: nextRule } : c)),
        );
        onToast({
          type: 'success',
          title: `Updated /${cmdName}`,
          description: nextRule.enabled ? 'Command rule saved.' : 'Command disabled for non-founders.',
        });
        setEditingCmd(null);
      } else {
        onToast({ type: 'error', title: `Failed to update /${cmdName}` });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSyncCommands = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/commands/sync', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json()) as {
        syncedCount?: number;
        scope?: string;
        error?: string;
      };
      if (!res.ok) {
        onToast({
          type: 'error',
          title: 'Slash Command Sync Failed',
          description: data.error ?? 'Check Discord API connectivity and bot token.',
        });
        return;
      }
      onToast({
        type: 'success',
        title: `Synced ${data.syncedCount ?? commands.length} Slash Commands`,
        description: `Registered (${data.scope ?? 'guild'}) with Discord REST API.`,
      });
      await load();
    } finally {
      setSyncing(false);
    }
  };

  const categories = ['ALL', ...Array.from(new Set(commands.map((c) => c.category)))];
  const filtered = commands.filter((c) => {
    const matchesCat = category === 'ALL' || c.category === category;
    const q = query.trim().toLowerCase();
    return (
      matchesCat &&
      (!q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
    );
  });

  const toggleIdInList = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                onClick={() => setCategory(cat)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-[#6366F1] text-white'
                    : 'bg-[#111114] border border-white/[0.07] text-[#A1A1AA] hover:text-white'
                }`}
              >
                {cat === 'ALL' ? 'All' : cat}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-64">
            <Search className="h-3.5 w-3.5 text-[#71717A] absolute left-3 top-2.5" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter commands..."
              className="obsidian-input w-full rounded-lg pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncCommands()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-white transition shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing...' : 'Sync Slash Commands'}
          </button>
        </div>
      </div>

      {/* Clean Commands Table */}
      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/50 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-3 px-4">Command</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">Restrictions</th>
                <th className="py-3 px-4">Cooldown</th>
                <th className="py-3 px-4 text-right">Status &amp; Edit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs">
              {filtered.map((cmd) => (
                <tr key={cmd.name} className="hover:bg-white/[0.02] transition">
                  <td className="py-3 px-4">
                    <div className="font-mono font-semibold text-[#F4F4F5]">/{cmd.name}</div>
                    <div className="text-[11px] text-[#71717A] line-clamp-1 max-w-md">
                      {cmd.description}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <span className="rounded-md bg-[#18181C] border border-white/[0.07] px-2 py-0.5 text-[11px] text-[#A1A1AA]">
                      {cmd.category}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap gap-1.5">
                      {cmd.rule.allowedRoleIds.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-indigo-500/15 border border-indigo-500/25 px-1.5 py-0.5 text-[10px] text-indigo-300 tabular-nums">
                          <Shield className="h-2.5 w-2.5" />
                          {cmd.rule.allowedRoleIds.length} role(s)
                        </span>
                      )}
                      {cmd.rule.allowedChannelIds.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 border border-emerald-500/25 px-1.5 py-0.5 text-[10px] text-emerald-300 tabular-nums">
                          <Hash className="h-2.5 w-2.5" />
                          {cmd.rule.allowedChannelIds.length} ch
                        </span>
                      )}
                      {cmd.rule.allowedRoleIds.length === 0 &&
                        cmd.rule.allowedChannelIds.length === 0 && (
                          <span className="text-[#71717A]">Everyone</span>
                        )}
                    </div>
                  </td>
                  <td className="py-3 px-4 font-mono text-[#A1A1AA] tabular-nums">
                    {cmd.rule.cooldownSeconds > 0 ? `${cmd.rule.cooldownSeconds}s` : '—'}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center justify-end gap-3">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cmd.rule.enabled}
                        onClick={() =>
                          void saveRule(cmd.name, { ...cmd.rule, enabled: !cmd.rule.enabled })
                        }
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border transition ${
                          cmd.rule.enabled
                            ? 'bg-emerald-500/30 border-emerald-500/50'
                            : 'bg-white/[0.08] border-white/[0.1]'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full transition mt-0.5 ${
                            cmd.rule.enabled
                              ? 'translate-x-4 bg-emerald-400'
                              : 'translate-x-0.5 bg-[#71717A]'
                          }`}
                        />
                      </button>

                      <button
                        onClick={() => {
                          setEditingCmd(cmd);
                          setDraftRule({ ...cmd.rule });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#18181C] border border-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#E4E4E7] hover:border-white/[0.16] transition"
                      >
                        <Settings2 className="h-3 w-3" />
                        Configure
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Slide-Over Permission Drawer */}
      <SlideOverDrawer
        open={Boolean(editingCmd && draftRule)}
        title={editingCmd ? `/${editingCmd.name}` : ''}
        subtitle={editingCmd?.description}
        onClose={() => setEditingCmd(null)}
        footer={
          <>
            <button
              onClick={() => setEditingCmd(null)}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#A1A1AA] hover:text-white"
            >
              Cancel
            </button>
            <button
              disabled={saving}
              onClick={() => editingCmd && draftRule && void saveRule(editingCmd.name, draftRule)}
              className="rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Rule'}
            </button>
          </>
        }
      >
        {draftRule && (
          <div className="space-y-5">
            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-[#E4E4E7] mb-2">
                <Clock className="h-3.5 w-3.5 text-[#71717A]" />
                Per-User Cooldown (seconds)
              </label>
              <input
                type="number"
                min={0}
                max={86400}
                value={draftRule.cooldownSeconds}
                onChange={(e) =>
                  setDraftRule({ ...draftRule, cooldownSeconds: Number(e.target.value) || 0 })
                }
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-[#E4E4E7] mb-2">
                <Hash className="h-3.5 w-3.5 text-[#71717A]" />
                Allowed Channels (leave empty for all)
              </label>
              <div className="max-h-40 overflow-y-auto rounded-lg bg-[#09090B] border border-white/[0.08] p-2 space-y-1">
                {channels.map((ch) => {
                  const checked = draftRule.allowedChannelIds.includes(ch.id);
                  return (
                    <label
                      key={ch.id}
                      className="flex items-center gap-2 px-2 py-1 rounded hover:bg-white/[0.04] text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDraftRule({
                            ...draftRule,
                            allowedChannelIds: toggleIdInList(draftRule.allowedChannelIds, ch.id),
                          })
                        }
                      />
                      <span className="text-[#E4E4E7]">#{ch.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-[#E4E4E7] mb-2">
                <Shield className="h-3.5 w-3.5 text-[#71717A]" />
                Allowed Roles (leave empty for everyone)
              </label>
              <div className="max-h-44 overflow-y-auto rounded-lg bg-[#09090B] border border-white/[0.08] p-2 space-y-1">
                {roles.map((r) => {
                  const checked = draftRule.allowedRoleIds.includes(r.id);
                  return (
                    <label
                      key={r.id}
                      className="flex items-center gap-2 px-2 py-1 rounded hover:bg-white/[0.04] text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDraftRule({
                            ...draftRule,
                            allowedRoleIds: toggleIdInList(draftRule.allowedRoleIds, r.id),
                          })
                        }
                      />
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: r.colorHex }}
                      />
                      <span className="text-[#E4E4E7]">@{r.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}
