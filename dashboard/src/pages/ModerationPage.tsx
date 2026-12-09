import { useCallback, useEffect, useState } from 'react';
import { Gavel, Plus, Save, ShieldAlert, Trash2, UserCheck } from 'lucide-react';
import type { GuildChannelBrief, GuildRoleBrief, ToastItem } from '../types';

type AutoModAction = 'delete' | 'warn' | 'timeout' | 'delete_warn';

interface RuleConfig {
  enabled: boolean;
  action: AutoModAction;
  timeoutMinutes: number;
  threshold: number;
  allowedDomains: string[];
  wordList: string[];
  exemptRoleIds: string[];
  exemptChannelIds: string[];
}

type RuleKey =
  | 'antiInvite'
  | 'antiLink'
  | 'antiSpam'
  | 'antiMassMention'
  | 'badWords'
  | 'capsFilter';

interface EscalationRule {
  threshold: number;
  action: 'TIMEOUT' | 'KICK' | 'BAN';
  duration?: string;
}

interface UserNote {
  id: string;
  userId: string;
  authorId: string;
  note: string;
  createdAt: string;
}

interface AutoModConfig {
  enabled: boolean;
  modLogChannelId: string | null;
  dmOnPunish: boolean;
  reasonAliases: Record<string, string>;
  rules: Record<RuleKey, RuleConfig>;
  joinGate: {
    enabled: boolean;
    minAccountAgeDays: number;
    blockDefaultAvatar: boolean;
    autoRoleIds: string[];
    action: 'kick' | 'timeout';
  };
  escalationRules?: EscalationRule[];
}

interface ModCase {
  id: string;
  caseNumber: number;
  userId: string;
  moderatorId: string;
  action: string;
  reason: string;
  active: boolean;
  createdAt: string;
}

const RULE_META: Array<{ key: RuleKey; label: string; desc: string; thresholdLabel?: string }> = [
  { key: 'antiInvite', label: 'Anti-Invite', desc: 'Block external Discord invite links' },
  { key: 'antiLink', label: 'Anti-Link', desc: 'Block URLs outside allowed domains' },
  {
    key: 'antiSpam',
    label: 'Anti-Spam Flood',
    desc: 'Trigger when a member sends too many messages in 6s',
    thresholdLabel: 'Msgs / 6s',
  },
  {
    key: 'antiMassMention',
    label: 'Anti-Mass-Mention',
    desc: 'Block messages pinging too many users or roles',
    thresholdLabel: 'Max Mentions',
  },
  { key: 'badWords', label: 'Bad Words Filter', desc: 'Block prohibited words and phrases' },
  {
    key: 'capsFilter',
    label: 'Excess Caps Filter',
    desc: 'Block messages exceeding uppercase percentage',
    thresholdLabel: 'Caps %',
  },
];

