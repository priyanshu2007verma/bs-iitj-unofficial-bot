import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  FileText,
  LifeBuoy,
  Plus,
  RefreshCw,
  Save,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { ToastItem } from '../types';

type TicketDisplayMode = 'buttons' | 'select';
type TicketButtonStyle = 'Primary' | 'Secondary' | 'Success' | 'Danger';
type TicketStatus = 'OPEN' | 'CLAIMED' | 'CLOSED';

interface TicketCategoryConfig {
  id: string;
  label: string;
  description: string;
  emoji: string | null;
  style: TicketButtonStyle;
  targetCategoryId: string;
  supportRoleIds: string[];
  welcomeMessage: string;
  askSubjectModal: boolean;
  modalPrompt: string;
}

interface TicketPanel {
  id: string;
  name: string;
  channelId: string | null;
  discordMessageId: string | null;
  displayMode: TicketDisplayMode;
  title: string;
  description: string;
  embedColor: string;
  transcriptChannelId: string | null;
  maxOpenPerUser: number;
  categories: TicketCategoryConfig[];
  enabled: boolean;
}

interface SupportTicketRow {
  id: string;
  ticketNumber: number;
  categoryLabel: string;
  openerTag: string;
  claimedByTag: string | null;
  status: TicketStatus;
  subject: string | null;
  hasTranscript: boolean;
  closeReason: string | null;
  createdAt: string;
  closedAt: string | null;
}

interface OptionItem {
  id: string;
  name: string;
  colorHex?: string;
}

interface TicketsPageProps {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}

function emptyCategory(defaultCategoryId: string): TicketCategoryConfig {
  return {
    id: `cat_${Math.random().toString(36).slice(2, 7)}`,
    label: 'General Support',
    description: 'Questions, help, or general inquiries',
    emoji: null,
    style: 'Primary',
    targetCategoryId: defaultCategoryId,
    supportRoleIds: [],
    welcomeMessage: 'Thank you for reaching out! A staff member will assist you shortly.',
    askSubjectModal: false,
    modalPrompt: 'Briefly describe your issue or question',
  };
}

