import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search, Shield, SlidersHorizontal } from 'lucide-react';
import { SlideOverDrawer } from '../components/SlideOverDrawer';
import type { GuildRoleBrief, MemberItem, ToastItem } from '../types';

export function MembersPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [members, setMembers] = useState<MemberItem[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<MemberItem | null>(null);
  const [bucksDelta, setBucksDelta] = useState('50');
  const [busy, setBusy] = useState(false);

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
    setBusy(true);
    try {
      const res = await fetch(`/api/members/${encodeURIComponent(userId)}/action`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'adjust_bucks', operation, amount }),
      });
      if (res.ok) {
        onToast({
          type: 'success',
          title: `${operation === 'ADD' ? 'Added' : 'Removed'} B$${amount}`,
        });
        await load(q);
      } else {
        onToast({ type: 'error', title: 'Bucks adjustment failed' });
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleRole = async (userId: string, roleId: string, hasRole: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/members/${encodeURIComponent(userId)}/action`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: hasRole ? 'remove_role' : 'add_role', roleId }),
      });
      const data = (await res.json()) as { error?: string };
      if (res.ok) {
        onToast({ type: 'success', title: hasRole ? 'Role removed' : 'Role added' });
        await load(q);
      } else {
        onToast({ type: 'error', title: 'Role update failed', description: data.error });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-3.5 w-3.5 text-[#71717A] absolute left-3 top-2.5" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load(q)}
            placeholder="Search username or Discord snowflake ID..."
            className="obsidian-input w-full rounded-lg pl-8 pr-3 py-2 text-xs"
          />
        </div>
        <button
          onClick={() => void load(q)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white transition"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Search
        </button>
      </div>

      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/50 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-3 px-4">Member</th>
                <th className="py-3 px-4">Discord ID</th>
                <th className="py-3 px-4">Wallet</th>
                <th className="py-3 px-4">Roles</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs">
              {members.map((m) => (
                <tr key={m.userId} className="hover:bg-white/[0.02] transition">
                  <td className="py-3 px-4">
                    <div className="font-medium text-[#F4F4F5]">{m.displayName}</div>
                    <div className="text-[11px] text-[#71717A]">@{m.username}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-[11px] text-[#71717A] tabular-nums">
                    {m.userId}
                  </td>
                  <td className="py-3 px-4 font-mono font-semibold text-amber-400 tabular-nums">
                    B$ {Number(m.walletBalance).toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-[#A1A1AA] tabular-nums">
                    {m.roleIds.length} role(s)
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      onClick={() => setSelected(m)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#E4E4E7] hover:border-white/[0.16]"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      Manage
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <SlideOverDrawer
        open={Boolean(selected)}
        title={selected ? selected.displayName : ''}
        subtitle={selected ? `@${selected.username} • ${selected.userId}` : ''}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <div className="space-y-6">
            <div className="rounded-xl bg-[#09090B] border border-white/[0.07] p-4 space-y-3">
              <div className="text-xs font-semibold text-[#F4F4F5]">Bucks Wallet Adjustment</div>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  value={bucksDelta}
                  onChange={(e) => setBucksDelta(e.target.value)}
                  className="obsidian-input flex-1 rounded-lg px-3 py-1.5 text-xs font-mono tabular-nums"
                />
                <button
                  disabled={busy}
                  onClick={() => void adjustBucks(selected.userId, 'ADD', Number(bucksDelta) || 50)}
                  className="rounded-lg bg-emerald-500/20 border border-emerald-500/30 px-3 py-1.5 text-xs font-semibold text-emerald-300"
                >
                  + Add
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void adjustBucks(selected.userId, 'REMOVE', Number(bucksDelta) || 50)
                  }
                  className="rounded-lg bg-rose-500/20 border border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-300"
                >
                  - Remove
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F5]">
                <Shield className="h-3.5 w-3.5 text-indigo-400" />
                Toggle Member Roles
              </div>
              <div className="max-h-72 overflow-y-auto rounded-xl bg-[#09090B] border border-white/[0.07] p-2 space-y-1">
                {roles.map((r) => {
                  const has = selected.roleIds.includes(r.id);
                  return (
                    <button
                      key={r.id}
                      disabled={busy}
                      onClick={() => void toggleRole(selected.userId, r.id, has)}
                      className="w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs hover:bg-white/[0.04] transition"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: r.colorHex }}
                        />
                        <span className="text-[#E4E4E7]">@{r.name}</span>
                      </span>
                      <span
                        className={`text-[10px] font-semibold ${
                          has ? 'text-emerald-400' : 'text-[#71717A]'
                        }`}
                      >
                        {has ? 'Assigned' : 'Add'}
                      </span>
                    </button>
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
