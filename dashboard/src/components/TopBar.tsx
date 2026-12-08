import { Menu, Search } from 'lucide-react';

export function TopBar({
  sectionGroup,
  title,
  subtitle,
  onOpenMobileNav,
  onOpenPalette,
  action,
}: {
  sectionGroup: string;
  title: string;
  subtitle: string;
  onOpenMobileNav: () => void;
  onOpenPalette: () => void;
  action?: React.ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 bg-[#09090B]/85 backdrop-blur-md border-b border-white/[0.07] px-5 md:px-8 py-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onOpenMobileNav}
            className="md:hidden rounded-lg p-2 bg-[#111114] border border-white/[0.07] text-[#A1A1AA] hover:text-white"
            aria-label="Open menu"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#71717A]">
              <span>Control Center</span>
              <span>/</span>
              <span className="text-[#A1A1AA]">{sectionGroup}</span>
            </div>
            <h1 className="text-lg md:text-xl font-semibold text-[#F4F4F5] tracking-tight truncate">
              {title}
            </h1>
            <p className="text-xs text-[#71717A] truncate">{subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={onOpenPalette}
            className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-[#111114] border border-white/[0.07] px-3 py-1.5 text-xs text-[#A1A1AA] hover:text-white hover:border-white/[0.12] transition"
          >
            <Search className="h-3.5 w-3.5" />
            <span>Search</span>
            <kbd className="rounded bg-[#18181C] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">
              Ctrl K
            </kbd>
          </button>
          {action}
        </div>
      </div>
    </header>
  );
}