export function TicketsPage({ isControlAdmin, onToast }: TicketsPageProps) {
  const [subTab, setSubTab] = useState<'desk' | 'builder'>('desk');
  const [statusFilter, setStatusFilter] = useState<'ALL' | TicketStatus>('ALL');
  const [tickets, setTickets] = useState<SupportTicketRow[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(true);

  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptTitle, setTranscriptTitle] = useState('');
  const [transcriptBody, setTranscriptBody] = useState('');
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  // Panel Builder state
  const [panels, setPanels] = useState<TicketPanel[]>([]);
  const [categories, setCategories] = useState<OptionItem[]>([]);
  const [textChannels, setTextChannels] = useState<OptionItem[]>([]);
  const [roles, setRoles] = useState<OptionItem[]>([]);
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null);

  const [name, setName] = useState('Main Support Desk');
  const [displayMode, setDisplayMode] = useState<TicketDisplayMode>('buttons');
  const [title, setTitle] = useState('Support & Help Desk');
  const [description, setDescription] = useState(
    'Select the category below that best matches your issue. Please open one ticket per issue.',
  );
  const [embedColor, setEmbedColor] = useState('#5865F2');
  const [transcriptChannelId, setTranscriptChannelId] = useState('');
  const [maxOpenPerUser, setMaxOpenPerUser] = useState(1);
  const [enabled, setEnabled] = useState(true);
  const [panelCategories, setPanelCategories] = useState<TicketCategoryConfig[]>([]);
  const [publishChannelId, setPublishChannelId] = useState('');
  const [savingPanel, setSavingPanel] = useState(false);
  const [publishingPanel, setPublishingPanel] = useState(false);

  const loadTickets = useCallback(async () => {
    setLoadingTickets(true);
    try {
      const q = statusFilter === 'ALL' ? '' : `?status=${statusFilter}`;
      const res = await fetch(`/api/tickets${q}`, { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to load tickets');
      setTickets(data.tickets ?? []);
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load tickets' });
    } finally {
      setLoadingTickets(false);
    }
  }, [onToast, statusFilter]);

  const hydratePanelForm = useCallback((p: TicketPanel) => {
    setSelectedPanelId(p.id);
    setName(p.name);
    setDisplayMode(p.displayMode);
    setTitle(p.title);
    setDescription(p.description);
    setEmbedColor(p.embedColor);
    setTranscriptChannelId(p.transcriptChannelId ?? '');
    setMaxOpenPerUser(p.maxOpenPerUser);
    setEnabled(p.enabled);
    setPanelCategories(p.categories);
    if (p.channelId) setPublishChannelId(p.channelId);
  }, []);

  const loadPanels = useCallback(async () => {
    if (!isControlAdmin) return;
    try {
      const res = await fetch('/api/tickets/panels', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to load ticket panels');
      const loadedPanels: TicketPanel[] = data.panels ?? [];
      const loadedCats: OptionItem[] = data.categories ?? [];
      const loadedText: OptionItem[] = data.textChannels ?? [];
      setPanels(loadedPanels);
      setCategories(loadedCats);
      setTextChannels(loadedText);
      setRoles(data.roles ?? []);

      if (!publishChannelId && loadedText.length > 0) {
        setPublishChannelId(loadedText[0].id);
      }

      if (loadedPanels.length > 0 && !selectedPanelId) {
        hydratePanelForm(loadedPanels[0]);
      } else if (loadedPanels.length === 0 && panelCategories.length === 0 && loadedCats.length > 0) {
        setPanelCategories([emptyCategory(loadedCats[0].id)]);
      }
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load panels' });
    }
  }, [hydratePanelForm, isControlAdmin, onToast, panelCategories.length, publishChannelId, selectedPanelId]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    void loadPanels();
  }, [loadPanels]);

  const handleOpenTranscript = async (ticket: SupportTicketRow) => {
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticket.id)}/transcript`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to load transcript');
      setTranscriptTitle(
        `Ticket #${String(ticket.ticketNumber).padStart(4, '0')} — ${ticket.categoryLabel}`,
      );
      setTranscriptBody(data.transcriptMarkdown ?? '');
      setTranscriptOpen(true);
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load transcript' });
    }
  };

  const handleRemoteClose = async (ticketId: string) => {
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ reason: 'Closed remotely by staff via Dashboard' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to close ticket');
      onToast({ type: 'success', title: 'Ticket closed and transcript archived.' });
      await loadTickets();
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to close ticket' });
    }
  };

  const handleNewPanel = () => {
    setSelectedPanelId(null);
    setName('New Support Panel');
    setDisplayMode('buttons');
    setTitle('Support & Help Desk');
    setDescription(
      'Select the category below that best matches your issue. Please open one ticket per issue.',
    );
    setEmbedColor('#5865F2');
    setTranscriptChannelId('');
    setMaxOpenPerUser(1);
    setEnabled(true);
    setPanelCategories(categories.length > 0 ? [emptyCategory(categories[0].id)] : []);
  };

  const handleSavePanel = async () => {
    if (panelCategories.length === 0) {
      onToast({ type: 'error', title: 'Add at least one ticket category.' });
      return;
    }
    setSavingPanel(true);
    try {
      const payload = {
        name: name.trim(),
        displayMode,
        title: title.trim(),
        description: description.trim(),
        embedColor,
        transcriptChannelId: transcriptChannelId || null,
        maxOpenPerUser: Number(maxOpenPerUser) || 1,
        categories: panelCategories,
        enabled,
      };
      const url = selectedPanelId
        ? `/api/tickets/panels/${encodeURIComponent(selectedPanelId)}`
        : '/api/tickets/panels';
      const method = selectedPanelId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to save ticket panel');
      onToast({ type: 'success', title: 'Ticket panel saved.' });
      setSelectedPanelId(data.panel.id);
      await loadPanels();
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to save panel' });
    } finally {
      setSavingPanel(false);
    }
  };

  const handlePublishPanel = async () => {
    if (!selectedPanelId) {
      onToast({ type: 'error', title: 'Save the panel before publishing.' });
      return;
    }
    if (!publishChannelId) {
      onToast({ type: 'error', title: 'Select a target text channel.' });
      return;
    }
    setPublishingPanel(true);
    try {
      const res = await fetch(
        `/api/tickets/panels/${encodeURIComponent(selectedPanelId)}/publish`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ channelId: publishChannelId }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to publish panel');
      onToast({ type: 'success', title: 'Ticket panel published to Discord.' });
      await loadPanels();
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to publish panel' });
    } finally {
      setPublishingPanel(false);
    }
  };

  const handleDeletePanel = async () => {
    if (!selectedPanelId) return;
    try {
      const res = await fetch(`/api/tickets/panels/${encodeURIComponent(selectedPanelId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to delete panel');
      onToast({ type: 'success', title: 'Ticket panel deleted.' });
      handleNewPanel();
      await loadPanels();
    } catch (err) {
      onToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to delete panel' });
    }
  };

  const toggleSupportRole = (catIdx: number, roleId: string) => {
    setPanelCategories((prev) =>
      prev.map((c, idx) => {
        if (idx !== catIdx) return c;
        const exists = c.supportRoleIds.includes(roleId);
        return {
          ...c,
          supportRoleIds: exists
            ? c.supportRoleIds.filter((r) => r !== roleId)
            : [...c.supportRoleIds, roleId],
        };
      }),
    );
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111114] p-1">
          <button
            type="button"
            onClick={() => setSubTab('desk')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
              subTab === 'desk'
                ? 'bg-[#18181C] text-[#F4F4F5] border border-white/[0.08]'
                : 'text-[#A1A1AA] hover:text-[#F4F4F5]'
            }`}
          >
            Ticket Desk & Transcripts
          </button>
          {isControlAdmin && (
            <button
              type="button"
              onClick={() => setSubTab('builder')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                subTab === 'builder'
                  ? 'bg-[#18181C] text-[#F4F4F5] border border-white/[0.08]'
                  : 'text-[#A1A1AA] hover:text-[#F4F4F5]'
              }`}
            >
              Panel Builder ({panels.length})
            </button>
          )}
        </div>
      </div>

      {subTab === 'desk' ? (
        <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {(['ALL', 'OPEN', 'CLAIMED', 'CLOSED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    statusFilter === st
                      ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                      : 'bg-[#18181C] text-[#A1A1AA] border border-white/[0.06] hover:text-[#F4F4F5]'
                  }`}
                >
                  {st === 'ALL' ? 'All Tickets' : st}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void loadTickets()}
              disabled={loadingTickets}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#18181C] hover:bg-white/[0.06] px-3 py-1.5 text-xs text-[#D4D4D8] transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingTickets ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {tickets.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-[#71717A]">
              No tickets match the selected filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-[#71717A]">
                    <th className="py-2 pr-4">Ticket</th>
                    <th className="py-2 pr-4">Category</th>
                    <th className="py-2 pr-4">Opener</th>
                    <th className="py-2 pr-4">Claimed By</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {tickets.map((t) => (
                    <tr key={t.id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-4 font-mono font-medium text-[#F4F4F5] tabular-nums">
                        #{String(t.ticketNumber).padStart(4, '0')}
                      </td>
                      <td className="py-2.5 pr-4 text-[#D4D4D8]">
                        <div>{t.categoryLabel}</div>
                        {t.subject && (
                          <div className="text-[11px] text-[#71717A] truncate max-w-[220px]">
                            {t.subject}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 text-[#A1A1AA]">{t.openerTag}</td>
                      <td className="py-2.5 pr-4 text-[#A1A1AA]">{t.claimedByTag ?? '—'}</td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                            t.status === 'OPEN'
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                              : t.status === 'CLAIMED'
                                ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                : 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20'
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="py-2.5 text-right space-x-2">
                        {t.hasTranscript && (
                          <button
                            type="button"
                            onClick={() => void handleOpenTranscript(t)}
                            className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#18181C] hover:bg-white/[0.06] px-2.5 py-1 text-[11px] text-[#D4D4D8] transition"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            Transcript
                          </button>
                        )}
                        {t.status !== 'CLOSED' && (
                          <button
                            type="button"
                            onClick={() => void handleRemoteClose(t.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] text-rose-400 transition"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Close
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Saved Panels Rail */}
          <div className="rounded-xl border border-white/[0.07] bg-[#111114] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F4F4F5]">Ticket Panels</span>
              <button
                type="button"
                onClick={handleNewPanel}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/30 px-2 py-1 text-[11px] font-medium text-indigo-300"
              >
                <Plus className="w-3 h-3" /> New
              </button>
            </div>
            <div className="space-y-1.5">
              {panels.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => hydratePanelForm(p)}
                  className={`w-full text-left rounded-lg px-3 py-2 text-xs transition border ${
                    selectedPanelId === p.id
                      ? 'bg-[#18181C] border-indigo-500/40 text-[#F4F4F5]'
                      : 'bg-[#09090B] border-white/[0.05] text-[#A1A1AA] hover:text-[#F4F4F5]'
                  }`}
                >
                  <div className="font-medium truncate">{p.name}</div>
                  <div className="text-[10px] text-[#71717A]">
                    {p.displayMode === 'select' ? 'Dropdown' : 'Buttons'} · {p.categories.length}{' '}
                    categories
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Panel Editor */}
          <div className="lg:col-span-3 rounded-xl border border-white/[0.07] bg-[#111114] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
                  <LifeBuoy className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#F4F4F5]">
                    {selectedPanelId ? 'Edit Ticket Panel' : 'Create Ticket Panel'}
                  </h2>
                  <p className="text-xs text-[#71717A]">
                    Configure embed, display mode, transcript log, and ticket categories
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {selectedPanelId && (
                  <button
                    type="button"
                    onClick={handleDeletePanel}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingPanel}
                  onClick={handleSavePanel}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingPanel ? 'Saving...' : 'Save Panel'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                  Internal Name
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                  Display Mode
                </label>
                <select
                  value={displayMode}
                  onChange={(e) => setDisplayMode(e.target.value as TicketDisplayMode)}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                >
                  <option value="buttons">Buttons Row</option>
                  <option value="select">Dropdown Select Menu</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                  Transcript Log Channel
                </label>
                <select
                  value={transcriptChannelId}
                  onChange={(e) => setTranscriptChannelId(e.target.value)}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                >
                  <option value="">None (DM opener only)</option>
                  {textChannels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                  Embed Title
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                    Max Open / User
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={maxOpenPerUser}
                    onChange={(e) => setMaxOpenPerUser(Number(e.target.value))}
                    className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5] tabular-nums"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                    />
                    Enabled
                  </label>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1">
                Embed Description
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-2 text-xs text-[#F4F4F5]"
              />
            </div>

            {/* Categories */}
            <div className="border-t border-white/[0.06] pt-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#F4F4F5]">
                  Ticket Categories ({panelCategories.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setPanelCategories((prev) => [
                      ...prev,
                      emptyCategory(categories[0]?.id ?? ''),
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#18181C] hover:bg-white/[0.06] px-2.5 py-1 text-[11px] text-[#D4D4D8]"
                >
                  <Plus className="w-3 h-3" /> Add Category
                </button>
              </div>

              <div className="space-y-3">
                {panelCategories.map((cat, idx) => (
                  <div
                    key={cat.id}
                    className="rounded-lg border border-white/[0.07] bg-[#18181C] p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#F4F4F5]">
                        Category #{idx + 1}: {cat.label || 'Untitled'}
                      </span>
                      {panelCategories.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPanelCategories((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-rose-400 hover:text-rose-300 text-[11px]"
                        >
                          Remove
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        placeholder="Button / Option Label"
                        value={cat.label}
                        onChange={(e) =>
                          setPanelCategories((prev) =>
                            prev.map((c, i) => (i === idx ? { ...c, label: e.target.value } : c)),
                          )
                        }
                        className="rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-1.5 text-xs text-[#F4F4F5]"
                      />
                      <select
                        value={cat.targetCategoryId}
                        onChange={(e) =>
                          setPanelCategories((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, targetCategoryId: e.target.value } : c,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-1.5 text-xs text-[#F4F4F5]"
                      >
                        <option value="">Target Discord Category...</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={cat.style}
                        onChange={(e) =>
                          setPanelCategories((prev) =>
                            prev.map((c, i) =>
                              i === idx
                                ? { ...c, style: e.target.value as TicketButtonStyle }
                                : c,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-1.5 text-xs text-[#F4F4F5]"
                      >
                        <option value="Primary">Blurple (Primary)</option>
                        <option value="Secondary">Gray (Secondary)</option>
                        <option value="Success">Green (Success)</option>
                        <option value="Danger">Red (Danger)</option>
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cat.askSubjectModal}
                          onChange={(e) =>
                            setPanelCategories((prev) =>
                              prev.map((c, i) =>
                                i === idx ? { ...c, askSubjectModal: e.target.checked } : c,
                              ),
                            )
                          }
                        />
                        Show Intake Subject Modal before creating channel
                      </label>
                    </div>

                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[#71717A] mb-1.5">
                        Support Roles (granted access)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {roles.slice(0, 12).map((r) => {
                          const active = cat.supportRoleIds.includes(r.id);
                          return (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => toggleSupportRole(idx, r.id)}
                              className={`rounded px-2 py-0.5 text-[11px] border transition ${
                                active
                                  ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-200'
                                  : 'bg-[#09090B] border-white/[0.07] text-[#A1A1AA]'
                              }`}
                            >
                              @{r.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Publish Bar */}
            {selectedPanelId && (
              <div className="border-t border-white/[0.06] pt-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                  <select
                    value={publishChannelId}
                    onChange={(e) => setPublishChannelId(e.target.value)}
                    className="rounded-lg bg-[#09090B] border border-white/[0.08] px-3 py-1.5 text-xs text-[#F4F4F5]"
                  >
                    <option value="">Select channel to publish...</option>
                    {textChannels.map((c) => (
                      <option key={c.id} value={c.id}>
                        #{c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={publishingPanel}
                  onClick={handlePublishPanel}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white"
                >
                  <Send className="w-3.5 h-3.5" />
                  {publishingPanel ? 'Publishing...' : 'Publish / Update Live Panel'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Slide-over Transcript Viewer */}
      {transcriptOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm">
          <div className="w-full max-w-2xl bg-[#111114] border-l border-white/[0.08] h-full flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.07]">
              <div>
                <h3 className="text-sm font-semibold text-[#F4F4F5]">{transcriptTitle}</h3>
                <p className="text-[11px] text-[#71717A]">Archived Markdown Transcript</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(transcriptBody);
                    setCopiedTranscript(true);
                    setTimeout(() => setCopiedTranscript(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#18181C] px-2.5 py-1 text-xs text-[#D4D4D8]"
                >
                  {copiedTranscript ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedTranscript ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={() => setTranscriptOpen(false)}
                  className="rounded-md p-1 text-[#71717A] hover:text-[#F4F4F5]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-5 text-xs font-mono text-[#D4D4D8] whitespace-pre-wrap leading-relaxed">
              {transcriptBody}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
