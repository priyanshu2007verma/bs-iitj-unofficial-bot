import { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Coins,
  Cpu,
  Lock,
  Shield,
  Sliders,
  Terminal,
} from 'lucide-react';

export function LandingPage() {
  const [previewTab, setPreviewTab] = useState<'console' | 'roles' | 'economy'>('console');

  return (
    <div className="min-h-screen bg-[#09090B] text-[#F4F4F5] flex flex-col justify-between">
      {/* Top Minimal Header */}
      <header className="border-b border-white/[0.06] px-6 md:px-12 py-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5865F2] text-white">
            <Shield className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight">Chancellor Shiba</span>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full bg-[#111114] border border-white/[0.08] px-3 py-1 text-[11px] font-medium text-[#A1A1AA]">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
          IITJ BS Unofficial Community
        </span>
      </header>

      {/* Asymmetric Hero */}
      <main className="max-w-6xl w-full mx-auto px-6 md:px-12 py-12 md:py-20 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
        <div className="lg:col-span-6 space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full bg-indigo-500/10 border border-indigo-500/25 px-3 py-1 text-xs font-medium text-indigo-300">
            <Cpu className="h-3.5 w-3.5" />
            <span>IITJ BS Control Center v2.0</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-[1.1]">
            Command, economy, and moderation in one obsidian console.
          </h1>

          <p className="text-sm sm:text-base text-[#A1A1AA] leading-relaxed max-w-xl">
            Manage 47+ Discord slash commands, configure role hierarchies, review student academic
            submissions, publish interactive button panels, and track Chancellor Shiba Bucks.
          </p>

          {/* Live Telemetry Strip */}
          <div className="grid grid-cols-3 gap-3 pt-1 max-w-md">
            <div className="obsidian-card rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[#71717A]">Gateway</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-emerald-400 tabular-nums">
                <Activity className="h-3.5 w-3.5" />
                Online
              </div>
            </div>
            <div className="obsidian-card rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[#71717A]">Modules</div>
              <div className="mt-0.5 text-xs font-semibold text-[#F4F4F5] tabular-nums">
                7 Active
              </div>
            </div>
            <div className="obsidian-card rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[#71717A]">Security</div>
              <div className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-indigo-300">
                <Lock className="h-3 w-3" />
                OAuth2 RBAC
              </div>
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-4">
            <a
              href="/api/auth/login"
              className="inline-flex items-center gap-2.5 rounded-xl bg-[#5865F2] hover:bg-[#4752C4] px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/20 transition"
            >
              <span>Continue with Discord</span>
              <ArrowRight className="h-4 w-4" />
            </a>
            <span className="text-xs text-[#71717A]">
              Restricted to verified BS IITJ server members
            </span>
          </div>
        </div>

        {/* Right Interactive Bento Preview */}
        <div className="lg:col-span-6">
          <div className="obsidian-card rounded-2xl p-4 sm:p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-[#09090B] p-1 border border-white/[0.06]">
                {[
                  { id: 'console' as const, label: 'Console', icon: Terminal },
                  { id: 'roles' as const, label: 'Roles', icon: Sliders },
                  { id: 'economy' as const, label: 'Economy', icon: Coins },
                ].map((t) => {
                  const Icon = t.icon;
                  const active = previewTab === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => setPreviewTab(t.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        active ? 'bg-[#18181C] text-white' : 'text-[#71717A] hover:text-[#A1A1AA]'
                      }`}
                    >
                      <Icon className="h-3 w-3" />
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {previewTab === 'console' && (
              <div className="space-y-3">
                <div className="rounded-xl bg-[#09090B] border border-white/[0.06] p-3.5 font-mono text-xs space-y-2">
                  <div className="flex items-center justify-between text-[#71717A]">
                    <span>$ /game trivia channel:#arcade</span>
                    <span className="text-emerald-400">200 OK</span>
                  </div>
                  <div className="text-[#E4E4E7]">
                    Rapid Trivia launched in #arcade (TTL: 45s, Reward: 25 B$)
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-[#09090B] border border-white/[0.06] p-3">
                    <div className="text-[11px] text-[#71717A]">Command Guard</div>
                    <div className="mt-1 text-xs font-medium text-white">30s TTL Cache</div>
                  </div>
                  <div className="rounded-xl bg-[#09090B] border border-white/[0.06] p-3">
                    <div className="text-[11px] text-[#71717A]">Audit Trail</div>
                    <div className="mt-1 text-xs font-medium text-emerald-400">Live Logged</div>
                  </div>
                </div>
              </div>
            )}

            {previewTab === 'roles' && (
              <div className="space-y-2">
                {[
                  { name: 'Founder', color: '#818CF8', pos: 'Pos 18' },
                  { name: 'Ops Lead', color: '#34D399', pos: 'Pos 15' },
                  { name: 'Moderator', color: '#FBBF24', pos: 'Pos 12' },
                  { name: 'Inner Circle', color: '#F472B6', pos: 'Pos 8' },
                ].map((r) => (
                  <div
                    key={r.name}
                    className="flex items-center justify-between rounded-xl bg-[#09090B] border border-white/[0.06] px-3.5 py-2.5 text-xs"
                  >
                    <span className="flex items-center gap-2 font-medium text-white">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: r.color }}
                      />
                      {r.name}
                    </span>
                    <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
                      {r.pos}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {previewTab === 'economy' && (
              <div className="space-y-3">
                <div className="rounded-xl bg-[#09090B] border border-white/[0.06] p-4">
                  <div className="text-[11px] text-[#71717A]">Chancellor Shiba Bucks</div>
                  <div className="mt-1 text-2xl font-bold text-white tabular-nums">B$ 25,400</div>
                  <div className="mt-3 h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                    <div className="h-full w-3/4 rounded-full bg-indigo-500" />
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs text-[#A1A1AA] px-1">
                  <span>Atomic Escrow Duels</span>
                  <span className="text-emerald-400 font-mono">200 B$/day Solo Cap</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="border-t border-white/[0.06] px-6 md:px-12 py-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#71717A]">
        <span>BS IITJ Unofficial Discord Community</span>
        <span>Built with Discord OAuth2 &amp; PostgreSQL RLS</span>
      </footer>
    </div>
  );
}
