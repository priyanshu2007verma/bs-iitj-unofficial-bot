import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Check, ExternalLink, X } from 'lucide-react';
import type { PendingResource, ToastItem } from '../types';

export function ResourcesPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [resources, setResources] = useState<PendingResource[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/resources/pending', { credentials: 'include' });
    if (res.ok) {
      const data = (await res.json()) as { resources: PendingResource[] };
      setResources(data.resources ?? []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReview = async (id: string, action: 'approve' | 'reject') => {
    const reason =
      action === 'reject'
        ? window.prompt('Rejection reason:', 'Does not meet academic guidelines') ??
          'Rejected by staff'
        : undefined;
    setBusyId(id);
    try {
      const res = await fetch(`/api/resources/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason }),
      });
      if (res.ok) {
        setResources((prev) => prev.filter((r) => r.id !== id));
        onToast({
          type: 'success',
          title: action === 'approve' ? 'Resource approved' : 'Resource rejected',
        });
      } else {
        onToast({ type: 'error', title: 'Review action failed' });
      }
    } finally {
      setBusyId(null);
    }
  };

  if (resources.length === 0) {
    return (
      <div className="obsidian-card rounded-xl p-10 text-center space-y-2">
        <BookOpen className="h-6 w-6 text-[#71717A] mx-auto" />
        <div className="text-sm font-medium text-[#F4F4F5]">Queue is clear</div>
        <p className="text-xs text-[#71717A]">No pending student submissions await review.</p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {resources.map((item) => {
        const link = item.driveUrl ?? item.urlOrFileName;
        return (
          <div
            key={item.id}
            className="obsidian-card rounded-xl p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-md bg-indigo-500/15 border border-indigo-500/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                  {item.subjectCode}
                </span>
                <span className="text-[11px] uppercase tracking-wider text-[#71717A]">
                  {item.category}
                </span>
              </div>
              <h3 className="text-sm font-semibold text-[#F4F4F5]">{item.title}</h3>
              {link && (
                <div className="flex items-center gap-1.5 text-xs text-[#A1A1AA] break-all">
                  <ExternalLink className="h-3 w-3 shrink-0 text-[#71717A]" />
                  <span>{link}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2.5 pt-2 border-t border-white/[0.06]">
              <button
                disabled={busyId === item.id}
                onClick={() => void handleReview(item.id, 'approve')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 py-2 text-xs font-semibold text-emerald-300 transition"
              >
                <Check className="h-3.5 w-3.5" />
                Approve
              </button>
              <button
                disabled={busyId === item.id}
                onClick={() => void handleReview(item.id, 'reject')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 py-2 text-xs font-semibold text-rose-300 transition"
              >
                <X className="h-3.5 w-3.5" />
                Reject
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