export function ModerationPage({
  isControlAdmin,
  onToast,
}: {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [config, setConfig] = useState<AutoModConfig | null>(null);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [cases, setCases] = useState<ModCase[]>([]);
  const [newAliasKey, setNewAliasKey] = useState('');
  const [newAliasVal, setNewAliasVal] = useState('');
  const [noteUserId, setNoteUserId] = useState('');
  const [notes, setNotes] = useState<UserNote[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const casesRes = await fetch('/api/moderation/cases', { credentials: 'include' });
    if (casesRes.ok) {
      const cData = (await casesRes.json()) as { cases: ModCase[] };
      setCases(cData.cases ?? []);
    }

    if (isControlAdmin) {
      const amRes = await fetch('/api/moderation/automod', { credentials: 'include' });
      if (amRes.ok) {
        const aData = (await amRes.json()) as {
          config: AutoModConfig;
          roles: GuildRoleBrief[];
          channels: GuildChannelBrief[];
        };
        setConfig(aData.config);
        setRoles(aData.roles);
        setChannels(aData.channels);
      }
    }
  }, [isControlAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveConfig = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const res = await fetch('/api/moderation/automod', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = (await res.json()) as { error?: string };
      if (res.ok) {
        onToast({ type: 'success', title: 'Auto-Mod & Join Gate saved' });
      } else {
        onToast({ type: 'error', title: 'Save failed', description: data.error });
      }
    } finally {
      setSaving(false);
    }
  };

  const handlePardon = async (caseNumber: number) => {
    const reason =
      window.prompt(`Pardon reason for Case #${caseNumber}:`, 'Pardoned via dashboard') ??
      'Pardoned via dashboard';
    const res = await fetch(`/api/moderation/cases/${caseNumber}/pardon`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    if (res.ok) {
      onToast({ type: 'success', title: `Case #${caseNumber} pardoned` });
      void load();
    } else {
      onToast({ type: 'error', title: `Failed to pardon Case #${caseNumber}` });
    }
  };

  const fetchNotes = async () => {
    if (!/^\d{17,20}$/.test(noteUserId.trim())) {
      onToast({ type: 'error', title: 'Enter a valid 17-20 digit Discord User ID' });
      return;
    }
    const res = await fetch(
      `/api/moderation/notes?userId=${encodeURIComponent(noteUserId.trim())}`,
      { credentials: 'include' },
    );
    const data = (await res.json()) as { notes?: UserNote[]; error?: string };
    if (res.ok) {
      setNotes(data.notes ?? []);
    } else {
      onToast({ type: 'error', title: data.error ?? 'Failed to load notes' });
    }
  };

  return (
    <div className="space-y-6">
      {isControlAdmin && config && (
        <>
          {/* Global Auto-Mod Controls */}
          <div className="obsidian-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-6">
              <label className="flex items-center gap-2 text-xs font-medium text-[#F4F4F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                />
                Auto-Mod Enabled
              </label>

              <label className="flex items-center gap-2 text-xs font-medium text-[#F4F4F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.dmOnPunish}
                  onChange={(e) => setConfig({ ...config, dmOnPunish: e.target.checked })}
                />
                DM Member on Punishment
              </label>

              <div className="flex items-center gap-2">
                <span className="text-xs text-[#A1A1AA]">Mod Log Channel:</span>
                <select
                  value={config.modLogChannelId ?? ''}
                  onChange={(e) =>
                    setConfig({ ...config, modLogChannelId: e.target.value || null })
                  }
                  className="obsidian-input rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="">— Unbound —</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              disabled={saving}
              onClick={() => void saveConfig()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white transition"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Moderation Config'}
            </button>
          </div>

          {/* 6 Auto-Mod Rules */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {RULE_META.map((meta) => {
              const rule = config.rules[meta.key];
              const updateRule = (patch: Partial<RuleConfig>) =>
                setConfig({
                  ...config,
                  rules: { ...config.rules, [meta.key]: { ...rule, ...patch } },
                });

              return (
                <div key={meta.key} className="obsidian-card rounded-xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#F4F4F5]">
                        <ShieldAlert className="h-3.5 w-3.5 text-indigo-400" />
                        {meta.label}
                      </div>
                      <p className="text-[11px] text-[#71717A] mt-0.5">{meta.desc}</p>
                    </div>

                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => updateRule({ enabled: e.target.checked })}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/[0.06]">
                    <div>
                      <label className="block text-[10px] text-[#71717A] mb-1">Action</label>
                      <select
                        value={rule.action}
                        onChange={(e) =>
                          updateRule({ action: e.target.value as AutoModAction })
                        }
                        className="obsidian-input w-full rounded px-2 py-1 text-xs"
                      >
                        <option value="delete">Delete</option>
                        <option value="warn">Warn</option>
                        <option value="delete_warn">Delete + Warn</option>
                        <option value="timeout">Timeout</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[10px] text-[#71717A] mb-1">
                        Timeout (min)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={rule.timeoutMinutes}
                        onChange={(e) =>
                          updateRule({ timeoutMinutes: Number(e.target.value) || 10 })
                        }
                        className="obsidian-input w-full rounded px-2 py-1 text-xs font-mono tabular-nums"
                      />
                    </div>

                    {meta.thresholdLabel && (
                      <div>
                        <label className="block text-[10px] text-[#71717A] mb-1">
                          {meta.thresholdLabel}
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={rule.threshold}
                          onChange={(e) =>
                            updateRule({ threshold: Number(e.target.value) || 5 })
                          }
                          className="obsidian-input w-full rounded px-2 py-1 text-xs font-mono tabular-nums"
                        />
                      </div>
                    )}
                  </div>

                  {meta.key === 'antiLink' && (
                    <div>
                      <label className="block text-[10px] text-[#71717A] mb-1">
                        Allowed Domains (comma-separated)
                      </label>
                      <input
                        value={rule.allowedDomains.join(', ')}
                        onChange={(e) =>
                          updateRule({
                            allowedDomains: e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        className="obsidian-input w-full rounded px-2.5 py-1 text-xs font-mono"
                      />
                    </div>
                  )}

                  {meta.key === 'badWords' && (
                    <div>
                      <label className="block text-[10px] text-[#71717A] mb-1">
                        Blocked Words (comma-separated)
                      </label>
                      <input
                        value={rule.wordList.join(', ')}
                        onChange={(e) =>
                          updateRule({
                            wordList: e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        className="obsidian-input w-full rounded px-2.5 py-1 text-xs font-mono"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Join Gate & Reason Aliases */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="obsidian-card rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
                <span className="flex items-center gap-2 text-xs font-semibold text-[#F4F4F5]">
                  <UserCheck className="h-4 w-4 text-emerald-400" />
                  Join Gate &amp; Auto-Roles
                </span>
                <input
                  type="checkbox"
                  checked={config.joinGate.enabled}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      joinGate: { ...config.joinGate, enabled: e.target.checked },
                    })
                  }
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">
                    Min Account Age (days)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={config.joinGate.minAccountAgeDays}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        joinGate: {
                          ...config.joinGate,
                          minAccountAgeDays: Number(e.target.value) || 0,
                        },
                      })
                    }
                    className="obsidian-input w-full rounded px-2.5 py-1.5 text-xs font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">Gate Action</label>
                  <select
                    value={config.joinGate.action}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        joinGate: {
                          ...config.joinGate,
                          action: e.target.value as 'kick' | 'timeout',
                        },
                      })
                    }
                    className="obsidian-input w-full rounded px-2.5 py-1.5 text-xs"
                  >
                    <option value="kick">Kick</option>
                    <option value="timeout">Timeout (1h)</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.joinGate.blockDefaultAvatar}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      joinGate: { ...config.joinGate, blockDefaultAvatar: e.target.checked },
                    })
                  }
                />
                Block accounts with default Discord avatar
              </label>

              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">
                  Auto-Assign Role on Join
                </label>
                <select
                  value={config.joinGate.autoRoleIds[0] ?? ''}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      joinGate: {
                        ...config.joinGate,
                        autoRoleIds: e.target.value ? [e.target.value] : [],
                      },
                    })
                  }
                  className="obsidian-input w-full rounded px-2.5 py-1.5 text-xs"
                >
                  <option value="">— None —</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      @{r.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Reason Aliases */}
            <div className="obsidian-card rounded-xl p-5 space-y-3">
              <div className="text-xs font-semibold text-[#F4F4F5] border-b border-white/[0.07] pb-3">
                Reason Aliases
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {Object.entries(config.reasonAliases).map(([k, v]) => (
                  <div
                    key={k}
                    className="flex items-center justify-between gap-2 rounded bg-[#09090B] border border-white/[0.06] px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate">
                      <code className="text-indigo-300">{k}</code> → {v}
                    </span>
                    <button
                      onClick={() => {
                        const next = { ...config.reasonAliases };
                        delete next[k];
                        setConfig({ ...config, reasonAliases: next });
                      }}
                      className="text-[#71717A] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex gap-2 pt-1">
                <input
                  value={newAliasKey}
                  onChange={(e) => setNewAliasKey(e.target.value)}
                  placeholder="Alias (e.g. spam)"
                  className="obsidian-input w-28 rounded px-2 py-1 text-xs font-mono"
                />
                <input
                  value={newAliasVal}
                  onChange={(e) => setNewAliasVal(e.target.value)}
                  placeholder="Expanded reason..."
                  className="obsidian-input flex-1 rounded px-2 py-1 text-xs"
                />
                <button
                  onClick={() => {
                    if (!newAliasKey.trim() || !newAliasVal.trim()) return;
                    setConfig({
                      ...config,
                      reasonAliases: {
                        ...config.reasonAliases,
                        [newAliasKey.trim().toLowerCase()]: newAliasVal.trim(),
                      },
                    });
                    setNewAliasKey('');
                    setNewAliasVal('');
                  }}
                  className="rounded bg-[#18181C] border border-white/[0.1] px-2.5 py-1 text-xs text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Warning Auto-Escalation Rules */}
          <div className="obsidian-card rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-white/[0.07] pb-2.5">
              <div className="text-xs font-semibold text-[#F4F4F5]">
                Warning Auto-Escalation Thresholds
              </div>
              <button
                type="button"
                onClick={() =>
                  setConfig({
                    ...config,
                    escalationRules: [
                      ...(config.escalationRules ?? []),
                      { threshold: 3, action: 'TIMEOUT', duration: '1h' },
                    ],
                  })
                }
                className="inline-flex items-center gap-1 rounded bg-[#18181C] border border-white/[0.08] px-2 py-1 text-[11px] text-[#E4E4E7] hover:bg-white/[0.06]"
              >
                <Plus className="h-3 w-3" /> Add Rule
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(config.escalationRules ?? []).map((rule, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 rounded-lg bg-[#18181C] border border-white/[0.06] px-3 py-2 text-xs"
                >
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={rule.threshold}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        escalationRules: (config.escalationRules ?? []).map((r, i) =>
                          i === idx ? { ...r, threshold: Number(e.target.value) } : r,
                        ),
                      })
                    }
                    className="w-14 rounded bg-[#09090B] border border-white/[0.08] px-2 py-1 text-xs tabular-nums"
                  />
                  <span className="text-[11px] text-[#71717A]">warns →</span>
                  <select
                    value={rule.action}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        escalationRules: (config.escalationRules ?? []).map((r, i) =>
                          i === idx
                            ? { ...r, action: e.target.value as 'TIMEOUT' | 'KICK' | 'BAN' }
                            : r,
                        ),
                      })
                    }
                    className="rounded bg-[#09090B] border border-white/[0.08] px-2 py-1 text-xs"
                  >
                    <option value="TIMEOUT">TIMEOUT</option>
                    <option value="KICK">KICK</option>
                    <option value="BAN">BAN</option>
                  </select>
                  {rule.action === 'TIMEOUT' && (
                    <input
                      type="text"
                      value={rule.duration ?? '1h'}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          escalationRules: (config.escalationRules ?? []).map((r, i) =>
                            i === idx ? { ...r, duration: e.target.value } : r,
                          ),
                        })
                      }
                      className="w-14 rounded bg-[#09090B] border border-white/[0.08] px-2 py-1 text-xs font-mono"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setConfig({
                        ...config,
                        escalationRules: (config.escalationRules ?? []).filter((_, i) => i !== idx),
                      })
                    }
                    className="ml-auto text-rose-400 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Staff Notes Lookup */}
      <div className="obsidian-card rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-semibold text-[#F4F4F5]">Staff Notes Lookup</div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="Discord User ID..."
              value={noteUserId}
              onChange={(e) => setNoteUserId(e.target.value)}
              className="obsidian-input rounded-lg px-3 py-1.5 text-xs font-mono"
            />
            <button
              type="button"
              onClick={() => void fetchNotes()}
              className="rounded-lg bg-[#18181C] border border-white/[0.08] hover:bg-white/[0.06] px-3 py-1.5 text-xs text-[#E4E4E7]"
            >
              Load Notes
            </button>
          </div>
        </div>
        {notes.length > 0 && (
          <div className="space-y-1.5">
            {notes.map((n) => (
              <div
                key={n.id}
                className="rounded-lg bg-[#18181C] border border-white/[0.06] px-3 py-2 text-xs text-[#D4D4D8]"
              >
                <span className="font-mono text-[#71717A] mr-2">#{n.id}</span>
                {n.note}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Case Log Table */}
      <div className="obsidian-card rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.07]">
          <div className="flex items-center gap-2">
            <Gavel className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-[#F4F4F5]">Moderation Case Log</h2>
          </div>
          <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
            {cases.length} case(s)
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/[0.07] bg-[#09090B]/50 text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                <th className="py-2.5 px-4">Case</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">User ID</th>
                <th className="py-2.5 px-4">Reason</th>
                <th className="py-2.5 px-4 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs">
              {cases.map((c) => (
                <tr key={c.id} className="hover:bg-white/[0.02]">
                  <td className="py-2.5 px-4 font-mono font-semibold text-white tabular-nums">
                    #{c.caseNumber}
                  </td>
                  <td className="py-2.5 px-4">
                    <span className="rounded bg-[#18181C] border border-white/[0.08] px-2 py-0.5 font-mono text-[10px] text-indigo-300">
                      {c.action}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                    {c.userId}
                  </td>
                  <td className="py-2.5 px-4 text-[#E4E4E7] max-w-md truncate">{c.reason}</td>
                  <td className="py-2.5 px-4 text-right">
                    {c.active ? (
                      <button
                        onClick={() => void handlePardon(c.caseNumber)}
                        className="rounded bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                      >
                        Pardon
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#71717A]">Pardoned</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
