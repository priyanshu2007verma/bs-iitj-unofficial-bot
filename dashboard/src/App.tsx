import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Award,
  BookOpen,
  FileText,
  Gavel,
  Globe,
  GraduationCap,
  Layers,
  LifeBuoy,
  MessageSquarePlus,
  Mic,
  Music,
  Pin,
  Rocket,
  Scale,
  Shield,
  Sliders,
  Terminal,
  Trophy,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import { CommandPalette, type PaletteNavItem } from './components/CommandPalette';
import { Sidebar, type NavItemConfig } from './components/Sidebar';
import { ToastContainer } from './components/Toast';
import { TopBar } from './components/TopBar';
import { CommandsPage } from './pages/CommandsPage';
import { ConsolePage } from './pages/ConsolePage';
import { LandingPage } from './pages/LandingPage';
import { LearningPage } from './pages/LearningPage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { LevelsPage } from './pages/LevelsPage';
import { MembersPage } from './pages/MembersPage';
import { MessagesPage } from './pages/MessagesPage';
import { ModerationPage } from './pages/ModerationPage';
import { ModulesPage } from './pages/ModulesPage';
import { MusicPage } from './pages/MusicPage';
import { OverviewPage } from './pages/OverviewPage';
import { PersonalPage } from './pages/PersonalPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProxyPage } from './pages/ProxyPage';
import { ResourcesPage } from './pages/ResourcesPage';
import { RolesPage } from './pages/RolesPage';
import { ServerLogsPage } from './pages/ServerLogsPage';
import { SocialsPage } from './pages/SocialsPage';
import { StickyPage } from './pages/StickyPage';
import { TempVoicePage } from './pages/TempVoicePage';
import { TicketsPage } from './pages/TicketsPage';
import { WelcomePage } from './pages/WelcomePage';
import type {
  AuditLogEntry,
  AuthUser,
  CommandItem,
  OverviewData,
  TabId,
  ToastItem,
} from './types';

