import { LogOut, Search, Shield, X } from 'lucide-react';
import type { AuthUser, OverviewData, TabId } from '../types';

export interface NavItemConfig {
  id: TabId;
  label: string;
  group: 'OPERATIONS' | 'AUTOMATION' | 'COMMUNITY' | 'PERSONAL';
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  visible: boolean;
}

const TIER_STYLES: Record<AuthUser['tier'], { label: string; classes: string }> = {
  founder: {
    label: 'Founder',
    classes: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  },
  management: {
    label: 'Ops Lead',
    classes: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  moderator: {
    label: 'Moderator',
    classes: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  night_mod: {
    label: 'Night Watch',
    classes: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  student: {
    label: 'Student',
    classes: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
  },
};

export function Sidebar({
  user,
  overview,
  navItems,
  activeTab,
  mobileOpen,
  onCloseMobile,
  onSelectTab,
  onOpenPalette,
  onLogout,
}: {
  user: AuthUser;
  overview: OverviewData | null;
  navItems: NavItemConfig[];
  activeTab: TabId;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectTab: (tab: TabId) => void;
  onOpenPalette: () => void;
  onLogout: () => void;
}) {
  const groups: NavItemConfig['group'][] = ['OPERATIONS', 'AUTOMATION', 'COMMUNITY', 'PERSONAL'];
  const tierMeta = TIER_STYLES[user.tier];

  const rail = (
    <div className="flex flex-col justify-between h-full bg-[#09090B] border-r border-white/[0.07] w-[240px] shrink-0">
      <div className="p-3.5 space-y-4 overflow-y-auto">
        {/* Brand Header */}
        <div className="flex items-center justify-between px-1.5 py-1">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5865F2] text-white shadow-inner">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <div className="text-xs font-semibold text-[#F4F4F5] tracking-tight">
                Chancellor Shiba
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-[#A1A1AA] tabular-nums">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    overview?.botOnline
                      ? 'bg-emerald-400 animate-pulse'
                      : 'bg-amber-400'
                  }`}
                />
                {overview ? `${overview.gatewayPingMs} ms` : 'Connecting'}
              </div>
            </div>
          </div>

          <button
            onClick={onCloseMobile}
            className="md:hidden p-1 rounded text-[#71717A] hover:text-white"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Ctrl+K Search Trigger */}
        <button
          onClick={onOpenPalette}
          className="w-full flex items-center justify-between gap-2 rounded-lg bg-[#111114] border border-white/[0.07] px-2.5 py-1.5 text-xs text-[#71717A] hover:text-[#F4F4F5] hover:border-white/[0.12] transition"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" />
            <span>Quick jump...</span>
          </span>
          <kbd className="rounded bg-[#18181C] border border-white/[0.08] px-1.5 py-0.5 font-mono text-[10px]">
            Ctrl K
          </kbd>
        </button>

        {/* Grouped Navigation */}
        <nav className="space-y-4">
          {groups.map((group) => {
            const items = navItems.filter((i) => i.group === group && i.visible);
            if (items.length === 0) return null;
            return (
              <div key={group} className="space-y-1">
                <div className="px-2 text-[10px] font-semibold tracking-wider text-[#71717A] uppercase">
                  {group}
                </div>
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        onSelectTab(item.id);
                        onCloseMobile();
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] font-medium transition ${
                        active
                          ? 'bg-white/[0.08] text-white border border-white/[0.08]'
                          : 'text-[#A1A1AA] hover:text-[#F4F4F5] hover:bg-white/[0.04] border border-transparent'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active ? 'text-[#818CF8]' : 'text-[#71717A]'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && (
                        <span className="rounded-md bg-[#18181C] border border-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1AA] tabular-nums">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>
      </div>

      {/* User Profile Pill */}
      <div className="p-3 border-t border-white/[0.07] bg-[#111114]/60">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.username}
                className="h-8 w-8 rounded-full border border-white/[0.1]"
              />
            ) : (
              <div className="h-8 w-8 rounded-full bg-[#18181C] border border-white/[0.1] flex items-center justify-center text-xs font-semibold text-[#F4F4F5]">
                {user.username[0]?.toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#F4F4F5] truncate">
                {user.globalName ?? user.username}
              </div>
              <span
                className={`inline-block mt-0.5 rounded border px-1.5 py-0 text-[10px] font-medium ${tierMeta.classes}`}
              >
                {tierMeta.label}
              </span>
            </div>
          </div>

          <button
            onClick={onLogout}
            title="Sign out"
            className="rounded-lg p-1.5 text-[#71717A] hover:text-rose-400 hover:bg-rose-500/10 transition"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden md:block h-screen sticky top-0">{rail}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="fixed inset-0 bg-black/75 backdrop-blur-xs" onClick={onCloseMobile} />
          <div className="relative z-10 h-full">{rail}</div>
        </div>
      )}
    </>
  );
}
