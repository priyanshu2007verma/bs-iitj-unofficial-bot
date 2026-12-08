import { useEffect, useState } from 'react';
import { AlertTriangle, Save, Shield } from 'lucide-react';
import type { GuildRoleItem, RoleConfigFields, ToastItem } from '../types';

const ROLE_SLOTS: Array<{ key: keyof RoleConfigFields; label: string; description: string }> = [
  { key: 'founderRoleId', label: 'Founder', description: 'Full server & role config control' },
  { key: 'managementRoleId', label: 'Ops Lead', description: 'Control panel & module operations' },
  { key: 'moderatorRoleId', label: 'Moderator', description: 'Moderation & resource review access' },
  { key: 'nightModRoleId', label: 'Night Watch', description: 'Overnight moderation & queue access' },
  { key: 'verifiedRoleId', label: 'IITJ BS', description: 'Verified BS IITJ student role' },
  { key: 'dualDegreeRoleId', label: 'Dual Degree', description: 'Dual degree student role' },
  { key: 'cipherRoleId', label: 'Inner Circle', description: 'Secret Cipher Language access' },
  { key: 'probationRoleId', label: 'On Probation', description: 'Restricted probation member role' },
];

export function RolesPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [rolesData, setRolesData] = useState<{
    botHighestPosition: number;
    roles: GuildRoleItem[];
    config: RoleConfigFields;
  } | null>(null);
  const [draft, setDraft] = useState<RoleConfigFields | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/roles', { credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as {
          botHighestPosition: number;
          roles: GuildRoleItem[];
          config: RoleConfigFields;
        };
        setRolesData(data);
        setDraft(data.config);
      }
    })();
  }, []);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const res = await fetch('/api/roles', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const data = (await res.json()) as { warnings?: string[]; error?: string };
      if (!res.ok) {
        onToast({ type: 'error', title: 'Save failed', description: data.error });
      } else if (data.warnings?.length) {
        onToast({
          type: 'info',
          title: 'Saved with hierarchy warning',
          description: data.warnings.join(' '),
        });
      } else {
        onToast({ type: 'success', title: 'Role hierarchy saved' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Role Slot Mapper */}
      <div className="lg:col-span-7 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-xs text-[#71717A]">
            Bot Hierarchy Boundary:{' '}
            <span className="font-mono text-indigo-300 tabular-nums">
              Position {rolesData?.botHighestPosition ?? '—'}
            </span>
          </div>
          <button
            disabled={saving || !draft}
            onClick={() => void save()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Mappings'}
          </button>
        </div>

        <div className="space-y-2.5">
          {ROLE_SLOTS.map((slot) => {
            const selectedId = draft?.[slot.key] ?? '';
            const selectedRole = rolesData?.roles.find((r) => r.id === selectedId);
            return (
              <div
                key={slot.key}
                className="obsidian-card rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full border border-white/10"
                      style={{ backgroundColor: selectedRole?.colorHex ?? '#3F3F46' }}
                    />
                    <span className="text-xs font-semibold text-[#F4F4F5]">{slot.label}</span>
                  </div>
                  <div className="text-[11px] text-[#71717A] mt-0.5">{slot.description}</div>
                  {selectedRole?.aboveBot && (
                    <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      <AlertTriangle className="h-3 w-3" />
                      Above Chancellor Shiba&apos;s highest role
                    </div>
                  )}
                </div>

                <select
                  value={selectedId}
                  onChange={(e) =>
                    setDraft((prev) =>
                      prev ? { ...prev, [slot.key]: e.target.value || null } : prev,
                    )
                  }
                  className="obsidian-input rounded-lg px-3 py-2 text-xs min-w-[210px]"
                >
                  <option value="">— Unassigned —</option>
                  {(rolesData?.roles ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      @{r.name} (Pos {r.position})
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Visual Hierarchy Stack */}
      <div className="lg:col-span-5 obsidian-card rounded-xl p-5 space-y-3 h-fit">
        <div className="flex items-center gap-2 border-b border-white/[0.07] pb-3">
          <Shield className="h-4 w-4 text-indigo-400" />
          <h3 className="text-xs font-semibold text-[#F4F4F5]">Live Discord Role Stack</h3>
        </div>
        <div className="space-y-1.5 max-h-[480px] overflow-y-auto pr-1">
          {(rolesData?.roles ?? []).map((r) => (
            <div
              key={r.id}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs border ${
                r.aboveBot
                  ? 'bg-amber-500/5 border-amber-500/20'
                  : 'bg-[#09090B] border-white/[0.06]'
              }`}
            >
              <span className="flex items-center gap-2 truncate">
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: r.colorHex }}
                />
                <span className="text-[#E4E4E7] truncate">@{r.name}</span>
              </span>
              <span className="font-mono text-[10px] text-[#71717A] tabular-nums shrink-0">
                #{r.position}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
