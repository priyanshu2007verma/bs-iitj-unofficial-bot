import { useEffect } from 'react';
import { X } from 'lucide-react';

export function SlideOverDrawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />
      <aside className="relative z-10 w-full max-w-md bg-[#111114] border-l border-white/[0.08] shadow-2xl flex flex-col h-full">
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-white/[0.07]">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-[#F4F4F5] truncate">{title}</h3>
            {subtitle && <p className="text-xs text-[#A1A1AA] mt-0.5 truncate">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#71717A] hover:text-[#F4F4F5] hover:bg-white/[0.06] transition"
            aria-label="Close drawer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">{children}</div>

        {footer && (
          <div className="px-6 py-4 border-t border-white/[0.07] bg-[#09090B]/60 flex items-center justify-end gap-2.5">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
}