const PAGE_META: Record<TabId, { group: string; title: string; subtitle: string }> = {
  overview: {
    group: 'Operations',
    title: 'Overview & Telemetry',
    subtitle: 'Live bot gateway health, community economy, and staff audit trail',
  },
  commands: {
    group: 'Operations',
    title: 'Commands & Permissions',
    subtitle: 'Enable or restrict 47+ slash commands per role, channel, and cooldown',
  },
  console: {
    group: 'Operations',
    title: 'Bot Console',
    subtitle: 'Execute administrative bot actions and announcements with live logs',
  },
  moderation: {
    group: 'Operations',
    title: 'Moderation & Auto-Mod',
    subtitle: 'Configure Auto-Mod filters, Join Gate, reason aliases, and moderation cases',
  },
  logging: {
    group: 'Operations',
    title: 'Server Audit Logs',
    subtitle: 'Route message, member, voice, channel, role, and ban logs in real time',
  },
  welcome: {
    group: 'Automation',
    title: 'Welcome & Goodbye',
    subtitle: 'Configure member join/leave greetings with live placeholder previews',
  },
  sticky: {
    group: 'Automation',
    title: 'Sticky Messages',
    subtitle: 'Pin automated reminders to the bottom of active channels',
  },
  'temp-voice': {
    group: 'Automation',
    title: 'Temp Voice Channels',
    subtitle: 'Configure Join-to-Create voice hubs, master panels, and live rooms',
  },
  tickets: {
    group: 'Automation',
    title: 'Support Tickets',
    subtitle: 'Build ticket panels, manage live support threads, and inspect transcripts',
  },
  music: {
    group: 'Automation',
    title: 'Music System',
    subtitle: 'Diva-style single-channel requests with multi-bot voice worker pool',
  },
  proxy: {
    group: 'Community',
    title: 'Proxy & Appeals',
    subtitle: 'Manage proxy board routing, reliability scores, and no-show appeals',
  },
  learning: {
    group: 'Community',
    title: 'Learning Tracks',
    subtitle: 'Publish video learning modules with 16:9 previews, timed checks, and XP/B$ rewards',
  },
  socials: {
    group: 'Community',
    title: 'Socials Directory',
    subtitle: 'Manage linked GitHub & LinkedIn profiles and refresh live Discord directory panels',
  },
  projects: {
    group: 'Community',
    title: 'Project Showcase',
    subtitle: 'Configure builder bounties, cooldowns, moderation, and sticky showcase launcher',
  },
  levels: {
    group: 'Community',
    title: 'XP & Levels',
    subtitle: 'Configure passive XP rates, milestone role rewards, and the live XP leaderboard',
  },
  messages: {
    group: 'Automation',
    title: 'Messages & Button Roles',
    subtitle: 'Design interactive embeds with role-toggle buttons and publish to Discord',
  },
  modules: {
    group: 'Automation',
    title: 'Modules & Channel Bindings',
    subtitle: 'Configure channel routes, welcome templates, economy rates, and auto-mod',
  },
  roles: {
    group: 'Community',
    title: 'Role Hierarchy',
    subtitle: 'Map Discord roles to permission tiers with live bot boundary checks',
  },
  members: {
    group: 'Community',
    title: 'Member Directory',
    subtitle: 'Search community members, adjust Bucks balances, and toggle roles',
  },
  resources: {
    group: 'Community',
    title: 'Resource Review Queue',
    subtitle: 'Approve or reject pending student notes and academic links',
  },
  me: {
    group: 'Personal',
    title: 'Bucks Vault & Cipher Studio',
    subtitle: 'Claim daily rewards, inspect your arcade record, and use SB1 cipher tools',
  },
  leaderboard: {
    group: 'Personal',
    title: 'Leaderboard & Arcade',
    subtitle: 'Top Chancellor Shiba Bucks holders and recent match settlements',
  },
};

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [cmdSearchSeed, setCmdSearchSeed] = useState('');

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...t, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 4000);
  }, []);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) setUser((await res.json()) as AuthUser);
      else setUser(null);
    } catch {
      setUser(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadOverviewAndPaletteData = useCallback(async () => {
    if (!user) return;
    const ovRes = await fetch('/api/overview', { credentials: 'include' });
    if (ovRes.ok) setOverview((await ovRes.json()) as OverviewData);

    if (user.isStaff) {
      const aRes = await fetch('/api/audit', { credentials: 'include' });
      if (aRes.ok) {
        const aData = (await aRes.json()) as { logs: AuditLogEntry[] };
        setAuditLogs(aData.logs ?? []);
      }
    }

    if (user.tier === 'founder' || user.tier === 'management') {
      const cRes = await fetch('/api/commands', { credentials: 'include' });
      if (cRes.ok) {
        const cData = (await cRes.json()) as { commands: CommandItem[] };
        setCommands(cData.commands ?? []);
      }
    }
  }, [user]);

  useEffect(() => {
    void loadOverviewAndPaletteData();
  }, [loadOverviewAndPaletteData]);

  const isControlAdmin = user ? user.tier === 'founder' || user.tier === 'management' : false;

  const navItems: NavItemConfig[] = useMemo(
    () => [
      { id: 'overview', label: 'Overview', group: 'OPERATIONS', icon: Activity, visible: true },
      {
        id: 'commands',
        label: 'Commands',
        group: 'OPERATIONS',
        icon: Sliders,
        badge: commands.length ? String(commands.length) : '47+',
        visible: isControlAdmin,
      },
      { id: 'console', label: 'Bot Console', group: 'OPERATIONS', icon: Terminal, visible: isControlAdmin },
      {
        id: 'moderation',
        label: 'Moderation & Auto-Mod',
        group: 'OPERATIONS',
        icon: Gavel,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'logging',
        label: 'Server Logs',
        group: 'OPERATIONS',
        icon: FileText,
        visible: isControlAdmin,
      },
      {
        id: 'welcome',
        label: 'Welcome & Goodbye',
        group: 'AUTOMATION',
        icon: UserPlus,
        visible: isControlAdmin,
      },
      {
        id: 'sticky',
        label: 'Sticky Messages',
        group: 'AUTOMATION',
        icon: Pin,
        visible: isControlAdmin,
      },
      {
        id: 'temp-voice',
        label: 'Temp Voice',
        group: 'AUTOMATION',
        icon: Mic,
        visible: isControlAdmin,
      },
      {
        id: 'tickets',
        label: 'Support Tickets',
        group: 'AUTOMATION',
        icon: LifeBuoy,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'music',
        label: 'Music System',
        group: 'AUTOMATION',
        icon: Music,
        visible: isControlAdmin,
      },
      {
        id: 'messages',
        label: 'Message Builder',
        group: 'AUTOMATION',
        icon: MessageSquarePlus,
        visible: isControlAdmin,
      },
      {
        id: 'modules',
        label: 'Modules & Channels',
        group: 'AUTOMATION',
        icon: Layers,
        visible: isControlAdmin,
      },
      {
        id: 'roles',
        label: 'Role Hierarchy',
        group: 'COMMUNITY',
        icon: Shield,
        visible: Boolean(user?.isFounder),
      },
      { id: 'members', label: 'Members', group: 'COMMUNITY', icon: Users, visible: isControlAdmin },
      {
        id: 'resources',
        label: 'Resource Queue',
        group: 'COMMUNITY',
        icon: BookOpen,
        badge: overview?.pendingReviews ? String(overview.pendingReviews) : undefined,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'proxy',
        label: 'Proxy & Appeals',
        group: 'COMMUNITY',
        icon: Scale,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'learning',
        label: 'Learning Tracks',
        group: 'COMMUNITY',
        icon: GraduationCap,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'socials',
        label: 'Socials Directory',
        group: 'COMMUNITY',
        icon: Globe,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'projects',
        label: 'Project Showcase',
        group: 'COMMUNITY',
        icon: Rocket,
        visible: Boolean(user?.isStaff),
      },
      {
        id: 'levels',
        label: 'XP & Levels',
        group: 'COMMUNITY',
        icon: Award,
        visible: Boolean(user?.isStaff),
      },
      { id: 'me', label: 'Bucks & Cipher', group: 'PERSONAL', icon: User, visible: true },
      { id: 'leaderboard', label: 'Leaderboard', group: 'PERSONAL', icon: Trophy, visible: true },
    ],
    [commands.length, isControlAdmin, overview?.pendingReviews, user?.isFounder, user?.isStaff],
  );

  const paletteNavItems: PaletteNavItem[] = useMemo(
    () =>
      navItems
        .filter((n) => n.visible)
        .map((n) => ({
          id: n.id,
          label: n.label,
          group: n.group,
          description: PAGE_META[n.id].subtitle,
        })),
    [navItems],
  );

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#09090B] text-xs text-[#71717A]">
        Initializing Control Center...
      </div>
    );
  }

  if (!user) {
    return <LandingPage />;
  }

  const meta = PAGE_META[activeTab];

  return (
    <div className="min-h-screen flex bg-[#09090B] text-[#F4F4F5]">
      <Sidebar
        user={user}
        overview={overview}
        navItems={navItems}
        activeTab={activeTab}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onSelectTab={setActiveTab}
        onOpenPalette={() => setPaletteOpen(true)}
        onLogout={async () => {
          await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
          setUser(null);
        }}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          sectionGroup={meta.group}
          title={meta.title}
          subtitle={meta.subtitle}
          onOpenMobileNav={() => setMobileOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
        />

        <main className="flex-1 p-5 md:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewPage overview={overview} auditLogs={auditLogs} isStaff={user.isStaff} />
          )}
          {activeTab === 'commands' && isControlAdmin && (
            <CommandsPage onToast={pushToast} initialSearch={cmdSearchSeed} />
          )}
          {activeTab === 'console' && isControlAdmin && <ConsolePage onToast={pushToast} />}
          {activeTab === 'moderation' && user.isStaff && (
            <ModerationPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'logging' && isControlAdmin && <ServerLogsPage onToast={pushToast} />}
          {activeTab === 'welcome' && isControlAdmin && <WelcomePage onToast={pushToast} />}
          {activeTab === 'sticky' && isControlAdmin && <StickyPage onToast={pushToast} />}
          {activeTab === 'temp-voice' && isControlAdmin && <TempVoicePage onToast={pushToast} />}
          {activeTab === 'tickets' && user.isStaff && (
            <TicketsPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'music' && isControlAdmin && <MusicPage onToast={pushToast} />}
          {activeTab === 'messages' && isControlAdmin && <MessagesPage onToast={pushToast} />}
          {activeTab === 'modules' && isControlAdmin && <ModulesPage onToast={pushToast} />}
          {activeTab === 'roles' && user.isFounder && <RolesPage onToast={pushToast} />}
          {activeTab === 'members' && isControlAdmin && <MembersPage onToast={pushToast} />}
          {activeTab === 'resources' && user.isStaff && <ResourcesPage onToast={pushToast} />}
          {activeTab === 'proxy' && user.isStaff && (
            <ProxyPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'learning' && user.isStaff && (
            <LearningPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'socials' && user.isStaff && (
            <SocialsPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'projects' && user.isStaff && (
            <ProjectsPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'levels' && user.isStaff && (
            <LevelsPage isControlAdmin={isControlAdmin} onToast={pushToast} />
          )}
          {activeTab === 'me' && <PersonalPage onToast={pushToast} />}
          {activeTab === 'leaderboard' && <LeaderboardPage />}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        navItems={paletteNavItems}
        commands={commands}
        onNavigate={(tab) => setActiveTab(tab)}
        onSelectCommand={(cmdName) => {
          setCmdSearchSeed(cmdName);
          setActiveTab('commands');
        }}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))}
      />
    </div>
  );
}
