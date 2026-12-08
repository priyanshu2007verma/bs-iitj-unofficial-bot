import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Search, Terminal } from 'lucide-react';
import type { CommandItem, TabId } from '../types';

export interface PaletteNavItem {
  id: TabId;
  label: string;
  group: string;
  description: string;
}

export function CommandPalette({
  open,
  onClose,
  navItems,
  commands,
  onNavigate,
  onSelectCommand,
}: {
  open: boolean;
  onClose: () => void;
  navItems: PaletteNavItem[];
  commands: CommandItem[];
  onNavigate: (tab: TabId) => void;
  onSelectCommand?: (cmdName: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchedNav = navItems
      .filter(
        (n) =>
          !q ||
          n.label.toLowerCase().includes(q) ||
          n.group.toLowerCase().includes(q) ||
          n.description.toLowerCase().includes(q),
      )
      .map((n) => ({
        kind: 'nav' as const,
        key: `nav-${n.id}`,
        title: n.label,
        subtitle: `${n.group} — ${n.description}`,
        tabId: n.id,
      }));

    const matchedCmds = commands
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q),
      )
      .slice(0, 8)
      .map((c) => ({
        kind: 'cmd' as const,
        key: `cmd-${c.name}`,
        title: `/${c.name}`,
        subtitle: `${c.category} — ${c.description}`,
        cmdName: c.name,
      }));

    return [...matchedNav, ...matchedCmds];
  }, [commands, navItems, query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (entries.length ? (i + 1) % entries.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
      } else if (e.key === 'Enter' && entries[activeIndex]) {
        e.preventDefault();
        const item = entries[activeIndex]!;
        if (item.kind === 'nav') {
          onNavigate(item.tabId);
        } else if (onSelectCommand) {
          onSelectCommand(item.cmdName);
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, entries, onClose, onNavigate, onSelectCommand, open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4">
      <div className="fixed inset-0 bg-black/75 backdrop-blur-xs" onClick={onClose} />
      <div className="relative z-10 w-full max-w-xl rounded-2xl bg-[#111114] border border-white/[0.1] shadow-2xl overflow-hidden">
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.07]">
          <Search className="h-4 w-4 text-[#71717A] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to a page or search slash commands..."
            className="flex-1 bg-transparent text-sm text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none"
          />
          <kbd className="rounded bg-[#18181C] border border-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
          {entries.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#71717A]">
              No matching pages or commands.
            </div>
          ) : (
            entries.map((entry, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={entry.key}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    if (entry.kind === 'nav') onNavigate(entry.tabId);
                    else if (onSelectCommand) onSelectCommand(entry.cmdName);
                    onClose();
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left transition ${
                    selected ? 'bg-[#6366F1]/15 text-white' : 'text-[#A1A1AA] hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {entry.kind === 'cmd' ? (
                      <Terminal className="h-3.5 w-3.5 text-[#818CF8] shrink-0" />
                    ) : (
                      <ArrowRight className="h-3.5 w-3.5 text-[#71717A] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#F4F4F5] truncate">
                        {entry.title}
                      </div>
                      <div className="text-[11px] text-[#71717A] truncate">{entry.subtitle}</div>
                    </div>
                  </div>
                  <span className="text-[10px] uppercase tracking-wider text-[#71717A] shrink-0">
                    {entry.kind === 'cmd' ? 'Command' : 'Page'}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
