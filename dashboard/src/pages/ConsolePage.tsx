import { useEffect, useState } from 'react';
import { Check, Copy, Play, Terminal } from 'lucide-react';
import type { CommandItem, GuildChannelBrief, ToastItem } from '../types';

interface ExecutionLogEntry {
  id: string;
  command: string;
  status: 'ok' | 'err';
  output: string;
  timestamp: string;
}

export function ConsolePage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [selectedCmd, setSelectedCmd] = useState('ping');
  const [channelId, setChannelId] = useState('');
  const [options, setOptions] = useState<Record<string, string>>({});
  const [logs, setLogs] = useState<ExecutionLogEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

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
      const ok = res.ok;
      const text = ok ? (data.output ?? 'Command executed.') : (data.error ?? 'Execution failed.');

      setLogs((prev) => [
        {
          id: `${Date.now()}`,
          command: `/${selectedCmd}`,
          status: ok ? 'ok' : 'err',
          output: text,
          timestamp: new Date().toLocaleTimeString(),
        },
        ...prev,
      ]);

      onToast({
        type: ok ? 'success' : 'error',
        title: ok ? `Executed /${selectedCmd}` : `Failed /${selectedCmd}`,
        description: text.slice(0, 90),
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Command Runner */}
      <div className="lg:col-span-5 obsidian-card rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-white/[0.07] pb-3">
          <Terminal className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Command Parameters</h2>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1.5">Slash Command</label>
            <select
              value={selectedCmd}
              onChange={(e) => {
                setSelectedCmd(e.target.value);
                setOptions({});
              }}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs font-mono"
            >
              {commands.map((c) => (
                <option key={c.name} value={c.name}>
                  /{c.name} ({c.category})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A1A1AA] mb-1.5">Target Channel</label>
            <select
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="">(None — Direct Output)</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  #{ch.name}
                </option>
              ))}
            </select>
          </div>

          {flatOptions.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-white/[0.07]">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                Schema Arguments
              </div>
              {flatOptions.map((opt) => (
                <div key={opt.name}>
                  <label className="block text-xs text-[#E4E4E7] mb-1">
                    <span className="font-mono text-indigo-300">{opt.name}</span>
                    {opt.required && <span className="text-rose-400 ml-1">*</span>}
                    {opt.description && (
                      <span className="text-[#71717A] ml-1.5">— {opt.description}</span>
                    )}
                  </label>
                  <input
                    value={options[opt.name] ?? ''}
                    onChange={(e) =>
                      setOptions((prev) => ({ ...prev, [opt.name]: e.target.value }))
                    }
                    className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          onClick={() => void runCommand()}
          disabled={running}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2.5 text-xs font-semibold text-white transition disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {running ? 'Executing...' : 'Run Command'}
        </button>
      </div>

      {/* Right: Formatted Execution Log */}
      <div className="lg:col-span-7 obsidian-card rounded-xl p-5 flex flex-col min-h-[420px]">
        <div className="flex items-center justify-between border-b border-white/[0.07] pb-3 mb-4">
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Execution Output</h2>
          <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
            {logs.length} run(s)
          </span>
        </div>

        {logs.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[#71717A]">
            Select a command on the left and click Run Command to inspect output.
          </div>
        ) : (
          <div className="space-y-3 overflow-y-auto max-h-[460px]">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl bg-[#09090B] border border-white/[0.07] p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        entry.status === 'ok'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-rose-500/15 text-rose-400'
                      }`}
                    >
                      {entry.status === 'ok' ? 'SUCCESS' : 'ERROR'}
                    </span>
                    <span className="font-mono text-xs font-semibold text-white">
                      {entry.command}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-[#71717A] tabular-nums">
                      {entry.timestamp}
                    </span>
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(entry.output);
                        setCopiedId(entry.id);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="text-[#71717A] hover:text-white transition"
                      aria-label="Copy output"
                    >
                      {copiedId === entry.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <pre className="font-mono text-xs text-[#D4D4D8] whitespace-pre-wrap break-words">
                  {entry.output}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
